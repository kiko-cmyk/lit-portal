import { ApiHttpError, withCustomer } from "@/lib/api-helpers";
import { enforceRateLimit } from "@/lib/rate-limit";
import { withdrawScheduledCancellation } from "@/lib/scheduled-cancel";
import { seal, type SealSubscription } from "@/lib/seal";
import { shopifyAdmin } from "@/lib/shopify-admin";
import { assertSubscriptionBelongsToCustomer } from "@/lib/sub-guard";
import { verifyOwnershipFast } from "@/lib/sub-ownership";
import { pickRequestedSub, requestedSubIdFrom } from "@/lib/sub-resolve";
import type { CancelKeepResponse } from "@/lib/types";

/**
 * POST /apps/portal/api/subscription/cancel/keep
 *
 * «Mantener mi plan» (2026-11-30): deshace una baja pedida durante la permanencia de 2
 * entregas (lib/scheduled-cancel.ts). La sub nunca dejó de estar activa, así que no hay nada que
 * tocar en Seal: solo la fila `scheduled` pasa a `withdrawn`. Idempotente.
 *
 * Body: { sealSubscriptionId }
 */
export const POST = withCustomer<CancelKeepResponse>(async (req, ctx) => {
  await enforceRateLimit(ctx.customerId, "cancel-keep", { limit: 10, windowMs: 60 * 60_000 });
  const body = (await req.json().catch(() => ({}))) as { sealSubscriptionId?: number | string };

  let sub: SealSubscription | null = null;
  let email: string | null = null;
  const requestedSubId = requestedSubIdFrom(req, body.sealSubscriptionId);
  if (requestedSubId) {
    const owns = await verifyOwnershipFast(Number(requestedSubId), ctx.customerId);
    if (owns) {
      sub = await seal.getSubscriptionById(Number(requestedSubId), undefined, { throwTransient: true });
      if (sub) {
        email = sub.email ?? null;
        assertSubscriptionBelongsToCustomer(sub, email ?? "", "subscription/cancel/keep:fast");
      }
    }
  }
  if (!sub) {
    email = await shopifyAdmin.getCustomerEmail(ctx.customerId);
    if (!email) throw new ApiHttpError(404, "customer_not_found", "");
    sub = pickRequestedSub(await seal.getSubscriptionsByEmail(email), requestedSubId);
    if (!sub) throw new ApiHttpError(404, "subscription_not_found", "");
    assertSubscriptionBelongsToCustomer(sub, email, "subscription/cancel/keep");
  }
  if (!email) email = sub.email ?? null;
  if (!email) throw new ApiHttpError(404, "customer_not_found", "");

  return withdrawScheduledCancellation({ customerId: ctx.customerId, sub, email });
});
