/**
 * Aviso «Con 2 cajas o más, tu próximo envío lleva botella de regalo» (1-dic-2026).
 *
 *   npx tsx scripts/test-bottle-upsell.ts
 *
 * APAGADO desde el 24-dic-2026: con BOTTLE_UPSELL_ON a false nadie ve el aviso, ni en el portal ni en el
 * email. Los casos que darían true comparan con el interruptor, así que valen igual si se vuelve a encender.
 *
 * La regla de lib/bottle-upsell.ts (solo suscripciones nuevas de 1 caja, sin botella dada ni
 * prometida) y guardas de código de que /api/customer, el Hub y Cuenta la usan.
 */
import { readFileSync } from "node:fs";
import {
  BOTTLE_UPSELL_FROM,
  BOTTLE_UPSELL_ON,
  bottleStillAvailable,
  bottleUpsellBySub,
  bottleUpsellPreview,
  showsBottleUpsell,
} from "../src/lib/bottle-upsell";

let failed = 0;
function check(name: string, cond: boolean, hint: string) {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.error(`✗ ${name}\n    ${hint}`);
    failed++;
  }
}
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ── Etiquetas del cliente ─────────────────────────────────────────────────────
check("sin etiquetas: puede llevarse la botella", bottleStillAvailable([]) === true, "[] → true");
check("sin dato de etiquetas: también", bottleStillAvailable(undefined) === true, "undefined → true");
check("otras etiquetas no cuentan", bottleStillAvailable(["B2B-no", "vip"]) === true, "sin botella-* → true");
for (const tag of ["botella-dada", "botella-pendiente", "botella-en-espera"]) {
  check(`${tag}: ya dada o prometida`, bottleStillAvailable(["vip", tag]) === false, `${tag} → false`);
}
check(
  "las etiquetas se comparan sin mayúsculas ni espacios",
  bottleStillAvailable([" Botella-Dada "]) === false,
  "« Botella-Dada » tiene que contar como botella-dada",
);

// ── Suscripción ───────────────────────────────────────────────────────────────
const sub = (boxCount: number, createdAt: string) => ({ boxCount, createdAt });
check("el corte es el de los descuentos de la botella", BOTTLE_UPSELL_FROM === "2026-12-01T23:00:00Z", BOTTLE_UPSELL_FROM);
check(
  "alta justo en el corte (2-dic 00:00 Madrid), 1 caja: aviso solo con el interruptor encendido",
  showsBottleUpsell(sub(1, "2026-12-02T00:00:00+01:00"), true) === BOTTLE_UPSELL_ON,
  "las suscripciones desde el corte con 1 caja tienen que verlo",
);
check(
  "alta un segundo antes del corte: sin aviso (se le prometió la botella)",
  showsBottleUpsell(sub(1, "2026-12-01T23:59:59+01:00"), true) === false,
  "una suscripción de antes del 2-dic recibe la botella en su renovación aunque tenga 1 caja",
);
check("2 cajas: sin aviso", showsBottleUpsell(sub(2, "2026-12-05T10:00:00+01:00"), true) === false, "solo con 1 caja");
check(
  "cliente con la botella dada o prometida: sin aviso",
  showsBottleUpsell(sub(1, "2026-12-05T10:00:00+01:00"), false) === false,
  "bottleAvailable false → false",
);
check(
  "perfil sin cargar: sin aviso",
  showsBottleUpsell(sub(1, "2026-12-05T10:00:00+01:00"), undefined) === false,
  "bottleAvailable undefined → false (lado seguro)",
);
check("sin fecha de alta: sin aviso", showsBottleUpsell(sub(1, ""), true) === false, "createdAt vacío → false");
check("sin suscripción: sin aviso", showsBottleUpsell(null, true) === false, "null → false");

// ── Guardas de código ─────────────────────────────────────────────────────────
const customerRoute = read("src/app/api/customer/route.ts");
check(
  "/api/customer manda bottleAvailable con las etiquetas, nunca a un B2B",
  /bottleAvailable:\s*!isB2B\s*&&\s*bottleStillAvailable\(c\.tags\)/.test(customerRoute),
  "src/app/api/customer/route.ts tiene que devolver bottleAvailable: !isB2B && bottleStillAvailable(c.tags)",
);
const hub = read("src/app/[locale]/my-lit/page.tsx");
check(
  "el Hub calcula el aviso con la suscripción y el perfil",
  /showsBottleUpsell\(sub,\s*customer\?\.bottleAvailable\)/.test(hub),
  "my-lit/page.tsx: showsBottleUpsell(sub, customer?.bottleAvailable)",
);
check("el Hub se lo pasa a la pantalla del plan", /bottleUpsell=\{bottleUpsell\}/.test(hub), "my-lit/page.tsx: <PlanOverlay bottleUpsell={bottleUpsell}");
// Banner bajo el hero (Juan, 2-dic-2026): el aviso va ahí y la tarjeta «Cambiar plan» ya no lo repite.
const banner = read("src/components/BottleUpsellBanner.tsx");
check(
  "el banner dice lo de la botella y ofrece pasar a 2",
  banner.includes("Si cambias tu plan a 2 cajas o más, tu próximo envío llevará botella de regalo.") &&
    banner.includes('es: "botella LIT"') &&
    banner.includes('es: "gratis?"') &&
    banner.includes('es="Cambiar plan a 2 cajas"') &&
    banner.includes('es: "28,90€"') &&
    banner.includes('es: "0€"') &&
    /<s\b/.test(banner) &&
    ["Tapa de asa", "Acero inoxidable", "600 ml", "Se mantiene fría toda la sesión"].every((f) => banner.includes(`es: "${f}"`)),
  "BottleUpsellBanner.tsx: «¿Quieres la botella LIT gratis?», 28,90€ tachado y 0€, el texto, las 4 características y el botón «Cambiar plan a 2 cajas» (Juan, 2-dic-2026)",
);
// Unidad con el de referidos (Juan, 2-dic-2026): el mismo negro, el mismo crema y la misma sombra.
const referral = read("src/components/ReferralCard.tsx");
check(
  "el banner de la botella lleva los colores y la sombra del de referidos",
  ["bg-[#16130C]", "text-[#F2EEE1]", "0 26px 54px -22px rgba(30,24,12,0.5)"].every((c) => banner.includes(c) && referral.includes(c)),
  "BottleUpsellBanner.tsx y ReferralCard.tsx: bg-[#16130C], text-[#F2EEE1] y la misma sombra",
);
check(
  "el Hub enseña el banner justo bajo el hero, solo con el aviso y con el plan tocable",
  /chargeTotalCents=\{sub\.chargeTotalCents\}\s*\/>\s*\{\/\*[^*]*\*\/\}\s*\{bottleUpsell && !sub\.withinCutoff && !sub\.pendingChange && \(\s*<BottleUpsellBanner/.test(hub),
  "my-lit/page.tsx: {bottleUpsell && !sub.withinCutoff && !sub.pendingChange && <BottleUpsellBanner …/>} tras <NextBoxHero>",
);
check(
  "«Llevarme 2» abre «Tu plan» con 2 cajas marcadas",
  /setPlanInitialBoxes\(2\);\s*setShowPlan\(true\);/.test(hub) && /initialBoxCount=\{planInitialBoxes\}/.test(hub),
  "my-lit/page.tsx: onTake → setPlanInitialBoxes(2) + setShowPlan(true); <PlanOverlay initialBoxCount={planInitialBoxes}",
);
check(
  "la tarjeta «Cambiar plan» ya no lo repite",
  !hub.includes("Con 2 cajas o más, tu próximo envío lleva botella de regalo"),
  "my-lit/page.tsx: el texto de la botella solo en el banner",
);

// Vista previa para el equipo: `?botella=1` y cuenta @litsalt.com.
check("vista previa: equipo con ?botella=1, solo encendido", bottleUpsellPreview("juan@litsalt.com", "?botella=1") === BOTTLE_UPSELL_ON, "@litsalt.com + botella=1 → el interruptor");
check("vista previa: mayúsculas y espacios", bottleUpsellPreview(" Juan@LitSalt.com ", "?action=plan&botella=1") === BOTTLE_UPSELL_ON, "se compara sin mayúsculas");
check("vista previa: sin el parámetro, nada", bottleUpsellPreview("juan@litsalt.com", "") === false, "sin botella=1 → false");
check("vista previa: un cliente con el parámetro, nada", bottleUpsellPreview("cliente@gmail.com", "?botella=1") === false, "fuera del equipo → false");
check("vista previa: un dominio que solo lo parece, nada", bottleUpsellPreview("x@litsalt.com.evil.io", "?botella=1") === false, "tiene que acabar en @litsalt.com");
check("vista previa: sin perfil, nada", bottleUpsellPreview(undefined, "?botella=1") === false, "undefined → false");
const account = read("src/app/[locale]/account/page.tsx");
check(
  "Cuenta también se lo pasa a la pantalla del plan",
  /bottleUpsell=\{showsBottleUpsell\(subscription,\s*customer\?\.bottleAvailable\)\}/.test(account),
  "account/page.tsx: <PlanOverlay bottleUpsell={showsBottleUpsell(subscription, customer?.bottleAvailable)}",
);
const overlay = read("src/components/PlanOverlay.tsx");
check(
  "la pantalla del plan acepta las cajas preseleccionadas, solo si son una opción",
  /initialBoxCount !== undefined && BOX_OPTIONS\.includes\(initialBoxCount\)/.test(overlay),
  "PlanOverlay.tsx: initialBoxCount validado contra BOX_OPTIONS",
);
check(
  "la pantalla del plan lo enseña y ofrece pasar a 2",
  overlay.includes("Con 2 cajas o más, tu próximo envío lleva botella de regalo.") && /setBoxCount\(2\)/.test(overlay),
  "PlanOverlay.tsx: aviso y botón «Llevarme 2»",
);

// ── Aviso de 48 h: bottleUpsell por suscripción (1-dic-2026, aviso de Kiko) ───
check("el interruptor del aviso está apagado (Juan, 24-dic-2026)", BOTTLE_UPSELL_ON === false, "BOTTLE_UPSELL_ON a false: la oferta de la botella terminó; no encender sin OK de Juan y sin stock");
const bottleSrc = read("src/lib/bottle-upsell.ts");
check(
  "el interruptor apaga portal y email a la vez",
  /if \(!BOTTLE_UPSELL_ON\) return false;/.test(bottleSrc),
  "showsBottleUpsell tiene que devolver false con BOTTLE_UPSELL_ON a false",
);
const reminder = read("src/lib/renewal-reminder.ts");
check(
  "el evento lleva bottleUpsell cuando el bucket lo pide",
  /cfg\.withBottleUpsell \? \{ bottleUpsell: bottleUpsellBySeal\?\.get\(c\.sealId\) === true \}/.test(reminder),
  "renewal-reminder.ts: eventProps con bottleUpsell",
);
check(
  "solo el aviso de 48 h lo pide",
  /withBottleUpsell: true/.test(read("src/app/api/cron/renewal-reminder/route.ts")) &&
    !/withBottleUpsell/.test(read("src/app/api/cron/renewal-reminder-7d/route.ts")),
  "renewal-reminder/route.ts con withBottleUpsell: true; renewal-reminder-7d sin él",
);

async function main() {
  const NEW = "2026-12-05T10:00:00+01:00";
  const OLD = "2026-11-20T10:00:00+01:00";
  const asked: string[] = [];
  const tags: Record<string, string[]> = {
    c1: [],
    c2: ["botella-en-espera"],
    c3: ["botella-dada"],
    c4: ["vip"],
  };
  const tagsOf = async (id: string) => {
    asked.push(id);
    if (id === "boom") throw new Error("Shopify caído");
    return tags[id] ?? [];
  };
  const r = await bottleUpsellBySub(
    [
      { sealId: "s1", boxCount: 1, createdAt: NEW, customerId: "c1" },
      { sealId: "s2", boxCount: 1, createdAt: NEW, customerId: "c2" },
      { sealId: "s3", boxCount: 1, createdAt: NEW, customerId: "c3" },
      { sealId: "s4", boxCount: 1, createdAt: OLD, customerId: "c4" },
      { sealId: "s5", boxCount: 2, createdAt: NEW, customerId: "c4" },
      { sealId: "s6", boxCount: 1, createdAt: NEW, customerId: null },
      { sealId: "s7", boxCount: 1, createdAt: NEW, customerId: "boom" },
    ],
    tagsOf,
  );
  check("alta nueva de 1 caja sin etiquetas: bloque solo encendido", r.get("s1") === BOTTLE_UPSELL_ON, "s1 → el interruptor");
  check("botella-en-espera: sin bloque (ya la tiene prometida)", r.get("s2") === false, "s2 → false");
  check("botella-dada: sin bloque", r.get("s3") === false, "s3 → false");
  check("suscripción de antes del corte: sin bloque", r.get("s4") === false, "s4 → false");
  check("2 cajas: sin bloque", r.get("s5") === false, "s5 → false");
  check("sin cliente de Shopify: sin bloque", r.get("s6") === false, "s6 → false");
  check("si Shopify falla: sin bloque, sin romper", r.get("s7") === false, "s7 → false");
  check(
    "solo se pregunta a Shopify por las que podrían llevarlo",
    asked.join(",") === (BOTTLE_UPSELL_ON ? "c1,c2,c3,boom" : ""),
    `preguntadas: ${asked.join(",")} (ni la de antes del corte ni la de 2 cajas; apagado, ninguna)`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .then(() => {
    if (failed) {
      console.error(`\n${failed} fallo(s)`);
      process.exit(1);
    }
    console.log("\nbottle-upsell OK");
  });
