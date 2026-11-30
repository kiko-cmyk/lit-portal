import { ApiHttpError, withCustomer } from "@/lib/api-helpers";
import { withCommitment } from "@/lib/commitment-server";
import { isB2BCustomer } from "@/lib/flags";
import { enforceRateLimit } from "@/lib/rate-limit";
import { findExternalCancel, portalCancelEligible } from "@/lib/reactivation";
import { getNextBillingAttempt, mapToSubscription, seal } from "@/lib/seal";
import { shopifyAdmin } from "@/lib/shopify-admin";
import { assertSubscriptionBelongsToCustomer } from "@/lib/sub-guard";
import { supabaseAdmin } from "@/lib/supabase";
import type { Subscription } from "@/lib/types";

// GET /apps/portal/api/subscriptions  (PLURAL)
//
// Returns ALL of the customer's manageable subscriptions (ACTIVE or scheduled to
// cancel), mapped to the portal contract, soonest-ship first. Consumed by
// SubscriptionGate/SubscriptionChooser, which show the first-screen chooser only
// when this returns >1 — so single-sub customers (1 result) see nothing.
// Also carries `isB2B`: this is the one call the portal makes on EVERY entry
// (SubscriptionGate, mounted in the locale layout), so the wholesale flag reaches
// every surface without adding a round trip — the email lookup it already does
// just returns the customer's tags too.
export const GET = withCustomer<{
  subscriptions: Subscription[];
  isB2B: boolean;
  canReactivate: boolean;
}>(async (req, ctx) => {
  // Only authed route without a rate limit until the audit (2026-07-06): every
  // hit costs a Shopify Admin + a Seal call. Generous cap — the gate calls it
  // once per entry and the chooser once per switch; only a hammering loop
  // (stuck retry, script) gets clipped. The FE treats 429 as retryable.
  await enforceRateLimit(ctx.customerId, "subscriptions-list", { limit: 20, windowMs: 60_000 });
  // Open to all: getSubscriptionsByEmail is a single email-scoped Seal call
  // (total_pages=1), so this is cheap per portal session. Single-sub customers
  // get 1 back → the chooser stays hidden; multi-sub customers get >1 → chooser.
  const url = new URL(req.url);
  const devEmail = process.env.NODE_ENV === "development" ? url.searchParams.get("__dev_email") : null;
  const identity = devEmail
    ? { email: devEmail, tags: [] as string[] }
    : await shopifyAdmin.getCustomerEmailAndTags(ctx.customerId);
  const email = identity.email;
  if (!email) {
    throw new ApiHttpError(404, "customer_not_found", `No email for Shopify customer ${ctx.customerId}`);
  }

  const subs = await seal.getSubscriptionsByEmail(email);

  const manageable = subs.filter((s) => {
    // PAUSED counts as manageable (2026-07-28). Without it, 18 of the 86 paused
    // subscriptions were unreachable: their owner ALSO has an active sub, so the
    // Hub's selection picks the active one (correctly, it prefers ACTIVE) and the
    // chooser never listed the paused one, leaving no way to reach the resume
    // card. That is 21% of the population this whole change exists to serve.
    // Status only, never `paused_on`: Seal never clears that timestamp, so
    // paused-then-cancelled subs still carry it.
    if (s.status !== "ACTIVE" && s.status !== "PAUSED" && !s.cancellation_scheduled_for) return false;
    // Defence-in-depth: only ever return subs that belong to this email.
    try {
      assertSubscriptionBelongsToCustomer(s, email, "subscriptions:GET");
      return true;
    } catch {
      return false;
    }
  });

  // Soonest next charge first; subs with no pending attempt sink to the bottom.
  manageable.sort((a, b) => {
    const an = getNextBillingAttempt(a)?.date ?? "9999-12-31";
    const bn = getNextBillingAttempt(b)?.date ?? "9999-12-31";
    return an.localeCompare(bn);
  });

  // ¿Le queda algo que hacer en Suscripción aunque `manageable` venga vacío?
  //
  // Un cancelado desde el portal NO aparece arriba: en Seal el cancel del
  // portal es inmediato, así que no queda ni ACTIVE ni PAUSED ni
  // `cancellation_scheduled_for`. Pero el Hub SÍ le sigue enseñando la tarjeta
  // de reactivar durante 90 días, que es justo lo que evita que se compre una
  // segunda suscripción en vez de recuperar la suya (el patrón "sub orfana
  // 13635794").
  //
  // Sin esto, la pestaña que se apaga con `manageable.length === 0` le cerraría
  // la puerta a la única pantalla donde puede volver. Misma condición que
  // /api/subscription/reactivate y que el dashboard del Hub, para que las tres
  // respondan lo mismo; si divergen, la pestaña miente.
  //
  // Solo se pregunta cuando hace falta (no hay nada gestionable), así que al
  // 99% de los clientes no les cuesta ni una lectura.
  let canReactivate = false;
  if (manageable.length === 0) {
    try {
      const { data: prefs } = await supabaseAdmin()
        .from("customer_preferences")
        .select("cancel_count, last_cancelled_at")
        .eq("customer_id", ctx.customerId)
        .maybeSingle();
      canReactivate = portalCancelEligible(prefs);
      // Bajas por impago o por atención (2026-10-14): también pueden volver.
      // Solo se mira si la regla de siempre no basta: una lectura más a Seal.
      if (!canReactivate) canReactivate = (await findExternalCancel(subs)) !== null;
    } catch (e) {
      // Supabase caído o lento no puede apagar una pestaña: se asume que SÍ
      // puede reactivar y la pestaña se queda viva. El peor caso es un viaje
      // de más al Hub, que ya sabe rebotar a Cuenta; el caso contrario sería
      // dejar sin salida a quien quiere volver.
      console.error("[subscriptions] reactivable check failed", e);
      canReactivate = true;
    }
  }

  return {
    // Permanencia de 2 entregas (2026-11-30): para el Saltar y la baja aplazada.
    subscriptions: await Promise.all(
      manageable.map((s) => withCommitment(mapToSubscription(s, ctx.customerId), s)),
    ),
    isB2B: isB2BCustomer(identity.tags),
    canReactivate,
  };
});
