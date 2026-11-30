import { NextResponse, type NextRequest } from "next/server";
import { alertSlackErrorAwaited } from "@/lib/alert";
import { CronAuthError, requireCron } from "@/lib/cron-auth";
import { runAsBackgroundJob } from "@/lib/http-timeout";
import { runScheduledCancellation } from "@/lib/scheduled-cancel";
import { supabaseAdmin } from "@/lib/supabase";

/**
 * GET /apps/portal/api/cron/scheduled-cancellations
 *
 * Red de la baja aplazada por la permanencia de 2 entregas (2026-11-30, lib/scheduled-cancel.ts).
 *
 * El webhook de Seal cierra la baja en cuanto se cobra la 2.ª entrega, pero un webhook se puede
 * perder. Entre dos cobros hay 15 días como poco, así que una pasada diaria cierra la baja mucho
 * antes de que llegue un 3.er cobro, pase lo que pase con el webhook. También re-ejecuta las que
 * se quedaron en `committing` (un cierre que falló a medias) y marca `withdrawn` las de subs que
 * terminaron por otro camino antes de la 2.ª entrega.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    requireCron(req);
  } catch (err) {
    if (err instanceof CronAuthError) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    throw err;
  }

  const { data: rows, error } = await supabaseAdmin()
    .from("cancellations")
    .select("seal_subscription_id, customer_id, status")
    .not("scheduled_at", "is", null)
    .in("status", ["scheduled", "committing"])
    .order("scheduled_at", { ascending: true })
    .limit(300);
  if (error) throw new Error(`scheduled-cancellations: ${error.message}`);

  const tally: Record<string, number> = {};
  const seen = new Set<string>();
  for (const row of rows ?? []) {
    const subId = String(row.seal_subscription_id ?? "");
    if (!subId || seen.has(subId)) continue;
    seen.add(subId);
    try {
      const result = await runAsBackgroundJob(() => runScheduledCancellation(subId, "cron"));
      tally[result] = (tally[result] ?? 0) + 1;
    } catch (e) {
      tally["error"] = (tally["error"] ?? 0) + 1;
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[scheduled-cancellations] run failed", { sealSubscriptionId: subId, msg });
      // Es dinero: una baja que el cliente pidió y no se cierra le cobra la 3.ª entrega.
      await alertSlackErrorAwaited({
        path: "/api/cron/scheduled-cancellations",
        code: `scheduled_cancel_failed:${subId}`,
        msg: `Sub ${subId}: la baja aplazada no se pudo cerrar (${msg}). Se reintenta mañana; si persiste, cancelarla a mano en Seal antes de su próximo cobro.`,
        customerId: String(row.customer_id ?? ""),
      });
    }
  }

  return NextResponse.json({ ok: true, scanned: seen.size, ...tally });
}
