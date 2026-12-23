/**
 * Tests de src/lib/mix.ts. Sin framework (el repo no tiene ninguno): aserciones a mano.
 *
 *   npx tsx scripts/test-mix.ts
 *
 * ESCALERA WEB (2026-08-22): 1-3 cajas = n × 28,35 · 4 = pack 3+1 a 85,05 ·
 * 5-7 = pack + sueltas (113,40 / 141,75 / 170,10) · 8 = dos packs (170,10, desde el
 * 1-dic-2026). Todo a precio de catálogo. El bloque importante es el exhaustivo de
 * planTargetLines: para CADA composición alcanzable de 1-2 sabores y 1-8 cajas
 * comprueba que las líneas cuadran el tramo exacto, que cada pack lleva la variante de
 * mezcla correcta, que las sueltas salen del sabor con más cajas (empate → Lemon) y que
 * dos packs iguales van en una sola línea ×2. Los modelos VIEJOS (variante por tramo,
 * split con precio custom) se siguen probando como LECTURA: contratos vivos los llevan
 * y solo se reprecian cuando su dueño edita.
 */

import {
  asBoxCount,
  boxesForVariantQuantity,
  chargeTotalCents,
  compositionFromLines,
  compositionLabel,
  diffLines,
  distributeUnitPrices,
  isMixed,
  ladderTotalCents,
  type LadderPrices,
  MAX_BOXES,
  mixBoxCount,
  packSplit,
  planFromCurrentLines,
  planTargetLines,
  resplitOnBoxChange,
  sameComposition,
  shapeFor,
  shortLabel,
  validateMix,
  type FlavorComposition,
  type SubscriptionLine,
  type TargetLine,
  preservedPriceApplies,
  repriceInPlace,
  planPreservingCharge,
} from "../src/lib/mix";
import {
  FLAVOR_KEYS,
  FLAVORS,
  PACK4_BY_VARIANT,
  PACK4_PRODUCT_ID,
  PACK4_VARIANTS,
  pack4VariantForComposition,
  type FlavorKey,
} from "../src/lib/seal-plans";
import { boxCountFromOrderLines, compositionFromOrderLines } from "../src/lib/order-lines";

/** La escalera web, en céntimos. 4 cajas cuestan lo mismo que 3 y 8 lo mismo que 7: la
 *  caja que completa un pack es la gratis. */
const LADDER: LadderPrices = { oneBoxCents: 2835, pack4Cents: 8505 };
const TIER_NEW: Record<number, number> = {
  1: 2835, 2: 5670, 3: 8505, 4: 8505, 5: 11340, 6: 14175, 7: 17010, 8: 17010,
};

/** La escalera VIEJA (variantes por tramo), solo para fixtures de lectura legacy. */
const TIER_OLD: Record<number, number> = { 1: 2835, 2: 5670, 3: 6793, 4: 9057, 5: 10395, 6: 12474 };

const L: FlavorKey = "salty-lemon";
const W: FlavorKey = "salty-watermelon";
const P: FlavorKey = "salty-peach";

let passed = 0;
const failures: string[] = [];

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
function throws(fn: () => unknown, msg: string) {
  try { fn(); failures.push(`${msg} (no lanzó)`); } catch { passed++; }
}

/** Todas las particiones de n en exactamente k partes >= 1, en orden descendente. */
function partitions(n: number, k: number): number[][] {
  if (k === 1) return n >= 1 ? [[n]] : [];
  const out: number[][] = [];
  for (let first = n - (k - 1); first >= 1; first--) {
    for (const rest of partitions(n - first, k - 1)) out.push([first, ...rest]);
  }
  return out;
}

/** Composición agregada de un array de TargetLine (el pack aporta su composition). */
function targetComposition(lines: TargetLine[]): FlavorComposition[] {
  const byFlavor = new Map<FlavorKey, number>();
  for (const l of lines) {
    const parts = l.composition ?? [{ flavor: l.flavor, boxes: l.boxes }];
    for (const p of parts) byFlavor.set(p.flavor, (byFlavor.get(p.flavor) ?? 0) + p.boxes);
  }
  return [...byFlavor].map(([flavor, boxes]) => ({ flavor, boxes }));
}

/** Simula el estado vivo tras aplicar un target (para probar idempotencia). */
function appliedLines(lines: TargetLine[], firstItemId = 900): SubscriptionLine[] {
  return lines.map((l, i) => ({
    itemId: firstItemId + i,
    productId: l.productId,
    variantId: l.variantId,
    flavor: l.flavor,
    boxes: l.boxes,
    quantity: l.quantity,
    unitPrice: (l.unitPriceCents / 100).toFixed(2),
    sellingPlanId: "691259900253",
    ...(l.composition ? { composition: l.composition.map((c) => ({ ...c })) } : {}),
  }));
}

// ── 0. ladderTotalCents: LA escalera, en un solo sitio ───────────────────────
console.log("\n=== ladderTotalCents (escalera web) ===");
eq(MAX_BOXES, 8, "el tope de cajas por envío es 8 (1-dic-2026)");
for (let n = 1; n <= MAX_BOXES; n++) {
  eq(ladderTotalCents(n, LADDER), TIER_NEW[n], `escalera ${n} cajas = ${TIER_NEW[n]}c`);
}
eq(ladderTotalCents(3, LADDER), ladderTotalCents(4, LADDER), "3 y 4 cajas cuestan lo mismo: la 4ª es gratis");
eq(ladderTotalCents(7, LADDER), ladderTotalCents(8, LADDER), "7 y 8 cajas cuestan lo mismo: la 8ª es gratis");
eq(ladderTotalCents(7, LADDER), LADDER.pack4Cents + 3 * LADDER.oneBoxCents, "7 cajas = pack + 3 sueltas (170,10)");
eq(ladderTotalCents(8, LADDER), 2 * LADDER.pack4Cents, "8 cajas = 2 packs (170,10), no pack + 4 sueltas (198,45)");
throws(() => ladderTotalCents(0, LADDER), "0 cajas lanza");
throws(() => ladderTotalCents(9, LADDER), "9 cajas lanza (por encima del tope)");
throws(() => ladderTotalCents(3, { oneBoxCents: 28.35, pack4Cents: 8505 }), "céntimos no enteros lanzan");
throws(() => ladderTotalCents(3, { oneBoxCents: 0, pack4Cents: 8505 }), "precio 0 lanza");

// ── 1. packSplit: reparto canónico pack ↔ sueltas ────────────────────────────
console.log("\n=== packSplit (reparto canónico) ===");
eq(packSplit([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }]),
   { packs: [[{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }]], singles: [{ flavor: L, boxes: 1 }] },
   "3L+2W → pack 2L+2W + 1 suelta de Lemon (el sabor con más cajas)");
eq(packSplit([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 3 }]),
   { packs: [[{ flavor: W, boxes: 3 }, { flavor: L, boxes: 1 }]], singles: [{ flavor: L, boxes: 2 }] },
   "3L+3W → empate: las sueltas salen de Lemon → pack 1L+3W + SL30×2");
eq(packSplit([{ flavor: L, boxes: 6 }]),
   { packs: [[{ flavor: L, boxes: 4 }]], singles: [{ flavor: L, boxes: 2 }] },
   "6L → pack 4L + SL30×2");
eq(packSplit([{ flavor: L, boxes: 1 }, { flavor: W, boxes: 4 }]),
   { packs: [[{ flavor: W, boxes: 3 }, { flavor: L, boxes: 1 }]], singles: [{ flavor: W, boxes: 1 }] },
   "1L+4W → pack 1L+3W + W30×1");
eq(packSplit([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }]),
   { packs: [[{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }]], singles: [] },
   "4 cajas exactas → todo al pack, sin sueltas");
eq(packSplit([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }]),
   { packs: [], singles: [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }] },
   "menos de 4 cajas → sin pack");
// 7 cajas (1-dic-2026): un pack + 3 sueltas, con la misma regla de las sueltas.
eq(packSplit([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }]),
   { packs: [[{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }]], singles: [{ flavor: L, boxes: 3 }] },
   "5L+2W (7) → pack 2L+2W + SL30×3");
eq(packSplit([{ flavor: L, boxes: 7 }]),
   { packs: [[{ flavor: L, boxes: 4 }]], singles: [{ flavor: L, boxes: 3 }] },
   "7L → pack 4L + SL30×3");
// 8 cajas: DOS packs y ninguna suelta. El primero se llena con el dominante.
eq(packSplit([{ flavor: L, boxes: 8 }]),
   { packs: [[{ flavor: L, boxes: 4 }], [{ flavor: L, boxes: 4 }]], singles: [] },
   "8L → 4L + 4L (planTargetLines los junta en PACK4-4L ×2)");
eq(packSplit([{ flavor: L, boxes: 6 }, { flavor: W, boxes: 2 }]),
   { packs: [[{ flavor: L, boxes: 4 }], [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }]], singles: [] },
   "6L+2W (8) → 4L + 2L2W");
eq(packSplit([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 3 }]),
   { packs: [[{ flavor: L, boxes: 4 }], [{ flavor: W, boxes: 3 }, { flavor: L, boxes: 1 }]], singles: [] },
   "5L+3W (8) → 4L + 1L3W");
eq(packSplit([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }]),
   { packs: [[{ flavor: L, boxes: 4 }], [{ flavor: W, boxes: 4 }]], singles: [] },
   "4L+4W (8) → 4L + 4W (empate: Lemon primero)");
eq(packSplit([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 3 }, { flavor: P, boxes: 2 }]),
   { packs: [[{ flavor: L, boxes: 3 }, { flavor: W, boxes: 1 }], [{ flavor: W, boxes: 2 }, { flavor: P, boxes: 2 }]], singles: [] },
   "3L+3W+2P (8) → 3L1W + 2W2P");
// Propiedad de estabilidad: pasar de 5 a 6, y de 6 a 7, manteniendo el dominante conserva
// la variante del pack (el cambio será un edit de cantidad, no un swap).
eq(packSplit([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }]).packs,
   packSplit([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 2 }]).packs,
   "5→6 con el mismo dominante: misma variante de pack");
eq(packSplit([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 2 }]).packs,
   packSplit([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }]).packs,
   "6→7 con el mismo dominante: misma variante de pack");
// Y de 7 a 8 el pack que había sigue estando (el nuevo se añade, las sueltas se van).
ok(packSplit([{ flavor: L, boxes: 6 }, { flavor: W, boxes: 2 }]).packs
     .some((p) => sameComposition(p, packSplit([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }]).packs[0])),
   "7→8 con el mismo dominante: el pack de las 7 sigue entre los 2 de las 8");
// Cambiar la mezcla de 8 cajas con un dominante de 4+ conserva el pack puro.
ok([[6, 2], [5, 3], [4, 4]].every(([l, w]) =>
     sameComposition(packSplit([{ flavor: L, boxes: l }, { flavor: W, boxes: w }]).packs[0], [{ flavor: L, boxes: 4 }])),
   "8 cajas 6L2W → 5L3W → 4L4W: el PACK4-4L se queda, solo cambia el otro pack");

// ── 2. planTargetLines: exhaustivo sobre la escalera web ─────────────────────
console.log("\n=== planTargetLines (exhaustivo, escalera web) ===");
const allCompositions: FlavorComposition[][] = [];
for (let n = 1; n <= MAX_BOXES; n++) {
  allCompositions.push([{ flavor: L, boxes: n }], [{ flavor: W, boxes: n }]);
  for (const [a, b] of partitions(n, 2)) {
    allCompositions.push([{ flavor: L, boxes: a }, { flavor: W, boxes: b }]);
  }
}
for (const mix of allCompositions) {
  const n = mixBoxCount(mix);
  const label = mix.map((c) => `${c.boxes}${c.flavor === L ? "L" : "W"}`).join("+");
  const plan = planTargetLines(mix, LADDER);
  eq(plan.totalCents, TIER_NEW[n], `${label}: cobra el tramo exacto ${TIER_NEW[n]}c`);
  eq(plan.residualCents, 0, `${label}: residual 0 (todo catálogo)`);
  eq(plan.boxCount, n, `${label}: boxCount del plan = ${n}`);
  ok(plan.lines.every((l) => Number.isInteger(l.unitPriceCents) && l.unitPriceCents > 0),
     `${label}: precios enteros positivos`);
  ok(sameComposition(targetComposition(plan.lines), mix),
     `${label}: las líneas reconstruyen la composición pedida`);
  ok(new Set(plan.lines.map((l) => l.variantId)).size === plan.lines.length,
     `${label}: ninguna variante en dos líneas (sería la firma de un duplicado)`);
  const packLines = plan.lines.filter((l) => l.productId === PACK4_PRODUCT_ID);
  if (n < 4) {
    eq(packLines.length, 0, `${label}: sin pack por debajo de 4 cajas`);
    ok(plan.lines.every((l) => l.variantId === FLAVORS[l.flavor].variantByBoxCount[1]),
       `${label}: solo variantes de 1 caja`);
    ok(plan.lines.every((l) => l.unitPriceCents === LADDER.oneBoxCents),
       `${label}: 1 caja a 28,35 de catálogo`);
  } else {
    const packs = Math.floor(n / 4);
    eq(packLines.reduce((s, l) => s + l.quantity, 0), packs, `${label}: ${packs} pack(s) en total`);
    ok(packLines.length >= 1 && packLines.length <= packs, `${label}: entre 1 y ${packs} línea(s) de pack`);
    for (const pk of packLines) {
      eq(pk.unitPriceCents, LADDER.pack4Cents, `${label}: pack a 85,05 por unidad`);
      eq(pk.boxes, 4 * pk.quantity, `${label}: el pack lleva 4 cajas por unidad`);
      eq(mixBoxCount(pk.composition ?? []), 4 * pk.quantity, `${label}: la composición del pack suma 4 × quantity`);
      // La variante es la de la mezcla de UNA unidad (la composición de la línea es × quantity).
      const perUnit = (pk.composition ?? []).map((c) => ({ flavor: c.flavor, boxes: c.boxes / pk.quantity }));
      const def = pack4VariantForComposition(perUnit);
      eq(def?.variantId, pk.variantId, `${label}: variante de mezcla correcta`);
      eq(def?.sku, pk.sku, `${label}: SKU PACK4-* real (Hive lo descompone)`);
    }
    const singles = plan.lines.filter((l) => l.productId !== PACK4_PRODUCT_ID);
    eq(singles.reduce((s, l) => s + l.boxes, 0), n % 4, `${label}: sueltas = n mod 4`);
    ok(singles.every((l) => l.variantId === FLAVORS[l.flavor].variantByBoxCount[1]),
       `${label}: sueltas en variante de 1 caja`);
    // 8 cajas de UN sabor = los dos packs son iguales: UNA línea con quantity 2.
    if (n === 8 && mix.length === 1) {
      eq(packLines.length, 1, `${label}: dos packs iguales en UNA línea`);
      eq(packLines[0].quantity, 2, `${label}: esa línea con quantity 2`);
    }
  }
  // Idempotencia del retry: aplicar el target y volver a diffear es noop.
  ok(diffLines(appliedLines(plan.lines), plan.lines).noop, `${label}: retry = noop`);
}
console.log(`  ${allCompositions.length} composiciones, todas cuadran el tramo con residual 0`);

// Casos con nombre (los del reparto canónico).
const p32 = planTargetLines([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }], LADDER);
eq(p32.lines.map((l) => `${l.sku}x${l.quantity}@${(l.unitPriceCents / 100).toFixed(2)}`),
   ["PACK4-2L2W" + "x1@85.05", "SL30x1@28.35"], "3L+2W → pack 2L+2W + SL30×1 = 113,40");
const p22 = planTargetLines([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }], LADDER);
eq(p22.lines[0].variantId, "65636234690909", "2L+2W → variante 65636234690909 a 85,05");
const p4L = planTargetLines([{ flavor: L, boxes: 4 }], LADDER);
eq(p4L.lines.map((l) => `${l.sku}x${l.quantity}`), ["PACK4-4Lx1"], "4L → una línea PACK4-4L");
eq(p4L.shape, "packed", "4 cajas de un sabor: shape packed (sin migración de BD)");
eq(p22.shape, "split", "4 cajas mezcladas: shape split (una línea, dos sabores)");
const p3L = planTargetLines([{ flavor: L, boxes: 3 }], LADDER);
eq(p3L.lines.map((l) => `${l.sku}x${l.quantity}@${(l.unitPriceCents / 100).toFixed(2)}`),
   ["SL30x3@28.35"], "3 limón ya NO es SL90: es SL30×3 a 28,35 = 85,05");
const p21 = planTargetLines([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }], LADDER);
eq(p21.lines.map((l) => `${l.sku}x${l.quantity}@${(l.unitPriceCents / 100).toFixed(2)}`),
   ["SL30x2@28.35", "W30x1@28.35"], "2L+1W → catálogo puro (desaparecen 22,64/22,65)");

// 7 y 8 cajas (1-dic-2026).
const fmtLines = (p: { lines: TargetLine[] }) =>
  p.lines.map((l) => `${l.sku}x${l.quantity}@${(l.unitPriceCents / 100).toFixed(2)}`);
const p7L = planTargetLines([{ flavor: L, boxes: 7 }], LADDER);
eq(fmtLines(p7L), ["PACK4-4Lx1@85.05", "SL30x3@28.35"], "7L → PACK4-4L + SL30×3 = 170,10");
eq(p7L.totalCents, 17010, "7 cajas: 170,10");
const p52 = planTargetLines([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }], LADDER);
eq(fmtLines(p52), ["PACK4-2L2Wx1@85.05", "SL30x3@28.35"], "5L+2W → PACK4-2L2W + SL30×3");
const p8L = planTargetLines([{ flavor: L, boxes: 8 }], LADDER);
eq(fmtLines(p8L), ["PACK4-4Lx2@85.05"], "8L → UNA línea PACK4-4L ×2 (como la crea el checkout)");
eq(p8L.totalCents, 17010, "8 cajas: 170,10 (2 packs), no 198,45 (pack + 4 sueltas)");
eq(p8L.lines[0].boxes, 8, "8L: la línea ×2 lleva 8 cajas");
eq(p8L.lines[0].composition, [{ flavor: L, boxes: 8 }], "8L: composición de la línea × quantity, como getLines");
eq(p8L.shape, "packed", "8 cajas de un sabor: shape packed");
const p44 = planTargetLines([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }], LADDER);
eq(fmtLines(p44), ["PACK4-4Lx1@85.05", "PACK4-4Wx1@85.05"], "4L+4W → PACK4-4L + PACK4-4W");
const p251 = planTargetLines([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 5 }, { flavor: P, boxes: 1 }], LADDER);
eq(fmtLines(p251), ["PACK4-4Wx1@85.05", "PACK4-2L1W1Px1@85.05"],
   "2L+5W+1P (la mezcla del ejemplo de la landing) → PACK4-4W + PACK4-2L1W1P, 170,10");
eq(p251.totalCents, 17010, "2L+5W+1P: 170,10");

throws(() => planTargetLines([{ flavor: L, boxes: 9 }], LADDER), "9 cajas lanza");
throws(() => planTargetLines([{ flavor: L, boxes: 12 }], LADDER), "12 cajas lanza");
throws(() => planTargetLines([{ flavor: L, boxes: 3 }], { oneBoxCents: 0, pack4Cents: 8505 }),
       "precios inválidos lanzan");

// ── 3. distributeUnitPrices (LEGACY, solo lectura de splits viejos) ──────────
console.log("\n=== distributeUnitPrices (legacy, propiedad del dinero) ===");
let splitCases = 0;
for (let boxes = 1; boxes <= 6; boxes++) {
  for (let k = 1; k <= 4; k++) {
    for (const part of partitions(boxes, k)) {
      const { units, chargedCents, residualCents } = distributeUnitPrices(TIER_OLD[boxes], part);
      const label = `${boxes} cajas ${part.join("+")}`;
      ok(chargedCents <= TIER_OLD[boxes], `${label}: cobra ${chargedCents} > tramo ${TIER_OLD[boxes]}`);
      ok(residualCents >= 0, `${label}: residuo negativo ${residualCents}`);
      ok(units.every((u) => u > 0), `${label}: unidad no positiva`);
      if (k >= 2) splitCases++;
    }
  }
}
console.log(`  ${splitCases} particiones legacy, todas con Σ qty×unit <= tramo`);

// ── 4. Etiquetas ──────────────────────────────────────────────────────────────
console.log("\n=== etiquetas ===");
eq(compositionLabel([{ flavor: L, boxes: 3 }]), "Salty Lemon",
   "un solo sabor devuelve la etiqueta EXACTA de hoy (sin prefijo 3×)");
eq(compositionLabel([{ flavor: L, boxes: 1 }]), "Salty Lemon", "1 caja de un sabor: igual");
eq(compositionLabel([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }]),
   "2× Lemon · 1× Watermelon", "mezcla: etiqueta compuesta");
eq(compositionLabel([{ flavor: W, boxes: 1 }, { flavor: L, boxes: 2 }]),
   "2× Lemon · 1× Watermelon", "mezcla: el orden de entrada no cambia la etiqueta");
eq(compositionLabel([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 1 }]),
   "3× Lemon · 1× Watermelon", "mezcla del pack 3L+1W: etiqueta compuesta");
eq(shortLabel(L), "Lemon", "shortLabel quita el prefijo Salty");
eq(shortLabel(W), "Watermelon", "shortLabel sandía");

// ── 5. validateMix ────────────────────────────────────────────────────────────
console.log("\n=== validateMix ===");
const okMix = validateMix([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }]);
ok(okMix.ok && mixBoxCount(okMix.mix) === 3, "mezcla válida");
ok(!validateMix("nope").ok, "no-array rechazado");
ok(!validateMix([]).ok, "vacío rechazado");
ok(!validateMix([{ flavor: L, boxes: 0 }]).ok, "todo a cero rechazado");
eq((validateMix([{ flavor: "peach", boxes: 2 }, { flavor: L, boxes: 1 }]) as { code: string }).code,
   "mix_invalid_flavor", "sabor desconocido se RECHAZA (no se ignora)");
eq((validateMix([{ flavor: L, boxes: 1.5 }]) as { code: string }).code,
   "mix_not_integer", "cajas no entero rechazado");
eq((validateMix([{ flavor: L, boxes: -1 }]) as { code: string }).code,
   "mix_not_integer", "cajas negativas rechazado");
eq((validateMix([{ flavor: L, boxes: 1 }, { flavor: L, boxes: 2 }]) as { code: string }).code,
   "mix_duplicate_flavor", "sabor duplicado rechazado");
const siete = validateMix([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 3 }]);
ok(siete.ok && mixBoxCount(siete.mix) === 7, "suma 7 válida desde el 1-dic-2026");
const ocho = validateMix([{ flavor: W, boxes: 5 }, { flavor: L, boxes: 2 }, { flavor: P, boxes: 1 }]);
ok(ocho.ok && mixBoxCount(ocho.mix) === 8, "suma 8 válida (la mezcla de 8 de la landing)");
eq((validateMix([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 4 }]) as { code: string }).code,
   "mix_box_count_out_of_range", "suma 9 rechazada (por encima del tope de 8)");
eq((validateMix([{ flavor: L, boxes: 12 }]) as { code: string }).code,
   "mix_box_count_out_of_range", "12 cajas de un sabor rechazadas");
const dropped = validateMix([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 0 }]);
ok(dropped.ok && dropped.mix.length === 1 && !isMixed(dropped.mix),
   "un cero se descarta y queda composición pura");
const hostile = JSON.parse('[{"flavor":"__proto__","boxes":2}]');
ok(!validateMix(hostile).ok, "__proto__ como sabor rechazado");

// ── 6. resplitOnBoxChange ─────────────────────────────────────────────────────
console.log("\n=== resplitOnBoxChange ===");
const base: FlavorComposition[] = [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }];
for (let target = 1; target <= MAX_BOXES; target++) {
  const r = resplitOnBoxChange(base, target);
  eq(mixBoxCount(r), target, `resplit 2L+1W → ${target}: suma ${target}`);
  ok(r.every((c) => c.boxes >= 1), `resplit → ${target}: ninguna línea a 0`);
  ok(target === 1 ? r.length === 1 : r.length === 2, `resplit → ${target}: nº de sabores correcto`);
  eq(r, resplitOnBoxChange(base, target), `resplit → ${target}: determinista`);
}
eq(resplitOnBoxChange(base, 1), [{ flavor: L, boxes: 1 }], "resplit → 1 caja queda puro (limón, el mayoritario)");
eq(resplitOnBoxChange(base, 6), [{ flavor: L, boxes: 4 }, { flavor: W, boxes: 2 }], "resplit 2L+1W → 6 = 4L+2W");
eq(resplitOnBoxChange(base, 8), [{ flavor: L, boxes: 5 }, { flavor: W, boxes: 3 }], "resplit 2L+1W → 8 = 5L+3W");
eq(resplitOnBoxChange([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }], 8),
   [{ flavor: L, boxes: 6 }, { flavor: W, boxes: 2 }], "resplit 5L+2W (7) → 8 = 6L+2W");
eq(resplitOnBoxChange([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }], 6),
   [{ flavor: L, boxes: 3 }, { flavor: W, boxes: 3 }], "resplit 4L+4W (8) → 6 = 3L+3W");
eq(resplitOnBoxChange(base, 3), base, "resplit al mismo total es identidad");
const three: FlavorComposition[] = [{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }];
eq(mixBoxCount(resplitOnBoxChange(three, 2)), 2, "resplit 3L+2W → 2 suma 2");

// ── 7. diffLines: transiciones de la escalera web ─────────────────────────────
console.log("\n=== diffLines (transiciones con pack) ===");
const line = (itemId: number, flavor: FlavorKey, boxCountOfVariant: number, qty: number, price: string): SubscriptionLine => ({
  itemId,
  productId: FLAVORS[flavor].productId,
  variantId: FLAVORS[flavor].variantByBoxCount[boxCountOfVariant as 1 | 2 | 3 | 4 | 5 | 6],
  flavor,
  boxes: boxCountOfVariant * qty,
  quantity: qty,
  unitPrice: price,
  sellingPlanId: "691259900253",
});
const packLine = (itemId: number, variantId: string, qty: number, price: string): SubscriptionLine => {
  const def = PACK4_BY_VARIANT[variantId];
  return {
    itemId,
    productId: PACK4_PRODUCT_ID,
    variantId,
    flavor: def.composition[0].flavor,
    boxes: 4 * qty,
    quantity: qty,
    unitPrice: price,
    sellingPlanId: "691259900253",
    composition: def.composition.map((c) => ({ flavor: c.flavor, boxes: c.boxes * qty })),
  };
};

// (a) 3 cajas modelo nuevo → 4: un add (pack) + remove de las 1-caja.
const cur3new = appliedLines(planTargetLines([{ flavor: L, boxes: 3 }], LADDER).lines, 100);
const to4 = planTargetLines([{ flavor: L, boxes: 4 }], LADDER);
const dA = diffLines(cur3new, to4.lines);
eq(dA.adds.map((a) => a.sku), ["PACK4-4L"], "3→4: un add del pack");
eq(dA.removes, [100], "3→4: remove de la línea de 1 caja");
eq(dA.edits.length, 0, "3→4: sin edits (cambia el producto)");

// (b) cambio de mezcla DENTRO del pack: variante distinta → add + remove, nunca edit.
const cur3L1W = [packLine(200, "65636234658141", 1, "85.05")];
const to2L2W = planTargetLines([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }], LADDER);
const dB = diffLines(cur3L1W, to2L2W.lines);
eq(dB.adds.map((a) => a.sku), ["PACK4-2L2W"], "mezcla del pack: un add");
eq(dB.removes, [200], "mezcla del pack: un remove");
eq(dB.edits.length, 0, "mezcla del pack: sin edits (edit_items no cambia variante)");

// (c) 5 → 6 manteniendo el dominante: SOLO edits (estabilidad del reparto canónico).
const cur5 = appliedLines(planTargetLines([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 2 }], LADDER).lines, 300);
const to6 = planTargetLines([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 2 }], LADDER);
const dC = diffLines(cur5, to6.lines);
eq(dC.adds.length + dC.removes.length, 0, "5→6 mismo dominante: sin add/remove");
eq(dC.edits.map((e) => `${e.itemId}:${e.quantity}`), ["301:2"], "5→6: solo sube la cantidad de la suelta");

// (d) split viejo con precio custom + el cliente EDITA (mismas variantes) → reprecia a catálogo.
const curOldSplit = [line(1, L, 1, 2, "22.64"), line(2, W, 1, 1, "22.65")];
const dD = diffLines(curOldSplit, p21.lines);
eq(dD.adds.length + dD.removes.length, 0, "split viejo editado: mismas variantes, sin add/remove");
eq(dD.edits.map((e) => `${e.itemId}@${e.unitPrice}`).sort(), ["1@28.35", "2@28.35"],
   "split viejo editado: reprecia a catálogo 28,35 (solo con intención del cliente)");

// (e) variante por tramo vieja → pack (el cliente pasa de SL120 a editar): add + remove.
const curSL120 = [line(9, L, 4, 1, "90.57")];
const dE = diffLines(curSL120, to4.lines);
eq(dE.adds.map((a) => a.sku), ["PACK4-4L"], "SL120 → pack: un add");
eq(dE.removes, [9], "SL120 → pack: remove de la variante vieja");

// (f) líneas DUPLICADAS se curan: la extra va a removes.
const dupes = [packLine(11, "65636234625373", 1, "85.05"), packLine(12, "65636234625373", 1, "85.05")];
const dF = diffLines(dupes, to4.lines);
eq(dF.removes, [12], "pack duplicado: la línea extra se elimina");
eq(dF.adds.length, 0, "pack duplicado: la primera se reutiliza");

// ── 7 y 8 cajas (1-dic-2026) ──
const PACK_4L = "65636234625373";
const PACK_4W = "65636234756445";
const PACK_2L2W = "65636234690909";
const PACK_3W1P = "65753051627869";
const PACK_1L3W = "65636234723677";

// (g) 6 → 7 con el mismo dominante: solo sube la cantidad de las sueltas.
const cur6 = appliedLines(to6.lines, 400);
const to7 = planTargetLines([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }], LADDER);
const dG = diffLines(cur6, to7.lines);
eq(dG.adds.length + dG.removes.length, 0, "6→7 mismo dominante: sin add/remove");
eq(dG.edits.map((e) => `${e.itemId}:${e.quantity}`), ["401:3"], "6→7: la suelta pasa de 2 a 3");

// (h) 7L → 8L: el pack pasa a ×2 EN SITIO (mismo item id) y se quitan las sueltas. Sin add.
const cur7L = appliedLines(planTargetLines([{ flavor: L, boxes: 7 }], LADDER).lines, 500);
const dH = diffLines(cur7L, planTargetLines([{ flavor: L, boxes: 8 }], LADDER).lines);
eq(dH.adds.length, 0, "7L→8L: sin add");
eq(dH.edits.map((e) => `${e.itemId}:${e.quantity}@${e.unitPrice}`), ["500:2@85.05"], "7L→8L: el pack sube a ×2 en sitio");
eq(dH.removes, [501], "7L→8L: se quitan las 3 sueltas");

// (i) 8L → 7L: al revés, el pack baja a ×1 en sitio y se AÑADEN las 3 sueltas.
const cur8L = appliedLines(planTargetLines([{ flavor: L, boxes: 8 }], LADDER).lines, 600);
const dI = diffLines(cur8L, planTargetLines([{ flavor: L, boxes: 7 }], LADDER).lines);
eq(dI.edits.map((e) => `${e.itemId}:${e.quantity}`), ["600:1"], "8L→7L: el pack baja a ×1 en sitio");
eq(dI.adds.map((a) => `${a.sku}x${a.quantity}`), ["SL30x3"], "8L→7L: se añaden las 3 sueltas");
eq(dI.removes.length, 0, "8L→7L: no se quita nada");

// (j) 7 → 8 con mezcla (5L+2W → 6L+2W): el PACK4-2L2W se queda; entra un PACK4-4L y se van las sueltas.
const cur52 = appliedLines(p52.lines, 650);
const dJ = diffLines(cur52, planTargetLines([{ flavor: L, boxes: 6 }, { flavor: W, boxes: 2 }], LADDER).lines);
eq(dJ.adds.map((a) => a.sku), ["PACK4-4L"], "7→8 (5L2W→6L2W): un add, el PACK4-4L");
eq(dJ.removes, [651], "7→8: se quitan las sueltas");
eq(dJ.edits.length, 0, "7→8: el PACK4-2L2W no se toca");

// (k) cambio de mezcla DENTRO de 8 cajas (6L2W → 5L3W): el PACK4-4L se queda, se cambia el otro.
const cur62 = appliedLines(planTargetLines([{ flavor: L, boxes: 6 }, { flavor: W, boxes: 2 }], LADDER).lines, 700);
const dK = diffLines(cur62, planTargetLines([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 3 }], LADDER).lines);
eq(dK.adds.map((a) => a.sku), ["PACK4-1L3W"], "8 cajas 6L2W→5L3W: un add");
eq(dK.removes, [701], "8 cajas 6L2W→5L3W: se quita el PACK4-2L2W");
eq(dK.edits.length, 0, "8 cajas 6L2W→5L3W: el PACK4-4L no se toca");

// (l) LAS SUBS DE 8 DE LA LANDING. Dos líneas PACK4 de mezclas distintas, o una ×2.
const landing2 = [packLine(800, PACK_2L2W, 1, "85.05"), packLine(801, PACK_3W1P, 1, "85.05")];
eq(compositionFromLines(landing2), [{ flavor: W, boxes: 5 }, { flavor: L, boxes: 2 }, { flavor: P, boxes: 1 }],
   "landing PACK4-2L2W + PACK4-3W1P: 5W + 2L + 1P");
eq(mixBoxCount(compositionFromLines(landing2)), 8, "landing 2 packs: 8 cajas");
eq(chargeTotalCents(landing2), 17010, "landing 2 packs: cobra 170,10, el tramo de 8");
ok(diffLines(landing2, planFromCurrentLines(landing2).lines).noop,
   "landing 2 packs: un cambio de solo frecuencia (espejo) no toca las líneas");
// Su reparto no es el canónico (4W + 2L1W1P), pero eso solo importa si cambia la mezcla:
// con la MISMA composición la ruta usa el espejo, así que no reescribe nada por ser "otra forma".
ok(sameComposition(compositionFromLines(landing2), targetComposition(p251.lines)),
   "landing 2 packs: misma composición que el canónico de 2L+5W+1P (otra forma, mismo contenido)");
const landing1 = [packLine(810, PACK_4L, 2, "85.05")];
eq(compositionFromLines(landing1), [{ flavor: L, boxes: 8 }], "landing PACK4-4L ×2: 8 de limón");
ok(diffLines(landing1, p8L.lines).noop, "landing PACK4-4L ×2: ES el canónico de 8L, diff noop");
// Cambio de sabor de la ×2 (8L → 8W): un add del PACK4-4W ×2 y un remove; nada más.
const dL = diffLines(landing1, planTargetLines([{ flavor: W, boxes: 8 }], LADDER).lines);
eq(dL.adds.map((a) => `${a.sku}x${a.quantity}`), ["PACK4-4Wx2"], "8L→8W: un add PACK4-4W ×2");
eq(dL.adds[0]?.variantId, PACK_4W, "8L→8W: la variante del PACK4-4W de suscripción");
eq(dL.removes, [810], "8L→8W: un remove del PACK4-4L ×2");
// Dos líneas de la MISMA variante (no ×2): el diff contra el canónico edita una y quita la otra.
const dupe8 = [packLine(820, PACK_4L, 1, "85.05"), packLine(821, PACK_4L, 1, "85.05")];
const dM = diffLines(dupe8, p8L.lines);
eq(dM.edits.map((e) => `${e.itemId}:${e.quantity}`), ["820:2"], "PACK4-4L en dos líneas: una pasa a ×2");
eq(dM.removes, [821], "PACK4-4L en dos líneas: la otra se quita");
// Un PACK4 de más no se cuela como "8 cajas" si las variantes no son las del objetivo:
// 4L + 4W pedido, 4L + 1L3W vivo → add 4W, remove 1L3W.
const dN = diffLines([packLine(830, PACK_4L, 1, "85.05"), packLine(831, PACK_1L3W, 1, "85.05")], p44.lines);
eq(dN.adds.map((a) => a.sku), ["PACK4-4W"], "8 cajas 5L3W→4L4W: add del PACK4-4W");
eq(dN.removes, [831], "8 cajas 5L3W→4L4W: remove del PACK4-1L3W");

// ── 8. planFromCurrentLines: el contrato del camino solo-frecuencia ──────────
console.log("\n=== planFromCurrentLines (solo-frecuencia = espejo, diff noop) ===");
const freqOnlyFixtures: Array<[string, SubscriptionLine[]]> = [
  ["legacy packed SL90 @67.93", [line(21, L, 3, 1, "67.93")]],
  ["legacy split custom 22.64/22.65", [line(22, L, 1, 2, "22.64"), line(23, W, 1, 1, "22.65")]],
  ["legacy SL120 @90.57", [line(24, L, 4, 1, "90.57")]],
  ["PACK4 migrado 3L+1W @85.05", [packLine(25, "65636234658141", 1, "85.05")]],
  ["modelo nuevo 5 cajas (pack+suelta)", cur5],
  ["landing 8 cajas, dos PACK4 distintos", landing2],
  ["landing 8 cajas, PACK4-4L ×2", landing1],
  ["modelo nuevo 7 cajas (pack + 3 sueltas)", cur7L],
];
for (const [label, lines] of freqOnlyFixtures) {
  const mirror = planFromCurrentLines(lines);
  ok(diffLines(lines, mirror.lines).noop, `${label}: diff contra el espejo es noop`);
  eq(mirror.totalCents, chargeTotalCents(lines), `${label}: tier del espejo = cobro vivo`);
}

// ── 9. sameComposition (la condición del cortocircuito) ───────────────────────
console.log("\n=== sameComposition ===");
ok(sameComposition([{ flavor: L, boxes: 3 }], [{ flavor: L, boxes: 3 }]), "idéntica → true");
ok(sameComposition(
  [{ flavor: W, boxes: 1 }, { flavor: L, boxes: 3 }],
  [{ flavor: L, boxes: 3 }, { flavor: W, boxes: 1 }],
), "el orden no importa");
ok(!sameComposition([{ flavor: L, boxes: 3 }], [{ flavor: L, boxes: 4 }]), "distinto nº de cajas → false");
ok(!sameComposition([{ flavor: L, boxes: 3 }], [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }]),
   "distinta mezcla → false");

// ── 10. Lectura: las formas de producción, PACK4 incluido ─────────────────────
console.log("\n=== lectura: boxesForVariantQuantity y fixtures reales ===");
const V = FLAVORS;
eq(boxesForVariantQuantity(V[L].variantByBoxCount[3], 1), 3, "pack + qty 1 (sub pura SL90) = 3 cajas");
eq(boxesForVariantQuantity(V[L].variantByBoxCount[1], 2), 2, "1-caja + qty 2 (mezcla del checkout) = 2 cajas");
eq(boxesForVariantQuantity(V[L].variantByBoxCount[3], 2), 6, "pack + qty 2 (SL90 ×2, 90 subs activas) = 6 cajas");
eq(boxesForVariantQuantity("999999999", 3), 3, "variante legacy sin mapear cae a quantity");
eq(boxesForVariantQuantity("65636234658141", 1), 4, "variante PACK4 = 4 cajas");
eq(boxesForVariantQuantity("65636236853597", 2), 8, "PACK4 compra única × 2 = 8 cajas (lectura de pedidos)");

// Fixtures de subs reales del escaneo del libro de Seal (LECTURA legacy intacta).
// 14978152: SL30 x2 + W30 x1 = 3 cajas mezcladas (creada en el checkout)
const f14978152 = [line(30559851, L, 1, 2, "28.35"), line(30559852, W, 1, 1, "28.35")];
eq(compositionFromLines(f14978152), [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 1 }],
   "sub 14978152 (checkout): 2 limón + 1 sandía");
eq(chargeTotalCents(f14978152), 8505, "sub 14978152: cobra 85.05");
eq(shapeFor(compositionFromLines(f14978152)), "split", "sub 14978152: shape split");

// 14924018: W90 + SL90 = 6 cajas (escalera vieja, se sigue leyendo igual)
const f14924018 = [line(30473518, W, 3, 1, "67.93"), line(30473519, L, 3, 1, "67.93")];
eq(mixBoxCount(compositionFromLines(f14924018)), 6, "sub 14924018: 6 cajas");
eq(compositionLabel(compositionFromLines(f14924018)), "3× Lemon · 3× Watermelon",
   "sub 14924018: etiqueta 3+3");

// 12918887: SL120 duplicado = corrupta. Suma 8 cajas: hasta el 1-dic-2026 eso era "fuera
// de rango"; desde entonces 8 cabe, y lo que la delata es la MISMA variante en dos líneas
// (lineAnomaly, test-plan-change-safety.ts), no el número de cajas.
const f12918887 = [line(30774797, L, 4, 1, "90.57"), line(30774811, L, 4, 1, "90.57")];
eq(mixBoxCount(compositionFromLines(f12918887)), 8, "sub 12918887 (corrupta): suma 8 cajas");
eq(chargeTotalCents(f12918887), 18114, "sub 12918887: cobra 181.14 (el doble de 90.57)");

// Las subs de más de 8 cajas se siguen leyendo enteras (el recorte es de getBoxCount, no
// de la lectura): 9 (SL90×3), 12 (SL90×4) y 24.
eq(mixBoxCount(compositionFromLines([line(1797, L, 3, 3, "67.93")])), 9, "SL90×3: 9 cajas");
eq(mixBoxCount(compositionFromLines([line(2044, L, 3, 4, "67.93")])), 12, "SL90×4: 12 cajas");
eq(mixBoxCount(compositionFromLines([packLine(5022, PACK_4L, 6, "85.05")])), 24,
   "24 cajas en una línea (forma supuesta, PACK4 ×6): se leen las 24");

// asBoxCount es el registro de variantes POR SABOR (1..6), no el tope del envío.
eq(asBoxCount(6), 6, "asBoxCount(6): la SL180 existe");
eq(asBoxCount(7), null, "asBoxCount(7): null, 7 cajas no tienen variante por sabor (son pack + 3)");
eq(asBoxCount(8), null, "asBoxCount(8): null, 8 cajas son dos packs");

// PACK4 migrado (los 35 contratos): UNA línea de la variante de mezcla a 85,05.
const fPack = [packLine(31000001, "65636234658141", 1, "85.05")];
eq(compositionFromLines(fPack), [{ flavor: L, boxes: 3 }, { flavor: W, boxes: 1 }],
   "sub PACK4 migrada: composición 3 limón + 1 sandía (no '4 del dominante')");
eq(mixBoxCount(compositionFromLines(fPack)), 4, "sub PACK4: 4 cajas (el portal decía 1)");
eq(chargeTotalCents(fPack), 8505, "sub PACK4: cobra 85.05");
eq(compositionLabel(compositionFromLines(fPack)), "3× Lemon · 1× Watermelon",
   "sub PACK4: etiqueta de mezcla");
eq(shapeFor(compositionFromLines(fPack)), "split",
   "sub PACK4 mixta: shape split (una línea, dos sabores — el CHECK de BD no cambia)");
const fPack4W = [packLine(31000002, "65636234756445", 1, "85.05")];
eq(compositionLabel(compositionFromLines(fPack4W)), "Salty Watermelon",
   "sub PACK4 de un solo sabor: etiqueta plana byte-idéntica (Klaviyo intacto)");
eq(shapeFor(compositionFromLines(fPack4W)), "packed", "sub PACK4 4W: shape packed");

// ── 11. Deriva de precios (el cron 48h, semántica nueva) ─────────────────────
console.log("\n=== deriva de precios (cron 48h) ===");
// (a) Legacy split de 3 cajas a 67,93 vs escalera nueva 85,05: actual < expected →
// la rama below-tier NO toca ni alerta (estado permanente de la escalera vieja).
const legacySplit = [line(501, L, 1, 2, "22.64"), line(502, W, 1, 1, "22.65")];
ok(chargeTotalCents(legacySplit) < TIER_NEW[3], "legacy 3 cajas queda POR DEBAJO de la escalera web: no se toca");
// (b) Legacy SL120 a 90,57 > 85,05: por encima, pero el target nuevo (pack) exige
// add/remove → el heal se abstiene (line-set del modelo viejo).
const legacy120 = [line(511, L, 4, 1, "90.57")];
ok(chargeTotalCents(legacy120) > TIER_NEW[4], "legacy SL120 queda por encima de la escalera web");
const heal120 = diffLines(legacy120, planTargetLines(compositionFromLines(legacy120), LADDER).lines);
ok(heal120.adds.length > 0 || heal120.removes.length > 0,
   "…pero su reparación exigiría add/remove → el self-heal se abstiene");
// (c) Sub del modelo nuevo con el precio pisado por Seal: edits-only y cura a 85,05.
const stompedPack = [packLine(521, "65636234658141", 1, "90.57")];
const healPack = diffLines(stompedPack, planTargetLines(compositionFromLines(stompedPack), LADDER).lines);
eq(healPack.adds.length + healPack.removes.length, 0, "pack pisado: sin add/remove");
eq(healPack.edits.map((e) => `${e.itemId}@${e.unitPrice}`), ["521@85.05"],
   "pack pisado: un edit que restaura 85,05");

// (d) 8 cajas de la landing A CATÁLOGO: cobran el tramo de 8 (170,10), nada que curar.
eq(chargeTotalCents(landing2), ladderTotalCents(8, LADDER), "landing 2 packs: exactamente el tramo de 8");
eq(chargeTotalCents(landing1), ladderTotalCents(8, LADDER), "landing ×2: exactamente el tramo de 8");
// (e) 8 cajas con los dos packs pisados a 113,40 (compra única): su forma no es la canónica
// (diff con add/remove), así que el cron va por repriceInPlace, que baja EN SITIO, sin
// tocar variantes, y cada pack se queda en 85,05, nunca por encima.
{
  const stomped = [packLine(840, PACK_2L2W, 1, "113.40"), packLine(841, PACK_3W1P, 1, "113.40")];
  const d = diffLines(stomped, planTargetLines(compositionFromLines(stomped), LADDER).lines);
  ok(d.adds.length > 0 && d.removes.length > 0, "landing pisada: otra forma que la canónica → no se cura con el catálogo");
  const r = repriceInPlace(stomped, ladderTotalCents(8, LADDER), LADDER);
  eq(r !== null, true, "landing pisada: repriceInPlace propone");
  eq(r!.totalCents, 17010, "landing pisada: baja a 170,10 exacto");
  eq(r!.edits.map((e) => `${e.itemId}@${e.unitPriceCents}`), ["840@8505", "841@8505"], "landing pisada: cada pack a 85,05");
  eq(r!.raisesAnyLine, false, "landing pisada: ninguna línea sube");
}
// (f) PACK4-4L ×2 pisado: la línea ×2 se cura por UNIDAD (85,05 × 2), no a 42,53.
{
  const stomped = [packLine(850, PACK_4L, 2, "113.40")];
  const d = diffLines(stomped, p8L.lines);
  eq(d.adds.length + d.removes.length, 0, "×2 pisada: misma forma que el canónico, solo edits");
  eq(d.edits.map((e) => `${e.itemId}:${e.quantity}@${e.unitPrice}`), ["850:2@85.05"], "×2 pisada: un edit a 85,05 por unidad");
  const r = repriceInPlace(stomped, 17010, LADDER);
  eq(r!.edits.map((e) => `${e.quantity}@${e.unitPriceCents}`), ["2@8505"], "×2 pisada en sitio: 85,05 por unidad, quantity 2");
}
// (g) 8 cajas POR DEBAJO del catálogo (una promo en la línea): actual < expected, no se toca.
ok(chargeTotalCents([packLine(860, PACK_4L, 2, "76.55")]) < ladderTotalCents(8, LADDER),
   "8 cajas a 153,10: por debajo del tramo, el cron no la toca (nunca sube)");
eq(repriceInPlace([packLine(860, PACK_4L, 2, "76.55")], 17010, LADDER), null,
   "8 cajas por debajo: repriceInPlace no propone nada (solo baja)");

// ── 12. Downstream: pedidos web (email de confirmación y Drops) ───────────────
console.log("\n=== downstream: order-lines y Drops ===");
const PLAN = "691259900253";
const orderLine = (variantId: string, qty: number, plan: string | null) => ({
  title: "LIT",
  quantity: qty,
  variant_id: Number(variantId),
  ...(plan ? { selling_plan_allocation: { selling_plan: { id: plan } } } : {}),
});
// Pedido web del pack (suscripción): 4 cajas, composición poblada.
eq(boxCountFromOrderLines([orderLine("65636234658141", 1, PLAN)]), 4,
   "pedido pack sub ×1 → 4 cajas (el email decía 1)");
eq(compositionFromOrderLines([{ variant_id: 65636234658141, quantity: 1 }]),
   [{ flavor: L, boxes: 3 }, { flavor: W, boxes: 1 }],
   "pedido pack sub: composición 3L+1W (flavor_mix poblado)");
// Pedido del pack de COMPRA ÚNICA (producto OT, solo lectura).
eq(boxCountFromOrderLines([orderLine("65636236853597", 1, null)]), 4,
   "pedido pack compra única ×1 → 4 cajas");
eq(compositionFromOrderLines([{ variant_id: 65636236853597, quantity: 1 }]),
   [{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }],
   "pedido pack OT: composición 2L+2W");
// Pack ×2 = 8 cajas.
eq(boxCountFromOrderLines([orderLine("65636234625373", 2, PLAN)]), 8,
   "pedido pack ×2 → 8 cajas");
// Pack + 2 sueltas (una sub de 6 cajas renovando).
eq(boxCountFromOrderLines([
     orderLine("65636234690909", 1, PLAN),
     orderLine(V[L].variantByBoxCount[1], 2, PLAN),
   ]), 6, "pedido pack + SL30×2 → 6 cajas");

/** Réplica de la cuenta de Drops del webhook fulfillments/create: una unidad por
 *  selling plan distinto entre las líneas del registro, más la cantidad para el
 *  resto. Los Drops son por ENVÍO, no por caja. */
const ALL_VARIANTS = new Set([
  ...[L, W].flatMap((f) => Object.values(V[f].variantByBoxCount)),
  ...PACK4_VARIANTS.map((v) => v.variantId),
]);
function dropsUnits(lines: Array<{ variantId?: string; qty: number; plan: string | null }>): number {
  const sub = lines.filter((l) => l.plan);
  const inReg = sub.filter((l) => l.variantId && ALL_VARIANTS.has(l.variantId));
  const other = sub.filter((l) => !(l.variantId && ALL_VARIANTS.has(l.variantId)));
  return new Set(inReg.map((l) => l.plan!)).size + other.reduce((s, l) => s + l.qty, 0);
}
eq(dropsUnits([{ variantId: V[L].variantByBoxCount[3], qty: 1, plan: PLAN }]), 1,
   "sub pura de 3 cajas -> 1 unidad (100 Drops), igual que hoy");
eq(dropsUnits([
     { variantId: "65636234690909", qty: 1, plan: PLAN },
     { variantId: V[L].variantByBoxCount[1], qty: 2, plan: PLAN },
   ]), 1,
   "pack + 2 sueltas en el mismo plan -> 1 unidad (100 Drops), SIN inflación");
eq(dropsUnits([{ variantId: "999", qty: 4, plan: null }]), 0, "B2B / una sola compra -> 0 Drops");
eq(dropsUnits([
     { variantId: V[L].variantByBoxCount[1], qty: 1, plan: PLAN },
     { variantId: V[L].variantByBoxCount[1], qty: 1, plan: "691259834717" },
   ]), 2,
   "dos subs con cadencias distintas en un pedido -> 2 unidades (como hoy)");

// ── repriceInPlace: bajar sin reestructurar (31-ago-2026) ────────────────────
console.log("\n=== repriceInPlace ===");

const rpSL30 = V[L].variantByBoxCount[1];
const rpSL60 = V[L].variantByBoxCount[2];
const rpSL90 = V[L].variantByBoxCount[3];
const rpPack2L2W = "65636234690909";

const rpLine = (
  itemId: number,
  variantId: string,
  quantity: number,
  unitPrice: string,
  boxes: number,
): SubscriptionLine => ({
  itemId,
  productId: "p",
  variantId,
  flavor: L,
  boxes,
  quantity,
  unitPrice,
  sellingPlanId: PLAN,
});

// La 13089232 real: 2 SL30 @28,35 + 1 SL60 @56,70 = 4 cajas, 113,40 -> tramo 85,05.
{
  const r = repriceInPlace([rpLine(1, rpSL30, 2, "28.35", 2), rpLine(2, rpSL60, 1, "56.70", 2)], 8505);
  eq(r !== null, true, "13089232: propone reparto");
  // Con el reparto proporcional + residual el total cuadra EXACTO. Antes (reparto plano
  // por caja, sin residual) se quedaba en 85,04 y dejaba un centimo sobre la mesa.
  eq(r!.totalCents, 8505, "13089232: total 85,05 exacto (el residual cuadra el floor)");
  eq(r!.edits.length, 2, "13089232: 2 edits, cero adds y cero removes");
  eq(r!.raisesAnyLine, false, "13089232: ninguna linea sube");
  // per-UNIDAD, no per-caja: la SL60 lleva 2 cajas por unidad
  eq(r!.edits.find((e) => e.itemId === 1)!.unitPriceCents, 2126, "13089232: SL30 a 21,26 por unidad");
  eq(r!.edits.find((e) => e.itemId === 2)!.unitPriceCents, 4253, "13089232: SL60 a 42,53 por unidad (2 cajas, se lleva el centimo del residual)");
}

// LA TRAMPA DEL PACK: quantity 1 con 4 cajas. Repartir per-caja y escribirlo como
// precio de unidad cobraria 21,26 en vez de 85,05.
{
  const r = repriceInPlace([rpLine(1, rpPack2L2W, 1, "113.40", 4)], 8505);
  eq(r !== null, true, "PACK4: propone reparto");
  eq(r!.totalCents, 8505, "PACK4: el total sigue siendo el del tramo, no un cuarto");
  eq(r!.edits[0].unitPriceCents, 8505, "PACK4: precio de LINEA 85,05, no 21,26");
}

// EL PACK NO PUEDE QUEDAR POR ENCIMA DE SU PROPIO CATALOGO (Kiko, 4-sep-2026).
// Una preservada de 6 cajas a 135,86 cuyo PACK4 pisa Seal al catalogo: el reparto
// PLANO escribia el pack a floor(13586/6)x4 = 90,56, o sea 5,51 por encima de los
// 85,05 que ese mismo pack vale en catalogo, y las sueltas por debajo de sus 28,35.
// El total cuadraba y no lo veia nadie; lo que quedaba mal era el contrato de Seal y
// el email de confirmacion. Son 9 subs activas.
{
  const r = repriceInPlace(
    [rpLine(1, rpPack2L2W, 1, "85.05", 4), rpLine(2, rpSL30, 2, "28.35", 2)],
    13586,
  );
  eq(r !== null, true, "preservada 6 cajas: propone reparto");
  eq(r!.totalCents, 13586, "preservada 6 cajas: total exacto 135,86");
  const pack = r!.edits.find((e) => e.itemId === 1)!;
  eq(pack.unitPriceCents <= 8505, true,
     "preservada 6 cajas: el PACK4 NO queda por encima de su catalogo (85,05)");
  eq(pack.unitPriceCents, 8152, "preservada 6 cajas: PACK4 a 81,52, proporcional");
  eq(r!.edits.find((e) => e.itemId === 2)!.unitPriceCents, 2717,
     "preservada 6 cajas: suelta a 27,17, proporcional (no 22,64 del reparto plano)");
  eq(r!.raisesAnyLine, false, "preservada 6 cajas: ninguna linea sube");
}

// El total tiene que bajar. Una sub ya en el tramo no se toca.
eq(repriceInPlace([rpLine(1, rpSL30, 3, "28.35", 3)], 8505), null,
   "ya al tramo: no propone nada (el total no bajaria)");
eq(repriceInPlace([rpLine(1, rpSL90, 1, "67.93", 3)], 8505), null,
   "escalera vieja por DEBAJO: no propone nada, nunca sube");

// La 14682293 real: 152,98 -> 141,75. Con el reparto PLANO la SL90 (22,64/caja) se
// promediaba hacia arriba junto a las sueltas (28,35/caja) y esa linea SUBIA de
// unitario mientras el total bajaba. Con el reparto proporcional el factor de escala
// es < 1 para todas, asi que ninguna sube: cada una baja en su misma proporcion.
{
  const r = repriceInPlace([rpLine(1, rpSL30, 3, "28.35", 3), rpLine(2, rpSL90, 1, "67.93", 3)], 14175);
  eq(r !== null, true, "14682293: propone reparto");
  eq(r!.totalCents, 14175, "14682293: total exacto 141,75");
  eq(r!.raisesAnyLine, false, "14682293: proporcional, ninguna linea sube");
  eq(r!.edits.find((e) => e.itemId === 1)!.unitPriceCents, 2627, "14682293: SL30 a 26,27");
  eq(r!.edits.find((e) => e.itemId === 2)!.unitPriceCents, 6294, "14682293: SL90 a 62,94");
}

// Basura: nunca proponer nada.
eq(repriceInPlace([], 8505), null, "sin lineas: null");
eq(repriceInPlace([rpLine(1, rpSL30, 1, "28.35", 1)], 0), null, "objetivo 0: null");
eq(repriceInPlace([rpLine(1, rpSL30, 2, "28.35", 3)], 8505), null,
   "cajas no multiplo de quantity: null (no sabemos cajas por unidad)");


// ── planPreservingCharge: conservar el precio del contrato (3-sep-2026) ──────
console.log("\n=== planPreservingCharge ===");

// EL CASO DE LOS AVISOS: 522 subs a 3 cajas por 67,93 cuando el catalogo pide 85,05.
// Cambiar de sabor tiene que dejar el importe intacto.
{
  const r = planPreservingCharge([{ flavor: P, boxes: 3 }], LADDER, 6793);
  eq(r !== null, true, "3 cajas Lemon->Peach: propone plan");
  eq(r!.totalCents, 6792, "3 cajas: escribe 67,92 (un centimo abajo por el floor), no 85,05");
  eq(r!.totalCents <= 6793, true, "3 cajas: NUNCA por encima de lo que paga hoy");
  eq(r!.tierTotalCents, 8505, "3 cajas: el tramo de referencia sigue siendo el catalogo");
  eq(r!.lines.length, 1, "3 cajas: una sola linea de 1 caja x3");
  eq(r!.lines[0].quantity, 3, "3 cajas: quantity 3");
  eq(r!.lines[0].unitPriceCents, 2264, "3 cajas: 22,64 por unidad (= por caja aqui)");
}

// EL OTRO AVISO: mezcla 2 Watermelon + 1 Lemon, mismas 3 cajas.
{
  const r = planPreservingCharge([{ flavor: W, boxes: 2 }, { flavor: L, boxes: 1 }], LADDER, 6793);
  eq(r !== null, true, "mezcla 2W+1L: propone plan");
  eq(r!.totalCents, 6793, "mezcla 2W+1L: clava los 67,93");
  eq(r!.lines.length, 2, "mezcla 2W+1L: dos lineas");
}

// LA TRAMPA DEL PACK, otra vez: 6 cajas = PACK4 (quantity 1, 4 cajas) + 2 sueltas.
// Escribir el precio POR CAJA en la linea del pack cobraria 22,64 en vez de 90,56.
{
  const r = planPreservingCharge([{ flavor: W, boxes: 6 }], LADDER, 13586);
  eq(r !== null, true, "6 cajas: propone plan");
  eq(r!.totalCents, 13586, "6 cajas: clava los 135,86, no los 141,75 del catalogo");
  const pack = r!.lines.find((l) => l.boxes === 4)!;
  eq(pack.quantity, 1, "6 cajas: el pack es quantity 1");
  // El precio va por UNIDAD (4 cajas dentro), no por caja: 22,64 cobraria un cuarto.
  eq(pack.unitPriceCents > 2264 * 3, true, "6 cajas: el PACK4 lleva precio de UNIDAD, no de caja");
  // Y NUNCA por encima del catalogo del propio pack: un reparto plano por caja lo
  // escribia a 90,56, cinco euros por encima de lo que ese pack vale (85,05), en una
  // pantalla que le promete al cliente "el pack 3+1, 1 caja gratis".
  eq(pack.unitPriceCents <= 8505, true, "6 cajas: el PACK4 no supera su precio de catalogo");
  for (const l of r!.lines) {
    const cat = planTargetLines([{ flavor: W, boxes: 6 }], LADDER).lines
      .find((c) => c.variantId === l.variantId)!;
    eq(l.unitPriceCents <= cat.unitPriceCents, true,
       `6 cajas: ${l.sku} no supera su precio de catalogo`);
  }
}

// Una sub ya a catalogo no se toca: el catalogo y lo que paga coinciden.
{
  const r = planPreservingCharge([{ flavor: P, boxes: 3 }], LADDER, 8505);
  eq(r !== null, true, "ya a catalogo: propone plan");
  eq(r!.totalCents, 8505, "ya a catalogo: sigue en 85,05");
}

// CONTRATO MAS CARO QUE EL CATALOGO (4-sep-2026). Las 14 subs POR_ENCIMA: una SL120
// a 90,57 contra un pack de 85,05. Antes se devolvia null y el cliente se repreciaba
// a la baja por el mero hecho de cambiar de sabor; ahora se preserva igual, porque la
// regla es "cambiar de sabor no toca el precio", no "no lo sube".
{
  const r = planPreservingCharge([{ flavor: L, boxes: 2 }, { flavor: W, boxes: 2 }], LADDER, 9057);
  eq(r !== null, true, "contrato mas caro: propone plan en vez de rendirse");
  eq(r!.totalCents, 9057, "contrato mas caro: conserva 90,57 exacto, no baja a 85,05");
}
{
  // 6 cajas a 152,98 (sub 14682293) contra un catalogo de 141,75.
  const r = planPreservingCharge([{ flavor: L, boxes: 3 }, { flavor: W, boxes: 3 }], LADDER, 15298);
  eq(r !== null, true, "6 cajas por encima: propone plan");
  eq(r!.totalCents, 15298, "6 cajas por encima: conserva 152,98 exacto");
}
{
  // Sabor unico y contrato mas caro: el residual tiene que poder colocarse.
  const r = planPreservingCharge([{ flavor: W, boxes: 4 }], LADDER, 9628);
  eq(r !== null, true, "sabor unico por encima: propone plan");
  eq(r!.totalCents, 9628, "sabor unico por encima: conserva 96,28 exacto");
}

// BARRIDO EXHAUSTIVO: las 83 composiciones de 1 a 6 cajas con 3 sabores, cada una
// contra el precio tipico de la escalera VIEJA. El invariante es uno solo: jamas
// por encima de lo que el cliente paga hoy.
{
  const FL: FlavorKey[] = [L, W, P];
  let casos = 0;
  let subidas = 0;
  let peor = 0;
  let sobreCatalogo = 0;
  let aplican = 0;
  let sinPlan = 0;
  for (let n = 1; n <= 6; n++) {
    for (let a = 0; a <= n; a++) {
      for (let b = 0; b <= n - a; b++) {
        const c = n - a - b;
        const mix = [
          { flavor: FL[0], boxes: a },
          { flavor: FL[1], boxes: b },
          { flavor: FL[2], boxes: c },
        ].filter((x) => x.boxes > 0);
        if (!mix.length) continue;
        const live = TIER_OLD[n];
        // El route solo preserva cuando el catalogo es MAS CARO que lo que paga hoy.
        const catTotal = planTargetLines(mix, LADDER).totalCents;
        const preserva = catTotal > live;
        const r = preserva ? planPreservingCharge(mix, LADDER, live) : null;
        casos++;
        if (!r) { sinPlan++; continue; }
        aplican++;
        if (r.totalCents > live) subidas++;
        peor = Math.min(peor, r.totalCents - live);
        // Ninguna linea puede quedar por encima de su precio de catalogo: es lo que
        // mantiene legible la forma del descuento (un pack 3+1 que cuesta lo que un
        // pack, no mas).
        const cat = planTargetLines(mix, LADDER);
        for (const l of r.lines) {
          const c = cat.lines.find((x) => x.variantId === l.variantId)!;
          if (l.unitPriceCents > c.unitPriceCents) sobreCatalogo++;
        }
      }
    }
  }
  eq(casos, 83, "barrido: 83 composiciones recorridas");
  // OJO: recorrer 83 no es EJERCITAR 83. En 24 de ellas el precio de la escalera vieja
  // ya iguala o mejora al catalogo, asi que el route ni llama a preservar (se queda con
  // el catalogo, que es mas barato para el cliente). El numero que importa es cuantas
  // pasan de verdad por el reparto. (Aviso de Kiko, 3-sep-2026.)
  eq(aplican, 59, "barrido: 59 composiciones ejercitan de verdad el reparto preservado");
  eq(sinPlan, 24, "barrido: 24 no preservan (catalogo igual o mas barato que la escalera vieja)");
  eq(aplican + sinPlan, casos, "barrido: los dos recuentos suman el total (nada se cuela sin contar)");
  eq(subidas, 0, "barrido: CERO composiciones suben el precio");
  eq(sobreCatalogo, 0, "barrido: CERO lineas por encima de su precio de catalogo");
  // El desvio real es 1 centimo, no 3: el reparto proporcional recoloca los sobrantes.
  // Afirmar la cota holgada dejaria pasar una regresion de 2 centimos sin avisar.
  eq(peor, -1, `barrido: el peor desvio es exactamente 1 centimo a favor del cliente (fue ${peor})`);
}

// EL MISMO BARRIDO CON TODO EL REGISTRO (Salty Raw, 2026-10-29). Con 4 sabores salen
// formas que con 3 no existian (las 4 en un pack, pack + sueltas de 4 sabores) y el
// barrido de arriba, con sus cifras de 3 sabores, no las recorre. Las cifras son las de
// 4 sabores: un sabor mas las cambia y obliga a mirarlas, como paso con Raw. Con Chocolate
// (2026-12-23) son 5: 461 composiciones y 371 por el reparto preservado; los invariantes
// (cero subidas, cero lineas sobre catalogo, peor desvio 1 centimo) no se mueven.
{
  const k = FLAVOR_KEYS.length;
  function* repartos(n: number, from: number): Generator<number[]> {
    if (from === k - 1) { yield [n]; return; }
    for (let x = n; x >= 0; x--) for (const rest of repartos(n - x, from + 1)) yield [x, ...rest];
  }
  let casos = 0;
  let aplican = 0;
  let subidas = 0;
  let sobreCatalogo = 0;
  let peor = 0;
  for (let n = 1; n <= 6; n++) {
    for (const counts of repartos(n, 0)) {
      const mix = FLAVOR_KEYS.map((f, i) => ({ flavor: f, boxes: counts[i] })).filter((x) => x.boxes > 0);
      const live = TIER_OLD[n];
      const cat = planTargetLines(mix, LADDER);
      const r = cat.totalCents > live ? planPreservingCharge(mix, LADDER, live) : null;
      casos++;
      if (!r) continue;
      aplican++;
      if (r.totalCents > live) subidas++;
      peor = Math.min(peor, r.totalCents - live);
      for (const l of r.lines) {
        const c = cat.lines.find((x) => x.variantId === l.variantId)!;
        if (l.unitPriceCents > c.unitPriceCents) sobreCatalogo++;
      }
    }
  }
  eq(k, 5, "barrido del registro: 5 sabores");
  eq(casos, 461, "barrido 5 sabores: 461 composiciones recorridas");
  eq(aplican, 371, "barrido 5 sabores: 371 ejercitan de verdad el reparto preservado");
  eq(subidas, 0, "barrido 5 sabores: CERO composiciones suben el precio");
  eq(sobreCatalogo, 0, "barrido 5 sabores: CERO lineas por encima de su precio de catalogo");
  eq(peor, -1, `barrido 5 sabores: el peor desvio es exactamente 1 centimo a favor del cliente (fue ${peor})`);
}

// 7 Y 8 CAJAS (1-dic-2026): "mismas cajas = mismo precio" también con dos packs. Un cambio
// de sabor o de mezcla con 7 u 8 cajas conserva lo que paga, por debajo o por encima del
// catálogo, y nunca escribe un pack por encima de su precio de venta al preservar a la baja.
{
  // 8L con un contrato por debajo (153,10): UNA línea ×2, precio por UNIDAD.
  const r8L = planPreservingCharge([{ flavor: W, boxes: 8 }], LADDER, 15310)!;
  eq(r8L.totalCents, 15310, "8 cajas 8L→8W a 153,10: conserva 153,10 exacto");
  eq(r8L.lines.map((l) => `${l.sku}x${l.quantity}@${l.unitPriceCents}`), ["PACK4-4Wx2@7655"],
     "8 cajas a 153,10: PACK4-4W ×2 a 76,55 por unidad (no 38,27 por 'caja')");
  // Impar: con una sola línea ×2 el céntimo que sobra no cabe. Un céntimo menos, nunca más.
  eq(planPreservingCharge([{ flavor: W, boxes: 8 }], LADDER, 15311)!.totalCents, 15310,
     "8 cajas ×2 a 153,11: escribe 153,10 (un céntimo a favor del cliente)");
  // Dos líneas: el céntimo sí cabe.
  eq(planPreservingCharge([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }], LADDER, 15311)!.totalCents, 15311,
     "8 cajas 4L+4W a 153,11: clava 153,11");
  // La mezcla de la landing, de una mezcla a otra con las mismas 8 cajas y al catálogo:
  // el catálogo ya es su importe, no hay nada que preservar (el route ni llama).
  eq(planTargetLines([{ flavor: L, boxes: 4 }, { flavor: P, boxes: 4 }], LADDER).totalCents, chargeTotalCents(landing2),
     "landing 2 packs → otra mezcla de 8: el catálogo de 8 es su mismo importe (170,10)");
  // Por encima del catálogo (un contrato viejo de 8, p. ej. SL120 ×2 a 181,14): se conserva.
  eq(planPreservingCharge([{ flavor: L, boxes: 4 }, { flavor: W, boxes: 4 }], LADDER, 18114)!.totalCents, 18114,
     "8 cajas a 181,14 (por encima): conserva 181,14, no baja a 170,10 por cambiar de sabor");
  // 7 cajas (pack + 3 sueltas) a 150,00: proporcional, el pack a 75,00 y las sueltas a 25,00.
  const r7 = planPreservingCharge([{ flavor: L, boxes: 5 }, { flavor: W, boxes: 2 }], LADDER, 15000)!;
  eq(r7.totalCents, 15000, "7 cajas a 150,00: conserva 150,00");
  eq(r7.lines.map((l) => `${l.sku}x${l.quantity}@${l.unitPriceCents}`), ["PACK4-2L2Wx1@7500", "SL30x3@2500"],
     "7 cajas a 150,00: pack 75,00 + 3 sueltas a 25,00 (la forma del 3+1 se mantiene)");
  // Idempotencia también con la línea ×2.
  const a = planPreservingCharge([{ flavor: W, boxes: 8 }], LADDER, 15311)!;
  const b = planPreservingCharge([{ flavor: W, boxes: 8 }], LADDER, a.totalCents)!;
  eq(b.totalCents, a.totalCents, "8 cajas ×2: la segunda pasada no baja el precio");
}

// BARRIDO EXHAUSTIVO DE 7 Y 8 CAJAS con todos los sabores: con 5 (Chocolate, 2026-12-23)
// las 825 composiciones (330 de 7 y 495 de 8; con 4 eran 285) contra importes por debajo y por encima del catálogo (170,10), pares e impares.
// Los mismos invariantes que el barrido de 1-6: jamás por encima de lo que paga hoy, y al
// preservar a la baja ninguna línea por encima de su catálogo. Y nunca null: un null aquí
// sería un 409 price_preserve_unavailable para un cliente que solo cambia de sabor.
{
  const k = FLAVOR_KEYS.length;
  function* repartos(n: number, from: number): Generator<number[]> {
    if (from === k - 1) { yield [n]; return; }
    for (let x = n; x >= 0; x--) for (const rest of repartos(n - x, from + 1)) yield [x, ...rest];
  }
  const IMPORTES = [15310, 15311, 16000, 17009, 18114, 19000];
  let composiciones = 0;
  let casos = 0;
  let aplican = 0;
  let subidas = 0;
  let sobreCatalogo = 0;
  let peor = 0;
  for (let n = 7; n <= 8; n++) {
    for (const counts of repartos(n, 0)) {
      const mix = FLAVOR_KEYS.map((f, i) => ({ flavor: f, boxes: counts[i] })).filter((x) => x.boxes > 0);
      composiciones++;
      const cat = planTargetLines(mix, LADDER);
      for (const live of IMPORTES) {
        casos++;
        const r = planPreservingCharge(mix, LADDER, live);
        if (!r) continue;
        aplican++;
        if (r.totalCents > live) subidas++;
        peor = Math.min(peor, r.totalCents - live);
        if (live < cat.totalCents) {
          for (const l of r.lines) {
            const c = cat.lines.find((x) => x.variantId === l.variantId)!;
            if (l.unitPriceCents > c.unitPriceCents) sobreCatalogo++;
          }
        }
      }
    }
  }
  eq(composiciones, 825, "barrido 7-8: 825 composiciones con 5 sabores");
  eq(casos, 825 * IMPORTES.length, "barrido 7-8: cada composición contra cada importe");
  eq(aplican, casos, "barrido 7-8: TODAS preservan (ningún null, ningún 409 por cambiar de sabor)");
  eq(subidas, 0, "barrido 7-8: CERO suben el precio");
  eq(sobreCatalogo, 0, "barrido 7-8: CERO líneas por encima de su catálogo al preservar a la baja");
  eq(peor, -1, `barrido 7-8: el peor desvío es 1 céntimo a favor del cliente (fue ${peor})`);
}

// IDEMPOTENCIA: preservar dos veces converge. Si erosionara, cada edicion de sabor
// le bajaria el precio un centimo hasta el infinito.
{
  const r1 = planPreservingCharge([{ flavor: P, boxes: 3 }], LADDER, 6793)!;
  const r2 = planPreservingCharge([{ flavor: P, boxes: 3 }], LADDER, r1.totalCents)!;
  const r3 = planPreservingCharge([{ flavor: P, boxes: 3 }], LADDER, r2.totalCents)!;
  eq(r2.totalCents, r1.totalCents, "idempotencia: la segunda pasada no baja el precio");
  eq(r3.totalCents, r2.totalCents, "idempotencia: la tercera tampoco");
}

// Basura: nunca proponer nada.
eq(planPreservingCharge([{ flavor: L, boxes: 3 }], LADDER, 0), null, "importe 0: null");
eq(planPreservingCharge([{ flavor: L, boxes: 3 }], LADDER, -100), null, "importe negativo: null");


// EL RIESGO QUE INTRODUCE PRESERVAR: una vez preservada, la sub lleva las variantes
// CANONICAS del modelo nuevo, asi que su line-set es indistinguible del de una sub
// nueva. Si el cron comparara contra el CATALOGO y Seal le pisara un precio, la
// "curaria" SUBIENDOLE el precio. Por eso assertMixPrice compara contra el importe
// preservado y desarma la rama de cura a catalogo (isNewModelLineSet).
{
  const pres = planPreservingCharge([{ flavor: W, boxes: 6 }], LADDER, 12474)!;
  const presLines: SubscriptionLine[] = pres.lines.map((l, i) => ({
    itemId: 700 + i, productId: l.productId, variantId: l.variantId, flavor: l.flavor,
    boxes: l.boxes, quantity: l.quantity, unitPrice: (l.unitPriceCents / 100).toFixed(2),
    sellingPlanId: PLAN,
  }));
  eq(pres.totalCents, 12474, "preservada 6 cajas: conserva los 124,74");
  // El line-set ES el del catalogo: de ahi el peligro.
  const d = diffLines(presLines, planTargetLines([{ flavor: W, boxes: 6 }], LADDER).lines);
  eq(d.adds.length === 0 && d.removes.length === 0, true,
     "preservada: su line-set es variant-identico al del catalogo (solo cambia el precio)");
  eq(planTargetLines([{ flavor: W, boxes: 6 }], LADDER).totalCents, 14175,
     "…y curar por ese camino le cobraria 141,75 en vez de 124,74");
  // Con el importe preservado como objetivo, el cron la ve correcta.
  eq(Math.abs(chargeTotalCents(presLines) - 12474) <= presLines.length, true,
     "con el objetivo preservado, el cron la considera OK y no la toca");
}


// La oferta "mitad y mitad" de CancelTakeover promete POR ESCRITO "el mismo precio".
// Eso solo se cumple si el reparto suma las mismas cajas, porque el backend conserva
// el precio unicamente cuando el nº de cajas no cambia. Se fija aqui para que un
// cambio en ese reparto rompa un test y no una promesa al cliente.
{
  for (let boxes = 2; boxes <= MAX_BOXES; boxes++) {
    const half = [
      { flavor: L, boxes: Math.ceil(boxes / 2) },
      { flavor: W, boxes: Math.floor(boxes / 2) },
    ];
    eq(mixBoxCount(half), boxes, `mitad y mitad de ${boxes} cajas suma ${boxes} (promesa "mismo precio")`);
  }
}


// EL BLOCKER DE KIKO (3-sep-2026): un importe preservado sin sus cajas es un dato
// desacoplado de su propia regla. Preservado de 3 cajas (67,92) sobre una sub que hoy
// tiene 4 a catalogo (85,05): el cron ve sobre-cobro, entra a curar, repriceInPlace
// APLICA y le deja el cobro en 67,92, regalando 17,13 por entrega sobre un contrato
// legitimo. Se fija aqui la aritmetica que lo demuestra, y la condicion que lo mata.
{
  const cat4 = planTargetLines([{ flavor: L, boxes: 4 }], LADDER);
  const lines4: SubscriptionLine[] = cat4.lines.map((l, i) => ({
    itemId: 900 + i, productId: l.productId, variantId: l.variantId, flavor: l.flavor,
    boxes: l.boxes, quantity: l.quantity, unitPrice: (l.unitPriceCents / 100).toFixed(2),
    sellingPlanId: PLAN,
  }));
  const actual = chargeTotalCents(lines4);
  const preservedDe3Cajas = 6792;

  eq(actual, 8505, "blocker: la sub de 4 cajas cobra el catalogo (85,05)");
  // Si el cron usara el importe preservado a ciegas, curaria a la baja.
  const dañino = repriceInPlace(lines4, preservedDe3Cajas);
  eq(dañino !== null, true, "blocker: sin validar cajas, repriceInPlace APLICA");
  eq(dañino!.totalCents, 6792, "blocker: …y dejaria el cobro en 67,92 sobre un contrato de 4 cajas");
  eq(actual - dañino!.totalCents, 1713, "blocker: son 17,13 EUR/entrega regalados");

  // LA CONDICION QUE LO MATA: el importe preservado solo vale para SUS cajas.
  const realBoxes = lines4.reduce((s, l) => s + l.boxes, 0);
  const preservedBoxCount = 3;
  eq(preservedBoxCount === realBoxes, false,
     "blocker: 3 !== 4, asi que la preservacion queda INERTE y se compara contra catalogo");
}


// EL SEGUNDO BLOCKER DE KIKO (4-sep-2026): el cron deshace la migracion manual.
// El guard de arriba cubre "le cambiaron las CAJAS fuera del portal". No cubre el caso
// que importa, porque ahi las cajas NO se mueven: LIT-372 deja abierta la salida de
// migrar esta poblacion con una campana (llamada + reprecio a catalogo en el admin de
// Seal). Ese reprecio no toca el nº de cajas, asi que las columnas preservadas
// sobreviven, `expected` sigue siendo el importe viejo, y el cron leeria el cobro nuevo
// (correcto) como sobre-cobro y lo curaria a la baja ANTES del siguiente cargo.
{
  // Una legacy de 3 cajas migrada a mano: preserved dice 67,92 para 3 cajas, y Seal ya
  // cobra los 85,05 del catalogo. Las cajas coinciden, o sea que el guard de cajas pasa.
  const cat3 = planTargetLines([{ flavor: L, boxes: 3 }], LADDER);
  const migradas: SubscriptionLine[] = cat3.lines.map((l, i) => ({
    itemId: 950 + i, productId: l.productId, variantId: l.variantId, flavor: l.flavor,
    boxes: l.boxes, quantity: l.quantity, unitPrice: (l.unitPriceCents / 100).toFixed(2),
    sellingPlanId: PLAN,
  }));
  const cobroHoy = chargeTotalCents(migradas);
  const catalogo3 = ladderTotalCents(3, LADDER);
  const preservedViejo = 6792;
  const realBoxes = migradas.reduce((s, l) => s + l.boxes, 0);

  eq(realBoxes, 3, "migracion: sigue teniendo 3 cajas, el reprecio no las toca");
  eq(3 === realBoxes, true,
     "migracion: las cajas COINCIDEN, asi que el guard del primer blocker no salta");
  eq(cobroHoy, catalogo3, "migracion: Seal ya cobra el catalogo de sus 3 cajas");

  // Lo que pasaria sin el guard nuevo: cura hacia el importe viejo y deshace la campana.
  const dañino = repriceInPlace(migradas, preservedViejo);
  eq(dañino !== null, true, "migracion: sin el guard, repriceInPlace APLICA");
  eq(dañino!.totalCents, 6792, "migracion: …y devuelve el cobro a 67,92, deshaciendo la migracion");

  // LA CONDICION QUE LO MATA, llamada de VERDAD y no recalculada aqui (aviso de Kiko,
  // 9-sep-2026). Antes este bloque hacia su propio Math.abs(...) <= length y asserteaba
  // su propia aritmetica: si manana alguien cambiaba el operador en renewal-reminder.ts,
  // el test seguia en verde y el cron volvia a deshacer la migracion en silencio. Por eso
  // la condicion se extrajo a `preservedPriceApplies` en mix.ts. Es el variant_title del
  // PACK4 otra vez (§1d de CLAUDE.md).
  const tol = migradas.length;
  const migrada = preservedPriceApplies({
    preserved: { chargeCents: preservedViejo, boxCount: 3 },
    realBoxes, liveChargeCents: cobroHoy, catalogueCents: catalogo3, toleranceCents: tol,
  });
  eq(migrada.applies, false, "migracion: la preservacion queda INERTE");
  eq(migrada.reason, "already-migrated", "migracion: …y el motivo dice por que, para el aviso");

  // El contrario, que es el que NO debe apagarse: una legacy sin migrar sigue cobrando su
  // importe viejo, que no es el tramo, asi que se preserva como siempre.
  const viva = preservedPriceApplies({
    preserved: { chargeCents: preservedViejo, boxCount: 3 },
    realBoxes, liveChargeCents: preservedViejo, catalogueCents: catalogo3, toleranceCents: tol,
  });
  eq(viva.applies, true, "sin migrar: 67,92 no es el tramo, la preservacion SIGUE viva");
  eq(viva.reason, "preserved", "sin migrar: motivo 'preserved'");

  // Y los otros dos caminos, que tambien son del cron.
  eq(preservedPriceApplies({
    preserved: null, realBoxes, liveChargeCents: cobroHoy, catalogueCents: catalogo3, toleranceCents: tol,
  }).reason, "no-preserved", "sin columnas preservadas: no-preserved");
  eq(preservedPriceApplies({
    preserved: { chargeCents: preservedViejo, boxCount: 4 },
    realBoxes, liveChargeCents: preservedViejo, catalogueCents: catalogo3, toleranceCents: tol,
  }).reason, "box-mismatch", "cajas que no cuadran: box-mismatch (el blocker del 3-sep)");

  // La tolerancia es del cron (un centimo por linea), asi que un cobro un centimo por
  // debajo del catalogo tambien cuenta como migrado: es como aterriza un tramo que no es
  // divisible exacto.
  eq(preservedPriceApplies({
    preserved: { chargeCents: preservedViejo, boxCount: 3 },
    realBoxes, liveChargeCents: catalogo3 - 1, catalogueCents: catalogo3, toleranceCents: tol,
  }).reason, "already-migrated", "migracion: un centimo por debajo del tramo sigue siendo migrada");
}


// EL GUARD QUE FALTABA EN repriceInPlace (aviso de Kiko, 9-sep-2026).
// El reparto proporcional se copio del gemelo planPreservingCharge pero NO sus dos
// guards, asi que el unico invariante volvia a ser el del TOTAL. Con un pack vivo por
// encima de catalogo al lado de otra linea el total sale exacto, raisesAnyLine en false,
// y el PACK4 se escribe por encima de su propio precio de venta: el mismo defecto que
// esta rama arregla, colado por otra puerta.
{
  const packCaro = rpLine(1, rpPack2L2W, 1, "90.56", 4); // pack vivo POR ENCIMA de 85,05
  const suelta = rpLine(2, rpSL30, 1, "28.35", 1);

  // Sin catalogo que oponerle (llamador de solo lectura) se comporta como antes.
  const sinTope = repriceInPlace([packCaro, suelta], 11340);
  eq(sinTope !== null, true, "pack caro sin prices: propone (compatibilidad)");
  eq(sinTope!.edits.find((e) => e.itemId === 1)!.unitPriceCents, 8636,
     "pack caro sin prices: el PACK4 queda a 86,36, o sea 1,31 SOBRE su catalogo");

  // Con el catalogo, el guard lo caza: no hay reparto legitimo, asi que no propone nada.
  const conTope = repriceInPlace([packCaro, suelta], 11340, LADDER);
  eq(conTope, null, "pack caro con prices: NO propone, porque el pack quedaria sobre catalogo");

  // Y el caso sano sigue pasando con el tope puesto: nada queda sobre su catalogo.
  const sano = repriceInPlace(
    [rpLine(1, rpPack2L2W, 1, "85.05", 4), rpLine(2, rpSL30, 2, "28.35", 2)],
    13586, LADDER,
  );
  eq(sano !== null, true, "preservada 6 cajas con tope: sigue proponiendo");
  eq(sano!.totalCents, 13586, "preservada 6 cajas con tope: total exacto");
  eq(sano!.edits.find((e) => e.itemId === 1)!.unitPriceCents, 8152,
     "preservada 6 cajas con tope: PACK4 a 81,52, por debajo de su catalogo");
}

// ── resultado ─────────────────────────────────────────────────────────────────
console.log(`\n${"=".repeat(60)}`);
if (failures.length) {
  console.log(`FALLOS (${failures.length}) de ${passed + failures.length} aserciones:\n`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`OK — ${passed} aserciones pasan`);
