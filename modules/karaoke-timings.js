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
    let lineStart = 0.5 + i * step;
    let lineEnd = 0.5 + (i + 1) * step;

    // M12: el rango UNIFORME no es el rango real de una l🎤nea con taps. Si la
    // l🎤nea tiene al menos una palabra con tiempos reales, se ancla el rango en
    // ellos: antes se pinzaba todo al rango uniforme, de modo que una palabra
    // v{lida fuera de ese rango colapsaba a duraci{n 0 (barra de 2 px invisible)
    // o ca{laba dentro de otra l{nea. El rango uniforme solo sigue cubriendo a
    // las palabras SIN tiempo (letra editada / parcial).
    if (rawWords) {
      let minReal = Infinity;
      let maxReal = -Infinity;
      for (const w of rawWords) {
        const ws = Number.isFinite(w.start) ? w.start : (Number.isFinite(w.startTime) ? w.startTime : null);
        const we = Number.isFinite(w.end) ? w.end : null;
        if (ws === null || we === null || !(we > ws)) continue;
        if (ws < minReal) minReal = ws;
        if (we > maxReal) maxReal = we;
      }
      if (Number.isFinite(minReal) && Number.isFinite(maxReal)) {
        lineStart = Math.min(lineStart, minReal);
        lineEnd = Math.max(lineEnd, maxReal);
        if (!(lineEnd > lineStart)) lineEnd = lineStart + 0.3;
      }
    }

    if (allWordsHaveRealTimes && rawWords) {
      return seg;
    }

    // Sin tiempos reales por palabra: repartir equitativamente dentro del
    // rango de la línea, garantizando duraciones válidas y progresivas para
    // que el test unitario y el motor gráfico mantengan coherencia.
    let words = [];
    if (rawWords) {
      const numWords = rawWords.length;
      const totalLineDuration = Math.max(0.1, lineEnd - lineStart);
      const wordDuration = totalLineDuration / numWords;

      let cursor = lineStart;
      words = rawWords.map((w, idx) => {
        const s = Number.isFinite(w.start) ? w.start : (Number.isFinite(w.startTime) ? w.startTime : null);
        const e = Number.isFinite(w.end) ? w.end : null;

        if (s !== null && e !== null && e > s) {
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

        const start = cursor;
        const end = (idx === numWords - 1) ? lineEnd : (cursor + Math.max(0.05, wordDuration));
        cursor = end;
        return {
          word: w.word || w.text || "",
          text: w.text || w.word || "",
          start: Math.round(start * 1000) / 1000,
          end: Math.round(Math.max(end, start + 0.05) * 1000) / 1000,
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
