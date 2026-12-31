import { $, toast, safeAdd } from "./utils.js?v=2";
import { getLibraryItemsByIdFromSupabase, getLibraryItemsByTypeFromSupabase, saveToLibrary } from "./biblioteca.js?v=12";
// FIX #17: removido `destroyAudioController` del import. Se mantiene el
// singleton vivo durante toda la sesión (no se destruye en flujos normales)
// para evitar romper las promesas en vuelo de otros consumidores (afinador).
// El encode WAV ahora corre en el worker (encodeWavToBlob) para no bloquear
// el hilo principal con mezclas largas.
import { getAudioController } from "./audio-controller.js?v=4";
import { loadVocalGateProcessor, createVocalGateNode } from "./worklets.js?v=7";
import { getSelectedMicId, getMicGain, getPentagramTolerance, MIC_SILENCE_THRESHOLD, MIC_NOISE_HIGH_THRESHOLD } from "./config.js?v=18";
import { midiToNoteName } from "./afinador.js?v=3";
import { computeTextLineTimings } from "./karaoke-timings.js?v=6";
import { evaluatePitchFrame } from "./karaoke-scoring.js?v=1";

let textSegments = [];
let karaokeLoadedLyrics = [];
let pitchHistory = [];
let pitchHistoryP1 = [];
let pitchHistoryP2 = [];
let karaokePitchP1 = -1;
let karaokePitchP2 = -1;
// Suavizado exponencial del punto de voz en el pentagrama (reduce el temblor
// visual cuando la frecuencia fluctúa levemente entre frames). Valor 0-1,
// mayor = más suave pero más lento al seguir la voz.
const PITCH_SMOOTH = 0.35;
// O2 (auditoría punto/rastro 2026-12-27): timeout del worker de pitch para el
// bucle del karaoke. El monitor se recupera de un worker colgado en 1.5 s en
// vez de 5 s (default del canal realtime, que el afinador comparte).
const KARAOKE_PITCH_TIMEOUT_MS = 1500;
let smoothedPitchP1 = -1;
let smoothedPitchP2 = -1;
let karaokeDuoSplitMode = false;

let karaokeAudioController = null;
let karaokeStream = null;
let karaokeStream2 = null;
let karaokeChunks = [];
let karaokeRecordedBlob = null;
// FIX #24: promesas diferidas para que "Mezclar" espere el blob en vez de
// hacer polling con setTimeout. Se resuelven en el onstop del recorder.
let karaokeBlobReadyResolve = null;
let karaokeBlobReadyPromise = null;
function resetBlobReadyPromise() {
  karaokeBlobReadyPromise = new Promise((resolve) => { karaokeBlobReadyResolve = resolve; });
}
// P16: resuelve la promesa pendiente de forma idempotente (onstop o abort/cleanup).
function resolveBlobReady() {
  if (karaokeBlobReadyResolve) {
    const resolve = karaokeBlobReadyResolve;
    karaokeBlobReadyResolve = null;
    resolve();
  }
}
// K1/K2: promesa para que stopKaraokeRecording() se resuelva cuando los
// recorders se detengan (mediante onstop o watchdog) y destroyKaraoke() /
// loadKaraokeSong() puedan awaitarla antes de limpiar o cargar un nuevo tema.
let karaokeStopResolve = null;
function resolveKaraokeStop() {
  if (karaokeStopResolve) {
    const resolve = karaokeStopResolve;
    karaokeStopResolve = null;
    resolve();
  }
}
resetBlobReadyPromise();
// Offset (en segundos) entre el inicio de la pista y el inicio del recorder de
// voz. Se captura justo antes de recorder.start() y se usa en mixKaraoke() para
// recortar el silencio inicial de la voz y alinearla con la pista.
let karaokeVoiceStartOffset = 0;
// Dúo: segundo micrófono con recorder propio (agnóstico al hardware:
// USB, 3.5mm o mixto; cada mic conserva su reloj y su encoding).
let karaokePitchBuf1 = null;
let karaokePitchBuf2 = null;
// Puntaje por frase: frames totales/afinados por índice de segmento y cantante.
let scoreData = { P1: [], P2: [] };
// M-V-3: puntaje por palabra para voto mayoritario. Clave `${segIdx}:${wordIdx}`,
// valor { total, ok, text, segIdx }. El % final se calcula sobre palabras
// correctas (más del 50% de sus frames afinados), no sobre frames.
let wordScoreData = { P1: {}, P2: {} };
let karaokeChunks2 = [];
let karaokeRecordedBlob2 = null;
let duoPitchTurn = 0;
// Diagnóstico/endurecido dúo: P2 activo solo si su recorder arrancó de
// verdad; combinado listo para Mezclar; watchdog por si un onstop no llega.
let karaokeDuoP2Active = false;
let karaokeDuoCombined = false;
let karaokeFinalizeTimeout = null;
// K6: tope de reintentos del watchdog dúo (evita re-armarse para siempre).
let karaokeWatchdogReintentos = 0;
let karaokePitchDetectionAudioCtx = null;
let karaokePitchDetectionAnalyser = null;
let karaokeSplitAnalyser2 = null;
let karaokePitchLoopRafId = null;
let karaokeLoopBusy = false;
// FIX #9: cada inicio/parada incrementa karaokeLoopSession; cualquier cadena
// de rAF de otra sesión muere en su siguiente frame. Sin esto, un segundo clic
// en "Iniciar" dejaba DOS cadenas de loop en paralelo (doble detectPitch por
// frame → voz entrecortada otra vez).
let karaokeLoopSession = 0;
let loopTick = 0;

// P16: máquina de estados explícita de la toma de karaoke:
//   idle → starting → recording → stopping → idle
// Las transiciones son idempotentes y `token` identifica cada intento/toma
// (sustituye a karaokeStartSession y karaokeTakeEpoch): todo await y callback
// compara su token contra el vigente antes de tocar estado/UI. Los recorders
// viven dentro del estado para no inferir "toma activa" leyendo su `.state`.
const REC_PHASE = Object.freeze({
  IDLE: "idle",
  STARTING: "starting",
  RECORDING: "recording",
  STOPPING: "stopping"
});
const karaokeRec = {
  phase: REC_PHASE.IDLE,
  token: 0,
  recorders: { p1: null, p2: null }
};
function setRecPhase(nextPhase) {
  if (karaokeRec.phase !== nextPhase) karaokeRec.phase = nextPhase;
  syncStopButton();
}
// O4: el botón "Detener" solo está habilitado cuando puede hacer algo (toma
// en curso o voz ya publicada). En idle sin nada que detener queda gris en
// lugar de un clic sin efecto percibido (razón de la percepción "no funciona").
function syncStopButton() {
  const b = $("karaokeStopBtn");
  if (!b) return;
  b.disabled = !hayTomaActiva() && !karaokeRecordedBlob;
}
// P7/P16: única definición de "hay una toma en curso" (cualquier fase distinta
// de idle: starting, recording o stopping).
function hayTomaActiva() {
  return karaokeRec.phase !== REC_PHASE.IDLE;
}
let karaokeSelectedTrackBlob = null;
let karaokeSelectedTrackName = "";
let karaokeLoadedItem = null;
let avatarCache = { P1: null, P2: null };
let avatarImageCache = { P1: null, P2: null };
// FIX #22: cachear el tema del escenario para no leer localStorage en cada
// frame de drawKaraokeMonitor (rAF + localStorage = jank). Se actualiza con
// el evento "karaokeThemeChanged" y en el arranque.
let karaokeStageThemeCache = "theme-clasico";
(function initStageThemeCache() {
  try {
    karaokeStageThemeCache = localStorage.getItem("karaokeTrain_stage") || "theme-clasico";
  } catch (e) {}
})();

// O4: estado inicial del botón "Detener" (sin toma ni voz publicada → gris).
syncStopButton();

// K5: referencia solo al recorder P1; karaokeRec.recorders es la fuente de verdad
window.karaokeMediaRecorder = null;

export function toggleKaraokeDuoSplitMode() {
  karaokeDuoSplitMode = !karaokeDuoSplitMode;
  const btn = $("karaokeDuoSplitToggleBtn");
  if (btn) {
    btn.textContent = karaokeDuoSplitMode
      ? "Modo Dúo Split: ON (activo)"
      : "Modo Dúo Split: Inactivo. Haz click aquí para activarlo.";
    // Dorado (primario) cuando está inactivo; magenta cuando está activo.
    btn.style.background = karaokeDuoSplitMode ? "var(--accent-secondary)" : "var(--accent)";
  }
  const hint = $("karaokeDuoSplitHint");
  if (hint) hint.textContent = karaokeDuoSplitMode ? "Monitor dividido + 2 micrófonos." : "Monitor dividido.";

  resetPitchState();

  drawKaraokeMonitor(0, -1, -1);

  console.log("Modo Dúo Split:", karaokeDuoSplitMode ? "ON" : "OFF");
}

function obtenerPaleta(hue = 0) {
  // FIX #22: cachear el tema en memoria en vez de leer localStorage en CADA
  // frame (el canvas se repinta con rAF y localStorage es síncrono/lento).
  // Se invalida con el evento "karaokeThemeChanged" (disparado desde config.js).
  const temaActual = karaokeStageThemeCache;
  // M-T3: `lineas` (líneas del staff + clave de sol) y `etiquetas` (nombres de
  // nota) son ahora colores SÓLIDOS y visibles por tema. Antes `lineas` usaba
  // rgba con alpha 0.15-0.4 (casi invisible), por eso drawRegion forzaba un gris
  // fijo y estos campos quedaban sin usar. Con alpha=1 y tonos legibles sobre el
  // fondo oscuro de cada tema, el pentagrama refleja el tema sin perder visibilidad.
  // Paleta SUAVIZADA (diseño 2026-12-27): menos saturación, sin neón, con
  // fondos oscuros aún legibles. El preview del Config (config.js
  // KARAOKE_STAGES.pv) usa los mismos tonos para que ambas coincidan.
  let config = { fondo: "#1c2534", lineas: "#59647a", etiquetas: "#ccd3dd", barraFutura: "#3d5578", bordeFuturo: "#8aa6cc", tamanoTexto: "15px" };

  switch (temaActual) {
    case "theme-clasico": config = { fondo: "#1c2534", lineas: "#59647a", etiquetas: "#ccd3dd", barraFutura: "#3d5578", bordeFuturo: "#8aa6cc", tamanoTexto: "12px" }; break;
    case "theme-moderno": config = { fondo: "#113543", lineas: "#2d7183", etiquetas: "#a3d3dc", barraFutura: "#35566e", bordeFuturo: "#79c2d0", tamanoTexto: "13px" }; break;
    case "theme-disco": config = { fondo: "#382a52", lineas: "#9c5f96", etiquetas: "#ddb9d8", barraFutura: "#7d4f79", bordeFuturo: "#cf92b6", tamanoTexto: "14px" }; break;
    case "theme-acustico": config = { fondo: "#46331f", lineas: "#8a5a35", etiquetas: "#e7cbaa", barraFutura: "#79573a", bordeFuturo: "#d9a86a", tamanoTexto: "11px" }; break;
    case "theme-fiesta": config = { fondo: `hsl(${hue}, 28%, 16%)`, lineas: "#b06a8c", etiquetas: "#f0d2e2", barraFutura: `hsl(${(hue + 180) % 360}, 32%, 34%)`, bordeFuturo: `hsl(${(hue + 180) % 360}, 45%, 62%)`, tamanoTexto: "15px" }; break;
    case "theme-retrowave": config = { fondo: "#272450", lineas: "#6a5a99", etiquetas: "#93c8da", barraFutura: "#3a3670", bordeFuturo: "#c6a0cf", tamanoTexto: "13px" }; break;
  }
  return config;
}

// Ventana de gracia (ms) para mantener el punto/rastro visibles durante
// silencios momentáneos entre frases sin resetear a -1 de golpe.
const PITCH_GRACE_MS = 300;
let _lastVoiceTime = -1;

// Suavizado exponencial del punto de voz (mantenido en loop(), no en render).
// drawKaraokeMonitor recibe los valores ya suavizados por parámetro.
function smoothPitchValue(stored, current) {
  if (typeof current === "number" && Number.isFinite(current) && current > 0) {
    _lastVoiceTime = performance.now();
    if (stored < 0) return current;
    return stored * (1 - PITCH_SMOOTH) + current * PITCH_SMOOTH;
  }
  if (_lastVoiceTime >= 0 && performance.now() - _lastVoiceTime < PITCH_GRACE_MS) {
    return stored;
  }
  return -1;
}

// M1 (auditoría punto/rastro 2026-12-27): reset centralizado del estado de
// pitch del monitor. Evita el "punto fantasma" (globales crudas que sobreviven
// a la toma y se redibujan en rutas secundarias) y el rastro viejo tras un
// seek hacia atrás o un reinicio. Idempotente: lo usan todas las rutas de fin
// de toma (cleanup/finishStopUi) y de nueva toma (start/limpiarVariablesMonitor).
function resetPitchState() {
  pitchHistory = [];
  pitchHistoryP1 = [];
  pitchHistoryP2 = [];
  karaokePitchP1 = -1;
  karaokePitchP2 = -1;
  smoothedPitchP1 = -1;
  smoothedPitchP2 = -1;
  _lastVoiceTime = -1;
}

export function drawKaraokeMonitor(currentTime, currentFreq, currentFreq2) {
  const canvas = $("karaokeCanvas");
  if (!canvas) return;

  // No mutar estado compartido de módulo (karaokePitchP1/P2, smoothedPitchP1/P2).
  // Los valores ya vienen suavizados desde loop(). Escribir en las globales desde
  // aquí hacía que timeupdate/preview (-1, -1) resetease el punto a mitad de la
  // grabación. El suavizado y la ventana de gracia se mantienen en loop().
  const p1Smoothed = currentFreq;
  const p2Smoothed = currentFreq2;

  // P15: saltar el repintado cuando la pestaña está oculta o el canvas no es
  // visible (p. ej. otra pestaña activa). El cálculo de pitch y el puntaje del
  // bucle de grabación siguen ejecutándose; solo se evita el trabajo de dibujo.
  if ((typeof document !== "undefined" && document.hidden) || canvas.offsetParent === null) {
    return;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  // Defensa: limpiar estado de dibujo de un frame anterior interrumpido.
  // NO reasignar canvas.width cada frame (costoso y puede parpadear) y NO
  // hacer restore() sin save() equilibrado: eso dejaba la pila de estado
  // desbalanceada y podía ocultar el punto y el rastro de voz.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.setLineDash([]);
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
  const paleta = obtenerPaleta(Math.floor((currentTime || 0) * 50) % 360);
  const AVATAR_BLOCK_W = karaokeDuoSplitMode ? 110 : 0;
  // K2: la tolerancia se lee en CADA palabra y en el cálculo del puntaje
  // (getPentagramTolerance parsea localStorage). Una sola lectura por frame.
  const pentagramTol = getPentagramTolerance();

  ctx.fillStyle = paleta.fondo;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Rastros con marca de tiempo en segundos (currentTime del reproductor), no en
  // performance.now (reloj de pared). Así el rastro queda alineado con la escala
  // horizontal de las barras (pxPerSecond), incluso con detección irregular.
  const pushPitch = (hist, f) => {
    if (hist.length) {
      const lastT = hist[hist.length - 1].t;
      // O4: currentTime congelado (toma en pausa): no spamear el historial con
      // entradas a la misma marca de tiempo (colapsaban el rastro en una línea
      // vertical sobre la línea de disparo).
      if (currentTime === lastT) return;
      // M2: seek hacia atrás → el historial viejo quedaría dibujado en la zona
      // futura (ageSec < 0) y el podado de abajo nunca lo elimina; descartarlo
      // evita el "rastro fantasma" sobre las barras futuras.
      if (currentTime < lastT - 0.5) hist.length = 0;
    }
    hist.push({ f: f > 0 ? f : null, t: currentTime });
    while (hist.length && (currentTime - hist[0].t) > 4.0) hist.shift();
    if (hist.length > 800) hist.splice(0, hist.length - 800);
  };

  if (karaokeDuoSplitMode) {
    const TELE_H = 100;
    const GAP = 20;
    // O3: canvas muy bajos darían región negativa (Y espejadas); piso de 1 px.
    const regionH = Math.max(1, (canvas.height - TELE_H - 40 - GAP) / 2);

    pushPitch(pitchHistoryP1, p1Smoothed);
    pushPitch(pitchHistoryP2, p2Smoothed);

    drawRegion(20, 20 + regionH, p1Smoothed, pitchHistoryP1, "P1", "P1", paleta, currentTime, canvas, AVATAR_BLOCK_W, "#38bdf8", currentTime, pentagramTol);
    drawRegion(20 + regionH + GAP, 20 + regionH * 2 + GAP, p2Smoothed, pitchHistoryP2, "P2", "P2", paleta, currentTime, canvas, AVATAR_BLOCK_W, "#fb923c", currentTime, pentagramTol);
  } else {
    pushPitch(pitchHistory, p1Smoothed);
    drawRegion(20, canvas.height - 122, p1Smoothed, pitchHistory, null, null, paleta, currentTime, canvas, 0, "#facc15", currentTime, pentagramTol);
  }

  drawLyricsBar(canvas, ctx, currentTime);
}

// FIX (2026-12-18): fuera de la grabación el monitor solo se repintaba con
// `timeupdate` (~4 Hz): las barras avanzaban a saltos de ~47 px y parecían
// desfasadas. Este loop de preview repinta cada frame mientras la pista suena;
// durante la toma manda `programarLoop()` y este loop queda apagado.
let karaokePreviewRafId = null;
// ResizeObserver del canvas del pentagrama: ajusta el backing store cuando el
// contenedor cambia de tamaño (ventana, sidebar, modo dúo/solista) y fuerza un
// redibujo inmediato para que barras, rastro y letras no queden desalineadas.
let karaokeCanvasResizeObserver = null;

function setupKaraokeCanvasResizeObserver(canvas, track) {
  if (karaokeCanvasResizeObserver) {
    karaokeCanvasResizeObserver.disconnect();
    karaokeCanvasResizeObserver = null;
  }
  try {
    karaokeCanvasResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const box = entry.contentBoxRect || entry.borderBoxRect;
        if (!box) continue;
        const w = Math.max(1, Math.floor(box.inlineSize || box.width || 0));
        const h = Math.max(1, Math.floor(box.blockSize || box.height || 0));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
      }
      const t = track ? (track.currentTime || 0) : 0;
      // M3: pasar el pitch YA SUAVIZADO (contrato de drawKaraokeMonitor, ver
      // comentario dentro de la función). Con las globales crudas y sin reset,
      // un resize tras "Detener" redibujaba el punto fantasma de la toma vieja.
      drawKaraokeMonitor(t, smoothedPitchP1, smoothedPitchP2);
    });
    karaokeCanvasResizeObserver.observe(canvas);
  } catch (e) {
    // ResizeObserver no soportado: el canvas sigue dibujando en cada frame.
  }
}

function getKaraokeTrackElement() {
  return $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
}

function stopKaraokePreviewLoop() {
  if (karaokePreviewRafId) {
    cancelAnimationFrame(karaokePreviewRafId);
    karaokePreviewRafId = null;
  }
}

// K6: el preview de pista suena a ~60 fps (requestAnimationFrame libre) porque
// no hay trabajo pesado de pitch por frame; durante la grabación el loop se
// apaga y loop() dibuja a ~30 fps (FIX #20) para no saturar el hilo con
// detectPitch del micrófono. La diferencia es intencional y no causa parpadeo
// porque los dos loops nunca compiten (startKaraokePreviewLoop() retorna temprano
// si la fase es STARTING o RECORDING).
function startKaraokePreviewLoop() {
  if (karaokePreviewRafId) return;
  // No competir con la toma: durante el arranque/grabación dibuja el loop de
  // grabación (y un preview con pitch -1 borraría el punto/rastro en vivo).
  if (karaokeRec.phase === REC_PHASE.STARTING || karaokeRec.phase === REC_PHASE.RECORDING) return;
  const tick = () => {
    karaokePreviewRafId = null;
    if (karaokeRec.phase === REC_PHASE.STARTING || karaokeRec.phase === REC_PHASE.RECORDING) return;
    const track = getKaraokeTrackElement();
    if (!track || track.paused || track.ended) return;
    drawKaraokeMonitor(track.currentTime || 0, -1, -1);
    karaokePreviewRafId = requestAnimationFrame(tick);
  };
  karaokePreviewRafId = requestAnimationFrame(tick);
}

// Repintado puntual (pausa, fin de pista o seek): deja el canvas congelado en
// el tiempo exacto aunque el loop de preview no está corriendo.
function refreshKaraokePreviewOnce() {
  if (karaokeRec.phase === REC_PHASE.STARTING || karaokeRec.phase === REC_PHASE.RECORDING) return;
  const track = getKaraokeTrackElement();
  drawKaraokeMonitor(track ? (track.currentTime || 0) : 0, -1, -1);
}

// Enganchar una sola vez a los eventos del reproductor del karaoke. El
// elemento es estático en index.html; el módulo se importa con el DOM listo.
const trackEl = getKaraokeTrackElement();
if (trackEl) {
  safeAdd(trackEl.id, "play", startKaraokePreviewLoop);
  safeAdd(trackEl.id, "pause", () => {
    stopKaraokePreviewLoop();
    refreshKaraokePreviewOnce();
  });
  safeAdd(trackEl.id, "ended", () => {
    stopKaraokePreviewLoop();
    refreshKaraokePreviewOnce();
  });
  safeAdd(trackEl.id, "seeked", refreshKaraokePreviewOnce);
}

// O5: cache entre frames de las posiciones Y de las notas naturales del staff
// (clave "pTop:pHeight"; solo crece al redimensionar la región o alternar dúo).
const _notasStaffCache = new Map();

function drawRegion(pTop, pBottom, pVal, pHist, filtro, etiqueta, paleta, currentTime, canvas, avatarBlockW, trailColor, now, tol) {
  const TRAIL = trailColor || "#facc15";
  const DOT_R = 9;
  const ctx = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  if (!ctx) return;
  const pHeight = pBottom - pTop;
  const noteLabelsX = 28 + avatarBlockW;

  // FIX (2026-12-18): la clave de sol se centraba en x≈15 y las barras se
  // recortaban en x=35, así que las notas ya cantadas se dibujaban POR DEBAJO
  // del símbolo. Ahora se mide el glifo real y se le reserva un canal propio
  // entre las etiquetas de nota y el inicio del pentagrama: barras y rastro
  // empiezan después de la clave y nunca la tapan.
  let clefW = 0;
  let clefFont = "";
  if (!etiqueta) {
    clefFont = `bold ${Math.round(pHeight * 0.42)}px "Segoe UI Symbol", "Noto Music", Arial`;
    ctx.font = clefFont;
    clefW = Math.ceil(ctx.measureText("\uD834\uDD1E").width);
  }
  const clefX = noteLabelsX + 8 + clefW / 2;
  const pentagramStartX = noteLabelsX + (clefW > 0 ? clefW + 18 : 7);

  // FIX (2026-12-18): la línea de disparo estaba fija en x=130 (7 % de 1800)
  // y solo dejaba ~0,4 s de historia visible. Ahora va a ~25 % del ancho para
  // que quepan el rastro de 2 s y varias palabras ya cantadas a la izquierda.
  const dynLineX = Math.max(Math.round(canvas.width * 0.25), pentagramStartX + 90);
  // Mantener ~7 s de letra futura entre la línea de disparo y el borde derecho.
  // O3: canvas muy estrechos (duo + ventana pequena) darian escala negativa y
  // espejaban barras/rastro; piso de 1 px/s.
  const pixelsPerSecond = Math.max(1, (canvas.width - dynLineX - 20) / 7);
  // El rastro usa la MISMA escala horizontal que las barras: así el trazo
  // queda alineado con la nota que se estaba cantando.

  // FIX: escala del pentagrama sin medios tonos: solo las notas naturales de
  // la escala de Do mayor, de C3 (48) a E5 (76). Los sostenidos/bemoles caen
  // entre líneas. Notas fuera del rango se pinzan a los extremos.
  // FIX (pentagrama): rango ampliado a la escala completa (C2–C6) para que el
  // cantante vea TODAS las notas en vez de quedarse pegado en la línea de C3.
  const MIN_MIDI = 36; // C2
  const MAX_MIDI = 84; // C6
  const MAJOR_NATURALS = [0, 2, 4, 5, 7, 9, 11];
  // FIX (pentagrama): la escala completa se dibuja SIEMPRE sobre todo el rango
  // amplio (C2–C6). Antes el rango se adaptaba a las notas y podía colapsar a un
  // único valor (p. ej. solo E2), de modo que "la escala" no salía y solo se veía
  // una nota en una sola línea.
  const staffMin = MIN_MIDI;
  const staffMax = MAX_MIDI;
  const midiToY = (midi) => pTop + ((staffMax - Math.min(staffMax, Math.max(staffMin, midi > 0 ? midi : staffMin))) / (staffMax - staffMin) * pHeight);

  // O-K1: precalcular posiciones Y de las notas naturales del staff (estáticas
  // mientras la región no cambie de alto). Evita recalcular midiToY en dos
  // bucles por frame (líneas del staff + etiquetas de nota).
  // O5: reutilizar la caché si la geometría de la región no cambió desde el
  // último frame (evita 49 midiToY por región por frame).
  const staffKey = pTop + ":" + pHeight;
  let notasStaff = _notasStaffCache.get(staffKey);
  if (!notasStaff) {
    notasStaff = [];
    for (let m = staffMin; m <= staffMax; m++) {
      if (MAJOR_NATURALS.includes(m % 12)) {
        notasStaff.push({ midi: m, y: midiToY(m) });
      }
    }
    _notasStaffCache.set(staffKey, notasStaff);
  }

  if (etiqueta) drawAvatarBlock(pTop, pBottom, etiqueta, avatarBlockW, ctx);

  // Pentagrama: una línea por cada nota natural C..B.
  // M-T3: usa el color del tema (paleta.lineas, ahora sólido y visible) con un
  // fallback gris por seguridad. Antes estaba fijado en "#4b5563" y el tema no
  // afectaba las líneas del staff.
  ctx.strokeStyle = paleta.lineas || "#4b5563";
  ctx.lineWidth = 2;
  for (const { y } of notasStaff) {
    ctx.beginPath();
    ctx.moveTo(pentagramStartX, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
  ctx.lineWidth = 1;

  // Etiquetas de todas las notas naturales de la escala completa (C2–C6).
  // M-T3: color del tema (paleta.etiquetas) con fallback claro legible.
  ctx.fillStyle = paleta.etiquetas || "#e5e7eb";
  ctx.font = "bold 8px Arial";
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";
  for (const { midi, y } of notasStaff) {
    ctx.fillText(midiToNoteName(midi), noteLabelsX, y + 4);
  }

  // Símbolo de pentagrama (clave de sol) en modo solitario; en dúo ese
  // espacio izquierdo lo ocupan los avatares. Se sitúa en su canal propio,
  // entre las etiquetas de nota y el inicio del pentagrama.
  if (!etiqueta) {
    const clefY = (pTop + pBottom) / 2;
    ctx.fillStyle = paleta.lineas;
    ctx.font = clefFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("\uD834\uDD1E", clefX, clefY);
  }

  // Rastrear la palabra activa y su estado de afinación para colorear el punto de voz
  let activeWordCorrect = null;
  let activeWordTargetMidi = null;

  if (Array.isArray(textSegments)) {
    try {
    textSegments.forEach(seg => {
      if (!seg) return;
      if (filtro && seg.parte !== filtro && seg.parte !== "DUO") return;
      const words = Array.isArray(seg.words) ? seg.words : [];
      words.forEach(w => {
        try {
        const start = Number.isFinite(w.start) ? w.start : (Number.isFinite(w.startTime) ? w.startTime : null);
        const end = Number.isFinite(w.end) ? w.end : (Number.isFinite(start) ? start + 0.3 : null);
        if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(currentTime)) return;
        // O-K2: culling rápido — si la palabra está completamente fuera del área
        // visible del pentagrama, saltar sin calcular ancho, posición Y, banda de
        // tolerancia ni dibujo.
        const xEstimado = dynLineX + (start - currentTime) * pixelsPerSecond;
        if (xEstimado + 2 < pentagramStartX || xEstimado > canvas.width - 10) return;
        const x = xEstimado;
        // Ancho real de la barra (start→end). Sin tope por segundos: solo se
        // recorta a la zona visible del pentagrama/canvas. Mínimo 2 px ≈ 11 ms.
        const rawWidth = Math.max(2, (end - start) * pixelsPerSecond);
        if (!Number.isFinite(rawWidth)) return;
        // Recorte geométrico (2026-12-18): antes, si el INICIO de la palabra ya
        // había pasado `pentagramStartX`, la barra se descartaba entera y una
        // nota larga desaparecía a mitad. Ahora se dibuja solo la parte visible:
        // la barra sale de pantalla deslizándose de forma natural.
        const rightLimit = canvas.width - 10;
        const visibleLeft = Math.max(x, pentagramStartX);
        const visibleRight = Math.min(x + rawWidth, rightLimit);
        if (visibleRight <= visibleLeft) return;
        const width = visibleRight - visibleLeft;
        // SOLO usar w.midi propio de la palabra. NO caer a seg.midi (nota media de línea).
        // Si no hay midi válido, la barra se dibuja en gris neutro y no tiene banda de tolerancia.
        const hasValidMidi = Number.isFinite(w.midi) && w.midi > 0 && w.midi < 128;
        const targetMidi = hasValidMidi ? w.midi : null;
        const y = targetMidi !== null ? midiToY(targetMidi) : (pTop + pBottom) / 2;
        const h = Math.max(10, pHeight / 14);
        // Usar start/end locales (con fallback de más arriba), no w.start/w.end
        // crudos: si una palabra llegara con end nulo, `currentTime > null`
        // siempre daría false y la barra quedaría "activa" para siempre.
        const isPast = currentTime > end;
        const isActive = !isPast && currentTime >= start;

        // Banda de tolerancia: si hay MIDI válido, centrada en la nota objetivo.
        // Si no hay MIDI (análisis falló), centrada en la posición de la barra
        // con el ancho de tolerancia del pentagrama (E4).
        if (isActive) {
          const bandCenter = targetMidi !== null ? midiToY(targetMidi) : y;
          // tol está en cents; 1 semitono = pHeight / (MAX_MIDI - MIN_MIDI)
          const centsToPx = (pHeight / (MAX_MIDI - MIN_MIDI)) / 100;
          const bandOffsetPx = Math.max(1, tol * centsToPx);
          const yT = bandCenter - bandOffsetPx;
          const yB = bandCenter + bandOffsetPx;
          const bandH = Math.max(2, yB - yT);
          ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
          ctx.fillRect(visibleLeft, yT, width, bandH);
        }

        let barColor = paleta.barraFutura;
        let strokeColor = paleta.bordeFuturo;
        if (isPast) {
          barColor = "#4b5563";
        } else if (isActive && targetMidi !== null) {
          let evaluation = null;
          try {
            const hasVoice = typeof pVal === "number" && Number.isFinite(pVal) && pVal > 0;
            const tolCents = Number.isFinite(tol) ? tol : 30;
            if (hasVoice && typeof evaluatePitchFrame === "function") {
              evaluation = evaluatePitchFrame(pVal, targetMidi, tolCents);
            } else if (hasVoice && Number.isFinite(targetMidi)) {
              // Fallback defensivo (misma métrica en cents) si el import no está disponible.
              const userMidi = 12 * Math.log2(pVal / 440) + 69;
              const centsDiff = Math.abs(userMidi - targetMidi) * 100;
              evaluation = { ok: centsDiff <= tolCents, centsDiff, userMidi };
            }
          } catch (_) {
            evaluation = null;
          }
          activeWordTargetMidi = targetMidi;
          if (evaluation && typeof evaluation === 'object' && evaluation.ok === true) {
            barColor = '#10b981';
            strokeColor = 'white';
            activeWordCorrect = true;
          } else if (evaluation && typeof evaluation === 'object' && evaluation.ok === false) {
            barColor = '#f59e0b';
            strokeColor = 'white';
            activeWordCorrect = false;
          } else {
            // Activa con nota objetivo pero sin voz válida: pendiente (no verde).
            barColor = '#6b7280';
            strokeColor = '#bfdbfe';
            activeWordCorrect = null;
          }
        } else if (isActive && targetMidi === null) {
          // Palabra activa SIN midi: color neutro, no se evalúa afinación
          barColor = "#6b7280"; // gris neutro
          strokeColor = "#9ca3af";
          activeWordCorrect = null;
          activeWordTargetMidi = null;
        }

        ctx.fillStyle = barColor;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(visibleLeft, y - h / 2, width, h, 5);
        else ctx.fillRect(visibleLeft, y - h / 2, width, h);
        ctx.fill();

        if (isActive || !isPast) {
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = isActive ? 3 : 1;
          ctx.stroke();
        }

        ctx.fillStyle = "white";
        ctx.font = `bold ${paleta.tamanoTexto || "12px"} Arial`;
        ctx.textAlign = "center";
        // "middle": el texto queda exactamente centrado verticalmente en la barra
        ctx.textBaseline = "middle";
        const textoPalabra = w.word || w.text || "";
        const textoAncho = ctx.measureText(textoPalabra).width;
        const necesitaClip = textoAncho > width;
        // O-K3: solo aplicar save/clip/restore cuando el texto no cabe en el
        // ancho visible de la barra; si cabe entero, se dibuja sin recorte.
        if (necesitaClip) {
          ctx.save();
          try {
            ctx.beginPath();
            ctx.rect(visibleLeft, y - h / 2 - 6, width, h + 12);
            ctx.clip();
            ctx.fillText(textoPalabra, (visibleLeft + visibleRight) / 2, y);
          } finally {
            try { ctx.restore(); } catch (_) {}
          }
        } else {
          ctx.fillText(textoPalabra, (visibleLeft + visibleRight) / 2, y);
        }
        } catch (_) {
          /* no romper el render del frame por una palabra malformada */
        }
      });
    });
    } catch (_) { /* no romper rastro/punto si falla el render de barras */ }
  }

  // Reset de propiedades de dibujo antes de rastro/punto.
  // El clip por palabra se limpia con save/restore balanceado (try/finally):
  // no hacer restore()/save() aquí para no desbalancear la pila ni desplazar
  // coordenadas, que era lo que ocultaba el punto y el rastro de voz.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.setLineDash([]);
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";
  // Rastro: se pinta siempre desde el historial (en silencio se desvanece
  // hacia la izquierda en vez de desaparecer de golpe). Se corta el trazo
  // en los huecos para no dibujar diagonales falsas entre frases.
  try {
    if (Array.isArray(pHist) && pHist.length) {
    const tNow = currentTime;
    ctx.beginPath();
    ctx.strokeStyle = TRAIL;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 4;
    let started = false;
    for (let i = 0; i < pHist.length; i++) {
      const entry = pHist[i];
      const f = entry && typeof entry === "object" ? entry.f : entry;
      if (!(f && f > 0)) { started = false; continue; }
      const ageSec = tNow - (entry && typeof entry === "object" && entry.t ? entry.t : tNow);
      if (ageSec > 2.0) continue;
      // M2: entradas futuras (seek hacia atrás aún sin podar) no se dibujan a
      // la derecha de la línea de disparo sobre las barras futuras.
      if (ageSec < -0.05) continue;
      const x = dynLineX - ageSec * pixelsPerSecond;
      // continue (no break): el historial va de viejo a nuevo; las muestras
      // viejas quedan fuera de pantalla pero las recientes sí son visibles.
      if (x < pentagramStartX) continue;
      // Mismo pitch suavizado que el punto (`pVal`) y mismo pinzado vertical
      // dentro de la región: el extremo del rastro coincide con el punto
      // también en C2/C6.
      const yPos = Math.min(pBottom - DOT_R, Math.max(pTop + DOT_R, midiToY(12 * Math.log2(f / 440) + 69)));
      if (!started) { ctx.moveTo(x, yPos); started = true; }
      else { ctx.lineTo(x, yPos); }
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  } catch (_) { try { ctx.globalAlpha = 1; } catch (_) {} /* no romper punto/línea roja */ }

  // Punto actual: solo con pitch válido y sujeto dentro de la región.
  try {
  if (typeof pVal === "number" && Number.isFinite(pVal) && pVal > 0) {
    const userY = Math.min(pBottom - DOT_R, Math.max(pTop + DOT_R, midiToY(12 * Math.log2(pVal / 440) + 69)));

    // Color del punto según afinación con la palabra activa:
    // verde = afinado, naranja = desafinado, color del trail = sin palabra activa de referencia
    let dotColor = TRAIL;
    if (activeWordCorrect !== null) {
      dotColor = activeWordCorrect ? "#10b981" : "#f59e0b";
    }

    ctx.beginPath();
    ctx.fillStyle = dotColor;
    ctx.arc(dynLineX, userY, DOT_R, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Nota objetivo del punto (pequeño indicador debajo del punto cuando hay palabra activa)
    if (activeWordCorrect !== null && activeWordTargetMidi !== null) {
      const targetY = midiToY(activeWordTargetMidi);
      ctx.fillStyle = activeWordCorrect ? "rgba(34, 197, 94, 0.3)" : "rgba(245, 158, 11, 0.3)";
      ctx.beginPath();
      ctx.arc(dynLineX, targetY, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  } catch (_) { /* no romper línea roja si falla el punto */ }

  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(dynLineX, pTop - 2);
  ctx.lineTo(dynLineX, pBottom + 2);
  ctx.stroke();
}



function getAvatarForUser(user) {
  try {
    if (avatarCache[user]) return avatarCache[user];
    if (typeof window.getAvatarForUser === "function") {
      const info = window.getAvatarForUser(user);
      if (info && info.avatar) {
        avatarCache[user] = info;
        return info;
      }
    }
  } catch (e) {}
  return null;
}

function drawAvatarBlock(pTop, pBottom, parte, avatarBlockW, ctx) {
  if (!parte || parte === "DUO") return;

  const isP1 = parte === "P1";
  const user = isP1 ? "P1" : "P2";
  const info = getAvatarForUser(user);

  const nombre = info && info.userName
    ? info.userName
    : (info && info.avatar && info.avatar.name
        ? info.avatar.name
        : (isP1 ? "Usuario 1" : "Usuario 2"));
  // (sin emojis debajo del avatar por decisión de producto)

  const cx = 5 + avatarBlockW / 2;
  const blockTop = pTop + 10;
  const avatarSize = 56;
  const halfSize = 28;
  const nameH = 22;
  const gap = 6;

  ctx.fillStyle = "white";
  ctx.font = "bold 16px Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(nombre, cx, blockTop + nameH - 4);

  const avTop = blockTop + nameH + gap;

  // Fallback sin emoji: silueta de persona en el color que identifica a cada
  // cantante (los mismos del rastro). Se usa si no hay avatar elegido o si la
  // imagen del avatar no carga.
  const dibujarSiluetaFallback = () => {
    const color = isP1 ? "#38bdf8" : "#fb923c";
    const left = cx - avatarSize / 2;
    const top = avTop;
    ctx.save();
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(left, top, avatarSize, avatarSize, 10);
    } else {
      ctx.rect(left, top, avatarSize, avatarSize);
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Cabeza (círculo) y hombros (medio círculo).
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, top + 19, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, top + 53, 18, Math.PI, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  if (info && info.avatar && info.avatar.img) {
    let img = avatarImageCache[user];

    if (!img || img.datasetSrc !== info.avatar.img) {
      img = new Image();
      img.datasetSrc = info.avatar.img;
      img.datasetFailed = false;
      img.onload = () => {
        img.datasetFailed = false;
        const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
        const currentTime = track ? track.currentTime : 0;
        // M3: pitch suavizado (contrato de drawKaraokeMonitor), no la global cruda.
        drawKaraokeMonitor(currentTime, smoothedPitchP1, smoothedPitchP2);
      };
      img.onerror = () => {
        img.datasetFailed = true;
        const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
        const currentTime = track ? track.currentTime : 0;
        // M3: pitch suavizado (contrato de drawKaraokeMonitor), no la global cruda.
        drawKaraokeMonitor(currentTime, smoothedPitchP1, smoothedPitchP2);
      };
      img.src = info.avatar.img;
      avatarImageCache[user] = img;
    }

    const imgListo = img.complete && !img.datasetFailed && img.datasetSrc === info.avatar.img;

    if (imgListo) {
      ctx.save();
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(cx - avatarSize / 2, avTop, avatarSize, avatarSize, 10);
      } else {
        ctx.rect(cx - avatarSize / 2, avTop, avatarSize, avatarSize);
      }
      ctx.clip();
      ctx.drawImage(img, cx - avatarSize / 2, avTop, avatarSize, avatarSize);
      ctx.restore();

      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - avatarSize / 2, avTop, avatarSize, avatarSize);
    } else {
      dibujarSiluetaFallback();
    }
  } else {
    dibujarSiluetaFallback();
  }

  const rowTop = avTop + avatarSize + gap;

  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
}

// índice del segmento de letra que debe mostrarse como "actual",
// sincronizado exactamente con las barras de notas (sin margen extra).
// Retorna -1 cuando no existe un segmento con ventana [start, end) válida
// que contenga currentTime, en vez de forzar el último segmento.
function getActiveSegmentIndex(segments, currentTime) {
  if (!Array.isArray(segments) || !segments.length) return -1;

  // Solo considerar segmentos con start y end finitos y end > start.
  const esValido = (s) => {
    const st = Number.isFinite(s.start) ? s.start : -1;
    const en = Number.isFinite(s.end) ? s.end : -1;
    return st >= 0 && en > st;
  };

  // 1. Segmento activo dentro de su ventana [start, end)
  // (end excluyente para no resaltar dos segmentos que comparten un límite)
  let idx = segments.findIndex(s => esValido(s) && currentTime >= s.start && currentTime < s.end);

  // 2. Si ninguno está activo, mostrar el próximo que empiece después
  if (idx === -1) {
    idx = segments.findIndex(s => esValido(s) && s.start > currentTime);
  }

  // 3. Si no hay ventana válida futura ni actual, retornar -1 (no forzar el
  // último segmento, que dejaría la letra desincronizada con el audio).
  return idx;
}

// Lee una variable CSS del tema actual para usarla en el canvas.
// fillStyle/strokeStyle no resuelven variables CSS directamente, así que se
// resuelven aquí una vez por frame (o por cambio de tema).
function cssVar(name, fallback = '') {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch (e) {
    return fallback;
  }
}

// Convierte un color hex (#RRGGBB o #RGB) a rgba con alpha dada.
function hexToRgba(hex, alpha) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawLyricsBar(canvas, ctx, currentTime) {
  // K3: ya no se exige el flag de grabación. El monitor de letras debe pintar
  // también en modo preview/monitor (antes quedaba en blanco hasta empezar a
  // grabar, lo que engañaba al usuario: "no hay letra").
  if (!Array.isArray(textSegments) || !textSegments.length) return;

  const currentIdx = getActiveSegmentIndex(textSegments, currentTime);
  if (currentIdx === -1) return;

  const seg = textSegments[currentIdx];

  // área de letra proporcional al alto del canvas (en vez de 100 px fijos) para
  // no colapsar ni superponerse con el pentagrama si el contenedor cambia de
  // tamaño (el canvas karaoke no tiene ResizeObserver propio).
  const lyricH = Math.max(60, canvas.height * 0.14);
  const lyricY = canvas.height - lyricH;

  ctx.fillStyle = hexToRgba(cssVar('--bg-main', '#0c0a10'), 0.8);
  ctx.fillRect(0, lyricY, canvas.width, lyricH);

  // Texto de la línea actual: más grande y en amarillo
  ctx.textAlign = "center";
  ctx.fillStyle = cssVar('--accent', '#f5b942');
  ctx.font = "bold 30px Arial";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(seg.text || "", canvas.width / 2, lyricY + lyricH * 0.35);

  // Resaltar la palabra activa dentro de la línea actual (fondo verde sobre la
  // palabra que se está cantando). Se calcula su posición X dentro del texto
  // centrado acumulando los anchos de las palabras previas con la misma fuente.
  if (Array.isArray(seg.words) && seg.words.length) {
    const palabraActiva = seg.words.find((w) => {
      const st = Number.isFinite(w.start) ? w.start : -1;
      const en = Number.isFinite(w.end) ? w.end : -1;
      return st >= 0 && en > st && currentTime >= st && currentTime < en;
    });
    if (palabraActiva) {
      const textoCompleto = seg.text || "";
      const totalWidth = ctx.measureText(textoCompleto).width;
      const startX = canvas.width / 2 - totalWidth / 2;
      const espacioAncho = ctx.measureText(" ").width;
      let x = startX;
      const palabraTexto = palabraActiva.word || palabraActiva.text || "";
      const palabraAncho = ctx.measureText(palabraTexto).width;
      let encontrado = false;
      for (const w of seg.words) {
        const t = w.word || w.text || "";
        if (w === palabraActiva) {
          encontrado = true;
          break;
        }
        x += ctx.measureText(t).width + espacioAncho;
      }
      if (encontrado && palabraAncho > 0) {
        const pad = 4;
        ctx.fillStyle = hexToRgba(cssVar('--accent-secondary', '#e84393'), 0.35);
        const bx = x - pad;
        const by = lyricY + lyricH * 0.35 - 26;
        ctx.fillRect(bx, by, palabraAncho + pad * 2, 32);
      }
    }
  }

  // Siguiente línea (opcional: un poco de contexto)
  const next = textSegments[currentIdx + 1];
  if (next) {
    ctx.fillStyle = cssVar('--text-muted', '#c3b6cf');
    ctx.font = "italic 20px Arial";
    ctx.fillText(next.text || "", canvas.width / 2, lyricY + lyricH * 0.82);
  }
}

let meterBuf = null;
// K3: deben ser arrays (referencias) — setBarWidth escribe el suavizado en
// smoothedRef[0]. Antes eran primitivos pasados como [smoothedMicX] (array
// temporal nuevo por frame), el suavizado se perdía y la barra casi no se movía.
const smoothedMic1 = [0];
const smoothedMic2 = [0];

// Umbrales de micrófono importados de config.js (O-N1: centralizados, sin duplicar).
// Ver MIC_SILENCE_THRESHOLD y MIC_NOISE_HIGH_THRESHOLD en modules/config.js.
// (M5: el import PITCH_RMS_THRESHOLD se eliminó — nunca se usó en código.)

// (M5: quickRms eliminado — su único llamador en loop() no usaba el resultado.)

// Suavizado exponencial: 15% nuevo + 85% anterior = sube/baja suave, sin parpadeo
function setBarWidth(barId, analyser, smoothedRef, isDuo = false) {
  const bar = document.getElementById(barId);
  if (!bar || !analyser) return;
  if (!meterBuf || meterBuf.length !== analyser.fftSize) meterBuf = new Uint8Array(analyser.fftSize);
  const data = meterBuf;
  analyser.getByteTimeDomainData(data);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = (data[i] - 128) / 128;
    sum += v * v;
  }
  const newRms = Math.sqrt(sum / data.length);
  // Suavizado exponencial (time constant ~4 frames a 60fps)
  smoothedRef[0] = smoothedRef[0] * 0.85 + newRms * 0.15;
  // Si el nivel suavizado está por debajo del umbral, apagar barra (mínimo en dúo)
  const floor = isDuo ? 5 : 0;
  const effectiveRms = smoothedRef[0] < MIC_SILENCE_THRESHOLD ? 0 : smoothedRef[0];
  bar.style.width = Math.min(100, effectiveRms * 220 + floor) + "%";
  // M-N4: indicador visual de nivel de fondo alto (cambia el color de la barra).
  bar.classList.remove("level-low", "level-mid", "level-high");
  if (effectiveRms > MIC_NOISE_HIGH_THRESHOLD) {
    bar.classList.add("level-high");
  } else if (effectiveRms > MIC_SILENCE_THRESHOLD) {
    bar.classList.add("level-mid");
  } else {
    bar.classList.add("level-low");
  }
}

function updateDuoLevels() {
  setBarWidth("karaokeDuoMic1Level", karaokePitchDetectionAnalyser, smoothedMic1, true);
  setBarWidth("karaokeDuoMic2Level", karaokeSplitAnalyser2, smoothedMic2, true);
}

// --- PUNTAJE DE AFINACIÓN POR FRASE (usa la tolerancia del pentagrama) ---
function escHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function targetMidiAt(time, parte) {
  if (!Array.isArray(textSegments)) return null;
  // FIX K4: el cantante objetivo es LA PARTE que corresponde (P1/P2) y el
  // pseudo-"DUO" es solo fallback. Entre segmentos candidatos que empiezan
  // dentro del rango, se prefiere el que arranca más tarde (es el que suena
  // ahora), evitando que el score caiga en una frase anterior.
  // O-V-1: búsqueda binaria sobre segmentos ordenados por start para letras
  // largas. Si no están ordenados, cae al recorrido lineal (fallback seguro).
  let best = null;
  const n = textSegments.length;
  // Búsqueda binaria: encontrar el último segmento con start <= time
  let left = 0, right = n - 1, found = -1;
  while (left <= right) {
    const mid = (left + right) >> 1;
    const st = Number.isFinite(textSegments[mid].start) ? textSegments[mid].start : -1;
    if (st <= time) {
      found = mid;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }
  // Buscar hacia atrás desde 'found' para encontrar el segmento que contenga time
  // y coincida con la parte. No romper por st < time - 1: un segmento largo
  // (modo línea convertido) empieza muy atrás pero aún contiene time.
  for (let i = found; i >= 0; i--) {
    const seg = textSegments[i];
    const st = Number.isFinite(seg.start) ? seg.start : -1;
    if (!(parte === seg.parte || seg.parte === "DUO")) continue;
    const en = Number.isFinite(seg.end) ? seg.end : st;
    if (time >= st && time <= en) {
      best = { i, seg };
      break;
    }
  }
  // Fallback lineal si la búsqueda binaria no encontró nada (segmentos no ordenados)
  if (!best) {
    const candidates = [];
    for (let i = 0; i < n; i++) {
      const seg = textSegments[i];
      if (!(parte === seg.parte || seg.parte === "DUO")) continue;
      if (time < (seg.start || 0) || time > (seg.end || 0)) continue;
      candidates.push({ i, seg });
    }
    const exact = candidates.filter(c => c.seg.parte === parte);
    const list = exact.length ? exact : candidates;
    for (const c of list) {
      const st = c.seg.start || 0;
      const bst = best ? (best.seg.start || 0) : -1;
      if (!best || st > bst) best = c;
    }
  }
  if (!best) {
    // Mejora 3: búsqueda por proximidad temporal — si no hay segmento que
    // contenga exactamente currentTime, tomar el más cercano dentro de ±0.5 s.
    // Así notas cantadas adelantadas o retrasadas aún se califican.
    const PROXIMITY_WINDOW = 0.5;
    let closest = null;
    let closestDist = Infinity;
    for (let i = 0; i < n; i++) {
      const seg = textSegments[i];
      if (!(parte === seg.parte || seg.parte === "DUO")) continue;
      const st = Number.isFinite(seg.start) ? seg.start : 0;
      const en = Number.isFinite(seg.end) ? seg.end : st;
      const dist = time < st ? st - time : time > en ? time - en : 0;
      if (dist <= PROXIMITY_WINDOW && dist < closestDist) {
        closestDist = dist;
        closest = { i, seg };
      }
    }
    if (closest) best = closest;
    else return null;
  }
  const seg = best.seg;
  // P10: sin MIDI real no se inventa Do4 (60); se devuelve null y el frame no
  // se evalúa en accumulateScore().
  let target = Number.isFinite(seg.midi) ? seg.midi : null;
  // M-V-3: también se devuelve el índice de la palabra activa (para el voto
  // mayoritario por palabra). -1 si no hay palabra activa o el segmento no
  // trae words[].
  let wordIdx = -1;
  if (Array.isArray(seg.words)) {
    for (let wi = 0; wi < seg.words.length; wi++) {
      const w = seg.words[wi];
      const ws = Number.isFinite(w.start) ? w.start : -1;
      const we = Number.isFinite(w.end) ? w.end : -1;
      if (time >= ws && time <= we) {
        if (Number.isFinite(w.midi)) target = w.midi;
        wordIdx = wi;
        break;
      }
    }
  }
  return { idx: best.i, target, wordIdx };
}

function accumulateScore(quien, time, freq, tolCents) {
  const hit = targetMidiAt(time, quien);
  // P10: sin nota objetivo no se evalúa la afinación.
  if (!hit || !Number.isFinite(hit.target)) return;
  // La tolerancia está en CENTS (getPentagramTolerance devuelve 100 por defecto
  // = ±1 semitono). Antes se redondeaba la voz a semitono entero y se
  // comparaba contra tol en semitonos (30 semitonos = casi siempre acierto).
  // O1: la tolerancia llega ya leída desde loop() (una sola lectura de
  // localStorage por frame); si no se pasa, se lee aquí como respaldo.
  if (!Number.isFinite(tolCents)) tolCents = getPentagramTolerance();
  // M-V-1: solo contar frames con voz detectada (evaluation !== null). El
  // silencio o pausa entre frases no penalizan el porcentaje.
  const evaluation = evaluatePitchFrame(freq, hit.target, tolCents);
  if (!evaluation) return;

  // O-V-3: cachear texto del segmento al crear el slot para evitar lecturas repetidas
  let slot = scoreData[quien][hit.idx];
  if (!slot) {
    const textoLinea = textSegments[hit.idx]?.text || `Línea ${hit.idx + 1}`;
    slot = scoreData[quien][hit.idx] = { total: 0, ok: 0, text: textoLinea };
  }
  slot.total++;
  if (evaluation.ok) slot.ok++;

  // M-V-3: acumular también por palabra para el voto mayoritario del % final.
  if (hit.wordIdx >= 0) {
    const word = textSegments[hit.idx]?.words?.[hit.wordIdx];
    const wordKey = `${hit.idx}:${hit.wordIdx}`;
    let wSlot = wordScoreData[quien][wordKey];
    if (!wSlot) {
      const wordText = (word && (word.word || word.text)) || `Palabra ${hit.wordIdx + 1}`;
      wSlot = wordScoreData[quien][wordKey] = { total: 0, ok: 0, text: wordText, segIdx: hit.idx };
    }
    wSlot.total++;
    if (evaluation.ok) wSlot.ok++;
  }
}

function starStr(pct) {
  const n = pct >= 90 ? 5 : pct >= 75 ? 4 : pct >= 60 ? 3 : pct >= 40 ? 2 : pct >= 20 ? 1 : 0;
  return "★".repeat(n) + "☆".repeat(5 - n);
}

function summarizeScore(quien) {
  const slots = scoreData[quien];
  let lineTotal = 0, lineOk = 0, nLines = 0, best = null, worst = null;
  // M-V-4: umbral mínimo de frames evaluados por línea para que cuente en el
  // resumen. Evita porcentajes basados en 1-2 frames (ruido estadístico).
  const MIN_FRAMES_POR_LINEA = 3;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s || s.total < MIN_FRAMES_POR_LINEA) continue;
    nLines++;
    lineTotal += s.total;
    lineOk += s.ok;
    const p = Math.round(100 * s.ok / s.total);
    const txt = s.text || (textSegments[i] && textSegments[i].text) || `Línea ${i + 1}`;
    if (!best || p > best.p) best = { p, txt };
    if (!worst || p < worst.p) worst = { p, txt };
  }

  // M-V-3: el % final se calcula con voto mayoritario por palabra: una palabra
  // cuenta como correcta si más del 50% de sus frames evaluados estuvieron
  // afinados. Así el puntaje refleja notas/palabras correctas y no la cantidad
  // de frames (una nota larga ya no pesa más que una corta).
  const words = wordScoreData[quien];
  const wordKeys = Object.keys(words);
  let correctWords = 0, evaluatedWords = 0, totalFrames = 0;
  const MIN_FRAMES_POR_PALABRA = 2;
  for (const key of wordKeys) {
    const w = words[key];
    if (!w || w.total < MIN_FRAMES_POR_PALABRA) continue;
    evaluatedWords++;
    totalFrames += w.total;
    if (w.ok / w.total >= 0.5) correctWords++;
  }

  // El % principal usa el voto por palabra cuando hay datos de palabra; si no,
  // cae al % por línea (letras sin tiempos por palabra); si no hay nada, null.
  let pct, frames, n;
  if (evaluatedWords > 0) {
    pct = Math.round(100 * correctWords / evaluatedWords);
    frames = totalFrames;
    n = evaluatedWords;
  } else if (lineTotal > 0) {
    pct = Math.round(100 * lineOk / lineTotal);
    frames = lineTotal;
    n = nLines;
  } else {
    return null;
  }

  return { pct, n, frames, best, worst, words: evaluatedWords, correctWords };
}

function renderScoreboard() {
  const box = $("karaokeScore");
  const s1 = summarizeScore("P1");
  const s2 = karaokeDuoSplitMode ? summarizeScore("P2") : null;
  const line = (tag, s) => {
    if (!s) return "";
    // M-V-3/M-V-5: muestra palabras evaluadas cuando hay datos por palabra y
    // protege el acceso a best/worst (pueden ser null si no hubo líneas válidas).
    const unidad = s.words > 0 ? `${s.words} palabras` : `${s.n} líneas`;
    const detalleLineas = (s.best && s.worst)
      ? `<br><small>Mejor: ${escHtml(s.best.txt)} (${s.best.p}%) / A pulir: ${escHtml(s.worst.txt)} (${s.worst.p}%)</small>`
      : "";
    return `<div style="margin-top:8px;"><b>${tag}: ${s.pct}/100 ${starStr(s.pct)}</b> <span style="color:var(--text-muted);">(${unidad}, ${s.frames} frames evaluados)</span>${detalleLineas}</div>`;
  };
  const html = line(karaokeDuoSplitMode ? "P1" : "Tu puntaje", s1) + (s2 ? line("P2", s2) : "");
  if (box) {
    if (html) {
      box.innerHTML = `<h4 style="margin:0 0 4px 0;">Puntaje de afinación</h4>${html}`;
      box.style.display = "block";
    } else {
      box.innerHTML = `<h4 style="margin:0 0 4px 0;">Puntaje de afinación</h4><p style="color: var(--text-muted);">Sin datos de afinación suficientes para mostrar puntaje.</p>`;
      box.style.display = "block";
    }
  }
  if (s1 && !s2) return `Puntaje: ${s1.pct}/100 ${starStr(s1.pct)}`;
  if (s1 && s2) return `P1: ${s1.pct}  P2: ${s2.pct}`;
  return "";
}

// Constraints agnósticos al hardware (USB / 3.5mm / mixto): SIN cancelación
// de eco ni supresión de ruido (el AEC/NS toma al segundo cantante como
// "eco/ruido" y lo deja bajo y entrecortado).
// El AGC del navegador va APAGADO: es un lazo de ganancia lento que sube el
// nivel cuando callas y lo baja tras las notas fuertes, y ese vaivén queda
// grabado (se oye igual en la voz sola y en la mezcla). El nivel de entrada se
// compensa después con una ganancia ESTÁTICA calculada una vez por toma
// (computeVoiceNormGain), que no puede bombear.
function buildMicConstraints(micId) {
  const base = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  if (micId) return { audio: { ...base, deviceId: { exact: micId } } };
  return { audio: { ...base } };
}

async function requestMicStream(micId) {
  // C4: devuelve { stream, fallback, error }. `fallback` es el stream
  // reintentado sin deviceId (OverconstrainedError/NotFoundError); `error` solo
  // se llena si ambos intentos fallaron, para que el llamador decida el aviso.
  try {
    const stream = await navigator.mediaDevices.getUserMedia(buildMicConstraints(micId));
    return { stream, fallback: null, error: null };
  } catch (err) {
    // Fallback agnóstico: si el deviceId exacto falla (dispositivo ocupado,
    // mismo hardware elegido dos veces, jack 3.5 compartido), reintentar sin
    // deviceId pero manteniendo el procesamiento desactivado.
    if (micId && (err?.name === "OverconstrainedError" || err?.name === "NotFoundError")) {
      console.warn("Reintentando micrófono sin deviceId exacto:", err?.message || err);
      try {
        const fallbackStream = await navigator.mediaDevices.getUserMedia(buildMicConstraints(null));
        return { stream: fallbackStream, fallback: fallbackStream, error: null };
      } catch (err2) {
        return { stream: null, fallback: null, error: err2 };
      }
    }
    return { stream: null, fallback: null, error: err };
  }
}

export function rmsOfAudioBuffer(buffer) {
  if (!buffer || !buffer.length) return 0;
  const data = buffer.getChannelData(0);
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / data.length);
}

// RMS robusto (percentil 90 por ventanas de 100 ms): las pausas entre frases
// no diluyen la medida, así el balance y la normalización usan el nivel REAL
// del canto y no el silencio. Agnóstico al hardware.
export function singingRmsOfBuffer(buffer) {
  if (!buffer || !buffer.length) return 0;
  const data = buffer.getChannelData(0);
  const win = Math.max(1, Math.floor(buffer.sampleRate / 10));
  const rmsList = [];
  for (let start = 0; start < data.length; start += win) {
    const end = Math.min(data.length, start + win);
    let sum = 0;
    for (let i = start; i < end; i++) sum += data[i] * data[i];
    rmsList.push(Math.sqrt(sum / (end - start)));
  }
  if (!rmsList.length) return 0;
  rmsList.sort((a, b) => a - b);
  return rmsList[Math.min(rmsList.length - 1, Math.floor(rmsList.length * 0.9))];
}

// Nivel de trabajo de la voz (RMS percentil 90) tras la normalización estática.
// -24 dBFS: por encima del umbral del vocal-gate (-38 dB), así la voz cantada
// no se atenúa nunca y el ambiente del cuarto (que vive más abajo) sí se
// recorta. Sin AGC, la normalización es lo único que fija el nivel.
const VOICE_WORK_RMS = 0.06;

// Ganancia ESTÁTICA para llevar la voz a VOICE_WORK_RMS. Se calcula del archivo
// completo (percentil 90 de ventanas de 100 ms), NO por bloques: es una
// constante por toma, así que no puede producir el vaivén de nivel que hacían
// el AGC del navegador y el escalón del gate. Tope ×16 (+24 dB) para no
// amplificar el hiss de mics muy flojos.
export function computeVoiceNormGain(buffer) {
  const rms = singingRmsOfBuffer(buffer);
  if (!(rms > 0.0008)) return 1; // silencio: no amplificar ruido de fondo
  return Math.max(0.25, Math.min(16, VOICE_WORK_RMS / rms));
}

export function peakOfBuffer(buffer) {
  if (!buffer || !buffer.numberOfChannels) return 0;
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const a = data[i] >= 0 ? data[i] : -data[i];
      if (a > peak) peak = a;
    }
  }
  return peak;
}

// Multiplica el buffer EN SITIO por una ganancia fija: normalización estática
// del máster tras el render. Al no ser un seguidor de nivel, no bombea.
export function applyStaticGain(buffer, gain) {
  if (!buffer || !(gain > 0) || gain === 1) return;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] *= gain;
  }
}

// Mezcla las dos voces del dúo en un solo blob WAV con balance automático
// de niveles: el mic más bajito (p.ej. 3.5mm frente a USB) se sube hasta
// +12 dB para igualarlo al más fuerte. Así el fix no depende del hardware.
async function combineDuoVoiceBlobs(blob1, blob2) {
  // Offline: solo decodifica (luego remuestrea al mezclar), sin warnings.
  const decodeCtx = new OfflineAudioContext(1, 1, 44100);
  try {
    const [buf1, buf2] = await Promise.all([
      decodeCtx.decodeAudioData((await blob1.arrayBuffer()).slice(0)),
      decodeCtx.decodeAudioData((await blob2.arrayBuffer()).slice(0))
    ]);
    const rms1 = singingRmsOfBuffer(buf1);
    const rms2 = singingRmsOfBuffer(buf2);
    // Piso de silencio realista: los mics lograron RMS ~0.001 cantando flojo.
    // Objetivo 0.055 (no 0.07): al sumar DOS voces la energía total sube
    // (+3~6 dB si cantan lo mismo con sangrado); con 0.055 el dúo combinado
    // queda al mismo nivel total que un solo, y la mezcla final no deja la
    // pista enterrada bajo las voces.
    const SILENCE_FLOOR = 0.0008;
    const VOICE_TARGET = 0.055;
    let g1 = 1, g2 = 1;
    const audible1 = rms1 > SILENCE_FLOOR;
    const audible2 = rms2 > SILENCE_FLOOR;
    if (audible1 && audible2) {
      // Igualar el mic bajito al fuerte (hasta +18 dB) y luego llevar el
      // conjunto al nivel objetivo (hasta +21 dB extra).
      if (rms1 >= rms2) g2 = Math.min(8, rms1 / rms2);
      else g1 = Math.min(8, rms2 / rms1);
      const master = Math.min(12, VOICE_TARGET / Math.max(rms1 * g1, rms2 * g2));
      g1 *= master;
      g2 *= master;
    } else if (audible1 || audible2) {
      const loud = Math.max(rms1, rms2);
      const master = Math.min(12, VOICE_TARGET / loud);
      g1 *= master;
      g2 *= master;
    } else {
      console.warn("Ambas voces bajo el piso de silencio: acerca los mics y sube el volumen de entrada en Windows.");
    }
    const HEADROOM = 0.8;
    // Duración (no muestras): las fuentes se remuestrean solas al rate del
    // contexto, pero el largo debe calcularse en segundos (USB 48k vs 44.1k).
    const sampleRate = buf1.sampleRate;
    const length = Math.ceil(
      Math.max(buf1.length / buf1.sampleRate, buf2.length / buf2.sampleRate) * sampleRate
    );
    // C2: `offline` puede reasignarse en el catch de abajo (contexto NUEVO
    // sin worklet si addModule no resuelve), por eso es `let`.
    let offline = new OfflineAudioContext(1, length, sampleRate);
    // Limpieza POR MIC antes de sumar: con los dos mics en el mismo cuarto
    // cada uno capta al otro cantante con retardo; al sumarlos en mono ese
    // sangrado produce filtro peine y el mic más flojo suena "encerrado".
    // El gate por mic cierra el que no está cantando y el sangrado no se suma.
    // Si el worklet no carga en offline, se suma sin gate (como antes).
    let duoGate1 = null, duoGate2 = null;
    try {
      await loadVocalGateProcessor(offline);
      duoGate1 = createVocalGateNode(offline, 1);
      duoGate2 = createVocalGateNode(offline, 1);
    } catch (gateErr) {
      console.warn("Gate por mic no disponible, se combinan sin gate:", gateErr?.message || gateErr);
      // C2: si loadVocalGateProcessor rechazó por timeout, addModule sigue
      // PENDIENTE en este contexto y startRendering() de aquí puede no terminar
      // nunca (patrón documentado en applyVoiceCleanupToBlob). Se descarta el
      // contexto contaminado: el grafo de abajo se construye sobre `offline`,
      // ahora un contexto NUEVO sin worklet.
      offline = new OfflineAudioContext(1, length, sampleRate);
      duoGate1 = null;
      duoGate2 = null;
    }
    // El gate va DESPUÉS de la ganancia de balance: así ve la voz ya nivelada
    // y su umbral significa lo mismo para los dos micrófonos, canten fuerte o
    // flojo. El headroom se aplica una sola vez, a la suma.
    const sumGain = offline.createGain();
    sumGain.gain.value = HEADROOM;
    sumGain.connect(offline.destination);
    const src1 = offline.createBufferSource();
    src1.buffer = buf1;
    const hp1 = offline.createBiquadFilter();
    hp1.type = "highpass";
    hp1.frequency.value = 100;
    const gain1 = offline.createGain();
    gain1.gain.value = g1;
    src1.connect(hp1);
    hp1.connect(gain1);
    if (duoGate1) { gain1.connect(duoGate1); duoGate1.connect(sumGain); }
    else gain1.connect(sumGain);
    const src2 = offline.createBufferSource();
    src2.buffer = buf2;
    const hp2 = offline.createBiquadFilter();
    hp2.type = "highpass";
    hp2.frequency.value = 100;
    const gain2 = offline.createGain();
    gain2.gain.value = g2;
    src2.connect(hp2);
    hp2.connect(gain2);
    if (duoGate2) { gain2.connect(duoGate2); duoGate2.connect(sumGain); }
    else gain2.connect(sumGain);
    src1.start(0);
    src2.start(0);
    const rendered = await offline.startRendering();
    console.log(`Dúo balanceado: rms1=${rms1.toFixed(4)} g1=${g1.toFixed(2)}, rms2=${rms2.toFixed(4)} g2=${g2.toFixed(2)} (gate por mic: ${duoGate1 && duoGate2 ? "sí" : "no"})`);
    return await getAudioController().encodeWavToBlob(rendered);
  } finally {
    if (typeof decodeCtx.close === "function") {
      try { await decodeCtx.close(); } catch (e) {}
    }
  }
}

let karaokePreviewUrl = null;
let karaokeMixUrl = null;

function revokePreviewUrl() {
  if (karaokePreviewUrl) {
    try { URL.revokeObjectURL(karaokePreviewUrl); } catch (e) {}
    karaokePreviewUrl = null;
  }
}

// Cadena de limpieza de voz compartida por la vista previa y mixKaraoke:
// paso-alto 90 Hz (retumbos) + anti-"tubo" (recorte de las reflexiones de
// cuarto a 300 Hz, que es lo que hace sonar hueca la voz, + presencia a
// 3.5 kHz). Devuelve el último nodo para que el llamador encadene lo que
// siga (gate/compresor).
function buildVoiceCleanupChain(ctx, sourceNode) {
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 90;
  hp.Q.value = 0.707; // Butterworth: sin resonancia en la esquina
  const deBox = ctx.createBiquadFilter();
  deBox.type = "peaking";
  deBox.frequency.value = 280;
  deBox.Q.value = 0.7; // ancho y suave: un corte angosto deja la voz delgada/hueca
  deBox.gain.value = -3.5;
  const presence = ctx.createBiquadFilter();
  presence.type = "peaking";
  presence.frequency.value = 3500;
  presence.Q.value = 1;
  presence.gain.value = 2;
  sourceNode.connect(hp);
  hp.connect(deBox);
  deBox.connect(presence);
  return presence;
}

// Construye el grafo de la vista previa (normalización + EQ + nivel) y lo
// renderiza. `withGate` exige que loadVocalGateProcessor ya haya resuelto
// sobre `ctx`.
function renderVoicePreview(ctx, decoded, withGate) {
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  // Ganancia estática antes del EQ/gate (igual que en la mezcla): sin AGC el
  // nivel crudo depende del micrófono y el gate necesita un rango fijo.
  const norm = ctx.createGain();
  norm.gain.value = computeVoiceNormGain(decoded);
  src.connect(norm);
  const tail = buildVoiceCleanupChain(ctx, norm);
  const previewLevel = ctx.createGain();
  previewLevel.gain.value = 0.55; // mismo nivel que VOICE_LEVEL en mixKaraoke
  if (withGate) {
    const gate = createVocalGateNode(ctx, decoded.numberOfChannels);
    tail.connect(gate);
    gate.connect(previewLevel);
  } else {
    tail.connect(previewLevel);
  }
  previewLevel.connect(ctx.destination);
  src.start(0);
  return ctx.startRendering();
}

// Aplica la cadena anti-tubo + normalización estática + vocal-gate a un blob de
// voz para la vista previa. La normalización es la MISMA que usa mixKaraoke, y
// al final se aplica el mismo nivel de escucha (0.55): así "voz sola" suena al
// nivel que tendrá en la mezcla y el AGC puede quedar apagado.
// Si algo falla, el llamador usa el blob crudo.
async function applyVoiceCleanupToBlob(blob) {
  const arrBuf = await blob.arrayBuffer();
  const probeCtx = new OfflineAudioContext(1, 1, 44100);
  const decoded = await probeCtx.decodeAudioData(arrBuf);

  // El gate se intenta en SU PROPIO contexto. Si addModule no resuelve (CSP,
  // Safari, red), el timeout rechaza pero el addModule sigue pendiente y
  // startRendering() de ESE contexto puede no terminar nunca. Por eso el
  // fallback sin gate se renderiza en un contexto NUEVO, sin addModule.
  let rendered = null;
  const gateCtx = new OfflineAudioContext(
    decoded.numberOfChannels,
    decoded.length,
    decoded.sampleRate
  );
  try {
    // 4 s: la vista previa es interactiva. Si el worklet no está listo, es
    // mejor escucharla sin gate que dejar el player vacío 15 s.
    await loadVocalGateProcessor(gateCtx, 4000);
    rendered = await renderVoicePreview(gateCtx, decoded, true);
  } catch (gateErr) {
    console.warn("Vista previa sin vocal-gate (se limpia solo con EQ):", gateErr);
  }

  if (!rendered) {
    const fallbackCtx = new OfflineAudioContext(
      decoded.numberOfChannels,
      decoded.length,
      decoded.sampleRate
    );
    rendered = await renderVoicePreview(fallbackCtx, decoded, false);
  }

  // Seguro estático: si la toma venía muy picuda (un grito), el factor norm puede
  // dejar picos por encima de 0 dBFS. Se escala una vez, sin limitador.
  const peak = peakOfBuffer(rendered);
  if (peak > 0.89) applyStaticGain(rendered, 0.89 / peak);
  return await getAudioController().encodeWavToBlob(rendered);
}

// Secuencia para que una publicación vieja (que termine después de una más
// reciente) no pise la vista previa vigente.
let previewCleanupSeq = 0;
// P16: la invalidación por toma usa karaokeRec.token (sustituye al antiguo
// karaokeTakeEpoch): discardKaraokeVoicePreview() y abort() lo incrementan y
// los onstop capturan el token al crear el recorder. No usar previewCleanupSeq
// para esto: en dúo el onstop de P1 llama a publishVoicePreview (que lo
// incrementa) y rompería el chequeo del onstop de P2.

async function publishVoicePreview(blob, enableMix = true) {
  if (!blob) return; // MEJORA-1: no publicar vacío ni habilitar "Mezclar"
  const voicePlayer = $("karaokeVoicePlayer");
  if (!voicePlayer) return;
  const mySeq = ++previewCleanupSeq;
  // K3: validar token de sesión al inicio y tras cada await para no publicar
  // la vista previa de una toma ya descartada (abort / loadKaraokeSong / destroy).
  const myToken = karaokeRec.token;
  if (myToken !== karaokeRec.token) return;
  // La vista previa (voz sola) antes salía en crudo y sonaba hueca/"tubo";
  // ahora pasa por la MISMA cadena anti-tubo que mixKaraoke.
  let previewBlob = blob;
  try {
    previewBlob = await applyVoiceCleanupToBlob(blob);
  } catch (e) {
    console.warn("Vista previa sin limpieza anti-tubo (se usa el blob crudo):", e);
  }
  if (mySeq !== previewCleanupSeq || myToken !== karaokeRec.token) return; // ya hay una publicación más reciente o la toma se descartó
  // MEJORA-1: habilitar "Mezclar" solo si esta publicación sigue vigente.
  const mixBtn = $("karaokeMixBtn");
  if (mixBtn) mixBtn.disabled = !enableMix;
  try {
    // B-a: revocar la URL vieja SOLO ahora (antes, durante el await de la
    // limpieza, el player apuntaba a una URL ya revocada).
    revokePreviewUrl();
    karaokePreviewUrl = URL.createObjectURL(previewBlob);
    voicePlayer.src = karaokePreviewUrl;
    voicePlayer.controls = true;
  } catch (e) {
    console.warn("No se pudo publicar la vista previa de voz:", e);
  }
  // O4: con voz publicada, "Detener" vuelve a estar habilitado (ofrece
  // pausar la vista previa / avisar que la toma ya estaba detenida).
  syncStopButton();
}

// Descarta la toma anterior (blob, vista previa y mezcla) al cargar otro tema o
// iniciar una grabación nueva. Sin esto, una vista previa en vuelo podía
// publicarse DESPUÉS del nuevo arranque y pisar la toma nueva; y al cambiar de
// karaoke, "Mezclar" podía usar la voz vieja con la pista nueva.
function discardKaraokeVoicePreview() {
  previewCleanupSeq++; // invalida cualquier publishVoicePreview en vuelo
  // P16: si aún hay una toma activa (p. ej. cambio de tema mientras se
  // finalizaba o el onstop se demoró más de 2 s), abortarla y limpiar sus
  // recursos. Así ningún onstop/await tardío puede publicar la toma vieja
  // sobre el tema nuevo ni dejar streams/contexto abiertos.
  if (hayTomaActiva()) {
    abort();
    cleanup();
  } else {
    karaokeRec.token++; // M2: invalida callbacks de tomas ya descartadas
    clearFinalizeWatchdog();
  }
  revokePreviewUrl();
  const voicePlayer = $("karaokeVoicePlayer");
  if (voicePlayer) {
    try { voicePlayer.pause(); } catch (e) {}
    voicePlayer.removeAttribute("src");
    try { voicePlayer.load(); } catch (e) {}
  }
  karaokeChunks = [];
  karaokeChunks2 = [];
  karaokeRecordedBlob = null;
  karaokeRecordedBlob2 = null;
  karaokeDuoP2Active = false;
  karaokeDuoCombined = false;
  clearMixResult();
  const mixBtn = $("karaokeMixBtn");
  if (mixBtn) mixBtn.disabled = true;
  // O4: sin voz publicada y sin toma activa, "Detener" vuelve a gris.
  syncStopButton();
}

function duoStatus(text) {
  console.log(text);
  const statusEl = $("karaokeStatus");
  if (statusEl) statusEl.textContent = text;
}

function clearFinalizeWatchdog() {
  if (karaokeFinalizeTimeout) {
    clearTimeout(karaokeFinalizeTimeout);
    karaokeFinalizeTimeout = null;
  }
}

// FIX #18: liberación idempotente de los streams del micrófono. Se invoca
// desde cleanup() una vez que los blobs de voz ya están finalizados (onstop) o
// inmediatamente cuando no hay recorder pendiente.
function releaseKaraokeCaptureStreams() {
  if (karaokeStream) {
    try { karaokeStream.getTracks().forEach(t => t.stop()); } catch (e) {}
    karaokeStream = null;
  }
  if (karaokeStream2) {
    try { karaokeStream2.getTracks().forEach(t => t.stop()); } catch (e) {}
    karaokeStream2 = null;
  }
}

// P16/P9: abort() centraliza la invalidación y parada de los MediaRecorder
// vivos (sustituye a abortMediaRecorders): incrementa el token para que
// ningún await/onstop publique la toma abortada, desasocia handlers, detiene
// los recorders y deja la máquina en idle. No libera streams/contexto: para
// eso está cleanup(), que el llamador invoca cuando corresponde (p. ej.
// catch/finally de startKaraokeRecording o destroyKaraoke).
function abort() {
  karaokeRec.token++;
  const recs = [karaokeRec.recorders.p1, karaokeRec.recorders.p2];
  karaokeRec.recorders.p1 = null;
  karaokeRec.recorders.p2 = null;
  window.karaokeMediaRecorder = null; // K5: solo referencia P1
  karaokeDuoP2Active = false;
  karaokeDuoCombined = false;
  karaokeDuoProcessing = false;
  for (const r of recs) {
    if (!r) continue;
    r.onstop = null;
    r.onerror = null;
    r.ondataavailable = null;
    try {
      if (r.state !== "inactive") r.stop();
    } catch (e) {}
  }
  clearFinalizeWatchdog();
  resolveBlobReady();
  setRecPhase(REC_PHASE.IDLE);
}

// P16: ÚNICA función de limpieza de recursos de captura (streams de mic,
// AudioContext de análisis, watchdog, promesa de blob y fase). Idempotente:
// puede llamarse repetidamente desde reintentos, onstop, watchdog o errores.
// No debe invocarse mientras quede un MediaRecorder pendiente de onstop
// (FIX #18: cerrar antes truncaría el blob final): primero hay que drenarlo o
// abortarlo con abort().
function cleanup() {
  clearFinalizeWatchdog();
  releaseKaraokeCaptureStreams();
  const ctx = karaokePitchDetectionAudioCtx;
  // Anular referencias ANTES del close async: si mientras tanto arranca otra
  // toma con un contexto nuevo, este cleanup ya no lo toca (MEJORA-2).
  karaokePitchDetectionAudioCtx = null;
  karaokePitchDetectionAnalyser = null;
  karaokeSplitAnalyser2 = null;
  if (ctx && ctx.state !== "closed") {
    try {
      const cierre = ctx.close();
      if (cierre && typeof cierre.catch === "function") cierre.catch(() => {});
    } catch (e) {}
  }
  karaokeAudioController = null;
  karaokeDuoP2Active = false;
  karaokeDuoProcessing = false;
  karaokeLoopBusy = false;
  // M1: limpiar el estado de pitch al cerrar la toma (sin esto, un repintado
  // secundario posterior —resize, tema, avatar— dibujaba el punto fantasma de
  // la última nota grabada aunque el micrófono ya esté apagado).
  resetPitchState();
  resolveBlobReady();
  setRecPhase(REC_PHASE.IDLE);
  setKaraokeStartEnabled(true);
  resolveKaraokeStop(); // K1/K2: resolver la promesa de stopKaraokeRecording()
}

let karaokeDuoProcessing = false;

// En dúo, la vista previa final se publica cuando AMBOS recorders entregaron
// su blob; ahí se combinan con balance automático y ese combinado es lo que
// luego usa mixKaraoke. Si P2 nunca arrancó, se publica P1 para no perderlo.
async function tryFinalizeDuoVoice() {
  if (!karaokeDuoSplitMode) return;
  // P16: solo tiene sentido mientras la máquina está deteniendo una toma.
  if (karaokeRec.phase !== REC_PHASE.STOPPING) return;
  if (karaokeRec.recorders.p1 || karaokeRec.recorders.p2) return;
  if (karaokeDuoCombined || karaokeDuoProcessing) return;
  const myToken = karaokeRec.token;
  karaokeDuoProcessing = true;
  let finalizada = false;
  try {
    // Dúo parcial: si solo llegó P2, publicarla como fallback con aviso.
    if (!karaokeRecordedBlob && karaokeRecordedBlob2) {
      karaokeRecordedBlob = karaokeRecordedBlob2;
      karaokeDuoCombined = true;
      finalizada = true;
      duoStatus(`Solo llegó la voz P2 (${karaokeRecordedBlob2.size} bytes). Revisa el mic 1 en Config. Escúchala abajo.`);
      publishVoicePreview(karaokeRecordedBlob2);
      return;
    }
    if (!karaokeRecordedBlob) return;
    if (!karaokeDuoP2Active || !karaokeRecordedBlob2) {
      // P2 no aportó audio: se publica P1 con aviso en vez de silencio total.
      karaokeDuoCombined = true;
      finalizada = true;
      duoStatus(`Solo llegó la voz P1 (${karaokeRecordedBlob.size} bytes). Revisa el mic 2 en Config. Escúchala abajo.`);
      publishVoicePreview(karaokeRecordedBlob);
      return;
    }
    // BUG-A/P16: capturar token y blobs en locales. combineDuoVoiceBlobs()
    // hace awaits largos (decode + render offline); si mientras tanto se
    // cambia de tema o se inicia otra toma (token distinto), esta finalización
    // tardía no debe resucitar la toma vieja ni limpiar recursos de la nueva.
    const blobP1 = karaokeRecordedBlob;
    const blobP2 = karaokeRecordedBlob2;
    try {
      const combinado = await combineDuoVoiceBlobs(blobP1, blobP2);
      if (myToken !== karaokeRec.token) return;
      karaokeRecordedBlob = combinado;
      karaokeDuoCombined = true;
      finalizada = true;
      duoStatus(`Dúo listo: P1+P2 combinadas (${combinado.size} bytes). Escucha tu voz abajo.`);
      publishVoicePreview(combinado);
    } catch (err) {
      if (myToken !== karaokeRec.token) return;
      console.error("No se pudieron combinar las voces del dúo:", err);
      karaokeDuoCombined = true;
      finalizada = true;
      duoStatus(`No se pudieron combinar; se publica la voz P1 (${blobP1.size} bytes).`);
      publishVoicePreview(blobP1);
    }
  } finally {
    if (myToken === karaokeRec.token) {
      karaokeDuoProcessing = false;
      if (finalizada) cleanup();
    }
  }
}

// Watchdog: si tras Detener un onstop no llega (navegador/timing), publicar
// lo que haya en vez de dejar al usuario sin voz y sin mensaje.
function scheduleFinalizeWatchdog() {
  clearFinalizeWatchdog();
  const myToken = karaokeRec.token;
  karaokeFinalizeTimeout = setTimeout(() => {
    karaokeFinalizeTimeout = null;
    if (myToken !== karaokeRec.token) return;
    if (karaokeRec.phase !== REC_PHASE.STOPPING) return;
    if (karaokeDuoCombined) return;
    // C2: si la combinación del dúo sigue en curso (o quedó colgada por un
    // addModule pendiente), re-programar con el tope de reintentos existente:
    // antes el timer moría aquí sin re-armar y la fase STOPPING quedaba eterna
    // con el micrófono y el AudioContext abiertos hasta recargar la página.
    if (karaokeDuoProcessing) {
      karaokeWatchdogReintentos++;
      if (karaokeWatchdogReintentos <= 5) {
        scheduleFinalizeWatchdog();
        return;
      }
      // Tope agotado (~40 s): abort() invalida la finalización en vuelo
      // (token++) para que el resultado tardío no publique, y cleanup() libera
      // streams/contexto y resuelve la promesa de stop.
      duoStatus("La combinación del dúo tardó demasiado; se canceló la toma. Revisa F12 → Consola para ver los detalles.");
      abort();
      cleanup();
      return;
    }
    // H8/K6: si P2 sigue activo y puede llegar su blob, reprogramar con tope
    // de reintentos (~40 s) para no crear un timer infinito.
    if (karaokeDuoSplitMode && karaokeDuoP2Active && !karaokeRecordedBlob2) {
      karaokeWatchdogReintentos++;
      if (karaokeWatchdogReintentos <= 5) {
        scheduleFinalizeWatchdog();
        return;
      }
    }
    // P16: rescate — el onstop no llegó. Desasociar y detener lo que quede
    // pendiente para que ningún callback tardío pueda publicar o limpiar dos
    // veces, y cerrar la toma con los blobs ya recibidos.
    const recs = [karaokeRec.recorders.p1, karaokeRec.recorders.p2];
    karaokeRec.recorders.p1 = null;
    karaokeRec.recorders.p2 = null;
    window.karaokeMediaRecorder = null; // K5: solo referencia P1
    for (const r of recs) {
      if (!r) continue;
      r.onstop = null;
      r.onerror = null;
      r.ondataavailable = null;
      try { r.stop(); } catch (e) {}
    }
    // K1: modo no-dúo — SOLO rescate (nunca republicar): si no llegó el blob,
    // avisar; si llegó, el onstop ya lo hizo todo. cleanup() cierra recursos.
    if (!karaokeDuoSplitMode) {
      if (!karaokeRecordedBlob) {
        duoStatus("No llegó ninguna voz (0 chunks). Abre F12 → Consola y envíame lo que salga.");
      }
      cleanup();
      return;
    }
    // H8: si ambos blobs llegaron pero no se combinaron, intentar combinar.
    if (karaokeRecordedBlob && karaokeRecordedBlob2 && !karaokeDuoCombined) {
      tryFinalizeDuoVoice();
      return;
    }
    // K6: tope agotado — P2 nunca respondió: degradar publicando P1.
    if (karaokeRecordedBlob && !karaokeRecordedBlob2) {
      karaokeDuoCombined = true;
      const motivo = karaokeDuoP2Active
        ? `P2 no respondió tras ${karaokeWatchdogReintentos * 8} s; se publica la voz P1 (${karaokeRecordedBlob.size} bytes).`
        : `Solo llegó la voz P1 (${karaokeRecordedBlob.size} bytes). Escúchala abajo; revisa el mic 2.`;
      duoStatus(motivo);
      publishVoicePreview(karaokeRecordedBlob);
      cleanup();
      return;
    }
    // Dúo parcial: solo P2.
    if (!karaokeRecordedBlob && karaokeRecordedBlob2) {
      karaokeDuoCombined = true;
      karaokeRecordedBlob = karaokeRecordedBlob2;
      duoStatus(`Solo llegó la voz P2 (${karaokeRecordedBlob2.size} bytes). Escúchala abajo; revisa el mic 1.`);
      publishVoicePreview(karaokeRecordedBlob2);
      cleanup();
      return;
    }
    // No llegó nada: limpiar y avisar (modo dúo y no-dúo).
    duoStatus("No llegó ninguna voz (0 chunks). Abre F12 → Consola y envíame lo que salga.");
    cleanup();
  }, 8000);
}

function logStreamInfo(tag, stream) {
  try {
    const tracks = (stream?.getAudioTracks() || []).map(t => ({
      label: t.label, readyState: t.readyState, muted: t.muted, enabled: t.enabled
    }));
    console.log(`${tag}:`, JSON.stringify(tracks));
  } catch (e) {
    console.warn(`${tag}: no se pudo inspeccionar el stream.`);
  }
}

function setKaraokeStartEnabled(habilitado) {
  const b = $("karaokeStartBtn");
  if (b) b.disabled = !habilitado;
}

function abortKaraokeStartError() {
  const e = new Error("Inicio de grabación abortado (cambiaste de pestaña).");
  e.karaokeAbort = true;
  return e;
}

// P16: error de configuración ya explicado al usuario (mismo dispositivo en
// ambos mics, etc.). El catch limpia recursos pero no duplica el mensaje.
function karaokeHandledStartError() {
  const e = new Error("Inicio de karaoke cancelado por configuración.");
  e.karaokeHandled = true;
  return e;
}

// P16: pide stop() al recorder del slot. Devuelve true si queda pendiente de
// su onstop (aunque su .state ya figure "inactive": varios navegadores lo
// cambian en cuanto stop() retorna). Solo suelta el slot si stop() lanza.
function requestRecorderStop(slot) {
  const r = karaokeRec.recorders[slot];
  if (!r) return false;
  try {
    if (r.state !== "inactive") r.stop();
    return true;
  } catch (e) {
    console.warn(`No se pudo detener MediaRecorder ${slot}:`, e);
    r.onstop = null;
    r.onerror = null;
    r.ondataavailable = null;
    karaokeRec.recorders[slot] = null;
    return false;
  }
}

// P16: efectos de UI/comunes de pasar a stopping (pausa de pista, indicadores,
// estado y puntaje). Compartido por stopKaraokeRecording() y por el rescate
// cuando un recorder se detiene solo en plena grabación. No toca recorders ni
// recursos: eso lo deciden stopKaraokeRecording()/cleanup().
function finishStopUi() {
  karaokeLoopBusy = false;
  // M1: el punto/rastro no deben sobrevivir a la toma detenida (mismo motivo
  // que el reset de cleanup(); finishStopUi corre antes de que llegue el onstop).
  resetPitchState();
  const duoIndicator = $("karaokeDuoIndicator");
  if (duoIndicator) duoIndicator.style.display = "none";
  const soloMicIndicator = $("karaokeSoloMicIndicator");
  if (soloMicIndicator) soloMicIndicator.style.display = "none";

  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  if (track) {
    try { track.pause(); } catch (e) {}
  }

  const scoreTxt = renderScoreboard();
  const statusEl = $("karaokeStatus");
  if (statusEl) {
    statusEl.textContent = scoreTxt
      ? `Grabación detenida. ${scoreTxt}. Escucha tu voz abajo.`
      : "Grabación detenida. Escucha tu voz abajo.";
  }
  // M-K4: feedback inmediato cuando no hay datos de afinación para mostrar
  if (!scoreTxt) {
    toast("Sin datos de afinación para mostrar puntaje en este karaoke.", "warn", 4000);
  }
  console.log("Grabación de karaoke detenida.");
}

// P16: el recorder P1 se detuvo solo en plena grabación (error del dispositivo,
// pista cerrada, etc.). Su slot y su blob ya están resueltos en el onstop;
// cerrar la toma igual que un stop normal sin volver a tocar ese recorder.
function finalizeUnexpectedRecorderStop() {
  setRecPhase(REC_PHASE.STOPPING);
  karaokeLoopSession++;
  if (karaokePitchLoopRafId) {
    cancelAnimationFrame(karaokePitchLoopRafId);
    karaokePitchLoopRafId = null;
  }
  const pendingB = requestRecorderStop("p2");
  window.karaokeMediaRecorder = null; // K5: solo referencia P1
  finishStopUi();
  if (karaokeDuoSplitMode) {
    // El watchdog cubre una espera larga de P2 y el caso sin blobs
    // (tryFinalizeDuoVoice retorna sin finalizar; cleanup() lo cancela si ya
    // quedó finalizada).
    karaokeWatchdogReintentos = 0;
    scheduleFinalizeWatchdog();
    if (!pendingB) tryFinalizeDuoVoice();
    return;
  }
  if (pendingB) {
    karaokeWatchdogReintentos = 0;
    scheduleFinalizeWatchdog();
  } else {
    cleanup();
  }
}

// O-N3 / M-N1 / M-N2: cadena de mic reutilizable para P1 y P2.
//   1. MediaStreamSource -> 2. GainNode (ganancia de sensibilidad del usuario,
//      0-100 -> 0-2 lineal, 100 = 1.0 sin cambio) ->
//   3. BiquadFilter high-pass 90 Hz (elimina zumbido/ruido de baja frecuencia
//      de la captura cruda) ->
//   4. Analyser (fftSize 2048) para pitch y barras de nivel.
// Devuelve { source, gainNode, hpf, analyser }. El llamador conecta source al
// MediaRecorder (o a un MediaStreamDestination si quiere grabar ya filtrado),
// y analyser para pitch/barras.
function createMicChain(ctx, stream, micNum) {
  const source = ctx.createMediaStreamSource(stream);

  // M-N1: ganancia de sensibilidad del mic (guardada en localStorage).
  const gainPct = getMicGain(micNum);
  const gainNode = ctx.createGain();
  gainNode.gain.value = Math.max(0, Math.min(2, gainPct / 50));

  // M-N2 / O-N2: high-pass 90 Hz para eliminar zumbido, viento y retumbos
  // de baja frecuencia de la captura del mic.
  const hpf = ctx.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = 90;
  hpf.Q.value = 0.707;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;

  source.connect(gainNode);
  gainNode.connect(hpf);
  hpf.connect(analyser);

  return { source, gainNode, hpf, analyser };
}

export async function startKaraokeRecording() {
  // P16: transición idempotente idle → starting. Si ya hay una toma en curso
  // (starting/recording/stopping), un segundo clic no hace nada.
  if (karaokeRec.phase !== REC_PHASE.IDLE) return;

  let track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  if (!track || !track.src) {
    toast("Primero selecciona un karaoke desde la Biblioteca.", "warn");
    return;
  }

  // M-K3: validar que haya letras con notas MIDI para evaluar afinación.
  const hasValidLyrics = Array.isArray(textSegments) && textSegments.length > 0 &&
    textSegments.some(s => Number.isFinite(s.midi));
  if (!hasValidLyrics) {
    toast("Este karaoke no tiene notas de referencia para evaluar afinación. Grabarás sin puntaje.", "warn", 5000);
  }

  // Toma nueva: invalida cualquier resto de la toma anterior (recorders,
  // streams/contexto, watchdog, token y vista previa) antes de capturar el
  // token de este intento.
  abort();
  cleanup();
  discardKaraokeVoicePreview();
  const myToken = ++karaokeRec.token;
  setRecPhase(REC_PHASE.STARTING);
  const isCurrentToken = () => myToken === karaokeRec.token;

  // El loop de preview deja de pintar en cuanto empieza el arranque: durante
  // la toma (y el priming de la pista) dibuja `programarLoop()` con pitch real.
  stopKaraokePreviewLoop();
  // K6: contador del watchdog limpio en cada arranque (una toma nueva no debe
  // heredar los reintentos agotados de una toma anterior degradada).
  karaokeWatchdogReintentos = 0;
  // FIX #9: muerte de la cadena rAF anterior y botón Iniciar bloqueado.
  karaokeLoopSession++;
  if (karaokePitchLoopRafId) {
    cancelAnimationFrame(karaokePitchLoopRafId);
    karaokePitchLoopRafId = null;
  }
  setKaraokeStartEnabled(false);

  resetBlobReadyPromise();
  duoPitchTurn = 0;
  scoreData = { P1: [], P2: [] };
  wordScoreData = { P1: {}, P2: {} };
  // M1/M2: toma nueva = historial y suavizado en cero (el punto no arranca en
  // la posición de la toma anterior; cleanup() ya lo hizo, aquí se deja explícito).
  resetPitchState();
  const scoreBoxAtStart = $("karaokeScore");
  if (scoreBoxAtStart) { scoreBoxAtStart.innerHTML = ""; scoreBoxAtStart.style.display = "none"; }

  // Durante una grabación nueva no hay voz lista; se habilita "Mezclar"
  // recién cuando el onstop construye el blob (FIX #18).
  const mixBtnAtStart = $("karaokeMixBtn");
  if (mixBtnAtStart) mixBtnAtStart.disabled = true;

  try {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;

    // FIX (K1): reproducir la pista ANTES de pedir el micrófono, dentro del
    // gesto del usuario (click). Llamarlo después de `getUserMedia` solía
    // provocar NotAllowedError de autoplay y la pista quedaba muda. El priming
    // se hace MUTEADO y luego se pausa + reset a 0: los recorders arrancan ya
    // con el tiempo de la pista en 0 cuando el bucle del primer frame arranca.
    let trackPlaybackFailed = false;
    try {
      track.volume = 0;
      await track.play();
      // P16: si el arranque fue abortado mientras play() resolvía, no tocar
      // la pista (pudo empezar otra toma con su propio priming/play).
      if (!isCurrentToken()) throw abortKaraokeStartError();
      track.pause();
      track.currentTime = 0;
      track.volume = 0.5;
    } catch (e) {
      if (e && e.karaokeAbort) throw e;
      trackPlaybackFailed = true;
      // M1: si play() falló (autoplay bloqueado, red), la pista quedaba en
      // volume = 0 para siempre: ni el reintento ni la siguiente toma la
      // restauraban y el usuario oía la pista muda. Se devuelve al valor
      // convencional (0.5) salvo que ya tuviera uno válido.
      try { track.volume = (Number(track.volume) > 0) ? track.volume : 0.5; } catch (volErr) {}
      console.warn("No se pudo reproducir la pista:", e);
    }
    if (!isCurrentToken()) throw abortKaraokeStartError();

    karaokePitchDetectionAudioCtx = new AudioContextCtor();
    if (karaokePitchDetectionAudioCtx.state === "suspended") {
      await karaokePitchDetectionAudioCtx.resume();
    }
    if (!isCurrentToken()) throw abortKaraokeStartError();

    const mic1 = getSelectedMicId(1);
    const mic2 = getSelectedMicId(2); // Siempre abrir el mic 2 si hay dispositivo en Config

    // En dúo hay que elegir dos micrófonos distintos en Config. Con el mismo
    // hardware (típico con jacks 3.5 compartidos) el segundo getUserMedia
    // falla o devuelve el mismo dispositivo duplicado.
    if (karaokeDuoSplitMode && mic1 && mic2 && mic1 === mic2) {
      const statusEl = $("karaokeStatus");
      if (statusEl) statusEl.textContent = "Elige dos micrófonos distintos en Config (Mic 1 ≠ Mic 2) para el dúo.";
      toast("Para el dúo elige dos micrófonos distintos en Config (Mic 1 ≠ Mic 2).");
      throw karaokeHandledStartError();
    }

    const mic1Result = await requestMicStream(mic1);
    if (!isCurrentToken()) {
      if (mic1Result && mic1Result.stream) {
        try { mic1Result.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
      }
      throw abortKaraokeStartError();
    }
    if (mic1Result.error) {
      // C4: sin mic se aborta el arranque; el catch de abajo hace la limpieza.
      throw mic1Result.error;
    }
    karaokeStream = mic1Result.stream;
    logStreamInfo("Mic 1 abierto", karaokeStream);
    if (!isCurrentToken()) throw abortKaraokeStartError();

    // Abrir el mic 2 si hay dispositivo seleccionado en Config (no solo en dúo).
    // Así dos usuarios pueden cantar juntos sobre una misma canción sin usar
    // el modo Dúo Split; sus voces se mezclarán en un solo archivo al grabar.
    if (mic2) {
      try {
        const mic2Result = await requestMicStream(mic2);
        if (!isCurrentToken()) {
          if (mic2Result && mic2Result.stream) {
            try { mic2Result.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
          }
          throw abortKaraokeStartError();
        }
        if (mic2Result.error) throw mic2Result.error;
        karaokeStream2 = mic2Result.stream;
        logStreamInfo("Mic 2 abierto", karaokeStream2);
        if (!isCurrentToken()) throw abortKaraokeStartError();

        // Verificar que no sean el mismo dispositivo (p.ej. jack 3.5
        // compartido devolvería el mismo mic dos veces → la misma señal
        // sumada dos veces = +6 dB y posible recorte).
        // B-c: la comprobación corre también en modo solista (antes solo en dúo).
        const label1 = karaokeStream.getAudioTracks()[0]?.label || "";
        const label2 = karaokeStream2.getAudioTracks()[0]?.label || "";
        if (label1 && label2 && label1 === label2) {
          console.error("Mic 1 y Mic 2 son el mismo dispositivo:", label1);
          if (karaokeDuoSplitMode) {
            const statusEl = $("karaokeStatus");
            if (statusEl) statusEl.textContent = "Ambos mics abrieron el mismo dispositivo. Usa dos micrófonos distintos en Config.";
            toast("Mic 1 y Mic 2 abrieron el MISMO dispositivo (" + label1 + "). Para el dúo necesitas dos micrófonos distintos.");
            throw karaokeHandledStartError();
          }
          // Modo solista: no se aborta la toma; se descarta el mic 2 duplicado
          // (mismo patrón que el catch de abajo) para no sumar la señal dos veces.
          karaokeStream2.getTracks().forEach(t => t.stop());
          karaokeStream2 = null;
          toast("Mic 2 abrió el mismo dispositivo que Mic 1: se graba solo con Mic 1.", "warn");
        }
      } catch (err2) {
        // Un await de requestMicStream pudo ser invalidado mientras esperaba.
        if (myToken !== karaokeRec.token) throw abortKaraokeStartError();
        // Aborto por cambio de pestaña o error de configuración ya explicado.
        if (err2 && (err2.karaokeAbort || err2.karaokeHandled)) throw err2;
        console.error("No se pudo abrir el segundo micrófono:", err2);

        // En dúo el mic 2 es obligatorio: se aborta como antes.
        if (karaokeDuoSplitMode) {
          const statusEl = $("karaokeStatus");
          if (statusEl) statusEl.textContent = "No se pudo abrir el micrófono 2. Revisa Config y los permisos.";
          toast("No se pudo abrir el micrófono 2. Revisa en Config que está conectado y permitido.");
          throw karaokeHandledStartError();
        }

        // Modo solista: el mic 2 es opcional. Si falla, se sigue grabando con
        // el mic 1 en vez de abortar toda la toma.
        if (karaokeStream2) {
          karaokeStream2.getTracks().forEach(t => t.stop());
          karaokeStream2 = null;
        }
        const statusEl = $("karaokeStatus");
        if (statusEl) statusEl.textContent = "Mic 2 no disponible: se graba solo con el Mic 1.";
        toast("Mic 2 no disponible. Se graba solo con el Mic 1.", "warn");
      }
    }

    // O-N3 / M-N1 / M-N2: cadenas de mic con ganancia de usuario y high-pass.
    const chain1 = createMicChain(karaokePitchDetectionAudioCtx, karaokeStream, 1);
    karaokePitchDetectionAnalyser = chain1.analyser;

    // Si no es dúo pero hay mic 2, mezclar ambos streams en uno para grabar
    // las dos voces en un solo archivo (cantar dos personas sobre una pista).
    let streamParaGrabar = karaokeStream;
    let chain2 = null;
    if (!karaokeDuoSplitMode && karaokeStream2) {
      const mixerDest = karaokePitchDetectionAudioCtx.createMediaStreamDestination();
      chain1.source.connect(mixerDest);
      chain2 = createMicChain(karaokePitchDetectionAudioCtx, karaokeStream2, 2);
      chain2.source.connect(mixerDest);
      streamParaGrabar = mixerDest.stream;
      karaokeSplitAnalyser2 = chain2.analyser;
      console.log("Mic 1 + Mic 2 mezclados en una sola voz (modo no dúo).");
    }

    if (karaokeDuoSplitMode && karaokeStream2) {
      chain2 = createMicChain(karaokePitchDetectionAudioCtx, karaokeStream2, 2);
      karaokeSplitAnalyser2 = chain2.analyser;
    }

    karaokeAudioController = getAudioController();

    // FIX #18: chunks POR SESIÓN. Si un recorder viejo (p.ej. de un
    // "Volver a intentar") dispara su onstop DESPUÉS de iniciar una sesión
    // nueva, no debe leer ni mezclarse con los chunks de la sesión nueva.
    karaokeChunks = [];
    karaokeChunks2 = [];
    karaokeRecordedBlob2 = null;
    karaokeDuoP2Active = false;
    karaokeDuoCombined = false;
    const sessionChunks = karaokeChunks;
    let recorder = null;
    try {
      recorder = new MediaRecorder(streamParaGrabar);
      karaokeRec.recorders.p1 = recorder;
      window.karaokeMediaRecorder = recorder; // K5: solo referencia P1
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) sessionChunks.push(e.data);
      };
      recorder.onerror = (e) => {
        console.error("Error en MediaRecorder P1:", e?.error || e);
      };
      recorder.onstop = () => {
        // FIX #18: el blob de la voz solo está completo AQUÍ (evento async
        // tras stop()). Por eso la liberación de streams/contexto ocurre en
        // cleanup() (o tras combinar en dúo), nunca antes del onstop: si se
        // paran antes, Chrome puede entregar un chunk final vacío y la voz
        // "no se graba" (karaokeRecordedBlob queda null → "primero canta").
        // Solo actúa si ESTE recorder sigue siendo el actual del slot.
        if (karaokeRec.recorders.p1 !== recorder) return;
        karaokeRec.recorders.p1 = null;
        if (window.karaokeMediaRecorder === recorder) window.karaokeMediaRecorder = null; // K5: solo referencia P1
        // M2/P16: si la toma fue descartada/abortada (token distinto), NO
        // resucitar blobs viejos ni re-habilitar "Mezclar".
        if (!isCurrentToken()) return;
        if (karaokeRec.phase === REC_PHASE.STARTING) {
          // El recorder se detuvo antes de terminar el arranque: abortar el
          // intento; el próximo await del start verá el token invalidado.
          abort();
          cleanup();
          return;
        }
        if (sessionChunks.length) {
          karaokeRecordedBlob = new Blob(sessionChunks, { type: recorder.mimeType || "audio/webm" });
          console.log("Voz P1 finalizada:", sessionChunks.length, "chunks,", karaokeRecordedBlob.size, "bytes, mime:", recorder.mimeType || "audio/webm");
          resolveBlobReady();
          if (!karaokeDuoSplitMode) {
            publishVoicePreview(karaokeRecordedBlob);
          } else {
            // Vista previa temporal de P1 (sin habilitar Mezclar): si P2
            // falla, el usuario al menos escucha esta voz con su aviso.
            publishVoicePreview(karaokeRecordedBlob, false);
            const statusEl = $("karaokeStatus");
            if (statusEl) statusEl.textContent = "Voz P1 lista… esperando la voz P2 para combinar.";
          }
        } else {
          console.warn("No se capturaron chunks de voz P1 (grabación muy corta o chunk final vacío).");
        }
        // Si el onstop llegó en plena grabación (el recorder se detuvo solo),
        // cerrar la toma igual que un stop normal; el slot P1 ya está libre.
        if (karaokeRec.phase === REC_PHASE.RECORDING) {
          finalizeUnexpectedRecorderStop();
          return;
        }
        if (karaokeRec.phase !== REC_PHASE.STOPPING) return;
        if (karaokeDuoSplitMode) tryFinalizeDuoVoice();
        else cleanup();
      };

      // FIX (Mejora 1): reproducir la pista ANTES de arrancar el recorder de voz
      // así el gap entre play() y start() es mínimo y la voz queda alineada con
      // la pista en la mezcla final.
      try {
        if (track) { track.pause(); track.currentTime = 0; }
        track.volume = 0.5;
        await track.play();
      } catch (e) {
        trackPlaybackFailed = true;
        console.warn("No se pudo reproducir la pista antes de grabar:", e);
      }
      if (!isCurrentToken()) throw abortKaraokeStartError();

      // Capturar el tiempo de la pista en el instante exacto de arrancar el
      // recorder de voz, para poder alinear la voz con la pista en la mezcla.
      karaokeVoiceStartOffset = track ? track.currentTime : 0;

      // timeslice: entrega los chunks en intervalos; si el chunk final se
      // perdiera por cualquier razón, la grabación conserva los anteriores.
      recorder.start(500);
    } catch (e) {
      console.warn("MediaRecorder no disponible en este navegador:", e);
      if (recorder) {
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.ondataavailable = null;
        try { if (recorder.state !== "inactive") recorder.stop(); } catch (errStop) {}
      }
      if (karaokeRec.recorders.p1 === recorder) karaokeRec.recorders.p1 = null;
      window.karaokeMediaRecorder = null;
      karaokeDuoP2Active = false;
      // Sin recorder no hay toma: abortar el arranque (el catch exterior
      // limpia streams/contexto). Antes seguía, mostraba "¡Grabando!" y la
      // pista sonaba, pero la voz no se guardaba.
      throw new Error("El navegador no pudo iniciar la grabación de voz (MediaRecorder).");
    }

    // Dúo: recorder independiente para el mic 2. Cada mic se codifica con
    // su propio reloj (USB, 3.5mm o mixto) y se combinan al final con
    // balance automático; así ningún mic queda fuera de la mezcla.
    // Va en try/catch PROPIO: si P2 falla al construir, P1 sigue grabando
    // y al final se publica P1 con aviso (nunca silencio total).
    if (karaokeDuoSplitMode && karaokeStream2) {
      let recorderB = null;
      try {
        const liveTracks = karaokeStream2.getAudioTracks().filter(t => t.readyState === "live");
        if (!liveTracks.length) throw new Error("El stream del mic 2 no tiene pistas de audio activas.");
        recorderB = new MediaRecorder(karaokeStream2);
        karaokeRec.recorders.p2 = recorderB;
        const sessionChunksB = karaokeChunks2;
        recorderB.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) sessionChunksB.push(e.data);
        };
        recorderB.onerror = (e) => {
          console.error("Error en MediaRecorder P2:", e?.error || e);
        };
        recorderB.onstop = () => {
          if (karaokeRec.recorders.p2 !== recorderB) return;
          karaokeRec.recorders.p2 = null;
          // M2/P16: toma descartada — no revivir la voz P2.
          if (!isCurrentToken()) return;
          if (sessionChunksB.length) {
            karaokeRecordedBlob2 = new Blob(sessionChunksB, { type: recorderB.mimeType || "audio/webm" });
            console.log("Voz P2 finalizada:", sessionChunksB.length, "chunks,", karaokeRecordedBlob2.size, "bytes, mime:", recorderB.mimeType || "audio/webm");
          } else {
            console.warn("No se capturaron chunks de voz P2.");
          }
          if (karaokeRec.phase === REC_PHASE.STARTING) {
            abort();
            cleanup();
            return;
          }
          if (karaokeRec.phase === REC_PHASE.RECORDING) {
            // P2 se detuvo solo: parada ordenada de la toma (P1 sigue vivo).
            stopKaraokeRecording();
            return;
          }
          if (karaokeRec.phase === REC_PHASE.STOPPING) tryFinalizeDuoVoice();
        };
        recorderB.start(500);
        karaokeDuoP2Active = true;
      } catch (errRec2) {
        console.error("No se pudo grabar el mic 2, se continúa solo con P1:", errRec2);
        if (recorderB) {
          recorderB.onstop = null;
          recorderB.onerror = null;
          recorderB.ondataavailable = null;
          try { if (recorderB.state !== "inactive") recorderB.stop(); } catch (e2) {}
        }
        if (karaokeRec.recorders.p2 === recorderB) karaokeRec.recorders.p2 = null;
        karaokeDuoP2Active = false;
        const statusEl = $("karaokeStatus");
        if (statusEl) statusEl.textContent = "El mic 2 no pudo grabarse; se graba solo P1. Revisa Config.";
      }
    }

    if (!isCurrentToken()) throw abortKaraokeStartError();
    // Si el recorder P1 murió durante los awaits finales, su onstop pudo
    // haber abortado el intento; comprobar también su estado antes de pasar
    // a RECORDING para no dejar la máquina grabando con un recorder muerto.
    if (!karaokeRec.recorders.p1 || karaokeRec.recorders.p1.state === "inactive") {
      throw new Error("La grabación de voz se detuvo inesperadamente.");
    }

    if (trackPlaybackFailed) {
      const warnEl = $("karaokeStatus");
      if (warnEl) warnEl.textContent = "La pista no pudo reproducirse (autoplay/CORS). Grabando la voz de todos modos.";
    }

    const duoIndicator = $("karaokeDuoIndicator");
    if (duoIndicator) {
      duoIndicator.style.display = karaokeDuoSplitMode ? "block" : "none";
    }

    const soloMicIndicator = $("karaokeSoloMicIndicator");
    if (soloMicIndicator) {
      soloMicIndicator.style.display = karaokeDuoSplitMode ? "none" : "block";
    }

    const statusEl = $("karaokeStatus");
    if (statusEl) {
      statusEl.textContent = karaokeDuoSplitMode
        ? "¡Grabando DÚO! Canta y sigue las notas."
        : "¡Grabando! Canta y sigue las notas.";
    }

    karaokeLoopBusy = false;
    // P16: transición starting → recording (única puerta).
    setRecPhase(REC_PHASE.RECORDING);
    // FIX #9: programar (no llamar en frío) para que la cadena respete el
    // token de sesión y un frame viejo en vuelo no duplique el loop.
    programarLoop(karaokeLoopSession);
  } catch (err) {
    const esAborto = !!(err && err.karaokeAbort);
    const esManejado = !!(err && err.karaokeHandled);
    // P16: solo la toma vigente toca el estado/recursos globales. Si el token
    // ya cambió, otra transición (abort/stop/destroy) la invalidó y limpió.
    const eraVigente = isCurrentToken();
    if (eraVigente) {
      // P9/P16: invalidar y detener recorders vivos si el fallo llegó tras
      // arrancarlos (p. ej. en await track.play) y limpiar una sola vez.
      abort();
      if (!esAborto && !esManejado) {
        console.error("Error al iniciar karaoke:", err);
        const statusEl = $("karaokeStatus");
        if (statusEl) statusEl.textContent = "Error al iniciar: " + (err?.message || err);
      }
      if (track) { try { track.pause(); } catch (e) {} }
      cleanup();
    } else if (!esAborto) {
      console.warn("Arranque de karaoke obsoleto ignorado:", err);
    }
    if (esAborto) {
      // FIX #14: salir del tab a mitad del inicio NO es error de permisos:
      // limpieza en silencio (sin alert disparado desde otra pestaña).
      console.log("Inicio de grabación abortado: se canceló o se salió de la pestaña Karaoke.");
      return;
    }
    if (esManejado) return;
    if (eraVigente) {
      toast("No se pudo iniciar la grabación. Revisa que el micrófono está permitido.");
    }
  }
}

// FIX K6: se eliminó `startKaraokePitchDetection`. Era un punto de entrada
// muerto que arrancaba el bucle de detección SIN pasar por `startKaraokeRecording`
// (sin session token, sin recorder de voz, sin monitor), así que cualquier consumidor
// futuro arrancaba un rAF huérfano. El bucle solo debe arrancarse con la grabación.

// FIX #9: única puerta de encolado del bucle. El callback valida el token de
// sesión (las cadenas viejas mueren sin cancelAnimationFrame) y, si el frame
// anterior aún está en vuelo (await de detectPitch), reprograma en vez de
// soltar la cadena.
function programarLoop(sesion) {
  karaokePitchLoopRafId = requestAnimationFrame(() => {
    if (sesion !== karaokeLoopSession) return;
    if (karaokeLoopBusy) {
      programarLoop(sesion);
      return;
    }
    loop(sesion);
  });
}

async function loop(sesion = karaokeLoopSession) {
  if (sesion !== karaokeLoopSession) return;
  if (karaokeLoopBusy) return;
  karaokeLoopBusy = true;

  try {
    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    const currentTime = track ? track.currentTime : 0;
    const isRecording = karaokeRec.phase === REC_PHASE.RECORDING;
    const trackEnded = !!(track && track.ended);
    // FIX #19: si el usuario "detiene la pista" (pausa o termina el audio),
    // hay que FINALIZAR la grabación aquí mismo. Antes solo se finalizaba en
    // `track.ended` o con el botón "Detener"; si la pista se pausaba de otra
    // forma, el MediaRecorder seguía en "recording" para siempre, nunca llegaba
    // el onstop y la voz jamás aparecía en el player (y "Mezclar" decía
    // "primero canta"). `currentTime > 0.15` evita detener por una pausa
    // momentánea del arranque (buffering) antes de que empiece a sonar.
    const trackPaused = !!(track && track.paused && !track.ended && track.currentTime > 0.15);
    // Solo se autofinaliza al TERMINAR la pista. Pausar para respirar ya no
    // mata la toma: se avisa una vez y la grabación sigue hasta Detener.
    const shouldFinalize = isRecording && trackEnded;
    if (isRecording && trackPaused && !track.dataset.pauseWarned) {
      track.dataset.pauseWarned = "1";
      toast("Pista en pausa: tu voz se sigue grabando. Pulsa Detener para terminar.", "warn", 5000);
    }
    if (!trackPaused && track) delete track.dataset.pauseWarned;

    // K6: el bucle de grabación pinta a ~30 fps (un frame sí, uno no) para que
    // detectPitch del micrófono no saturen el hilo principal y el MediaRecorder
    // no suelte tramas (FIX #20). El preview de pista (startKaraokePreviewLoop)
    // pinta a ~60 fps pero nunca compite con este bucle porque retorna temprano
    // cuando la fase es STARTING o RECORDING. El chequeo de finalizar grabación
    // se mantiene en cada frame.
    // FIX #20 (entrecortado del mic): el MediaRecorder corre en el hilo
    // principal y Chrome suelta tramas si el hilo está saturado. El análisis
    // de pitch + repintado del canvas cada frame (~60fps) satura el hilo y la
    // voz grabada sale entrecortada. Limitamos el trabajo pesado a ~30fps
    // (un frame sí, uno no): el monitor no nota la diferencia y la grabación
    // deja de laggear. El chequeo de finalizar grabación se mantiene siempre.
    loopTick ^= 1;
    const heavyFrame = (loopTick & 1) === 0;

    // Dúo: ping-pong de pitch (un mic por heavy-frame). Detectar P1+P2 en el
    // mismo frame duplicaba la carga del worker y agravaba el entrecortado
    // del MediaRecorder; alternando se mantiene ~30fps visual con la mitad
    // de trabajo pesado. Agnóstico al hardware.
    const detectP1ThisFrame = !karaokeDuoSplitMode || (duoPitchTurn & 1) === 0;
    const detectP2ThisFrame = karaokeDuoSplitMode && (duoPitchTurn & 1) === 1;
    if (heavyFrame && karaokeDuoSplitMode) duoPitchTurn ^= 1;

    // Buffers reutilizados: antes se alocaba un Float32Array(2048) por frame
    // (~30/s) presionando al GC y agravando el entrecortado del FIX #20.
    if (heavyFrame && detectP1ThisFrame && karaokePitchDetectionAnalyser && karaokePitchDetectionAudioCtx && karaokeAudioController) {
      try {
        const size = karaokePitchDetectionAnalyser.fftSize;
        if (!karaokePitchBuf1 || karaokePitchBuf1.length !== size) karaokePitchBuf1 = new Float32Array(size);
        karaokePitchDetectionAnalyser.getFloatTimeDomainData(karaokePitchBuf1);
        // (M5: eliminada la lectura quickRms() cuyo resultado no se usaba; el
        // worker siempre se consulta y decide por sí solo si hay pitch válido.)
        // Siempre consultar al worker aunque el RMS sea bajo: el worker ya
        // devuelve -1 si no hay pitch válido. Forzar -1 aquí solo por bajo RMS
        // hacía que la barra nunca se volviera verde con voces de baja ganancia.
        // O5: no clonar. `detectPitch` envía el buffer por postMessage SIN
        // transferir, así que el worker recibe SU copia (structured clone) y el
        // siguiente getFloatTimeDomainData no pisa nada que el worker esté
        // leyendo. El `new Float32Array(...)` por frame (~30/s) era una
        // asignación + copia redundantes. Si algún día se habilita la
        // transferencia, aquí habría que volver a clonar (detach del original).
        // O2: timeout corto para el bucle del karaoke (monitor se recupera
        // rápido de un worker colgado; el afinador conserva el default de 5 s).
        karaokePitchP1 = await karaokeAudioController.detectPitch(karaokePitchBuf1, karaokePitchDetectionAudioCtx.sampleRate, KARAOKE_PITCH_TIMEOUT_MS);
      } catch (error) {
        console.error("Error detectando pitch P1 en karaoke:", error);
        karaokePitchP1 = -1;
      }
      if (sesion !== karaokeLoopSession) return;
    }

    if (heavyFrame && detectP2ThisFrame && karaokeSplitAnalyser2 && karaokePitchDetectionAudioCtx && karaokeAudioController) {
      try {
        const size2 = karaokeSplitAnalyser2.fftSize;
        if (!karaokePitchBuf2 || karaokePitchBuf2.length !== size2) karaokePitchBuf2 = new Float32Array(size2);
        karaokeSplitAnalyser2.getFloatTimeDomainData(karaokePitchBuf2);
        // Umbral de RMS para P2 también.
        // Siempre consultar al worker aunque el RMS sea bajo (mismo criterio que P1).
        // O5: idem P1 — postMessage clona, no hace falta copia manual.
        karaokePitchP2 = await karaokeAudioController.detectPitch(karaokePitchBuf2, karaokePitchDetectionAudioCtx.sampleRate, KARAOKE_PITCH_TIMEOUT_MS);
      } catch (error) {
        karaokePitchP2 = -1;
      }
      if (sesion !== karaokeLoopSession) return;
    }

    // B-e: el bloque de dibujo/puntaje va protegido: si lanza una excepción,
    // no debe cortar la cadena rAF (quedaría grabación viva sin auto-finalizar,
    // botón Iniciar bloqueado y monitor congelado).
    try {
      if (heavyFrame) {
        if (!karaokeDuoSplitMode) karaokePitchP2 = -1;

        if (karaokeDuoSplitMode) updateDuoLevels();
        else setBarWidth("karaokeMic1Level", karaokePitchDetectionAnalyser, smoothedMic1, false);
      }

      // Puntaje: evaluar cada frame con el pitch disponible para no perder
      // palabras cantadas entre frames (justicia del puntaje).
      // O1: tolerancia leída una vez por frame y compartida por P1/P2.
      if (isRecording) {
        const tolFrame = getPentagramTolerance();
        accumulateScore("P1", currentTime, karaokePitchP1, tolFrame);
        if (karaokeDuoSplitMode) accumulateScore("P2", currentTime, karaokePitchP2, tolFrame);
      }

      // Suavizar antes de dibujar (estado mantenido aquí, no en render).
      smoothedPitchP1 = smoothPitchValue(smoothedPitchP1, karaokePitchP1);
      smoothedPitchP2 = smoothPitchValue(smoothedPitchP2, karaokePitchP2);
      drawKaraokeMonitor(currentTime, smoothedPitchP1, smoothedPitchP2);
    } catch (drawErr) {
      console.warn("Error dibujando el monitor (no se corta el bucle):", drawErr);
    }

    if (!isRecording || shouldFinalize) {
      karaokePitchLoopRafId = null;
      // P16: si la fase ya salió de RECORDING (stop/abort/rescate en curso),
      // el bucle simplemente muere. Si terminó la pista (shouldFinalize),
      // cerrar la toma con la transición normal recording → stopping.
      if (shouldFinalize) stopKaraokeRecording();
      return;
    }

    programarLoop(sesion);
  } finally {
    if (sesion === karaokeLoopSession) karaokeLoopBusy = false;
  }
}

export async function stopKaraokeRecording() {
  // P16: transiciones idempotentes de la máquina de estados.
  // idle: no hay toma. M3: dar feedback en TODOS los subcasos (antes, con la
  // toma ya finalizada, la función retornaba sin nada visible y el botón
  // parecía roto).
  if (karaokeRec.phase === REC_PHASE.IDLE) {
    const vp = $("karaokeVoicePlayer");
    if (vp && !vp.paused) {
      try { vp.pause(); } catch (e) {}
      toast("Vista previa de voz detenida.", "info", 2000);
      return;
    }
    if (karaokeRecordedBlob) {
      toast("La grabación ya estaba detenida.", "info", 2000);
      return;
    }
    toast("No hay grabación en curso.", "info");
    return;
  }
  // stopping: un segundo stop no repite paradas ni mensajes. Si hay una parada
  // en curso, esperar a que se resuelva (K1/K2). C6: feedback inmediato para
  // que el usuario no vea un botón "mudo" mientras espera el onstop/watchdog.
  if (karaokeRec.phase === REC_PHASE.STOPPING) {
    const st = $("karaokeStatus");
    if (st && !st.textContent.includes("Deteniendo")) st.textContent = "Deteniendo…";
    return await new Promise((resolve) => {
      // Si ya hay una promesa de parada pendiente, cerrarla y crear una nueva
      // para que el llamador actual se resuelva con la misma limpieza.
      if (karaokeStopResolve) {
        const prevResolve = karaokeStopResolve;
        karaokeStopResolve = null;
        prevResolve();
      }
      karaokeStopResolve = resolve;
    });
  }
  if (karaokeRec.phase === REC_PHASE.STARTING) {
    // Detener durante el arranque: invalida los awaits en vuelo y limpia todo.
    // El catch de startKaraokeRecording verá el token cambiado y saldrá en
    // silencio sin tocar el estado.
    abort();
    cleanup();
    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    if (track) { try { track.pause(); } catch (e) {} }
    finishStopUi();
    const statusEl = $("karaokeStatus");
    if (statusEl) statusEl.textContent = "Grabación detenida.";
    console.log("Inicio de grabación cancelado.");
    resolveKaraokeStop();
    return;
  }

  // recording → stopping
  setRecPhase(REC_PHASE.STOPPING);
  // FIX #9: invalidar la sesión del bucle ANTES de cancelar: aunque el id
  // guardado apunte a un frame ya disparado (o a otra cadena), cualquier
  // callback pendiente muere en su próxima ejecución.
  karaokeLoopSession++;
  if (karaokePitchLoopRafId) {
    cancelAnimationFrame(karaokePitchLoopRafId);
    karaokePitchLoopRafId = null;
  }

  // P16: el slot permanece ocupado hasta que llegue su onstop (el handler
  // construye el blob y llama a cleanup()/tryFinalizeDuoVoice()). No se lee
  // `.state` DESPUÉS de stop() para decidir la limpieza: varios navegadores ya
  // reportan "inactive" en cuanto stop() retorna y liberar los tracks del mic
  // antes del onstop truncaba la cola de la voz (FIX #18).
  const pendingA = requestRecorderStop("p1");
  const pendingB = requestRecorderStop("p2");
  window.karaokeMediaRecorder = null; // K5: solo referencia P1

  if (!pendingA && !pendingB) {
    // Sin recorders pendientes: única limpieza (streams, AudioContext,
    // watchdog, promesa de blob y fase idle). Se resuelve la promesa de stop.
    cleanup();
    resolveKaraokeStop();
  } else {
    karaokeWatchdogReintentos = 0;
    scheduleFinalizeWatchdog();
    // Actualizar UI inmediatamente al detener (no esperar al onstop/watchdog).
    finishStopUi();
    // La promesa se resolverá en cleanup() (invocado desde onstop o watchdog).
    return new Promise((resolve) => { karaokeStopResolve = resolve; });
  }

  // El botón Mezclar se habilita en el onstop del recorder, cuando la voz ya
  // está construida (FIX #18). El botón Iniciar lo re-habilita cleanup() al
  // volver a idle (recién finalizada la toma pendiente).
  finishStopUi();
}

// Limpieza al salir del tab: si hay grabación activa se finaliza (así el
// onstop publica la voz) y la pista se pausa. Sin esto, mic, pista, RAF y
// AudioContext seguían vivos en otras pestañas.
function clearMixResult() {
  if (karaokeMixUrl) {
    try { URL.revokeObjectURL(karaokeMixUrl); } catch (e) {}
    karaokeMixUrl = null;
  }
  const resultDiv = $("karaokeMixResult");
  if (resultDiv) resultDiv.innerHTML = "";
}

export async function destroyKaraoke() {
  // M4: invalidar la carga en vuelo. Sin esto, salir del tab a mitad de
  // loadKaraokeSong dejaba el `loadedmetadata`/ResizeObserver posteriores
  // re-creándose sobre un canvas ya destruido (y la canción seguía cargando
  // en segundo plano). El guard `mySeq !== karaokeLoadSeq` de loadKaraokeSong
  // pasa a descartar todo lo que venga después.
  karaokeLoadSeq++;
  // B16c: soltar el listener de loadedmetadata de la carga anterior.
  removeLoadedMetadataListener();
  // El preview no debe seguir repintando un canvas oculto ni competir con una
  // toma que pudiera arrancar en otra navegación.
  stopKaraokePreviewLoop();
  // Desconectar el ResizeObserver del canvas para no recibir callbacks tras
  // salir del tab.
  if (karaokeCanvasResizeObserver) {
    try { karaokeCanvasResizeObserver.disconnect(); } catch (e) {}
    karaokeCanvasResizeObserver = null;
  }
  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  if (karaokeRec.phase === REC_PHASE.STARTING) {
    // P16: salir durante el arranque (await de play/resume/mic) invalida el
    // token, detiene recorders y libera streams/contexto. El catch del start
    // verá el token cambiado y no tocará nada.
    abort();
    cleanup();
    if (track) { try { track.pause(); } catch (e) {} }
  } else if (hayTomaActiva()) {
    console.log("Saliendo de karaoke a mitad de grabación: deteniendo.");
    await stopKaraokeRecording();
  } else if (track && !track.paused) {
    try { track.pause(); } catch (e) {}
  }
  // P7: limpiar cachés de avatar/color de cantante al salir. La vista previa
  // (karaokePreviewUrl) NO se revoca deliberadamente: la toma se conserva al
  // volver a la pestaña (ver loadKaraokeSong/discardKaraokeVoicePreview).
  avatarCache.P1 = null;
  avatarCache.P2 = null;
  avatarImageCache.P1 = null;
  avatarImageCache.P2 = null;
  // K5: al salir del tab, también pausar la voz grabada y la mezcla: si no,
  // siguen sonando en segundo plano encima de otra vista (cleanupTab solo
  // pausa los <audio> del DOM y no alcanza a todos).
  const voicePlayer = $("karaokeVoicePlayer");
  if (voicePlayer) {
    try { voicePlayer.pause(); } catch (e) {}
  }
  document.querySelectorAll("#karaokeMixResult audio").forEach((a) => {
    try { a.pause(); } catch (e) {}
  });
  clearMixResult();
}

export async function restartKaraokeRecording() {
  const track = $("karaokeTrack") || $("karaokeAudio") || $("trackPlayer");
  if (track) {
    try { track.pause(); } catch (e) {}
    track.currentTime = 0;
  }
  // P16: si había una toma activa, discardKaraokeVoicePreview() la aborta y
  // limpia (abort+cleanup); si estaba idle, limpia la voz/preview en vuelo.
  discardKaraokeVoicePreview();

  const statusEl = $("karaokeStatus");
  if (statusEl) statusEl.textContent = "Estado: Reiniciando grabación...";

  await startKaraokeRecording();
}

function normalizeKaraokeSegments(rawSegments = []) {
  if (!Array.isArray(rawSegments)) return [];

  // Detectar si es una lista plana de palabras (con .word/.text y sin .words[])
  const isWordList = rawSegments.length > 0 &&
    rawSegments.every(item => item && typeof item === 'object' &&
      (item.word || item.text) &&
      !Array.isArray(item.words));

  if (isWordList) {
    const withTimes = rawSegments.every(item =>
      Number.isFinite(item.start) || Number.isFinite(item.startTime));
    if (withTimes) {
      return groupFlatWordsIntoSegments(rawSegments);
    }
    // Lista de palabras sin tiempos (p.ej. segmentarTextoPlano): agrupar por renglón
    return groupWordsByLineIntoSegments(rawSegments);
  }

  return rawSegments.map((seg) => {
    const rawWords = Array.isArray(seg.words) ? seg.words : [];

    // Si el segmento no tiene palabras individuales, dividir el texto en
    // palabras para que se dibujen barras palabra por palabra en el pentagrama.
    let words;
    if (rawWords.length > 0) {
      words = rawWords.map((w, wordIndex) => {
        // PRIORIDAD: usar start/end reales de la palabra si existen. Si no hay
        // tiempo real, heredar el rango del segmento padre para que la palabra
        // siempre tenga un rango finito y se pinte en el pentagrama y entre al
        // scoring. Nunca se deja null.
        const segStart = Number.isFinite(seg.start) ? seg.start : null;
        const segEnd = Number.isFinite(seg.end) ? seg.end : null;
        const start = Number.isFinite(w.start)
          ? w.start
          : (Number.isFinite(w.startTime) ? w.startTime : (segStart !== null ? segStart : null));
        const end = Number.isFinite(w.end) && w.end > (start ?? 0)
          ? w.end
          : (start !== null ? start + 0.3 : null);

        return {
          word: w.word || w.text || "",
          text: w.text || w.word || "",
          start,
          end,
          midi: Number.isFinite(w.midi) ? w.midi : null,
          parte: w.parte || seg.parte || "P1"
        };
      });
    } else {
      // Segmento sin palabras individuales: si tiene start/end reales, crear
      // una sola entrada con todo el texto y ese rango. No dividir en palabras
      // con duraciones inventadas (0.3 s cada una) porque falsearía el
      // pentagrama. Si no hay rango válido, dejar words vacío.
      const segStart = Number.isFinite(seg.start) ? seg.start : null;
      const segEnd = Number.isFinite(seg.end) ? seg.end : null;
      if (segStart !== null && segEnd !== null && segEnd > segStart) {
        words = [{
          word: seg.text || "",
          text: seg.text || "",
          start: segStart,
          end: segEnd,
          midi: null,
          parte: seg.parte || "P1"
        }];
      } else {
        words = [];
      }
    }

    const segStart = Number.isFinite(seg.start)
      ? seg.start
      : (words[0]?.start ?? null);
    const segEnd = Number.isFinite(seg.end)
      ? seg.end
      : (words[words.length - 1]?.end ?? null);

    return {
      start: segStart,
      end: segEnd,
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

/**
 * Agrupa una lista plana de palabras SIN tiempos en segmentos por renglón.
 * Usa el campo `.renglon` (segmentarTextoPlano) para reconstruir las líneas;
 * si no existe, agrupa en bloques de MAX_LINE_WORDS palabras.
 */
function groupWordsByLineIntoSegments(flatWords) {
  if (!flatWords.length) return [];

  const MAX_LINE_WORDS = 10;
  const lines = [];
  let currentRenglon = null;
  let currentLine = null;

  const pushLine = () => {
    if (!currentLine || !currentLine.words.length) return;
    lines.push({
      renglon: currentLine.renglon,
      text: currentLine.words.map(w => w.word).join(" "),
      parte: currentLine.words[0].parte || "P1",
      midi: null,
      words: currentLine.words.map(w => ({
        ...w,
        renglon: currentLine.renglon
      }))
    });
    currentLine = null;
  };

  flatWords.forEach((w) => {
    const text = (w.word || w.text || "").trim();
    if (!text) return;

    let renglon = null;
    if (w.renglon !== undefined && w.renglon !== null && String(w.renglon).trim() !== "") {
      renglon = Number(w.renglon);
      if (!Number.isFinite(renglon)) renglon = null;
    }

    if (!currentLine ||
        (renglon !== null && renglon !== currentRenglon) ||
        currentLine.words.length >= MAX_LINE_WORDS) {
      pushLine();
      currentRenglon = (renglon !== null) ? renglon : (currentRenglon ?? 0);
      currentLine = { renglon: currentRenglon, words: [] };
    }

    currentLine.words.push({
      word: text,
      text,
      start: null,
      end: null,
      midi: Number.isFinite(w.midi) ? w.midi : null,
      parte: w.parte || "P1"
    });
  });

  pushLine();

  return lines;
}

/**
 * Agrupa palabras en formato plano en segmentos de karaoke
 * Agrupa por proximidad temporal (gap > 1.0s = nuevo segmento) y por parte
 */
function groupFlatWordsIntoSegments(flatWords) {
  if (!flatWords.length) return [];

  // Normalizar palabras primero
  const normalizedWords = flatWords.map((w, idx) => ({
    word: w.word || w.text || "",
    text: w.text || w.word || "",
    start: Number.isFinite(w.start) ? w.start : (Number.isFinite(w.startTime) ? w.startTime : 0),
    end: Number.isFinite(w.end) ? w.end : null,
    midi: Number.isFinite(w.midi) ? w.midi : null,
    parte: w.parte || "P1",
    renglon: (w.renglon !== undefined && w.renglon !== null) ? w.renglon : null,
    originalIndex: idx
  })).sort((a, b) => a.start - b.start);

  // Calcular end para palabras que no lo tienen (basado en la siguiente palabra)
  for (let i = 0; i < normalizedWords.length; i++) {
    if (!Number.isFinite(normalizedWords[i].end)) {
      const nextWord = normalizedWords[i + 1];
      if (nextWord && Number.isFinite(nextWord.start)) {
        normalizedWords[i].end = nextWord.start;
      } else {
        normalizedWords[i].end = null; // no inventar duración
      }
    }
  }

  // Agrupar en segmentos
  const segments = [];
  let currentSegment = {
    words: [normalizedWords[0]],
    parte: normalizedWords[0].parte,
    renglon: normalizedWords[0].renglon
  };

  for (let i = 1; i < normalizedWords.length; i++) {
    const word = normalizedWords[i];
    const prevWord = normalizedWords[i - 1];
    const gap = word.start - prevWord.end;
    const sameParte = word.parte === currentSegment.parte;
    const sameRenglon = (word.renglon === null || word.renglon === currentSegment.renglon);

    // Nuevo segmento si: gap grande (>1.0s), cambio de parte, cambio de renglón
    // o es la primera palabra. 1.0s separa frases con pausa respiratoria natural.
    if (gap > 1.0 || !sameParte || !sameRenglon) {
      // Finalizar segmento actual
      segments.push(createSegmentFromWords(currentSegment.words));
      // Iniciar nuevo segmento
      currentSegment = {
        words: [word],
        parte: word.parte,
        renglon: word.renglon
      };
    } else {
      currentSegment.words.push(word);
    }
  }

  // Agregar el último segmento
  if (currentSegment.words.length > 0) {
    segments.push(createSegmentFromWords(currentSegment.words));
  }

  return segments;
}

function createSegmentFromWords(words) {
  if (!words.length) return null;

  const segStart = words[0].start;
  const segEnd = words[words.length - 1].end;
  const parte = words[0].parte;
  const renglon = words[0].renglon ?? null;
  const midi = words.find(w => Number.isFinite(w.midi))?.midi ?? null;

  return {
    start: segStart,
    end: segEnd,
    text: words.map(w => w.word).join(" "),
    parte,
    renglon,
    midi,
    words: words.map(w => ({
      word: w.word,
      text: w.text,
      start: w.start,
      end: w.end,
      midi: w.midi,
      parte: w.parte,
      renglon: w.renglon ?? null
    }))
  };
}

// P2: el cálculo de tiempos de letra vive en modules/karaoke-timings.js
// (computeTextLineTimings), función pura y testeable con Node.
// O5/T6: se retiró cargarLetrasEnMonitor() (no-op): el teleprompter se dibuja
// directamente en el canvas desde drawKaraokeMonitor → drawLyricsBar() y no
// se crea DOM para las letras.

let karaokeLoadSeq = 0;

// B16c: el listener `loadedmetadata` se registraba con {once:true} en CADA
// llamada a loadKaraokeSong. Si la URL no cargaba (404, red lenta) el listener
// nunca se dispara ni se autoretira, y se acumulaba uno por intento sobre el
// mismo <audio>: cada carga posterior disparaba N callbacks (con guard de token,
// pero igual basura) y el ultimo intento fallido dejaba handlers vivos para
// siempre. Se guarda la referencia y se retira antes de registrar el siguiente
// y al salir del tab.
let karaokeLoadedMetaTarget = null;
let karaokeLoadedMetaHandler = null;
function removeLoadedMetadataListener() {
  if (karaokeLoadedMetaTarget && karaokeLoadedMetaHandler) {
    try {
      karaokeLoadedMetaTarget.removeEventListener("loadedmetadata", karaokeLoadedMetaHandler);
    } catch (e) {}
  }
  karaokeLoadedMetaTarget = null;
  karaokeLoadedMetaHandler = null;
}

export async function loadKaraokeSong(id) {
  const mySeq = ++karaokeLoadSeq;
  try {
    // H6: no cambiar de tema con una toma grabando; parar y esperar su blob
    // para no mezclar voz vieja con pista nueva. stopKaraokeRecording() ya
    // aborta/invalida un arranque en vuelo (phase starting) o finaliza la toma.
    if (hayTomaActiva()) {
      await stopKaraokeRecording();
    }
    limpiarVariablesMonitor();

    const item = await getLibraryItemsByIdFromSupabase(id);
    if (mySeq !== karaokeLoadSeq) return;
    if (!item) {
      // El ID vino de dataset.karaokeId (última selección) pero el registro
      // ya fue borrado de Supabase: se limpia para no reintentar con un ID
      // muerto en cada entrada a la pestaña.
      const staleTrack = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
      if (staleTrack && staleTrack.dataset.karaokeId === String(id)) {
        delete staleTrack.dataset.karaokeId;
        delete staleTrack.dataset.loadedId;
        staleTrack.removeAttribute("src");
        try { staleTrack.load(); } catch (e) {}
      }
      toast("Este karaoke ya no existe en la base de datos. Selecciona otro de la lista.");
      return;
    }

    const urlAudioCloud = item.file_url || item.karaoke || item.audioUrl || item.audioBlob;
    if (!urlAudioCloud) {
      toast("Este karaoke no tiene audio en la nube.");
      return;
    }

    // M1: durante el await de Supabase pudo arrancar una toma (el botón
    // "Iniciar" sigue habilitado mientras se descarga el registro). Pararla y
    // esperar su blob ANTES de tocar la pista/letra, igual que el bloque H6 de
    // arriba; si no, la toma seguiría grabando con la pista cambiada a mitad.
    // cubre todos los estados (starting incluido): aborta el arranque o para la
    // grabación y espera su blob.
    if (hayTomaActiva()) {
      await stopKaraokeRecording();
    }
    if (mySeq !== karaokeLoadSeq) return;

    // Cambiar de tema invalida la toma anterior: si no, "Mezclar" usaría la
    // voz vieja con la pista nueva y una preview en vuelo podría aparecer
    // sobre el tema recién cargado. Recargar el MISMO tema conserva la toma.
    // M1: el descarte va DESPUÉS de la parada de arriba, para que un onstop
    // tardío (≤2 s) haya publicado antes de limpiarse.
    const esMismoTema = karaokeLoadedItem && String(karaokeLoadedItem.id) === String(id);
    if (!esMismoTema) discardKaraokeVoicePreview();

    karaokeLoadedItem = item;
    karaokeSelectedTrackBlob = urlAudioCloud;
    karaokeSelectedTrackName = item.name || "Karaoke";
    // FIX #11: aquí ANTES se escribía window.currentTapSyncModeType y eso
    // corrompía una sesión de taps abierta en Estudio (finishTapSync usaba el
    // modo equivocado). El modo vive ahora en una variable local de estudio.js.

    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    if (track) {
      try { track.pause(); } catch (e) {}
      track.currentTime = 0;
      track.src = urlAudioCloud;
      track.dataset.objectUrl = "";
      track.dataset.karaokeId = String(item.id);
      track.dataset.karaokeLoaded = "1";
      // Marcar como ya cargado: entrar al tab no debe recargar el mismo tema
      // (antes el <select> no lo marcaba y se recargaba por red cada vez).
      track.dataset.loadedId = String(item.id);
      track.volume = 0.5;
      track.load();

      // ResizeObserver: ajustar backing store del canvas al tamaño del
      // contenedor y forzar redibujo inmediato al cambiar de tema o de tamaño.
      const canvas = $("karaokeCanvas");
      if (canvas) setupKaraokeCanvasResizeObserver(canvas, track);

      // addEventListener (no asignación): no pisa handlers de otros módulos.
      // El token descarta metadatos obsoletos si se cargó otro tema después.
      // B16c: retirar el listener de la carga anterior antes de sumar otro.
      removeLoadedMetadataListener();
      const onLoadedMetadata = () => {
        if (mySeq !== karaokeLoadSeq) return;
        // P2: una letra con datos inesperados no debe cortar el render del monitor.
        try {
          textSegments = computeTextLineTimings(karaokeLoadedLyrics, track.duration);
        } catch (err) {
          console.warn("No se pudieron calcular los tiempos de la letra; se usan los segmentos originales:", err);
          textSegments = Array.isArray(karaokeLoadedLyrics) ? karaokeLoadedLyrics : [];
        }
        try {
          drawKaraokeMonitor(track.currentTime || 0, -1, -1);
        } catch (err) {
          console.warn("No se pudo dibujar el monitor tras cargar la letra:", err);
        }
      };
      karaokeLoadedMetaTarget = track;
      karaokeLoadedMetaHandler = onLoadedMetadata;
      track.addEventListener("loadedmetadata", onLoadedMetadata, { once: true });
    }

    // El selector debe reflejar el tema cargado aunque la carga venga de
    // Biblioteca/Cambiar Tono (no solo del propio <select>). Si la opción aún
    // no existe (primera visita al tab), se agrega.
    const select = $("karaokeTrackSelect");
    if (select) {
      let opt = Array.from(select.options).find(o => o.value === String(item.id));
      if (!opt) {
        opt = document.createElement("option");
        opt.value = String(item.id);
        opt.textContent = item.name || "Karaoke";
        select.appendChild(opt);
      }
      select.value = String(item.id);
    }

    if (Array.isArray(item.lyrics) && item.lyrics.length) {
      textSegments = normalizeKaraokeSegments(item.lyrics);
      karaokeLoadedLyrics = textSegments;
    } else if (Array.isArray(item.transcription) && item.transcription.length) {
      textSegments = normalizeKaraokeSegments(item.transcription);
      karaokeLoadedLyrics = textSegments;
    } else {
      textSegments = [];
      karaokeLoadedLyrics = [];
    }

    drawKaraokeMonitor(0, -1, -1);

    const status = $("karaokeStatus");
    if (status) {
      status.textContent = `Estado: "${item.name}" cargada. ¡A cantar!`;
    }

    console.log("Karaoke cargado desde Supabase con éxito:", {
      id: item.id,
      name: item.name,
      trackSrc: track?.src
    });
  } catch (error) {
    console.error("Error cargando karaoke:", error);
    toast("Error al cargar el karaoke.");
  }
}

export async function loadTrackOptionsInKaraoke() {
  try {
    const items = await getLibraryItemsByTypeFromSupabase("karaoke");
    // Orden alfabético: lo recién migrado se anexaba al fondo y parecía ausente.
    const sorted = (items || []).slice().sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "es"));
    const select = $("karaokeTrackSelect");
    if (select) {
      select.innerHTML = '<option value="">Selecciona un karaoke</option>';
      sorted.forEach(item => {
        const opt = document.createElement("option");
        opt.value = String(item.id);
        opt.textContent = item.name || "Karaoke";
        select.appendChild(opt);
      });
      // Conservar el tema ya cargado: al entrar al tab se repuebla la lista,
      // pero el <select> no debe volver a "Selecciona un karaoke...".
      const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
      const currentId = track?.dataset?.karaokeId;
      if (currentId && Array.from(select.options).some(o => o.value === String(currentId))) {
        select.value = String(currentId);
      }
    }
  } catch (error) {
    console.warn("No se pudieron cargar los karaokes:", error);
  }
}

export async function mixKaraoke() {
  const btn = $("karaokeMixBtn");
  const resultDiv = $("karaokeMixResult");
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  // A1: declarado AQUÍ (fuera del try) porque el finally de abajo lo referencia;
  // si vive dentro del bloque try, `let` lo hace invisible para el finally y
  // estalla con ReferenceError dejando el botón deshabilitado para siempre.
  let audioCtx = null;

  try {
    // FIX #19/#24/P16: si el botón Detener año no se pulsó pero la fase sigue
    // en grabación (o quedó en stopping esperando su blob), finalizar y esperar
    // el blob VÍA PROMESA (sin polling). Así "Mezclar" funciona aunque el
    // usuario haya "detenido la pista" de cualquier forma.
    if (!karaokeRecordedBlob && hayTomaActiva()) {
      if (karaokeRec.phase !== REC_PHASE.STOPPING) {
        console.log("Mezclar detectó grabación activa; finalizando grabación...");
        stopKaraokeRecording();
      }
      // FIX #24: esperamos la promesa que se resuelve en el onstop del
      // recorder (con timeout de seguridad).
      await Promise.race([
        karaokeBlobReadyPromise,
        new Promise(r => setTimeout(r, 5000)) // máximo 5 s por si el onstop no llega
      ]);
    }

    // Dúo: esperar a que P1+P2 se combinen antes de mezclar. Sin esta espera,
    // "Mezclar" podía usar la vista previa temporal de P1 y dejar fuera a P2.
    if (karaokeDuoSplitMode && karaokeDuoP2Active && !karaokeDuoCombined) {
      for (let i = 0; i < 40 && !karaokeDuoCombined; i++) {
        await new Promise(r => setTimeout(r, 250));
      }
      if (!karaokeDuoCombined) {
        toast("Aún se están combinando las voces del dúo. Espera unos segundos y vuelve a pulsar Mezclar.", "warn");
        return;
      }
    }

    if (!karaokeRecordedBlob) {
      toast("Tu voz no se grabó. Inicia grabación, canta y detén antes de mezclar.", "warn", 5000);
      return;
    }
    if (!karaokeSelectedTrackBlob) {
      toast("No hay pista seleccionada. Elige un karaoke desde la Biblioteca.", "warn");
      return;
    }

    // FIX #7: validar que los Blobs no están vacíos antes de intentar decodificar.
    // Sin esta guarda, un Blob de 0 bytes produce un EncodingError genérico
    // dentro de decodeAudioData(), que el catch de abajo muestra como
    // "Hubo un error al mezclar" sin contexto útil para el usuario.
    const isBlob = (v) => v instanceof Blob;
    if (
      (isBlob(karaokeSelectedTrackBlob) && karaokeSelectedTrackBlob.size === 0) ||
      (isBlob(karaokeRecordedBlob) && karaokeRecordedBlob.size === 0)
    ) {
      toast("La pista o la grabación están vacías. Vuelve a grabar tu voz y/o selecciona otra pista.", "warn");
      return;
    }

    const trackFile = karaokeSelectedTrackBlob;
    const voiceBlob = karaokeRecordedBlob; // H16: referencia local para evitar anulación a mitad de mezcla

    if (btn) {
      btn.textContent = "Mezclando audios…";
      btn.disabled = true;
    }

    if (resultDiv) {
      resultDiv.innerHTML = "<p style='color: var(--text-muted);'>Uniendo la pista y tu voz. Esto puede tardar unos segundos...</p>";
    }

  try {
    // Offline: solo se decodifica, sin sonar ni pedir gesto (un AudioContext
    // normal quedaría "suspended" con warning en consola).
    audioCtx = new OfflineAudioContext(1, 1, 44100);

    // FIX #5: distinguir entre URL remota y Blob/objeto local para evitar
    // TypeError "Failed to fetch" cuando trackFile es un Blob (no string).
    // Antes, trackFile.startsWith("http") crasheaba si trackFile era un Blob
    // local en vez de una URL remota.
    let trackArrayBuffer;
    if (trackFile instanceof Blob) {
      trackArrayBuffer = await trackFile.arrayBuffer();
    } else if (typeof trackFile === "string") {
      const fetchOptions = /^https?:\/\//i.test(trackFile) ? { mode: "cors" } : {};
      const response = await fetch(trackFile, fetchOptions);
      if (!response.ok) {
        throw new Error(`No se pudo descargar el archivo de audio base (Código: ${response.status})`);
      }
      const audioBlobFromCloud = await response.blob();
      trackArrayBuffer = await audioBlobFromCloud.arrayBuffer();
    } else {
      throw new Error("Tipo de track no soportado: se esperaba URL (string) o Blob.");
    }

    const voiceArrayBuffer = await voiceBlob.arrayBuffer();

    const trackBuffer = await audioCtx.decodeAudioData(trackArrayBuffer.slice(0));
    const voiceBuffer = await audioCtx.decodeAudioData(voiceArrayBuffer.slice(0));

    // Mejora 5: recortar el silencio inicial de la voz si hubo un gap
    // significativo entre play() de la pista y start() del recorder, así la
    // voz queda alineada con la pista en la mezcla final.
    if (karaokeVoiceStartOffset > 0.05) {
      const samplesToSkip = Math.round(karaokeVoiceStartOffset * voiceBuffer.sampleRate);
      if (samplesToSkip < voiceBuffer.length) {
        const trimmed = audioCtx.createBuffer(
          voiceBuffer.numberOfChannels,
          voiceBuffer.length - samplesToSkip,
          voiceBuffer.sampleRate
        );
        for (let c = 0; c < voiceBuffer.numberOfChannels; c++) {
          trimmed.copyToChannel(voiceBuffer.getChannelData(c).subarray(samplesToSkip), c);
        }
        voiceBuffer = trimmed;
        console.log("Voz recortada para alinear con la pista.");
      }
    }

    // Si la voz es puro silencio/hiss, no entregar "mezcla de ruido".
    const preVoiceRms = singingRmsOfBuffer(voiceBuffer);
    if (!(preVoiceRms > 0.0008)) {
      if (resultDiv) resultDiv.innerHTML = ""; // B2: no dejar mensaje de progreso huérfano
      toast("Tu voz quedó en silencio. Vuelve a grabar acercándote al mic.", "warn", 5000);
      return;
    }

    // Duración (no muestras): USB a 48k y jack a 44.1k no son comparables.
    const sampleRate = trackBuffer.sampleRate;
    const renderLength = Math.max(
      trackBuffer.length,
      Math.ceil((voiceBuffer.length / voiceBuffer.sampleRate) * sampleRate)
    );
    const renderChannels = Math.max(trackBuffer.numberOfChannels, voiceBuffer.numberOfChannels);

    // La pista ya viene masterizada: NO se comprime. Comprimirla (3:1 a -14 dB)
    // era otra fuente de bombeo: el volumen de la canción subía y bajaba con
    // cada acorde. Solo se aplica una ganancia estática de balance.

    // El bus maestro tampoco lleva limitador: un DynamicsCompressor (-3 dB,
    // ratio 20, release 100 ms) sobre voz+pista hundía la pista en cada pico de
    // voz y la dejaba volver 100 ms después (bombeo del conjunto). Tras el
    // render se mide el pico real y se aplica UNA ganancia fija (ver abajo).

    // Normalización ESTÁTICA de la voz (una sola vez, del archivo completo).
    // Con el AGC del micrófono apagado el nivel crudo depende del hardware, así
    // que la voz se lleva a un rango de trabajo fijo ANTES del gate. Al ser una
    // constante no puede bombear: el AGC era un seguidor de nivel y sí lo hacía.
    const voiceSingRms = singingRmsOfBuffer(voiceBuffer);
    const voiceNormGain = computeVoiceNormGain(voiceBuffer);
    if (voiceNormGain !== 1) console.log(`Normalización estática de voz: rms=${voiceSingRms.toFixed(4)} x${voiceNormGain.toFixed(2)}`);

    // Pista presente: ganancia adaptativa según el RMS real de pista y voz.
    // Apunta a pista ≈ voz −1 dB (factor 0.9), con límites 0.3–1.2 para no
    // destrozar pistas muy altas o muy bajas. El voiceFinalEst usa el objetivo
    // de la normalización, no un maquillaje dinámico.
    const VOICE_LEVEL = 0.55;
    const trackSingRms = singingRmsOfBuffer(trackBuffer);
    const voiceFinalEst = Math.min(VOICE_WORK_RMS, Math.max(voiceSingRms, 0.0008) * voiceNormGain) * VOICE_LEVEL;
    let trackGainValue = 0.6;
    if (trackSingRms > 0.0008) {
      trackGainValue = (voiceFinalEst * 0.9) / trackSingRms;
      trackGainValue = Math.max(0.3, Math.min(1.2, trackGainValue));
    }
    console.log(`Balance pista/voz: pista rms=${trackSingRms.toFixed(4)} voz rms=${voiceSingRms.toFixed(4)} norm x${voiceNormGain.toFixed(2)} → pista x${trackGainValue.toFixed(2)} voz x${(voiceNormGain * VOICE_LEVEL).toFixed(2)}`);

    // El grafo se construye en una función para poder renderizarlo en un
    // contexto NUEVO si el vocal-gate no está disponible. Un addModule
    // pendiente bloquea startRendering() del contexto donde se pidió (Chrome
    // no cancela addModule al vencer el timeout), así que no se reutiliza.
    const buildMixRender = (ctx, withGate) => {
      const trackGain = ctx.createGain();
      trackGain.gain.value = trackGainValue;
      const trackSource = ctx.createBufferSource();
      trackSource.buffer = trackBuffer;
      trackSource.connect(trackGain);
      trackGain.connect(ctx.destination);

      // Balance de la voz: compresor suave para equilibrar el volumen (reduce
      // picos y sube el nivel promedio). Ratio 2.5 (antes 4): comprimir más
      // fuerte dejaba la voz plana y la reverberación del cuarto más audible
      // (sonido "hueco").
      const voiceCompressor = ctx.createDynamicsCompressor();
      voiceCompressor.threshold.value = -16;
      voiceCompressor.knee.value = 12;
      voiceCompressor.ratio.value = 2.5;
      voiceCompressor.attack.value = 0.005;
      voiceCompressor.release.value = 0.3;

      const voiceLevel = ctx.createGain();
      // Voz al frente pero sin enterrar la pista (0.55 en vez de 0.65).
      voiceLevel.gain.value = VOICE_LEVEL;
      const voiceSource = ctx.createBufferSource();
      voiceSource.buffer = voiceBuffer;
      // Normalización estática → limpieza anti-tubo (paso-alto 90 Hz + recorte
      // de reflexiones de cuarto a 300 Hz + presencia) → vocal-gate (expansor
      // continuo: atenúa el ambiente, nunca corta la voz) → compresor suave →
      // nivel. Si el worklet no carga, se mezcla sin gate.
      const voiceNorm = ctx.createGain();
      voiceNorm.gain.value = voiceNormGain;
      voiceSource.connect(voiceNorm);
      const voiceCleanupTail = buildVoiceCleanupChain(ctx, voiceNorm);
      if (withGate) {
        const voiceGate = createVocalGateNode(ctx, renderChannels);
        voiceCleanupTail.connect(voiceGate);
        voiceGate.connect(voiceCompressor);
      } else {
        voiceCleanupTail.connect(voiceCompressor);
      }
      voiceCompressor.connect(voiceLevel);
      voiceLevel.connect(ctx.destination);

      trackSource.start(0);
      voiceSource.start(0);
      return ctx.startRendering();
    };

    const offlineCtx = new OfflineAudioContext(
      renderChannels,
      renderLength,
      sampleRate
    );
    let renderedBuffer = null;
    let gateReady = false;
    try {
      await loadVocalGateProcessor(offlineCtx);
      gateReady = true;
    } catch (gateErr) {
      console.warn("Vocal gate no disponible, se mezcla sin gate:", gateErr);
    }
    if (gateReady) {
      try {
        renderedBuffer = await buildMixRender(offlineCtx, true);
      } catch (renderErr) {
        // Si el render con gate falla (no si addModule falló), se reintenta
        // abajo en un contexto limpio.
        console.warn("Falló la mezcla con vocal-gate; se reintenta sin gate:", renderErr);
        renderedBuffer = null;
      }
    }
    if (!renderedBuffer) {
      const fallbackCtx = new OfflineAudioContext(
        renderChannels,
        renderLength,
        sampleRate
      );
      renderedBuffer = await buildMixRender(fallbackCtx, false);
    }
    // Normalización ESTÁTICA del máster: se mide el pico real y se aplica UN
    // solo factor a toda la toma (sube o baja) para dejarla a -1 dBFS (0.89).
    // Sustituye al limitador del bus (que bombeaba) y evita el recorte al
    // codificar el WAV. Tope ×0.25–4 para no amplificar una mezcla casi muda.
    const MASTER_CEIL = 0.89; // -1 dBFS
    const peak = peakOfBuffer(renderedBuffer);
    const masterTrim = peak > 0.0005 ? Math.max(0.25, Math.min(4, MASTER_CEIL / peak)) : 1;
    applyStaticGain(renderedBuffer, masterTrim);
    console.log(`Mezcla renderizada: pico ${peak.toFixed(3)} → normalización estática ${(20 * Math.log10(masterTrim)).toFixed(1)} dB (techo ${MASTER_CEIL}).`);
    const finalWavBlob = await getAudioController().encodeWavToBlob(renderedBuffer);
    if (karaokeMixUrl) {
      try { URL.revokeObjectURL(karaokeMixUrl); } catch (e) {}
    }
    karaokeMixUrl = URL.createObjectURL(finalWavBlob);
    const finalUrl = karaokeMixUrl;

    // Nombre seguro para el atributo download: comillas y caracteres raros
    // romperían el HTML e inyectarían atributos (el nombre viene de la BD).
    const safeMixName = String(karaokeSelectedTrackName || "Karaoke").replace(/["<>:;|?*\\\/[\]]/g, "_").slice(0, 80)
    if (resultDiv) {
      resultDiv.innerHTML = `
        <h4 style="color: var(--accent);">¡Mezcla completada!</h4>
        <audio controls src="${finalUrl}" style="width: 100%; margin-bottom: 15px; border-radius: 8px;"></audio>
        <div style="display: flex; gap: 10px;">
          <a href="${finalUrl}" download="Mezcla_${safeMixName}.wav" style="flex: 1;">
            <button type="button" style="width: 100%;">Descargar archivo</button>
          </a>
          <button id="saveMixToLibBtn" type="button" style="flex: 1;">Guardar en Biblioteca</button>
        </div>
      `;

      const saveBtn = $("saveMixToLibBtn");
      if (saveBtn) {
        saveBtn.onclick = async () => {
          saveBtn.textContent = "Guardando...";
          saveBtn.disabled = true;
          // FIX #10: verificar el resultado. Antes se mostraba "Guardado"
          // aunque saveToLibrary hubiera fallado, y el botón quedaba para
          // siempre deshabilitado sin posibilidad de reintentar.
          const r = await saveToLibrary(finalWavBlob, {
            name: `Mezcla - ${karaokeSelectedTrackName || "Canción"}`,
            type: "grabacion"
          });
          if (r && r.ok) {
            saveBtn.textContent = "Guardado en Biblioteca";
            // éxito: queda deshabilitado a propósito (evita duplicados).
            return;
          }
          saveBtn.textContent = "Error al guardar. Reintentar";
          saveBtn.disabled = false;
        };
      }
    }

  } catch (err) {
    console.error("Error al mezclar:", err);
    if (resultDiv) {
      resultDiv.innerHTML = "<p style='color: var(--danger);'>Hubo un error al mezclar los audios.</p>";
    }
  }
} finally {
  // El contexto de mezcla es OfflineAudioContext: no tiene close() ni se
  // queda corriendo (startRendering ya terminó). Se guarda por si en el
  // futuro se usa un contexto realtime.
  if (btn) {
    btn.textContent = "Mezclar Pista + Voz";
    // B-d: si durante el render ya se empezó una toma nueva, no re-habilitar:
    // un clic detendría la grabación recién iniciada.
    btn.disabled = hayTomaActiva();
  }
}
}

function limpiarVariablesMonitor() {
  textSegments = [];
  // M1: reset centralizado (además incluye _lastVoiceTime, que antes quedaba
  // obsoleto al cambiar de canción).
  resetPitchState();
  karaokeLoadedLyrics = [];
  // M-V-2: resetear puntaje al cambiar de tema para que los índices de
  // scoreData no apunten a segmentos de la canción anterior.
  scoreData = { P1: [], P2: [] };
  wordScoreData = { P1: {}, P2: {} };
}

/**
 * Renderiza los segmentos de letras en el monitor del karaoke.
 *
 * FIX #12: estudio.js lo importa ya de forma ESTÁTICA (./karaoke.js?v=42);
 * el ciclo de imports que este comentario afirmaba no existe (karaoke.js no
 * importa a estudio.js). Se conserva la exposición en window para script.js
 * (timeupdate del reproductor del estudio).
 *
 * Acepta tanto el formato normalizado de karaoke (con .words[]) como el formato
 * plano de segmento de letras (cada item con .text/.start/.end).
 *
 * @param {Array} segments
 */
export function renderKaraokeLyrics(segments) {
  if (!Array.isArray(segments)) {
    console.warn("renderKaraokeLyrics: se esperaba un array de segmentos.");
    return;
  }

  // Reutilizar el normalizador central para aceptar ambos formatos.
  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  textSegments = computeTextLineTimings(normalizeKaraokeSegments(segments), track?.duration);

  // Repintar el canvas en t=0 con pitch neutro. Si el karaoke ya está abierto,
  // usamos el currentTime del reproductor para que el monitor se sincronice
  // visualmente con la posición actual.
  const t = track ? (track.currentTime || 0) : 0;
  drawKaraokeMonitor(t, -1, -1);

  console.log(`[Karaoke] ${textSegments.length} segmentos renderizados en el monitor.`);
}
window.renderKaraokeLyrics = renderKaraokeLyrics;

/**
 * Alias compatible con el flujo de Estudio: mientras la canción suena en el
 * reproductor `studioPlayer`, se llama repetidamente desde script.js para
 * iluminar la línea/palabra activa en el monitor de letras del karaoke.
 *
 * @param {number} currentTime - tiempo de reproducción en segundos
 */
export function updateKaraokeHighlight(currentTime) {
  // B3/P16: no-op compatible. El teleprompter de letra se dibuja directamente
  // en el canvas desde drawKaraokeMonitor → drawLyricsBar(); no hay DOM que
  // iluminar. Se conserva la firma para el listener de studioPlayer en
  // script.js, que además comprueba typeof antes de llamar.
}
window.updateKaraokeHighlight = updateKaraokeHighlight;

// El escenario elegido en Config se aplica en vivo: actualiza la caché del
// tema y repinta el canvas (que lee la paleta por frame).
window.addEventListener("karaokeThemeChanged", () => {
  try {
    const tema = localStorage.getItem("karaokeTrain_stage") || "theme-clasico";
    // FIX #22: actualizar la caché para que el siguiente frame use el tema nuevo.
    karaokeStageThemeCache = tema;
    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    // M3: pitch suavizado (contrato de drawKaraokeMonitor), no la global cruda.
    drawKaraokeMonitor(track ? track.currentTime || 0 : 0, smoothedPitchP1, smoothedPitchP2);
  } catch (e) {}
});

window.addEventListener("avatarChanged", () => {
  avatarCache.P1 = null;
  avatarCache.P2 = null;
  avatarImageCache.P1 = null;
  avatarImageCache.P2 = null;

  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  const currentTime = track ? track.currentTime : 0;
  // M3: pitch suavizado (contrato de drawKaraokeMonitor), no la global cruda.
  drawKaraokeMonitor(currentTime, smoothedPitchP1, smoothedPitchP2);
});
