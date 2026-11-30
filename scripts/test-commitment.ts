/**
 * Permanencia de 2 entregas (30-nov-2026).
 *
 *   npx tsx scripts/test-commitment.ts
 *
 * La regla pura de lib/commitment.ts con los casos que decidieron Juan y Kiko (antes del 1-dic,
 * Pack Ahorro, 1/2/3 cajas, 2.ª entrega cobrada por el calendario o por Adelantar, intento con
 * error, pausa, baja ya programada en Seal) y guardas de código: que la ruta de saltar y la de
 * baja la miran en el servidor, que la baja aplazada no toca sesiones ni Drops al pedirse, que el
 * webhook y el cron la cierran, y que las pantallas lo enseñan.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let failed = 0;
function check(name: string, cond: boolean, hint: string) {
  if (cond) console.log(`✓ ${name}`);
  else {
    console.error(`✗ ${name}\n    ${hint}`);
    failed++;
  }
}
const code = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");
const read = (p: string) => code(readFileSync(join(__dirname, "..", p), "utf8"));

type Attempt = { date: string; completed_at?: string; status?: string; skipped_on?: string };
const sub = (opts: {
  orderPlaced: string;
  status?: string;
  attempts?: Attempt[];
  cancellationScheduledFor?: string;
}) =>
  ({
    order_placed: opts.orderPlaced,
    status: opts.status ?? "ACTIVE",
    cancellation_scheduled_for: opts.cancellationScheduledFor ?? "",
    billing_attempts: (opts.attempts ?? []).map((a, i) => ({
      id: i + 1,
      date: a.date,
      status: a.status ?? (a.completed_at ? "completed" : ""),
      order_id: "",
      error_code: "",
      error_message: "",
      triggered_manually: "",
      customer_authentication_challenge_url: "",
      completed_at: a.completed_at ?? "",
      ...(a.skipped_on ? { skipped_on: a.skipped_on } : {}),
    })),
  }) as unknown as Parameters<typeof import("../src/lib/commitment").commitmentFor>[0];

async function main() {
  const c = await import("../src/lib/commitment");

  console.log("\n── cuándo empieza ──\n");
  check(
    "el corte es el 1-dic-2026 00:00 de Madrid",
    c.COMMITMENT_FROM_ISO === "2026-11-30T23:00:00Z",
    `COMMITMENT_FROM_ISO = ${c.COMMITMENT_FROM_ISO}`,
  );
  check(
    "comprada el 30-nov a las 23:59 de Madrid: sin permanencia",
    !c.createdUnderCommitment("2026-11-30T23:59:59+01:00"),
    "una compra del último minuto del 2x1 no entra",
  );
  check(
    "comprada el 1-dic a las 00:00 de Madrid: con permanencia",
    c.createdUnderCommitment("2026-12-01T00:00:00+01:00"),
    "el corte es inclusivo",
  );
  check("fecha ilegible: sin permanencia", !c.createdUnderCommitment("nope"), "nunca se inventa una permanencia");

  const pending = [
    { date: "2027-01-14T10:00:00+00:00" },
    { date: "2027-02-28T10:00:00+00:00" },
  ];

  console.log("\n── a quién se aplica ──\n");
  const nueva = sub({ orderPlaced: "2026-12-01T10:15:00+01:00", attempts: pending });
  const r1 = c.commitmentFor(nueva, false);
  check("1 caja comprada el 1-dic, sin renovaciones: en permanencia", !!r1, JSON.stringify(r1));
  check(
    "la 2.ª entrega es el primer cobro pendiente",
    r1?.secondDeliveryDate === "2027-01-14T10:00:00+00:00",
    `secondDeliveryDate = ${r1?.secondDeliveryDate}`,
  );
  check("son 2 entregas", r1?.deliveries === 2, `deliveries = ${r1?.deliveries}`);
  check("sin baja pedida, cancelRequestedAt null", r1?.cancelRequestedAt === null, String(r1?.cancelRequestedAt));
  check(
    "con la baja pedida, la lleva",
    c.commitmentFor(nueva, false, "2026-12-02T09:00:00.000Z")?.cancelRequestedAt === "2026-12-02T09:00:00.000Z",
    "la pantalla necesita saber que ya la pidió",
  );
  check("Pack Ahorro en el primer pedido: sin permanencia", c.commitmentFor(nueva, true) === null, "el pack no lleva");
  check(
    "comprada antes del 1-dic: nunca",
    c.commitmentFor(sub({ orderPlaced: "2026-11-30T11:09:26+01:00", attempts: pending }), false) === null,
    "las subs de antes siguen sin permanencia",
  );
  check(
    "comprada hace meses: nunca, aunque no haya renovado",
    c.commitmentFor(sub({ orderPlaced: "2026-06-01T10:00:00+02:00", attempts: pending }), false) === null,
    "",
  );

  console.log("\n── cuándo termina ──\n");
  const renovada = sub({
    orderPlaced: "2026-12-01T10:15:00+01:00",
    attempts: [{ date: "2027-01-14T10:00:00+00:00", completed_at: "2027-01-14T10:00:31+00:00" }, ...pending.slice(1)],
  });
  check("2.ª entrega cobrada por el calendario: se acabó", c.commitmentFor(renovada, false) === null, "");
  const adelantada = sub({
    orderPlaced: "2026-12-01T10:15:00+01:00",
    attempts: [{ date: "2026-12-20T09:12:00+00:00", completed_at: "2026-12-20T09:12:04+00:00" }, ...pending],
  });
  check("2.ª entrega cobrada con Adelantar: se acabó", c.commitmentFor(adelantada, false) === null, "");
  const fallida = sub({
    orderPlaced: "2026-12-01T10:15:00+01:00",
    attempts: [{ date: "2027-01-14T10:00:00+00:00", status: "error" }, ...pending.slice(1)],
  });
  check(
    "un cobro con error NO cuenta como 2.ª entrega",
    !!c.commitmentFor(fallida, false),
    "Seal reintenta: la permanencia sigue hasta que entre",
  );
  check(
    "status completed sin completed_at no cuenta",
    !c.isCompletedCharge({ status: "completed" as never, completed_at: "" }),
    "",
  );
  check(
    "completed_at con status error no cuenta",
    !c.isCompletedCharge({ status: "error" as never, completed_at: "2027-01-14T10:00:00+00:00" }),
    "",
  );
  const saltada = sub({
    orderPlaced: "2026-12-01T10:15:00+01:00",
    attempts: [{ date: "2027-01-14T10:00:00+00:00", skipped_on: "2026-12-02 10:00:00" }, ...pending.slice(1)],
  });
  const rs = c.commitmentFor(saltada, false);
  check(
    "un salto (de soporte) no es una entrega: sigue, con la 2.ª en el siguiente cobro",
    rs?.secondDeliveryDate === "2027-02-28T10:00:00+00:00",
    JSON.stringify(rs),
  );

  console.log("\n── estados ──\n");
  check(
    "en pausa (solo la pausa soporte): sin permanencia en el portal",
    c.commitmentFor(sub({ orderPlaced: "2026-12-01T10:15:00+01:00", status: "PAUSED", attempts: pending }), false) === null,
    "",
  );
  check(
    "cancelada: sin permanencia",
    c.commitmentFor(sub({ orderPlaced: "2026-12-01T10:15:00+01:00", status: "CANCELLED", attempts: pending }), false) === null,
    "",
  );
  check(
    "con una baja ya programada en Seal: no se aplaza otra vez",
    c.commitmentFor(
      sub({ orderPlaced: "2026-12-01T10:15:00+01:00", attempts: pending, cancellationScheduledFor: "2027-01-20" }),
      false,
    ) === null,
    "",
  );
  check(
    "sin cobros programados: en permanencia, sin fecha",
    c.commitmentFor(sub({ orderPlaced: "2026-12-01T10:15:00+01:00", attempts: [] }), false)?.secondDeliveryDate === null,
    "",
  );

  console.log("\n── qué es el Pack Ahorro ──\n");
  check("por producto (id)", c.isPackLine({ productId: "16386839445853" }), "");
  check("por producto (gid)", c.isPackLine({ productId: "gid://shopify/Product/16386839445853" }), "");
  check("por SKU", c.isPackLine({ sku: "PACK4-1L1W1P1R" }), "");
  check("1 caja de limón no", !c.isPackLine({ productId: "16008517550429", sku: "SL30" }), "");
  check("3 cajas de limón no (son cajas sueltas)", !c.isPackLine({ productId: "16008517550429", sku: "SL90" }), "");
  check("4 cajas de un sabor tampoco (no es el Pack Ahorro)", !c.isPackLine({ sku: "SL120" }), "");

  console.log("\n── guardas de código ──\n");
  const skip = read("src/app/api/subscription/skip/route.ts");
  check(
    "saltar: la ruta lo mira en el servidor y responde commitment_active",
    /resolveCommitment\(sub, \{ strict: true \}\)/.test(skip) && /"commitment_active"/.test(skip),
    "la API tiene que bloquear aunque la pantalla no lo haga",
  );
  check(
    "saltar: se mira ANTES de la simulación",
    skip.indexOf("resolveCommitment(sub, { strict: true })") < skip.indexOf("if (dryRun)"),
    "el dry-run tiene que decir lo mismo que la escritura",
  );
  const cancel = read("src/app/api/subscription/cancel/route.ts");
  check(
    "baja: en permanencia se programa en vez de cancelar",
    cancel.indexOf("scheduleCancellation(") > 0 && cancel.indexOf("scheduleCancellation(") < cancel.indexOf("commitCancellation("),
    "el aplazamiento va antes del cierre",
  );
  const sched = read("src/lib/scheduled-cancel.ts");
  const scheduleFn = sched.slice(sched.indexOf("export async function scheduleCancellation"), sched.indexOf("export async function withdrawScheduledCancellation"));
  check(
    "pedir la baja aplazada no toca Seal, sesiones, Drops ni caché",
    !/seal\.|auth_sessions|awardDrops|from\("subscriptions"\)/.test(scheduleFn),
    "eso es de cuando termina de verdad",
  );
  check(
    "pedir la baja aplazada no dispara subscription_cancelled",
    !/"subscription_cancelled"/.test(scheduleFn) && /"subscription_cancel_scheduled"/.test(scheduleFn),
    "sus flows dicen «Hemos parado tus envíos» y la 2.ª aún tiene que salir",
  );
  check(
    "el cierre espera a que se cobre la 2.ª entrega",
    /secondDeliveryCharged\(fresh\)/.test(sched),
    "",
  );
  check("el cierre reclama la fila de forma atómica", /\.eq\("status", "scheduled"\)[\s\S]*?\.select\("id"\)/.test(sched), "");
  const hook = read("src/app/api/webhooks/seal/route.ts");
  check(
    "webhook: billing_attempt.succeeded y subscription.updated la cierran",
    (hook.match(/runScheduledCancellationSafe\(sub\)/g) ?? []).length >= 2,
    "el updated cubre el Adelantar, que no manda billing_attempt/*",
  );
  const vercel = readFileSync(join(__dirname, "..", "vercel.json"), "utf8");
  check(
    "el cron diario de la red está en vercel.json, y diario (Hobby)",
    /"\/api\/cron\/scheduled-cancellations",\s*"schedule": "\d+ \d+ \* \* \*"/.test(vercel),
    "un cron sub-diario tumba el despliegue entero",
  );
  const skipOverlay = read("src/components/SkipOverlay.tsx");
  check("SkipOverlay explica la permanencia en vez de saltar", /commitment/.test(skipOverlay), "");
  const takeover = read("src/components/CancelTakeover.tsx");
  check(
    "CancelTakeover: no ofrece saltar en permanencia y sabe de la baja programada",
    /commitment/.test(takeover) && /scheduled/.test(takeover),
    "",
  );
  const notice = read("src/components/ScheduledEndNotice.tsx");
  check("«Mantener mi plan» llama a /cancel/keep", /\/api\/subscription\/cancel\/keep/.test(notice), "");
  const account = read("src/app/[locale]/account/page.tsx");
  const hub = read("src/app/[locale]/my-lit/page.tsx");
  check(
    "Cuenta y Hub enseñan la baja programada",
    /<ScheduledEndNotice/.test(account) && /<ScheduledEndNotice/.test(hub),
    "tras pedir la baja, la cuenta dice cuándo termina y deja mantener el plan",
  );
  check(
    "Cuenta y Hub: «Saltar» en gris (pulsable) durante la permanencia",
    /muted: !!subscription\.commitment/.test(account) && /muted=\{!!sub\.commitment\}/.test(hub),
    "",
  );
  const types = read("src/lib/types.ts");
  check("el tipo Subscription lleva commitment", /commitment\?: Commitment \| null/.test(types), "");

  // ───────────────────────── Arreglos del 30-nov (tarde) ─────────────────────────

  console.log("\n── el pedido de la compra, por sub ──\n");
  const L = (variantId: string, opts: { pack?: boolean; plan?: string | null; sku?: string } = {}) => ({
    variantId,
    productId: opts.pack ? "16386839445853" : "16008517550429",
    sku: opts.sku ?? (opts.pack ? "PACK4-1L1W1P1R" : "SL30"),
    withPlan: opts.plan !== null,
    sellingPlanId: opts.plan === null ? "" : opts.plan ?? "691259867485",
  });
  const order = (lines: ReturnType<typeof L>[], extra: { cancelledAt?: string; financialStatus?: string } = {}) => ({
    lines,
    cancelledAt: extra.cancelledAt ?? null,
    financialStatus: extra.financialStatus ?? "PAID",
  });
  const box = { variantIds: ["111"], sellingPlanIds: ["691259867485"] };
  check("1 caja pagada: permanencia", c.firstOrderVerdict(order([L("111")]), box) === "commitment", "");
  check(
    "pedido cancelado: sin permanencia",
    c.firstOrderVerdict(order([L("111")], { cancelledAt: "2026-12-02T10:00:00Z" }), box) === "cancelled",
    "",
  );
  check("reembolsado entero: sin permanencia", c.firstOrderVerdict(order([L("111")], { financialStatus: "REFUNDED" }), box) === "refunded", "");
  check("anulado: sin permanencia", c.firstOrderVerdict(order([L("111")], { financialStatus: "VOIDED" }), box) === "refunded", "");
  check(
    "reembolso parcial (una caja dañada): sigue la permanencia, hubo entrega",
    c.firstOrderVerdict(order([L("111")], { financialStatus: "PARTIALLY_REFUNDED" }), box) === "commitment",
    "",
  );
  check("sin pedido de origen (sub a mano) o pedido borrado: sin permanencia", c.firstOrderVerdict(null, box) === "no_order", "");
  check("pedido del Pack Ahorro: sin permanencia", c.firstOrderVerdict(order([L("999", { pack: true })]), { variantIds: ["999"], sellingPlanIds: [] }) === "pack", "");

  // Un pedido con el pack (cada 6 meses) y 1 caja (cada 45 días) crea DOS subs.
  const mixto = order([
    L("999", { pack: true, plan: "691259933021" }),
    L("111", { plan: "691259867485" }),
    L("555", { plan: null, sku: "SL30" }), // la caja de regalo del 2x1, sin plan
  ]);
  check(
    "pedido mixto, la sub del pack: sin permanencia",
    c.firstOrderVerdict(mixto, { variantIds: ["999"], sellingPlanIds: ["691259933021"] }) === "pack",
    "",
  );
  check(
    "pedido mixto, la sub de la caja: con permanencia",
    c.firstOrderVerdict(mixto, { variantIds: ["111"], sellingPlanIds: ["691259867485"] }) === "commitment",
    "cada sub mira solo sus líneas",
  );
  check(
    "pedido mixto, la caja se cambió de variante pero conserva su plan: con permanencia",
    c.firstOrderVerdict(mixto, { variantIds: ["222"], sellingPlanIds: ["691259867485"] }) === "commitment",
    "se cae al plan (cadencia) cuando la variante ya no coincide",
  );
  check(
    "pedido mixto y sub irreconocible: sin permanencia (a favor del cliente)",
    c.firstOrderVerdict(mixto, { variantIds: ["333"], sellingPlanIds: ["1"] }) === "ambiguous",
    "",
  );
  check(
    "1 caja que se pasó al pack después: sigue con permanencia",
    c.firstOrderVerdict(order([L("111")]), { variantIds: ["999"], sellingPlanIds: ["691259933021"] }) === "commitment",
    "el pedido solo tenía cajas sueltas: comprar 1 caja, pasarse al pack y darse de baja no la quita",
  );
  check(
    "las claves de la sub salen de sus líneas recurrentes",
    JSON.stringify(
      c.subLineKeys({
        items: [
          { variant_id: "58490204094813", selling_plan_id: "691259867485", is_one_time_item: 0 },
          { variant_id: "777", selling_plan_id: "", is_one_time_item: 1 },
        ],
      } as never),
    ) === JSON.stringify({ variantIds: ["58490204094813"], sellingPlanIds: ["691259867485"] }),
    "los extras (one-time) no cuentan",
  );
  check("numericId de un gid", c.numericId("gid://shopify/ProductVariant/123") === "123", "");

  console.log("\n── transiciones de la baja aplazada ──\n");
  const core = await import("../src/lib/scheduled-cancel-core");
  const NOW = Date.parse("2027-01-14T10:30:00Z");
  const run = (o: Partial<Parameters<typeof core.planScheduledRun>[0]>) =>
    core.planScheduledRun({
      row: { status: "scheduled", claimed_at: null },
      source: "webhook",
      secondCharged: false,
      sealStatus: "ACTIVE",
      now: NOW,
      ...o,
    });
  check("sin fila: nada", run({ row: null }) === "none", "");
  check("programada, 2.ª sin cobrar: esperar", run({}) === "wait", "");
  check("programada, 2.ª sin cobrar, en pausa: esperar", run({ sealStatus: "PAUSED" }) === "wait", "");
  check("programada y la sub terminó por impago: retirar", run({ sealStatus: "CANCELLED" }) === "withdraw_ended", "");
  check("programada y la sub expiró: retirar", run({ sealStatus: "EXPIRED" }) === "withdraw_ended", "");
  check("programada y 2.ª cobrada (webhook): reclamar", run({ secondCharged: true }) === "claim", "");
  check("programada y 2.ª cobrada (cron): reclamar", run({ secondCharged: true, source: "cron" }) === "claim", "");
  check(
    "programada, 2.ª cobrada y Seal ya la canceló: se reclama y se termina el cierre",
    run({ secondCharged: true, sealStatus: "CANCELLED" }) === "claim",
    "si la 2.ª entró, la baja se cierra (Drops, email…) aunque Seal ya diga CANCELLED",
  );
  const committing = (mins: number | null) => ({
    status: "committing" as const,
    claimed_at: mins === null ? null : new Date(NOW - mins * 60_000).toISOString(),
  });
  check("cerrándose: el webhook nunca la toca", run({ row: committing(60), secondCharged: true }) === "wait", "");
  check("cerrándose hace 5 min: el cron espera", run({ row: committing(5), source: "cron" }) === "wait", "un cierre en curso no se ejecuta dos veces");
  check("cerrándose hace 14 min: el cron espera", run({ row: committing(14), source: "cron" }) === "wait", "");
  check("atascada hace 20 min: el cron la retoma", run({ row: committing(20), source: "cron" }) === "reclaim", "");
  check("atascada sin hora (de antes de guardarla): el cron la retoma", run({ row: committing(null), source: "cron" }) === "reclaim", "");
  check(
    "si Seal la termina: solo se retiran las programadas",
    JSON.stringify(core.statusesToWithdrawOn("seal_ended")) === JSON.stringify(["scheduled"]),
    "una committing puede ser nuestro propio cierre, que es lo que dispara ese webhook",
  );
  check(
    "si el cliente la reactiva o reanuda: se retiran las dos",
    JSON.stringify(core.statusesToWithdrawOn("reactivated")) === JSON.stringify(["scheduled", "committing"]),
    "",
  );

  console.log("\n── la pasada del cron ──\n");
  check("sin cursor: en orden", core.rotateAfter(["3", "1", "2"], null).join() === "1,2,3", "");
  check("con cursor: empieza después y da la vuelta", core.rotateAfter(["1", "2", "3", "4"], "2").join() === "3,4,1,2", "");
  check("cursor al final: vuelve a empezar", core.rotateAfter(["1", "2", "3"], "3").join() === "1,2,3", "");
  check("sin repetidas", core.rotateAfter(["1", "1", "2"], null).join() === "1,2", "");

  console.log("\n── etiquetas de fecha ──\n");
  const labels = await import("../src/lib/ship-date-label");
  check("ES", labels.formatShipDateEs("2027-01-14T10:00:00+00:00") === "14 de enero", "");
  check("EN", labels.formatShipDateEn("2027-01-14T10:00:00+00:00") === "14 January", "");
  check("EN vacía si no es fecha", labels.formatShipDateEn("") === "", "");

  console.log("\n── guardas de código (arreglos) ──\n");
  const cancel2 = read("src/app/api/subscription/cancel/route.ts");
  check("baja: la permanencia se mira en modo estricto", /resolveCommitment\(sub, \{ strict: true \}\)/.test(cancel2), "si Shopify falla, 503 y no decidir a ciegas");
  const server = read("src/lib/commitment-server.ts");
  check(
    "estricto: 503 commitment_unverified si Shopify falla",
    /strict[\s\S]*?503[\s\S]*?"commitment_unverified"/.test(server),
    "",
  );
  check("sin pedido de origen: sin permanencia", /if \(!orderId\) return "no_order"/.test(server), "");
  check(
    "en caché larga solo las líneas; el estado del pedido, corta y nunca en las que deciden",
    /LINES_TTL_MS/.test(server) && /STATUS_TTL_MS/.test(server) && /fresh \? null : await kvGet/.test(server),
    "",
  );
  check("se lee cancelledAt y displayFinancialStatus", /cancelledAt/.test(server) && /displayFinancialStatus/.test(server), "");
  const sched2 = read("src/lib/scheduled-cancel.ts");
  check("reclamar guarda claimed_at", /status: "committing", claimed_at: nowIso/.test(sched2), "");
  check("retomar solo si sigue vieja al escribir", /claimed_at\.is\.null,claimed_at\.lt\./.test(sched2), "");
  check("dos pasos 4 a la vez: 23505 devuelve la que ganó", /23505/.test(sched2) && /isUniqueViolation\(writeError\)/.test(sched2), "");
  check(
    "los dos eventos llevan la fecha legible ES/EN y el idioma",
    /dateLabels\("secondDeliveryDate"/.test(sched2) && /dateLabels\("lastShipDate"/.test(sched2) && (sched2.match(/locale: await customerLocale/g) ?? []).length >= 2,
    "",
  );
  const hook2 = read("src/app/api/webhooks/seal/route.ts");
  const endCase = hook2.slice(hook2.indexOf('case "subscription.cancelled":'), hook2.indexOf('case "subscription.resumed":'));
  check("webhook cancelled/expired: retira las programadas", /withdrawScheduledOnSealEndSafe\(sub\)/.test(endCase), "");
  const react = read("src/app/api/subscription/reactivate/route.ts");
  check(
    "reactivar: retira ANTES de llamar a Seal",
    react.indexOf('withdrawScheduledForSub(sub, "reactivated")') > 0 &&
      react.indexOf('withdrawScheduledForSub(sub, "reactivated")') < react.indexOf("seal.reactivateSubscription(sub.id)"),
    "",
  );
  const resume = read("src/app/api/subscription/resume/route.ts");
  check(
    "reanudar: retira ANTES de llamar a Seal",
    resume.indexOf('withdrawScheduledForSub(sub, "reactivated")') > 0 &&
      resume.indexOf('withdrawScheduledForSub(sub, "reactivated")') < resume.indexOf("seal.resumeSubscription(sub.id)"),
    "",
  );
  const cron = read("src/app/api/cron/scheduled-cancellations/route.ts");
  check(
    "cron: presupuesto de 45 s, de 3 en 3, rotación y aviso si no termina",
    /BUDGET_MS = 45_000/.test(cron) && /CONCURRENCY = 3/.test(cron) && /rotateAfter\(/.test(cron) && /scheduled_cancel_cron_unfinished/.test(cron),
    "",
  );
  check("cancel-commit.ts no lo toca el arreglo del doble cierre", !/claimed_at/.test(read("src/lib/cancel-commit.ts")), "");

  console.log(failed ? `\n${failed} FALLO(S)\n` : "\nTodo bien\n");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
