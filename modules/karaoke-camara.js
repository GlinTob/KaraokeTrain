import { $, toast } from "./utils.js";
import { getAudioController } from "./audio-controller.js";
import { getSelectedMicId, getPentagramTolerance } from "./config.js?v=9";
import { getLibraryItemsByIdFromSupabase, getLibraryItemsByTypeFromSupabase } from "./biblioteca.js?v=4";

/**
 * MÓDULO KARAOKE CON CÁMARA
 * Pestaña independiente que reutiliza el pentagrama y la detección de pitch,
 * pero añade grabación de vídeo (cámara) + audio del micrófono en un mismo
 * archivo mediante MediaRecorder. La pista instrumental se reproduce por
 * separado (el usuario la escucha con audífonos) y no se mezcla en el vídeo,
 * para evitar procesos offline pesados que bloqueen el hilo principal.
 */

// ------------------------------------------------------------------
// ESTADO
// ------------------------------------------------------------------
let camaraStream = null;      // stream completo de getUserMedia (video+audio)
let micTrack = null;          // track de audio aislado para el análisis de pitch
let mediaRecorder = null;
let camaraChunks = [];
let camaraBlob = null;
let videoEl = null;

let audioCtx = null;
let analyser = null;
let micSource = null;
let pitchBuf = null;

let rafId = null;
let loopSession = 0;
let recordingActive = false;

let pitchP1 = -1;
let pitchHistory = [];
let textSegments = [];
let trackCam = null;          // <audio> de la pista instrumental
let currentKaraokeId = null;

const PENT_WIDTH = 1800;
const PENT_HEIGHT = 740;
const PX_PER_MS = 0.18;
const DOT_R = 9;
const MIN_MIDI = 36;
const MAX_MIDI = 84;
const MAJOR_NATURALS = [0, 2, 4, 5, 7, 9, 11];
const PITCH_SMOOTH = 0.35;
let smoothedPitch = -1;

// ------------------------------------------------------------------
// UTILIDADES DE PITCH
// ------------------------------------------------------------------
function midiToY(midi, pTop, pBottom, pHeight) {
  const staffMin = MIN_MIDI;
  const staffMax = MAX_MIDI;
  const m = Math.min(staffMax, Math.max(staffMin, midi > 0 ? midi : staffMin));
  return pTop + ((staffMax - m) / (staffMax - staffMin)) * pHeight;
}

function freqToMidi(f) {
  return Math.round(12 * Math.log2(f / 440) + 69);
}

function smoothPitchVal(stored, current) {
  if (typeof current !== "number" || current <= 0) return stored;
  if (stored < 0) return current;
  return stored * (1 - PITCH_SMOOTH) + current * PITCH_SMOOTH;
}

// ------------------------------------------------------------------
// CARGA DE PISTA Y LETRA
// ------------------------------------------------------------------
export async function loadTrackOptionsInCamara() {
  const select = $("karaokeTrackSelectCam");
  if (!select) return;
  select.innerHTML = '<option value="">Selecciona un karaoke...</option>';
  try {
    const items = await getLibraryItemsByTypeFromSupabase("karaoke");
    if (!Array.isArray(items)) return;
    items.forEach((it) => {
      const o = document.createElement("option");
      o.value = it.id;
      o.textContent = it.name || "Sin nombre";
      select.appendChild(o);
    });
  } catch (e) {
    console.warn("No se pudieron cargar los karaokes en cámara:", e);
  }
  dibujarPantallaInicial();
}

export async function loadKaraokeSongCam(id) {
  if (!id) return;
  currentKaraokeId = id;
  trackCam = $("karaokeTrackCam");
  if (!trackCam) return;

  try {
    const item = await getLibraryItemsByIdFromSupabase(id);
    if (!item) return;

    // Cargar audio de la pista
    const url = item.file_url || item.audioBlob;
    if (typeof url === "string") {
      trackCam.src = url.includes("?") ? `${url}&_cb=${Date.now()}` : `${url}?_cb=${Date.now()}`;
    }

    // Cargar letra (segmentos)
    textSegments = Array.isArray(item.lyrics) ? item.lyrics : [];
    console.log("🎵 [cámara] Letra cargada:", textSegments.length, "segmentos");
  } catch (e) {
    console.error("Error cargando karaoke en cámara:", e);
    toast("No se pudo cargar el karaoke.", "error");
  }
}

// ------------------------------------------------------------------
// DIBUJO DEL PENTAGRAMA (canvas propio)
// ------------------------------------------------------------------
function obtenerPaleta() {
  // Tema por defecto oscuro (se puede leer de localStorage más adelante)
  return {
    fondo: "#111827",
    lineas: "#4b5563",
    etiquas: "#e5e7eb",
    barraFutura: "#1e40af",
    bordeFuturo: "#3b82f6",
    tamanoTexto: "15px",
  };
}

function dibujarPentagrama(ctx, canvas, paleta, pTop, pBottom) {
  const pHeight = pBottom - pTop;
  const ctx2 = ctx;
  const pentagramStartX = 35;
  const noteLabelsX = 28;

  ctx2.strokeStyle = paleta.lineas;
  ctx2.lineWidth = 2;
  for (let m = MIN_MIDI; m <= MAX_MIDI; m++) {
    if (!MAJOR_NATURALS.includes(m % 12)) continue;
    const y = midiToY(m, pTop, pBottom, pHeight);
    ctx2.beginPath();
    ctx2.moveTo(pentagramStartX, y);
    ctx2.lineTo(canvas.width, y);
    ctx2.stroke();
  }
  ctx2.lineWidth = 1;

  ctx2.fillStyle = paleta.etiquas;
  ctx2.font = "bold 8px Arial";
  ctx2.textAlign = "right";
  ctx2.textBaseline = "alphabetic";
  for (let m = MIN_MIDI; m <= MAX_MIDI; m++) {
    if (!MAJOR_NATURALS.includes(m % 12)) continue;
    const y = midiToY(m, pTop, pBottom, pHeight);
    // nombre de nota simplificado
    const nota = ["C", "D", "E", "F", "G", "A", "B"][(m % 12) / 2 | 0] + Math.floor(m / 12);
    ctx2.fillText(nota, noteLabelsX, y + 4);
  }

  // Clave de sol
  ctx2.fillStyle = paleta.lineas;
  ctx2.font = `bold ${Math.round(pHeight * 0.42)}px "Segoe UI Symbol", "Noto Music", Arial`;
  ctx2.textAlign = "center";
  ctx2.textBaseline = "middle";
  ctx2.fillText("\uD834\uDD1E", 85, (pTop + pBottom) / 2);
}

function dibujarLineaDisparo(ctx, canvas, pTop, pBottom) {
  const dynLineX = 130;
  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(dynLineX, pTop - 2);
  ctx.lineTo(dynLineX, pBottom + 2);
  ctx.stroke();
  return dynLineX;
}

function dibujarRastro(ctx, canvas, pHist, paleta, pTop, pBottom, now, dynLineX) {
  if (!Array.isArray(pHist) || !pHist.length) return;
  const tNow = now || performance.now();
  ctx.beginPath();
  ctx.strokeStyle = paleta.barraFutura;
  ctx.globalAlpha = 0.75;
  ctx.lineWidth = 4;
  let started = false;
  for (let i = 0; i < pHist.length; i++) {
    const entry = pHist[i];
    const f = entry && typeof entry === "object" ? entry.f : entry;
    if (!(f && f > 0)) { started = false; continue; }
    const age = tNow - (entry && typeof entry === "object" && entry.t ? entry.t : tNow);
    if (age > 2000) continue;
    const x = dynLineX - age * PX_PER_MS;
    if (x < 35) continue;
    const yPos = midiToY(freqToMidi(f), pTop, pBottom, pBottom - pTop);
    if (!started) { ctx.moveTo(x, yPos); started = true; }
    else { ctx.lineTo(x, yPos); }
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function dibujarPuntoActual(ctx, canvas, pVal, pTop, pBottom, dynLineX) {
  if (!(pVal > 0)) return;
  const DOT_R = 9;
  const y = Math.min(pBottom - DOT_R, Math.max(pTop + DOT_R, midiToY(freqToMidi(pVal), pTop, pBottom, pBottom - pTop)));
  ctx.beginPath();
  ctx.fillStyle = "#facc15";
  ctx.arc(dynLineX, y, DOT_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "white";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function dibujarBarrasLetra(ctx, canvas, textSegments, currentTime, paleta, pTop, pBottom, dynLineX, tol) {
  if (!Array.isArray(textSegments) || !textSegments.length) return;
  const pixelsPerSecond = (canvas.width - 150) / 7;
  const pHeight = pBottom - pTop;

  textSegments.forEach((seg) => {
    const words = seg.words || [];
    words.forEach((w) => {
      if (w.end < currentTime - 1 || w.start > currentTime + 8) return;
      const x = dynLineX + (w.start - currentTime) * pixelsPerSecond;
      if (x < 35) return;
      const y = midiToY(w.midi || seg.midi || 60, pTop, pBottom, pHeight);
      const width = Math.max(25, (w.end - w.start) * pixelsPerSecond);
      const h = Math.max(10, pHeight / 14);
      const isPast = currentTime > w.end;
      const isActive = !isPast && currentTime >= w.start;
      const targetMidi = w.midi || seg.midi || 60;

      if (isActive) {
        const yT = midiToY(targetMidi + tol, pTop, pBottom, pHeight);
        const yB = midiToY(targetMidi - tol, pTop, pBottom, pHeight);
        const bandH = Math.max(2, yB - yT);
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fillRect(x, yT, width, bandH);
      }

      let barColor = paleta.barraFutura;
      if (isPast) barColor = "#4b5563";
      else if (isActive && pitchP1 > 0) {
        const userMidi = freqToMidi(pitchP1);
        const isCorrect = Math.abs(userMidi - targetMidi) <= tol;
        barColor = isCorrect ? "#22c55e" : "#f59e0b";
      }

      ctx.fillStyle = barColor;
      ctx.beginPath();
      ctx.roundRect(x, y - h / 2, width, h, 5);
      ctx.fill();

      if (isActive || !isPast) {
        ctx.strokeStyle = isActive ? "white" : paleta.bordeFuturo;
        ctx.lineWidth = isActive ? 3 : 1;
        ctx.stroke();
      }

      ctx.fillStyle = "white";
      ctx.font = `bold ${paleta.tamanoTexto} Arial`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(w.word || w.text || "", x + width / 2, y + 5);
    });
  });
}

function dibujarLetraBarra(ctx, canvas, currentTime) {
  if (!Array.isArray(textSegments) || !textSegments.length) return;
  let idx = -1;
  for (let i = 0; i < textSegments.length; i++) {
    const s = textSegments[i];
    const st = Number.isFinite(s.start) ? s.start : 0;
    const en = Number.isFinite(s.end) ? s.end : st;
    if (currentTime >= st && currentTime <= en) { idx = i; break; }
  }
  if (idx === -1) {
    idx = textSegments.findIndex((s) => (s.start || 0) > currentTime);
    if (idx === -1) idx = textSegments.length - 1;
  }
  if (idx === -1) return;

  const seg = textSegments[idx];
  ctx.fillStyle = "rgba(0, 0, 0, 0.8)";
  ctx.fillRect(0, canvas.height - 100, canvas.width, 100);
  ctx.textAlign = "center";
  ctx.fillStyle = "#facc15";
  ctx.font = "bold 30px Arial";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(seg.text || "", canvas.width / 2, canvas.height - 65);
}

// ------------------------------------------------------------------
// LOOP DE PITCH Y DIBUJO
// ------------------------------------------------------------------
function programarLoopCamara(sesion) {
  rafId = requestAnimationFrame(() => {
    if (sesion !== loopSession) return;
    loopCamara(sesion);
  });
}

function dibujarPantallaInicial() {
  const canvas = $("karaokeCanvasCam");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const paleta = obtenerPaleta();
  ctx.fillStyle = paleta.fondo;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const pTop = 20;
  const pBottom = canvas.height - 122;
  dibujarPentagrama(ctx, canvas, paleta, pTop, pBottom);
  dibujarLineaDisparo(ctx, canvas, pTop, pBottom);
}

async function loopCamara(sesion = loopSession) {
  if (sesion !== loopSession) return;

  const now = performance.now();
  const track = trackCam;
  const currentTime = track ? track.currentTime : 0;

  const paleta = obtenerPaleta();
  const canvas = $("karaokeCanvasCam");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Fondo
  ctx.fillStyle = paleta.fondo;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Detectar pitch del mic (cada frame, ligero)
  if (analyser && audioCtx && getAudioController) {
    const size = analyser.fftSize;
    if (!pitchBuf || pitchBuf.length !== size) pitchBuf = new Float32Array(size);
    try {
      analyser.getFloatTimeDomainData(pitchBuf);
      const f = await getAudioController().detectPitch(pitchBuf, audioCtx.sampleRate);
      if (f && f > 0) {
        pitchP1 = f;
        pushPitch(pitchHistory, f, now);
      }
    } catch (e) {
      pitchP1 = -1;
    }
  }

  // Suavizado del punto actual
  const p1Smoothed = smoothPitchVal(smoothedPitch, pitchP1);
  smoothedPitch = p1Smoothed;

  const pTop = 20;
  const pBottom = canvas.height - 122;
  const dynLineX = 130;

  dibujarPentagrama(ctx, canvas, paleta, pTop, pBottom);
  const tol = getPentagramTolerance();
  dibujarBarrasLetra(ctx, canvas, currentTime, paleta, pTop, pBottom, dynLineX, tol);
  dibujarRastro(ctx, canvas, pitchHistory, paleta, pTop, pBottom, now, dynLineX);
  dibujarPuntoActual(ctx, canvas, p1Smoothed, pTop, pBottom, dynLineX);
  dibujarLineaDisparo(ctx, canvas, pTop, pBottom);
  dibujarLetraBarra(ctx, canvas, currentTime);

  programarLoopCamara(sesion);
}

function pushPitch(hist, f, t) {
  hist.push({ f: f > 0 ? f : null, t: t || performance.now() });
  const now = t || performance.now();
  while (hist.length && (now - hist[0].t) > 2200) hist.shift();
  if (hist.length > 400) hist.splice(0, hist.length - 400);
}

// ------------------------------------------------------------------
// CÁMARA Y GRABACIÓN
// ------------------------------------------------------------------
export async function iniciarCamara() {
  if (camaraStream) {
    try { camaraStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    camaraStream = null;
  }

  try {
    // Cámara + micrófono en un solo stream
    camaraStream = await navigator.mediaDevices.getUserMedia({
      video: { width: 1280, height: 720 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    });

    // Separar tracks
    const videoTrack = camaraStream.getVideoTracks()[0];
    const audioTracks = camaraStream.getAudioTracks();
    micTrack = audioTracks[0] || null;

    // Vista previa de cámara
    videoEl = $("videoCamaraPrevia");
    if (videoEl && videoTrack) {
      videoEl.srcObject = new MediaStream([videoTrack]);
      videoEl.play().catch(() => {});
    }

    // AudioContext para análisis de pitch
    const CtxCtor = window.AudioContext || window.webkitAudioContext;
    audioCtx = new CtxCtor();
    if (audioCtx.state === "suspended") await audioCtx.resume();
    if (micTrack) {
      micSource = audioCtx.createMediaStreamSource(new MediaStream([micTrack]));
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 2048;
      micSource.connect(analyser);
    }

    // Crear stream para grabar: video + audio del mic
    const grabarTracks = [];
    if (videoTrack) grabarTracks.push(videoTrack);
    if (micTrack) grabarTracks.push(micTrack);
    const grabarStream = new MediaStream(grabarTracks);

    mediaRecorder = new MediaRecorder(grabarStream, { mimeType: "video/webm; codecs=vp8,opus" });
    camaraChunks = [];
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) camaraChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      camaraBlob = new Blob(camaraChunks, { type: "video/webm" });
      recordingActive = false;
      console.log("🎥 [cámara] Vídeo finalizado:", camaraBlob.size, "bytes");
      const btn = $("karaokeCamaraDescargar");
      if (btn) btn.disabled = false;
    };
    mediaRecorder.start(500);

    // Iniciar loop de pitch + dibujo
    recordingActive = true;
    loopSession++;
    programarLoopCamara(loopSession);

    // Reproducir la pista si hay una cargada
    if (trackCam) {
      try { trackCam.currentTime = 0; await trackCam.play(); } catch (e) { console.warn("No se pudo reproducir la pista:", e); }
    }

    const btnStart = $("karaokeCamaraStart");
    const btnStop = $("karaokeCamaraStop");
    if (btnStart) btnStart.disabled = true;
    if (btnStop) btnStop.disabled = false;
    const status = $("karaokeCamaraStatus");
    if (status) status.textContent = "🎥🎤 Grabando vídeo y voz…";

  } catch (err) {
    console.error("Error iniciando cámara:", err);
    toast("No se pudo acceder a la cámara o micrófono: " + (err?.message || err), "error");
  }
}

export async function detenerCamara() {
  recordingActive = false;
  loopSession++; // mata el rAF pendiente

  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    try { mediaRecorder.stop(); } catch (e) {}
  }

  // Liberar streams
  if (camaraStream) {
    try { camaraStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    camaraStream = null;
  }
  micTrack = null;

  if (videoEl) {
    try { videoEl.srcObject = null; } catch (e) {}
    videoEl = null;
  }

  if (audioCtx) {
    try { await audioCtx.close(); } catch (e) {}
    audioCtx = null;
  }
  analyser = null;
  micSource = null;

  if (trackCam) {
    try { trackCam.pause(); trackCam.currentTime = 0; } catch (e) {}
  }

  const btnStart = $("karaokeCamaraStart");
  const btnStop = $("karaokeCamaraStop");
  const btnDl = $("karaokeCamaraDescargar");
  if (btnStart) btnStart.disabled = false;
  if (btnStop) btnStop.disabled = true;
  if (btnDl) btnDl.disabled = !camaraBlob;
  const status = $("karaokeCamaraStatus");
  if (status) status.textContent = camaraBlob ? "✅ Vídeo listo para descargar." : "⏹️ Grabación detenida.";
}

export { dibujarPantallaInicial };

export async function descargarVideoCamara() {
  if (!camaraBlob) return;
  const url = URL.createObjectURL(camaraBlob);
  const a = document.createElement("a");
  a.href = url;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  a.download = `karaoke-camara_${stamp}.webm`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ------------------------------------------------------------------
// LIMPIEZA AL SALIR DE LA PESTAÑA
// ------------------------------------------------------------------
export function destroyCamara() {
  recordingActive = false;
  loopSession++;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    try { mediaRecorder.stop(); } catch (e) {}
  }
  if (camaraStream) {
    try { camaraStream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    camaraStream = null;
  }
  if (videoEl) {
    try { videoEl.srcObject = null; } catch (e) {}
  }
  if (audioCtx) {
    try { audioCtx.close(); } catch (e) {}
  }
  if (trackCam) {
    try { trackCam.pause(); } catch (e) {}
  }
}
