import { $, toast } from "./utils.js?v=1";

export function getSelectedMicId(micNum = 1) {
  const select = $(micNum === 2 ? "mic2Select" : "mic1Select");
  if (select && select.value) return select.value;
  try {
    return localStorage.getItem(micNum === 2 ? "karaokeTrain_mic2" : "karaokeTrain_mic1") || "";
  } catch (e) {
    return "";
  }
}

const DEFAULT_PENTAGRAM_TOLERANCE = 30; // cents
// P15 (B2): caché en memoria de la tolerancia del pentagrama. Antes
// drawKaraokeMonitor() y accumulateScore() leían/parseaban localStorage en
// cada frame/tick (síncrono y lento). Se invalida al guardar y con el evento
// "storage" si otra pestaña cambia el valor.
let pentagramToleranceCache = null;

function readPentagramToleranceFromStorage() {
  try {
    const val = localStorage.getItem("karaokeTrain_tolerance");
    if (val !== null) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) return n;
    }
  } catch (e) {}
  return DEFAULT_PENTAGRAM_TOLERANCE;
}

export function getPentagramTolerance() {
  if (pentagramToleranceCache === null) {
    pentagramToleranceCache = readPentagramToleranceFromStorage();
  }
  return pentagramToleranceCache;
}

export function invalidatePentagramToleranceCache() {
  pentagramToleranceCache = null;
}

// Helper para el guardado desde Config: mantiene localStorage y la caché
// coherentes sin esperar al evento "storage" (que no se dispara en la misma
// pestaña que escribe).
export function setPentagramTolerance(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    localStorage.setItem("karaokeTrain_tolerance", String(n));
    pentagramToleranceCache = n;
    return true;
  } catch (e) {
    return false;
  }
}

export async function loadAvailableMics() {
  const mic1Sel = $("mic1Select");
  const mic2Sel = $("mic2Select");
  if (!mic1Sel && !mic2Sel) return;

  try {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter(d => d.kind === "audioinput");

    [mic1Sel, mic2Sel].forEach((sel, idx) => {
      if (!sel) return;
      const current = sel.value;
      sel.innerHTML = audioInputs.length === 0
        ? '<option value="">No se encontraron micrófonos</option>'
        : '<option value="">Predeterminado (sistema)</option>';

      audioInputs.forEach((d, i) => {
        const opt = document.createElement("option");
        opt.value = d.deviceId;
        opt.textContent = d.label || `Micrófono ${i + 1}`;
        sel.appendChild(opt);
      });

      if (current) sel.value = current;
    });
  } catch (e) {
    console.warn("No se pudo cargar la lista de micrófonos:", e);
  }
}

export function toggleMic2Visibility() {
  const micCountSel = $("micCount");
  const mic2Group = $("mic2Group");
  if (!micCountSel || !mic2Group) return;
  const isDuo = micCountSel.value === "2";
  mic2Group.style.display = isDuo ? "block" : "none";
}

let activeTestStreams = {};

export async function testMicrophone(micNum) {
  const micId = getSelectedMicId(micNum);
  const statusEl = $(`mic${micNum}Status`);
  const fillEl = $(`mic${micNum}LevelFill`);
  if (statusEl) statusEl.textContent = "Probando micrófono...";
 
  try {
    // Detener cualquier prueba previa para este micrófono
    await stopMicTest(micNum);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: micId ? { deviceId: { exact: micId } } : true
    });
    activeTestStreams[micNum] = stream;
 
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") await ctx.resume();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
 
    const buf = new Uint8Array(analyser.frequencyBinCount);

    const checkLevel = () => {
      // Si se detuvo o se reemplazó esta prueba, no seguir pintando.
      if (activeTestStreams[micNum] !== stream) return;
      analyser.getByteFrequencyData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i];
      const avg = sum / buf.length;
      if (fillEl) fillEl.style.width = Math.min(100, (avg / 128) * 100) + "%";
      // P6: guardar el id del SIGUIENTE frame. Antes solo se guardaba el del
      // primero (ya consumido) y stopMicTest cancelaba un id caducado.
      stream._rafId = requestAnimationFrame(checkLevel);
    };
    stream._ctx = ctx;
    checkLevel();
 
    if (statusEl) statusEl.textContent = "🟢 Micrófono activo y sonando";
  } catch (err) {
    console.error(`Error probando mic ${micNum}:`, err);
    // P6: si getUserMedia funcionó pero falló el AudioContext, liberar el
    // stream para no dejar el micrófono encendido ni la entrada colgada.
    stopMicTest(micNum, { silent: true });
    if (statusEl) statusEl.textContent = "❌ Error al acceder al mic";
    toast("No se pudo acceder al micrófono. Revisa permisos.", "error");
  }
}

export function stopMicTest(micNum, { silent = false } = {}) {
  const stream = activeTestStreams[micNum];
  if (stream) {
    if (stream._rafId) cancelAnimationFrame(stream._rafId);
    if (stream._ctx) {
      try { stream._ctx.close(); } catch (e) {}
    }
    stream.getTracks().forEach(t => t.stop());
    delete activeTestStreams[micNum];
  }
  if (silent) return;
  const fillEl = $(`mic${micNum}LevelFill`);
  if (fillEl) fillEl.style.width = "0%";
  const statusEl = $(`mic${micNum}Status`);
  if (statusEl) statusEl.textContent = "Prueba detenida";
}

export function inicializarEscenarioDesdeMemoria() {
  try {
    const tema = localStorage.getItem("karaokeTrain_stage") || "theme-clasico";
    window.dispatchEvent(new CustomEvent("karaokeThemeChanged", { detail: { tema } }));
  } catch (e) {}
}

// P3: el cableado de listeners/onchange se hace UNA sola vez por sesión;
// initSettings() se invoca al arrancar y en cada entrada al tab Config, y
// antes acumulaba un listener `pagehide` nuevo por llamada.
let settingsWiringDone = false;

function handleSettingsPageHide() {
  // Asegurar que los streams de micrófono se detengan al ocultar la página
  stopMicTest(1);
  stopMicTest(2);
}

function handleMicCountChange(e) {
  toggleMic2Visibility();
  const sel = e?.currentTarget || $("micCount");
  try {
    if (sel) localStorage.setItem("karaokeTrain_micCount", sel.value);
  } catch (err) {}
}

function wireSettingsOnce() {
  if (settingsWiringDone) return;
  settingsWiringDone = true;
  window.addEventListener("pagehide", handleSettingsPageHide);
  // P15: invalidar la caché de tolerancia si otra pestaña la modifica.
  window.addEventListener("storage", (e) => {
    if (!e || e.key === "karaokeTrain_tolerance" || e.key === null) {
      invalidatePentagramToleranceCache();
    }
  });
  const micCountSel = $("micCount");
  if (micCountSel) micCountSel.onchange = handleMicCountChange;
}

export async function initSettings() {
  wireSettingsOnce();
  await loadAvailableMics();
  const micCountSel = $("micCount");
  if (micCountSel) {
    try {
      const saved = localStorage.getItem("karaokeTrain_micCount");
      if (saved) micCountSel.value = saved;
    } catch (e) {}
  }
  toggleMic2Visibility();
}

export function destroyConfig() {
  stopMicTest(1);
  stopMicTest(2);
}
