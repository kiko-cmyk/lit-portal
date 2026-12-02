"use client";

import type { CSSProperties } from "react";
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
const FEATURES: ReadonlyArray<{ en: string; es: string; style: CSSProperties; side: "l" | "r" }> = [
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
  },
];

/** La línea de puntos bajo cada rótulo, la de la landing en crema. */
const DOTS = "radial-gradient(circle, rgba(242,241,234,.6) .9px, transparent 1.25px) 0 100% / 5px 3px repeat-x";

/**
 * Banner de la botella bajo el hero del Hub (Juan, 2-dic-2026): «debería haber un banner debajo del
 * hero que le aparezca a los usuarios que nunca han recibido botella ni la tienen asegurada».
 *
 * Quién lo ve lo decide `showsBottleUpsell` (lib/bottle-upsell.ts): suscripción nueva de 1 caja y
 * cliente sin botella dada ni prometida. El botón abre «Tu plan» con 2 cajas ya marcadas; el cambio
 * solo se hace al confirmar allí, con el precio delante.
 *
 * Cuarta vuelta (Juan, 2-dic-2026): «más estrecho, menos alto, de imagen de fondo la de las landing con
 * las 4 características», con su titular («¿Quieres la botella LIT gratis?»), «Valorada en 28,90€» más
 * pequeño y su descripción. El dibujo es el de la landing C (`nw-lp2-botella-diagrama.webp`, reducido a
 * 480 px de alto, 14 KB, import estático como las cajas) con los rótulos en HTML; en el oscuro de marca
 * (#323743), que es lo que le hizo destacar, con los rótulos en crema y un brillo lima detrás de la
 * botella para que el tapón negro no se pierda.
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  const lang = useLangValue();
  const value = lang === "en" ? BOTTLE_VALUE.en : BOTTLE_VALUE.es;
  return (
    <section
      className="mx-6 rounded-[24px] bg-[#323743] px-6 py-6 text-[#F2F1EA] md:mx-0 md:rounded-[28px] md:px-10 lg:py-[26px]"
      style={{ boxShadow: "0 22px 44px -24px rgba(40,34,20,0.55)" }}
    >
      <div className="lp2-bottle-grid">
        <div className="min-w-0 [grid-area:text]">
          {/* Dos pesos y la palabra que importa en amarillo, como los 10€ del de referidos. En móvil, dos
              líneas fijas («¿QUIERES LA» / «BOTELLA LIT GRATIS?»); en escritorio, una. */}
          <h2
            className="m-0 uppercase leading-[1.02] tracking-[0.01em]"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(21px, 5.6vw, 30px)" }}
          >
            <span className="block font-light lg:inline">{t({ en: "Want the", es: "¿Quieres la" })} </span>
            <span className="whitespace-nowrap font-semibold">
              {t({ en: "LIT bottle", es: "botella LIT" })}{" "}
              <span className="text-[color:var(--color-bold-yellow)]">{t({ en: "for free?", es: "gratis?" })}</span>
            </span>
          </h2>
          <p
            className="m-0 mt-1.5 font-light uppercase leading-[1.1] tracking-[0.01em] text-[#F2F1EA]/90"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(15px, 4.2vw, 19px)" }}
          >
            {t({ en: "Worth", es: "Valorada en" })}{" "}
            <span className="whitespace-nowrap font-semibold">{value}</span>
          </p>
          <p className="m-0 mt-3 text-[14px] leading-[1.55] text-[#F2F1EA]/75 md:text-[15px]">
            <T
              en="Switch your plan to 2 or more boxes and your next delivery will come with a gift bottle."
              es="Si cambias tu plan a 2 cajas o más, tu próximo envío llevará botella de regalo."
            />
          </p>
        </div>

        {/* El dibujo de la landing: la botella centrada y los rótulos a los lados, con la línea de puntos
            hasta su borde. Todo cuelga de `--fh` (alto del dibujo). */}
        <figure
          aria-label={t({ en: "LIT bottle features", es: "Características de la botella LIT" })}
          className="relative m-0 mx-auto w-full max-w-[340px] [--fh:164px] [grid-area:fig] md:max-w-[440px] md:[--fh:184px] lg:mr-0 lg:max-w-[520px] lg:[--fh:180px]"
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
            {FEATURES.map((f) => (
              <li
                key={f.es}
                className={`absolute m-0 pb-[7px] text-[10.5px] font-medium uppercase leading-[1.25] tracking-[0.08em] text-[#F2F1EA]/90 lg:text-[11px] ${
                  f.side === "l" ? "pr-2.5 text-left lg:pr-4" : "pl-2.5 text-right lg:pl-4"
                }`}
                style={{ ...f.style, background: DOTS }}
              >
                {t(f)}
              </li>
            ))}
          </ul>
        </figure>

        <button
          type="button"
          onClick={onTake}
          className="lp2-cta lp2-cta--lime [grid-area:cta] md:w-auto md:justify-self-start md:px-8"
        >
          <T en="Switch to 2 boxes" es="Cambiar plan a 2 cajas" />
        </button>
      </div>
    </section>
  );
}
