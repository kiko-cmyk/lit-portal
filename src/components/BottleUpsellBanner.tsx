"use client";

import bottle from "@/assets/botella/botella.webp";
import { CardTitle, Lp2Card } from "@/components/Lp2";
import { T, useLang } from "@/lib/i18n";

/**
 * Banner de la botella bajo el hero del Hub (Juan, 2-dic-2026): «debería haber un banner debajo del
 * hero que le aparezca a los usuarios que nunca han recibido botella ni la tienen asegurada».
 *
 * Quién lo ve lo decide `showsBottleUpsell` (lib/bottle-upsell.ts): suscripción nueva de 1 caja y
 * cliente sin botella dada ni prometida. El botón abre «Tu plan» con 2 cajas ya marcadas; el cambio
 * solo se hace al confirmar allí, con el precio delante.
 *
 * La botella es el recorte de la ficha (`nw-lp2-regalo-botella.webp` del tema, 101×360, 6 KB), como
 * import estático igual que las cajas (ver lib/flavor-visuals.ts). Va sobre el panel neutro y no sobre
 * el de limón: la botella es amarilla y contra el limón se perdía.
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  return (
    <div className="mx-6 md:mx-0">
      <Lp2Card>
        <div className="lp2-bottle-banner">
          <figure
            aria-hidden
            className="lp2-grain relative m-0 h-[104px] w-[88px] overflow-hidden rounded-[16px] md:h-[124px] md:w-[124px] md:rounded-[20px]"
            style={{
              gridArea: "tile",
              background: "radial-gradient(110% 90% at 50% 30%, #FFFFFF 0%, #F1F0E8 50%, #E4E2D8 100%)",
            }}
          >
            <span
              className="absolute left-1/2 bottom-[9px] h-[10px] w-[44px] -translate-x-1/2 rounded-[50%] md:bottom-[11px] md:h-[12px] md:w-[54px]"
              style={{ background: "radial-gradient(closest-side, rgba(26,28,34,0.32), rgba(26,28,34,0))" }}
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={bottle.src}
              alt=""
              width={bottle.width}
              height={bottle.height}
              className="absolute top-[9px] left-1/2 h-[82px] w-auto max-w-none -translate-x-1/2 md:top-[10px] md:h-[98px]"
              style={{ filter: "drop-shadow(0 10px 12px rgba(26,28,34,0.18))" }}
            />
          </figure>
          <CardTitle
            className="[grid-area:title]"
            thin={t({ en: "Gift", es: "Botella" })}
            bold={t({ en: "bottle", es: "de regalo" })}
          />
          <p className="lp2-text m-0 [grid-area:text]">
            <T
              en="With 2 or more boxes, your next delivery comes with a gift bottle."
              es="Con 2 cajas o más, tu próximo envío lleva botella de regalo."
            />
          </p>
          <button type="button" onClick={onTake} className="lp2-cta [grid-area:cta] md:w-auto md:px-8">
            <T en="Take 2" es="Llevarme 2" />
          </button>
        </div>
      </Lp2Card>
    </div>
  );
}
