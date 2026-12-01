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
 *     los emails (subscriptionSnapshotProps).
 *
 * Los items llevan la forma de los de Seal (la de los fixtures de test-flavor-core.ts) con los
 * ids del registro (seal-plans), que es de donde los lee getLines.
 */

import {
  boxCountsFromTotal,
  exceedsMaxBoxes,
  type FlavorComposition,
  type LadderPrices,
  MAX_BOXES,
  planTargetLines,
  type TargetLine,
} from "@/lib/mix";
import {
  getBoxCount,
  getTotalBoxes,
  mapToSubscription,
  projectPendingTarget,
  type SealSubscription,
} from "@/lib/seal";
import {
  FLAVOR_KEYS,
  FLAVORS,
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

console.log(`\n${"=".repeat(60)}`);
if (failures) {
  console.error(`FALLOS: ${failures} de ${passed + failures} comprobaciones`);
  process.exit(1);
}
console.log(`OK — test-total-boxes: ${passed} comprobaciones pasan`);
