import { NextResponse, type NextRequest } from "next/server";
import { alertSlackErrorAwaited } from "@/lib/alert";
import { CronAuthError, requireCron } from "@/lib/cron-auth";
import { runAsBackgroundJob } from "@/lib/http-timeout";
import { kvGet, kvSet } from "@/lib/kv";
import { runScheduledCancellation } from "@/lib/scheduled-cancel";
import { rotateAfter } from "@/lib/scheduled-cancel-core";
import { supabaseAdmin } from "@/lib/supabase";

/**
 * GET /apps/portal/api/cron/scheduled-cancellations
 *
 * Red de la baja aplazada por la permanencia de 2 entregas (2026-11-30, lib/scheduled-cancel.ts).
 *
 * El webhook de Seal cierra la baja en cuanto se cobra la 2.ª entrega, pero un webhook se puede
 * perder. Entre dos cobros hay 15 días como poco, así que una pasada diaria cierra la baja mucho
 * antes de que llegue un 3.er cobro, pase lo que pase con el webhook. También retoma las que se
 * quedaron en `committing` más de 15 minutos (un cierre que falló a medias) y marca `withdrawn`
 * las de subs que terminaron por otro camino antes de la 2.ª entrega.
 *
 * Con presupuesto (arreglos del 30-nov): para de empezar subs nuevas a los 45 s (la función
 * tiene 60), de 3 en 3, y la siguiente pasada empieza donde lo dejó esta (cursor en portal_kv),
 * para que con muchas filas todas se miren en pasadas sucesivas. Si no terminó, avisa.
 */
export const maxDuration = 60;

const BUDGET_MS = 45_000;
const CONCURRENCY = 3;
const CURSOR_KEY = "cron:scheduled-cancellations:cursor";
const CURSOR_TTL_MS = 30 * 86_400_000;

export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    requireCron(req);
  } catch (err) {
    if (err instanceof CronAuthError) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    throw err;
  }
  const started = Date.now();

  const { data: rows, error } = await supabaseAdmin()
    .from("cancellations")
    .select("seal_subscription_id, customer_id")
    .not("scheduled_at", "is", null)
    .in("status", ["scheduled", "committing"])
    .limit(2000);
  if (error) throw new Error(`scheduled-cancellations: ${error.message}`);

  const customerBySub = new Map<string, string>();
  for (const r of rows ?? []) {
    const id = String(r.seal_subscription_id ?? "");
    if (id) customerBySub.set(id, String(r.customer_id ?? ""));
  }
  const cursor = (await kvGet<{ last?: string }>(CURSOR_KEY))?.value?.last ?? null;
  const queue = rotateAfter([...customerBySub.keys()], cursor);

  const tally: Record<string, number> = {};
  let next = 0;

  const worker = async () => {
    while (next < queue.length && Date.now() - started < BUDGET_MS) {
      const subId = queue[next++];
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
          customerId: customerBySub.get(subId) ?? "",
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

  const pending = Math.max(0, queue.length - next);
  // La siguiente pasada empieza después de la última que se tocó en el orden de hoy: con todas
  // vistas, da igual (vuelve a empezar); si se cortó, sigue donde se quedó.
  const lastStarted = next > 0 ? queue[next - 1] : null;
  if (lastStarted) await kvSet(CURSOR_KEY, { last: lastStarted }, CURSOR_TTL_MS);
  if (pending > 0) {
    await alertSlackErrorAwaited({
      path: "/api/cron/scheduled-cancellations",
      code: "scheduled_cancel_cron_unfinished",
      msg: `La pasada de bajas aplazadas se cortó a los ${Math.round(BUDGET_MS / 1000)} s con ${pending} sub(s) sin mirar de ${queue.length}. La de mañana empieza por ellas; si se repite, hay demasiadas para una pasada diaria.`,
    });
  }

  return NextResponse.json({
    ok: true,
    scanned: next,
    total: queue.length,
    pending,
    ms: Date.now() - started,
    ...tally,
  });
}
