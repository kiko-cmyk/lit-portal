-- ══ 30-nov-2026, tarde: la permanencia de 2 entregas se canceló antes de empezar y su código se
-- deshizo (revert de #178, #179 y #180). Esta migración YA ESTABA APLICADA en Supabase prod y se
-- queda: es aditiva y el código no usa estas columnas ni los estados scheduled/withdrawn (0 filas).
-- El fichero sigue aquí solo para que el repo refleje el esquema real de la base de datos. ══
--
-- 2026-11-30 (tarde) — Arreglos de la baja aplazada por la permanencia de 2 entregas.
-- Sigue a 2026-11-30_cancellations_scheduled.sql (ya aplicada).
--
-- ══ Se ejecuta ANTES de desplegar el código ══
--
-- Aditiva e idempotente.
--
-- 1. `claimed_at`: cuándo se reclamó la fila para cerrarla (scheduled → committing). El cron solo
--    retoma una `committing` con más de 15 minutos reclamada, para no ejecutar dos veces un cierre
--    que sigue en curso (dos `subscription_cancelled`, dos emails). Sin la columna, cerrar una baja
--    aplazada falla al reclamarla (42703): el webhook avisa por Slack y el cron lo reintenta cada
--    día, pero ninguna se cierra. Pedirla, verla y «Mantener mi plan» no la usan.
--
-- 2. Índice ÚNICO parcial: como mucho una baja aplazada viva (scheduled o committing) por sub. Dos
--    pasos 4 a la vez chocan aquí (23505) y la ruta devuelve la que ganó. Si ya hubiera dos filas
--    vivas de la misma sub, el CREATE falla: mirar antes con
--      select seal_subscription_id, count(*) from cancellations
--       where scheduled_at is not null and status in ('scheduled','committing')
--       group by 1 having count(*) > 1;
--    (a 30-nov no puede haber ninguna: la permanencia empieza el 1-dic).
--
-- Aplicar en Supabase (session pooler, puerto 5432).

BEGIN;

ALTER TABLE cancellations
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_cancellations_scheduled_sub
  ON cancellations (seal_subscription_id)
  WHERE scheduled_at IS NOT NULL AND status IN ('scheduled','committing');

COMMIT;
