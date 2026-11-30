import type { SealBillingAttempt, SealSubscription } from "@/lib/seal";

/**
 * Permanencia de 2 entregas (Juan y Kiko, 30-nov-2026).
 *
 * Desde el 1-dic-2026 00:00 (Madrid) la botella de regalo va con el PRIMER pedido de quien
 * elige plan. A cambio, el plan de 1, 2 o 3 cajas sueltas tiene un mínimo de 2 entregas: el
 * pedido de la compra cuenta como 1.ª y la permanencia termina en cuanto se cobra la 2.ª (la
 * primera renovación, programada o adelantada). El Pack Ahorro no lleva permanencia. Las
 * suscripciones anteriores al 1-dic, nunca.
 *
 * Durante la permanencia:
 *  - Pedir la baja no cancela al momento: se cobra y envía la 2.ª entrega y después el plan
 *    termina solo (fila `scheduled` en `cancellations`, lib/scheduled-cancel.ts).
 *  - No se puede saltar la entrega (ruta skip y SkipOverlay).
 *  - Cambiar la frecuencia, el sabor, la dirección, el pago, Adelantar o pasar al pack, sí.
 *
 * Sin imports de servidor a propósito: lo usan las rutas, el cron y las pantallas. Lo que
 * necesita Shopify o Supabase (cuál fue el primer pedido, si ya pidió la baja) vive en
 * lib/commitment-server.ts.
 */

/** 1-dic-2026 00:00 en Madrid. Las subs creadas antes no tienen permanencia. */
export const COMMITMENT_FROM_ISO = "2026-11-30T23:00:00Z";
export const COMMITMENT_FROM_MS = Date.parse(COMMITMENT_FROM_ISO);

/** Entregas mínimas del plan con permanencia (la de la compra incluida). */
export const COMMITMENT_DELIVERIES = 2;

/** Pack Ahorro (lit-pack-4-cajas). Sus SKUs empiezan por PACK4. */
export const PACK_PRODUCT_ID = "16386839445853";

/** Lo que la pantalla necesita saber de la permanencia de una suscripción. */
export interface Commitment {
  /** Entregas mínimas (2). */
  deliveries: number;
  /** Fecha (ISO, la de Seal) del cobro de la 2.ª entrega. Null si no hay ninguno programado. */
  secondDeliveryDate: string | null;
  /**
   * Si el cliente ya pidió la baja: cuándo. El plan termina solo en cuanto se cobre la 2.ª
   * entrega; hasta entonces puede deshacerlo («Mantener mi plan»).
   */
  cancelRequestedAt: string | null;
}

/** ¿Es una línea del Pack Ahorro? Por producto, o por SKU si el producto no viene. */
export function isPackLine(line: { productId?: string | number | null; sku?: string | null }): boolean {
  const pid = String(line.productId ?? "").replace(/^gid:\/\/shopify\/Product\//, "").trim();
  if (pid && pid === PACK_PRODUCT_ID) return true;
  return /^PACK4/i.test(String(line.sku ?? "").trim());
}

/** ¿Se creó la suscripción dentro de la permanencia (desde el 1-dic-2026 00:00 Madrid)? */
export function createdUnderCommitment(orderPlaced: string | null | undefined): boolean {
  const ms = orderPlaced ? Date.parse(orderPlaced) : Number.NaN;
  return Number.isFinite(ms) && ms >= COMMITMENT_FROM_MS;
}

/**
 * Un cobro de renovación que salió bien: Seal le pone `completed_at` y `status: completed`.
 * Un intento con error no tiene `completed_at` (medido el 30-nov sobre 14.767 intentos: 4.257
 * completed con fecha, 423 error sin ella). Vale igual un Adelantar que uno del calendario.
 */
export function isCompletedCharge(a: Pick<SealBillingAttempt, "completed_at" | "status">): boolean {
  if (!a.completed_at) return false;
  const status = String(a.status ?? "").toLowerCase();
  return status !== "error" && status !== "failed";
}

/** ¿Ya se cobró la 2.ª entrega (la primera renovación)? */
export function secondDeliveryCharged(sub: Pick<SealSubscription, "billing_attempts">): boolean {
  return (sub.billing_attempts ?? []).some(isCompletedCharge);
}

/** El cobro bueno más reciente (el de la 2.ª entrega, si la permanencia acaba de terminar). */
export function lastCompletedCharge(sub: Pick<SealSubscription, "billing_attempts">): SealBillingAttempt | null {
  const done = (sub.billing_attempts ?? []).filter(isCompletedCharge);
  done.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
  return done[0] ?? null;
}

/** El próximo cobro pendiente: el de la 2.ª entrega mientras dura la permanencia. */
export function nextPendingChargeDate(sub: Pick<SealSubscription, "billing_attempts">): string | null {
  const pending = (sub.billing_attempts ?? [])
    .filter((ba) => !ba.completed_at && !ba.status && !ba.skipped_on && ba.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  return pending[0]?.date ?? null;
}

/**
 * ¿Puede esta sub estar en permanencia? Lo que se decide solo con Seal: creada desde el 1-dic,
 * ACTIVA y sin la 2.ª entrega cobrada. Falta saber si el primer pedido fue el Pack Ahorro, que
 * pide Shopify (lib/commitment-server.ts). Si esto da false, no hace falta preguntar nada más:
 * es lo que mantiene a coste cero a todas las suscripciones anteriores al 1-dic.
 *
 * Solo ACTIVE: una sub en pausa solo la pausa soporte (el portal de Seal está cerrado) y una
 * cancelada ya no tiene nada que aplazar.
 */
export function mayBeUnderCommitment(
  sub: Pick<SealSubscription, "order_placed" | "status" | "billing_attempts" | "cancellation_scheduled_for">,
): boolean {
  if (String(sub.status ?? "").toUpperCase() !== "ACTIVE") return false;
  if (sub.cancellation_scheduled_for) return false;
  if (!createdUnderCommitment(sub.order_placed)) return false;
  return !secondDeliveryCharged(sub);
}

/**
 * La permanencia de esta sub, o null si no tiene (o ya terminó).
 *
 * @param firstOrderHadPack si el pedido de la compra llevaba el Pack Ahorro con plan. Lo
 *   resuelve lib/commitment-server.ts con Shopify; aquí se recibe ya decidido.
 * @param cancelRequestedAt si hay una baja aplazada pendiente (fila `scheduled`).
 */
export function commitmentFor(
  sub: Pick<SealSubscription, "order_placed" | "status" | "billing_attempts" | "cancellation_scheduled_for">,
  firstOrderHadPack: boolean,
  cancelRequestedAt: string | null = null,
): Commitment | null {
  if (!mayBeUnderCommitment(sub)) return null;
  if (firstOrderHadPack) return null;
  return {
    deliveries: COMMITMENT_DELIVERIES,
    secondDeliveryDate: nextPendingChargeDate(sub),
    cancelRequestedAt,
  };
}

/**
 * Para las pantallas: las respuestas de las rutas de cambio (plan, sabor, dirección) traen la
 * suscripción SIN `commitment` (solo lo calculan las rutas de lectura). Al aplicarlas se
 * conserva la que había: un cambio de plan no acaba con la permanencia, solo el cobro de la 2.ª
 * entrega, y la siguiente lectura la trae al día.
 */
export function keepCommitment<T extends { commitment?: Commitment | null }>(prev: T | null | undefined, next: T): T {
  if (next.commitment !== undefined) return next;
  return { ...next, commitment: prev?.commitment ?? null };
}

// ─────────────────────────── El pedido de la compra (30-nov, arreglos) ───────────────────────────

/** Una línea del pedido de la compra, lo que no cambia y se puede guardar en caché. */
export interface FirstOrderLine {
  /** Id numérico de la variante (sin `gid://`). "" si Shopify no la trae (producto borrado). */
  variantId: string;
  productId: string;
  sku: string;
  /** La línea llevaba plan de Seal (es la que crea una suscripción). */
  withPlan: boolean;
  /** Id numérico del plan, o "". */
  sellingPlanId: string;
}

/** Lo que se lee del pedido: las líneas (fijas) y su estado (cambia: cancelado, reembolsado). */
export interface FirstOrderSnapshot {
  lines: FirstOrderLine[];
  cancelledAt: string | null;
  /** `displayFinancialStatus` de Shopify: PAID, REFUNDED, VOIDED… */
  financialStatus: string | null;
}

/** Lo que hace falta de la sub para saber cuáles de las líneas del pedido son suyas. */
export interface SubLineKeys {
  variantIds: string[];
  sellingPlanIds: string[];
}

/** Ids numéricos, venga el gid entero o solo el número. */
export function numericId(v: string | number | null | undefined): string {
  const s = String(v ?? "").trim();
  const m = /(\d+)$/.exec(s);
  return m ? m[1] : "";
}

/** Las claves de las líneas de hoy de la sub (solo las recurrentes). */
export function subLineKeys(sub: Pick<SealSubscription, "items">): SubLineKeys {
  const items = (sub.items ?? []).filter((it) => !it.is_one_time_item);
  return {
    variantIds: items.map((it) => numericId(it.variant_id)).filter(Boolean),
    sellingPlanIds: items.map((it) => numericId(it.selling_plan_id)).filter(Boolean),
  };
}

/**
 * ¿Llevaba ESTA sub el Pack Ahorro en su pedido de compra? Un pedido con el pack y cajas con
 * planes de cadencia distinta crea dos subs en Seal, y cada una tiene que mirar solo sus líneas:
 *  1. las líneas con plan cuya variante es una de las de la sub hoy;
 *  2. si ninguna (la sub cambió de variante desde la compra), las que comparten plan con ella;
 *  3. si tampoco, todas las líneas con plan del pedido, si dicen lo mismo (todas pack o ninguna).
 * Devuelve null si no se puede saber (pedido mezclado y sub irreconocible).
 */
export function packForSub(lines: FirstOrderLine[], sub: SubLineKeys): boolean | null {
  const plan = lines.filter((l) => l.withPlan);
  if (!plan.length) return null;
  const isPack = (l: FirstOrderLine) => isPackLine({ productId: l.productId, sku: l.sku });
  const variants = new Set(sub.variantIds.map(numericId).filter(Boolean));
  const byVariant = plan.filter((l) => l.variantId && variants.has(numericId(l.variantId)));
  if (byVariant.length) return byVariant.some(isPack);
  const plans = new Set(sub.sellingPlanIds.map(numericId).filter(Boolean));
  const byPlan = plan.filter((l) => l.sellingPlanId && plans.has(numericId(l.sellingPlanId)));
  if (byPlan.length) return byPlan.some(isPack);
  if (plan.every(isPack)) return true;
  if (!plan.some(isPack)) return false;
  return null;
}

/** Estados de cobro de Shopify con los que el pedido de la compra no cuenta como 1.ª entrega. */
export const VOID_FINANCIAL_STATUSES = new Set(["REFUNDED", "VOIDED", "EXPIRED"]);

export type FirstOrderVerdict =
  | "commitment" // cajas sueltas, pedido válido: hay permanencia
  | "pack" // la sub nació del Pack Ahorro
  | "no_order" // sin pedido de origen (sub creada a mano) o pedido que ya no existe
  | "cancelled" // el pedido de la compra se canceló
  | "refunded" // reembolsado entero, anulado o caducado: no hubo 1.ª entrega pagada
  | "ambiguous"; // no se sabe qué líneas son de esta sub: sin permanencia, a favor del cliente

/**
 * Qué dice el pedido de la compra de la permanencia de esta sub. Solo «commitment» la impone:
 * ante cualquier duda (pedido cancelado, reembolsado, inexistente, o líneas que no se pueden
 * atribuir) no hay permanencia, porque no se puede exigir algo que no se puede justificar.
 * Un reembolso parcial (una caja dañada) no cuenta como reembolso: hubo entrega.
 */
export function firstOrderVerdict(order: FirstOrderSnapshot | null, sub: SubLineKeys): FirstOrderVerdict {
  if (!order) return "no_order";
  if (order.cancelledAt) return "cancelled";
  if (VOID_FINANCIAL_STATUSES.has(String(order.financialStatus ?? "").toUpperCase())) return "refunded";
  const pack = packForSub(order.lines, sub);
  if (pack === null) return "ambiguous";
  return pack ? "pack" : "commitment";
}
