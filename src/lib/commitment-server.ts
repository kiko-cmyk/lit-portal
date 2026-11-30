import { commitmentFor, isPackLine, mayBeUnderCommitment, type Commitment } from "@/lib/commitment";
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
 * llamada (`mayBeUnderCommitment` corta antes). Para las nuevas, una lectura de `portal_kv`
 * (o una de Shopify la primera vez) y una de `cancellations`.
 */

/** El veredicto del primer pedido no cambia nunca: se guarda de sobra más que la permanencia. */
const FIRST_ORDER_TTL_MS = 200 * 86_400_000;

type FirstOrderLine = {
  sku: string | null;
  product: { id: string } | null;
  sellingPlan: { sellingPlanId: string | null } | null;
};

/**
 * ¿Llevaba el pedido de la compra el Pack Ahorro con plan?
 *
 * Se mira el PEDIDO y no las líneas de hoy de Seal: quien compra 1 caja y se pasa al pack antes
 * de la 2.ª entrega sigue en permanencia (si no, comprar 1 caja, pasarse al pack y darse de baja
 * dejaría la botella a 28,35€). Solo cuentan las líneas con plan: el pedido del 2x1, por
 * ejemplo, lleva además una caja suelta de regalo sin plan.
 *
 * Nunca lanza. Sin pedido origen (sub creada a mano) o si Shopify no contesta, decide con las
 * líneas actuales de Seal, que para una sub recién creada son las del pedido.
 */
export async function firstOrderHadPack(
  sub: Pick<SealSubscription, "id" | "order_id" | "items">,
): Promise<boolean> {
  const fromCurrentItems = () =>
    getRecurringItems(sub as SealSubscription).some((it) =>
      isPackLine({ productId: it.product_id, sku: it.variant_sku }),
    );
  const orderId = String(sub.order_id ?? "").trim();
  if (!/^[1-9]\d*$/.test(orderId)) return fromCurrentItems();

  const key = `commitment:first-order-pack:${orderId}`;
  const cached = await kvGet<{ pack?: unknown }>(key);
  if (cached && typeof cached.value?.pack === "boolean") return cached.value.pack;

  try {
    const data = await shopifyAdmin.graphql<{ order: { lineItems: { nodes: FirstOrderLine[] } } | null }>(
      `query CommitmentFirstOrder($id: ID!) {
        order(id: $id) { lineItems(first: 50) { nodes { sku product { id } sellingPlan { sellingPlanId } } } }
      }`,
      { id: `gid://shopify/Order/${orderId}` },
    );
    const nodes = data?.order?.lineItems?.nodes ?? null;
    if (!nodes) {
      console.warn("[commitment] primer pedido no encontrado, se decide con las líneas de Seal", {
        sealSubscriptionId: sub.id,
        orderId,
      });
      return fromCurrentItems();
    }
    const planLines = nodes.filter((n) => !!n.sellingPlan);
    const lines = planLines.length ? planLines : nodes;
    const pack = lines.some((n) => isPackLine({ productId: n.product?.id ?? null, sku: n.sku }));
    await kvSet(key, { pack }, FIRST_ORDER_TTL_MS);
    return pack;
  } catch (err) {
    console.warn("[commitment] no se pudo leer el primer pedido, se decide con las líneas de Seal", {
      sealSubscriptionId: sub.id,
      orderId,
      msg: err instanceof Error ? err.message : String(err),
    });
    return fromCurrentItems();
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
 * La permanencia de esta sub, decidida con Seal + Shopify (+ la baja pedida, si `withCancelRequest`).
 * Null = sin permanencia. Las rutas que bloquean (skip) o aplazan (baja) la usan para decidir.
 */
export async function resolveCommitment(
  sub: SealSubscription,
  opts: { withCancelRequest?: boolean } = {},
): Promise<Commitment | null> {
  if (!mayBeUnderCommitment(sub)) return null;
  const pack = await firstOrderHadPack(sub);
  if (pack) return null;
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
