/**
 * Guarda del REGISTRO DE SABORES.
 *
 * Existe por un fallo real encontrado al añadir el tercer sabor (Salty Peach,
 * 2026-08-31): `mix.ts::skuFor` resolvía el prefijo del SKU con un ternario
 * binario (`flavor === "salty-lemon" ? "SL" : "W"`). Con dos sabores era correcto
 * por accidente; con tres, las cajas sueltas de melocotón salían con SKU W30 y
 * Hive habría pickeado SANDÍA — el SKU viaja verbatim Seal → pedido → Hive.
 * TypeScript no lo veía porque el ternario es total.
 *
 * Estas comprobaciones son las que habrían cazado ese fallo, y se disparan solas
 * la próxima vez que alguien añada un sabor.
 *
 * Salty Raw (2026-10-29) añade dos guardas: que el SKU de cada variante de pack
 * cuadre con su composición (las 40 de Raw se copiaron a mano de creadas.json, y un
 * id o una mezcla mal puestos se leen en silencio como otra cosa), y la puerta de
 * lanzamiento (Raw se lee desde ya, pero no se ofrece antes de las 17:00 de Madrid).
 *
 * Chocolate (2026-12-23, edición limitada) es el quinto: sin «Salty» en el nombre, SKU
 * suelto SC30 y «C» en el pack; se ofrece desde el despliegue (sin `offerableFrom`).
 */
import {
  ALL_FLAVORS, FLAVORS, FLAVOR_KEYS, PACK4_BOXES, PACK4_VARIANTS, PACK4_OT_VARIANTS,
  PACK4_BY_VARIANT, pack4VariantForComposition, variantForFlavorBox,
  BOX_COUNT_BY_VARIANT, FLAVOR_BY_VARIANT, flavorKeyForProductId, type FlavorKey,
  RAW_OFFERABLE_FROM, isFlavorOfferable, offerableFlavorKeys, flavorsNotYetOffered,
  flavorChoices, REGISTRY_BOX_COUNTS, flavorLabel,
} from "../src/lib/seal-plans";
import { planTargetLines, ladderTotalCents, MAX_BOXES, compositionLabel, compositionName, shortLabel, withoutRange } from "../src/lib/mix";
import { compositionFromOrderLines, boxCountFromOrderLines } from "../src/lib/order-lines";

type Pack4Comp = (typeof PACK4_VARIANTS)[number]["composition"];

let fails = 0;
function check(cond: boolean, msg: string) {
  console.log((cond ? "✓ " : "✗ ") + msg);
  if (!cond) fails++;
}

// 1) cada sabor completo y con prefijo de SKU propio
const prefixes = ALL_FLAVORS.map((f) => f.skuPrefix);
check(prefixes.every(Boolean), "todos los sabores tienen skuPrefix");
check(new Set(prefixes).size === prefixes.length,
  `los prefijos de SKU son distintos entre sí (${prefixes.join(", ")})`);
for (const f of ALL_FLAVORS) {
  // El registro por sabor es la escalera vieja (SL30..SL180): 6 variantes. NO crece con el
  // tope de 8 cajas (1-dic-2026): 7 y 8 se escriben como pack + sueltas o dos packs.
  check(Object.keys(f.variantByBoxCount).length === REGISTRY_BOX_COUNTS.length,
    `${f.key}: ${REGISTRY_BOX_COUNTS.length} variantes por nº de cajas`);
  check(!!variantForFlavorBox(f.key, 1), `${f.key}: variante de 1 caja resoluble`);
  check(variantForFlavorBox(f.key, 7) === null && variantForFlavorBox(f.key, 8) === null,
    `${f.key}: 7 y 8 cajas no tienen variante por sabor (null, no una inventada)`);
}
check(MAX_BOXES > REGISTRY_BOX_COUNTS.length,
  `el tope del envío (${MAX_BOXES}) va por encima del registro por sabor (${REGISTRY_BOX_COUNTS.length}): son cosas distintas`);

// 2) el SKU de 1 caja de cada sabor sale con SU prefijo, no con el de otro
const prices = { oneBoxCents: 2835, pack4Cents: 8505 };
for (const f of ALL_FLAVORS) {
  const plan = planTargetLines([{ flavor: f.key, boxes: 1 }], prices);
  check(plan.lines[0].sku === `${f.skuPrefix}30`,
    `${f.key}: 1 caja → SKU ${f.skuPrefix}30 (obtenido ${plan.lines[0].sku})`);
}

// 3) TODAS las mezclas de 4 cajas tienen variante de pack (si no, planTargetLines
//    lanza y el cliente se come un 500 al cambiar de sabor)
const mixes: FlavorKey[][] = [];
(function walk(acc: FlavorKey[], start: number) {
  if (acc.length === PACK4_BOXES) { mixes.push([...acc]); return; }
  for (let i = start; i < FLAVOR_KEYS.length; i++) walk([...acc, FLAVOR_KEYS[i]], i);
})([], 0);
let sinVariante = 0;
for (const m of mixes) {
  const comp = FLAVOR_KEYS
    .map((k) => ({ flavor: k, boxes: m.filter((x) => x === k).length }))
    .filter((c) => c.boxes > 0);
  if (!pack4VariantForComposition(comp)) {
    console.log("   sin variante:", comp.map((c) => `${c.boxes}x${c.flavor}`).join(" + "));
    sinVariante++;
  }
}
const esperadas = mixes.length;
check(sinVariante === 0, `las ${esperadas} mezclas de ${PACK4_BOXES} cajas tienen variante de pack`);
check(PACK4_VARIANTS.length === esperadas,
  `PACK4_VARIANTS tiene ${esperadas} entradas (${PACK4_VARIANTS.length})`);

// 4) variantes de pack: ids únicos, composición que suma 4, y legibles al revés
const ids = PACK4_VARIANTS.map((v) => v.variantId);
check(new Set(ids).size === ids.length, "los variantId del pack no se repiten");
for (const v of PACK4_VARIANTS) {
  const t = v.composition.reduce((s, c) => s + c.boxes, 0);
  check(t === PACK4_BOXES, `${v.sku}: la composición suma ${PACK4_BOXES}`);
  check(BOX_COUNT_BY_VARIANT[v.variantId] === PACK4_BOXES, `${v.sku}: BOX_COUNT_BY_VARIANT lo conoce`);
  check(!!PACK4_BY_VARIANT[v.variantId], `${v.sku}: PACK4_BY_VARIANT lo conoce`);
}

// 5) toda variante de 1 caja se lee de vuelta a SU sabor
for (const f of ALL_FLAVORS) {
  const vid = f.variantByBoxCount[1];
  check(FLAVOR_BY_VARIANT[vid] === f.key, `${f.key}: la variante de 1 caja se lee de vuelta a su sabor`);
}


// 6) TODAS las mezclas posibles de 1..MAX_BOXES cajas resuelven por el camino real
//    y cuadran con la escalera. Con k sabores son C(n+k-1, k-1) por tamaño: de 1 a 6
//    cajas, 83 con 3, 209 con 4 y 461 con 5; de 1 a 8 (el tope desde el 1-dic-2026), 494
//    con 4 y 1286 con 5 (Chocolate, 2026-12-23). Es
//    la red que caza "he añadido un sabor pero falta una variante de pack", y con 8 cajas
//    también "falta la variante de uno de los dos packs".
//    Hasta Raw recorría los 3 primeros sabores a mano ([a, b, c]): el cuarto habría
//    pasado en verde sin probarse. Ahora recorre el registro entero.
{
  const prices = { oneBoxCents: 2835, pack4Cents: 8505 };
  let probadas = 0, malas = 0;
  const k = FLAVOR_KEYS.length;
  /** Todos los repartos de `n` cajas entre los sabores desde `from` (con ceros). */
  function* repartos(n: number, from: number): Generator<number[]> {
    if (from === k - 1) { yield [n]; return; }
    for (let x = n; x >= 0; x--) for (const rest of repartos(n - x, from + 1)) yield [x, ...rest];
  }
  for (let n = 1; n <= MAX_BOXES; n++) {
    for (const counts of repartos(n, 0)) {
      const mix = FLAVOR_KEYS.map((f, i) => ({ flavor: f, boxes: counts[i] })).filter((v) => v.boxes > 0);
      probadas++;
      try {
        const plan = planTargetLines(mix, prices);
        const suma = plan.lines.reduce((s, l) => s + l.quantity * l.unitPriceCents, 0);
        const cajas = plan.lines.reduce((s, l) => s + (l.boxes ?? 0), 0);
        if (suma !== ladderTotalCents(n, prices) || cajas !== n) malas++;
      } catch { malas++; }
    }
  }
  const comb = (a: number, b: number) => { let r = 1; for (let i = 1; i <= b; i++) r = (r * (a - b + i)) / i; return r; };
  const hasta = (max: number) => Array.from({ length: max }, (_, i) => i + 1).reduce((s, n) => s + comb(n + k - 1, k - 1), 0);
  // Las cifras a mano, por nº de sabores: un sabor nuevo sin su fila aquí falla, y obliga a mirarlas.
  const DE_1_A_6: Record<number, number> = { 3: 83, 4: 209, 5: 461 };
  const DE_1_A_8: Record<number, number> = { 4: 494, 5: 1286 };
  check(hasta(6) === DE_1_A_6[k], `con ${k} sabores son ${DE_1_A_6[k]} mezclas de 1..6 cajas (${hasta(6)})`);
  const esperadas = hasta(MAX_BOXES);
  check(MAX_BOXES !== 8 || esperadas === DE_1_A_8[k], `con ${k} sabores son ${DE_1_A_8[k]} mezclas de 1..8 cajas (${esperadas})`);
  check(probadas === esperadas, `se prueban las ${esperadas} mezclas de 1..${MAX_BOXES} cajas (${probadas})`);
  check(malas === 0, `las ${probadas} mezclas resuelven y cuadran con la escalera (${malas} malas)`);
}

// 7) el SKU de cada variante de pack CUADRA con su composición, en las dos listas.
//    PACK4-<n>L<n>W<n>P<n>R en orden de registro, sin ceros. La composición va en
//    orden canónico (más cajas primero, empate → registro), que es el que escribe
//    planTargetLines. Y cada gemela de compra única es la de suscripción del mismo
//    índice (misma mezcla y SKU, otro id).
{
  // Letra del sabor dentro del SKU del pack: NO es skuPrefix (Lemon es SL30 pero «L»
  // en el pack). Record<FlavorKey>, así que un sabor nuevo obliga a declararla.
  const PACK_LETTER: Record<FlavorKey, string> = {
    "salty-lemon": "L", "salty-watermelon": "W", "salty-peach": "P", "salty-raw": "R", "salty-chocolate": "C",
  };
  const skuDe = (comp: Pack4Comp) =>
    "PACK4-" + FLAVOR_KEYS.map((f) => {
      const n = comp.filter((c) => c.flavor === f).reduce((s, c) => s + c.boxes, 0);
      return n > 0 ? `${n}${PACK_LETTER[f]}` : "";
    }).join("");
  const canonica = (comp: Pack4Comp) =>
    comp.every((c, i) => i === 0 || (() => {
      const p = comp[i - 1];
      return p.boxes > c.boxes || (p.boxes === c.boxes && FLAVOR_KEYS.indexOf(p.flavor) < FLAVOR_KEYS.indexOf(c.flavor));
    })());
  let malSku = 0, malOrden = 0;
  for (const v of [...PACK4_VARIANTS, ...PACK4_OT_VARIANTS]) {
    if (skuDe(v.composition) !== v.sku) { malSku++; console.log(`   ${v.variantId}: SKU ${v.sku} y composición ${skuDe(v.composition)}`); }
    if (!canonica(v.composition)) { malOrden++; console.log(`   ${v.sku}: composición fuera del orden canónico`); }
  }
  check(malSku === 0, `las ${PACK4_VARIANTS.length + PACK4_OT_VARIANTS.length} variantes de pack: SKU = composición (${malSku} malas)`);
  check(malOrden === 0, `todas las composiciones en orden canónico (${malOrden} fuera)`);
  check(PACK4_OT_VARIANTS.length === PACK4_VARIANTS.length,
    `compra única y suscripción tienen las mismas mezclas (${PACK4_OT_VARIANTS.length}/${PACK4_VARIANTS.length})`);
  check(PACK4_OT_VARIANTS.every((v, i) => v.sku === PACK4_VARIANTS[i].sku && v.composition === PACK4_VARIANTS[i].composition),
    "cada gemela de compra única es la de suscripción del mismo índice");
  const todos = [...PACK4_VARIANTS, ...PACK4_OT_VARIANTS].map((v) => v.variantId);
  check(new Set(todos).size === todos.length, "ningún id de pack se repite entre suscripción y compra única");
}

// 8) Raw (2026-10-29): las 40 variantes nuevas de pack se LEEN, que es lo que tiene
//    que funcionar desde el despliegue aunque Raw no se ofrezca hasta las 17:00.
{
  const R: FlavorKey = "salty-raw";
  const conRaw = [...PACK4_VARIANTS, ...PACK4_OT_VARIANTS].filter((v) => v.composition.some((c) => c.flavor === R));
  // 20 de suscripción y 20 de compra única desde el 29-oct; con Chocolate (23-dic), 15 más
  // en cada pack que llevan Raw y Chocolate (2L1R1C, 3R1C…): 35 + 35.
  check(conRaw.length === 70, `70 variantes de pack llevan Raw: 35 de suscripción y 35 de compra única (${conRaw.length})`);
  check(conRaw.every((v) => PACK4_BY_VARIANT[v.variantId] === v && BOX_COUNT_BY_VARIANT[v.variantId] === PACK4_BOXES),
    "PACK4_BY_VARIANT y BOX_COUNT_BY_VARIANT resuelven las 70 (4 cajas, su mezcla)");
  check(pack4VariantForComposition([{ flavor: R, boxes: 4 }])?.variantId === "67811579330950", "4 Raw → PACK4-4R 67811579330950");
  check(
    pack4VariantForComposition([
      { flavor: "salty-raw", boxes: 1 }, { flavor: "salty-peach", boxes: 1 },
      { flavor: "salty-watermelon", boxes: 1 }, { flavor: "salty-lemon", boxes: 1 },
    ])?.sku === "PACK4-1L1W1P1R",
    "una de cada, en cualquier orden → PACK4-1L1W1P1R",
  );
  check(pack4VariantForComposition([{ flavor: "salty-lemon", boxes: 1 }, { flavor: R, boxes: 3 }])?.variantId === "67811579003270",
    "1 Lemon + 3 Raw → PACK4-1L3R 67811579003270");
  const plan6 = planTargetLines([{ flavor: R, boxes: 4 }, { flavor: "salty-peach", boxes: 2 }], { oneBoxCents: 2835, pack4Cents: 8505 });
  // Las sueltas salen del sabor con MÁS cajas (mix.ts): aquí, de Raw.
  check(plan6.lines.map((l) => `${l.sku}×${l.quantity}`).sort().join() === "PACK4-2P2R×1,R30×2",
    `4R + 2P = pack 2P2R + R30×2 sueltas (${plan6.lines.map((l) => `${l.sku}×${l.quantity}`).join(" ")})`);
  const plan5 = planTargetLines([{ flavor: R, boxes: 5 }], { oneBoxCents: 2835, pack4Cents: 8505 });
  check(plan5.lines.map((l) => `${l.sku}×${l.quantity}`).sort().join() === "PACK4-4R×1,R30×1", "5 Raw = PACK4-4R + R30 suelta");
  check(FLAVORS[R].label === "Salty Raw" && FLAVORS[R].skuPrefix === "R", "Raw se llama «Salty Raw» y su SKU suelto es R30");
  check(flavorKeyForProductId("16272462053725") === R, "el producto de suscripción de Raw se lee como Raw");

  // Un pedido web con el pack de compra única 1L1W1P1R y una caja R30 de suscripción.
  const pedido = compositionFromOrderLines([
    { variant_id: 67811579560326, quantity: 1 },
    { variant_id: 65046837297501, quantity: 2 },
  ]);
  const raw = pedido.find((c) => c.flavor === R)?.boxes;
  check(raw === 3 && pedido.length === 4, `pedido 1L1W1P1R + R30×2 → 3 Raw y 4 sabores (${JSON.stringify(pedido)})`);
  check(boxCountFromOrderLines([{ title: "pack", quantity: 1, variant_id: 67811579560326 }]) === 4,
    "un pack de compra única con Raw cuenta 4 cajas, no 1 de Lemon");
}

// 9) puerta de lanzamiento: Raw se ofrece desde las 17:00 de Madrid del 29-oct-2026.
{
  const R: FlavorKey = "salty-raw";
  const L: FlavorKey = "salty-lemon";
  const ANTES = Date.parse("2026-10-29T15:59:59Z");
  const HORA = Date.parse("2026-10-29T16:00:00Z");
  const madrid = new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(RAW_OFFERABLE_FROM));
  check(madrid.includes("29/10/2026") && madrid.includes("17:00"), `RAW_OFFERABLE_FROM es el 29-oct a las 17:00 en Madrid (${madrid})`);
  check(FLAVORS[R].offerableFrom === RAW_OFFERABLE_FROM, "Raw lleva esa fecha en el registro");
  check(!isFlavorOfferable(R, ANTES) && isFlavorOfferable(R, HORA), "Raw: no a las 16:59:59 de Madrid, sí a las 17:00:00");
  check(FLAVOR_KEYS.filter((k) => k !== R).every((k) => isFlavorOfferable(k, 0)), "los otros sabores, desde siempre");
  check(offerableFlavorKeys(ANTES).join() === FLAVOR_KEYS.filter((k) => k !== R).join(), `antes: todos menos Raw (${offerableFlavorKeys(ANTES).join()})`);
  check(offerableFlavorKeys(HORA).join() === FLAVOR_KEYS.join(), `a la hora: ${offerableFlavorKeys(HORA).join()}`);

  check(flavorsNotYetOffered([{ flavor: L, boxes: 1 }], [{ flavor: R, boxes: 1 }], ANTES).join() === R, "antes: cambiar a Raw se bloquea");
  check(flavorsNotYetOffered([{ flavor: L, boxes: 2 }], [{ flavor: L, boxes: 1 }, { flavor: R, boxes: 1 }], ANTES).join() === R,
    "antes: meter Raw en una mezcla se bloquea");
  check(flavorsNotYetOffered([{ flavor: L, boxes: 1 }], [{ flavor: R, boxes: 1 }], HORA).length === 0, "a la hora: cambiar a Raw pasa");
  check(flavorsNotYetOffered([{ flavor: R, boxes: 1 }, { flavor: L, boxes: 1 }], [{ flavor: L, boxes: 1 }, { flavor: R, boxes: 1 }], ANTES).length === 0,
    "antes: una sub que YA lleva Raw puede cambiar la frecuencia (misma composición)");
  check(flavorsNotYetOffered([{ flavor: R, boxes: 2 }], [{ flavor: R, boxes: 1 }, { flavor: L, boxes: 1 }], ANTES).length === 0,
    "antes: quitarle cajas a Raw no es elegirlo");
  check(flavorsNotYetOffered([{ flavor: R, boxes: 1 }, { flavor: L, boxes: 1 }], [{ flavor: R, boxes: 2 }], ANTES).join() === R,
    "antes: subirle cajas a Raw sí es elegirlo");
  check(flavorsNotYetOffered([{ flavor: L, boxes: 1 }], [{ flavor: "salty-peach", boxes: 1 }], ANTES).length === 0,
    "antes: los otros sabores no se tocan");

  check(flavorChoices(offerableFlavorKeys(ANTES)).every((f) => f.key !== R), "pantalla antes: Raw no sale");
  check(flavorChoices(offerableFlavorKeys(ANTES), [R]).some((f) => f.key === R), "pantalla antes: sale si la sub ya lo lleva");
  check(flavorChoices(offerableFlavorKeys(HORA)).map((f) => f.key).join() === FLAVOR_KEYS.join(), "pantalla a la hora: todos, en orden de registro");

  // Fallar cerrado: una fecha ilegible no ofrece el sabor.
  const real = FLAVORS[R].offerableFrom;
  FLAVORS[R].offerableFrom = "29 de octubre";
  check(!isFlavorOfferable(R, HORA + 365 * 86_400_000), "una fecha ilegible cuenta como «todavía no»");
  FLAVORS[R].offerableFrom = real;
}

// 10) Chocolate (2026-12-23, edición limitada): quinto sabor, sin «Salty», se lee y se
//     ofrece desde el despliegue. IDs leídos de la tienda por Admin GraphQL ese día.
{
  const C: FlavorKey = "salty-chocolate";
  check(FLAVOR_KEYS.length === 5 && FLAVOR_KEYS[4] === C, `Chocolate es el quinto sabor del registro (${FLAVOR_KEYS.join()})`);
  check(FLAVORS[C].label === "Chocolate" && flavorLabel(C) === "Chocolate", "se llama «Chocolate», sin «Salty» (Juan)");
  check(shortLabel(C) === "Chocolate", "nombre corto «Chocolate»");
  check(compositionLabel([{ flavor: "salty-lemon", boxes: 2 }, { flavor: C, boxes: 1 }]) === "2× Lemon · 1× Chocolate",
    `mezcla «2× Lemon · 1× Chocolate» (${compositionLabel([{ flavor: "salty-lemon", boxes: 2 }, { flavor: C, boxes: 1 }])})`);
  check(compositionLabel([{ flavor: C, boxes: 3 }]) === "Chocolate", "solo Chocolate: «Chocolate» tal cual");
  check(FLAVORS[C].productId === "16827769454982" && FLAVORS[C].skuPrefix === "SC", "producto 16827769454982 y SKU suelto SC30");
  check(FLAVORS[C].variantByBoxCount[1] === "68894386127238" && FLAVOR_BY_VARIANT["68894386127238"] === C,
    "SC30 68894386127238 se lee como Chocolate");
  check(flavorKeyForProductId("16827769454982") === C, "el producto de suscripción de Chocolate se lee como Chocolate");
  check(!FLAVORS[C].offerableFrom && isFlavorOfferable(C), "se ofrece ya (sin fecha de entrada)");

  const conC = [...PACK4_VARIANTS, ...PACK4_OT_VARIANTS].filter((v) => v.composition.some((c) => c.flavor === C));
  check(conC.length === 70, `70 variantes de pack llevan Chocolate: 35 de suscripción y 35 de compra única (${conC.length})`);
  check(PACK4_VARIANTS.length === 70 && PACK4_OT_VARIANTS.length === 70, `70 mezclas por pack (${PACK4_VARIANTS.length}/${PACK4_OT_VARIANTS.length})`);
  check(conC.every((v) => PACK4_BY_VARIANT[v.variantId] === v && BOX_COUNT_BY_VARIANT[v.variantId] === PACK4_BOXES),
    "PACK4_BY_VARIANT y BOX_COUNT_BY_VARIANT resuelven las 70 (4 cajas, su mezcla)");
  check(pack4VariantForComposition([{ flavor: C, boxes: 4 }])?.variantId === "68895514886534", "4 Chocolate → PACK4-4C 68895514886534");
  // El pack regalo de la web: 3 elegidas + 1 de Chocolate de regalo, p. ej. 2L+1W+1C.
  check(
    pack4VariantForComposition([
      { flavor: C, boxes: 1 }, { flavor: "salty-watermelon", boxes: 1 }, { flavor: "salty-lemon", boxes: 2 },
    ])?.variantId === "68895513805190",
    "2 Lemon + 1 Watermelon + 1 Chocolate, en cualquier orden → PACK4-2L1W1C 68895513805190",
  );
  const plan5 = planTargetLines([{ flavor: C, boxes: 5 }], { oneBoxCents: 2835, pack4Cents: 8505 });
  check(plan5.lines.map((l) => `${l.sku}×${l.quantity}`).sort().join() === "PACK4-4C×1,SC30×1", "5 Chocolate = PACK4-4C + SC30 suelta");
  const plan8 = planTargetLines([{ flavor: C, boxes: 1 }, { flavor: "salty-raw", boxes: 1 }, { flavor: "salty-peach", boxes: 2 },
    { flavor: "salty-watermelon", boxes: 2 }, { flavor: "salty-lemon", boxes: 2 }], { oneBoxCents: 2835, pack4Cents: 8505 });
  check(plan8.lines.reduce((s, l) => s + (l.boxes ?? 0), 0) === 8 && plan8.lines.some((l) => l.sku === "SC30" || l.sku.endsWith("C")),
    `8 cajas con los 5 sabores se escriben (${plan8.lines.map((l) => `${l.sku}×${l.quantity}`).join(" ")})`);
  // Un pedido web: el pack de compra única 2L1W1C (68895515050374) y una SC30 de suscripción.
  const pedido = compositionFromOrderLines([
    { variant_id: 68895515050374, quantity: 1 },
    { variant_id: 68894386127238, quantity: 1 },
  ]);
  check(pedido.find((c) => c.flavor === C)?.boxes === 2 && pedido.length === 3,
    `pedido 2L1W1C + SC30 → 2 Chocolate, 3 sabores (${JSON.stringify(pedido)})`);
  check(boxCountFromOrderLines([{ title: "pack", quantity: 1, variant_id: 68895515050374 }]) === 4,
    "un pack de compra única con Chocolate cuenta 4 cajas, no 1 de Lemon");
}

// 11) Sin «Salty» en lo que se pinta (Juan, 2026-12-23), sin tocar el DATO: `label` y
//     `compositionLabel` siguen con «Salty Lemon» (subscriptions.flavor, Klaviyo, bot).
{
  const L: FlavorKey = "salty-lemon";
  check(FLAVORS[L].label === "Salty Lemon" && compositionLabel([{ flavor: L, boxes: 2 }]) === "Salty Lemon",
    "el dato sigue siendo «Salty Lemon»");
  check(compositionName([{ flavor: L, boxes: 2 }]) === "Lemon" && compositionName([]) === "Lemon",
    `se pinta «Lemon» (${compositionName([{ flavor: L, boxes: 2 }])})`);
  check(compositionName([{ flavor: L, boxes: 2 }, { flavor: "salty-raw", boxes: 1 }]) === "2× Lemon · 1× Raw",
    "mezcla igual que antes: «2× Lemon · 1× Raw»");
  check(FLAVOR_KEYS.every((k) => !/salty/i.test(compositionName([{ flavor: k, boxes: 1 }]))),
    "ningún sabor del registro se pinta con «Salty»");
  check(withoutRange("2× Salty Lemon + 1× Salty Watermelon") === "2× Lemon + 1× Watermelon" && withoutRange("Chocolate") === "Chocolate",
    "los textos que llegan hechos del servidor también se pintan sin «Salty»");
}

console.log(fails === 0 ? "\nTodos OK" : `\n${fails} FALLOS`);
if (fails) process.exit(1);
