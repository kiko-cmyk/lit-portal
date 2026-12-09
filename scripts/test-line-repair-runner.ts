/**
 * `processRepairIntent` ante una sub que la intención no explica («ajena»), ejecutado de
 * verdad con Seal, Supabase y Slack falsos. Sin framework (el repo no tiene ninguno).
 *
 *   npx tsx scripts/test-line-repair-runner.ts
 *
 * LIT-883 (9-dic-2026). La 17085762, 3-nov: el `after()` de la ruta de plan leyó la sub
 * 3 s después de que Seal apuntara la retirada del pack viejo, todavía lo vio con un item id
 * que no era el de la foto, cerró la red como `failed` y avisó `mix_repair_stale_boxes`. La
 * sub acabó exactamente como se pidió. Lo que se prueba:
 *   - desde el `after()`, lo ajeno se deja al cron: ni se cierra la fila ni se avisa;
 *   - desde el cron, lo ajeno se sigue cerrando y avisando, que es lo que protege de pisar
 *     un cambio de soporte o del admin de Seal.
 */

import type { SubscriptionLine, TargetLine } from "../src/lib/mix";
import type { SealItem, SealSubscription } from "../src/lib/seal";

let failed = 0;
function check(name: string, cond: boolean, detail?: string) {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.error(`✗ ${name}${detail ? `\n    ${detail}` : ""}`);
    failed++;
  }
}

// El cliente de Supabase lee la URL y la clave al cargar el módulo: van antes del import.
process.env.SUPABASE_URL = "https://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.SLACK_ALERTS_WEBHOOK_URL = "https://hooks.slack.test/x";

const SUB = 17085762;
const CREATED_AT = new Date(Date.now() - 2_000).toISOString();
const PACK4_1L2W1P = "65753050775901"; // lo que tenía
const PACK4_1L2W1R = "67811578839430"; // lo que pidió

interface Call {
  url: string;
  method: string;
  body: string;
}
const calls: Call[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  calls.push({ url, method, body: typeof init?.body === "string" ? init.body : "" });
  if (url.startsWith("https://hooks.slack.test")) return new Response("ok", { status: 200 });
  // `close()` pide la fila de vuelta (`select=created_at`) para saber si era la que se leyó.
  if (method === "PATCH" && url.includes("select=")) {
    return new Response(JSON.stringify([{ created_at: CREATED_AT }]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (method === "POST") return new Response(null, { status: 201 });
  return new Response(null, { status: 204 });
}) as typeof fetch;

const snapshot: SubscriptionLine[] = [
  {
    itemId: 34000001,
    productId: "1",
    variantId: PACK4_1L2W1P,
    flavor: "salty-watermelon",
    boxes: 4,
    quantity: 1,
    unitPrice: "85.05",
    sellingPlanId: "1",
  },
];
const desired: TargetLine[] = [
  {
    productId: "1",
    variantId: PACK4_1L2W1R,
    flavor: "salty-watermelon",
    quantity: 1,
    unitPriceCents: 8505,
    boxes: 4,
    sku: "PACK4-1L2W1R",
    sealAdd: { title: "LIT Hydration Pack: 4 Cajas", sku: "PACK4-1L2W1R", taxable: true, requiresShipping: true },
  },
];

const item = (id: number, variantId: string): SealItem =>
  ({ id, product_id: "1", variant_id: variantId, quantity: 1, price: "85.05", is_one_time_item: 0, selling_plan_id: "1" }) as SealItem;

// Lo que leyó el `after()` el 3-nov: el pack viejo con otro item id, y el nuevo.
const midApply = {
  id: SUB,
  status: "ACTIVE",
  delivery_interval: "6 months",
  items: [item(34600216, PACK4_1L2W1P), item(34600300, PACK4_1L2W1R)],
  billing_attempts: [],
} as unknown as SealSubscription;

async function main() {
  const { seal } = await import("../src/lib/seal");
  const { processRepairIntent } = await import("../src/lib/line-repair-runner");
  seal.getSubscriptionById = async () => midApply;

  const intent = () => ({
    customer_id: "27000000000001",
    seal_subscription_id: String(SUB),
    desired,
    snapshot,
    attempts: 0,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });
  const slack = () => calls.filter((c) => c.url.startsWith("https://hooks.slack.test"));
  const patches = () => calls.filter((c) => c.method === "PATCH");

  console.log("\n── desde el after() de la ruta ──\n");
  calls.length = 0;
  const fromAfter = await processRepairIntent(intent(), {
    allowAdds: false,
    ignoreBusy: true,
    source: "plan-route-after",
  });
  check("lo ajeno se deja al cron", fromAfter === "deferred", `outcome ${fromAfter}`);
  check("no avisa a #server-errors", slack().length === 0, slack().map((c) => c.body).join(" | "));
  check(
    "no cierra la fila: solo suma un intento con el motivo",
    patches().length === 1 &&
      !patches()[0].body.includes('"status"') &&
      patches()[0].body.includes('"attempts":1') &&
      patches()[0].body.includes("decide el cron"),
    patches().map((c) => c.body).join(" | "),
  );
  check("no apunta nada en el ledger", !calls.some((c) => c.method === "POST"));

  console.log("\n── desde el cron ──\n");
  calls.length = 0;
  const fromCron = await processRepairIntent(intent(), { allowAdds: true, source: "mix-repair-drain" });
  check("lo ajeno se cierra como fallido", fromCron === "failed", `outcome ${fromCron}`);
  check(
    "y avisa, con la línea que no explica",
    slack().length === 1 &&
      slack()[0].body.includes(`mix_repair_stale_boxes:${SUB}`) &&
      slack()[0].body.includes("34600216"),
    slack().map((c) => c.body).join(" | "),
  );
  check(
    "la fila queda failed",
    patches().some((c) => c.body.includes('"status":"failed"')),
    patches().map((c) => c.body).join(" | "),
  );
  check("y el ledger lo apunta", calls.some((c) => c.method === "POST" && c.body.includes("repair_failed")));
}

main()
  .catch((e) => {
    console.error(e);
    failed++;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
    console.log(failed ? `\n${failed} FALLO(S)\n` : "\nTodo bien.\n");
    process.exit(failed ? 1 : 0);
  });
