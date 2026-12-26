import { getAudioController, destroyAudioController } from './audio-controller.js?v=3';
import { $, toast, safeAdd } from './utils.js?v=2';
import { getSelectedMicId } from './config.js?v=15';

/**
 * AFINADOR VOCAL — eje vertical fijo, punto ne🎤n, chispas, explosi🎤n y ondas
 */

const state = {
  isRecording: false
};

let afinadorVisual = null;
let pitchLoopTimeout = null;
let pitchLoopRetries = 0; // M4: tope de reintentos si el worker est🔊 terminado
let audioContext = null;
let analyser = null;
let stream = null;
let recordingSession = 0;
// Caché de selectores DOM del afinador (evita consultas por frame en el bucle de pitch).
let _elNoteDisplay = null;
let _elCentsDisplay = null;
let _elGuideText = null;
let _elTargetNote = null;
let _elDifficulty = null;

function _ensureAfinadorElements() {
  if (!_elNoteDisplay) _elNoteDisplay = $('currentNoteDisplay');
  if (!_elCentsDisplay) _elCentsDisplay = $('centsDisplay');
  if (!_elGuideText) _elGuideText = $('guideText');
  if (!_elTargetNote) _elTargetNote = $('targetNote');
  if (!_elDifficulty) _elDifficulty = $('afinadorDifficulty');
}

// T1: guard de reentrada del arranque (evita que dos startAfinador() se
// pisen: stream/contexto compartidos → stream hu⚠️rfano con LED encendido).
let afinadorStartInFlight = false;
// FIX #12: pitchBuffer ahora se crea dentro de startAfinador() para que cada
// sesi⚠️n tenga su propio buffer y no haya riesgo de race conditions si se
// invocara el afinador dos veces (defensivo). El m🎤dulo solo mantiene la
// referencia de cleanup.

// FIX #17: puerta de sostenimiento. El detector es "crudo": con ruido
// ambiente puede devolver un pitch falso en frames sueltos. No mostramos
// nada hasta tener N frames dentro de ⚠️6% del PRIMER valor del run (la voz
// se queda cerca del ancla; el ruido se aleja y reinicia). Adem⚠️s, una nota
// confirmada sobrevive a vac⚠️os cortos (respiro) pero se oculta en cuanto un
// frame entra con un pitch distinto (no mostrar la nota obsoleta).
const PITCH_SUSTAIN = {
  requiredHits: 5,  // frames del mismo run (ancla) para CONFIRMAR la nota
  maxHoldMisses: 4, // vac⚠️os permitidos (≈ 100-200 ms) antes de limpiar
  tolerance: 0.06   // ⚠️6 % (~1 semitono) vs. el ancla del run
};

let sustain = { anchor: -1, hits: 0, misses: 0, confirmedFreq: -1 };

// Tamaño del pool de buffers de frame (2048 muestras, el fftSize del analizador).
const PITCH_FRAME_POOL_SIZE = 4;

// Filtro de paso-alto (high-pass) para eliminar ruido grave antes de detectar pitch.
// Corte a 80 Hz: elimina viento, zumbido el🎤ctrico y golpes de mic sin afectar la voz.
const HPF_CUTOFF_HZ = 80;

/**
 * Aplica un filtro IIR de paso-alto de primer orden al buffer de audio.
 * Elimina frecuencias por debajo del corte (ruido grave, viento, zumbidos).
 * Modifica el buffer in-place y lo devuelve. `hpfState` es el estado del filtro
 * de la sesión actual (evita race conditions entre sesiones).
 */
function aplicarPasoAlto(buffer, sampleRate, corteHz = HPF_CUTOFF_HZ, hpfState) {
  const fs = sampleRate || 44100;
  const fc = corteHz;
  const alpha = Math.exp(-2 * Math.PI * fc / fs);

  // Reiniciar estado si cambi⚠️ el sampleRate o es la primera llamada
  if (!hpfState || hpfState.sampleRate !== fs) {
    hpfState.xPrev = 0;
    hpfState.yPrev = 0;
    hpfState.alpha = alpha;
    hpfState.sampleRate = fs;
  } else if (Math.abs(hpfState.alpha - alpha) > 1e-6) {
    hpfState.alpha = alpha;
  }

  let xPrev = hpfState.xPrev;
  let yPrev = hpfState.yPrev;

  for (let i = 0; i < buffer.length; i++) {
    const x = buffer[i];
    const y = x - xPrev + alpha * yPrev;
    buffer[i] = y;
    xPrev = x;
    yPrev = y;
  }

  hpfState.xPrev = xPrev;
  hpfState.yPrev = yPrev;

  return buffer;
}

function resetSustain() {
  sustain = { anchor: -1, hits: 0, misses: 0, confirmedFreq: -1 };
}

// ==========================================================
// SONIDOS GU⚠️A (tono objetivo 4-5 s + check corto al afinar)
// ==========================================================

let sfxCtx = null;
let activeGuide = null;

function getSfxCtx() {
  if (!sfxCtx) {
    sfxCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (sfxCtx.state === 'suspended') {
    sfxCtx.resume().catch(() => {});
  }
  return sfxCtx;
}

function stopGuideTone() {
  if (activeGuide) {
    try {
      activeGuide.oscs.forEach(o => { try { o.stop(0); } catch (e) {} });
      activeGuide.gain.disconnect();
    } catch (e) {}
    activeGuide = null;
  }
}

// Tono gu⚠️a de la nota objetivo (seno + octava suave, con envolvente de
// entrada/salida para no chasquear). Dura 4.5 s.
export async function playGuideTone(freq, seconds = 4.5) {
  if (!freq || freq <= 0) return;
  try {
    stopGuideTone();
    const ctx = getSfxCtx();
    // Esperar el resume: sin esto los primeros ~200 ms salen mudos.
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (e) {}
    }
    // B6: si el resume fall❌(pol⚠️tica de autoplay / contexto cerrado), NO
    // programar el tono: sonar⚠️a mudo y llegar📝a de golpe y tarde cuando el
    // contexto se reanude en el pr📝ximo gesto.
    if (ctx.state !== 'running') {
      toast('El navegador bloqueó el audio. Haz clic en cualquier lugar para habilitar el sonido del afinador.', 'warn');
      return;
    }
    const t0 = ctx.currentTime + 0.05;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.25, t0 + 0.3);
    gain.gain.setValueAtTime(0.25, t0 + Math.max(0.35, seconds - 0.8));
    gain.gain.linearRampToValueAtTime(0.0001, t0 + seconds);
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.value = freq * 2;
    const g2 = ctx.createGain();
    g2.gain.value = 0.08;
    osc.connect(gain);
    osc2.connect(g2);
    g2.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc2.start(t0);
    osc.stop(t0 + seconds + 0.1);
    osc2.stop(t0 + seconds + 0.1);
    activeGuide = { oscs: [osc, osc2], gain };
    console.log(`�⚠️ Tono gu⚠️a: ${frequencyToNoteName(freq)} (${freq.toFixed(1)} Hz, ${seconds}s)`);
  } catch (e) {
    console.warn('No se pudo reproducir el tono guú:', e);
  }
}

// Check corto al llegar a la nota objetivo (dos blips ascendentes).
export async function playCheckSound() {
  try {
    const ctx = getSfxCtx();
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (e) {}
    }
    // B6: 📝dem playGuideTone — sin contexto "running" el check llegar📝a tarde.
    if (ctx.state !== 'running') {
      toast('El navegador bloqueó el audio. Haz clic en cualquier lugar para habilitar el sonido del afinador.', 'warn');
      return;
    }
    const t0 = ctx.currentTime + 0.02;
    [[880, 0, 0.12], [1318.5, 0.1, 0.22]].forEach(([f, off, dur]) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0 + off);
      g.gain.linearRampToValueAtTime(0.2, t0 + off + 0.02);
      g.gain.linearRampToValueAtTime(0.0001, t0 + off + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      // M9: ANTES se hacía g.disconnect() en este mismo tick, pero
      // osc.start() está programado en el futuro (t0 + off): el gain quedaba
      // desconectado ANTES de sonar y el "check" de afinación NUNCA se oía.
      // Se desconecta al terminar el oscilador (onended).
      osc.onended = () => {
        try { g.disconnect(); } catch (e) {}
      };
      osc.start(t0 + off);
      osc.stop(t0 + off + dur + 0.05);
    });
  } catch (e) {
    console.warn('No se pudo reproducir el check:', e);
  }
}

// Flujo del tono guú: primero se muestra el mensaje y luego suena la nota.
// Se dispara al elegir una nota o al pulsar "Repetir sonido"; NUNCA al
// pulsar "Iniciar".
const GUIDE_TONE_SECONDS = 4.5;
const GUIDE_INTRO_DELAY_MS = 600;
const GUIDE_MESSAGE_HOLD_MS = 300;
let guideStartTimeout = null;
let guideMessageTimeout = null;
let guideButtonTimeout = null;
let guideMessageUntil = 0;

function getTargetNoteLabel() {
  const el = $('targetNote');
  if (!el) return 'la nota objetivo';
  const option = el.options?.[el.selectedIndex];
  const label = (option?.textContent || el.value || '').trim();
  return label || 'la nota objetivo';
}

function setGuideMessage(text) {
  const guideText = $('guideText');
  if (!guideText) return;
  guideText.textContent = text;
  guideText.className = 'guide-text state-guide';
}

function cancelGuideFlow() {
  if (guideStartTimeout) {
    clearTimeout(guideStartTimeout);
    guideStartTimeout = null;
  }
  if (guideMessageTimeout) {
    clearTimeout(guideMessageTimeout);
    guideMessageTimeout = null;
  }
  if (guideButtonTimeout) {
    clearTimeout(guideButtonTimeout);
    guideButtonTimeout = null;
  }
  guideMessageUntil = 0;
  $('repeatGuideBtn')?.classList.remove('playing');
}

export function repeatGuideSound() {
  const targetNoteEl = $('targetNote');
  const note = targetNoteEl?.value || 'E2';

  // Un nuevo disparo reemplaza al anterior (otra nota o clic repetido).
  cancelGuideFlow();
  stopGuideTone();

  // Desbloquear el audio dentro del gesto del usuario; el tono real suena
  // despu⚠️s del mensaje (600 ms) para que se lea la indicaci🔊n.
  try { getSfxCtx(); } catch (e) {}

  setGuideMessage(`Este es el sonido de la nota ${getTargetNoteLabel()}, escucha y repite.`);
  const totalMs = GUIDE_INTRO_DELAY_MS + GUIDE_TONE_SECONDS * 1000 + GUIDE_MESSAGE_HOLD_MS;
  guideMessageUntil = Date.now() + totalMs;

  const btn = $('repeatGuideBtn');
  if (btn) {
    btn.classList.add('playing');
    guideButtonTimeout = setTimeout(() => {
      btn.classList.remove('playing');
      guideButtonTimeout = null;
    }, totalMs);
  }

  guideStartTimeout = setTimeout(() => {
    guideStartTimeout = null;
    playGuideTone(noteToFrequency(note), GUIDE_TONE_SECONDS);
  }, GUIDE_INTRO_DELAY_MS);

  guideMessageTimeout = setTimeout(() => {
    guideMessageTimeout = null;
    guideMessageUntil = 0;
    // Sin micr⚠️fono activo, volver al mensaje de reposo. Con micr⚠️fono, el
    // bucle de detecci⚠️n retoma el texto en el siguiente frame.
    if (!state.isRecording) {
      const guideText = $('guideText');
      if (guideText) {
        guideText.textContent = 'Esperando voz...';
        guideText.className = 'guide-text';
      }
    }
  }, totalMs);
}

// ==========================================================
// UTILIDADES MUSICALES
// ==========================================================

function frequencyToCentsOff(freq, targetFreq) {
  return 1200 * Math.log2(freq / targetFreq);
}

export function noteToFrequency(noteName) {
  const notes = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 };
  const match = noteName.match(/^([A-G]#?)(\d)$/);
  if (!match) {
    console.warn(`Nota inv⚠️lida para el afinador: "${noteName}". Se asume E2 (82.41 Hz).`);
    return 82.41;
  }
  const key = match[1];
  const octave = parseInt(match[2], 10);
  const semitonesFromA4 = (notes[key] - 9) + (octave - 4) * 12;
  return 440 * Math.pow(2, semitonesFromA4 / 12);
}

export function frequencyToMidi(freq) {
  // A1: sin guarda, freq=0 devolv💾a -Infinity y contaminaba los promedios.
  if (!Number.isFinite(freq) || freq <= 0) return null;
  return Math.round(69 + 12 * Math.log2(freq / 440));
}

export function midiToNoteName(midi) {
  if (!Number.isFinite(midi)) return '--';
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const safe = Math.round(midi);
  const name = names[((safe % 12) + 12) % 12];
  const octave = Math.floor(safe / 12) - 1;
  return `${name}${octave}`;
}

export function frequencyToNoteName(freq) {
  if (!freq || freq <= 0) return '--';
  return midiToNoteName(frequencyToMidi(freq));
}

// ==========================================================
// VISUAL PRINCIPAL
// ==========================================================

export class AfinadorVisual {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });

    this.width = 0;
    this.height = 0;
    this.dpr = window.devicePixelRatio || 1;

    this.currentFreq = -1;
    this.currentNote = '--';
    this.targetFreq = 82.41;
    this.cents = 0;
    this.maxCents = 30;

    this.markerOffset = 0;
    this.targetMarkerOffset = 0;

    // Nuevas propiedades para congelamiento sostenido
    this.lastStableCents = 0;
    this.stableCounter = 0;
    this.stableThreshold = 10; // ciclos consecutivos (~160ms) para considerar "sostenida"

    this.running = false;
    this.rafId = null;
    this.lastTime = 0;

    this.axisSparks = [];
    this.maxAxisSparks = 200;

    this.burstParticles = [];
    this.maxBurstParticles = 160;
    this.ripples = [];
    // Tope de ondas: sin tope, sostener la nota acumula ondas con shadowBlur
    // y el RAF se ralentiza hasta casi congelarse.
    this.maxRipples = 12;

    this.particleAccum = 0;
    this.rippleAccum = 0;
    this.glowPulse = 0;
    this.wasTuned = false;
    this.rippleCooldown = 0;

    this.colors = {
      bg: '#081226',
      axis: '#facc15',
      axisGlow: 'rgba(250, 204, 21, 0.28)',
      marker: '#22c55e',
      markerGlow: 'rgba(34, 197, 94, 0.95)',
      flat: '#3b82f6',
      sharp: '#f97316',
      text: '#f8fafc',
      textMuted: '#94a3b8',
      decoBlue: 'rgba(59, 130, 246, 0.18)',
      decoOrange: 'rgba(249, 115, 22, 0.18)',
      ripple: '#22c55e',
      grid: 'rgba(148, 163, 184, 0.07)'
    };

    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    // La pesta⚠️a del afinador suele estar oculta (display:none) al inicializar,
    // as⚠️ que el primer rect puede ser 0�0. El observer vuelve a medir cuando
    // se muestra; el evento resize de window no siempre se dispara al cambiar
    // de pesta⚠️a.
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(this.resize);
      this._resizeObserver.observe(this.canvas);
    }
    this.resize();

    // FIX perf: el color de fondo solo puede cambiar al cambiar el tema, as⚠️
    // que lo leemos con getComputedStyle ⚠️nicamente en ese momento (Mutation
    // Observer sobre data-theme), no en cada frame.
    this._themeObserver = new MutationObserver(() => this.updateThemeColors());
    this._themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });
    this.updateThemeColors();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    // Pesta⚠️a oculta: no tocar el bitmap (quedar⚠️a 0�0). Al mostrarse, el
    // ResizeObserver llama otra vez con el tamaáo real.
    if (rect.width < 1 || rect.height < 1) return;

    this.width = rect.width;
    this.height = rect.height;
    this.dpr = window.devicePixelRatio || 1;

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    // El tamaáo CSS lo fija .aguja-canvas (100% ⚠️ 100%). No escribir
    // style.width/height aqu⚠️: congelaba el canvas en el primer tamaáo.
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(this.dpr, this.dpr);
  }

  setTargetNote(noteName) {
    this.targetFreq = noteToFrequency(noteName);
  }

  setDifficulty(level) {
    const tolerances = {
      facil: 50,
      medio: 30,
      dificil: 15,
      experto: 5
    };
    this.maxCents = tolerances[level] || 30;
    // FIX #14: resetear el marcador y el contador de estabilidad al cambiar
    // de dificultad, para que el siguiente setPitch() calcule el offset con
    // el nuevo maxCents sin arrastrar valores de la escala anterior.
    this.targetMarkerOffset = 0;
    this.markerOffset = 0;
    this.stableCounter = 0;
  }

  setPitch(freq) {
    this.currentFreq = freq;

    if (!freq || freq <= 0 || !this.targetFreq) {
      this.currentNote = '--';
      this.cents = 0;
      this.targetMarkerOffset = 0;
      this.wasTuned = false;
      this.stableCounter = 0;
      return;
    }

    this.currentNote = frequencyToNoteName(freq);
    this.cents = frequencyToCentsOff(freq, this.targetFreq);

    // --- L�GICA DE CONGELAMIENTO (FREEZE) Y EFECTOS ---
    const isTuned = Math.abs(this.cents) <= this.maxCents * 0.35;

    if (isTuned) {
      const freshEntry = !this.wasTuned;
      if (freshEntry || this.rippleCooldown <= 0) {
        this.triggerTunedExplosion();
        this.triggerRipple();
        // Re-disparo cada 2 s (antes 0.8 s): con ondas de ~5 s de vida ya no
        // se acumulan decenas a la vez mientras se sostiene la nota.
        this.rippleCooldown = 2.0;
      }
      // El check suena SOLO al entrar afinado, no en cada re-disparo.
      if (freshEntry) playCheckSound();
      this.wasTuned = true;

      // Acumular ciclos consecutivos afinados
      this.stableCounter++;
      if (this.stableCounter >= this.stableThreshold) {
        // Congelar la posici⚠️n: no mover m⚠️s el marcador
        this.targetMarkerOffset = this.markerOffset; // mantener la posiciín actual
      } else {
        // Mover suavemente hacia la posici⚠️n objetivo
        const normalized = Math.max(-1, Math.min(1, this.cents / this.maxCents));
        const maxTravel = this.height * 0.22;
        this.targetMarkerOffset = -normalized * maxTravel;
      }
    } else {
      // Nota afuera de tono: reiniciar contador y mover hacia posici⚠️n actual
      this.wasTuned = false;
      this.stableCounter = 0;
      const normalized = Math.max(-1, Math.min(1, this.cents / this.maxCents));
      const maxTravel = this.height * 0.22;
      this.targetMarkerOffset = -normalized * maxTravel;
    }

    // --- FIN L⚠️GICA DE CONGELAMIENTO ---
  }

  triggerTunedExplosion() {
    const cx = this.width / 2;
    const cy = this.height * 0.55;

    for (let i = 0; i < 45; i++) {
      const angle = (Math.PI * 2 * i) / 45 + Math.random() * 0.12;
      const speed = 100 + Math.random() * 300;
      const color = Math.random() > 0.35 ? this.colors.marker : this.colors.axis;

      this.burstParticles.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0.8 + Math.random() * 0.5,
        maxLife: 1.5,
        size: 3 + Math.random() * 4,
        alpha: 1,
        color
      });
    }
    // Tope: la voz real oscila en el borde del umbral y re-dispara la
    // explosi🎤n a cada re-entrada; sin tope las part�culas crecen sin cota.
    if (this.burstParticles.length > this.maxBurstParticles) {
      this.burstParticles.splice(0, this.burstParticles.length - this.maxBurstParticles);
    }
  }

  triggerRipple() {
    const cx = this.width / 2;
    const cy = this.height * 0.55;

    // 3-4 ondas que abarcan 2/3 de la pantalla
    const rippleCount = 3 + Math.floor(Math.random() * 2);
    const maxRadius = Math.min(this.width, this.height) * (2 / 3);

    for (let i = 0; i < rippleCount; i++) {
      this.ripples.push({
        x: cx,
        y: cy,
        radius: i * 8,
        alpha: 0.85 - i * 0.08,
        baseAlpha: 0.85 - i * 0.08,
        lineWidth: 4 - i * 0.5,
        maxRadius: maxRadius * 1.3,
        // M�s r⚠️pidas (vida ~4-5 s en vez de ~8-9 s): menos ondas vivas a la vez.
        speed: 70 + Math.random() * 40
      });
    }
    if (this.ripples.length > this.maxRipples) {
      this.ripples.splice(0, this.ripples.length - this.maxRipples);
    }
  }

  spawnAxisSpark() {
    const cx = this.width / 2;
    const centerY = this.height * 0.55;

    const spreadY = this.height * 0.27;
    const y = centerY + (Math.random() - 0.5) * spreadY * 2;

    // M�s alcance: chispas que recorren hacia 2/3 de la pantalla (dentro del canvas)
    const targetDir = Math.random() > 0.5 ? 1 : -1;
    const targetDist = this.width * (0.28 + Math.random() * 0.18);
    const angle = (targetDir === 1 ? 0 : Math.PI) + (Math.random() - 0.5) * 0.9;

    const closeness = this.currentFreq > 0
      ? 1 - Math.min(1, Math.abs(this.cents) / Math.max(this.maxCents, 1))
      : 0;

    const speed = 25 + Math.random() * (60 + closeness * 80);

    let color = this.colors.axis;
    if (this.currentFreq > 0) {
      if (this.cents < -this.maxCents * 0.25) color = this.colors.flat;
      else if (this.cents > this.maxCents * 0.25) color = this.colors.sharp;
      else color = this.colors.marker;
    }

    // Vida proporcional a la distancia objetivo para mantener la velocidad actual (px/s)
    const horizontalFactor = Math.max(0.25, Math.abs(Math.cos(angle)));
    const life = (targetDist / (speed * horizontalFactor)) * (0.85 + Math.random() * 0.3);

    this.axisSparks.push({
      x: cx + (Math.random() - 0.5) * 3,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed * 0.35,
      life,
      maxLife: life,
      alpha: 1,
      size: 1.5 + Math.random() * 3.5,
      color
    });
  }

  update(dt) {
    const diff = this.targetMarkerOffset - this.markerOffset;
    this.markerOffset += diff * Math.min(1, dt * 9);

    this.glowPulse += dt * 5;

    if (this.rippleCooldown > 0) {
      this.rippleCooldown -= dt;
    }

    const closeness = this.currentFreq > 0
      ? 1 - Math.min(1, Math.abs(this.cents) / Math.max(this.maxCents, 1))
      : 0;

    if (this.currentFreq > 0) {
      // M�s chispas: tasa base m�s alta
      const sparkRate = 40 + closeness * 80;
      this.particleAccum += dt * sparkRate;

      while (this.particleAccum >= 1 && this.axisSparks.length < this.maxAxisSparks) {
        this.spawnAxisSpark();
        this.particleAccum -= 1;
      }
    } else {
      this.particleAccum = 0;
    }

    this.axisSparks = this.axisSparks.filter(p => {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.alpha = Math.max(0, p.life / p.maxLife);
      return p.life > 0;
    });

    this.burstParticles = this.burstParticles.filter(p => {
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.alpha = Math.max(0, p.life / p.maxLife);
      return p.life > 0;
    });

    // Ondas tipo agua: mucho m�s lentas y desvaneciíndose con la distancia
    this.ripples = this.ripples.filter(r => {
      r.radius += dt * (r.speed || 26);
      r.alpha = Math.max(0, (r.baseAlpha != null ? r.baseAlpha : 0.85) * (1 - r.radius / r.maxRadius));
      return r.alpha > 0.02 && r.radius < r.maxRadius;
    });
  }

  updateThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    this.colors.bg = cs.getPropertyValue('--bg-main').trim() || '#081226';
  }

  render() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const cx = w / 2;
    const cy = h * 0.55;

    ctx.clearRect(0, 0, w, h);

    // Fondo
    ctx.fillStyle = this.colors.bg;
    ctx.fillRect(0, 0, w, h);

    // Rejilla decorativa
    for (let i = 1; i < 10; i++) {
      const x = (w / 10) * i;
      ctx.strokeStyle = this.colors.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, h * 0.28);
      ctx.lineTo(x, h * 0.82);
      ctx.stroke();
    }

    // L�neas decorativas laterales
    ctx.strokeStyle = this.colors.decoBlue;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.22, h * 0.28);
    ctx.lineTo(cx - w * 0.22, h * 0.82);
    ctx.stroke();

    ctx.strokeStyle = this.colors.decoOrange;
    ctx.beginPath();
    ctx.moveTo(cx + w * 0.22, h * 0.28);
    ctx.lineTo(cx + w * 0.22, h * 0.82);
    ctx.stroke();

    // Eje/aguja fija
    ctx.save();
    ctx.shadowColor = this.colors.axisGlow;
    ctx.shadowBlur = 16;
    ctx.strokeStyle = this.colors.axis;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.18);
    ctx.lineTo(cx, h * 0.82);
    ctx.stroke();
    ctx.restore();

    // Marca objetivo
    ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.fillRect(cx - 38, cy - 10, 76, 20);

    // Ondas tipo agua. Sin shadowBlur: la sombra por onda es lo m�s caro del
    // frame y con ondas acumuladas congelaba el RAF al sostener la nota. El
    // brillo se finge con un segundo trazo ancho de baja alfa (barato).
    this.ripples.forEach(r => {
      ctx.strokeStyle = `rgba(34, 197, 94, ${r.alpha * 0.3})`;
      ctx.lineWidth = r.lineWidth + 6;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(34, 197, 94, ${r.alpha})`;
      ctx.lineWidth = r.lineWidth;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Chispas del eje
    // FIX: antes cada part�cula creaba su PROPIO createRadialGradient por frame
    // (hasta 450 part�culas), lo que hund�a el RAF y "congelaba" la animaci⚠️n
    // al sostener una nota. Ahora se dibujan dos arcos baratos (halo + n⚠️cleo).
    this.axisSparks.forEach(p => {
      const rgb = this.hexToRgb(p.color);
      ctx.globalAlpha = p.alpha * 0.35;
      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.3)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.95)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.9, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    // Explosi🎤n al afinar
    this.burstParticles.forEach(p => {
      const rgb = this.hexToRgb(p.color);
      ctx.globalAlpha = p.alpha * 0.35;
      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.3)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 1)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 1, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    // Punto m�vil
    const markerY = cy + this.markerOffset;
    const tuned = this.currentFreq > 0 && Math.abs(this.cents) <= this.maxCents * 0.35;

    const markerColor = tuned
      ? this.colors.marker
      : (this.cents < 0 ? this.colors.flat : this.cents > 0 ? this.colors.sharp : this.colors.marker);

    const pulse = 1 + Math.sin(this.glowPulse * 3.5) * 0.08;

    ctx.save();
    ctx.shadowColor = tuned ? this.colors.markerGlow : markerColor;
    ctx.shadowBlur = tuned ? 32 : 18;
    ctx.fillStyle = markerColor;
    ctx.beginPath();
    ctx.arc(cx, markerY, 7 * pulse, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Decoraciín inferior
    this.renderDecorativeBar(ctx, w, h);

    // Puntitos tenues en reposo
    if (this.currentFreq <= 0) {
      ctx.fillStyle = 'rgba(250, 204, 21, 0.45)';
      ctx.beginPath();
      ctx.arc(cx - 16, cy + 72, 2, 0, Math.PI * 2);
      ctx.arc(cx + 10, cy + 82, 2, 0, Math.PI * 2);
      ctx.arc(cx + 34, cy + 68, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  renderDecorativeBar(ctx, w, h) {
    const barY = h * 0.9;
    const barW = w * 0.6;
    const barX = (w - barW) / 2;
    const segments = 21;
    const segW = barW / segments;
    const center = Math.floor(segments / 2);

    for (let i = 0; i < segments; i++) {
      const x = barX + i * segW + 2;
      const y = barY;
      const width = segW - 4;
      const height = 10;

      let color = 'rgba(148,163,184,0.15)';
      if (i < center) color = this.colors.decoBlue;
      if (i > center) color = this.colors.decoOrange;
      if (i === center) color = 'rgba(96, 165, 250, 0.45)';

      ctx.fillStyle = color;
      ctx.fillRect(x, y, width, height);
    }

    ctx.fillStyle = this.colors.textMuted;
    ctx.font = '11px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('GRAVE', barX - 20, barY + 8);
    ctx.fillText('AGUDO', barX + barW + 24, barY + 8);
  }

  hexToRgb(hex) {
    const h = hex.replace('#', '');
    const bigint = parseInt(h, 16);
    return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.tick(this.lastTime);
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  tick(timestamp) {
    if (!this.running) return;

    const dt = Math.min((timestamp - this.lastTime) / 1000, 0.1);
    this.lastTime = timestamp;

    this.update(dt);
    this.render();

    this.rafId = requestAnimationFrame((t) => this.tick(t));
  }

  destroy() {
    this.stop();
    window.removeEventListener('resize', this.resize);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._themeObserver) {
      this._themeObserver.disconnect();
      this._themeObserver = null;
    }
    this.ctx.clearRect(0, 0, this.width, this.height);
  }
}

// ==========================================================
// CONTROL DE GRABACI🎤N
// ==========================================================

export async function toggleRecording() {
  const btn = $('recordBtn');
  if (!btn) return;

  const btnText = btn.querySelector('.btn-text');

  if (!state.isRecording) {
    // T1: si ya hay un arranque en vuelo (gUM/resume), ignorar el clic — dos
    // arranques concurrentes compartir⚠️an los globals stream/audioContext.
    if (afinadorStartInFlight) return;
    afinadorStartInFlight = true;
    try {
      state.isRecording = true;
      if (btnText) btnText.textContent = 'Detener';
      btn.classList.add('recording');
      btn.setAttribute('aria-pressed', 'true');

      // Si el usuario pulsa Iniciar antes de que arranque un tono gu⚠️a
      // pendiente, cancelarlo: el sonido solo debe salir al elegir nota o al
      // pulsar "Repetir sonido", nunca al iniciar el micr⚠️fono.
      // BUG-C: si el retardo de 600 ms ya venci⚠️, el tono est⚠️ sonando
      // (activeGuide) aunque guideStartTimeout sea null: detenerlo tambi🏆n.
      if (guideStartTimeout || activeGuide) {
        cancelGuideFlow();
        stopGuideTone();
        resetAfinadorUI();
      }

      await startAfinador();
    } catch (error) {
      console.error('No se pudo iniciar el afinador:', error);

      state.isRecording = false;
      if (btnText) btnText.textContent = 'Iniciar';
      btn.classList.remove('recording');
      btn.setAttribute('aria-pressed', 'false');

      // H23: toast() en vez de alert() (bloqueante).
      toast('❌No se pudo iniciar el micrófono del afinador: ' + (error?.message || 'Error desconocido'), 'error');
      stopAfinador();
    } finally {
      afinadorStartInFlight = false;
    }
  } else {
    state.isRecording = false;
    recordingSession++;
    if (btnText) btnText.textContent = 'Iniciar';
    btn.classList.remove('recording');
    btn.setAttribute('aria-pressed', 'false');

    stopAfinador();
    resetAfinadorUI();
  }
}

function resetAfinadorUI() {
  const noteDisplay = $('currentNoteDisplay');
  const centsDisplay = $('centsDisplay');
  const guideText = $('guideText');

  if (noteDisplay) {
    noteDisplay.textContent = '--';
    noteDisplay.className = 'current-note state-idle';
  }

  if (centsDisplay) {
    centsDisplay.textContent = '';
    centsDisplay.className = 'cents-display';
  }

  if (guideText) {
    guideText.textContent = 'Esperando voz...';
    guideText.className = 'guide-text';
  }
}

async function startAfinador() {
  const session = recordingSession;
  resetSustain();

  // FIX #12: buffer local por sesiín (8KB en Float32Array, 2048 muestras).
  const pitchBuffer = new Float32Array(2048);

  // Pool de buffers y estado del filtro paso-alto AISLADOS por sesión
  // (evita race conditions y artefactos al iniciar/detener rápido).
  const sessionPitchPool = Array.from(
    { length: PITCH_FRAME_POOL_SIZE },
    () => new Float32Array(2048)
  );
  const sessionPitchPoolIndex = { value: 0 };
  const sessionHpfState = { xPrev: 0, yPrev: 0, alpha: 0, sampleRate: 0 };

  if (afinadorVisual) {
    afinadorVisual.destroy();
    afinadorVisual = null;
  }

  const canvas = $('agujaCanvas');
  if (canvas) {
    afinadorVisual = new AfinadorVisual(canvas);

    const targetNoteEl = $('targetNote');
    const difficultyEl = $('afinadorDifficulty');

    if (targetNoteEl) afinadorVisual.setTargetNote(targetNoteEl.value);
    if (difficultyEl) afinadorVisual.setDifficulty(difficultyEl.value);

    bindAfinadorSelectors();

    afinadorVisual.start();
  }

  // T1/B3: referencia local — si durante un await otro flujo (stop/destroy)
  // cierra o reemplaza el global, debemos cerrar NUESTRO contexto, no el ajeno.
  audioContext = new (window.AudioContext || window.webkitAudioContext)();
  const miContexto = audioContext;

  if (session !== recordingSession) {
    try { miContexto.close().catch(() => {}); } catch (e) {}
    if (audioContext === miContexto) audioContext = null;
    return;
  }

  if (miContexto.state === 'suspended') {
    try { await miContexto.resume(); } catch (e) {}
  }

  if (session !== recordingSession) {
    try { miContexto.close().catch(() => {}); } catch (e) {}
    if (audioContext === miContexto) audioContext = null;
    return;
  }

  // Usar el micr⚠️fono elegido en Config (Mic 1), igual que Karaoke. Si el
  // deviceId guardado ya no existe, se reintenta con el predeterminado para
  // no dejar el afinador sin audio.
  const micId = getSelectedMicId(1);
  const baseAudio = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false
  };
  // T1: gUM en una variable LOCAL — asignar al global antes de validar la
  // sesiín pod�a pisar el stream de otra sesiín (fuga con LED encendido).
  let nuevoStream;
  try {
    nuevoStream = await navigator.mediaDevices.getUserMedia({
      audio: micId ? { ...baseAudio, deviceId: { exact: micId } } : baseAudio
    });
  } catch (err) {
    if (micId && (err?.name === "OverconstrainedError" || err?.name === "NotFoundError")) {
      console.warn("Afinador: el micrófono guardado no est⚠️ disponible, usando el predeterminado:", err?.message || err);
      nuevoStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
    } else {
      throw err;
    }
  }

  if (session !== recordingSession || audioContext !== miContexto) {
    // Sesi🎤n abortada (stop/destroy u otro arranque): liberar LO NUESTRO.
    nuevoStream.getTracks().forEach(t => t.stop());
    try { miContexto.close().catch(() => {}); } catch (e) {}
    if (audioContext === miContexto) {
      audioContext = null;
      analyser = null;
    }
    return;
  }

  stream = nuevoStream;
  const mic = miContexto.createMediaStreamSource(stream);
  analyser = miContexto.createAnalyser();
  analyser.fftSize = 2048;
  mic.connect(analyser);

  // A6/B9: por agendarPitchLoop (cancelable por stopAfinador/destroyAfinador
  // y con pitchLoopTimeout coherente para visibilitychange).
  agendarPitchLoop({
    pitchBuffer,
    session,
    pitchPool: sessionPitchPool,
    pitchPoolIndex: sessionPitchPoolIndex,
    hpfState: sessionHpfState
  }, 200);
}

// Handler compartido: actualiza el visual (si existe) y lanza el flujo de
// mensaje + tono gu⚠️a. Se usa tanto con el afinador grabando como en reposo.
function onTargetNoteChanged() {
  const targetNoteEl = $('targetNote');
  if (!targetNoteEl) return;
  if (afinadorVisual) afinadorVisual.setTargetNote(targetNoteEl.value);
  repeatGuideSound();
}

// M11: handler estable (safeAdd deduplica por identidad de función; una flecha
// anónima nueva por llamada se acumulaba en cada entrada al tab / clic en
// "Iniciar").
function onDifficultyChange() {
  const difficultyEl = $("afinadorDifficulty");
  afinadorVisual?.setDifficulty(difficultyEl ? difficultyEl.value : "medio");
}

function bindAfinadorSelectors() {
  const targetNoteEl = $('targetNote');
  const difficultyEl = $('afinadorDifficulty');
  const repeatBtn = $('repeatGuideBtn');
  if (targetNoteEl) safeAdd("targetNote", "change", onTargetNoteChanged);
  if (difficultyEl) {
    safeAdd("afinadorDifficulty", "change", onDifficultyChange);
  }
  if (repeatBtn) safeAdd("repeatGuideBtn", "click", repeatGuideSound);
}

// Para que el tono gu⚠️a suene al elegir nota aunque a⚠️n no se haya pulsado
// Iniciar (el tab Afinador carga perezoso y no hay visual todav⚠️a).
export function initAfinadorUI() {
  bindAfinadorSelectors();
  // A7: al volver de una pestaña oculta, reanudar el bucle de detección.
  // remove-then-add: idempotente aunque initAfinadorUI se llame varias veces.
  if (typeof document !== "undefined" && document.removeEventListener) {
    document.removeEventListener("visibilitychange", onAfinadorVisibilityChange);
    document.addEventListener("visibilitychange", onAfinadorVisibilityChange);
  }
}

export function destroyAfinador() {
  // Sin early-return: aunque no haya micro ni visual, pudo quedar sonando el
  // tono gu⚠️a (p. ej. tras pulsar "Repetir sonido") y hay que detenerlo.
  console.log("🔊🎤 Saliendo del afinador: deteniendo mic y gu🎤a.");
  state.isRecording = false;
  recordingSession++;
  // A7: quitar el listener de visibilidad (y olvidar los últimos args del
  // bucle para que un evento tardío no lo resucite con una sesión vieja).
  if (typeof document !== "undefined" && document.removeEventListener) {
    document.removeEventListener("visibilitychange", onAfinadorVisibilityChange);
  }
  _lastLoopArgs = null;
  const btn = $('recordBtn');
  const btnText = btn?.querySelector('.btn-text');
  if (btnText) btnText.textContent = 'Iniciar';
  btn?.classList.remove('recording');
  btn?.setAttribute('aria-pressed', 'false');
  stopAfinador();
  // Nota: NO se llama a destroyAudioController() aquí. El AudioControllerRouter
  // es un singleton compartido por karaoke.js, estudio.js y cambiar-tono.js.
  // Terminarlo desde el afinador rompería peticiones de worker en vuelo de
  // otros módulos (p. ej. detectPitch de una grabación en curso). Cada módulo
  // gestiona solo sus propios recursos: afinador cierra su audioContext,
  // stream, sfxCtx y pitchLoopTimeout (hecho en stopAfinador).
  // A2: cerrar el contexto de efectos; se recrea solo con getSfxCtx() cuando
  // vuelve a hacer falta (antes quedaba suspendido para siempre).
  if (sfxCtx) {
    sfxCtx.close().catch(() => {});
    sfxCtx = null;
  }
  resetAfinadorUI();
}

function stopAfinador() {
  resetSustain();
  // Cancelar tambi🎤n un flujo gu⚠️a pendiente (mensaje mostrado pero tono a⚠️n
  // no iniciado) y el estado visual del bot⚠️n "Repetir sonido".
  cancelGuideFlow();
  stopGuideTone();
  // Cerrar el contexto de efectos para no dejarlo vivo en segundo plano.
  // Se recrea solo con getSfxCtx() cuando vuelve a hacer falta.
  if (sfxCtx) {
    sfxCtx.close().catch(() => {});
    sfxCtx = null;
  }
  if (pitchLoopTimeout) {
    clearTimeout(pitchLoopTimeout);
    pitchLoopTimeout = null;
  }

  if (stream) {
    stream.getTracks().forEach(t => t.stop());
    stream = null;
  }

  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }

  analyser = null;

  if (afinadorVisual) {
    afinadorVisual.destroy();
    afinadorVisual = null;
  }
}

// Función pura de la puerta de sostenimiento (PITCH_SUSTAIN).
// Extraída para poder probarse aislada (Node) sin AudioContext ni worker.
// Recibe el estado actual de sostenimiento, el pitch detectado y los umbrales;
// devuelve el displayFreq (o -1 si no hay nota confirmada) y muta `sustain`.
function evaluateSustain(sustain, result, PITCH_SUSTAIN) {
  let displayFreq = -1;

  if (typeof result === 'number' && result > 0) {
    sustain.misses = 0;
    if (sustain.anchor === -1) {
      sustain.anchor = result;
      sustain.hits = 1;
    } else if (Math.abs(result - sustain.anchor) / sustain.anchor <= PITCH_SUSTAIN.tolerance) {
      sustain.hits = Math.min(sustain.hits + 1, 10);
    } else {
      sustain.anchor = result;
      sustain.hits = 1;
    }
    if (sustain.hits >= PITCH_SUSTAIN.requiredHits) {
      sustain.confirmedFreq = result;
      displayFreq = result;
    }
  } else {
    // Sin pitch: solo se limpia tras varios vacíos (respiro entre frases).
    sustain.misses++;
    if (sustain.misses >= PITCH_SUSTAIN.maxHoldMisses) {
      sustain.anchor = -1;
      sustain.hits = 0;
      sustain.confirmedFreq = -1;
    } else if (sustain.confirmedFreq !== -1 && sustain.hits >= PITCH_SUSTAIN.requiredHits) {
      displayFreq = sustain.confirmedFreq; // mantener la nota confirmada
    }
  }

  return displayFreq;
}

// ==========================================================
// LOOP DE DETECCIÍN
// ==========================================================

// A6/A7: últimos argumentos del bucle, para poder re-agendarlo desde el
// handler de visibilitychange cuando la pestaña vuelve a estar visible
// (sin esto, `document.hidden` detenía el setTimeout para siempre y el
// bucle quedaba muerto con el micrófono encendido).
let _lastLoopArgs = null;

// A6/A7: agendar el siguiente frame. El wrapper limpia pitchLoopTimeout al
// dispararse, de modo que onAfinadorVisibilityChange nunca crea que hay un
// timer pendiente cuando en realidad ya corrió (o ya murió).
function agendarPitchLoop(args, delay) {
  _lastLoopArgs = args;
  clearTimeout(pitchLoopTimeout);
  pitchLoopTimeout = setTimeout(() => {
    pitchLoopTimeout = null;
    runPitchDetectionLoop(args.pitchBuffer, args.session, args.pitchPool, args.pitchPoolIndex, args.hpfState);
  }, delay);
}

function onAfinadorVisibilityChange() {
  if (typeof document !== "undefined" && document.hidden) return;
  if (!state.isRecording || !afinadorVisual) return;
  if (pitchLoopTimeout) return; // ya hay un frame pendiente
  const a = _lastLoopArgs;
  if (!a || a.session !== recordingSession || !analyser || !audioContext) return;
  agendarPitchLoop(a, 33);
}

async function runPitchDetectionLoop(pitchBuffer, session = recordingSession, pitchPool, pitchPoolIndex, hpfState) {
  // T2: validar el token de sesiín — sin 👋l, el bucle viejo (tras
  // Detener→Iniciar) segu👋a vivo junto al nuevo: doble detectPitch por frame.
  if (session !== recordingSession || !state.isRecording || !analyser || !audioContext || !pitchBuffer) return;
  pitchLoopRetries = 0; // M4: nueva ejecuciín v🔊lida, resetear contador de reintentos

  // Extraer las muestras de audio del micr⚠️fono en tiempo real
  analyser.getFloatTimeDomainData(pitchBuffer);

  // P15: reutilizar un buffer del pool (round-robin) en lugar de asignar un
  // Float32Array nuevo por frame. Copiamos las muestras porque el siguiente
  // frame sobrescribe pitchBuffer y el filtro de paso-alto modifica frameBuffer
  // in-place. detectPitch() clona el buffer al worker (no lo transfiere), por
  // lo que reutilizar el slot en frames posteriores es seguro.
  let frameBuffer = pitchPool[pitchPoolIndex.value];
  pitchPoolIndex.value = (pitchPoolIndex.value + 1) % pitchPool.length;
  if (frameBuffer.length !== pitchBuffer.length) {
    frameBuffer = new Float32Array(pitchBuffer);
  } else {
    frameBuffer.set(pitchBuffer);
  }

  // Filtro de paso-alto: elimina ruido grave (viento, zumbidos, golpes)
  // antes de que el detector de pitch analice el frame.
  aplicarPasoAlto(frameBuffer, audioContext.sampleRate, HPF_CUTOFF_HZ, hpfState);

  try {
    const audioController = getAudioController();
    const result = await audioController.detectPitch(frameBuffer, audioContext.sampleRate);

    // FIX #11: si otro m🎤dulo (p.ej. karaoke) destruy🎤 el singleton mientras
    // esper🔊bamos la respuesta del worker, `getAudioController()` arriba
    // habr⚠️ creado uno NUEVO. Pero el audioContext/analyser de ESTE afinador
    // siguen apuntando al estado viejo. Salir sin tocar el DOM para evitar
    // mostrar datos del afinador viejo en un contexto ya cancelado.
    // T2: tambií validar la sesiín (otro arranque pudo reemplazar el estado).
    if (session !== recordingSession || !state.isRecording || !analyser || !audioContext) return;

    _ensureAfinadorElements();
    const noteDisplay = _elNoteDisplay;
    const centsDisplay = _elCentsDisplay;
    const guideText = _elGuideText;

    // FIX #17: decidir qué pitch mostramos con la puerta de sostenimiento.
    const displayFreq = evaluateSustain(sustain, result, PITCH_SUSTAIN);

    if (displayFreq > 0) {
      if (afinadorVisual) {
        afinadorVisual.setPitch(displayFreq);
      }

      const detectedNote = frequencyToNoteName(displayFreq);
      const targetNoteName = _elTargetNote?.value || 'E2';
      const targetFreq = noteToFrequency(targetNoteName);
      const cents = frequencyToCentsOff(displayFreq, targetFreq);

      const level = _elDifficulty?.value || 'medio';
      const tolerances = { facil: 50, medio: 30, dificil: 15, experto: 5 };
      const tolerance = tolerances[level] || 30;
      // Clases alineadas con style.css: state-on (afinado), state-flat
      // (grave: subir la voz), state-sharp (agudo: bajar la voz).
      const tuned = Math.abs(cents) <= tolerance * 0.35;
      const dir = cents < 0 ? 'flat' : 'sharp';

      if (noteDisplay) {
        noteDisplay.textContent = detectedNote;
        noteDisplay.className = tuned ? 'current-note state-on' : `current-note state-${dir}`;
      }

      if (centsDisplay) {
        const rounded = Math.round(cents);
        const sign = rounded > 0 ? '+' : '';
        centsDisplay.textContent = `${sign}${rounded}🔊`;
        centsDisplay.className = tuned ? 'cents-display visible cents-on' : `cents-display visible cents-${dir}`;
      }

      // Mientras se muestra la indicaci⚠️n del tono gu⚠️a, no pisar el mensaje
      // con la gu⚠️a de afinaci🎤n; el resto de la UI sigue actualiz⚠️ndose.
      if (guideText && Date.now() >= guideMessageUntil) {
        if (tuned) {
          guideText.textContent = '✅Afinado';
          guideText.className = 'guide-text state-on';
        } else if (cents < 0) {
          guideText.textContent = '⬆️ Sube la voz';
          guideText.className = 'guide-text state-flat';
        } else {
          guideText.textContent = '⬇️ Baja la voz';
          guideText.className = 'guide-text state-sharp';
        }
      }
    } else {
      if (afinadorVisual) {
        afinadorVisual.setPitch(-1);
      }

      if (noteDisplay) {
        noteDisplay.textContent = '--';
        noteDisplay.className = 'current-note state-idle';
      }

      if (centsDisplay) {
        centsDisplay.textContent = '';
        centsDisplay.className = 'cents-display';
      }

      if (guideText && Date.now() >= guideMessageUntil) {
        guideText.textContent = 'Esperando voz...';
        guideText.className = 'guide-text';
      }
    }
  } catch (error) {
    console.error('Fallo en bucle de deteccií:', error);
    // FIX #13: en errores transitorios seguimos, pero si el audioContext o
    // analyser se destruyeron durante el await, salimos para no girar en
    // vac⚠️o consumiendo CPU y generando logs duplicados.
    if (session !== recordingSession || !state.isRecording || !analyser || !audioContext) return;
    // FIX #16: si el error es porque el worker fue terminado por otro
    // m❌ulo (karaoke.stopKaraokeRecording, etc.), el singleton se habr🎤
    // recreado autom❌icamente. Reintentamos con un backoff corto.
    if (error && error.message && error.message.includes("terminado")) {
      pitchLoopRetries++;
      if (pitchLoopRetries <= 3) {
        // A6: ANTES se omitían pitchPool/pitchPoolIndex/hpfState y la
        // re-ejecución crasheaba en pitchPool[undefined.value] (fuera del try),
        // matando el bucle en vez de recuperarse.
        agendarPitchLoop({ pitchBuffer, session, pitchPool, pitchPoolIndex, hpfState }, 100);
        return;
      }
      // Tope agotado: salir y esperar a que startAfinador() recree el controller.
      console.warn('Afinador: worker terminado tras 3 reintentos; se detiene el bucle de detecci🎤n.');
      return;
    }
  }

  if (session === recordingSession && state.isRecording && !(typeof document !== 'undefined' && document.hidden)) {
    // FIX #35: throttle a ~30 Hz (33 ms) en vez de 60 Hz (16 ms). El afinador
    // no necesita 60 fps: cada frame copia 8 KB (Float32Array de 2048) para
    // transferirlo al worker. A 30 Hz se reduce a la mitad la carga de GC/CPU
    // sin perder fluidez visual. Se pausa automáticamente si la pestaña está oculta
    // y se REANUDA con visibilitychange (A7).
    agendarPitchLoop({ pitchBuffer, session, pitchPool, pitchPoolIndex, hpfState }, 33);
  }
}
