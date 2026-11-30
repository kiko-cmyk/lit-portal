-- ══ 30-nov-2026, tarde: la permanencia de 2 entregas se canceló antes de empezar y su código se
-- deshizo (revert de #178, #179 y #180). Esta migración YA ESTABA APLICADA en Supabase prod y se
-- queda: es aditiva y el código no usa estas columnas ni los estados scheduled/withdrawn (0 filas).
-- El fichero sigue aquí solo para que el repo refleje el esquema real de la base de datos. ══
--
-- 2026-11-30 — Baja aplazada por la permanencia de 2 entregas (lib/commitment.ts).
--
-- ══ Se ejecuta ANTES de desplegar el código ══
--
-- Desde el 1-dic-2026 00:00 (Madrid), el plan de 1, 2 o 3 cajas sueltas tiene un mínimo de
-- 2 entregas: el pedido de la compra y la primera renovación. Quien pide la baja antes de
-- que se cobre la 2.ª no se cancela al momento: la fila queda `scheduled` y el portal la
-- cancela de verdad en cuanto Seal cobra la 2.ª entrega (webhook billing_attempt/succeeded,
-- subscription/updated y el cron diario scheduled-cancellations como red).
--
--   scheduled  → pedida, esperando a que se cobre la 2.ª entrega.
--   withdrawn  → no se ejecutará: el cliente pulsó «Mantener mi plan», o la suscripción
--                terminó por otro camino (impago, soporte) antes de la 2.ª entrega.
--
-- Sin esta migración, la lectura de la baja aplazada (`scheduled_at`) falla con 42703 ANTES de
-- escribir nada: pedir la baja en permanencia da un 500 `internal_error` (con el aviso genérico
-- de Slack de cualquier 500), y las pantallas no enseñan la permanencia (la ruta de saltar sí la
-- sigue aplicando). Corregido el 30-nov: este comentario decía que salía un 503
-- `scheduled_cancel_unavailable` con un aviso propio, y no era así. Aplicada el 30-nov.
--
-- Aditiva e idempotente: el CHECK nuevo es un superconjunto del anterior y las dos columnas
-- son nullable, así que las filas que ya hay siguen valiendo.
--
-- Aplicar en Supabase (session pooler, puerto 5432).

BEGIN;

ALTER TABLE cancellations
  DROP CONSTRAINT IF EXISTS cancellations_status_check;

ALTER TABLE cancellations
  ADD CONSTRAINT cancellations_status_check
  CHECK (status IN ('pending','committing','confirmed','scheduled','withdrawn'));

-- Cuándo pidió el cliente la baja aplazada. No nula = la fila nació en la permanencia: el
-- cron la vuelve a mirar también si se quedó en `committing`.
ALTER TABLE cancellations
  ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;

-- Cuándo dejó de estar programada (Mantener mi plan, o la sub terminó por otro camino).
ALTER TABLE cancellations
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_cancellations_scheduled
  ON cancellations (seal_subscription_id)
  WHERE scheduled_at IS NOT NULL AND status IN ('scheduled','committing');

COMMIT;
