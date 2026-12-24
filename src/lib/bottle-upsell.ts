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
 * Desde el 2-dic-2026 el aviso del Hub es un banner bajo el hero (components/BottleUpsellBanner.tsx);
 * la tarjeta «Cambiar plan» vuelve a su texto de siempre para no decirlo dos veces.
 * Aquí solo se enseña el aviso a quien con 1 caja no se la va a llevar y subiendo sí:
 *   - suscripción de 1 caja,
 *   - dada de alta desde el corte (`createdAt` = `order_placed` de Seal, el mismo campo con el que
 *     la máquina separa las suscripciones de antes y de después),
 *   - cliente sin ninguna de esas tres etiquetas.
 * El aviso de 48 h de Klaviyo (flow RE2Zq2) usa ESTA misma regla: el cron le manda `bottleUpsell` en el
 * evento y el bloque de la botella del email solo sale con él (1-dic-2026, aviso de Kiko). La rama del
 * flow «1 caja sin etiqueta» no mira `botella-en-espera`, y sin esto el email le pediría subir a 2 cajas
 * a un cliente de antes que ya la tiene prometida.
 */
import type { Subscription } from "@/lib/types";

/**
 * Interruptor del aviso, en el portal y en el email a la vez. APAGADO el 24-dic-2026 (Juan: «el portal, que
 * no ofrezca la botella ya»): la oferta terminó también en la web y las botellas que quedan son para las
 * renovaciones de antes del 2-dic, que la tienen prometida y no dependen de este aviso. El aviso no mira el
 * stock: antes de volver a ponerlo a true, comprobar que hay botellas.
 */
export const BOTTLE_UPSELL_ON: boolean = false;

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
  if (!BOTTLE_UPSELL_ON) return false;
  if (!sub || bottleAvailable !== true || sub.boxCount !== 1) return false;
  const placed = Date.parse(sub.createdAt ?? "");
  return Number.isFinite(placed) && placed >= Date.parse(BOTTLE_UPSELL_FROM);
}

/**
 * Vista previa del banner para el equipo (Juan, 2-dic-2026): `?botella=1` con una cuenta @litsalt.com lo
 * enseña aunque su suscripción no cumpla la regla (las del equipo son de antes del corte), para revisarlo
 * en el portal real sin dar de alta una suscripción nueva de 1 caja. A un cliente nunca le cambia nada.
 */
export function bottleUpsellPreview(email: string | null | undefined, search: string): boolean {
  if (!BOTTLE_UPSELL_ON) return false;
  const staff = /@litsalt\.com$/i.test((email ?? "").trim());
  return staff && new URLSearchParams(search).get("botella") === "1";
}

/**
 * `bottleUpsell` del evento del aviso de 48 h, por suscripción de Seal. Las etiquetas del cliente solo se
 * piden a Shopify para las que podrían llevarlo (1 caja y alta desde el corte), así que casi nunca cuesta
 * una llamada. Si la lectura falla, false: el email sale sin el aviso, nunca con una promesa de más.
 */
export async function bottleUpsellBySub(
  subs: ReadonlyArray<{ sealId: string; boxCount: number; createdAt: string; customerId: string | null }>,
  tagsOf: (customerId: string) => Promise<readonly string[]>,
): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  for (const s of subs) {
    out.set(s.sealId, false);
    if (!s.customerId || !showsBottleUpsell(s, true)) continue;
    try {
      out.set(s.sealId, showsBottleUpsell(s, bottleStillAvailable(await tagsOf(s.customerId))));
    } catch (e) {
      console.warn("[bottle-upsell] sin las etiquetas del cliente: el aviso de 48 h sale sin la botella", {
        sub: s.sealId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  return out;
}
