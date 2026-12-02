"use client";

import type { CSSProperties, ReactNode } from "react";
import diagram from "@/assets/botella/botella-diagrama.webp";
import { T, useLang, useLangValue } from "@/lib/i18n";

/**
 * El precio de la botella (producto `botella`, BOTTLE2-LIT), el mismo que dice la landing C. Si cambia en
 * Shopify, cambiarlo aquí.
 */
const BOTTLE_VALUE = { es: "28,90€", en: "€28.90" };

/**
 * Las 4 características del dibujo de la botella de la landing C (sección `lp2-btl` de nw-lp2-prop), con
 * su sitio: lado del rótulo, dónde acaba la línea de puntos (borde de la botella) y a qué altura va, todo
 * en función del alto del dibujo (`--fh`), con los mismos números que la landing (geometria.json).
 */
const FEATURES: ReadonlyArray<{
  en: string;
  es: string;
  style: CSSProperties;
  side: "l" | "r";
  /** Por dónde parte si no cabe en una línea (como el `<br>` de la landing): «Se mantiene fría / toda la sesión». */
  parts?: { en: readonly [string, string]; es: readonly [string, string] };
}> = [
  {
    en: "Handle lid",
    es: "Tapa de asa",
    side: "l",
    style: { left: 0, width: "calc(50% - var(--fh) * 0.0266)", bottom: "85.95%" },
  },
  {
    en: "Stainless steel",
    es: "Acero inoxidable",
    side: "r",
    style: { left: "calc(50% + var(--fh) * 0.15521)", right: 0, bottom: "62.05%" },
  },
  {
    en: "600 ml",
    es: "600 ml",
    side: "l",
    style: { left: 0, width: "calc(50% - var(--fh) * 0.13232)", bottom: "42.25%" },
  },
  {
    en: "Stays cold all session",
    es: "Se mantiene fría toda la sesión",
    side: "r",
    style: { left: "calc(50% + var(--fh) * 0.08249)", right: 0, bottom: "22.45%" },
    parts: { en: ["Stays cold", "all session"], es: ["Se mantiene fría", "toda la sesión"] },
  },
];

/**
 * «Valorada en 28,90€» como un rótulo más del dibujo, el quinto, junto a la base de la botella (Juan,
 * 2-dic-2026: «ponlo de otra manera en otro lugar»; antes iba como subtítulo bajo el titular). Su sitio,
 * medido en el recorte como los otros: a la altura del 86 % de la imagen el borde izquierdo de la botella
 * está al 3,82 % de su ancho → la línea acaba en 50% − fh·0,1781 y va al 15,24 % del alto desde abajo.
 */
const VALUE_STYLE: CSSProperties = { left: 0, width: "calc(50% - var(--fh) * 0.1781)", bottom: "15.24%" };

/** La línea de puntos bajo cada rótulo, la de la landing en el crema del banner de referidos. */
const DOTS = "radial-gradient(circle, rgba(242,238,225,.6) .9px, transparent 1.25px) 0 100% / 5px 3px repeat-x";

function Label({ side, style, children }: { side: "l" | "r"; style: CSSProperties; children: ReactNode }) {
  return (
    <li
      className={`absolute m-0 pb-[7px] text-[10.5px] font-medium uppercase leading-[1.25] tracking-[0.08em] text-[#F2EEE1]/90 lg:text-[11px] ${
        side === "l" ? "pr-2.5 text-left lg:pr-4" : "pl-2.5 text-right lg:pl-4"
      }`}
      style={{ ...style, background: DOTS }}
    >
      {children}
    </li>
  );
}

/**
 * Banner de la botella bajo el hero del Hub (Juan, 2-dic-2026): «debería haber un banner debajo del
 * hero que le aparezca a los usuarios que nunca han recibido botella ni la tienen asegurada».
 *
 * Quién lo ve lo decide `showsBottleUpsell` (lib/bottle-upsell.ts): suscripción nueva de 1 caja y
 * cliente sin botella dada ni prometida. El botón abre «Tu plan» con 2 cajas ya marcadas; el cambio
 * solo se hace al confirmar allí, con el precio delante.
 *
 * Quinta vuelta (Juan, 2-dic-2026): «el estilo del banner que sea como el de referidos, mismos colores y
 * estilo, que haya unidad». Así que lleva lo de ReferralCard tal cual: el negro #16130C, el crema
 * #F2EEE1, el gris cálido #cfc8b6 del texto, el radio, el relleno y la sombra, y el titular con sus
 * medidas (clamp 28-44 px, una línea fina y la negrita, la palabra que importa en amarillo). Como allí,
 * la imagen va en el centro, entre el titular y el texto: aquí el dibujo de la botella de la landing C
 * (`nw-lp2-botella-diagrama.webp` reducido a 480 px de alto, 14 KB) con sus rótulos en HTML y un brillo
 * lima detrás para que el tapón negro no se pierda en el negro. Sin antetítulo (regla de Juan).
 *
 * Tres columnas desde 1280 px (titular · dibujo · texto y botón); de 1024 a 1279, titular y dibujo
 * arriba y el texto con el botón en una franja debajo; por debajo de 1024, uno debajo de otro: titular,
 * dibujo, texto y botón (en móvil el dibujo algo más alto, 176 px, para que «Valorada en 28,90€», que
 * ahí parte en dos líneas, no se pegue a «600 ml»).
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  const lang = useLangValue();
  const value = lang === "en" ? BOTTLE_VALUE.en : BOTTLE_VALUE.es;
  return (
    <section
      className="relative isolate mx-6 overflow-hidden rounded-[24px] bg-[#16130C] px-6 py-7 text-[#F2EEE1] md:mx-0 md:rounded-[28px] md:px-10 md:py-9"
      style={{
        boxShadow:
          "0 1px 0 rgba(255,255,255,0.06) inset, 0 26px 54px -22px rgba(30,24,12,0.5), 0 8px 16px -10px rgba(30,24,12,0.3)",
      }}
    >
      <div className="lp2-bottle-grid">
        {/* El titular del de referidos: tamaño, interlineado y espaciado iguales; primera línea fina y la
            negrita debajo, con «gratis?» en amarillo como allí los 10€. */}
        <h2
          className="m-0 uppercase leading-[1.02] tracking-[0.01em] [grid-area:title]"
          style={{ fontFamily: "var(--font-display)", fontSize: "clamp(28px, 7.6vw, 44px)" }}
        >
          <span className="block font-light">{t({ en: "Want the", es: "¿Quieres la" })}</span>
          <span className="block font-semibold">{t({ en: "LIT bottle", es: "botella LIT" })}</span>
          <span className="block font-semibold text-[color:var(--color-bold-yellow)]">
            {t({ en: "for free?", es: "gratis?" })}
          </span>
        </h2>

        {/* El dibujo de la landing: la botella centrada y los rótulos a los lados, con la línea de puntos
            hasta su borde. Todo cuelga de `--fh` (alto del dibujo). */}
        <figure
          aria-label={t({ en: "LIT bottle features", es: "Características de la botella LIT" })}
          className="relative m-0 mx-auto w-full max-w-[340px] [--fh:176px] [grid-area:fig] md:max-w-[440px] md:[--fh:184px]"
          style={{ height: "var(--fh)" }}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute top-[48%] left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              width: "calc(var(--fh) * 1.05)",
              height: "calc(var(--fh) * 1.05)",
              background:
                "radial-gradient(closest-side, rgba(235,238,98,.2), rgba(235,238,98,.07) 55%, rgba(235,238,98,0))",
            }}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={diagram.src}
            alt=""
            width={diagram.width}
            height={diagram.height}
            loading="lazy"
            decoding="async"
            className="absolute h-auto max-w-none"
            style={{
              top: "calc(var(--fh) * 0.00855)",
              left: "calc(50% - var(--fh) * 0.20436)",
              width: "calc(var(--fh) * 0.6875)",
            }}
          />
          <ul className="m-0 list-none p-0">
            {FEATURES.map((f) => {
              const parts = f.parts ? (lang === "en" ? f.parts.en : f.parts.es) : null;
              return (
                <Label key={f.es} side={f.side} style={f.style}>
                  {parts ? (
                    <>
                      <span className="whitespace-nowrap">{parts[0]}</span>{" "}
                      <span className="whitespace-nowrap">{parts[1]}</span>
                    </>
                  ) : (
                    t(f)
                  )}
                </Label>
              );
            })}
            <Label side="l" style={VALUE_STYLE}>
              {t({ en: "Worth", es: "Valorada en" })}{" "}
              <span className="whitespace-nowrap font-semibold text-[color:var(--color-bold-yellow)]">{value}</span>
            </Label>
          </ul>
        </figure>

        {/* El texto y el botón, en la columna de la derecha como el texto y el código del de referidos.
            Entre 1024 y 1279 px van en una franja bajo el titular y el dibujo, el texto a la izquierda y el
            botón a la derecha. */}
        <div className="min-w-0 [grid-area:side] lg:flex lg:items-center lg:justify-between lg:gap-8 xl:block">
          <p className="m-0 min-w-0 text-[14px] leading-[1.55] text-[#cfc8b6] md:text-[15px]">
            <T
              en="Switch your plan to 2 or more boxes and your next delivery will come with a gift bottle."
              es="Si cambias tu plan a 2 cajas o más, tu próximo envío llevará botella de regalo."
            />
          </p>
          <button
            type="button"
            onClick={onTake}
            className="lp2-cta lp2-cta--lime mt-5 shrink-0 md:w-auto md:px-8 lg:mt-0 xl:mt-5"
          >
            <T en="Switch to 2 boxes" es="Cambiar plan a 2 cajas" />
          </button>
        </div>
      </div>
    </section>
  );
}
