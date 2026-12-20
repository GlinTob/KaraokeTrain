// scripts/test-audio.mjs
// Tests unitarios de funciones de audio puras (sin build, sin framework).
// Correr con: node scripts/test-audio.mjs

// Mock mínimo de entorno de navegador para que Node pueda cargar módulos
// que importan config.js / karaoke.js (usan `window`). No afecta la app real.
if (typeof window === 'undefined') {
  const listeners = {};
  globalThis.window = {
    addEventListener: (type, handler) => {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(handler);
    },
    removeEventListener: (type, handler) => {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((h) => h !== handler);
    },
    dispatchEvent: (event) => {
      const type = event.type || event;
      (listeners[type] || []).forEach((h) => h(event));
    },
  };
}

async function main() {
  const assert = await import('node:assert');

  const {
    noteToFrequency,
    frequencyToMidi,
    midiToNoteName,
    frequencyToNoteName,
  } = await import('../modules/afinador.js');

  const {
    rmsOfAudioBuffer,
    singingRmsOfBuffer,
    computeVoiceNormGain,
    peakOfBuffer,
    applyStaticGain,
  } = await import('../modules/karaoke.js');

  // --- Mock mínimo de AudioBuffer (solo lo que usan estas funciones) ---
  function crearBufferMock(samples, sampleRate = 44100) {
    const data = new Float32Array(samples);
    return {
      numberOfChannels: 1,
      length: data.length,
      duration: data.length / sampleRate,
      sampleRate,
      getChannelData: () => data,
    };
  }

  let pasados = 0;
  let fallidos = 0;

  function test(nombre, fn) {
    try {
      fn();
      pasados++;
      console.log(`✅ ${nombre}`);
    } catch (err) {
      fallidos++;
      console.error(`❌ ${nombre}: ${err.message}`);
    }
  }

  function cercaDe(actual, esperado, tol = 1e-6) {
    assert.ok(
      Math.abs(actual - esperado) <= tol,
      `esperaba ~${esperado}, obtuve ${actual}`
    );
  }

  // ---------- afinador.js ----------
  test('noteToFrequency: A4 = 440 Hz', () => {
    cercaDe(noteToFrequency('A4'), 440);
  });

  test('noteToFrequency: E2 ≈ 82.41 Hz', () => {
    cercaDe(noteToFrequency('E2'), 82.41, 0.01);
  });

  test('noteToFrequency: nota inválida devuelve E2 (82.41 Hz)', () => {
    assert.strictEqual(noteToFrequency('XYZ'), 82.41);
  });

  test('frequencyToMidi: 440 Hz = 69', () => {
    assert.strictEqual(frequencyToMidi(440), 69);
  });

  test('frequencyToMidi: 0, negativo o NaN devuelven null', () => {
    assert.strictEqual(frequencyToMidi(0), null);
    assert.strictEqual(frequencyToMidi(-10), null);
    assert.strictEqual(frequencyToMidi(NaN), null);
  });

  test('midiToNoteName: 69 = A4', () => {
    assert.strictEqual(midiToNoteName(69), 'A4');
  });

  test('frequencyToNoteName: 440 = A4', () => {
    assert.strictEqual(frequencyToNoteName(440), 'A4');
  });

  // ---------- karaoke.js ----------
  test('rmsOfAudioBuffer: silencio = 0', () => {
    const buf = crearBufferMock([0, 0, 0, 0]);
    assert.strictEqual(rmsOfAudioBuffer(buf), 0);
  });

  test('rmsOfAudioBuffer: tono constante 0.5 = 0.5', () => {
    const buf = crearBufferMock([0.5, 0.5, 0.5]);
    assert.strictEqual(rmsOfAudioBuffer(buf), 0.5);
  });

  test('computeVoiceNormGain: silencio = 1 (no amplificar ruido de fondo)', () => {
    const buf = crearBufferMock(new Array(44100).fill(0));
    assert.strictEqual(computeVoiceNormGain(buf), 1);
  });

  test('computeVoiceNormGain: voz baja se satura en ×16', () => {
    const buf = crearBufferMock(new Array(44100).fill(0.002));
    assert.strictEqual(computeVoiceNormGain(buf), 16);
  });

  test('computeVoiceNormGain: voz normal ≈ 0.06 / rms', () => {
    const rms = 0.03;
    const buf = crearBufferMock(new Array(44100).fill(rms));
    cercaDe(computeVoiceNormGain(buf), 0.06 / rms);
  });

  test('peakOfBuffer: captura pico absoluto (negativo o positivo)', () => {
    const buf = crearBufferMock([-0.8, 0.3, 0.5]);
    cercaDe(peakOfBuffer(buf), 0.8);
  });

  test('applyStaticGain: multiplica in-place', () => {
    const data = new Float32Array([0.1, 0.2, 0.3]);
    const buf = crearBufferMock(data);
    applyStaticGain(buf, 2);
    cercaDe(buf.getChannelData(0)[0], 0.2);
    cercaDe(buf.getChannelData(0)[2], 0.6);
  });

  test('applyStaticGain: gain = 1 no modifica nada', () => {
    const data = new Float32Array([0.1, 0.2]);
    const buf = crearBufferMock(data);
    applyStaticGain(buf, 1);
    cercaDe(buf.getChannelData(0)[1], 0.2);
  });

  // ---------- karaoke-timings.js ----------
  const { computeTextLineTimings } = await import('../modules/karaoke-timings.js');

  test('computeTextLineTimings: letra plana sin words[] no lanza y reparte líneas', () => {
    const segs = [{ text: 'Hola mundo' }, { text: 'Segunda línea' }];
    const out = computeTextLineTimings(segs, 10);
    assert.strictEqual(out.length, 2);
    assert.ok(Number.isFinite(out[0].start) && Number.isFinite(out[0].end));
    assert.ok(out[0].end > out[0].start);
    assert.ok(out[1].start >= out[0].end - 1e-9);
    assert.deepStrictEqual(out[0].words, []);
  });

  test('computeTextLineTimings: segmentos con words vacío no lanzan', () => {
    const segs = [{ text: '', words: [] }, { text: 'Sigo', words: [] }];
    const out = computeTextLineTimings(segs, 8);
    assert.strictEqual(out.length, 2);
    assert.deepStrictEqual(out[0].words, []);
  });

  test('computeTextLineTimings: respeta tiempos reales por palabra', () => {
    const seg = {
      text: 'uno dos',
      start: 1,
      end: 3,
      words: [
        { word: 'uno', start: 1, end: 1.8 },
        { word: 'dos', start: 2, end: 3 }
      ]
    };
    const out = computeTextLineTimings([seg], 30);
    assert.strictEqual(out[0], seg);
  });

  test('computeTextLineTimings: reparte palabras sin tiempos dentro del renglón', () => {
    const segs = [{ text: 'uno dos', words: [{ word: 'uno' }, { word: 'dos' }] }];
    const out = computeTextLineTimings(segs, 6);
    assert.strictEqual(out[0].words.length, 2);
    assert.ok(out[0].words[1].start >= out[0].words[0].start);
    assert.ok(out[0].words[1].end <= out[0].end + 1e-9);
    assert.ok(out[0].words[1].end > out[0].words[0].start);
  });

  test('computeTextLineTimings: sin duración válida devuelve la misma referencia', () => {
    const segs = [{ text: 'Hola', words: [] }];
    assert.strictEqual(computeTextLineTimings(segs, NaN), segs);
    assert.strictEqual(computeTextLineTimings(segs, 1), segs);
    assert.strictEqual(computeTextLineTimings([], 10).length, 0);
  });

  // ---------- karaoke-scoring.js ----------
  const { evaluatePitchFrame } = await import('../modules/karaoke-scoring.js');

  test('evaluatePitchFrame: 440 Hz contra A4 (69) es afinado', () => {
    const r = evaluatePitchFrame(440, 69, 30);
    assert.ok(r && r.ok === true);
    assert.ok(r.centsDiff < 1e-6);
  });

  test('evaluatePitchFrame: tolerancia en CENTS, no en semitonos', () => {
    // 445 Hz ≈ +19.6 cents de A4 → dentro de 30 cents.
    assert.strictEqual(evaluatePitchFrame(445, 69, 30).ok, true);
    // 448 Hz ≈ +31.2 cents de A4 → fuera de 30 cents.
    assert.strictEqual(evaluatePitchFrame(448, 69, 30).ok, false);
    // A#4 (466.16 Hz) está a 100 cents de A4 → fuera con tol 30.
    assert.strictEqual(evaluatePitchFrame(466.16, 69, 30).ok, false);
    // Tolerancia amplia de 150 cents sí la acepta.
    assert.strictEqual(evaluatePitchFrame(466.16, 69, 150).ok, true);
  });

  test('evaluatePitchFrame: objetivo MIDI no finito no se evalúa', () => {
    assert.strictEqual(evaluatePitchFrame(440, null, 30), null);
    assert.strictEqual(evaluatePitchFrame(440, undefined, 30), null);
    assert.strictEqual(evaluatePitchFrame(440, NaN, 30), null);
  });

  test('evaluatePitchFrame: silencio/frecuencia inválida no se evalúa', () => {
    assert.strictEqual(evaluatePitchFrame(0, 69, 30), null);
    assert.strictEqual(evaluatePitchFrame(-10, 69, 30), null);
    assert.strictEqual(evaluatePitchFrame(NaN, 69, 30), null);
    assert.strictEqual(evaluatePitchFrame(440, 69, NaN), null);
  });

  // ---------- resumen ----------
  console.log(`\n${pasados} pasados, ${fallidos} fallidos`);
  process.exitCode = fallidos > 0 ? 1 : 0;
}

main();
