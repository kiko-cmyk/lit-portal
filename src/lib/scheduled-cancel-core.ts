/**
 * Las decisiones de la baja aplazada (lib/scheduled-cancel.ts), puras para poder probarlas una
 * a una (scripts/test-commitment.ts). Sin imports de servidor.
 */

/** Cuánto tiene que llevar una fila `committing` sin terminar para que el cron la retome. */
export const COMMITTING_STALE_MS = 15 * 60_000;

export type ScheduledRowStatus = "scheduled" | "committing";

export type ScheduledRunAction =
  | "none" // sin fila
  | "wait" // aún no toca (2.ª sin cobrar, o la está cerrando otro)
  | "withdraw_ended" // la sub terminó por otro camino antes de la 2.ª: la fila pasa a withdrawn
  | "claim" // 2.ª cobrada: reclamar la fila (scheduled → committing) y cerrar
  | "reclaim"; // cron: un cierre que se quedó a medias hace más de 15 min, retomarlo

export interface ScheduledRunInput {
  row: { status: ScheduledRowStatus; claimed_at: string | null } | null;
  source: "webhook" | "cron";
  /** ¿Ya se cobró la 2.ª entrega? (lib/commitment.ts, secondDeliveryCharged) */
  secondCharged: boolean;
  /** Estado de la sub en Seal (ACTIVE, PAUSED, CANCELLED, EXPIRED). */
  sealStatus: string;
  now: number;
}

/**
 * Qué hacer con la baja aplazada de una sub:
 *  - `scheduled` sin la 2.ª cobrada: esperar, salvo que la sub ya haya terminado (impago, soporte).
 *  - `scheduled` con la 2.ª cobrada: reclamarla y cerrar.
 *  - `committing`: la está cerrando alguien. El webhook nunca la toca; el cron solo la retoma si
 *    lleva más de 15 minutos reclamada (o sin hora, de antes de guardarla): así un cierre en curso
 *    no se ejecuta dos veces (dos `subscription_cancelled`, dos emails).
 */
export function planScheduledRun(input: ScheduledRunInput): ScheduledRunAction {
  const { row } = input;
  if (!row) return "none";
  if (row.status === "scheduled") {
    if (input.secondCharged) return "claim";
    const status = String(input.sealStatus ?? "").toUpperCase();
    if (status === "CANCELLED" || status === "EXPIRED") return "withdraw_ended";
    return "wait";
  }
  if (input.source !== "cron") return "wait";
  const claimed = row.claimed_at ? Date.parse(row.claimed_at) : Number.NaN;
  if (Number.isFinite(claimed) && input.now - claimed < COMMITTING_STALE_MS) return "wait";
  return "reclaim";
}

/**
 * Qué filas se retiran (pasan a `withdrawn`) cuando la sub cambia de estado por otro camino:
 *  - Seal la cancela o la da por terminada: solo las `scheduled`. Las `committing` NO, porque ese
 *    webhook puede ser el de nuestro propio cierre en curso.
 *  - El cliente la reactiva o la reanuda: las dos. Una baja vieja no puede cerrar la sub que acaba
 *    de volver, ni la retoma el cron.
 */
export function statusesToWithdrawOn(event: "seal_ended" | "reactivated"): ScheduledRowStatus[] {
  return event === "seal_ended" ? ["scheduled"] : ["scheduled", "committing"];
}

/**
 * Orden de la pasada del cron: empieza después del último que miró la pasada anterior (`cursor`)
 * y da la vuelta, para que con el corte de tiempo todas se miren en pasadas sucesivas.
 */
export function rotateAfter<T extends string>(ids: T[], cursor: string | null): T[] {
  const sorted = [...new Set(ids)].sort();
  if (!cursor) return sorted;
  const start = sorted.findIndex((id) => id > cursor);
  if (start <= 0) return sorted;
  return [...sorted.slice(start), ...sorted.slice(0, start)];
}
