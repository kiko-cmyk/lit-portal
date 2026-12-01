/**
 * Tests de las cajas que se ENSEÑAN (1-dic-2026): `Subscription.totalBoxes` frente al
 * `boxCount` recortado a MAX_BOXES. Sin framework, como el resto de scripts de test del repo.
 *
 *   npm test
 *   npx tsx scripts/test-total-boxes.ts
 *
 * Qué protege:
 *   - las tres subs activas de más de 8 cajas, todas de UNA línea con cantidad > 1 y compradas
 *     así en el checkout, enseñan las suyas: SL90 ×3 = 9, SL90 ×4 = 12 y PACK4-4P ×6 = 24, con
 *     `boxCount` recortado a 8 (lo que se guarda en `subscriptions.box_count` y lo que las
 *     pantallas devuelven al servidor). Antes decían «8 cajas» y «240 sobres»;
 *   - de 1 a 8 cajas, en todas las formas que hay en Seal (variante por tramo de la escalera
 *     vieja, cajas sueltas, pack, pack + sueltas, dos packs y todas las mezclas de 4 sabores
 *     que escribe la escalera web), `totalBoxes` es exactamente `boxCount`: para ellas no
 *     cambia nada;
 *   - lo mismo en la proyección de un cambio a medias (projectPendingTarget) y en lo que va a
 *     los emails (subscriptionSnapshotProps);
 *   - BAJAR de más de 8 desde el portal (1-dic-2026), con las decisiones de verdad de la ruta
 *     (`@/lib/plan-boxes`) y de las pantallas (planBoxFields): un cuerpo viejo sobre 12 sigue
 *     siendo solo frecuencia; la bajada solo con `seenTotalBoxes`, igual al total vivo, y a
 *     precio de catálogo (12 → 8 = PACK4-4L ×2 a 170,10€, 24 → 4 = PACK4-4P a 85,05€,
 *     9 → 7 = pack + 3 sueltas a 170,10€); 12 → 12 nunca escribe; y, barrido contra la lógica
 *     de antes copiada tal cual, ningún cuerpo sin `seenTotalBoxes` cambia de resultado, con
 *     cualquier número de cajas, y con 1..8 cajas vivas la señal no cambia nada.
 *
 * Los items llevan la forma de los de Seal (la de los fixtures de test-flavor-core.ts) con los
 * ids del registro (seal-plans), que es de donde los lee getLines.
 */

import {
  boxCountsFromTotal,
  compositionFromLines,
  diffLines,
  exceedsMaxBoxes,
  type FlavorComposition,
  type LadderPrices,
  ladderTotalCents,
  type LineDiff,
  MAX_BOXES,
  type MixPlan,
  mixBoxCount,
  planBoxFields,
  planFromCurrentLines,
  planTargetLines,
  resplitOnBoxChange,
  sameComposition,
  shapeFor,
  type TargetLine,
  validateMix,
} from "@/lib/mix";
import { compositionOutOfRange, screenSawLiveBoxes, targetCompositionFor } from "@/lib/plan-boxes";
import {
  getBoxCount,
  getChargeTotalCents,
  getLines,
  getTotalBoxes,
  mapToSubscription,
  projectPendingTarget,
  type SealSubscription,
} from "@/lib/seal";
import {
  DEFAULT_FLAVOR,
  FLAVOR_KEYS,
  FLAVORS,
  flavorKeyForVariant,
  type FlavorKey,
  PACK4_PRODUCT_ID,
  PACK4_VARIANTS,
  variantForFlavorBox,
} from "@/lib/seal-plans";
import { subscriptionSnapshotProps } from "@/lib/sub-event-props";

let failures = 0;
let passed = 0;

/** `quiet`: en los barridos solo se pintan los fallos (y un resumen al final). */
function check(name: string, cond: boolean, detail = "", quiet = false) {
  if (cond) {
    passed++;
    if (!quiet) console.log(`✓ ${name}`);
  } else {
    failures++;
    console.error(`✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const L: FlavorKey = "salty-lemon";
const W: FlavorKey = "salty-watermelon";
const LADDER: LadderPrices = { oneBoxCents: 2835, pack4Cents: 8505 };

const SL30 = variantForFlavorBox(L, 1)!;
const W30 = variantForFlavorBox(W, 1)!;
const SL90 = variantForFlavorBox(L, 3)!;
const pack = (sku: string) => {
  const v = PACK4_VARIANTS.find((x) => x.sku === sku);
  if (!v) throw new Error(`sin variante ${sku} en el registro`);
  return v.variantId;
};

type Item = {
  id: number;
  variant_id: string;
  product_id: string;
  quantity: number;
  price: string;
  title: string;
  is_one_time_item: number;
  selling_plan_id: string;
};

let nextItemId = 1;
/** Una línea recurrente de Seal. */
const item = (variantId: string, productId: string, quantity: number, price: string): Item => ({
  id: nextItemId++,
  variant_id: variantId,
  product_id: productId,
  quantity,
  price,
  title: "",
  is_one_time_item: 0,
  selling_plan_id: "691259933021",
});
const flavorItem = (flavor: FlavorKey, boxesPerUnit: number, quantity: number, price: string) =>
  item(variantForFlavorBox(flavor, boxesPerUnit)!, FLAVORS[flavor].productId, quantity, price);
const packItem = (sku: string, quantity: number) => item(pack(sku), PACK4_PRODUCT_ID, quantity, "85.05");
const sub = (id: number, items: Item[], interval = "3 month") =>
  ({ id, status: "ACTIVE", delivery_interval: interval, items }) as unknown as SealSubscription;
/** Las líneas que escribe la escalera web para una composición, como items de Seal. */
const itemsOf = (lines: TargetLine[]) =>
  lines.map((t) => item(t.variantId, t.productId, t.quantity, (t.unitPriceCents / 100).toFixed(2)));

console.log("\n── las tres subs de más de 8 cajas ──\n");
{
  const cases: Array<{ name: string; s: SealSubscription; total: number; cents: number; flavor: string }> = [
    { name: "SL90 ×3 (#1797)", s: sub(1797, [item(SL90, FLAVORS[L].productId, 3, "67.93")]), total: 9, cents: 20379, flavor: "Salty Lemon" },
    { name: "SL90 ×4 (#2044)", s: sub(2044, [item(SL90, FLAVORS[L].productId, 4, "67.93")]), total: 12, cents: 27172, flavor: "Salty Lemon" },
    { name: "PACK4-4P ×6 (#5022)", s: sub(5022, [packItem("PACK4-4P", 6)], "6 month"), total: 24, cents: 51030, flavor: "Salty Peach" },
  ];
  for (const { name, s, total, cents, flavor } of cases) {
    const m = mapToSubscription(s, "1");
    check(`${name}: la pantalla enseña ${total} cajas (${total * 30} sobres)`, m.totalBoxes === total, String(m.totalBoxes));
    check(`${name}: boxCount sigue recortado a ${MAX_BOXES}`, m.boxCount === MAX_BOXES, String(m.boxCount));
    check(
      `${name}: totalBoxes es la suma de lines[].boxes`,
      m.lines.reduce((sum, l) => sum + l.boxes, 0) === total,
    );
    check(
      `${name}: cobra lo suyo (${(cents / 100).toFixed(2).replace(".", ",")}€)`,
      m.chargeTotalCents === cents,
      String(m.chargeTotalCents),
    );
    check(`${name}: un solo sabor, ${flavor}`, m.flavorSummary === flavor && m.composition.length === 1, m.flavorSummary);
    check(`${name}: es de más de 8 (las pantallas no le ofrecen cajas ni sabores)`, exceedsMaxBoxes(m));
    check(`${name}: getTotalBoxes ${total}, getBoxCount ${MAX_BOXES}`, getTotalBoxes(s) === total && getBoxCount(s) === MAX_BOXES);
    check(
      `${name}: el email lleva ${total} cajas`,
      subscriptionSnapshotProps(s).boxCount === total,
      String(subscriptionSnapshotProps(s).boxCount),
    );
  }
}

console.log("\n── de 1 a 8 cajas no cambia nada ──\n");
{
  const shapes: Array<[string, SealSubscription]> = [];
  // Escalera vieja: una variante por tramo (SL30..SL180), de cada sabor.
  for (const f of FLAVOR_KEYS) {
    for (let n = 1; n <= 6; n++) shapes.push([`${f} ${n} cajas en una variante`, sub(100 + n, [flavorItem(f, n, 1, "28.35")])]);
  }
  // Cajas sueltas: SL30 × n, como las crea el checkout.
  for (let n = 1; n <= MAX_BOXES; n++) shapes.push([`SL30 ×${n}`, sub(200 + n, [item(SL30, FLAVORS[L].productId, n, "28.35")])]);
  // Las formas con más de una unidad o más de una línea que hay vivas.
  shapes.push(["SL90 ×2 (6 cajas, las 90 subs)", sub(301, [item(SL90, FLAVORS[L].productId, 2, "67.93")])]);
  shapes.push(["SL30 ×2 + W30 ×1 (mezcla del checkout)", sub(302, [item(SL30, FLAVORS[L].productId, 2, "28.35"), item(W30, FLAVORS[W].productId, 1, "28.35")])]);
  shapes.push(["W90 + SL90 (6 cajas, escalera vieja)", sub(303, [flavorItem(W, 3, 1, "67.93"), flavorItem(L, 3, 1, "67.93")])]);
  shapes.push(["PACK4-2L1W1P", sub(304, [packItem("PACK4-2L1W1P", 1)])]);
  for (let k = 0; k <= 4; k++) {
    shapes.push([`PACK4-4L + SL30 ×${k}`, sub(310 + k, [packItem("PACK4-4L", 1), ...(k ? [item(SL30, FLAVORS[L].productId, k, "28.35")] : [])])]);
  }
  shapes.push(["PACK4-4L ×2 (8 cajas de la landing)", sub(320, [packItem("PACK4-4L", 2)])]);
  shapes.push(["PACK4-2L2W + PACK4-3W1P (8 cajas de la landing)", sub(321, [packItem("PACK4-2L2W", 1), packItem("PACK4-3W1P", 1)])]);

  // Todas las composiciones de 1 a 8 cajas con los 4 sabores, escritas como las escribe la
  // escalera web (sueltas, pack, pack + sueltas, dos packs).
  const compositions = (n: number, flavors: FlavorKey[]): FlavorComposition[][] => {
    if (flavors.length === 1) return [[{ flavor: flavors[0], boxes: n }]];
    const out: FlavorComposition[][] = [];
    for (let k = 0; k <= n; k++) {
      for (const rest of compositions(n - k, flavors.slice(1))) {
        out.push([...(k ? [{ flavor: flavors[0], boxes: k }] : []), ...rest].filter((c) => c.boxes > 0));
      }
    }
    return out;
  };
  let sweep = 0;
  for (let n = 1; n <= MAX_BOXES; n++) {
    for (const mix of compositions(n, FLAVOR_KEYS)) {
      const lines = planTargetLines(mix, LADDER).lines;
      shapes.push([`escalera web ${mix.map((c) => `${c.boxes}${c.flavor.split("-")[1][0].toUpperCase()}`).join("+")}`, sub(400 + sweep++, itemsOf(lines))]);
    }
  }

  let same = 0;
  for (const [name, s] of shapes) {
    const m = mapToSubscription(s, "1");
    const ok =
      m.totalBoxes === m.boxCount &&
      m.totalBoxes >= 1 &&
      m.totalBoxes <= MAX_BOXES &&
      m.totalBoxes === m.lines.reduce((sum, l) => sum + l.boxes, 0) &&
      !exceedsMaxBoxes(m) &&
      subscriptionSnapshotProps(s).boxCount === getBoxCount(s);
    check(`${name}: totalBoxes = boxCount`, ok, `total ${m.totalBoxes}, boxCount ${m.boxCount}`, true);
    if (ok) same++;
  }
  console.log(`✓ ${same} de ${shapes.length} formas de 1 a ${MAX_BOXES} cajas: totalBoxes = boxCount (${sweep} de la escalera web)`);

  // Sin línea recurrente (solo extras): las dos valen 1, lo que getBoxCount ha dicho siempre.
  const sinLineas = mapToSubscription(sub(500, [{ ...item(SL30, FLAVORS[L].productId, 1, "28.35"), is_one_time_item: 1 }]), "1");
  check("sin línea recurrente: boxCount 1 y totalBoxes 1", sinLineas.boxCount === 1 && sinLineas.totalBoxes === 1);
}

console.log("\n── boxCountsFromTotal ──\n");
{
  const cases: Array<[number, number, number]> = [
    [0, 1, 1],
    [1, 1, 1],
    [7, 7, 7],
    [8, 8, 8],
    [9, 8, 9],
    [12, 8, 12],
    [24, 8, 24],
  ];
  for (const [total, boxCount, totalBoxes] of cases) {
    const got = boxCountsFromTotal(total);
    check(
      `total ${total} → boxCount ${boxCount}, totalBoxes ${totalBoxes}`,
      got.boxCount === boxCount && got.totalBoxes === totalBoxes,
      JSON.stringify(got),
    );
  }
}

console.log("\n── un cambio a medias (projectPendingTarget) ──\n");
{
  // De 4 cajas a 5 (pack + suelta): las dos cifras, 5.
  const current = mapToSubscription(sub(600, [packItem("PACK4-4L", 1)]), "1");
  const five = projectPendingTarget(current, planTargetLines([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }], LADDER).lines);
  check("objetivo de 5 cajas: boxCount 5 y totalBoxes 5", five.boxCount === 5 && five.totalBoxes === 5, `${five.boxCount}/${five.totalBoxes}`);

  // Un objetivo por encima de 8 (no lo escribe el portal, pero la proyección no puede mentir):
  // SL90 ×4 = 12 cajas → boxCount 8, totalBoxes 12.
  const twelve: TargetLine[] = [
    { productId: FLAVORS[L].productId, variantId: SL90, flavor: L, quantity: 4, unitPriceCents: 6793, boxes: 12, sku: "SL90" },
  ];
  const p = projectPendingTarget(current, twelve);
  check("objetivo de 12 cajas: boxCount 8 y totalBoxes 12", p.boxCount === MAX_BOXES && p.totalBoxes === 12, `${p.boxCount}/${p.totalBoxes}`);

  // Sin objetivo se devuelve la sub tal cual, con su total real.
  const big = mapToSubscription(sub(601, [item(SL90, FLAVORS[L].productId, 4, "67.93")]), "1");
  check("sin objetivo: la misma sub, con sus 12 cajas", projectPendingTarget(big, []).totalBoxes === 12);
}

console.log("\n── bajar de más de 8 cajas desde el portal (1-dic-2026) ──\n");
{
  const P: FlavorKey = "salty-peach";
  const R: FlavorKey = "salty-raw";

  type Body = {
    boxCount?: number;
    seenBoxCount?: unknown;
    seenTotalBoxes?: unknown;
    flavor?: FlavorKey;
    /** Ya validada, como la recibe el núcleo. */
    mix?: FlavorComposition[];
  };
  type Decision =
    | { outcome: "409 subscription_changed" | "409 box_count_out_of_range" | "409 mix_requires_explicit_intent" }
    | { outcome: "espejo" | "escritura"; target: FlavorComposition[]; plan: MixPlan; diff: LineDiff; sameBoxes: boolean };

  /**
   * Lo que decide la ruta con las cajas, en el orden de `changePlan` (plan-core.ts): la
   * pantalla desfasada, la mezcla sin intención explícita, la composición objetivo, el fuera
   * de rango y el plan (espejo o escalera). Las piezas son las de verdad; aquí solo van en
   * fila. `sameBoxes` es su `boxCountUnchanged`: contra las cajas REALES vivas.
   */
  const decide = (body: Body, s: SealSubscription): Decision => {
    const lines = getLines(s);
    const composition = compositionFromLines(lines);
    const liveBoxes = mixBoxCount(composition);
    let sawRealTotal = false;
    if ((body.boxCount !== undefined || body.mix !== undefined) && lines.length > 0) {
      const screen = screenSawLiveBoxes(
        { seenBoxCount: body.seenBoxCount, seenTotalBoxes: body.seenTotalBoxes },
        liveBoxes,
      );
      if (screen.stale) return { outcome: "409 subscription_changed" };
      sawRealTotal = screen.sawRealTotal;
    }
    if (shapeFor(composition) === "split" && body.mix === undefined && body.flavor !== undefined) {
      return { outcome: "409 mix_requires_explicit_intent" };
    }
    const target = targetCompositionFor(
      { requestedMix: body.mix ?? null, flavor: body.flavor, boxCount: body.boxCount, seenBoxCount: body.seenBoxCount, sawRealTotal },
      { composition, flavor: flavorKeyForVariant(lines[0]?.variantId) ?? DEFAULT_FLAVOR, boxCount: lines.length ? liveBoxes : null },
    );
    const changed = lines.length === 0 || !sameComposition(target, composition);
    if (compositionOutOfRange({ compositionChanged: changed, liveBoxes, targetBoxes: mixBoxCount(target), sawRealTotal })) {
      return { outcome: "409 box_count_out_of_range" };
    }
    const plan = changed ? planTargetLines(target, LADDER) : planFromCurrentLines(lines);
    return {
      outcome: changed ? "escritura" : "espejo",
      target,
      plan,
      diff: diffLines(lines, plan.lines),
      sameBoxes: mixBoxCount(target) === liveBoxes,
    };
  };

  /**
   * La lógica de ANTES (5f5756a), copiada tal cual de plan-core.ts: el barrido de abajo exige
   * que ningún cuerpo sin `seenTotalBoxes` cambie de resultado. Es el caso 1 (pestaña de antes,
   * bot) para cualquier número de cajas, y todo el portal de 1 a 8.
   */
  const decideBefore = (body: Body, s: SealSubscription): Decision => {
    const lines = getLines(s);
    const composition = compositionFromLines(lines);
    const liveBoxes = mixBoxCount(composition);
    if ((body.boxCount !== undefined || body.mix !== undefined) && lines.length > 0) {
      const seen = body.seenBoxCount;
      const staleOldTab =
        seen === undefined || seen === null
          ? liveBoxes > 6 && liveBoxes <= MAX_BOXES
          : !(Number(seen) === liveBoxes || Number(seen) === Math.min(liveBoxes, MAX_BOXES));
      if (staleOldTab) return { outcome: "409 subscription_changed" };
    }
    if (shapeFor(composition) === "split" && body.mix === undefined && body.flavor !== undefined) {
      return { outcome: "409 mix_requires_explicit_intent" };
    }
    const currentFlavor = flavorKeyForVariant(lines[0]?.variantId) ?? DEFAULT_FLAVOR;
    const currentBoxCount = lines.length ? liveBoxes : null;
    const target: FlavorComposition[] = (() => {
      if (body.mix) return body.mix;
      if (body.flavor !== undefined) return [{ flavor: body.flavor, boxes: body.boxCount ?? currentBoxCount! }];
      if (body.boxCount !== undefined) {
        const clampShown = body.seenBoxCount === undefined || body.seenBoxCount === null ? 6 : MAX_BOXES;
        if (mixBoxCount(composition) > MAX_BOXES && body.boxCount === clampShown) return composition;
        return composition.length
          ? resplitOnBoxChange(composition, body.boxCount)
          : [{ flavor: currentFlavor, boxes: body.boxCount }];
      }
      return composition.length ? composition : [{ flavor: currentFlavor, boxes: currentBoxCount! }];
    })();
    const changed = lines.length === 0 || !sameComposition(target, composition);
    if (changed && liveBoxes > MAX_BOXES) return { outcome: "409 box_count_out_of_range" };
    const plan = changed ? planTargetLines(target, LADDER) : planFromCurrentLines(lines);
    return {
      outcome: changed ? "escritura" : "espejo",
      target,
      plan,
      diff: diffLines(lines, plan.lines),
      sameBoxes: mixBoxCount(target) === liveBoxes,
    };
  };

  const lineSummary = (plan: MixPlan) =>
    plan.lines.map((l) => `${l.sku || l.variantId}×${l.quantity}@${l.unitPriceCents}`).join(" + ");
  /** Todo lo que decide la ruta, en una cadena: para comparar antes y después. */
  const canon = (d: Decision) =>
    d.outcome === "espejo" || d.outcome === "escritura"
      ? `${d.outcome} ${JSON.stringify(d.target)} ${lineSummary(d.plan)} ${d.plan.totalCents} noop=${d.diff.noop} same=${d.sameBoxes}`
      : d.outcome;
  const writes = (d: Decision) => (d.outcome === "escritura" ? d : null);

  const S9 = sub(1797, [item(SL90, FLAVORS[L].productId, 3, "67.93")], "3 month");
  const S12 = sub(2044, [item(SL90, FLAVORS[L].productId, 4, "67.93")], "4 month");
  const S24 = sub(5022, [packItem("PACK4-4P", 6)], "6 month");
  const overMaxSubs: Array<[string, SealSubscription]> = [
    ["SL90 ×3 (9)", S9],
    ["SL90 ×4 (12)", S12],
    ["PACK4-4P ×6 (24)", S24],
  ];

  // ── Caso 1: pestaña de antes o bot. Solo frecuencia, como hasta hoy. ──
  for (const [name, s] of overMaxSubs) {
    const viejo = decide({ boxCount: 8, seenBoxCount: 8 }, s);
    check(
      `${name}: cuerpo viejo (boxCount 8, seenBoxCount 8, sin seenTotalBoxes) = solo frecuencia, sin escribir líneas`,
      viejo.outcome === "espejo" && viejo.diff.noop && viejo.plan.totalCents === getChargeTotalCents(s),
      canon(viejo),
    );
    const antes = decide({ boxCount: 6 }, s);
    check(
      `${name}: pestaña de antes del 1-dic (boxCount 6, sin seenBoxCount) = solo frecuencia`,
      antes.outcome === "espejo" && antes.diff.noop,
      canon(antes),
    );
    const viejoBaja = decide({ boxCount: 4, seenBoxCount: 8 }, s);
    check(
      `${name}: una pantalla vieja que pide 4 sin la señal sigue siendo 409, como hasta hoy`,
      viejoBaja.outcome === "409 box_count_out_of_range",
      canon(viejoBaja),
    );
  }

  // ── Caso 2: pantalla nueva sin número. No manda cajas: solo frecuencia. ──
  for (const [name, s] of overMaxSubs) {
    const fields = planBoxFields(mapToSubscription(s, "1"), null);
    const d = decide(fields, s);
    check(
      `${name}: pantalla nueva sin número elegido no manda cajas y es solo frecuencia`,
      Object.keys(fields).length === 0 && d.outcome === "espejo" && d.diff.noop,
      `${JSON.stringify(fields)} → ${canon(d)}`,
    );
  }

  // ── Caso 3: pantalla nueva, bajada a N con el total real. A catálogo. ──
  // La escritura: de la SL90 vieja al modelo nuevo es quitar y añadir (el núcleo arma la
  // reparación antes de tocar nada); del PACK4-4P ×6 a menos packs es la MISMA variante, así
  // que `edit_items` le cambia la cantidad en el sitio, sin añadir ni quitar líneas.
  const diffSummary = (diff: LineDiff) =>
    `edits ${diff.edits.map((e) => `${e.variantId}×${e.quantity}@${e.unitPrice}`).join(",") || "-"}` +
    ` · adds ${diff.adds.map((a) => `${a.sku}×${a.quantity}`).join(",") || "-"}` +
    ` · removes ${diff.removes.length}`;
  const PACK_4P = pack("PACK4-4P");
  const bajadas: Array<[string, SealSubscription, number, string, number, string]> = [
    ["12 → 8 Lemon", S12, 8, "PACK4-4L×2@8505", 17010, "edits - · adds PACK4-4L×2 · removes 1"],
    ["24 Peach → 4", S24, 4, "PACK4-4P×1@8505", 8505, `edits ${PACK_4P}×1@85.05 · adds - · removes 0`],
    ["9 → 7", S9, 7, "PACK4-4L×1@8505 + SL30×3@2835", 17010, "edits - · adds PACK4-4L×1,SL30×3 · removes 1"],
    ["12 → 1", S12, 1, "SL30×1@2835", 2835, "edits - · adds SL30×1 · removes 1"],
    ["24 → 8", S24, 8, "PACK4-4P×2@8505", 17010, `edits ${PACK_4P}×2@85.05 · adds - · removes 0`],
  ];
  for (const [name, s, n, lines, cents, writesWanted] of bajadas) {
    const sub = mapToSubscription(s, "1");
    const fields = planBoxFields(sub, n);
    check(
      `${name}: la pantalla manda boxCount ${n}, seenBoxCount ${MAX_BOXES} y seenTotalBoxes ${sub.totalBoxes}`,
      JSON.stringify(fields) === JSON.stringify({ boxCount: n, seenBoxCount: MAX_BOXES, seenTotalBoxes: sub.totalBoxes }),
      JSON.stringify(fields),
    );
    const d = writes(decide(fields, s));
    check(
      `${name}: escribe ${lines} = ${(cents / 100).toFixed(2).replace(".", ",")}€`,
      !!d && lineSummary(d.plan) === lines && d.plan.totalCents === cents,
      d ? `${lineSummary(d.plan)} ${d.plan.totalCents}` : canon(decide(fields, s)),
    );
    check(
      `${name}: no son «mismas cajas»: catálogo de ${n}, nunca los ${(getChargeTotalCents(s) / 100).toFixed(2).replace(".", ",")}€ de ahora`,
      !!d && !d.sameBoxes && d.plan.totalCents === ladderTotalCents(n, LADDER) && d.plan.residualCents === 0,
    );
    check(
      `${name}: escrituras en Seal: ${writesWanted}`,
      !!d && !d.diff.noop && diffSummary(d.diff) === writesWanted,
      d ? diffSummary(d.diff) : "",
    );
  }

  // ── `seenTotalBoxes` que ya no es el vivo: 409 antes de nada. ──
  const S8 = sub(8888, [packItem("PACK4-4L", 2)], "4 month");
  const desfasadas: Array<[string, Body, SealSubscription]> = [
    ["vio 12 y ahora son 24", { boxCount: 8, seenBoxCount: 8, seenTotalBoxes: 12 }, S24],
    ["vio 12 y ahora son 9", { boxCount: 8, seenBoxCount: 8, seenTotalBoxes: 12 }, S9],
    ["vio 12 y soporte ya la bajó a 8", { boxCount: 4, seenBoxCount: 8, seenTotalBoxes: 12 }, S8],
    ["un total ilegible", { boxCount: 8, seenBoxCount: 8, seenTotalBoxes: "doce" }, S12],
  ];
  for (const [name, body, s] of desfasadas) {
    check(`seenTotalBoxes desfasado (${name}): 409 subscription_changed`, decide(body, s).outcome === "409 subscription_changed", canon(decide(body, s)));
  }
  check(
    "… que el recorte solo no habría visto: seenBoxCount 8 cuadra con 9 y con 24",
    !screenSawLiveBoxes({ seenBoxCount: 8 }, 9).stale && !screenSawLiveBoxes({ seenBoxCount: 8 }, 24).stale,
  );

  // ── 12 → 12: nunca una escritura. ──
  check("12 → 12 Watermelon (cambiar de sabor con las mismas cajas): 409", decide({ flavor: W }, S12).outcome === "409 box_count_out_of_range");
  check(
    "12 → 12 aunque traiga el total real: sin boxCount no hay bajada, 409",
    decide({ flavor: W, seenTotalBoxes: 12 }, S12).outcome === "409 box_count_out_of_range",
  );
  check(
    "una mezcla de 12 no pasa la validación (400 antes de leer nada)",
    !validateMix([{ flavor: L, boxes: 6 }, { flavor: W, boxes: 6 }]).ok,
  );
  check(
    "y si 12 → 12 llegara con la señal, fuera de rango igual (y 12 → 9 también: más de 8 no se tarifica)",
    compositionOutOfRange({ compositionChanged: true, liveBoxes: 12, targetBoxes: 12, sawRealTotal: true }) &&
      compositionOutOfRange({ compositionChanged: true, liveBoxes: 12, targetBoxes: 9, sawRealTotal: true }),
  );
  const espejo12 = decide({ boxCount: 8, seenBoxCount: 8 }, S12);
  check("12 con boxCount 8 y sin la señal: espejo, ni una escritura de líneas", espejo12.outcome === "espejo" && espejo12.diff.noop);

  // ── planBoxFields con 1..8 cajas: lo de siempre, sin la señal. ──
  let fieldsSame = 0;
  let fieldsTotal = 0;
  for (let n = 1; n <= MAX_BOXES; n++) {
    const s8 = { boxCount: n, totalBoxes: n };
    for (const chosen of [null, 1, 2, 3, 4, 5, 6, 7, 8]) {
      fieldsTotal++;
      const f = planBoxFields(s8, chosen);
      const ok = JSON.stringify(f) === JSON.stringify({ boxCount: chosen ?? n, seenBoxCount: n });
      check(`planBoxFields(${n} cajas, ${chosen}) como siempre`, ok, JSON.stringify(f), true);
      if (ok) fieldsSame++;
    }
  }
  console.log(`✓ planBoxFields con 1..8 cajas: ${fieldsSame} de ${fieldsTotal} iguales que siempre (boxCount y seenBoxCount, sin seenTotalBoxes)`);

  // ── Barrido: antes y después, cualquier cuerpo, cualquier número de cajas. ──
  const lives: Array<[string, SealSubscription]> = [
    ...[1, 2, 3, 4, 5, 6].map((n) => [`SL ${n} cajas (escalera vieja)`, sub(700 + n, [flavorItem(L, n, 1, "28.35")])] as [string, SealSubscription]),
    ["W90", sub(711, [flavorItem(W, 3, 1, "67.93")])],
    ["P120", sub(712, [flavorItem(P, 4, 1, "90.57")])],
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`SL30 ×${n}`, sub(720 + n, [item(SL30, FLAVORS[L].productId, n, "28.35")])] as [string, SealSubscription]),
    ["SL30 ×2 + W30 (mezcla)", sub(731, [item(SL30, FLAVORS[L].productId, 2, "28.35"), item(W30, FLAVORS[W].productId, 1, "28.35")])],
    ["PACK4-2L1W1P", sub(732, [packItem("PACK4-2L1W1P", 1)])],
    ["PACK4-4L + SL30 ×3 (7)", sub(733, [packItem("PACK4-4L", 1), item(SL30, FLAVORS[L].productId, 3, "28.35")])],
    ["PACK4-4L ×2 (8)", sub(734, [packItem("PACK4-4L", 2)])],
    ["PACK4-2L2W + PACK4-3W1P (8)", sub(735, [packItem("PACK4-2L2W", 1), packItem("PACK4-3W1P", 1)])],
    ...overMaxSubs,
    ["SL90 ×2 + W90 (9, mezcla)", sub(741, [item(SL90, FLAVORS[L].productId, 2, "67.93"), flavorItem(W, 3, 1, "67.93")])],
    ["PACK4-4L ×2 + SL30 (9)", sub(742, [packItem("PACK4-4L", 2), item(SL30, FLAVORS[L].productId, 1, "28.35")])],
  ];
  const mixes = [
    [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }],
    [{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }],
    [{ flavor: P, boxes: 3 }],
    [{ flavor: L, boxes: 1 }, { flavor: W, boxes: 1 }, { flavor: P, boxes: 1 }, { flavor: R, boxes: 1 }],
  ].map((raw) => {
    const v = validateMix(raw);
    if (!v.ok) throw new Error(`mezcla de prueba inválida: ${v.code}`);
    return v.mix;
  });
  const bodiesFor = (live: number): Body[] => {
    const seens: unknown[] = [undefined, null, 6, 8, live, Math.min(live, MAX_BOXES), live - 1, "8"];
    const out: Body[] = [{}, { flavor: W }];
    for (const boxCount of [undefined, 1, 2, 3, 4, 5, 6, 7, 8]) {
      for (const seenBoxCount of seens) {
        out.push({ boxCount, seenBoxCount });
        out.push({ boxCount, seenBoxCount, flavor: W });
      }
    }
    for (const mix of mixes) {
      for (const seenBoxCount of seens) {
        out.push({ mix, seenBoxCount });
        out.push({ mix, boxCount: mixBoxCount(mix), seenBoxCount });
      }
    }
    return out;
  };

  let sweptOld = 0;
  let sameOld = 0;
  let sweptSignal = 0;
  let okSignal = 0;
  for (const [name, s] of lives) {
    const live = getTotalBoxes(s);
    for (const body of bodiesFor(live)) {
      // Sin `seenTotalBoxes`: exactamente lo de antes (casos 1 y 2, y todo el portal de 1 a 8).
      sweptOld++;
      const now = canon(decide(body, s));
      const before = canon(decideBefore(body, s));
      check(`${name} ${JSON.stringify(body)}: sin la señal, lo de antes`, now === before, `ahora ${now} | antes ${before}`, true);
      if (now === before) sameOld++;

      // Con `seenTotalBoxes`.
      const asksBoxes = body.boxCount !== undefined || body.mix !== undefined;
      const withTotal = canon(decide({ ...body, seenTotalBoxes: live }, s));
      const wrongTotal = canon(decide({ ...body, seenTotalBoxes: live + 1 }, s));
      let ok: boolean;
      if (live <= MAX_BOXES || !asksBoxes) {
        // Con 1..8 cajas (o sin cajas en la petición) la señal no cambia nada; si no es el
        // total vivo y la petición trae cajas, 409.
        ok = withTotal === now && wrongTotal === (asksBoxes ? "409 subscription_changed" : now);
      } else {
        // Más de 8 con cajas en la petición: si la pantalla no estaba desfasada, la señal
        // convierte el número en una bajada a catálogo; con otro total, 409.
        const d = decide({ ...body, seenTotalBoxes: live }, s);
        const target = body.mix ?? (body.flavor !== undefined ? [{ flavor: body.flavor, boxes: body.boxCount! }] : null);
        const wanted = target ?? resplitOnBoxChange(compositionFromLines(getLines(s)), body.boxCount!);
        ok =
          wrongTotal === "409 subscription_changed" &&
          (now === "409 subscription_changed"
            ? withTotal === now
            : now === "409 mix_requires_explicit_intent"
              ? withTotal === now
              : d.outcome === "escritura" &&
                JSON.stringify(d.target) === JSON.stringify(wanted) &&
                !d.sameBoxes &&
                d.plan.totalCents === ladderTotalCents(mixBoxCount(wanted), LADDER));
      }
      sweptSignal++;
      check(`${name} ${JSON.stringify(body)}: con la señal`, ok, `sin ${now} | con ${withTotal} | otro total ${wrongTotal}`, true);
      if (ok) okSignal++;
    }
  }
  console.log(`✓ sin seenTotalBoxes: ${sameOld} de ${sweptOld} peticiones deciden exactamente lo de antes (${lives.length} subs de 1 a 24 cajas)`);
  console.log(`✓ con seenTotalBoxes: ${okSignal} de ${sweptSignal}: nada cambia con 1..8; con más de 8, bajada a catálogo o 409`);
}

console.log(`\n${"=".repeat(60)}`);
if (failures) {
  console.error(`FALLOS: ${failures} de ${passed + failures} comprobaciones`);
  process.exit(1);
}
console.log(`OK — test-total-boxes: ${passed} comprobaciones pasan`);
