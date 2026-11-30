import { alertSlackError, alertSlackErrorAwaited } from "@/lib/alert";
import { ApiHttpError } from "@/lib/api-helpers";
import { commitCancellation, trackEventWithRetry } from "@/lib/cancel-commit";
import {
  COMMITMENT_DELIVERIES,
  createdUnderCommitment,
  lastCompletedCharge,
  secondDeliveryCharged,
  type Commitment,
} from "@/lib/commitment";
import { scheduledCancellationFor } from "@/lib/commitment-server";
import { seal, type SealSubscription } from "@/lib/seal";
import { supabaseAdmin } from "@/lib/supabase";
import type { CancelKeepResponse, CancelScheduledResponse } from "@/lib/types";

/**
 * Baja aplazada de la permanencia de 2 entregas (2026-11-30, lib/commitment.ts).
 *
 * Quien pide la baja antes de que se cobre su 2.ª entrega no se cancela al momento: la fila de
 * `cancellations` queda `scheduled`, la sub sigue ACTIVA, Seal cobra y envía la 2.ª entrega y,
 * en cuanto ese cobro entra, el portal cierra la baja con el mismo código que una baja normal
 * (lib/cancel-commit.ts). Lo dispara:
 *  - el webhook de Seal (billing_attempt/succeeded y subscription/updated, que llega 1-3 min
 *    después de cualquier cobro, también de un Adelantar);
 *  - el cron diario /api/cron/scheduled-cancellations, la red: entre dos cobros hay 15 días como
 *    poco, así que un día de retraso nunca deja pasar un 3.er cobro.
 *
 * Por qué no `billing_max_cycles` de Seal: su documentación no dice si el pedido de la compra
 * cuenta como ciclo (con 2 se cobrarían 2 renovaciones de más si no cuenta, y con 1 se perdería
 * la 2.ª si cuenta), ninguna de las 4.043 subs de LIT lo ha usado nunca para comprobarlo, y el
 * portal no conoce el estado EXPIRED. Esto no depende de cómo cuente Seal: espera al cobro.
 */

/**
 * Programa la baja (paso 4 del asistente con la permanencia en pie). Idempotente: si ya hay una
 * programada, devuelve esa. Reutiliza la fila `pending` del paso 3 (motivo y texto).
 */
export async function scheduleCancellation({
  customerId,
  sub,
  email,
  commitment,
  pendingRow,
  primaryReason = null,
  freeText = null,
}: {
  customerId: string;
  sub: SealSubscription;
  email: string;
  commitment: Commitment;
  pendingRow: { id: string; cancel_count_at_event: number | null } | null;
  primaryReason?: string | null;
  freeText?: string | null;
}): Promise<CancelScheduledResponse> {
  const sb = supabaseAdmin();

  const existing = await scheduledCancellationFor(sub.id);
  if (existing) {
    return {
      cancelled: false,
      scheduled: true,
      secondDeliveryDate: commitment.secondDeliveryDate,
      requestedAt: existing.scheduled_at,
    };
  }

  let cancelOrdinal = pendingRow?.cancel_count_at_event ?? null;
  if (cancelOrdinal == null) {
    const { data: prefs } = await sb
      .from("customer_preferences")
      .select("cancel_count")
      .eq("customer_id", customerId)
      .maybeSingle();
    cancelOrdinal = (prefs?.cancel_count ?? 0) + 1;
  }

  const requestedAt = new Date().toISOString();
  const patch = {
    status: "scheduled" as const,
    seal_subscription_id: String(sub.id),
    primary_reason: primaryReason ?? null,
    free_text: freeText ?? null,
    step_completed: 4,
    scheduled_at: requestedAt,
    withdrawn_at: null,
    effective_last_ship_date: commitment.secondDeliveryDate ? commitment.secondDeliveryDate.slice(0, 10) : null,
    cancel_count_at_event: cancelOrdinal,
  };

  let cancellationId: string | null = pendingRow?.id ?? null;
  let writeError: { code?: string; message: string } | null = null;
  if (cancellationId) {
    const { error } = await sb.from("cancellations").update(patch).eq("id", cancellationId);
    writeError = error;
  } else {
    const { data, error } = await sb
      .from("cancellations")
      .insert({ customer_id: customerId, ...patch })
      .select("id")
      .single();
    writeError = error;
    cancellationId = (data?.id as string | undefined) ?? null;
  }
  if (writeError || !cancellationId) {
    const msg = writeError?.message ?? "missing id";
    // 23514 = CHECK (falta `scheduled` en cancellations_status_check), 42703 = falta la columna:
    // el código llegó antes que database/migrations/2026-11-30_cancellations_scheduled.sql.
    const missingMigration = writeError?.code === "23514" || writeError?.code === "42703";
    await alertSlackErrorAwaited({
      path: "/api/subscription/cancel",
      code: missingMigration ? "scheduled_cancel_migration_missing" : "scheduled_cancel_write_failed",
      msg: missingMigration
        ? `Baja aplazada sin migración: aplica database/migrations/2026-11-30_cancellations_scheduled.sql. Sub ${sub.id} no ha podido pedir la baja (${msg}).`
        : `No se pudo guardar la baja aplazada de la sub ${sub.id}: ${msg}`,
      customerId,
    });
    throw new ApiHttpError(503, "scheduled_cancel_unavailable", "Could not schedule the cancellation, try again later");
  }

  // Ni `subscription_cancelled` ni sus flows: los dos que lo escuchan (VYhGtt, R4Y8Sf) dicen
  // «Hemos parado tus envíos» y la 2.ª entrega aún tiene que salir. Ese evento sale cuando la
  // baja se cierra de verdad (runScheduledCancellation).
  try {
    await trackEventWithRetry("subscription_cancel_scheduled", email, {
      cancellationId,
      sealSubscriptionId: String(sub.id),
      primaryReason: primaryReason ?? undefined,
      freeText: freeText ?? undefined,
      commitmentDeliveries: COMMITMENT_DELIVERIES,
      secondDeliveryDate: commitment.secondDeliveryDate,
    });
  } catch (err) {
    console.error(
      `[cancel][klaviyo-event-failed] scheduled cancellationId=${cancellationId} customer=${customerId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  return { cancelled: false, scheduled: true, secondDeliveryDate: commitment.secondDeliveryDate, requestedAt };
}

/**
 * «Mantener mi plan»: la baja aplazada ya no se ejecutará. Idempotente (sin baja programada,
 * no hay nada que deshacer). 409 si ya se está cerrando: la 2.ª entrega acaba de cobrarse.
 */
export async function withdrawScheduledCancellation({
  customerId,
  sub,
  email,
}: {
  customerId: string;
  sub: SealSubscription;
  email: string;
}): Promise<CancelKeepResponse> {
  const row = await scheduledCancellationFor(sub.id);
  if (!row) return { kept: true };
  if (String(row.customer_id) !== String(customerId)) {
    throw new ApiHttpError(403, "subscription_not_owned", "This cancellation belongs to another customer");
  }
  if (row.status !== "scheduled") {
    throw new ApiHttpError(409, "cancel_in_progress", "The cancellation is already being completed");
  }
  const { data, error } = await supabaseAdmin()
    .from("cancellations")
    .update({ status: "withdrawn", withdrawn_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "scheduled")
    .select("id");
  if (error) throw new Error(`cancellations withdraw: ${error.message}`);
  if (!data?.length) {
    throw new ApiHttpError(409, "cancel_in_progress", "The cancellation is already being completed");
  }
  try {
    await trackEventWithRetry("subscription_cancel_withdrawn", email, {
      cancellationId: row.id,
      sealSubscriptionId: String(sub.id),
      scheduledAt: row.scheduled_at,
    });
  } catch (err) {
    console.error(
      `[cancel][klaviyo-event-failed] withdrawn cancellationId=${row.id} customer=${customerId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  return { kept: true };
}

export type ScheduledRunResult =
  | "none" // sin baja programada
  | "waiting" // aún no se ha cobrado la 2.ª entrega (o la está cerrando otro)
  | "cancelled" // cerrada: cancelada en Seal y todo lo demás
  | "ended_elsewhere"; // la sub terminó antes de la 2.ª por otro camino: la fila pasa a withdrawn

/**
 * Cierra la baja aplazada de esta sub si ya se cobró la 2.ª entrega.
 *
 * `source`: el webhook solo toma filas `scheduled` (y las reclama de forma atómica, porque
 * billing_attempt/succeeded y subscription/updated llegan juntos); el cron además re-ejecuta
 * las que se quedaron en `committing` (un cierre que falló a medias), igual que la ruta de baja
 * re-ejecuta las suyas.
 */
export async function runScheduledCancellation(
  sealSubscriptionId: number | string,
  source: "webhook" | "cron",
): Promise<ScheduledRunResult> {
  const row = await scheduledCancellationFor(sealSubscriptionId);
  if (!row) return "none";
  if (row.status === "committing" && source !== "cron") return "waiting";

  const fresh = await seal.getSubscriptionById(Number(sealSubscriptionId), undefined, { throwTransient: true });
  if (!fresh) {
    console.warn("[scheduled-cancel] Seal no devuelve la sub, se mira en la próxima pasada", { sealSubscriptionId });
    return "waiting";
  }

  const sb = supabaseAdmin();
  if (row.status === "scheduled" && !secondDeliveryCharged(fresh)) {
    const status = String(fresh.status ?? "").toUpperCase();
    if (status === "CANCELLED" || status === "EXPIRED") {
      // Terminó por otro camino antes de la 2.ª entrega (impago agotado, soporte). Ya no hay
      // nada que cerrar; se deja constancia en la fila.
      await sb
        .from("cancellations")
        .update({ status: "withdrawn", withdrawn_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("status", "scheduled");
      console.log("[scheduled-cancel] la sub terminó antes de la 2.ª entrega", {
        sealSubscriptionId,
        sealStatus: status,
        cancellationId: row.id,
      });
      return "ended_elsewhere";
    }
    return "waiting";
  }

  if (row.status === "scheduled") {
    // Reclamar la fila: solo uno de los dos webhooks (o el cron) la cierra.
    const { data: claimed, error } = await sb
      .from("cancellations")
      .update({ status: "committing" })
      .eq("id", row.id)
      .eq("status", "scheduled")
      .select("id");
    if (error) throw new Error(`cancellations claim: ${error.message}`);
    if (!claimed?.length) return "waiting";
  }

  const email = fresh.email ?? "";
  if (!email) throw new Error(`scheduled-cancel: la sub ${fresh.id} no trae email`);
  const second = lastCompletedCharge(fresh);
  await commitCancellation({
    customerId: String(row.customer_id),
    sub: fresh,
    email,
    inflight: { ...row, status: "committing" },
    primaryReason: row.primary_reason,
    freeText: row.free_text,
    lastShipDateOverride: second?.date ?? null,
    eventProps: {
      afterCommitment: true,
      commitmentDeliveries: COMMITMENT_DELIVERIES,
      scheduledAt: row.scheduled_at,
      sealSubscriptionId: String(fresh.id),
    },
  });
  console.log("[scheduled-cancel] baja cerrada tras la 2.ª entrega", {
    sealSubscriptionId,
    cancellationId: row.id,
    source,
  });
  return "cancelled";
}

/**
 * Para el webhook: nunca lanza. Solo mira las subs creadas desde el 1-dic-2026 (las únicas que
 * pueden tener una baja aplazada), así que para el resto no cuesta ni una consulta.
 */
export async function runScheduledCancellationSafe(sub: Pick<SealSubscription, "id" | "order_placed">): Promise<void> {
  if (!createdUnderCommitment(sub.order_placed)) return;
  try {
    await runScheduledCancellation(sub.id, "webhook");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[scheduled-cancel] webhook run failed", { sealSubscriptionId: sub.id, msg });
    alertSlackError({
      path: "/api/webhooks/seal",
      code: `scheduled_cancel_failed:${sub.id}`,
      msg: `Sub ${sub.id}: no se pudo cerrar la baja aplazada tras la 2.ª entrega (${msg}). El cron diario scheduled-cancellations lo reintenta.`,
    });
  }
}
