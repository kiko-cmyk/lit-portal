/**
 * «Con 2 cajas o más, tu próximo envío lleva botella de regalo» (Juan, 1-dic-2026).
 *
 * Desde el 2-dic-2026 00:00 de Madrid la botella LIT va solo con 2 cajas o más, y una vez por
 * cliente. Las suscripciones de antes de esa fecha la siguen recibiendo en su renovación aunque
 * tengan 1 caja (se les prometió). Las nuevas de 1 caja, solo si suben a 2 o más: este aviso es
 * para ellas, en la tarjeta «Cambiar plan» del Hub y en la pantalla del plan.
 *
 * El portal NO decide quién se lleva la botella. Lo decide la máquina de las renovaciones, que lo
 * apunta en etiquetas del CLIENTE de Shopify: `botella-pendiente` (va en su próxima renovación),
 * `botella-en-espera` (prometida, a la espera de stock) y `botella-dada` (ya la tuvo, para siempre).
 * Aquí solo se enseña el aviso a quien con 1 caja no se la va a llevar y subiendo sí:
 *   - suscripción de 1 caja,
 *   - dada de alta desde el corte (`createdAt` = `order_placed` de Seal, el mismo campo con el que
 *     la máquina separa las suscripciones de antes y de después),
 *   - cliente sin ninguna de esas tres etiquetas.
 * El aviso de 48 h de Klaviyo (flow RE2Zq2) separa con las mismas etiquetas en su rama
 * «1 caja sin etiqueta».
 */
import type { Subscription } from "@/lib/types";

/** 2-dic-2026 00:00 en Madrid: el corte de la regla, igual que los descuentos de la botella. */
export const BOTTLE_UPSELL_FROM = "2026-12-01T23:00:00Z";

/** Etiquetas de cliente con las que la botella ya está dada o prometida. */
export const BOTTLE_TAGS = ["botella-dada", "botella-pendiente", "botella-en-espera"] as const;

/** ¿Sigue sin botella dada ni prometida? Lee las etiquetas del cliente de Shopify. */
export function bottleStillAvailable(tags: readonly string[] | null | undefined): boolean {
  const own = new Set((tags ?? []).map((t) => t.trim().toLowerCase()));
  return !BOTTLE_TAGS.some((t) => own.has(t));
}

/**
 * ¿Se le enseña el aviso de la botella a esta suscripción?
 *
 * `bottleAvailable` viene de /api/customer (`CustomerProfile.bottleAvailable`). Si falta (perfil sin
 * cargar, respuesta de antes de este campo), no se enseña: es el lado seguro.
 */
export function showsBottleUpsell(
  sub: Pick<Subscription, "boxCount" | "createdAt"> | null | undefined,
  bottleAvailable: boolean | undefined,
): boolean {
  if (!sub || bottleAvailable !== true || sub.boxCount !== 1) return false;
  const placed = Date.parse(sub.createdAt ?? "");
  return Number.isFinite(placed) && placed >= Date.parse(BOTTLE_UPSELL_FROM);
}
