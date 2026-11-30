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
