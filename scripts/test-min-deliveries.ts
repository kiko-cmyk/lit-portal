/**
 * `min_deliveries` del evento confirmation_sent (permanencia de 2 entregas, 1-dic-2026).
 *
 *   npx tsx scripts/test-min-deliveries.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orderMinDeliveries, type OrderLine } from "../src/lib/order-lines";
import { BOX_COUNT_BY_VARIANT, PACK4_BY_VARIANT } from "../src/lib/seal-plans";

let failed = 0;
function check(name: string, cond: boolean, hint = "") {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.error(`✗ ${name}${hint ? `\n    ${hint}` : ""}`);
    failed++;
  }
}

const packVid = Number(Object.keys(PACK4_BY_VARIANT)[0]);
const boxVid = Number(Object.keys(BOX_COUNT_BY_VARIANT).find((v) => !PACK4_BY_VARIANT[v] && BOX_COUNT_BY_VARIANT[v] === 1));
const plan = { selling_plan: { id: "691259834717", name: "Suscripción cada 45 días" } };
const box: OrderLine = { title: "LIT Daily Hydration", quantity: 1, variant_id: boxVid, selling_plan_allocation: plan };
const pack: OrderLine = { title: "Pack Ahorro", quantity: 1, variant_id: packVid, selling_plan_allocation: plan };
const boxOneTime: OrderLine = { title: "LIT Daily Hydration - Compra única", quantity: 1, variant_id: boxVid };
const bottle: OrderLine = { title: "Botella", quantity: 1, variant_id: 1 };
const after = "2026-12-01T10:15:00+01:00";

check("hay variantes de caja y de pack para probar", Number.isFinite(packVid) && Number.isFinite(boxVid));
check("1 caja con plan desde el 1-dic → 2", orderMinDeliveries({ createdAt: after, sourceName: "web", lines: [box, bottle] }) === 2);
check("justo a las 00:00 de Madrid → 2", orderMinDeliveries({ createdAt: "2026-12-01T00:00:00+01:00", sourceName: "web", lines: [box] }) === 2);
check("un segundo antes → null", orderMinDeliveries({ createdAt: "2026-11-30T23:59:59+01:00", sourceName: "web", lines: [box] }) === null);
check("Pack Ahorro con plan → null", orderMinDeliveries({ createdAt: after, sourceName: "web", lines: [pack, bottle] }) === null);
check("pack y caja con plan en el mismo pedido → 2", orderMinDeliveries({ createdAt: after, sourceName: "web", lines: [pack, box] }) === 2);
check("compra única → null", orderMinDeliveries({ createdAt: after, sourceName: "web", lines: [boxOneTime] }) === null);
check("renovación de Seal → null", orderMinDeliveries({ createdAt: after, sourceName: "subscription_contract_checkout_one", lines: [box] }) === null);
check("sin created_at, ahora después del corte → 2", orderMinDeliveries({ sourceName: "web", lines: [box], now: Date.parse(after) }) === 2);
check("sin created_at, ahora antes del corte → null", orderMinDeliveries({ sourceName: "web", lines: [box], now: Date.parse("2026-11-30T12:00:00Z") }) === null);

const route = readFileSync(join(__dirname, "..", "src/app/api/webhooks/shopify/route.ts"), "utf8");
check("el evento confirmation_sent lleva min_deliveries", /min_deliveries: orderMinDeliveries\(/.test(route));

console.log(failed ? `\n${failed} FALLO(S)\n` : "\nTodo bien\n");
process.exit(failed ? 1 : 0);
