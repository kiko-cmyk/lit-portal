"use client";

import type { CSSProperties } from "react";
import diagram from "@/assets/botella/botella-diagrama.webp";
import { T, useLang, useLangValue } from "@/lib/i18n";

/**
 * El precio de la botella (producto `botella`, BOTTLE2-LIT), el mismo que dice la landing C, tachado en la
 * esquina con el 0€ al lado. Si cambia en Shopify, cambiarlo aquí.
 */
const BOTTLE_VALUE = { es: "28,90€", en: "€28.90" };
const BOTTLE_FREE = { es: "0€", en: "€0" };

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

/** La línea de puntos bajo cada rótulo, la de la landing en el crema del banner de referidos. */
const DOTS = "radial-gradient(circle, rgba(242,238,225,.6) .9px, transparent 1.25px) 0 100% / 5px 3px repeat-x";

/**
 * «28,90€» tachado y «0€» al lado: tipografía, no sello ni pegatina. `lg`: la de la esquina de la tarjeta
 * (desde 1024 px); `sm`: la del dibujo (por debajo), más pequeña para que quepa sobre «Acero inoxidable».
 */
function PriceTag({ size, className }: { size: "sm" | "lg"; className: string }) {
  const t = useLang();
  const lang = useLangValue();
  return (
    <p
      className={`m-0 flex items-baseline leading-none ${size === "lg" ? "gap-2.5" : "gap-2"} ${className}`}
      style={{ fontFamily: "var(--font-display)" }}
    >
      {/* En el dibujo, algo más pequeño en los móviles estrechos: en uno de 360 «28,90€» tocaba el tapón. */}
      <s
        className="font-light text-[#F2EEE1]/55 decoration-[#F2EEE1]/70 decoration-[1.5px]"
        style={{ fontSize: size === "lg" ? 20 : "clamp(13px, 3.6vw, 15px)" }}
      >
        <span className="sr-only">{t({ en: "Worth ", es: "Valorada en " })}</span>
        {lang === "en" ? BOTTLE_VALUE.en : BOTTLE_VALUE.es}
      </s>
      <span
        className="font-semibold text-[color:var(--color-bold-yellow)]"
        style={{ fontSize: size === "lg" ? 36 : "clamp(21px, 6vw, 26px)" }}
      >
        <span className="sr-only">{t({ en: ", now ", es: ", ahora " })}</span>
        {lang === "en" ? BOTTLE_FREE.en : BOTTLE_FREE.es}
      </span>
    </p>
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
 * Los colores, el radio, el relleno y la sombra son los de ReferralCard (Juan: «que haya unidad»): el
 * negro #16130C, el crema #F2EEE1 y el gris cálido #cfc8b6 del texto. Sin antetítulo (regla de Juan).
 *
 * Reparto (séptima vuelta, Juan, 2-dic-2026: «izquierda: título, descripción, botón; medio y derecha: la
 * imagen más ancha; esquina superior derecha: 28,90€ tachado y 0€ a su derecha»):
 *   - a la izquierda, uno debajo de otro, el titular en DOS filas («¿QUIERES LA» / «BOTELLA LIT GRATIS?»),
 *     la descripción y el botón;
 *   - el resto del ancho, el dibujo de la botella de la landing C (`nw-lp2-botella-diagrama.webp` reducido
 *     a 480 px de alto, 14 KB) con sus 4 rótulos en HTML y un brillo lima detrás del tapón negro;
 *   - arriba a la derecha, «28,90€» tachado y «0€» en amarillo. Sustituye a «Valorada en 28,90€» (que no
 *     va en el dibujo como si fuera una característica: lo probamos y no).
 * De 1024 a 1279 px el dibujo se queda en 400 px a la derecha; por debajo de 1024, apilado: titular,
 * descripción, dibujo y botón, con el precio arriba a la derecha DEL DIBUJO, junto al tapón (en la esquina
 * de la tarjeta quedaba pegado a «¿QUIERES LA» y se leía como parte del titular).
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  const lang = useLangValue();
  return (
    <section
      className="relative isolate mx-6 overflow-hidden rounded-[24px] bg-[#16130C] px-6 py-7 text-[#F2EEE1] md:mx-0 md:rounded-[28px] md:px-10 md:py-9"
      style={{
        boxShadow:
          "0 1px 0 rgba(255,255,255,0.06) inset, 0 26px 54px -22px rgba(30,24,12,0.5), 0 8px 16px -10px rgba(30,24,12,0.3)",
      }}
    >
      {/* Arriba a la derecha de la tarjeta: lo que vale, tachado, y lo que le cuesta (desde 1024 px; por
          debajo va en el dibujo, junto al tapón: al lado de «¿QUIERES LA» se leía como parte del titular). */}
      <PriceTag size="lg" className="absolute top-9 right-10 hidden lg:flex" />

      <div className="lp2-bottle-grid">
        {/* Dos filas fijas: la fina y la negrita, con «gratis?» en amarillo. Hasta 40 px, y bajando con el
            ancho para que «BOTELLA LIT GRATIS?» quepa en una fila también en un móvil de 360. */}
        <h2
          className="m-0 uppercase leading-[1.02] tracking-[0.01em] [grid-area:title]"
          style={{ fontFamily: "var(--font-display)", fontSize: "clamp(22px, 6.6vw, 40px)" }}
        >
          <span className="block font-light">{t({ en: "Want the", es: "¿Quieres la" })}</span>
          <span className="block whitespace-nowrap font-semibold">
            {t({ en: "LIT bottle", es: "botella LIT" })}{" "}
            <span className="text-[color:var(--color-bold-yellow)]">{t({ en: "for free?", es: "gratis?" })}</span>
          </span>
        </h2>

        <p className="m-0 min-w-0 text-[14px] leading-[1.55] text-[#cfc8b6] [grid-area:desc] md:text-[15px]">
          <T
            en="Switch your plan to 2 or more boxes and your next delivery will come with a gift bottle."
            es="Si cambias tu plan a 2 cajas o más, tu próximo envío llevará botella de regalo."
          />
        </p>

        <button
          type="button"
          onClick={onTake}
          className="lp2-cta lp2-cta--lime [grid-area:cta] md:w-auto md:justify-self-start md:px-8"
        >
          <T en="Switch to 2 boxes" es="Cambiar plan a 2 cajas" />
        </button>

        {/* El dibujo de la landing: la botella centrada y los rótulos a los lados, con la línea de puntos
            hasta su borde. Todo cuelga de `--fh` (alto del dibujo); desde 1280 px ocupa todo lo que deja
            el texto (hasta 760 px) y crece a 200 px de alto. */}
        <figure
          aria-label={t({ en: "LIT bottle features", es: "Características de la botella LIT" })}
          className="relative m-0 mx-auto w-full max-w-[340px] [--fh:168px] [grid-area:fig] md:max-w-[440px] md:[--fh:184px] lg:mr-0 xl:max-w-none xl:[--fh:200px]"
          style={{ height: "var(--fh)" }}
        >
          {/* Por debajo de 1024 px, el precio va aquí: arriba a la derecha del dibujo, sobre «Acero
              inoxidable», que es el hueco que deja la botella. */}
          <PriceTag size="sm" className="absolute top-0.5 right-0 lg:hidden" />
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
                <li
                  key={f.es}
                  className={`absolute m-0 pb-[7px] text-[10.5px] font-medium uppercase leading-[1.25] tracking-[0.08em] text-[#F2EEE1]/90 lg:text-[11px] ${
                    f.side === "l" ? "pr-2.5 text-left lg:pr-4" : "pl-2.5 text-right lg:pl-4"
                  }`}
                  style={{ ...f.style, background: DOTS }}
                >
                  {parts ? (
                    <>
                      <span className="whitespace-nowrap">{parts[0]}</span>{" "}
                      <span className="whitespace-nowrap">{parts[1]}</span>
                    </>
                  ) : (
                    t(f)
                  )}
                </li>
              );
            })}
          </ul>
        </figure>
      </div>
    </section>
  );
}
