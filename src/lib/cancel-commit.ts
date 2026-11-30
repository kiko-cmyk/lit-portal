import { awardDrops } from "@/lib/drops";
import { klaviyo } from "@/lib/klaviyo";
import { seal, type SealSubscription } from "@/lib/seal";
import { supabaseAdmin } from "@/lib/supabase";
import { ApiHttpError } from "@/lib/api-helpers";
import type { CancelStep4Response } from "@/lib/types";

/**
 * El cierre de una baja (el paso 4 del asistente), compartido desde el 2026-11-30 por:
 *  - la ruta de baja (`/api/subscription/cancel`, paso 4), cuando se cancela al momento;
 *  - la baja aplazada de la permanencia de 2 entregas (lib/scheduled-cancel.ts), que lo
 *    ejecuta cuando Seal cobra la 2.ª entrega, sin el cliente delante.
 *
 * El código es el que vivía en la ruta, movido tal cual: fila `committing` ANTES de Seal,
 * cancelar en Seal, comprobar que de verdad quedó CANCELLED, Drops, `cancel_count`, fila
 * `confirmed`, sesiones, caché y el evento de Klaviyo. Ver los comentarios de cada paso.
 */

const HOLD_DAYS = 90;

/**
 * Fire a Klaviyo event with a few retries. The cancel route used to call
 * `klaviyo.trackEvent(...)` fire-and-forget (no await, error swallowed), so a
 * transient Klaviyo hiccup — or the Vercel function freezing right after Seal
 * — silently dropped the confirmation event. We now await with retries; the
 * caller still treats a final failure as best-effort (logged for backfill).
 */
export async function trackEventWithRetry(
  event: Parameters<typeof klaviyo.trackEvent>[0],
  email: string,
  properties: Record<string, unknown>,
  attempts = 3,
): Promise<void> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      await klaviyo.trackEvent(event, email, properties);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** La fila de `cancellations` que se cierra (pending/committing del asistente, o `scheduled`). */
export interface CancelInflightRow {
  id: string;
  status?: string | null;
  cancel_count_at_event: number | null;
  drops_release_at: string | null;
  effective_last_ship_date: string | null;
}

export interface CommitCancellationInput {
  customerId: string;
  /** La sub ya resuelta y con la propiedad comprobada. */
  sub: SealSubscription;
  email: string;
  /** Las subs del cliente si ya se leyeron (evita otra lectura para `retainsActiveSub`). */
  subsList?: SealSubscription[] | null;
  inflight: CancelInflightRow | null;
  primaryReason?: string | null;
  freeText?: string | null;
  /** Fecha del último envío si no es el próximo cobro pendiente (la baja aplazada: la 2.ª entrega). */
  lastShipDateOverride?: string | null;
  /** Propiedades extra del evento `subscription_cancelled`. */
  eventProps?: Record<string, unknown>;
}

export async function commitCancellation({
  customerId,
  sub,
  email,
  subsList = null,
  inflight,
  primaryReason = null,
  freeText = null,
  lastShipDateOverride = null,
  eventProps = {},
}: CommitCancellationInput): Promise<CancelStep4Response> {
  const sb = supabaseAdmin();

  // Multi-sub (audit 2026-07-06): cancelling ONE sub must not punish the
  // whole account. The Drops hold/reset and the all-sessions purge below only
  // apply when this is the customer's LAST active sub. Live Seal check (the
  // cache can lack second rows); on a Seal blip err toward "retains" — never
  // confiscate or force-logout on uncertainty.
  let retainsActiveSub = false;
  try {
    const all = subsList ?? (await seal.getSubscriptionsByEmail(email));
    retainsActiveSub = all.some(
      (s) => s.status === "ACTIVE" && String(s.id) !== String(sub.id),
    );
  } catch {
    retainsActiveSub = true;
  }

  // 1. Read current state. Reuse the in-flight row's stored ordinal so a
  //    re-drive can never double-count cancel_count.
  const { data: prefs } = await sb
    .from("customer_preferences")
    .select("cancel_count")
    .eq("customer_id", customerId)
    .maybeSingle();
  const priorCancelCount = prefs?.cancel_count ?? 0;
  const cancelOrdinal = inflight?.cancel_count_at_event ?? priorCancelCount + 1;
  const isSecondPlus = cancelOrdinal >= 2;

  const { data: bal } = await sb
    .from("drops_balances")
    .select("balance")
    .eq("customer_id", customerId)
    .maybeSingle();
  const currentBalance = bal?.balance ?? 0;

  // First cancel: 90d Drops hold. 2nd+: immediate reset (no hold). Reuse the
  // stored release date on a re-drive so the hold window doesn't slide.
  // Multi-sub: no hold at all while another sub stays ACTIVE — the customer
  // is still a paying subscriber earning Drops.
  const releaseAt =
    isSecondPlus || retainsActiveSub
      ? null
      : ((inflight?.drops_release_at as string | null) ??
        new Date(Date.now() + HOLD_DAYS * 24 * 60 * 60 * 1000).toISOString());
  const lastShipDate =
    lastShipDateOverride ??
    (inflight?.effective_last_ship_date as string | null) ??
    (sub.billing_attempts ?? []).find(
      (a) => !a.completed_at && !a.status && !a.skipped_on,
    )?.date ??
    null;

  // Audit 2026-05-18 [CRIT]: mark the row `committing` BEFORE talking to
  // Seal, promote to `confirmed` only after the Seal cancel + every
  // dependent write succeed. (See the idempotency note above for why
  // `committing` is now re-driven rather than trusted as done.)
  const committingPatch = {
    status: "committing" as const,
    seal_subscription_id: String(sub.id),
    primary_reason: primaryReason ?? null,
    free_text: freeText ?? null,
    step_completed: 4,
    effective_last_ship_date: lastShipDate ? lastShipDate.slice(0, 10) : null,
    drops_held_at_cancel: isSecondPlus || retainsActiveSub ? 0 : currentBalance,
    drops_release_at: releaseAt,
    cancel_count_at_event: cancelOrdinal,
  };

  let cancellationId: string | null = inflight?.id ?? null;
  if (cancellationId) {
    const { error } = await sb.from("cancellations").update(committingPatch).eq("id", cancellationId);
    if (error) throw new Error(`cancellations pre-commit update failed: ${error.message}`);
  } else {
    const { data: inserted, error } = await sb
      .from("cancellations")
      .insert({ customer_id: customerId, ...committingPatch })
      .select("id")
      .single();
    if (error) throw new Error(`cancellations pre-commit insert failed: ${error.message}`);
    cancellationId = inserted?.id as string;
  }
  if (!cancellationId) throw new Error("cancellations: missing id after pre-commit");

  // Cancel in Seal — skip the call if Seal already has it cancelled (a
  // re-drive of a sub that cancelled fine but never committed downstream).
  // If this fails the row stays `committing` and we surface a hard error.
  if (sub.status !== "CANCELLED") {
    try {
      await seal.cancelSubscription(sub.id, { reason: primaryReason ?? undefined });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[cancel] seal.cancelSubscription failed for sub ${sub.id}: ${msg}`);
      throw new ApiHttpError(502, "seal_cancel_failed", msg);
    }
  }

  // VERIFY Seal actually cancelled before we ever report success. This is
  // THE guard against false confirmations: previously the route returned
  // `cancelled:true` whenever Seal didn't throw, but Seal can answer 200
  // without the sub flipping to CANCELLED. Re-read and require it; if not
  // cancelled we leave the row `committing` and 502 (a retry re-drives).
  const verify = await seal.getSubscriptionById(sub.id);
  const reallyCancelled =
    verify?.status === "CANCELLED" || !!verify?.cancellation_scheduled_for;
  if (!reallyCancelled) {
    console.error(
      `[cancel] post-cancel verify FAILED sub ${sub.id} status=${verify?.status ?? "unknown"} — leaving row committing`,
    );
    throw new ApiHttpError(502, "seal_cancel_unverified", "Seal did not confirm the cancellation");
  }

  // Seal confirmed CANCELLED. Complete every dependent write. All of these
  // are idempotent so the re-drive of a committing row is safe.

  // Drops reset for 2nd+ cancel. awardDrops does NOT dedup internally
  // (lib/drops.ts just inserts), so guard on an existing tagged event.
  // Multi-sub: never reset while another sub stays ACTIVE.
  if (!retainsActiveSub && isSecondPlus && currentBalance !== 0) {
    const { data: existingReset } = await sb
      .from("drops_events")
      .select("id")
      .eq("customer_id", customerId)
      .eq("action", "cancel_reset")
      .filter("metadata->>cancellationId", "eq", cancellationId)
      .maybeSingle();
    if (!existingReset) {
      // dedupKey makes the reset atomic on top of the existingReset guard
      // above: a concurrent re-drive that also read no existing row can't
      // double-deduct (unique index on dedup_key collapses it to one).
      await awardDrops(
        customerId,
        "cancel_reset",
        -currentBalance,
        { reason: "second_plus_cancel", cancellationId },
        `cancel_reset:${cancellationId}`,
      );
    }
  }

  // Set (not increment) cancel_count to this cancel's ordinal — idempotent
  // under re-drive.
  await sb
    .from("customer_preferences")
    .upsert(
      {
        customer_id: customerId,
        cancel_count: cancelOrdinal,
        last_cancelled_at: new Date().toISOString(),
      },
      { onConflict: "customer_id" },
    );

  // Promote to confirmed.
  await sb
    .from("cancellations")
    .update({ status: "confirmed", confirmed_at: new Date().toISOString() })
    .eq("id", cancellationId);

  // ── Block access (2026-06-02): cancelling must end the session. The FE
  // best-effort logout only kills the current device's token; invalidate
  // EVERY session for this customer so they can't keep using the portal on
  // another device. Combined with the data routes already gating on an
  // ACTIVE Seal sub (subscription_not_found), Seal=CANCELLED + no session =
  // no access.
  // Multi-sub: only when this was the LAST active sub — a customer who keeps
  // another ACTIVE sub must stay logged in to manage it.
  if (!retainsActiveSub) {
    const { error } = await sb.from("auth_sessions").delete().eq("customer_id", customerId);
    if (error) console.warn("[cancel] auth_sessions purge failed:", error.message);
  }

  // Invalidate the subscriptions cache so no fast-path reads a stale
  // "active" (it was never updated on cancel before — bug E in the audit).
  await sb
    .from("subscriptions")
    .update({
      status: verify?.cancellation_scheduled_for ? "post_cancel" : "expired",
      updated_at: new Date().toISOString(),
    })
    .eq("customer_id", customerId)
    // Scope to the cancelled sub so a multi-sub customer's OTHER active subs
    // aren't marked expired. No-op for single-sub (the one cache row is this sub).
    .eq("seal_subscription_id", String(sub.id));

  // NOTE on the Shopify SubscriptionContract (decided 2026-06-02 after
  // research): we intentionally do NOT call subscriptionContractCancel here.
  // Seal is the source of truth and owns the contract lifecycle + the
  // customer cancellation email. For a Seal-managed store, cancelling the
  // Shopify contract directly does NOT send a customer email (Shopify's
  // native subscription emails belong to the first-party "Shopify
  // Subscriptions" app, which this store does not use) and risks Seal/Shopify
  // drift. Billing is driven by Seal (it creates the billing attempts), so a
  // Seal cancel stops charges regardless of the mirror contract's status. The
  // customer-facing cancellation email is a Seal notification setting
  // (Seal > Settings > Notifications), not anything this route can send.

  // Fire the Klaviyo subscription_cancelled event with retries (was
  // fire-and-forget). This is for analytics / optional Klaviyo automation —
  // the customer-facing cancellation email comes from Seal, not this event.
  // Best-effort: the cancel is already committed, so a Klaviyo failure is
  // logged, not surfaced. cancellationId lets a flow dedupe on double-fire.
  try {
    await trackEventWithRetry("subscription_cancelled", email, {
      cancellationId,
      primaryReason: primaryReason ?? undefined,
      freeText: freeText ?? undefined,
      cancelCount: cancelOrdinal,
      lastShipDate,
      dropsHeldUntil: releaseAt,
      ...eventProps,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[cancel][klaviyo-event-failed] cancellationId=${cancellationId} customer=${customerId}: ${msg}`,
    );
  }

  const resp: CancelStep4Response = {
    cancelled: true,
    lastShipDate: lastShipDate ?? "",
    dropsHeldUntil: releaseAt,
    cardsKept: 0, // Phase 2
    cancelCount: cancelOrdinal,
    // Lets the FE keep a multi-sub customer logged in (their sessions were
    // preserved above) instead of the single-sub logout+storefront exit.
    retainsActiveSub,
  };
  return resp;
}
