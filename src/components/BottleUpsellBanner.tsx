"use client";

import { T, useLang, useLangValue } from "@/lib/i18n";

/**
 * La foto del banner: la chica bebiendo de la botella, de la ficha del producto `botella` en el CDN de
 * Shopify (está en el img-src de la CSP). Con `&width=` el CDN la sirve en WebP: ~70 KB a 1200 px.
 */
const BOTTLE_PHOTO =
  "https://cdn.shopify.com/s/files/1/0896/3319/4288/files/6_159a31a7-c6ff-4302-b1ed-952e0809e06e.png?v=1793015888";

/**
 * El precio de la botella (producto `botella`, BOTTLE2-LIT), el mismo que dice la landing C. Si cambia en
 * Shopify, cambiarlo aquí.
 */
const BOTTLE_VALUE = { es: "28,90€", en: "€28.90" };

/** Las 4 características de la sección de la botella de la landing C (y del email del 8-nov). */
const FEATURES: ReadonlyArray<{ en: string; es: string }> = [
  { en: "Handle lid", es: "Tapa de asa" },
  { en: "Stainless steel", es: "Acero inoxidable" },
  { en: "600 ml", es: "600 ml" },
  { en: "Stays cold all session", es: "Se mantiene fría toda la sesión" },
];

/**
 * Banner de la botella bajo el hero del Hub (Juan, 2-dic-2026): «debería haber un banner debajo del
 * hero que le aparezca a los usuarios que nunca han recibido botella ni la tienen asegurada».
 *
 * Quién lo ve lo decide `showsBottleUpsell` (lib/bottle-upsell.ts): suscripción nueva de 1 caja y
 * cliente sin botella dada ni prometida. El botón abre «Tu plan» con 2 cajas ya marcadas; el cambio
 * solo se hace al confirmar allí, con el precio delante.
 *
 * Diseño (Juan, 2-dic-2026, tercera vuelta): «del estilo del de referidos, pero que la img de fondo sea
 * alguna con la botella», con «valorada en 28,90€» y las características de la botella. Así que el
 * mismo negro con foto velada que ReferralCard, el titular en dos pesos con la cifra en amarillo y, como
 * allí, nada encima del título. En escritorio el texto va a la izquierda y la foto se abre a la derecha,
 * donde están la botella y la chica; en móvil la foto se ve arriba y el texto va debajo.
 */
export function BottleUpsellBanner({ onTake }: { onTake: () => void }) {
  const t = useLang();
  const lang = useLangValue();
  const value = lang === "en" ? BOTTLE_VALUE.en : BOTTLE_VALUE.es;
  return (
    <section
      className="relative isolate mx-6 overflow-hidden rounded-[24px] bg-[#16130C] px-6 pt-[190px] pb-7 text-[#F2EEE1] md:mx-0 md:rounded-[28px] md:px-10 md:pt-[270px] md:pb-10 lg:min-h-[330px] lg:py-10"
      style={{
        boxShadow:
          "0 1px 0 rgba(255,255,255,0.06) inset, 0 26px 54px -22px rgba(30,24,12,0.5), 0 8px 16px -10px rgba(30,24,12,0.3)",
      }}
    >
      {/* La foto es cuadrada, con la botella y la cara arriba a la derecha. Móvil y tableta: a todo lo
          ancho, encuadrada arriba, y el texto debajo. Escritorio (lg): la tarjeta es ancha y baja, así
          que la foto ocupa solo la derecha (62 %): a todo lo ancho se ampliaba tanto que la botella
          quedaba debajo del texto. Algo de color: la botella amarilla es lo que se tiene que reconocer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        aria-hidden
        alt=""
        src={`${BOTTLE_PHOTO}&width=1200`}
        srcSet={[800, 1200, 1600, 2048].map((w) => `${BOTTLE_PHOTO}&width=${w} ${w}w`).join(", ")}
        sizes="(min-width: 1024px) 860px, 150vw"
        loading="lazy"
        decoding="async"
        className="pointer-events-none absolute inset-0 -z-10 h-full w-full object-cover object-[86%_0%] md:object-[center_6%] lg:left-auto lg:w-[62%] lg:object-[center_12%]"
        style={{ filter: "saturate(0.85) contrast(1.08)" }}
      />
      {/* El velo. Móvil y tableta: abierto arriba (la foto) y cerrado donde empieza el texto (190 y
          270 px). Escritorio: opaco a la izquierda, donde no hay foto y va el texto, y abierto a la derecha. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 md:hidden"
        style={{
          background:
            "linear-gradient(180deg, rgba(13,10,6,.08) 0px, rgba(13,10,6,.3) 110px, rgba(13,10,6,.86) 185px, rgba(13,10,6,.92) 100%)",
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 hidden md:block lg:hidden"
        style={{
          background:
            "linear-gradient(180deg, rgba(13,10,6,.06) 0px, rgba(13,10,6,.28) 170px, rgba(13,10,6,.86) 262px, rgba(13,10,6,.92) 100%)",
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 hidden lg:block"
        style={{
          background:
            "linear-gradient(90deg, #0D0A06 0%, #0D0A06 38%, rgba(13,10,6,.82) 46%, rgba(13,10,6,.35) 62%, rgba(13,10,6,.08) 82%, rgba(13,10,6,0) 100%)",
        }}
      />

      <div className="relative max-w-[560px]">
        {/* Dos pesos, como el de referidos: «BOTELLA LIT» en negrita y «VALORADA EN 28,90€» fina con la
            cifra en negrita y amarillo. `whitespace-nowrap` para que el precio no se parta. Algo más pequeño
            que el de referidos en móvil (6,4vw y no 7,6): así «VALORADA EN 28,90€» cabe en una línea. */}
        <h2
          className="m-0 uppercase leading-[1.02] tracking-[0.01em]"
          style={{ fontFamily: "var(--font-display)", fontSize: "clamp(24px, 6.4vw, 44px)" }}
        >
          <span className="block font-semibold">{t({ en: "LIT bottle", es: "Botella LIT" })}</span>
          <span className="block font-light">
            {t({ en: "Worth", es: "Valorada en" })}{" "}
            <span className="whitespace-nowrap font-semibold text-[color:var(--color-bold-yellow)]">{value}</span>
          </span>
        </h2>
        <p className="mt-3 text-[14px] leading-[1.55] text-[#cfc8b6] md:text-[15px]">
          <T
            en="With 2 or more boxes, your next delivery comes with a gift bottle."
            es="Con 2 cajas o más, tu próximo envío lleva botella de regalo."
          />
        </p>
        {/* Las características con la línea de puntos de la landing, en dos columnas. */}
        <ul className="m-0 mt-5 grid list-none grid-cols-2 gap-x-6 p-0">
          {FEATURES.map((f) => (
            <li
              key={f.es}
              className="border-t border-dotted border-[#F2EEE1]/35 py-2.5 text-[10.5px] font-bold uppercase leading-[1.35] tracking-[0.16em] text-[#F2EEE1]/90"
            >
              {t(f)}
            </li>
          ))}
        </ul>
        <button type="button" onClick={onTake} className="lp2-cta lp2-cta--lime mt-5 md:w-auto md:px-8">
          <T en="Switch to 2 boxes" es="Cambiar plan a 2 cajas" />
        </button>
      </div>
    </section>
  );
}
