/**
 * Qué cajas pide de verdad un cambio de plan (1-dic-2026). Puro, sin I/O: lo llama
 * `changePlan` (plan-core.ts) en los tres puntos donde decide, y los tests lo ejercitan sin
 * tocar Seal (scripts/test-total-boxes.ts).
 *
 * EL PROBLEMA. Las subs de MÁS de MAX_BOXES cajas (9, 12 y 24: una sola línea con cantidad
 * > 1, compradas así en el checkout) llegan a las pantallas con `boxCount` recortado a 8, y
 * una pantalla que solo cambia la frecuencia manda ese 8 de vuelta. La ruta lo lee como «sin
 * cambio de cajas» (el espejo). Hasta hoy cualquier otro número acababa en 409 y no podían
 * bajar de cajas; desde hoy pueden, así que hay que distinguir sin ambigüedad tres peticiones
 * que se parecen mucho:
 *
 *   1. Pestaña de antes o bot: `boxCount` 8 y `seenBoxCount` 8 (o 6, o nada), SIN
 *      `seenTotalBoxes`. Solo frecuencia, exactamente como hasta hoy. Nunca una bajada a 8.
 *   2. Pantalla nueva, solo frecuencia: no manda `boxCount`. Solo frecuencia.
 *   3. Pantalla nueva, bajada a N (1..8): `boxCount` N, `seenBoxCount` (el recortado) y
 *      `seenTotalBoxes`, el total REAL que enseñaba. Es la señal explícita: una pestaña de
 *      antes no la manda nunca. Si no es el total vivo, 409 antes de escribir. Si lo es, N es
 *      el objetivo y, como cambia el número de cajas, se tarifica a catálogo («mismas cajas,
 *      mismo precio» solo protege a quien no cambia de número, y 12 → 8 sí cambia: la ruta
 *      compara siempre con el total REAL vivo, nunca con el recorte).
 *
 * Con 1..8 cajas vivas nada de esto cambia el resultado: las pantallas no mandan
 * `seenTotalBoxes`, y si llegara, solo añade comprobar que es el vivo.
 */

import { type FlavorComposition, MAX_BOXES, mixBoxCount, resplitOnBoxChange } from "./mix";
import type { FlavorKey } from "./seal-plans";

/** El tope de cajas, y el recorte de getBoxCount, hasta el 1-dic-2026 (desde entonces
 *  MAX_BOXES = 8). Solo sirve para reconocer una pestaña cargada antes del cambio, que
 *  enseña 6 cajas a una sub de 7-8: ver screenSawLiveBoxes. */
export const BOX_CLAMP_BEFORE_2026_12 = 6;

/** Lo que dice la petición de las cajas que enseñaba la pantalla. Sin tipar: es el cuerpo. */
export interface ScreenBoxes {
  /** `subscription.boxCount` de la pantalla: el recortado a MAX_BOXES. */
  seenBoxCount?: unknown;
  /** `subscription.totalBoxes` de la pantalla: el total real. Solo en la bajada de más de 8. */
  seenTotalBoxes?: unknown;
}

/**
 * LAS CAJAS QUE VIO LA PANTALLA. Solo se pregunta cuando la petición trae `boxCount` o `mix`
 * y la sub tiene líneas: un cambio de solo frecuencia, o de `flavor` (que coge las cajas
 * vivas), no depende de lo que enseñaba la pantalla.
 *
 *   - `stale`: la pantalla está desfasada y la ruta responde 409 `subscription_changed`
 *     antes de tarificar o escribir. Sin `seenBoxCount` (pestaña de antes del tope de 8),
 *     sobre una sub de 7-8 cajas no se sabe qué vio el cliente. Con él, tiene que ser las
 *     cajas vivas o su recorte: un cambio de cantidad hecho en sitio por otro (soporte, el
 *     bot) conserva los ids de línea y `expectedLineIds` no lo ve. Con `seenTotalBoxes`,
 *     además, tiene que ser el total vivo exacto: el recorte no distingue 12 de 9 o de 24.
 *   - `sawRealTotal`: la pantalla mandó el total real y es el vivo. La señal del caso 3.
 */
export function screenSawLiveBoxes(
  screen: ScreenBoxes,
  liveBoxes: number,
): { stale: boolean; sawRealTotal: boolean } {
  const seen = screen.seenBoxCount;
  const staleSeen =
    seen === undefined || seen === null
      ? liveBoxes > BOX_CLAMP_BEFORE_2026_12 && liveBoxes <= MAX_BOXES
      : !(Number(seen) === liveBoxes || Number(seen) === Math.min(liveBoxes, MAX_BOXES));
  const total = screen.seenTotalBoxes;
  const sentTotal = total !== undefined && total !== null;
  const staleTotal = sentTotal && Number(total) !== liveBoxes;
  const stale = staleSeen || staleTotal;
  return { stale, sawRealTotal: sentTotal && !stale };
}

/** La intención de la petición, ya validada (`boxCount` 1..MAX_BOXES, `mix` normalizada). */
export interface BoxIntent {
  requestedMix: FlavorComposition[] | null;
  flavor?: FlavorKey;
  boxCount?: number;
  seenBoxCount?: unknown;
  /** De screenSawLiveBoxes: la pantalla enseñaba el total real vivo. */
  sawRealTotal: boolean;
}

/** Lo vivo en Seal. */
export interface LiveBoxes {
  /** Composición de las líneas recurrentes (las cajas reales, sin recortar). */
  composition: FlavorComposition[];
  /** Sabor de la línea principal, para una sub sin composición legible. */
  flavor: FlavorKey;
  /** Cajas reales de las líneas o, sin líneas, las de la variante principal. Null si no se
   *  sabe: el llamador ya ha respondido `box_count_unknown` donde haría falta. */
  boxCount: number | null;
}

/**
 * La composición que pide la petición. Las reglas de siempre, más la bajada del caso 3:
 *
 *   - `mix` manda: su suma ES el objetivo.
 *   - `flavor`: todo de ese sabor, con `boxCount` o con las cajas vivas.
 *   - `boxCount` solo: cambio de cajas, repartiendo la mezcla en proporción (resplit), o:
 *     GUARDA >MAX_BOXES (aviso de Kiko, 23-ago-2026). Sobre una sub de más de 8 cajas, el
 *     `boxCount` que es el recorte que enseñaba la pantalla (8 en las pantallas desde el
 *     1-dic-2026, que mandan `seenBoxCount`; 6 en una pestaña de antes, que no lo manda) es un
 *     cambio de SOLO frecuencia: la composición viva, intacta (el espejo). Sin esta guarda le
 *     partiríamos el envío y el cobro con la verificación en verde. Desde el 1-dic-2026 NO
 *     aplica cuando la pantalla mandó el total real (`sawRealTotal`): ese 8 es una bajada de
 *     verdad a 8 cajas, y lo es precisamente porque solo lo manda una pantalla que enseñaba
 *     las 12 y ofrecía bajar.
 *   - Nada de eso: solo frecuencia, la composición viva tal cual.
 */
export function targetCompositionFor(intent: BoxIntent, live: LiveBoxes): FlavorComposition[] {
  if (intent.requestedMix) return intent.requestedMix;
  if (intent.flavor !== undefined) {
    return [{ flavor: intent.flavor, boxes: intent.boxCount ?? live.boxCount! }];
  }
  if (intent.boxCount !== undefined) {
    const clampShown =
      intent.seenBoxCount === undefined || intent.seenBoxCount === null ? BOX_CLAMP_BEFORE_2026_12 : MAX_BOXES;
    if (mixBoxCount(live.composition) > MAX_BOXES && intent.boxCount === clampShown && !intent.sawRealTotal) {
      return live.composition;
    }
    // Box-count-only change. resplitOnBoxChange is identity for a single flavor and
    // proportional (largest remainder, deterministic) for a mix, so a legacy client
    // can move boxes without destroying the customer's split.
    return live.composition.length
      ? resplitOnBoxChange(live.composition, intent.boxCount)
      : [{ flavor: live.flavor, boxes: intent.boxCount }];
  }
  // Frequency-only change: keep the composition exactly as it is.
  return live.composition.length ? live.composition : [{ flavor: live.flavor, boxes: live.boxCount! }];
}

/**
 * FUERA DE RANGO. ¿Hay que parar este cambio de composición (409 `box_count_out_of_range`,
 * antes de tarificar o escribir) porque la sub tiene más cajas de las que la escalera sabe
 * tarificar? Sí: la escalera no tarifica más de MAX_BOXES (ladderTotalCents lanza) y, con
 * las mismas 9, 12 o 24 cajas, cambiar de sabor no tiene precio que preservar desde aquí.
 *
 * Salvo la bajada del caso 3 (1-dic-2026): una pantalla que enseñaba el total real vivo pide
 * 1..MAX_BOXES cajas, menos de las que tiene. Es otro número de cajas, y ese número sí tiene
 * precio de catálogo. Un cambio de solo frecuencia no llega aquí: es el espejo, sin
 * composición nueva.
 */
export function compositionOutOfRange(change: {
  compositionChanged: boolean;
  liveBoxes: number;
  targetBoxes: number;
  sawRealTotal: boolean;
}): boolean {
  if (!change.compositionChanged || change.liveBoxes <= MAX_BOXES) return false;
  const downToLadder =
    change.sawRealTotal &&
    Number.isInteger(change.targetBoxes) &&
    change.targetBoxes >= 1 &&
    change.targetBoxes <= MAX_BOXES &&
    change.targetBoxes < change.liveBoxes;
  return !downToLadder;
}
