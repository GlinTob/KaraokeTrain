// modules/karaoke-scoring.js
// Evaluación PURA de afinación por frame (sin DOM ni estado de módulo).
// Se usa en karaoke.js → accumulateScore() y se prueba con Node
// (scripts/test-audio.mjs).

/**
 * Evalúa una frecuencia detectada contra una nota MIDI objetivo con una
 * tolerancia expresada en CENTS (misma unidad que getPentagramTolerance()).
 *
 * No redondea la frecuencia a semitono entero: mide la desviación real en
 * cents respecto a la nota objetivo. Una frecuencia no válida (silencio,
 * `freq <= 0`, `NaN`) o un objetivo sin MIDI finito devuelven `null` (no hay
 * evaluación de afinación).
 *
 * @param {number} freq Frecuencia detectada en Hz.
 * @param {number} targetMidi MIDI objetivo (p. ej. 69 = A4 = 440 Hz).
 * @param {number} tolCents Tolerancia en cents (p. ej. 30 = ⚠️0,3 semitonos).
 * @returns {{ ok: boolean, centsDiff: number, userMidi: number } | null}
 */
export function evaluatePitchFrame(freq, targetMidi, tolCents) {
  if (!Number.isFinite(freq) || freq <= 0) return null;
  if (!Number.isFinite(targetMidi)) return null;
  if (!Number.isFinite(tolCents) || tolCents < 0) return null;

  const userMidi = 12 * Math.log2(freq / 440) + 69;
  const centsDiff = Math.abs(userMidi - targetMidi) * 100;
  return { ok: centsDiff <= tolCents, centsDiff, userMidi };
}
