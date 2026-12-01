-- 2026-12-01: suscripciones de hasta 8 cajas (dos PACK4).
--
-- POR QUÉ
-- La landing D vende, también con suscripción, hasta 6 cajas pagadas + 2 de regalo (el 3+1
-- de la tienda) = 8 cajas en dos líneas PACK4 (PACK4-4L ×2, o PACK4-2L2W + PACK4-3W1P). El
-- portal pasa de un tope de 6 cajas a 8 (MAX_BOXES en src/lib/mix.ts): getBoxCount recorta a
-- 8 en vez de a 6, y la ruta del plan guarda en `preserved_box_count` las cajas del contrato,
-- que ahora pueden ser 7 u 8.
--
-- Los dos CHECK de `subscriptions` seguían en 1..6:
--   - box_count            → lo escriben el webhook de Seal y la caché del Hub en cada
--                            lectura (de esa fila tira la verificación rápida de propiedad
--                            de la ruta del plan). Con 7 u 8 el upsert falla.
--   - preserved_box_count  → la intención del contrato preservado. Con 7 u 8 la escritura
--                            falla (es "best effort") y el contrato se queda sin ancla.
--
-- ══ Se ejecuta ANTES de desplegar el código del tope de 8 ══
-- Con el código viejo (tope 6) esta migración no cambia nada: nunca escribe más de 6.
-- Con el código nuevo y el CHECK viejo, los upserts de las subs de 7-8 cajas fallan.
--
-- REPETIBLE: se puede ejecutar dos veces sin fallar. No se fía del nombre de las
-- restricciones (Postgres las nombró solo al crear la tabla, `subscriptions_box_count_check`
-- y `subscriptions_preserved_box_count_check`, pero en una base reconstruida podrían llevar
-- un sufijo): quita TODO CHECK de una sola columna sobre `box_count` o
-- `preserved_box_count`, y vuelve a poner los dos con nombre fijo y tope 8. Si quedara un
-- CHECK viejo con otro nombre, el tope seguiría siendo 6 en silencio (los dos tendrían que
-- cumplirse), que es justo lo que este DO evita.
--
-- Las filas que hay cumplen 1..6, así que cumplen 1..8: añadir el CHECK valida la tabla
-- (unos miles de filas) sin sorpresas. El ALTER bloquea `subscriptions` un instante; los
-- webhooks que escriban en ese momento esperan, no fallan.
--
-- VUELTA ATRÁS: volver a 1..6 solo es posible si no hay filas con 7 u 8
-- (select count(*) from subscriptions where box_count > 6 or preserved_box_count > 6;)
-- y con el código del tope 6 ya desplegado.
--
-- Aplicar en Supabase (SQL Editor o session pooler, puerto 5432).

BEGIN;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid
       AND att.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'public.subscriptions'::regclass
       AND con.contype = 'c'
       AND cardinality(con.conkey) = 1
       AND att.attname IN ('box_count', 'preserved_box_count')
  LOOP
    EXECUTE format('ALTER TABLE public.subscriptions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_box_count_check
    CHECK (box_count BETWEEN 1 AND 8),
  ADD CONSTRAINT subscriptions_preserved_box_count_check
    CHECK (preserved_box_count IS NULL OR preserved_box_count BETWEEN 1 AND 8);

COMMENT ON COLUMN public.subscriptions.preserved_box_count IS
  'Nº de cajas (1..8 desde el 1-dic-2026) al que corresponde preserved_charge_cents. El importe preservado SOLO es válido si las cajas vivas coinciden con este número: cualquier cambio de cajas fuera de banda deja la preservación inerte en vez de convertirla en un descuento que nadie autorizó.';

COMMIT;

-- RLS: no hay tabla ni columna nueva. `subscriptions` sigue con RLS activada y 0 políticas
-- (solo service role); cambiar un CHECK no la toca.
--
-- Verificar tras aplicar:
--   select conname, pg_get_constraintdef(oid)
--     from pg_constraint
--    where conrelid = 'public.subscriptions'::regclass and contype = 'c'
--      and conname like '%box_count%'
--    order by conname;
--   -- esperado, exactamente dos filas:
--   --   subscriptions_box_count_check            CHECK (((box_count >= 1) AND (box_count <= 8)))
--   --   subscriptions_preserved_box_count_check  CHECK (((preserved_box_count IS NULL) OR ((preserved_box_count >= 1) AND (preserved_box_count <= 8))))
