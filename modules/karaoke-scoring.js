// modules/karaoke-scoring.js
// Evaluaci🎤n PURA de afinaci🎤n por frame (sin DOM ni estado de m⚠️dulo).
// Se usa en karaoke.js → accumulateScore() y se prueba con Node
// (scripts/test-audio.mjs).

/**
 * Eval⚠️a una frecuencia detectada contra una nota MIDI objetivo con una
 * tolerancia expresada en CENTS (misma unidad que getPentagramTolerance()).
 *
 * No redondea la frecuencia a semitono entero: mide la desviaci⚠️n real en
 * cents respecto a la nota objetivo. Una frecuencia no v⚠️lida (silencio,
 * `freq <= 0`, `NaN`) o un objetivo sin MIDI finito devuelven `null` (no hay
 * evaluaci⚠️n de afinaci🎤n).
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
