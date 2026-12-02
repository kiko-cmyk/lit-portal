"use client";

import bottle from "@/assets/botella/botella.webp";
import { CardTitle } from "@/components/Lp2";
import { T, useLang } from "@/lib/i18n";

/**
 * Banner de la botella bajo el hero del Hub (Juan, 2-dic-2026): «debería haber un banner debajo del
 * hero que le aparezca a los usuarios que nunca han recibido botella ni la tienen asegurada».
 *
 * Quién lo ve lo decide `showsBottleUpsell` (lib/bottle-upsell.ts): suscripción nueva de 1 caja y
 * cliente sin botella dada ni prometida. El botón abre «Tu plan» con 2 cajas ya marcadas; el cambio
 * solo se hace al confirmar allí, con el precio delante.
 *
 * En LIT Grey (#323743, el oscuro del logo) y no en la tarjeta clara de las demás: Juan lo quiso «de
 * otro color y que destaque más» (2-dic-2026). Título en crema y lima, botón en lima.
 *
 * La botella es el recorte de la ficha (`nw-lp2-regalo-botella.webp` del tema, 101×360, 6 KB), como
 * import estático igual que las cajas (ver lib/flavor-visuals.ts), sobre un panel algo más claro que
 * la tarjeta para que el tapón negro no se pierda en el oscuro.
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  return (
    <div className="mx-6 md:mx-0">
      <section className="rounded-[24px] bg-[#323743] px-5 pt-[22px] pb-5 text-[#F2F1EA] shadow-[0_22px_44px_-24px_rgba(40,34,20,0.55)] md:rounded-[28px] md:p-[30px]">
        <div className="lp2-bottle-banner">
          <figure
            aria-hidden
            className="lp2-grain relative m-0 h-[104px] w-[88px] overflow-hidden rounded-[16px] md:h-[124px] md:w-[124px] md:rounded-[20px]"
            style={{
              gridArea: "tile",
              background: "radial-gradient(110% 90% at 50% 32%, #6B7180 0%, #4A505D 48%, #3B404C 100%)",
            }}
          >
            <span
              className="absolute left-1/2 bottom-[9px] h-[10px] w-[44px] -translate-x-1/2 rounded-[50%] md:bottom-[11px] md:h-[12px] md:w-[54px]"
              style={{ background: "radial-gradient(closest-side, rgba(10,11,14,0.55), rgba(10,11,14,0))" }}
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={bottle.src}
              alt=""
              width={bottle.width}
              height={bottle.height}
              className="absolute top-[9px] left-1/2 h-[82px] w-auto max-w-none -translate-x-1/2 md:top-[10px] md:h-[98px]"
              style={{ filter: "drop-shadow(0 10px 12px rgba(10,11,14,0.35))" }}
            />
          </figure>
          <CardTitle
            className="[grid-area:title] [&>span:last-child]:text-[color:var(--color-bold-yellow)]"
            thin={t({ en: "Gift", es: "Botella" })}
            bold={t({ en: "bottle", es: "de regalo" })}
          />
          <p className="m-0 text-[14.5px] leading-[1.55] text-[#F2F1EA]/80 [grid-area:text]">
            <T
              en="With 2 or more boxes, your next delivery comes with a gift bottle."
              es="Con 2 cajas o más, tu próximo envío lleva botella de regalo."
            />
          </p>
          <button
            type="button"
            onClick={onTake}
            className="lp2-cta lp2-cta--lime [grid-area:cta] md:w-auto md:px-8"
          >
            <T en="Switch to 2 boxes" es="Cambiar plan a 2 cajas" />
          </button>
        </div>
      </section>
    </div>
  );
}
