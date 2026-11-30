import { ApiHttpError, withCustomer } from "@/lib/api-helpers";
import { commitCancellation } from "@/lib/cancel-commit";
import { resolveCommitment } from "@/lib/commitment-server";
import { enforceRateLimit } from "@/lib/rate-limit";
import { scheduleCancellation } from "@/lib/scheduled-cancel";
import { seal, type SealSubscription } from "@/lib/seal";
import { shopifyAdmin } from "@/lib/shopify-admin";
import { assertSubscriptionBelongsToCustomer } from "@/lib/sub-guard";
import { verifyOwnershipFast } from "@/lib/sub-ownership";
import { requestedSubIdFrom } from "@/lib/sub-resolve";
import { supabaseAdmin } from "@/lib/supabase";
import type { CancelStep1Response, CancelStep4Response, CancellationReason } from "@/lib/types";

interface CancelBody {
  step: 1 | 2 | 3 | 4;
  primaryReason?: CancellationReason;
  freeText?: string;
  effectiveAfterNextDelivery?: boolean;
  /**
   * Fast-path: when the FE passes the seal subscription id from its cached
   * dashboard state, skip the 33-page Seal pagination scan that used to
   * dominate this route. We still verify ownership against Supabase.
   * Reason: step 4 timed out on Vercel (Juan 2026-05-21 incident — HTTP 500
   * + storefront HTML fallback because Seal scan + cancel exceeded the
   * function budget on a busy account).
   */
  sealSubscriptionId?: number | string;
}

// Valid cancellation reasons — mirrors the `cancellations.primary_reason` CHECK
// in schema.sql. Validated at runtime because `CancellationReason` is a
// compile-time type only: a client can POST anything, and an out-of-set value
// would otherwise reach the insert and blow the CHECK as a 500 instead of a
// clean 400. Must stay in sync with BOTH the DB CHECK and the reasons the UI
// offers (src/components/CancelTakeover.tsx): `dont_like` ("No me gusta") was in
// the UI but missing here and in the CHECK, so choosing it made cancel fail.
const CANCELLATION_REASONS = new Set<string>([
  "too_expensive",
  "too_much_product",
  "not_using_enough",
  "taking_a_break",
  "dont_like",
  "other",
]);

/**
 * POST /apps/portal/api/subscription/cancel
 *
 * Multi-step flow per BACKEND_CONTRACT § 1.1.9:
 *   step 1 → return stats { boxes, cards, drops, monthsInCircle }
 *   step 2 → no-op (FE shows alternatives, may exit)
 *   step 3 → upsert pending cancellation row with reason
 *   step 4 → final commit:
 *            - call Seal cancelSubscription
 *            - if first cancel: 90d Drops hold
 *            - if 2nd+: immediate Drops reset to 0
 *            - increment cancel_count, set last_cancelled_at
 *            - schedule win-back emails (handled by Klaviyo flow on event)
 */
export const POST = withCustomer(async (req, ctx) => {
  const body = (await req.json().catch(() => ({}))) as CancelBody;
  if (![1, 2, 3, 4].includes(body.step)) {
    throw new ApiHttpError(400, "invalid_step", "step must be 1..4");
  }

  // Validate the reason value up front (every insert path uses it). Without this
  // a bogus primaryReason reaches the cancellations CHECK and surfaces as a 500;
  // reject it here as a clean 400. Absent is still allowed (step 3 enforces its
  // own presence check; step 4 inserts null).
  if (body.primaryReason !== undefined && !CANCELLATION_REASONS.has(body.primaryReason)) {
    throw new ApiHttpError(400, "invalid_reason", "primaryReason is not a valid cancellation reason");
  }

  // Rate limit applies only to step 4 (the destructive one). Steps 1-3
  // are read/stage and the customer may legitimately go back-and-forth.
  if (body.step === 4) {
    await enforceRateLimit(ctx.customerId, "cancel", { limit: 5, windowMs: 60 * 60_000 });
  }

  const sb = supabaseAdmin();

  // ───── Step 1: stats ─────
  if (body.step === 1) {
    const url = new URL(req.url);
    const devEmail = process.env.NODE_ENV === "development" ? url.searchParams.get("__dev_email") : null;
    const email = devEmail ?? (await shopifyAdmin.getCustomerEmail(ctx.customerId));
    let boxes = 0;
    if (email) {
      const subs = await seal.getSubscriptionsByEmail(email);
      // Multi-sub: stats must describe the sub being cancelled (body/query id),
      // not "the first ACTIVE" — otherwise the takeover shows the other sub's
      // box count. No id → old auto-pick (single-sub payloads).
      const requestedSubId = requestedSubIdFrom(req, body.sealSubscriptionId);
      const sub = requestedSubId
        ? subs.find((s) => String(s.id) === requestedSubId) ?? null
        : subs.find((s) => s.status === "ACTIVE") ?? subs[0];
      if (sub) {
        assertSubscriptionBelongsToCustomer(sub, email, "subscription/cancel:step1");
        boxes = (sub.billing_attempts ?? []).filter((a) => a.completed_at).length;
      }
    }
    const { data: bal } = await sb
      .from("drops_balances")
      .select("balance, tier_earned_at")
      .eq("customer_id", ctx.customerId)
      .maybeSingle();

    const drops = bal?.balance ?? 0;
    let monthsInCircle = 0;
    if (bal?.tier_earned_at) {
      const earned = new Date(bal.tier_earned_at).getTime();
      monthsInCircle = Math.max(0, Math.floor((Date.now() - earned) / (1000 * 60 * 60 * 24 * 30)));
    }

    const resp: CancelStep1Response = {
      step: 1,
      data: {
        boxes,
        cards: 0, // Phase 2 (Collection deferred)
        drops,
        monthsInCircle,
      },
    };
    return resp;
  }

  // ───── Step 2: alternatives shown (no-op) ─────
  if (body.step === 2) {
    return { step: 2, ok: true };
  }

  // ───── Step 3: persist reason as pending row ─────
  if (body.step === 3) {
    if (!body.primaryReason) {
      throw new ApiHttpError(400, "missing_reason", "primaryReason required for step 3");
    }
    // Multi-sub (audit 2026-07-06): cancellations are per SUB now. Scope the
    // pending-row reuse to the sub being cancelled so two flows (one per sub)
    // don't collide — and `.limit(1)` so a legacy second row can't blow up
    // maybeSingle. Legacy payloads without an id keep the per-customer row.
    const requestedSubId = requestedSubIdFrom(req, body.sealSubscriptionId);
    let existingQuery = sb
      .from("cancellations")
      .select("id, cancel_count_at_event")
      .eq("customer_id", ctx.customerId)
      .eq("status", "pending");
    if (requestedSubId) {
      existingQuery = existingQuery.eq("seal_subscription_id", requestedSubId);
    }
    const { data: existingRows } = await existingQuery
      .order("started_at", { ascending: false })
      .limit(1);
    const existing = existingRows?.[0] ?? null;

    const { data: prefs } = await sb
      .from("customer_preferences")
      .select("cancel_count")
      .eq("customer_id", ctx.customerId)
      .maybeSingle();
    const cancelCount = prefs?.cancel_count ?? 0;

    if (existing) {
      const { error } = await sb
        .from("cancellations")
        .update({
          primary_reason: body.primaryReason,
          free_text: body.freeText ?? null,
          step_completed: 3,
        })
        .eq("id", existing.id);
      if (error) throw new Error(`cancellations update: ${error.message}`);
    } else {
      const { error } = await sb.from("cancellations").insert({
        customer_id: ctx.customerId,
        seal_subscription_id: requestedSubId,
        status: "pending",
        primary_reason: body.primaryReason,
        free_text: body.freeText ?? null,
        step_completed: 3,
        cancel_count_at_event: cancelCount + 1,
      });
      if (error) throw new Error(`cancellations insert: ${error.message}`);
    }
    return { step: 3, ok: true };
  }

  // ───── Step 4: FINAL COMMIT ─────
  if (body.step === 4) {
    const IDEMPOTENCY_WINDOW_MS = 10 * 60 * 1000;

    // IDEMPOTENCY (audit 2026-05-21, HARDENED 2026-06-02 after the cancel
    // audit): ONLY a recent `confirmed` row short-circuits. Previously a
    // `committing` row also returned `cancelled:true` — but `committing`
    // means the Seal cancel may have FAILED, or a post-Seal write/the whole
    // function was interrupted (Vercel froze it after Seal). That produced
    // FALSE confirmations (sub still ACTIVE in Seal → still billing → "I
    // cancelled but my account is still active") AND skipped the Klaviyo
    // confirmation event. Live diagnosis 2026-06-02: 26/283 cancels stuck
    // `committing`; of 13 sampled, 2 still ACTIVE in Seal, 11 cancelled but
    // never finished (no email, no winback). We now RE-DRIVE `committing`
    // rows below until Seal truly reports CANCELLED, then complete every
    // dependent write.
    // Multi-sub (audit 2026-07-06): idempotency is per SUB, not per customer.
    // Unscoped, cancelling sub B <10 min after sub A short-circuited with
    // `cancelled:true` WITHOUT touching Seal — B kept billing while the
    // customer believed it was cancelled. Scope by the requested sub id;
    // legacy payloads without one keep the per-customer window.
    const step4RequestedSubId = requestedSubIdFrom(req, body.sealSubscriptionId);
    let recentConfirmedQuery = sb
      .from("cancellations")
      .select("id, effective_last_ship_date, drops_release_at, cancel_count_at_event, started_at")
      .eq("customer_id", ctx.customerId)
      .eq("status", "confirmed");
    if (step4RequestedSubId) {
      recentConfirmedQuery = recentConfirmedQuery.eq("seal_subscription_id", step4RequestedSubId);
    }
    const { data: recentConfirmedRows } = await recentConfirmedQuery
      .order("started_at", { ascending: false })
      .limit(1);
    const recentConfirmed = recentConfirmedRows?.[0] ?? null;
    if (
      recentConfirmed &&
      new Date(recentConfirmed.started_at).getTime() > Date.now() - IDEMPOTENCY_WINDOW_MS
    ) {
      console.log("[cancel] idempotency short-circuit (confirmed)", {
        customerId: ctx.customerId,
        cancellationId: recentConfirmed.id,
      });
      // retainsActiveSub for the replay: the live Seal check ran on the
      // original commit; here read the subscriptions cache (the cancelled
      // sub's row was already flipped to post_cancel/expired then, so any
      // remaining "active" row is a genuinely different sub). Cache misses
      // err toward false — same exit behaviour as before the field existed.
      let cachedRetains = false;
      try {
        const { data: otherActive } = await sb
          .from("subscriptions")
          .select("seal_subscription_id")
          .eq("customer_id", ctx.customerId)
          .eq("status", "active")
          .limit(1);
        cachedRetains = (otherActive?.length ?? 0) > 0;
      } catch {
        cachedRetains = false;
      }
      const cached: CancelStep4Response = {
        cancelled: true,
        // effective_last_ship_date is a `date` column → no time component.
        // Append midnight UTC for the FE Date() parser to be happy.
        lastShipDate: recentConfirmed.effective_last_ship_date
          ? `${recentConfirmed.effective_last_ship_date}T00:00:00.000Z`
          : "",
        dropsHeldUntil: (recentConfirmed.drops_release_at as string | null) ?? null,
        cardsKept: 0,
        cancelCount: recentConfirmed.cancel_count_at_event ?? 0,
        retainsActiveSub: cachedRetains,
      };
      return cached;
    }

    // Locate an in-flight row. `pending` = normal progression from step 3.
    // `committing` = a previous step-4 attempt that never reached `confirmed`
    // → RE-DRIVE it (same cancellationId, reuse its stored ordinal/hold so the
    // retry is idempotent). Scoped per sub (multi-sub): sub B's step 4 must
    // never adopt/re-drive sub A's in-flight row.
    let inflightQuery = sb
      .from("cancellations")
      .select("id, status, cancel_count_at_event, drops_release_at, effective_last_ship_date")
      .eq("customer_id", ctx.customerId)
      .in("status", ["pending", "committing"]);
    if (step4RequestedSubId) {
      inflightQuery = inflightQuery.eq("seal_subscription_id", step4RequestedSubId);
    }
    const { data: inflightRows } = await inflightQuery
      .order("started_at", { ascending: false })
      .limit(1);
    const inflight = inflightRows?.[0] ?? null;
    const isRedrive = inflight?.status === "committing";

    const url = new URL(req.url);
    const devEmail = process.env.NODE_ENV === "development" ? url.searchParams.get("__dev_email") : null;

    // Resolve the subscription. Fast-path: id-from-body + Supabase ownership
    // check + targeted Seal GET. Slow-path (fallback): paginated email scan.
    // On a RE-DRIVE the Seal sub may ALREADY be CANCELLED (cancel went through
    // but the commit didn't), so accept a cancelled sub there — otherwise we'd
    // 404 forever and the half-finished cancel could never finish its
    // email/cache/Shopify side. Juan 2026-05-21: fast-path keeps step 4 inside
    // Vercel's budget.
    let sub: SealSubscription | null = null;
    let email: string | null = null;
    let subsList: SealSubscription[] | null = null;
    const requestedSubId = step4RequestedSubId;
    if (requestedSubId) {
      const owns = await verifyOwnershipFast(
        Number(requestedSubId),
        ctx.customerId,
      );
      if (owns) {
        sub = await seal.getSubscriptionById(Number(requestedSubId));
        if (sub) {
          email = sub.email ?? null;
          assertSubscriptionBelongsToCustomer(sub, email ?? "", "subscription/cancel:step4-fast");
        }
      }
    }
    if (!sub) {
      email = devEmail ?? (await shopifyAdmin.getCustomerEmail(ctx.customerId));
      if (!email) throw new ApiHttpError(404, "customer_not_found", "");
      const subs = await seal.getSubscriptionsByEmail(email);
      subsList = subs;
      // Multi-sub: never cancel a DIFFERENT sub than the one requested —
      // resolve the requested id from the email-scoped list (any status, so a
      // re-drive whose Seal cancel already went through still resolves), or
      // 404. Only auto-pick when nothing was requested (single-sub payloads).
      sub = requestedSubId
        ? subs.find((s) => String(s.id) === requestedSubId) ?? null
        : subs.find((s) => s.status === "ACTIVE") ??
          (isRedrive ? subs.find((s) => s.status === "CANCELLED") ?? subs[0] ?? null : null);
      if (!sub) throw new ApiHttpError(404, "subscription_not_found", "");
      assertSubscriptionBelongsToCustomer(sub, email, "subscription/cancel:step4");
    }
    if (!email) email = sub.email ?? null;
    if (!email) throw new ApiHttpError(404, "customer_not_found", "");

    // Permanencia de 2 entregas (2026-11-30, lib/commitment.ts): si la 2.ª entrega aún no se ha
    // cobrado, la baja NO se cancela ahora. Queda programada y se cierra sola en cuanto Seal
    // cobra la 2.ª (lib/scheduled-cancel.ts). Sin tocar Drops, sesiones ni caché: eso es de
    // cuando termina de verdad. Un re-drive (`committing`) nunca viene de aquí: se termina.
    if (!isRedrive) {
      // `strict`: si Shopify no contesta, 503 reintentable en vez de decidir a ciegas.
      const commitment = await resolveCommitment(sub, { strict: true });
      if (commitment) {
        return scheduleCancellation({
          customerId: ctx.customerId,
          sub,
          email,
          commitment,
          pendingRow:
            inflight && inflight.status === "pending"
              ? { id: inflight.id as string, cancel_count_at_event: inflight.cancel_count_at_event ?? null }
              : null,
          primaryReason: body.primaryReason ?? null,
          freeText: body.freeText ?? null,
        });
      }
    }

    // El cierre (fila committing → Seal → verificación → Drops → confirmed → sesiones → caché →
    // Klaviyo) vive en lib/cancel-commit.ts desde el 2026-11-30, compartido con la baja aplazada.
    return commitCancellation({
      customerId: ctx.customerId,
      sub,
      email,
      subsList,
      inflight: inflight
        ? {
            id: inflight.id as string,
            status: inflight.status as string,
            cancel_count_at_event: (inflight.cancel_count_at_event as number | null) ?? null,
            drops_release_at: (inflight.drops_release_at as string | null) ?? null,
            effective_last_ship_date: (inflight.effective_last_ship_date as string | null) ?? null,
          }
        : null,
      primaryReason: body.primaryReason ?? null,
      freeText: body.freeText ?? null,
    });
  }

  throw new ApiHttpError(400, "invalid_step", `Unhandled step ${body.step}`);
});
