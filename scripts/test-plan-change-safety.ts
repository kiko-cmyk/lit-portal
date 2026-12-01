/**
 * Tests de lo que se añadió el 14-oct-2026 tras el incidente del cambio de plan (sub
 * 12635109): un Pack de 4 se quedó junto a las 3 cajas sueltas que lo sustituían, y el
 * próximo envío se adelantó un mes. Sin framework (el repo no tiene ninguno).
 *
 *   npx tsx scripts/test-plan-change-safety.ts
 *
 * Los casos son los que se MIDIERON contra Seal en la sub de prueba 16923672:
 *   - Seal contesta 503 con `success: false` cuando se niega ("You can't remove all items
 *     from the subscription.", "Could not edit the subscription."): eso es un NO seguro.
 *   - Tras un cambio de intervalo, lo añadido tarda de 5 a 17 s en verse y una escritura
 *     que llega con la sub ocupada puede perderse aunque Seal diga 200: hay que saber
 *     cuándo la sub está "ocupada".
 *   - Una reparación que encuentra la sub como antes (el add se perdió) debe COMPLETAR el
 *     cambio añadiendo, si tiene los datos de alta, en vez de cerrarlo como "no entró nada".
 */

import { reanchorConverged, reanchorEqualityTooFresh, REANCHOR_SETTLE_MS, REANCHOR_STABLE_MS } from "@/lib/frequency-core";
import { extendRequestDeadline, requestDeadlineLeft, runWithRequestDeadline } from "@/lib/http-timeout";
import {
  isRemoveAllItemsRejection,
  planLineRepair,
  sealBusyReason,
  sealWriteDefinitelyRejected,
} from "@/lib/line-repair";
import type { SubscriptionLine, TargetLine } from "@/lib/mix";
import { diffLineAnomalies, lineAnomaly } from "@/lib/renewal-reminder";
import { SealApiError, type SealSubscription } from "@/lib/seal";

const failures: string[] = [];
let passed = 0;
function ok(cond: boolean, msg: string) {
  if (cond) passed++;
  else failures.push(msg);
}
function eq<T>(actual: T, expected: T, msg: string) {
  ok(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${msg}\n      esperado: ${JSON.stringify(expected)}\n      obtenido: ${JSON.stringify(actual)}`,
  );
}

// ── 503 de Seal: rechazo seguro o "no sé" ─────────────────────────────────────────
{
  const removeAll = new SealApiError(503, '{"success":false,"payload":[],"error":"You can\'t remove all items from the subscription."}');
  const couldNotEdit = new SealApiError(503, '{"success":false,"payload":[],"error":"Could not edit the subscription."}');
  const html = new SealApiError(503, "<html><body>Service Unavailable</body></html>");
  const empty = new SealApiError(502, "");
  ok(sealWriteDefinitelyRejected(removeAll), "503 con success:false = Seal dijo que no (no se aplicó)");
  ok(sealWriteDefinitelyRejected(couldNotEdit), "503 'Could not edit' = rechazo seguro");
  ok(!sealWriteDefinitelyRejected(html), "503 con HTML de un borde = no sé");
  ok(!sealWriteDefinitelyRejected(empty), "502 sin cuerpo = no sé");
  ok(sealWriteDefinitelyRejected(new SealApiError(200, "Seal remove_items rejected: x")), "200 con success:false sigue siendo rechazo");
  ok(isRemoveAllItemsRejection(removeAll), "reconoce 'You can't remove all items'");
  ok(!isRemoveAllItemsRejection(couldNotEdit), "'Could not edit' no es el de 'todavía no ve lo añadido'");
  ok(!isRemoveAllItemsRejection(new Error("You can't remove all items")), "solo errores de Seal");
  eq(removeAll.sealRejection(), "You can't remove all items from the subscription.", "sealRejection saca el texto de Seal");
  eq(html.sealRejection(), null, "sealRejection null si el cuerpo no es de Seal");
}

// ── ¿Seal ocupado con esta sub? ───────────────────────────────────────────────────
{
  const now = Date.parse("2026-10-14T13:20:00Z");
  const fmt = (msAgo: number) => new Date(now - msAgo).toISOString().replace("T", " ").slice(0, 19);
  const pending = [{ id: 1, date: "2027-01-20T13:00:00+00:00", status: "", skipped_on: "", completed_at: "" }];
  const sub = (over: Partial<SealSubscription>): SealSubscription =>
    ({ id: 1, status: "ACTIVE", billing_attempts: pending, log: [], items: [], ...over }) as unknown as SealSubscription;

  ok(sealBusyReason(sub({ log: [{ content: "Merchant added item \"X\" through the API.", created: fmt(30_000) }] }), now) !== null,
    "escritura hace 30 s = ocupado");
  eq(sealBusyReason(sub({ log: [{ content: "Merchant added item \"X\" through the API.", created: fmt(90_000) }] }), now), null,
    "escritura hace 90 s y calendario presente = en reposo");
  ok(
    sealBusyReason(
      sub({
        billing_attempts: [],
        log: [{ content: "Merchant changed the interval from 5 month(s) to 4 month(s) through the API.", created: fmt(5 * 60_000) }],
      }),
      now,
    ) !== null,
    "sin cobros pendientes 5 min después de cambiar el intervalo = calendario regenerándose",
  );
  eq(
    sealBusyReason(
      sub({
        billing_attempts: [],
        log: [{ content: "Merchant changed the interval from 5 month(s) to 4 month(s) through the API.", created: fmt(20 * 60_000) }],
      }),
      now,
    ),
    null,
    "sin cobros pero el cambio de intervalo fue hace 20 min: no se bloquea para siempre",
  );
  eq(
    sealBusyReason(
      sub({
        status: "PAUSED",
        billing_attempts: [],
        log: [{ content: "Merchant changed the interval from 5 month(s) to 4 month(s) through the API.", created: fmt(5 * 60_000) }],
      }),
      now,
    ),
    null,
    "una pausada no tiene cobros y no por eso está regenerando",
  );
  eq(sealBusyReason(sub({ log: undefined }), now), null, "sin log (listado) no se inventa nada");
}

// ── La reparación completa el cambio añadiendo ────────────────────────────────────
{
  const PACK = "65753051136349";
  const SL30 = "63887092154717";
  const W30 = "65046727459165";
  const P30 = "65046790537565";
  const line = (itemId: number, variantId: string, unitPrice: string, boxes = 1): SubscriptionLine => ({
    itemId,
    productId: "p",
    variantId,
    flavor: "salty-lemon",
    boxes,
    quantity: 1,
    unitPrice,
    sellingPlanId: "sp",
  });
  const t = (variantId: string, withAdd: boolean): TargetLine => ({
    productId: "p",
    variantId,
    flavor: "salty-lemon",
    quantity: 1,
    unitPriceCents: 2835,
    boxes: 1,
    sku: "SL30",
    ...(withAdd ? { sealAdd: { title: "LIT Daily Hydration", sku: "SL30", taxable: true, requiresShipping: true } } : {}),
  });
  const snapshot = [line(100, PACK, "85.05", 4)];
  const desiredWithAdd = [t(SL30, true), t(W30, true), t(P30, true)];
  const desiredOld = [t(SL30, false), t(W30, false), t(P30, false)];

  // Seal perdió el add: lo vivo es la foto.
  const lost = planLineRepair(snapshot, snapshot, desiredWithAdd, { allowAdds: true });
  ok(lost.kind === "converge" && lost.towards === "target", "add perdido + datos de alta = completar hacia el objetivo");
  if (lost.kind === "converge") {
    eq(lost.adds?.map((a) => a.variantId), [SL30, W30, P30], "vuelve a añadir las 3 sueltas");
    eq(lost.removes, [100], "y quita el Pack (después, cuando se vean)");
  }
  eq(planLineRepair(snapshot, snapshot, desiredOld, { allowAdds: true }).kind, "nothing_to_do",
    "intención vieja sin datos de alta: como antes, no se añade nada");
  eq(planLineRepair(snapshot, snapshot, desiredWithAdd, { allowAdds: false }).kind, "nothing_to_do",
    "sin permiso (el after() de la ruta) tampoco se añade: un add lento no es uno perdido");

  // Se ve una de las tres: faltan dos y sobra el Pack.
  const half = planLineRepair([line(100, PACK, "85.05", 4), line(201, SL30, "28.35")], snapshot, desiredWithAdd, { allowAdds: true });
  ok(half.kind === "converge", "a medias con datos = converge");
  if (half.kind === "converge") {
    eq(half.adds?.map((a) => a.variantId), [W30, P30], "solo añade las que faltan");
    eq(half.removes, [100], "y quita el Pack");
  }

  // Un cambio de SOLO ediciones que Seal perdió (la sub sigue como la foto): se completa
  // editando, no se cierra como "no entró nada".
  {
    const snap2 = [line(300, SL30, "28.35")];
    const wantTwo: TargetLine[] = [{ ...t(SL30, false), quantity: 2, boxes: 2 }];
    const editOnly = planLineRepair(snap2, snap2, wantTwo, { allowAdds: true });
    ok(editOnly.kind === "converge" && editOnly.towards === "target", "solo edits perdidos + completar = converge hacia el objetivo");
    if (editOnly.kind === "converge") {
      eq(editOnly.edits.map((e) => [e.itemId, e.quantity]), [[300, 2]], "edita la línea a 2");
      ok(!editOnly.adds?.length && !editOnly.removes.length, "sin añadir ni quitar");
    }
    eq(planLineRepair(snap2, snap2, wantTwo).kind, "nothing_to_do", "sin completar (comportamiento anterior): se cierra como la foto");
  }

  // El estado del incidente del 14-oct: Pack + las 3 sueltas. Solo hay que quitar.
  const incident = planLineRepair(
    [line(100, PACK, "85.05", 4), line(201, SL30, "28.35"), line(202, W30, "28.35"), line(203, P30, "28.35")],
    snapshot,
    desiredWithAdd,
    { allowAdds: true },
  );
  ok(incident.kind === "converge" && !(incident.adds?.length), "Pack + 3 sueltas: sin añadir nada");
  if (incident.kind === "converge") eq(incident.removes, [100], "quita solo el Pack");
}

// ── El re-anclaje no se da por bueno sobre una lectura atrasada ───────────────────
{
  const now = Date.parse("2026-10-14T13:20:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const t = (createdAgo: number, movedAgo?: number) => ({
    created_at: ago(createdAgo),
    updated_at: movedAgo === undefined ? ago(createdAgo) : ago(movedAgo),
  });
  ok(reanchorConverged("2027-02-01", "2027-01-20", t(10_000), now), "primer cobro POSTERIOR = convergido");
  ok(!reanchorConverged("2026-12-20", "2027-01-20", t(60 * 60_000), now), "primer cobro ANTERIOR = no");
  ok(!reanchorConverged("2027-01-20", "2027-01-20", t(60_000), now),
    "igualdad exacta con la intención recién armada = puede ser el calendario viejo: no");
  ok(!reanchorConverged("2027-01-20", "2027-01-20", { created_at: null, updated_at: null }, now),
    "sin fecha de la intención no se borra a ciegas");

  // 21-oct-2026: la igualdad tiene que AGUANTAR desde nuestro último movimiento.
  ok(!reanchorConverged("2027-01-20", "2027-01-20", t(REANCHOR_SETTLE_MS + 1_000), now),
    "igualdad a los 5 min de armarla ya NO basta");
  ok(!reanchorConverged("2027-01-20", "2027-01-20", t(60 * 60_000, 10 * 60_000), now),
    "armada hace 1 h pero movida hace 10 min = puede volver a regenerar: no");
  ok(reanchorConverged("2027-01-20", "2027-01-20", t(60 * 60_000, REANCHOR_STABLE_MS + 1_000), now),
    "movida hace más de REANCHOR_STABLE_MS y sigue en su sitio = convergido");
  ok(reanchorConverged("2027-01-20", "2027-01-20", { created_at: ago(REANCHOR_STABLE_MS + 1_000), updated_at: null }, now),
    "sin updated_at cuenta desde que se armó");

  // La prueba del bot con la 14030060 (21-oct): armada 09:03:39, movida 09:04:46, Seal
  // regenera en el 1-feb hacia las 09:05:17, el webhook la vuelve a mover a las 09:07:47.
  // Con la regla de 5 min desde que se armó, el drain la soltaba a las ~09:10.
  {
    const at = (hhmmss: string) => Date.parse(`2026-10-21T${hhmmss}Z`);
    const intent = { created_at: "2026-10-21T09:03:39Z", updated_at: "2026-10-21T09:07:47Z" };
    ok(!reanchorConverged("2027-04-01", "2027-04-01", intent, at("09:10:00")),
      "14030060: a las 09:10 la intención sigue vigilando (antes se borraba)");
    ok(!reanchorConverged("2027-04-01", "2027-04-01", intent, at("09:30:00")),
      "14030060: a las 09:30 todavía no han pasado 30 min desde el último movimiento");
    ok(reanchorConverged("2027-04-01", "2027-04-01", intent, at("09:38:00")),
      "14030060: a las 09:38 la fecha lleva 30 min estable: se suelta");
  }

  // El aviso «actualizando tu calendario» del Hub sigue durando solo los primeros minutos.
  ok(reanchorEqualityTooFresh("2027-01-20", "2027-01-20", t(60_000), now), "igualdad a 1 min: aviso");
  ok(!reanchorEqualityTooFresh("2027-01-20", "2027-01-20", t(REANCHOR_SETTLE_MS + 1_000), now),
    "igualdad pasados 5 min: sin aviso aunque la intención siga viva");
  ok(!reanchorEqualityTooFresh("2026-12-20", "2027-01-20", t(60_000), now), "sin igualdad no es «demasiado reciente»");
}

// ── Censo diario: firmas de líneas que no cuadran (casos reales del censo del 14-oct) ──
{
  const item = (id: number, variant_id: string, quantity: number, price: string, title: string) => ({
    id,
    variant_id,
    product_id: "p",
    quantity,
    price,
    title,
    is_one_time_item: 0,
  });
  const active = (items: ReturnType<typeof item>[]) =>
    ({
      id: 1,
      internal_id: 1,
      status: "ACTIVE",
      delivery_interval: "6 month",
      items,
      billing_attempts: [{ id: 9, date: "2027-01-28T10:00:00+00:00", status: "", skipped_on: "", completed_at: "" }],
    }) as unknown as SealSubscription;
  const SL90 = "63887092220253";
  const W90 = "65046727524701";
  const SL30 = "63887092154717";
  const W30 = "65046727459165";
  const P30 = "65046790537565";
  const PACK_4L = "65636234625373";
  const PACK_1L1W2P = "65753051136349";

  ok(lineAnomaly(active([item(1, SL90, 1, "67.93", "LIT Daily Hydration: Salty Lemon - 90"), item(2, SL30, 1, "28.35", "LIT Daily Hydration: Salty Lemon - 30")]))
    !== null, "#1558: SL90 vieja + SL30 nueva = cambio a medias");
  eq(lineAnomaly(active([item(1, W90, 1, "67.93", "W - 90"), item(2, SL90, 1, "67.93", "SL - 90")])), null,
    "#3711: dos líneas del modelo viejo (6 cajas a 135,86) es un contrato legítimo");
  eq(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "Pack"), item(2, SL30, 2, "28.35", "SL30")])), null,
    "#3527: Pack de 4 + 2 sueltas = 6 cajas, el tramo de 6 de la escalera");
  // 14-oct: Pack de 4 + 3 sueltas = 7 cajas. Hasta el 1-dic-2026 (tope 6) era la firma de un
  // add sin su remove y se avisaba. Con el tope en 8, pack + 3 sueltas ES una sub de 7 de la
  // escalera y no se avisa: ese caso lo vigila la intención de reparación que la ruta arma
  // antes de escribir (y el drain que la cierra), no la forma de las líneas.
  eq(
    lineAnomaly(active([
      item(1, PACK_1L1W2P, 1, "85.05", "Pack"),
      item(2, SL30, 1, "28.35", "SL30"),
      item(3, W30, 1, "28.35", "W30"),
      item(4, P30, 1, "28.35", "P30"),
    ])),
    null,
    "Pack de 4 + 3 sueltas = 7 cajas: desde el 1-dic-2026 es una sub de 7 normal",
  );
  ok(lineAnomaly(active([item(1, SL30, 1, "28.35", "a"), item(2, SL30, 1, "28.35", "b")])) !== null, "la misma variante en dos líneas");
  eq(lineAnomaly(active([item(1, SL90, 4, "67.93", "SL90 x4")])), null, "una sola línea de 12 cajas: contrato viejo de verdad, no se avisa");
  eq(lineAnomaly(active([item(1, SL90, 3, "67.93", "SL90 x3")])), null, "una sola línea de 9 cajas: igual, no se avisa");

  // ── 8 cajas (1-dic-2026): dos PACK4 son normales; lo que pasa de 8, no ──
  const PACK_2L2W = "65636234690909";
  const PACK_3W1P = "65753051627869";
  const PACK_4W = "65636234756445";
  eq(lineAnomaly(active([item(1, PACK_2L2W, 1, "85.05", "Pack"), item(2, PACK_3W1P, 1, "85.05", "Pack")])), null,
    "landing: PACK4-2L2W + PACK4-3W1P = 8 cajas, sin aviso (antes «más de un Pack»)");
  eq(lineAnomaly(active([item(1, PACK_4L, 2, "85.05", "Pack x2")])), null,
    "landing: PACK4-4L ×2 en una línea = 8 cajas, sin aviso");
  eq(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "Pack"), item(2, SL30, 3, "28.35", "SL30")])), null,
    "pack + SL30×3 = 7 cajas (el canónico de 7L), sin aviso");
  ok(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "a"), item(2, PACK_4L, 1, "85.05", "b")])) !== null,
    "PACK4-4L en DOS líneas (no ×2): la misma variante dos veces, se avisa");
  ok(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "Pack"), item(2, SL30, 4, "28.35", "SL30")])) !== null,
    "Pack + 4 sueltas = 8: la escalera pone 2 packs, nadie escribe esto; se avisa");
  ok(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "Pack"), item(2, SL30, 2, "28.35", "SL30"), item(3, W30, 2, "28.35", "W30")])) !== null,
    "Pack + 4 sueltas de dos sabores = 8: se avisa");
  eq(lineAnomaly(active([item(1, PACK_2L2W, 1, "85.05", "Pack"), item(2, PACK_3W1P, 1, "85.05", "Pack"), item(3, SL30, 1, "28.35", "SL30")])),
    "9 cajas en 3 líneas", "dos packs + una suelta = 9 cajas: por encima del tope, se avisa");
  eq(lineAnomaly(active([item(1, PACK_4L, 2, "85.05", "Pack x2"), item(2, PACK_4W, 1, "85.05", "Pack")])),
    "12 cajas en 2 líneas", "tres packs = 12 cajas: se avisa");
  // Un cambio de sabor de 4 cajas que murió entre el add y el remove deja DOS packs: con el
  // tope en 8 el censo ya no lo distingue de una sub de 8 buena (la red es la intención de
  // reparación). Queda fijado aquí para que nadie lo dé por cubierto por el censo.
  eq(lineAnomaly(active([item(1, PACK_4L, 1, "85.05", "viejo"), item(2, PACK_4W, 1, "85.05", "nuevo")])), null,
    "4L → 4W a medias (dos packs) = 8 cajas: el censo NO lo ve; lo ve la intención de reparación");

  // La memoria del censo: una sub de 8 que estaba avisada como «más de un Pack» deja de salir
  // y sale UNA vez como resuelta (p. ej. la #4837 si tiene dos líneas PACK4).
  {
    const known = { "4837": { why: "más de un Pack", cents: 17010, firstSeen: "2026-11-01T00:00:00.000Z", dueWarned: false } };
    const after = diffLineAnomalies(known, [], Date.parse("2026-12-02T07:00:00Z"));
    eq(after.resolved, ["4837"], "la de 8 que se avisaba como «más de un Pack» sale como resuelta");
    eq(after.fresh.length + after.due.length, 0, "y no vuelve a avisar");
  }
  eq(
    lineAnomaly({ ...active([item(1, SL90, 1, "67.93", "a"), item(2, SL30, 1, "28.35", "b")]), status: "CANCELLED" } as SealSubscription),
    null,
    "una cancelada no se cobra: no entra en el censo",
  );

  // ── El censo avisa una vez por caso, no en cada pasada (26-oct-2026) ──
  const H = 60 * 60 * 1000;
  const now = Date.parse("2026-10-26T13:07:00Z");
  const sub = (id: number, chargeIso: string, items = [item(1, SL90, 1, "67.93", "SL90"), item(2, SL30, 1, "28.35", "SL30")]) =>
    ({
      ...active(items),
      id,
      internal_id: id % 10_000,
      billing_attempts: [{ id: 9, date: chargeIso, status: "", skipped_on: "", completed_at: "" }],
    }) as unknown as SealSubscription;
  const enero = "2027-01-28T10:00:00+00:00";
  const a1558 = { s: sub(12433842, enero), why: "mezcla líneas del modelo viejo con las del nuevo" };
  const a2144 = { s: sub(13124288, "2027-01-29T10:00:00+00:00"), why: a1558.why };

  const first = diffLineAnomalies({}, [a1558, a2144], now);
  eq(first.fresh.length, 2, "sin memoria (o sin la tabla): las dos salen, como hasta ahora");
  ok(first.fresh[0].line.includes("el 2027-01-28"), "el aviso dice cuándo cobra");
  const second = diffLineAnomalies(first.open, [a1558, a2144], now + 6 * H);
  eq(second.fresh.length + second.due.length + second.resolved.length, 0, "la pasada siguiente, con los mismos casos, no avisa");
  const changed = diffLineAnomalies(
    first.open,
    [{ s: sub(12433842, enero, [item(1, SL90, 1, "67.93", "SL90"), item(2, SL30, 2, "28.35", "SL30")]), why: a1558.why }, a2144],
    now,
  );
  eq(changed.fresh.length, 1, "si cambian las líneas o el importe del caso, vuelve a salir");
  const fixed = diffLineAnomalies(first.open, [a2144], now);
  ok(fixed.resolved.length === 1 && fixed.resolved[0] === "12433842", "la que se arregla sale como resuelta");
  eq(fixed.fresh.length, 0, "y la otra sigue callada");
  const week = Date.parse("2027-01-22T13:07:00Z");
  const dueRun = diffLineAnomalies(first.open, [a1558, a2144], week);
  eq(dueRun.due.length, 2, "a menos de 7 días del cobro, sin arreglar: un aviso más");
  eq(diffLineAnomalies(dueRun.open, [a1558, a2144], week + 6 * H).due.length, 0, "y solo uno");
  const soon = diffLineAnomalies({}, [{ s: sub(1, "2026-10-28T10:00:00+00:00"), why: "x" }], now);
  ok(soon.fresh.length === 1 && soon.open["1"].dueWarned, "un caso nuevo que ya cobra pronto no avisa dos veces");
}

// ── El deadline se amplía al comprometerse, nunca se acorta ───────────────────────
async function deadlineChecks() {
  ok(extendRequestDeadline(5_000) === false, "fuera de una petición no hay nada que ampliar");
  await runWithRequestDeadline(1_000, async () => {
    ok((requestDeadlineLeft() ?? 0) <= 1_000, "arranca con 1 s");
    extendRequestDeadline(5_000);
    const left = requestDeadlineLeft() ?? 0;
    ok(left > 4_000 && left <= 5_000, `ampliado a ~5 s (quedan ${left} ms)`);
    extendRequestDeadline(100);
    ok((requestDeadlineLeft() ?? 0) > 4_000, "ampliar a menos NO lo acorta");
    // Lo que se lanza después (otra llamada de la misma petición) ve el deadline ampliado.
    await new Promise((r) => setTimeout(r, 10));
    ok((requestDeadlineLeft() ?? 0) > 4_000, "las llamadas siguientes de la petición lo heredan");
  });
}

deadlineChecks().then(() => {
  console.log(`\n${"=".repeat(60)}`);
  if (failures.length) {
    console.log(`FALLOS (${failures.length}) de ${passed + failures.length} aserciones:\n`);
    for (const f of failures) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log(`OK — ${passed} aserciones pasan`);
});
