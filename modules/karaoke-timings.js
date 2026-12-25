// modules/karaoke-timings.js
// Funciones PURAS de temporizaci🎤n de letras del monitor de karaoke.
// Sin DOM ni estado de m⚠️dulo: se pueden probar con Node (scripts/test-audio.mjs).

/**
 * Reparte uniformemente los tiempos de l⚠️neas y palabras de los segmentos que
 * llegan SIN tiempos reales (letra plana): los renglones se reparten a lo
 * largo de la duraci📝n total y las palabras dentro de cada rengl📝n, para que
 * el canvas pinte las barras y el teleprompter ilumine palabra por palabra.
 *
 * Los segmentos con todas sus palabras con `start`/`startTime` y `end` reales
 * (`end > start`) se devuelven tal cual, respetando sus silencios.
 *
 * @param {Array} segments Segmentos normalizados (pueden no traer `words[]`).
 * @param {number} totalDuration Duraci⚠️n total de la pista en segundos.
 * @returns {Array} Nuevos segmentos con tiempos, o `segments` sin tocar si no
 *   hay datos v⚠️lidos o duraciín utilizable.
 */
export function computeTextLineTimings(segments, totalDuration) {
  if (!Array.isArray(segments) || !segments.length) return segments;

  // Si no hay duraci⚠️n v⚠️lida del track, no repartir: devolver tal cual para
  // no destruir los tiempos reales ya calculados por el analizador (B1/M2).
  if (!(Number.isFinite(totalDuration) && totalDuration > 1)) return segments;

  return segments.map((seg, i) => {
    // segmentos sin words[] (letra plana) o con words vac⚠️o → null
    const rawWords = (Array.isArray(seg.words) && seg.words.length)
      ? seg.words
      : null;

    // Determina si una palabra tiene tiempo real usando `start` o `startTime`
    const wordHasRealTime = (w) => Number.isFinite(w.start) || Number.isFinite(w.startTime);
    const wordEndIsAfterStart = (w) => {
      const start = Number.isFinite(w.start) ? w.start : Number.isFinite(w.startTime) ? w.startTime : 0;
      return Number.isFinite(w.end) && w.end > start;
    };

    // Todas las palabras con tiempos reales (con fallback a startTime) → se
    // respeta el segmento tal cual (no tocar silencios).
    const allWordsHaveRealTimes = rawWords
      ? rawWords.every(w => wordHasRealTime(w) && wordEndIsAfterStart(w))
      : false;

    // Rango del segmento (l🎤nea) dentro de la pista.
    const usable = Math.max(2, totalDuration - 1.0);
    const step = usable / segments.length;
    const lineStart = 0.5 + i * step;
    const lineEnd = 0.5 + (i + 1) * step;

    if (allWordsHaveRealTimes && rawWords) {
      return seg;
    }

    // Sin tiempos reales por palabra (o algunos faltan): respetar los que
    // existan y rellenar solo los que faltan dentro del rango [lineStart, lineEnd].
    let words = [];
    if (rawWords) {
      const hasTime = (w) => {
        const s = Number.isFinite(w.start) ? w.start : Number.isFinite(w.startTime) ? w.startTime : null;
        const e = Number.isFinite(w.end) ? w.end : null;
        return s !== null && e !== null && e > s;
      };

      // Duraciín mínima y gap mínimo iguales a Estudio (MIN_WORD_DURATION =
      // 0.1 s, MIN_WORD_GAP = 0.01 s) para no generar barras diminutas en el
      // pentagrama. Las palabras con tiempo real se respetan tal cual.
      const MIN_WORD_DURATION = 0.1;
      const MIN_WORD_GAP = 0.01;

      let cursor = lineStart;
      const n = rawWords.length;
      words = rawWords.map((w, index) => {
        const s = Number.isFinite(w.start) ? w.start : Number.isFinite(w.startTime) ? w.startTime : null;
        const e = Number.isFinite(w.end) ? w.end : null;

        if (s !== null && e !== null && e > s) {
          // Tiempo real: respetarlo, pinzado al segmento, y avanzar cursor.
          const start = Math.max(lineStart, Math.min(lineEnd, s));
          const end = Math.max(lineStart, Math.min(lineEnd, e));
          cursor = Math.max(cursor, end);
          return {
            word: w.word || w.text || "",
            text: w.text || w.word || "",
            start,
            end,
            midi: Number.isFinite(w.midi) ? w.midi : null,
            parte: w.parte || seg.parte || "P1"
          };
        }

        // Sin tiempo real: asignar duraciín mínima dentro del segmento.
        // Todas las palabras reciben la misma duraciín mínima. La última
        // palabra NO recibe un trato especial que le asigne todo el tiempo
        // restante de la línea (eso crearía barras desproporcionadas en cada
        // última palabra de cada línea). El resto de la línea queda en
        // silencio si sobra tiempo.
        let end = cursor + MIN_WORD_DURATION;
        if (end > lineEnd - MIN_WORD_GAP) {
          end = lineEnd - MIN_WORD_GAP;
        }
        if (end <= cursor) end = cursor + MIN_WORD_GAP;
        const start = cursor;
        cursor = end + MIN_WORD_GAP;
        return {
          word: w.word || w.text || "",
          text: w.text || w.word || "",
          start,
          end: end > start ? end : start + MIN_WORD_DURATION,
          midi: Number.isFinite(w.midi) ? w.midi : null,
          parte: w.parte || seg.parte || "P1"
        };
      });
    }

    return {
      start: Math.round(lineStart * 1000) / 1000,
      end: Math.round(lineEnd * 1000) / 1000,
      text: seg.text || words.map(w => w.word).join(" "),
      parte: seg.parte || words[0]?.parte || "P1",
      // P10: sin nota real se propaga null (no MIDI 60 inventado).
      midi: Number.isFinite(seg.midi)
        ? seg.midi
        : (Number.isFinite(words[0]?.midi) ? words[0].midi : null),
      words
    };
  });
}
