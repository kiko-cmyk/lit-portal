import { after, NextResponse, type NextRequest } from "next/server";
import crypto from "node:crypto";
import { alertSlackError, alertSlackNotice } from "@/lib/alert";
import {
  handleLateManualSuccessSafe,
  handleManualChargeFailureSafe,
  hasRecentManualFailure,
  hasRecentManualSuccess,
} from "@/lib/charge-now-recovery";
import { applyFollowupSafe } from "@/lib/reactivation";
import { runAsBackgroundJob } from "@/lib/http-timeout";
import { isWithinCutoff } from "@/lib/cutoff";
import { fireDunningTrigger } from "@/lib/dunning";
import { reanchorConverged, reanchorNeedsPullBack } from "@/lib/frequency-core";
import { tryWithPlanLock } from "@/lib/plan-lock";
import { klaviyo } from "@/lib/klaviyo";
import { discoveryRenewalCreditOnSealEvent } from "@/lib/discovery-renewal-credit";
import { consumeReferralRewardsForSub, reserveCodeForActiveSub } from "@/lib/referral-reward";
import { consumeRetentionDiscountIfCharged } from "@/lib/retention-discount";
import { runScheduledCancellationSafe, withdrawScheduledOnSealEndSafe } from "@/lib/scheduled-cancel";
import {
  getNextBillingAttempt,
  mapStatus,
  mapToSubscription,
  normalizeFrequency,
  seal,
  type SealSubscription,
} from "@/lib/seal";
import { supabaseAdmin } from "@/lib/supabase";

// Seal signs each webhook with HMAC-SHA256 over the JSON body using the shop's
// "Seal API secret" (Seal app > Settings > General > API), sent in the
// X-Seal-Hmac-Sha256 header. Confirmed against Seal's official docs 2026-06-12.
// (The previous code read `x-seal-signature` with a guessed format — it never
// verified, which is partly why the portal webhook was never wired up.)
const SEAL_API_SECRET = process.env.SEAL_API_SECRET ?? process.env.SEAL_WEBHOOK_SECRET;

/**
 * POST /apps/portal/api/webhooks/seal
 *
 * Handles Seal webhook topics. The one that matters for the re-anchor flow is
 * `subscription/updated`, which Seal fires WHEN it finishes regenerating
 * billing_attempts after a frequency change — the only reliable moment to skip
 * the regenerated early attempts and preserve the customer's prior next-ship
 * date (see /api/subscription/plan and subscription_reanchor_intents).
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  // Seal sends the topic with a slash (e.g. "subscription/updated").
  const eventType = req.headers.get("x-seal-topic") ?? req.headers.get("x-seal-event") ?? "unknown";
  const signature =
    req.headers.get("x-seal-hmac-sha256") ?? req.headers.get("x-seal-signature");
  const rawBody = await req.text();

  // Fail-closed: refuse if the secret isn't configured.
  if (!SEAL_API_SECRET) {
    console.error("[seal-webhook] SEAL_API_SECRET not set — refusing payload");
    return NextResponse.json({ error: "webhook_misconfigured" }, { status: 500 });
  }
  if (!verifySealSignature(rawBody, signature, SEAL_API_SECRET)) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  const sb = supabaseAdmin();
  // Dedup by a hash of the body (Seal doesn't send a stable event id header).
  const eventId = crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 32);
  const reservation = {
    provider: "seal",
    event_id: eventId,
    topic: eventType,
  };
  // Store the body (2026-07-28). Seal's subscription object carries a `log`
  // array that names the actor verbatim ("Customer paused the subscription."
  // vs "Merchant … through the API."), which is the only record of WHO did
  // what. Without this, answering "who paused these four subs" took ~40
  // minutes of paging the Seal API by hand; now it's a query. Parsed body, not
  // rawBody, so it lands as queryable jsonb. 90-day retention via purge_after.
  let dedup = await sb.from("webhook_log").insert({ ...reservation, payload: safeJson(rawBody) });

  // 42703 = undefined_column: this deploy landed BEFORE
  // database/migrations/2026-07-28_webhook_payload_audit.sql was applied. Retry
  // without the audit column, because the alternative is catastrophic: the only
  // error code handled below is 23505, so an unhandled insert error falls through
  // and the request proceeds with NO dedup reservation at all. Every Seal
  // redelivery would then reprocess, and applyReanchorIfPending calls
  // seal.reanchorCadence, a NON-idempotent mutation that would over-shift real
  // customers' billing schedules. Auditability is worth losing here; dedup is not.
  if (dedup.error?.code === "42703") {
    console.error(
      "[seal-webhook] webhook_log.payload missing — apply migrations/2026-07-28_webhook_payload_audit.sql. Falling back to reservation without audit payload.",
    );
    alertSlackError({
      path: "/api/webhooks/seal",
      code: "webhook_log_payload_missing",
      msg: "Falta la columna webhook_log.payload: aplica database/migrations/2026-07-28_webhook_payload_audit.sql. Los webhooks siguen funcionando pero sin auditoría.",
    });
    dedup = await sb.from("webhook_log").insert(reservation);
  }
  if (dedup.error?.code === "23505") {
    return NextResponse.json({ ok: true, dedup: true });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // The subscription this event is about. See subFromPayload: Seal sends it FLAT,
  // not wrapped in { subscription: … }, which is what every handler here assumed
  // until 2026-07-29.
  const sub = subFromPayload(payload);
  if (!sub) {
    // Nothing actionable. Loud, because until today this was the silent failure
    // that made the entire webhook a no-op.
    console.error("[seal-webhook] payload carries no resolvable subscription", {
      topic: eventType,
      keys: payload && typeof payload === "object" ? Object.keys(payload).slice(0, 20) : typeof payload,
    });
    alertSlackError({
      path: "/api/webhooks/seal",
      code: "payload_shape_unrecognised",
      msg: `El payload de "${eventType}" no trae una suscripción reconocible. Revisa webhook_log.payload: si Seal ha cambiado la forma, TODOS los handlers dejan de hacer nada en silencio.`,
    });
    return NextResponse.json({ ok: true, ignored: "no_subscription" });
  }

  const topic = eventType.replace("/", ".");
  try {
    switch (topic) {
      case "subscription.created":
        await syncSubscription(sub);
        // Su código de referido, sin esperar a que abra la tarjeta (2026-10-19): con él
        // salen los banners de los emails. Solo reserva; nunca lanza.
        await reserveCodeForActiveSub(sub);
        await applyReanchorIfPending(sub);
        // Discovery Set + suscripción en el mismo pedido: este es el momento en
        // que por fin existe la sub a la que aplicar los 4,99 € (en orders/paid
        // Seal aún no la tenía). Nunca lanza; el cron diario es la red.
        await discoveryRenewalCreditOnSealEvent(sub);
        break;
      case "subscription.updated":
        await syncSubscription(sub);
        await applyReanchorIfPending(sub);
        // A successful charge advances the schedule and fires subscription/updated,
        // so this is where we retire the cancel-flow 15%. This used to be the ONLY
        // place it could happen, because billing_attempt/succeeded wasn't
        // subscribed in Seal (incident 2026-07-23). It is subscribed now (74
        // delivered between 2026-07-22 and 2026-07-27), so both paths run; the
        // consumer is idempotent and guarded (removes ONLY after the discounted
        // charge has landed), so doing it twice is a no-op. Best-effort here: the
        // daily cron sweep is the guaranteed backstop, so a transient failure must
        // never fail the whole webhook.
        await consumeRetentionDiscountSafe(sub);
        // Mismo trato para el crédito del Discovery Set: aplica si seguía
        // pendiente y lo retira tras su cobro. Nunca lanza.
        await discoveryRenewalCreditOnSealEvent(sub);
        // Lo mismo para los 10 € de un referido (2026-10-10): si ya hay pedido de
        // renovación con el código, se retira. Solo CONSUME, nunca aplica (aplicar
        // es cosa del cron), y nunca lanza: el cron es el respaldo.
        await consumeReferralRewardsForSub(sub);
        // Un «Adelantar» que la tarjeta rechazó (2026-10-14). Para un cobro manual
        // Seal NO manda billing_attempt/failed, pero este update llega 1-3 min
        // después con el intento fallido dentro. El rescate (reintentar mañana o
        // devolver la fecha) mueve varios cobros, así que va en segundo plano;
        // el cron diario subscription-notices es la red si esto no llega a correr.
        if (hasRecentManualFailure(sub)) {
          after(() => runAsBackgroundJob(() => handleManualChargeFailureSafe(sub)));
        }
        // Y al revés (30-oct-2026): Seal cobra el Adelantar rechazado cuando el cliente
        // cambia la tarjeta. Si el rescate ya había movido el calendario, el siguiente
        // cobro se lleva a un ciclo después de este para no cobrar dos veces.
        if (hasRecentManualSuccess(sub)) {
          after(() => runAsBackgroundJob(() => handleLateManualSuccessSafe(sub)));
        }
        // Tras reactivar o reanudar desde el portal, Seal regenera el calendario
        // 27-170 s después y lo trae este update: es cuando se trae a mañana el
        // cobro de quien volvió tras un impago y sale el aviso con la fecha buena
        // (lib/reactivation.ts). Sin apunte pendiente es una lectura y nada más.
        after(() => runAsBackgroundJob(() => applyFollowupSafe(sub)));
        // Baja aplazada por la permanencia de 2 entregas (2026-11-30): si este update trae el
        // cobro de la 2.ª entrega (también un Adelantar, que no manda billing_attempt/*), se
        // cierra. Solo mira subs creadas desde el 1-dic; nunca lanza; el cron diario es la red.
        after(() => runAsBackgroundJob(() => runScheduledCancellationSafe(sub)));
        break;
      case "subscription.cancelled":
      case "subscription.expired":
        await syncSubscription(sub);
        // Baja aplazada por la permanencia (2026-11-30): si Seal terminó la sub por su cuenta
        // (impago, soporte) antes de la 2.ª entrega, la baja programada ya no tiene sentido y,
        // si luego la reactivan, no puede cerrarla. Solo las `scheduled`: una `committing` puede
        // ser nuestro propio cierre, que es justo lo que dispara este webhook. Nunca lanza.
        await withdrawScheduledOnSealEndSafe(sub);
        // NO SE AVISA POR SLACK. Esta señal YA tiene dueño, y es el mismo motivo
        // que Kiko dio el 2026-07-31 tres casos más arriba: un canal de errores no
        // es una cola de trabajo.
        //
        // Cuando Seal cancela una suscripción por cobros fallidos, el cliente
        // entra en la cola `recuperacion` de la CS Platform, que la alimenta
        // `etl/crm_ingest.py` cada 15 minutos leyendo Seal (status CANCELLED +
        // cancelled_on de los últimos 7 días), con expiración a 7 días porque el
        // LIT caduca. Eso tiene dueño, guion, intentos y métrica; un mensaje de
        // Slack no tenía ninguna de las cuatro cosas.
        //
        // Verificado en prod el 2026-08-22 con el caso que disparó LIT-354, la sub
        // 13757031: estaba en `cobro_fallido` desde el 18-ago (la ventana de
        // llamada de ~3 días antes de que Seal cancele) y entró en `recuperacion`
        // el 21-ago, el mismo día de la cancelación, con caducidad el 28. Esa
        // semana pasaron 60 leads de `recuperacion` por la cola en silencio: el
        // único que además puso un mensaje en #n8n-errors fue este, y solo porque
        // el aviso seguía aquí. Era duplicación, no cobertura.
        //
        // Lo que motivó el aviso en julio ("35 se fueron así y no produjeron señal
        // en ninguna parte, ~987 €/mes") sigue siendo verdad de aquel julio, y se
        // resolvió construyendo la cola. El aviso se quedó encendido detrás.
        //
        // ✅ DECIDIDO 2026-10-14 (Juan): estas bajas SÍ reciben email, además de la
        // llamada. No sale de aquí sino del cron diario subscription-notices
        // (lib/cancel-notice.ts), que espera a que soporte haya podido deshacer
        // la baja y relee Seal antes de avisar. Lo de abajo queda como historia.
        //
        // 🔶 PENDIENTE DE DECIDIR (Kiko): la tabla `cancellations` NO se escribe
        // desde aquí, así que estas bajas no entran en el win-back automático de
        // `api/cron/winback` (d14/d30). NO lo he cableado a propósito: la CS
        // Platform ya está LLAMANDO a este cliente, y añadir el correo automático
        // encima es contactarle dos veces por lo mismo. Es una decisión de negocio
        // (llamada, correo, o los dos y en qué orden), no un cable que falte.
        break;
      // Four documented Seal topics that fell through to `default` until
      // 2026-07-28, i.e. a console.warn and nothing else. Seal's topic list is
      // subscription/{created,updated,paused,resumed,reactivated,expired,
      // payment_method_updated,shipping_address_updated,cancelled}. All four are
      // pure cache refreshes, idempotent, and already covered by REPLAY_SAFE.
      //
      // `resumed` and `reactivated` are the ones that mattered: Seal fires
      // resumed for the `resume` action and reactivated for `reactivate`, so
      // WITHOUT these a subscription brought back to life anywhere other than our
      // own resume route (Seal's admin, Seal's portal) left our cache reading
      // 'paused' or 'expired' forever. Terminal-looking states may never be
      // followed by another event for that sub, so nothing would have healed it.
      //
      // `payment_method_updated` is the other half of the dunning loop: it is the
      // signal that the customer fixed the card we just emailed them about.
      case "subscription.resumed":
      case "subscription.reactivated":
        await syncSubscription(sub);
        // Quien vuelve también recibe su código de referido si no lo tenía
        // (2026-10-19). Solo reserva; nunca lanza.
        await reserveCodeForActiveSub(sub);
        // Una sub que vuelve a estar activa puede ser donde esperan los 10 € de un
        // referido (2026-10-10): el cron la vuelve a mirar en su pasada siguiente
        // en vez de dentro de días. Solo adelanta la mirada; nunca aplica.
        await consumeReferralRewardsForSub(sub);
        // Seguimiento de una reactivación o reanudación desde el portal: espera a
        // que Seal regenere el calendario (lib/reactivation.ts).
        after(() => runAsBackgroundJob(() => applyFollowupSafe(sub)));
        break;
      case "subscription.shipping_address_updated":
        await syncSubscription(sub);
        break;
      case "subscription.payment_method_updated":
        await syncSubscription(sub);
        // Closes the dunning loop. The flow triggered by `payment_failed` sends a
        // last-chance email 48 h later, and this is the only signal that says
        // "they already fixed it, stop". Filter the flow on it.
        await trackPaymentFixedSafe(sub);
        break;
      // READ THIS BEFORE TRUSTING THIS CASE. Subscribed in Seal since 2026-07-23
      // (webhook id 129549), and it fires for an API pause but NOT for a customer
      // pause in Seal's own portal. Measured, not guessed:
      //
      //  - Three CUSTOMER pauses after that date (2026-07-23 14:31, 2026-07-23
      //    15:36, 2026-07-26 12:06) produced ZERO rows for this topic in
      //    webhook_log, while a subscription/updated landed one second after each.
      //  - A MERCHANT pause via the API (probe on sub 14692586, 2026-07-29
      //    10:03:08) delivered subscription/paused at 10:03:09, 1s later.
      //
      // The reservation insert runs after the HMAC check but before this switch
      // and records ANY topic, so the absence in the customer case is absence of
      // delivery, not a logging gap. So if you test this by pausing through the
      // API you will see the event arrive and wrongly conclude the case is enough.
      //
      // It isn't: the pauses that cost money are the customer ones, and those are
      // only observable as subscription/updated. That is why the notification
      // hangs off the active -> paused transition inside syncSubscription rather
      // than off this case. The transition guard means one pause produces exactly
      // one alert whichever topic (or both) happens to arrive.
      case "subscription.paused":
        await syncSubscription(sub);
        break;
      case "billing_attempt.succeeded": {
        // Charge succeeded → next ship moved. Refresh the cache.
        // (The comment that used to sit here said this topic "isn't subscribed
        // today". It is now: 74 delivered between 2026-07-22 and 2026-07-27.)
        await syncSubscription(sub);
        await consumeRetentionDiscountSafe(sub);
        // Retira el crédito del Discovery Set tras la renovación que lo cobró.
        await discoveryRenewalCreditOnSealEvent(sub);
        await consumeReferralRewardsForSub(sub);
        // Un Adelantar rechazado que Seal acaba de cobrar (ver subscription.updated).
        if (hasRecentManualSuccess(sub)) {
          after(() => runAsBackgroundJob(() => handleLateManualSuccessSafe(sub)));
        }
        // Se acaba de cobrar la 2.ª entrega de una sub con la baja pedida durante la
        // permanencia (2026-11-30): ahora sí se cancela (lib/scheduled-cancel.ts).
        after(() => runAsBackgroundJob(() => runScheduledCancellationSafe(sub)));
        break;
      }
      case "billing_attempt.failed": {
        // The retention moment. Seal retries 4 times on consecutive days,
        // emails the customer each time from a template we don't control whose
        // CTA is a magic link into Seal's portal, and then auto-cancels:
        // 35 subscriptions in July 2026 alone (~987 €/month). We now speak
        // first, with our own email and a CTA into the portal.
        //
        // Order matters: refresh the cache BEFORE the trigger so a customer who
        // clicks through immediately sees current state, and keep the trigger
        // last so a Klaviyo problem can't cost us the cache update.
        await syncSubscription(sub);
        // Por si Seal algún día SÍ manda este topic para un cobro manual: el
        // rescate del Adelantar ignora los cobros programados (no tienen
        // triggered_manually), así que aquí no hace nada en el caso normal.
        if (hasRecentManualFailure(sub)) {
          after(() => runAsBackgroundJob(() => handleManualChargeFailureSafe(sub)));
        }
        // Seal calls the attempt `failed_billing_attempt` on this topic (and
        // `processed_billing_attempt` on the succeeded one). Verified against a
        // real payload 2026-07-29: { id, date, status: "error", completed_at,
        // number_of_tries }. `number_of_tries` is the dunning counter, 1-4, which
        // is what lets the email say how many chances are left before Seal
        // cancels. There is no `error_message` on this object, so the copy has to
        // stay generic about the cause.
        const attempt = (payload as { failed_billing_attempt?: SealFailedAttempt })
          .failed_billing_attempt;
        // The gateway's own words are NOT on failed_billing_attempt. They are on
        // the matching entry of the sub's `billing_attempts` array, which the same
        // payload carries. Pull it across so Klaviyo can segment "expired card"
        // from "gateway declined", which need different copy.
        const gatewayMessage =
          (sub.billing_attempts ?? []).find((a) => Number(a.id) === Number(attempt?.id))
            ?.error_message || null;
        const outcome = await fireDunningTrigger(sub, { ...attempt, error_message: gatewayMessage });
        // Do NOT discard the outcome. fireDunningTrigger never throws by design,
        // so without this a broken dunning path would return 200 and say nothing,
        // which is the exact failure mode this whole change exists to remove: the
        // TODO that sat here for months was silent too. `already_fired_this_cycle`
        // is the healthy steady state (Seal retries 4 times, we mail once), so it
        // is not an alert.
        if (!outcome.fired && outcome.reason !== "already_fired_this_cycle") {
          alertSlackError({
            path: "/api/webhooks/seal",
            code: `dunning_not_fired:${outcome.reason}`,
            msg:
              `Cobro fallido recibido y NO se avisó al cliente (${outcome.reason}). ` +
              `Seal cancela la suscripción al cuarto intento, quedan ~3 días. ` +
              `Sub ${sub?.id ?? "?"}.`,
          });
        }

        // AVISO A LOS HUMANOS: ya no va por Slack (Kiko, 2026-07-31).
        //
        // Del 29 al 31 de julio esto posteaba a #server-errors desde el tercer
        // intento. Funcionaba, pero estaba en el sitio equivocado: un canal de
        // errores no es una cola de trabajo. Nadie es responsable de un mensaje
        // de Slack, no se puede saber si alguien lo atendió, y el aviso moría
        // con el scroll.
        //
        // Ahora esa señal vive en la CS Platform del dashboard, como cuarta
        // cola de llamadas (`cobro_fallido`), que es donde trabaja el equipo de
        // Antonio: tiene dueño, guion, intentos, caducidad y una métrica de
        // cuántos cobros se salvaron. La alimenta `etl/crm_ingest.py` leyendo
        // los `billing_attempts` de la API de Seal cada 15 minutos, así que NO
        // depende de este webhook y no hay nada que mantener aquí.
        //
        // Lo de arriba (el evento `payment_failed` de Klaviyo que avisa al
        // CLIENTE, y el alertSlackError de cuando ese aviso NO sale) se queda
        // exactamente como estaba: eso sí es un fallo nuestro y sí es de
        // #server-errors.
        break;
      }
      default:
        console.warn(`[seal-webhook] unhandled topic ${eventType}`);
        // Alert, don't just log (2026-07-28). An unhandled topic is precisely
        // the bug class this whole change exists to close: a `break` with a TODO
        // sat in billing_attempt.failed for months and nothing ever said so.
        //
        // It also covers the one thing we can't verify from here: the exact
        // topic string. webhook_log proves Seal sends `billing_attempt/succeeded`
        // (74 of them), so `billing_attempt/failed` is the obvious counterpart,
        // but BACKEND_CONTRACT.md:579 calls it "billing.attempt.failure". If the
        // header turns out to be something else, the case below never matches
        // and we'd be back to silence. This turns that into a Slack ping the
        // first time Seal sends it, and the stored payload has the rest.
        //
        // alertSlackError dedupes by (path, code) for 60 s, so a burst of an
        // unknown topic posts once, not a thousand times.
        alertSlackError({
          path: "/api/webhooks/seal",
          code: "unhandled_topic",
          msg: `Seal envió el topic "${eventType}" y no lo maneja nadie. Revisa el switch y webhook_log.payload.`,
        });
    }
    await sb
      .from("webhook_log")
      .update({ processed_at: new Date().toISOString() })
      .eq("provider", "seal")
      .eq("event_id", eventId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(`[seal-webhook] handler failed for ${eventType}`, err);
    // Reservation policy on failure (audit 2026-07-06): Seal's redelivery
    // carries the SAME body → same hash → it would die on dedup:true, so a kept
    // reservation makes "return 500 so Seal redelivers" a guaranteed no-op and
    // a lost cancel/pause left the cache 'active' FOREVER (terminal events may
    // never be followed by another event for that sub).
    //
    // Split by topic:
    // - REPLAY-SAFE topics (cancelled/expired/paused/billing_attempt.succeeded):
    //   handlers are idempotent (cache upsert; retention-discount removal
    //   no-ops on replay) → RELEASE the un-processed reservation so the
    //   redelivery actually reprocesses.
    // - subscription.created/updated KEEP the reservation:
    //   applyReanchorIfPending → seal.reanchorCadence is a real NON-idempotent
    //   Seal mutation; a replay after partial failure would OVER-SHIFT the
    //   billing schedule. Their cache side self-heals on the next event and
    //   the re-anchor intent is driven by the bounded cron drain.
    const REPLAY_SAFE = new Set([
      "subscription.cancelled",
      "subscription.expired",
      "subscription.paused",
      // Pure cache refreshes, idempotent by construction.
      "subscription.resumed",
      "subscription.reactivated",
      "subscription.payment_method_updated",
      "subscription.shipping_address_updated",
      "billing_attempt.succeeded",
      // billing_attempt.failed is replay-safe too: syncSubscription is an
      // idempotent cache upsert and fireDunningTrigger is guarded by an
      // email_logs row per (sub, 5-day cycle), so a redelivery can't double-mail
      // the customer. Releasing matters here — if the Shopify lookup inside
      // syncSubscription blips, we'd otherwise lose the dunning signal for a
      // whole retry day.
      "billing_attempt.failed",
    ]);
    if (REPLAY_SAFE.has(topic)) {
      const { error: releaseErr } = await sb
        .from("webhook_log")
        .delete()
        .eq("provider", "seal")
        .eq("event_id", eventId)
        .is("processed_at", null);
      if (releaseErr) {
        console.error("[seal-webhook] failed to release reservation", releaseErr.message);
      }
    }
    return NextResponse.json({ error: "handler_failed" }, { status: 500 });
  }
}

/**
 * Verify Seal's HMAC-SHA256 signature. Seal's docs reference a PHP helper but
 * don't pin hex vs base64, so we accept either encoding (constant-time).
 */
function verifySealSignature(
  rawBody: string,
  signature: string | null,
  secret: string,
): boolean {
  if (!signature) return false;
  const hex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const b64 = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  return safeEqual(signature, hex) || safeEqual(signature, b64);
}

/**
 * Parse for storage only. The reservation insert runs BEFORE the route parses
 * the body for real, so a malformed payload must degrade to a NULL audit column,
 * never break dedup (the strict parse right after still returns 400).
 */
function safeJson(raw: string): unknown {
  try {
    // Strip NUL bytes. Postgres refuses \u0000 inside jsonb ("unsupported Unicode
    // escape sequence"), and that error would surface on the reservation INSERT,
    // whose only handled error code is 23505 (unique violation). Every other code
    // falls through and the request proceeds WITHOUT a dedup reservation, so a
    // stray control character in a customer's address could disable dedup for
    // that event. The audit column gives way, never the reservation.
    return JSON.parse(raw.replace(/\u0000/g, ""));
  } catch {
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * If there's a pending re-anchor intent for this subscription, preserve the
 * customer's prior next-ship date: skip every regenerated pending attempt that
 * falls BEFORE preserve_date so the next charge holds on (or after) it.
 *
 * Idempotent + anti-loop: the skip itself fires another subscription/updated;
 * on that re-entry there are no early attempts left, so we just clear the
 * intent and stop. Re-reads live Seal state (the webhook payload may be a
 * mid-regeneration snapshot).
 */
async function applyReanchorIfPending(subFromEvent?: SealSubscription | null): Promise<void> {
  // NUNCA LANZA (14-oct-2026). Se llama a mitad del handler, y una excepción aquí se
  // saltaba todo lo de después: el consumo del 15%, del crédito Discovery y de las
  // recompensas de referidos, y el rescate del Adelantar. La reserva del evento ya está
  // hecha, así que la reentrega de Seal se deduplicaba y eso quedaba para los crons
  // diarios. Lo que no se haga aquí lo remata `reanchor-drain`.
  try {
    await applyReanchorIfPendingUnsafe(subFromEvent);
  } catch (e) {
    console.error("[seal-webhook] reanchor failed (lo remata reanchor-drain)", {
      sealSubId: subFromEvent?.id,
      msg: e instanceof Error ? e.message : String(e),
    });
  }
}

async function applyReanchorIfPendingUnsafe(subFromEvent?: SealSubscription | null): Promise<void> {
  const sealSubId = subFromEvent?.id;
  if (!sealSubId) return;

  const sb = supabaseAdmin();
  const { data: intent } = await sb
    .from("subscription_reanchor_intents")
    .select("customer_id, preserve_date, status, created_at, updated_at, exact")
    .eq("seal_subscription_id", String(sealSubId))
    .eq("status", "pending")
    .maybeSingle();
  if (!intent) return;

  const preserve = String(intent.preserve_date).slice(0, 10);

  // Cutoff guard — never re-anchor onto a date already inside 24h.
  //
  // Dropping the intent is right for a normal plan change: the preserved date is
  // the one the customer already had, so letting it stand changes nothing. It is
  // NOT harmless for a `fromNext` change from the WhatsApp bot, where the intent is
  // the ONLY thing holding the schedule to the date the bot promised — Seal
  // regenerates on "last completed charge + interval" and can land EARLIER. Clearing
  // it there means the customer is charged before the date they agreed to, and the
  // only reason we used to find out was the customer telling us.
  //
  // We still clear it (re-anchoring into the cutoff would move a shipment already
  // being picked), but we say so out loud so support can reschedule by hand the same
  // day. `incidents`, not the 5xx firehose: this needs a human, not a graph.
  if (isWithinCutoff(`${preserve}T13:00:00Z`)) {
    await sb
      .from("subscription_reanchor_intents")
      .delete()
      .eq("customer_id", intent.customer_id)
      .eq("seal_subscription_id", String(sealSubId));
    console.warn("[seal-webhook] reanchor cleared (within cutoff)", { sealSubId, preserve });
    alertSlackNotice({
      title: "Re-anclaje descartado por el corte de 24h",
      icon: ":warning:",
      channel: "incidents",
      fields: {
        suscripcion: String(sealSubId),
        cliente: intent.customer_id,
        "fecha prometida": preserve,
        "que revisar":
          "Seal puede cobrar antes de esa fecha. Comprobar el proximo cobro y reprogramarlo a mano si hace falta.",
      },
    });
    return;
  }

  // Read fresh state — the payload may be mid-regeneration.
  const sub = await seal.getSubscriptionById(Number(sealSubId));
  if (!sub) return; // transient; another webhook (or the cron/dashboard) retries

  const firstPending = getNextBillingAttempt(sub);
  if (!firstPending) {
    // Regen hasn't surfaced attempts yet (0 pending) — leave the intent for
    // the next webhook / cron / dashboard poll.
    console.log("[seal-webhook] reanchor waiting for regen", { sealSubId, preserve });
    return;
  }

  const firstDay = firstPending.date.slice(0, 10);
  const times = intent as { created_at: string | null; updated_at: string | null; exact: boolean | null };

  // Intención EXACTA de «Tu plan» con Seal pasado del objetivo (10-nov-2026): al acortar,
  // Seal salta un ciclo si `ancla + frecuencia nueva` ya ha pasado. Se tira hacia atrás hasta
  // el objetivo, con el cerrojo, como el re-anclaje de debajo. No se borra: se cierra en una
  // lectura posterior con `reanchorConverged`. Ver `reanchorNeedsPullBack`.
  if (reanchorNeedsPullBack(sub, firstDay, preserve, times)) {
    const back = await tryWithPlanLock(String(intent.customer_id), Number(sealSubId), "reanchor-webhook", () =>
      seal.pullCadenceBackTo(Number(sealSubId), preserve),
    );
    if (!back.ran) {
      console.log("[seal-webhook] reanchor: otro tiene el cerrojo, se salta", { sealSubId, reason: back.reason });
      return;
    }
    console.log("[seal-webhook] reanchor pulled schedule back", { sealSubId, preserve, moved: back.value, from: firstDay });
    if (back.value > 0) {
      await sb
        .from("subscription_reanchor_intents")
        .update({ updated_at: new Date().toISOString() })
        .eq("customer_id", intent.customer_id)
        .eq("seal_subscription_id", String(sealSubId))
        .eq("created_at", intent.created_at as string);
    }
    return;
  }

  if (firstDay >= preserve) {
    // Converged: the next charge is on/after the preserved date and the whole
    // cadence was shifted with it. Done — clear the intent. (This is also the
    // re-entry after our own reschedules fire another subscription/updated.)
    //
    // Salvo la igualdad exacta con una intención recién armada: puede ser el calendario
    // VIEJO en una lectura atrasada, ver `reanchorConverged`. Se deja para después.
    if (!reanchorConverged(firstDay, preserve, times)) {
      console.log("[seal-webhook] reanchor: igualdad con intención reciente, se espera", { sealSubId, preserve });
      return;
    }
    await sb
      .from("subscription_reanchor_intents")
      .delete()
      .eq("customer_id", intent.customer_id)
      .eq("seal_subscription_id", String(sealSubId))
      .eq("created_at", intent.created_at as string);
    console.log("[seal-webhook] reanchor converged", { sealSubId, preserve, nextCharge: firstDay });
    return;
  }

  // Seal anchored earlier than preserve → shift the whole regenerated schedule
  // forward so the next charge lands on preserve and the new cadence runs from
  // there. reanchorCadence fires more subscription/updated events; on re-entry
  // firstDay === preserve, so we converge and clear the intent.
  //
  // Con el cerrojo de la sub (14-oct-2026): esas mismas re-entradas llegan MIENTRAS se
  // mueve, ven el primer cobro sin mover todavía y lo volvían a desplazar todo. Si otro
  // lo tiene, se salta: ese otro lo está haciendo.
  const res = await tryWithPlanLock(String(intent.customer_id), Number(sealSubId), "reanchor-webhook", () =>
    seal.reanchorCadence(Number(sealSubId), preserve),
  );
  if (!res.ran) {
    console.log("[seal-webhook] reanchor: otro tiene el cerrojo, se salta", { sealSubId, reason: res.reason });
    return;
  }
  console.log("[seal-webhook] reanchor shifted schedule", { sealSubId, preserve, moved: res.value, from: firstDay });
  // La hora del movimiento (21-oct-2026): la intención no se suelta hasta que la fecha aguanta
  // `REANCHOR_STABLE_MS` desde aquí, por si Seal vuelve a regenerar. El drain ya lo hacía.
  if (res.value > 0) {
    await sb
      .from("subscription_reanchor_intents")
      .update({ updated_at: new Date().toISOString() })
      .eq("customer_id", intent.customer_id)
      .eq("seal_subscription_id", String(sealSubId))
      .eq("created_at", intent.created_at as string);
  }
}

/** Seal's attempt object on billing_attempt/* payloads. Verified 2026-07-29. */
interface SealFailedAttempt {
  id?: number;
  date?: string;
  status?: string;
  completed_at?: string;
  /** 1-4. Seal cancels the subscription after the fourth failure. */
  number_of_tries?: number;
}

/**
 * The subscription an incoming Seal webhook is about.
 *
 * THE BUG THIS FIXES (2026-07-29). Every handler in this file used to read
 * `payload.subscription`. Seal does not send that. It sends the subscription
 * object FLAT at the top level: { id, email, status, items, billing_attempts,
 * log, failed_billing_attempt, customer_id, … }. So `payload.subscription` was
 * `undefined` on every event, `syncSubscription` returned on its `if (!s)` guard,
 * and the ENTIRE webhook was a silent no-op for its whole life, for every topic.
 *
 * How we know, from webhook_log.payload (the audit column added the day before,
 * which is the only reason this was findable):
 *  - 59 of 59 stored payloads are flat. Zero have a nested `subscription` key.
 *  - Mean handler time was 7-16 ms across every topic. A handler that really did
 *    a Shopify GraphQL lookup plus a Supabase upsert cannot run in 9 ms.
 *
 * What silently never happened: the subscriptions cache was only ever written by
 * Hub visits, the re-anchor only ever landed via the Hub drain and the cron, and
 * the retention-discount retirement only ever via the daily sweep. Those all had
 * independent backstops, which is exactly why nobody noticed for months.
 *
 * The nested shape is still accepted first, in case Seal ever ships what its docs
 * imply, or a future payload wraps it.
 */
function subFromPayload(payload: unknown): SealSubscription | null {
  const p = payload as { subscription?: SealSubscription } & Partial<SealSubscription>;
  if (p?.subscription?.id) return p.subscription;
  // Flat shape: require BOTH id and email so a stray object can't be mistaken for
  // a subscription. Every real payload has both.
  if (p?.id && p?.email) return p as SealSubscription;
  return null;
}

/**
 * The customer updated their payment method. Fire it into Klaviyo so the dunning
 * flow can filter out anyone who has already solved the problem.
 *
 * Best-effort: a Klaviyo hiccup must not fail the cache refresh that already
 * happened, and the worst case is one unnecessary last-chance email.
 */
async function trackPaymentFixedSafe(sub: SealSubscription): Promise<void> {
  const email = (sub.email ?? "").trim().toLowerCase();
  if (!email) return;
  try {
    await klaviyo.trackEvent("payment_method_updated", email, {
      sealSubscriptionId: String(sub.id),
      cardExpiryMonth: sub.card_expiry_month || null,
      cardExpiryYear: sub.card_expiry_year || null,
    });
  } catch (err) {
    console.warn("[seal-webhook] payment_method_updated klaviyo event failed", {
      sealId: sub.id,
      msg: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * (Retirada el 2026-08-22, LIT-354.) Aquí vivía `notifyDunningCancelSafe`, que
 * posteaba a Slack cuando Seal cancelaba una suscripción por cobros fallidos.
 *
 * Se ha quitado, no movido: la señal ya tiene dueño en la cola `recuperacion` de la
 * CS Platform, y el aviso era duplicación. El razonamiento y la verificación en prod
 * están en el `case "subscription.cancelled"` de arriba.
 *
 * Si algún día hace falta volver a avisar de esto por Slack, la detección iba por el
 * array `log` de Seal (`/payment could(n.t| not) be processed/i`), que es el único
 * campo que nombra al actor: `cancellation_reason` viene vacío en TODOS los payloads
 * de cancelación que tenemos guardados, así que no sirve.
 */

/**
 * A pause became visible to us. Two jobs, both best-effort:
 *
 *  1. Tell us on Slack. For a year the only way to learn about a pause was to
 *     page through the Seal API by hand.
 *  2. Fire a Klaviyo event so the customer can be walked back to the portal to
 *     resume (POST /api/subscription/resume). Nothing sends until someone
 *     switches the flow on in Klaviyo, so this is inert-but-ready.
 *
 * Called from syncSubscription on the active -> paused TRANSITION, not from the
 * subscription.paused case. See the comment there for why.
 *
 * Never throws: the cache upsert already happened and is the part that matters.
 */
async function notifyPausedSafe(sub?: SealSubscription): Promise<void> {
  if (!sub?.id) return;
  const sealId = String(sub.id);
  try {
    alertSlackNotice({
      title:
        "Suscripción PAUSADA (la pausa no existe en nuestro portal, viene del portal nativo de Seal)",
      fields: {
        seal_subscription_id: sealId,
        importe: `${sub.total_value ?? "?"} ${sub.currency ?? ""}`.trim(),
        cadencia: sub.delivery_interval,
        pausada_el: sub.paused_on,
      },
    });
    const email = (sub.email ?? "").trim().toLowerCase();
    if (email) {
      await klaviyo.trackEvent("subscription_paused", email, {
        sealSubscriptionId: sealId,
        pausedOn: sub.paused_on || null,
        amount: sub.total_value ?? null,
        currency: sub.currency ?? "EUR",
      });
    }
  } catch (err) {
    console.warn("[seal-webhook] paused notification failed (non-fatal)", {
      sealId,
      msg: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Retire the cancel-flow 15% retention discount once its first (discounted)
 * charge has landed. Best-effort wrapper: never throws, so a transient Seal
 * failure can't fail the whole webhook (which, on subscription/updated, would
 * be swallowed by dedup on redelivery anyway). The daily cron sweep
 * (/api/cron/retention-discount-sweep) is the guaranteed backstop. The real
 * logic + guards live in lib/retention-discount.
 */
async function consumeRetentionDiscountSafe(subFromEvent?: SealSubscription | null): Promise<void> {
  const sealSubId = subFromEvent?.id;
  if (!sealSubId) return;
  try {
    await consumeRetentionDiscountIfCharged(sealSubId);
  } catch (e) {
    console.error("[seal-webhook] retention discount consume failed (cron will retry)", {
      sealSubId,
      msg: e instanceof Error ? e.message : String(e),
    });
  }
}

/**
 * Mirror Seal subscription state into Supabase for fast portal queries.
 */
async function syncSubscription(s: SealSubscription | null): Promise<void> {
  if (!s) return;

  // Fast path: Seal's payload carries `customer_id`, and it IS the Shopify
  // customer id. Verified 2026-07-29 against six live events, all six matching the
  // customer_id already in our cache. Using it skips a Shopify GraphQL round trip
  // per event (~4k Seal events a month) and removes the failure mode where a
  // Shopify blip made the webhook 500 and lose the event.
  //
  // BUT it is only a SHORTCUT, never an authority. `subscriptions.customer_id` is
  // the portal's authorization key: verifyOwnershipFast grants the mutation fast
  // path on the mere existence of a (customer_id, seal_subscription_id) row, so an
  // unverified id must not be able to decide who owns a subscription. Concretely,
  // if Seal's customer_id ever disagreed with the row we already have (support
  // fixing a checkout email typo is the documented way that happens, see the 23505
  // re-home below), trusting the payload would move the row AWAY from the real
  // owner, and the re-home branch written to repair that reassignment would be the
  // thing performing it.
  //
  // So: take the shortcut only when it agrees with what we already know, or when
  // we know nothing yet. On any disagreement, fall through to the email lookup,
  // which is the path that follows the corrected email and is allowed to re-home.
  // Raised by review; the 6/6 sample could not have caught it, because a cached row
  // only exists for subs whose owner reached the Hub, i.e. the already-agreeing ones.
  const idFromPayload = String(
    (s as SealSubscription & { customer_id?: string }).customer_id ?? "",
  );
  // `/^\d+$/` alone would accept "0" (a sub with no Shopify customer linked) and
  // pile every such sub into one bogus bucket under customer_id "0".
  if (/^\d+$/.test(idFromPayload) && idFromPayload !== "0") {
    const { data: existing } = await supabaseAdmin()
      .from("subscriptions")
      .select("customer_id")
      .eq("seal_subscription_id", String(s.id))
      .maybeSingle();
    const known = existing?.customer_id ? String(existing.customer_id) : null;
    if (!known || known === idFromPayload) {
      await writeSubscriptionCache(s, idFromPayload);
      return;
    }
    console.warn(
      "[seal-webhook] payload customer_id disagrees with cached owner, using the email lookup",
      { sealId: s.id, fromPayload: idFromPayload, cached: known },
    );
  }

  // Slow path: no usable customer_id in the payload, or it contradicts the cache →
  // resolve by email, as before.
  const { shopifyAdmin } = await import("@/lib/shopify-admin");
  const customer = await shopifyAdmin
    .graphql<{ customers: { edges: Array<{ node: { id: string } }> } }>(
      `query findByEmail($q: String!) { customers(first: 1, query: $q) { edges { node { id } } } }`,
      { q: `email:"${s.email.replace(/"/g, '\\"')}"` },
    );
  // Intentionally NO `.catch(() => null)`: a THROWN Shopify error (network / 5xx
  // / throttle, after shopify-admin's own retries) must propagate so the seal
  // webhook returns 500 and Seal REDELIVERS. Swallowing it silently dropped a
  // subscription.cancelled/paused/updated event on a transient blip, leaving the
  // cache stale-'active'. A genuine "customer not found" is empty edges (not a
  // throw) and is handled by the guard below.
  const customerGid = customer?.customers?.edges?.[0]?.node?.id;
  if (!customerGid) {
    console.warn(`[seal-webhook] no Shopify customer for Seal sub ${s.id}`);
    return;
  }
  const customerId = customerGid.replace(/^gid:\/\/shopify\/Customer\//, "");
  await writeSubscriptionCache(s, customerId);
}

/**
 * Upsert the Supabase cache row for one subscription, and fire the pause
 * notification on the active -> paused transition. Split out of syncSubscription
 * so both the customer_id fast path and the email slow path share it.
 */
async function writeSubscriptionCache(s: SealSubscription, customerId: string): Promise<void> {
  const sb = supabaseAdmin();
  const mapped = mapToSubscription(s, customerId);
  const nextStatus = mapStatus(s);

  // Previous cached status, read BEFORE the upsert overwrites it, so we can spot
  // the active -> paused transition. This is the only way we find out about the
  // pauses that matter: Seal delivers subscription/paused for an API pause but NOT
  // for a customer pause in its own portal (see that case above), and a customer
  // pause only ever shows up as subscription/updated. Best-effort read: a miss
  // just means no alert, never a failed webhook.
  let prevStatus: string | null = null;
  if (nextStatus === "paused") {
    const { data: prevRow } = await sb
      .from("subscriptions")
      .select("status")
      .eq("seal_subscription_id", String(s.id))
      .maybeSingle();
    prevStatus = (prevRow?.status as string | undefined) ?? null;
  }

  const cacheRow = {
    customer_id: customerId,
    seal_subscription_id: String(s.id),
    box_count: mapped.boxCount,
    frequency: normalizeFrequency(s.delivery_interval),
    // Flavor mix: the SUMMARY ("2× Lemon · 1× Watermelon"), not the dominant label.
    // A single-flavor sub still yields "Salty Lemon" byte-for-byte, so no existing
    // row churns and nothing reading this column changes behaviour.
    flavor: mapped.flavorSummary,
    composition: mapped.composition,
    shape: mapped.shape,
    line_count: mapped.lines.length,
    charge_total_cents: mapped.chargeTotalCents,
    next_ship_date: mapped.nextShipDate,
    next_box_number: mapped.nextBoxNumber,
    status: nextStatus,
    updated_at: new Date().toISOString(),
  };
  const { error: upsertErr } = await sb.from("subscriptions").upsert(
    cacheRow,
    // Multi-sub: one cache row per (customer, sub) — composite matches the
    // subscriptions PK after the flip, so each sub's webhook upserts its own row.
    { onConflict: "customer_id,seal_subscription_id" },
  );
  if (upsertErr) {
    // 23505 against the standalone UNIQUE(seal_subscription_id): the sub now
    // resolves to a DIFFERENT customer (support fixed a checkout email typo →
    // duplicate-account reassignment). The composite onConflict doesn't match
    // that row, so the insert collides with the old owner's row. Silently
    // dropping this (the pre-audit behaviour) left the cache pointing at the
    // OLD customer forever: verifyOwnershipFast kept passing for the old
    // account and the new one never got a fast-path. Re-home the row.
    if (upsertErr.code === "23505") {
      const { error: rehomeErr } = await sb
        .from("subscriptions")
        .update(cacheRow)
        .eq("seal_subscription_id", String(s.id));
      if (rehomeErr) {
        throw new Error(
          `subscriptions cache re-home failed for sub ${s.id}: ${rehomeErr.message}`,
        );
      }
      console.log(
        `[seal-webhook] cache row re-homed to customer ${customerId} for sub ${s.id} (email reassignment)`,
      );
    } else {
      // Propagate: the webhook 500s and the failure is visible instead of a
      // silently stale cache (the {error} used to be discarded entirely).
      throw new Error(`subscriptions cache upsert failed for sub ${s.id}: ${upsertErr.message}`);
    }
  }

  // Pause detection, by transition. Fires at most once per pause: after this the
  // cache reads 'paused', so the next event for the same sub finds
  // prevStatus === 'paused' and stays quiet. Runs for EVERY topic that carries the
  // subscription, which is what makes it work at all given that
  // subscription/paused never arrives. Deliberately after the upsert: if the
  // cache write failed we've already thrown, and alerting about a state we didn't
  // manage to persist would be lying.
  if (nextStatus === "paused" && prevStatus !== "paused") {
    await notifyPausedSafe(s);
  }
}
