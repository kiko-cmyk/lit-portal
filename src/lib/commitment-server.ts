import { ApiHttpError } from "@/lib/api-helpers";
import {
  commitmentFor,
  firstOrderVerdict,
  isPackLine,
  mayBeUnderCommitment,
  numericId,
  subLineKeys,
  type Commitment,
  type FirstOrderLine,
  type FirstOrderSnapshot,
  type FirstOrderVerdict,
} from "@/lib/commitment";
import { kvGet, kvSet } from "@/lib/kv";
import { getRecurringItems, type SealSubscription } from "@/lib/seal";
import { shopifyAdmin } from "@/lib/shopify-admin";
import { supabaseAdmin } from "@/lib/supabase";
import type { Subscription } from "@/lib/types";

/**
 * La parte de la permanencia de 2 entregas que necesita Shopify o Supabase (lib/commitment.ts
 * tiene la regla y es pura).
 *
 * Coste: para toda sub creada antes del 1-dic-2026, o que ya cobró su 2.ª entrega, ninguna
 * llamada (`mayBeUnderCommitment` corta antes). Para las nuevas, lecturas de `portal_kv` y, si
 * no está en caché, una de Shopify; más una de `cancellations` donde se enseña la baja pedida.
 */

/** Las líneas del pedido no cambian: caché larga, de sobra más que la permanencia. */
const LINES_TTL_MS = 200 * 86_400_000;
/** Cancelado o reembolsado sí cambia: caché corta, y las rutas que deciden ni la miran. */
const STATUS_TTL_MS = 10 * 60_000;

type OrderLineNode = {
  sku: string | null;
  variant: { id: string } | null;
  product: { id: string } | null;
  sellingPlan: { sellingPlanId: string | null } | null;
};

type OrderStatus = { cancelledAt: string | null; financialStatus: string | null };

/**
 * El pedido de la compra: sus líneas (de caché si las hay) y su estado (cancelado, reembolsado).
 *
 * @param fresh las rutas que deciden (baja, saltar) leen el estado siempre de Shopify; las de
 *   lectura aceptan la caché corta.
 * @returns null si el pedido no existe en Shopify (borrado o fuera del alcance del token).
 * @throws si Shopify no contesta: quien llama decide (503 en las rutas que deciden, respaldo en
 *   las de lectura).
 */
async function readFirstOrder(orderId: string, fresh: boolean): Promise<FirstOrderSnapshot | null> {
  const linesKey = `commitment:first-order-lines:${orderId}`;
  const statusKey = `commitment:first-order-status:${orderId}`;
  const cachedLines = await kvGet<{ lines?: FirstOrderLine[] }>(linesKey);
  const cachedStatus = fresh ? null : await kvGet<OrderStatus>(statusKey);
  if (cachedLines && Array.isArray(cachedLines.value?.lines) && cachedStatus?.value) {
    return {
      lines: cachedLines.value.lines,
      cancelledAt: cachedStatus.value.cancelledAt ?? null,
      financialStatus: cachedStatus.value.financialStatus ?? null,
    };
  }

  const data = await shopifyAdmin.graphql<{
    order: {
      cancelledAt: string | null;
      displayFinancialStatus: string | null;
      lineItems: { nodes: OrderLineNode[] };
    } | null;
  }>(
    `query CommitmentFirstOrder($id: ID!) {
      order(id: $id) {
        cancelledAt
        displayFinancialStatus
        lineItems(first: 50) { nodes { sku variant { id } product { id } sellingPlan { sellingPlanId } } }
      }
    }`,
    { id: `gid://shopify/Order/${orderId}` },
  );
  const order = data?.order ?? null;
  if (!order) return null;

  const lines: FirstOrderLine[] = (order.lineItems?.nodes ?? []).map((n) => ({
    variantId: numericId(n.variant?.id),
    productId: numericId(n.product?.id),
    sku: String(n.sku ?? ""),
    withPlan: !!n.sellingPlan,
    sellingPlanId: numericId(n.sellingPlan?.sellingPlanId),
  }));
  const status: OrderStatus = {
    cancelledAt: order.cancelledAt ?? null,
    financialStatus: order.displayFinancialStatus ?? null,
  };
  await kvSet(linesKey, { lines }, LINES_TTL_MS);
  await kvSet(statusKey, status, STATUS_TTL_MS);
  return { lines, ...status };
}

/** Pedido de origen de verdad de Shopify, o null (sub creada a mano en Seal, `_manual_…`). */
function originOrderId(sub: Pick<SealSubscription, "order_id">): string | null {
  const orderId = String(sub.order_id ?? "").trim();
  return /^[1-9]\d*$/.test(orderId) ? orderId : null;
}

/**
 * Qué dice el pedido de la compra de la permanencia de esta sub (lib/commitment.ts,
 * `firstOrderVerdict`).
 *
 * @param strict las rutas que deciden (baja, saltar): si Shopify no contesta, 503 reintentable
 *   `commitment_unverified` en vez de decidir con las líneas de hoy de Seal. Las de lectura (lo
 *   que se pinta) usan ese respaldo: lo que deciden lo vuelve a mirar la ruta.
 */
export async function firstOrderVerdictFor(
  sub: Pick<SealSubscription, "id" | "order_id" | "items">,
  opts: { strict?: boolean } = {},
): Promise<FirstOrderVerdict> {
  const orderId = originOrderId(sub);
  if (!orderId) return "no_order";
  try {
    const order = await readFirstOrder(orderId, !!opts.strict);
    if (!order) {
      console.warn("[commitment] el pedido de la compra no está en Shopify: sin permanencia", {
        sealSubscriptionId: sub.id,
        orderId,
      });
    }
    return firstOrderVerdict(order, subLineKeys(sub));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (opts.strict) {
      console.warn("[commitment] no se pudo leer el pedido de la compra: 503", { sealSubscriptionId: sub.id, orderId, msg });
      throw new ApiHttpError(
        503,
        "commitment_unverified",
        "Could not check the first order of this subscription. Try again in a few minutes.",
      );
    }
    console.warn("[commitment] no se pudo leer el pedido de la compra, se pinta con las líneas de Seal", {
      sealSubscriptionId: sub.id,
      orderId,
      msg,
    });
    const pack = getRecurringItems(sub as SealSubscription).some((it) =>
      isPackLine({ productId: it.product_id, sku: it.variant_sku }),
    );
    return pack ? "pack" : "commitment";
  }
}

/** La baja aplazada pendiente de esta sub (fila `scheduled`), o null. */
export interface ScheduledCancellationRow {
  id: string;
  customer_id: string;
  seal_subscription_id: string;
  status: "scheduled" | "committing";
  scheduled_at: string;
  primary_reason: string | null;
  free_text: string | null;
  cancel_count_at_event: number | null;
  drops_release_at: string | null;
  effective_last_ship_date: string | null;
}

const SCHEDULED_COLUMNS =
  "id, customer_id, seal_subscription_id, status, scheduled_at, primary_reason, free_text, cancel_count_at_event, drops_release_at, effective_last_ship_date";

/**
 * La baja aplazada de esta sub, si la hay. `committing` también: es una que ya se está
 * ejecutando (o se quedó a medias y la termina el cron). Lanza si Supabase falla: quien
 * pregunta para decidir algo no puede tomar «no sé» por «no hay».
 */
export async function scheduledCancellationFor(
  sealSubscriptionId: number | string,
): Promise<ScheduledCancellationRow | null> {
  const { data, error } = await supabaseAdmin()
    .from("cancellations")
    .select(SCHEDULED_COLUMNS)
    .eq("seal_subscription_id", String(sealSubscriptionId))
    .not("scheduled_at", "is", null)
    .in("status", ["scheduled", "committing"])
    .order("scheduled_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`cancellations scheduled lookup: ${error.message}`);
  return (data?.[0] as ScheduledCancellationRow | undefined) ?? null;
}

/**
 * La permanencia de esta sub, o null. Las rutas que bloquean (saltar) o aplazan (baja) la piden
 * con `strict` (lib/commitment-server.ts, `firstOrderVerdictFor`).
 */
export async function resolveCommitment(
  sub: SealSubscription,
  opts: { withCancelRequest?: boolean; strict?: boolean } = {},
): Promise<Commitment | null> {
  if (!mayBeUnderCommitment(sub)) return null;
  const verdict = await firstOrderVerdictFor(sub, { strict: opts.strict });
  if (verdict !== "commitment") return null;
  let cancelRequestedAt: string | null = null;
  if (opts.withCancelRequest) {
    const row = await scheduledCancellationFor(sub.id);
    cancelRequestedAt = row?.scheduled_at ?? null;
  }
  return commitmentFor(sub, false, cancelRequestedAt);
}

/**
 * Añade `commitment` a la suscripción que se manda a la pantalla. Nunca lanza: si algo falla,
 * la pantalla no enseña la permanencia, pero las rutas la siguen aplicando (la vuelven a mirar).
 */
export async function withCommitment(subscription: Subscription, sub: SealSubscription): Promise<Subscription> {
  try {
    return { ...subscription, commitment: await resolveCommitment(sub, { withCancelRequest: true }) };
  } catch (err) {
    console.warn("[commitment] no se pudo calcular para la pantalla", {
      sealSubscriptionId: sub.id,
      msg: err instanceof Error ? err.message : String(err),
    });
    return { ...subscription, commitment: null };
  }
}
