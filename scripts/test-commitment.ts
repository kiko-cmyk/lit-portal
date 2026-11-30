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
    /resolveCommitment\(sub\)/.test(skip) && /"commitment_active"/.test(skip),
    "la API tiene que bloquear aunque la pantalla no lo haga",
  );
  check(
    "saltar: se mira ANTES de la simulación",
    skip.indexOf("resolveCommitment(sub)") < skip.indexOf("if (dryRun)"),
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

  console.log(failed ? `\n${failed} FALLO(S)\n` : "\nTodo bien\n");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
