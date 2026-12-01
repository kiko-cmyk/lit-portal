/**
 * Aviso «Con 2 cajas o más, tu próximo envío lleva botella de regalo» (1-dic-2026).
 *
 *   npx tsx scripts/test-bottle-upsell.ts
 *
 * La regla de lib/bottle-upsell.ts (solo suscripciones nuevas de 1 caja, sin botella dada ni
 * prometida) y guardas de código de que /api/customer, el Hub y Cuenta la usan.
 */
import { readFileSync } from "node:fs";
import {
  BOTTLE_UPSELL_FROM,
  bottleStillAvailable,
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
  "alta justo en el corte (2-dic 00:00 Madrid), 1 caja: aviso",
  showsBottleUpsell(sub(1, "2026-12-02T00:00:00+01:00"), true) === true,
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
check(
  "la tarjeta «Cambiar plan» del Hub lo dice",
  hub.includes("Con 2 cajas o más, tu próximo envío lleva botella de regalo"),
  "my-lit/page.tsx: texto de la tarjeta Cambiar plan",
);
const account = read("src/app/[locale]/account/page.tsx");
check(
  "Cuenta también se lo pasa a la pantalla del plan",
  /bottleUpsell=\{showsBottleUpsell\(subscription,\s*customer\?\.bottleAvailable\)\}/.test(account),
  "account/page.tsx: <PlanOverlay bottleUpsell={showsBottleUpsell(subscription, customer?.bottleAvailable)}",
);
const overlay = read("src/components/PlanOverlay.tsx");
check(
  "la pantalla del plan lo enseña y ofrece pasar a 2",
  overlay.includes("Con 2 cajas o más, tu próximo envío lleva botella de regalo.") && /setBoxCount\(2\)/.test(overlay),
  "PlanOverlay.tsx: aviso y botón «Llevarme 2»",
);

if (failed) {
  console.error(`\n${failed} fallo(s)`);
  process.exit(1);
}
console.log("\nbottle-upsell OK");
