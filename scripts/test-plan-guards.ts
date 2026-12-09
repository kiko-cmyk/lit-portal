/**
 * Guardas de CÓDIGO FUENTE del cambio de plan que mueven (o sujetan) un cobro.
 *
 *   npx tsx scripts/test-plan-guards.ts
 *
 * Como test-referral-guards.ts y por el mismo motivo: el plan route habla con Seal,
 * Shopify y Supabase, y no tiene un test que lo ejecute. Lo que no puede volver a pasar
 * se ve leyendo los ficheros. Cada check nombra el cobro que protege. Si un fichero se
 * reestructura, ACTUALIZA el test, no lo borres. (PR #150, 16-oct-2026, revisión de Kiko:
 * «ninguno ejercita las tres correcciones».)
 */

import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
/** Solo código: sin líneas de comentario (los comentarios nombran a propósito lo prohibido). */
const code = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

let failed = 0;
function check(name: string, cond: boolean, hint: string) {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.error(`✗ ${name}\n    ${hint}`);
    failed++;
  }
}

const plan = code(read("src/lib/plan-core.ts"));
const skip = code(read("src/components/SkipOverlay.tsx"));
const cancel = code(read("src/components/CancelTakeover.tsx"));
const survey = code(read("src/components/ProfileSurveyOverlay.tsx"));
const planOverlay = code(read("src/components/PlanOverlay.tsx"));

console.log("\n── plan route ──\n");

check(
  "pestaña vieja: si la frecuencia que vio la pantalla ya no es la viva, 409 subscription_changed",
  /body\.frequency !== undefined &&\s*body\.currentFrequency &&\s*body\.currentFrequency !== currentFrequency\s*\)\s*\{[\s\S]{0,260}?"subscription_changed"/.test(
    plan,
  ),
  "Sin esto, si el bot pasa a alguien de 2 a 3 meses y desde una pestaña vieja baja de cajas, llega frequency 2mo y se deshace lo acordado por WhatsApp.",
);
check(
  "Supabase caído: la guarda ciega frena también los cambios de frecuencia",
  /ledger\.guardBlind && \(compositionChanged \|\| frequencyChanging\)/.test(plan) &&
    /const frequencyChanging = body\.frequency !== undefined && body\.frequency !== currentFrequency;/.test(plan),
  "Sin esto, el intervalo cambia, la intención de re-anclaje no se escribe y Seal puede cobrar antes (así cobró 16 días antes la 5145913).",
);
check(
  "repair_net_unavailable nunca sale como 5xx",
  !/503,\s*\n?\s*(planChanged \? "variant_change_failed_after_interval" : )?"repair_net_unavailable"/.test(plan) &&
    (plan.match(/409,\s*\n\s*(planChanged \? "variant_change_failed_after_interval" : )?"repair_net_unavailable"/g) ?? []).length >= 2,
  "El App Proxy cambia los 5xx por la página de la tienda: el cliente vería «puede que tu cambio se haya aplicado» cuando no se ha tocado nada.",
);
check(
  "sin red después de cambiar el intervalo, se dice que la frecuencia sí cambió",
  /planChanged \? "variant_change_failed_after_interval" : "repair_net_unavailable"/.test(plan),
  "Con el intervalo ya escrito, «no hemos cambiado nada» es falso.",
);
check(
  "intervalo sin ver en fromNext: se arma como suelo la fecha que ya tenía",
  /if \(reanchorMode === "fromNext"\) await armFloorAfterUnseenInterval\(\);/.test(plan) &&
    /const armFloorAfterUnseenInterval = async \(\) => \{[\s\S]{0,400}?writeReanchorIntent\(ctx\.customerId, sealSubscriptionId, preserveYYYYMMDD\)/.test(
      plan,
    ),
  "Sin suelo, si Seal aplica el intervalo tarde, regenera desde el último intento pasado y puede cobrar antes de la fecha que tenía. Y el suelo es la fecha que TENÍA, nunca la espaciada.",
);
check(
  "sin intención armada, la salida verificada no promete fecha",
  /if \(armedDate\) \{[\s\S]{0,260}?\} else \{\s*finalNextShipDate = null;/.test(plan),
  "Lo que Seal enseña a mitad de regenerar no lo sujeta nada y puede caer antes de la fecha del cliente.",
);
check(
  "un importe que no cuadra al verificar pasa el relevo sin avisar antes (LIT-883)",
  !/mix_price_mismatch/.test(plan) &&
    /if \(!linesMatch \|\| !moneyMatches\) \{\s*return await handOverToBackground\(/.test(plan),
  "La verificación lee a medio aplicar (los cuatro avisos de nov-dic cobraban bien). El relevo relee y la red avisa sola si el descuadre sigue; un aviso antes vuelve a llenar #server-errors de falsas alarmas.",
);

console.log("\n── pantallas ──\n");

check(
  "«Ajustar mi plan» no rellena con la vista previa si el servidor no da fecha",
  /setAdjustedDate\(updated\.nextShipDate \?\? null\);/.test(skip) && !/updated\.nextShipDate \?\? offerNewShip/.test(skip),
  "Sin fecha sujeta, prometer la vista previa es prometer algo que nadie va a cumplir.",
);
check(
  "«Espaciar mis entregas» manda solo la frecuencia, sin el boxCount de la pestaña",
  /applyPlan\(\{ frequency: offerFreq, reanchorMode: "fromNext" \}\)/.test(cancel) &&
    !/applyPlan\(\{ frequency: offerFreq, boxCount/.test(cancel),
  "Con el boxCount de una pestaña vieja, espaciar le devolvía las cajas que el cliente ya había quitado.",
);
for (const [name, src] of [
  ["SkipOverlay", skip],
  ["CancelTakeover", cancel],
] as const) {
  check(
    `${name} tiene texto propio para los rechazos del cambio de ritmo`,
    ["subscription_changed", "no_pending_attempt", "repair_net_unavailable", "variant_change_failed_after_interval"].every((c) =>
      src.includes(`"${c}"`),
    ),
    "Sin ellos el cliente ve el genérico «no se pudo cambiar el plan» y no sabe si recargar, esperar o escribir.",
  );
}
check(
  "la encuesta distingue pestaña vieja y red caída",
  /code === "subscription_changed"\s*\?\s*"changed"/.test(survey) && /code === "repair_net_unavailable"\s*\?\s*"net"/.test(survey),
  "«busy» habla de un cambio anterior y «failed» manda a Mi plan, que en esa pestaña da otro 409.",
);
check(
  "PlanOverlay trata repair_net_unavailable",
  planOverlay.includes(`err.code === "repair_net_unavailable"`),
  "Desde el #150 un cambio de solo frecuencia también puede recibirlo.",
);

// ── Tope de 8 cajas (1-dic-2026) ──
console.log("\n── tope de 8 cajas ──\n");

const flavorOverlay = code(read("src/components/FlavorOverlay.tsx"));
const planOptions = code(read("src/lib/plan-options.ts"));
const pricingCore = code(read("src/lib/pricing-core.ts"));
// Las decisiones de cajas de la ruta viven aquí desde el 1-dic-2026 (puras, con sus tests de
// comportamiento en test-total-boxes.ts). Este fichero comprueba que la ruta las LLAMA, en su
// sitio: antes de tarificar y antes de la primera escritura en Seal.
const planBoxes = code(read("src/lib/plan-boxes.ts"));
const mixSrc = code(read("src/lib/mix.ts"));
const firstSealWrite = Math.min(
  ...["seal.addItems(", "seal.editItems(", "seal.removeItems(", "seal.editSubscription("]
    .map((c) => plan.indexOf(c))
    .filter((i) => i > 0),
);
const pricingRead = plan.indexOf("getLadderPricesForWrite(targetComposition");

check(
  "boxCount se valida contra MAX_BOXES, no contra un 6 escrito a mano",
  /body\.boxCount < 1 \|\| body\.boxCount > MAX_BOXES\)/.test(plan) && !/body\.boxCount > 6\b/.test(plan),
  "Con el 6 a mano la pantalla ofrece 7 y 8 y la ruta los rechaza con un 400.",
);
const seenGuardAt = plan.indexOf('log("seen-box-count-mismatch"');
check(
  "pestaña de antes del tope de 8: sin seenBoxCount, una sub de 7-8 cajas con cajas o mezcla → 409 antes de tarificar y de escribir",
  seenGuardAt > 0 &&
    /\(body\.boxCount !== undefined \|\| requestedMix !== null\) && currentLines\.length > 0/.test(plan) &&
    /screenSawLiveBoxes\(\s*\{ seenBoxCount: body\.seenBoxCount, seenTotalBoxes: body\.seenTotalBoxes \},\s*liveBoxes,?\s*\)/.test(plan) &&
    /if \(screen\.stale\) \{/.test(plan) &&
    /liveBoxes > BOX_CLAMP_BEFORE_2026_12 && liveBoxes <= MAX_BOXES/.test(planBoxes) &&
    /export const BOX_CLAMP_BEFORE_2026_12 = 6;/.test(planBoxes) &&
    plan.indexOf('"subscription_changed"', seenGuardAt) > seenGuardAt &&
    seenGuardAt < pricingRead && seenGuardAt < firstSealWrite,
  "Una pestaña cargada antes del despliegue enseña 6 a la #4837 (8 cajas) y manda 6 en un cambio de solo frecuencia: sin esto, se le bajaría a 6 cajas.",
);
check(
  "la bajada de más de 8 trae el total real y, si no es el vivo, 409 antes de tarificar y de escribir",
  /const staleTotal = sentTotal && Number\(total\) !== liveBoxes;/.test(planBoxes) &&
    /return \{ stale, sawRealTotal: sentTotal && !stale \};/.test(planBoxes) &&
    /screenSawRealTotal = screen\.sawRealTotal;/.test(plan),
  "El recorte (8) no distingue 12 de 9 o de 24: sin comparar el total, una pantalla de antes de un cambio de soporte bajaría una sub que ya no es la que vio.",
);
const outOfRangeAt = plan.indexOf('"box_count_out_of_range"');
const outOfRangeGuardAt = plan.search(/if \(\s*compositionOutOfRange\(\{/);
check(
  "más de MAX_BOXES cajas vivas (9, 12, 24): un cambio de composición sigue siendo 409 antes de tarificar, salvo la bajada a 1..8 con el total real",
  outOfRangeGuardAt > 0 &&
    outOfRangeAt > outOfRangeGuardAt &&
    outOfRangeAt < pricingRead &&
    outOfRangeAt < firstSealWrite &&
    /targetBoxes: targetBoxCount,\s*sawRealTotal: screenSawRealTotal,/.test(plan) &&
    /if \(!change\.compositionChanged \|\| change\.liveBoxes <= MAX_BOXES\) return false;/.test(planBoxes) &&
    /change\.sawRealTotal &&[\s\S]{0,160}?change\.targetBoxes <= MAX_BOXES &&\s*change\.targetBoxes < change\.liveBoxes/.test(planBoxes),
  "Sin esto la escalera lanza (500), el camino `mix` les parte el envío, o un cambio de sabor con las mismas 12 cajas se tarifica como si fueran 8.",
);
check(
  "y un cambio de solo frecuencia desde la pantalla recortada no les toca las cajas (8 en las pantallas nuevas, 6 en una pestaña de antes), salvo que la pantalla mandara el total real",
  /targetCompositionFor\(/.test(plan) &&
    /sawRealTotal: screenSawRealTotal,/.test(plan) &&
    /const clampShown =\s*intent\.seenBoxCount === undefined \|\| intent\.seenBoxCount === null \? BOX_CLAMP_BEFORE_2026_12 : MAX_BOXES;/.test(planBoxes) &&
    /if \(mixBoxCount\(live\.composition\) > MAX_BOXES && intent\.boxCount === clampShown && !intent\.sawRealTotal\) \{\s*return live\.composition;/.test(planBoxes),
  "La pantalla enseña el recorte a una sub de 9, 12 o 24 y manda ese número al cambiar solo la frecuencia: 8 la nueva, 6 una pestaña de antes del despliegue.",
);
check(
  "«mismas cajas = mismo precio» compara con las cajas REALES vivas, nunca con el recorte",
  /const boxCountUnchanged = currentLines\.length > 0 && targetBoxCount === mixBoxCount\(currentComposition\);/.test(plan) &&
    /const liveBoxCount = mixBoxCount\(currentComposition\);/.test(plan) &&
    !/getBoxCount\(/.test(plan),
  "Con el recorte, 12 → 8 se leería como «mismas cajas» y se quedaría con 271,72€ por 8 cajas.",
);
check(
  "la respuesta sintética lleva la mezcla de cada pack (dos packs no salen como «4× Lemon · 4× Lemon»)",
  /const composition = compositionFromLines\(lines\);\s*return \{\s*lines,\s*composition,/.test(plan) &&
    /\.\.\.\(t\.composition \? \{ composition: t\.composition\.map/.test(plan),
  "Es lo que ve el cliente hasta que el panel relee, y lo que usa la siguiente edición si la abre antes.",
);
for (const [name, src, re] of [
  ["PlanOverlay", planOverlay, /\.\.\.planBoxFields\(subscription, boxCount\),/],
  ["SkipOverlay", skip, /\.\.\.planBoxFields\(subscription, offerBoxes\),/],
  ["FlavorOverlay", flavorOverlay, /seenBoxCount: subscription\.boxCount,/],
  ["CancelTakeover (menos cajas)", cancel, /\.\.\.planBoxFields\(\{ boxCount, totalBoxes: realBoxes \}, offerBoxes\),/],
  ["CancelTakeover (mitad y mitad)", cancel, /mix: halfAndHalf,[\s\S]{0,400}?seenBoxCount: subscription\?\.boxCount,/],
] as const) {
  check(
    `${name} manda las cajas que enseña (seenBoxCount)`,
    re.test(src),
    "Sin él, la ruta trata la petición como de una pestaña de antes del tope de 8 y la rechaza en las subs de 7-8 cajas.",
  );
}
check(
  "planBoxFields: hasta 8, `boxCount` y `seenBoxCount` como siempre; con más de 8, nada sin número y la señal con él",
  /if \(!exceedsMaxBoxes\(sub\)\) return \{ boxCount: chosen \?\? sub\.boxCount, seenBoxCount: sub\.boxCount \};/.test(mixSrc) &&
    /if \(chosen === null\) return \{\};/.test(mixSrc) &&
    /return \{ boxCount: chosen, seenBoxCount: sub\.boxCount, seenTotalBoxes: sub\.totalBoxes \};/.test(mixSrc),
  "Mandar `boxCount` 8 con el total real cuando el cliente no ha elegido número sería bajarle de 12 a 8 al cambiar solo la frecuencia.",
);
for (const [name, src, re] of [
  // PlanOverlay admite cajas preseleccionadas («Llevarme 2» del banner de la botella, 2-dic-2026),
  // pero con más de 8 la primera rama sigue siendo null.
  ["PlanOverlay", planOverlay, /useState<number \| null>\(\s*overMax\s*\?\s*null\s*:/],
  ["SkipOverlay", skip, /useState<number \| null>\(overMax \? null : subscription\.boxCount\)/],
] as const) {
  check(
    `${name}: con más de 8 cajas sale sin ningún número marcado`,
    re.test(src),
    "Con el recorte (8) marcado de partida, cambiar solo la frecuencia parecería elegir 8.",
  );
}
check(
  "las pantallas cuentan la bajada contra las cajas REALES (12 → 8 es cambio)",
  /const boxesChanged = boxCount !== null && boxCount !== currentBoxes;/.test(planOverlay) &&
    /const boxesChanged = offerBoxes !== null && offerBoxes !== subscription\.totalBoxes;/.test(skip) &&
    /disabled=\{busy \|\| offerBoxes === realBoxes\}/.test(cancel) &&
    /n < realBoxes &&/.test(cancel),
  "Contra el `boxCount` recortado, elegir 8 en una sub de 12 sale como «sin cambio»: el botón no se activa y «menos cajas» deja fuera el 8.",
);
check(
  "las opciones de cajas de la pantalla salen de MAX_BOXES",
  /BOX_OPTIONS: readonly number\[\] = Array\.from\(\{ length: MAX_BOXES \}/.test(planOptions),
  "Una lista escrita a mano se desincroniza del tope que valida la ruta.",
);
check(
  "PlanOverlay pinta las 8 opciones en dos filas de 4",
  /grid grid-cols-4 gap-2[\s\S]{0,80}?BOX_OPTIONS\.map/.test(planOverlay),
  "En una fila de 8 los botones no caben cómodos en el móvil.",
);
check(
  "el tachado de la tabla de precios tiene la forma de la escalera (⌊n/4⌋ packs + sueltas)",
  /const packs = Math\.floor\(boxes \/ PACK4_BOXES\);/.test(pricingCore) &&
    /packs \* snapshot\.pack4CompareCents \+ \(boxes - packs \* PACK4_BOXES\) \* snapshot\.oneBoxCompareCents/.test(pricingCore),
  "Con pack + (n − 4) cajas, 8 cajas tacharían pack + 4 cajas en vez de dos packs.",
);

console.log(failed ? `\n${failed} FALLO(S)\n` : "\nTodo bien.\n");
process.exit(failed ? 1 : 0);
