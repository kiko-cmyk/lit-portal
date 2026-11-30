"use client";

import { useState } from "react";
import { api } from "@/lib/api-client";
import { T, useLang, useLangValue } from "@/lib/i18n";
import type { Subscription } from "@/lib/types";

/**
 * Baja pedida durante la permanencia de 2 entregas (2026-11-30, lib/scheduled-cancel.ts): el
 * plan sigue activo hasta que se cobra la 2.ª entrega y entonces termina solo. Aquí se dice
 * cuándo y se deja deshacer («Mantener mi plan»).
 */
export function ScheduledEndNotice({ subscription, onKept }: { subscription: Subscription; onKept: () => void }) {
  const t = useLang();
  const lang = useLangValue();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const second = subscription.commitment?.secondDeliveryDate
    ? new Date(subscription.commitment.secondDeliveryDate)
    : null;
  const secondLabel =
    second && !Number.isNaN(second.getTime())
      ? second.toLocaleDateString(lang === "es" ? "es-ES" : "en-US", { day: "numeric", month: "long" })
      : null;

  const keep = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/subscription/cancel/keep", {
        method: "POST",
        body: JSON.stringify({ sealSubscriptionId: subscription.sealSubscriptionId }),
      });
      onKept();
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError(
        code === "cancel_in_progress"
          ? t({
              en: "Your 2nd delivery has just been charged and your plan is ending. Write to us if you want to keep it.",
              es: "Tu 2.ª entrega se acaba de cobrar y tu plan está terminando. Escríbenos si quieres mantenerlo.",
            })
          : t({
              en: "Couldn't keep your plan. Try again or contact us.",
              es: "No se pudo mantener tu plan. Inténtalo de nuevo o escríbenos.",
            }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 lp2-notice md:mx-0" role="status" aria-live="polite">
      <p className="m-0">
        {secondLabel ? (
          <>
            <T en="Your plan ends after your 2nd delivery, on" es="Tu plan termina tras tu 2.ª entrega, el" />{" "}
            <strong>{secondLabel}</strong>.{" "}
          </>
        ) : (
          <>
            <T en="Your plan ends after your 2nd delivery." es="Tu plan termina tras tu 2.ª entrega." />{" "}
          </>
        )}
        <T en="No more charges after that." es="Después no habrá más cobros." />
      </p>
      {error && <p className="m-0 mt-2 text-[#A0412F]">{error}</p>}
      <button
        type="button"
        onClick={keep}
        disabled={busy}
        className="mt-3 cursor-pointer text-[11px] font-bold uppercase tracking-[0.16em] text-[#2F343D] underline decoration-[#2F343D]/45 underline-offset-4 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? <T en="Saving…" es="Guardando…" /> : <T en="Keep my plan" es="Mantener mi plan" />}
      </button>
    </div>
  );
}
