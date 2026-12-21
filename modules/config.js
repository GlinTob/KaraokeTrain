import { $, toast, safeAdd } from "./utils.js?v=1";

export function getSelectedMicId(micNum = 1) {
  const select = $(micNum === 2 ? "mic2Select" : "mic1Select");
  if (select && select.value) return select.value;
  try {
    return localStorage.getItem(micNum === 2 ? "karaokeTrain_mic2" : "karaokeTrain_mic1") || "";
  } catch (e) {
    return "";
  }
}

// --- GANANCIA / SENSIBILIDAD DE MICRÓFONO (M-N1) ---
// Guardado en localStorage para persistir entre sesiones. Default 100 (sin atenuación).
const DEFAULT_MIC_GAIN = 100;

function readMicGainFromStorage(micNum) {
  try {
    const val = localStorage.getItem(`karaokeTrain_micGain${micNum}`);
    if (val !== null) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0 && n <= 100) return n;
    }
  } catch (e) {}
  return DEFAULT_MIC_GAIN;
}

let micGainCache = { 1: DEFAULT_MIC_GAIN, 2: DEFAULT_MIC_GAIN };

export function getMicGain(micNum = 1) {
  if (!(micNum in micGainCache)) {
    micGainCache[micNum] = readMicGainFromStorage(micNum);
  }
  return micGainCache[micNum];
}

export function setMicGain(micNum, value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return false;
  try {
    localStorage.setItem(`karaokeTrain_micGain${micNum}`, String(n));
    micGainCache[micNum] = n;
    return true;
  } catch (e) {
    return false;
  }
}

export function invalidateMicGainCache() {
  micGainCache = { 1: DEFAULT_MIC_GAIN, 2: DEFAULT_MIC_GAIN };
}

// --- UMBRALES RMS CENTRALIZADOS (O-N1) ---
// Valores mágicos unificados para que karaoke.js y config.js usen la misma referencia.
export const MIC_SILENCE_THRESHOLD = 0.02;  // por debajo: silencio absoluto (barra apagada)
export const PITCH_RMS_THRESHOLD = 0.018;   // por debajo: no detectar pitch (evita notas fantasma)
export const MIC_NOISE_HIGH_THRESHOLD = 0.03; // por encima durante 2 s sin voz: "fondo alto"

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
  if (fillEl) {
    fillEl.style.width = "0%";
    fillEl.className = "mic-level-fill"; // resetear clases de color
  }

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

    const buf = new Float32Array(analyser.fftSize);

    const checkLevel = () => {
      // Si se detuvo o se reemplazó esta prueba, no seguir pintando.
      if (activeTestStreams[micNum] !== stream) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = buf[i];
        if (Number.isFinite(v)) sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      // O-N4: RMS en tiempo de dominio (medida más fiel del nivel real de entrada).
      if (fillEl) {
        const pct = Math.min(100, (rms / 0.1) * 100); // 0.1 ≈ nivel fuerte de voz
        fillEl.style.width = pct + "%";
        // M-N5: clasificación visual del nivel.
        fillEl.className = "mic-level-fill";
        if (rms > MIC_NOISE_HIGH_THRESHOLD) {
          fillEl.classList.add("level-high"); // rojo: ruido de fondo alto o voz muy fuerte
        } else if (rms > MIC_SILENCE_THRESHOLD) {
          fillEl.classList.add("level-mid");  // amarillo: actividad moderada
        } else {
          fillEl.classList.add("level-low");  // verde: silencio / bajo
        }
      }
      // P6: guardar el id del SIGUIENTE frame.
      stream._rafId = requestAnimationFrame(checkLevel);
    };
    stream._ctx = ctx;
    checkLevel();

    // M-N4 / M-N5: texto de estado con referencia de ruido de fondo.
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
    // O-N5: asegurar que el AudioContext se cierra aunque getUserMedia haya
    // fallado después de crear el contexto (evita AudioContexts huérfanos).
    if (stream._ctx) {
      try { stream._ctx.close(); } catch (e) {}
      stream._ctx = null;
    }
    stream.getTracks().forEach(t => t.stop());
    delete activeTestStreams[micNum];
  }
  if (silent) return;
  const fillEl = $(`mic${micNum}LevelFill`);
  if (fillEl) {
    fillEl.style.width = "0%";
    fillEl.className = "mic-level-fill";
    fillEl.classList.add("level-low");
  }
  const statusEl = $(`mic${micNum}Status`);
  if (statusEl) statusEl.textContent = "Prueba detenida";
}

export function inicializarEscenarioDesdeMemoria() {
  try {
    const tema = localStorage.getItem("karaokeTrain_stage") || "theme-clasico";
    window.dispatchEvent(new CustomEvent("karaokeThemeChanged", { detail: { tema } }));
  } catch (e) {}
}

// Lista compartida de temas visuales y escenarios de karaoke.
// Se reutiliza en config.js (renderThemeOptions) y karaoke.js (obtenerPaleta)
// para evitar listas divergentes entre módulos.
const TEMAS_KARAOKE = [
  { id: "theme-clasico", nombre: "Clásico" },
  { id: "theme-moderno", nombre: "Moderno" },
  { id: "theme-disco", nombre: "Disco" },
  { id: "theme-acustico", nombre: "Acústico" },
  { id: "theme-fiesta", nombre: "Fiesta" },
  { id: "theme-retrowave", nombre: "Retrowave" },
];

// Renderiza tarjetas de tema en un grid (.theme-grid). El id es ÚNICO por grid
// (M1: antes ambos grids generaban "theme-<id>" y getElementById solo
// encontraba el primero: el selector de Escenario quedaba sin listeners y el
// de Temas escribía además karaokeTrain_stage). El clic se cablea sobre el
// ELEMENTO (O3), no por id: los nodos son nuevos en cada render, así que no
// hay duplicación de listeners y no se depende de getElementById.
// Al hacer clic guarda en localStorage, actualiza data-theme (si appTheme),
// refresca las tarjetas activas EN SITIO (O2: sin vaciar el grid) y dispara
// el evento indicado para que karaoke.js repinte el canvas.
export function renderThemeOptions(gridId, storageKey, eventName, appTheme = false) {
  const grid = $(gridId);
  if (!grid) return;
  // M2: storage bloqueado (SecurityError) no debe abortar el render de los
  // grids ni el resto de initSettings().
  let saved = null;
  try { saved = localStorage.getItem(storageKey); } catch (e) { saved = null; }
  const activeId = saved || TEMAS_KARAOKE[0].id;
  grid.innerHTML = "";
  TEMAS_KARAOKE.forEach((t) => {
    const card = document.createElement("div");
    const isActive = t.id === activeId;
    card.id = `${gridId}-${t.id}`; // M1: id único por grid
    card.className = `theme-card${isActive ? " active" : ""}`;
    card.setAttribute("role", "button");
    card.setAttribute("aria-pressed", isActive ? "true" : "false");
    card.setAttribute("data-tema", t.id);
    // M-T1: la clase del preview debe coincidir con el CSS (.theme-preview.clasico,
    // selector compuesto). Antes se generaba "theme-preview-clasico" (con guion),
    // que NINGÚN selectivo CSS coincidía, y además cada .pv-bar/.pv-line llevaba
    // un style="background: var(--…)" inline que pisaba el color por tema con los
    // colores del tema de app vigente → las 6 tarjetas se veían idénticas. Ahora la
    // clase es "theme-preview <nombre>" y el color lo pone solo la regla CSS del tema.
    card.innerHTML = `
      <div class="theme-preview ${t.id.replace('theme-', '')}" aria-hidden="true">
        <div class="pv-sidebar">
          <div class="pv-bar"></div>
          <div class="pv-bar"></div>
          <div class="pv-bar"></div>
        </div>
        <div class="pv-content">
          <div class="pv-line"></div>
          <div class="pv-line"></div>
          <div class="pv-line"></div>
        </div>
      </div>
      <div class="theme-card-name">${t.nombre}</div>
      <div class="theme-card-check">${isActive ? "✔ Activo" : ""}</div>
    `;
    grid.appendChild(card);
    card.addEventListener("click", () => { // O3: listener sobre el elemento
      try { localStorage.setItem(storageKey, t.id); } catch (e) {}
      if (appTheme) {
        try {
          document.documentElement.setAttribute("data-theme", t.id);
          document.body.setAttribute("data-theme", t.id);
        } catch (e) {}
      }
      window.dispatchEvent(new CustomEvent(eventName, { detail: { tema: t.id } }));
      // O2: actualizar solo el estado activo del grid (antes se re-renderizaba
      // el grid completo: churn de DOM, pérdida de foco y re-registro de
      // listeners en cada clic).
      grid.querySelectorAll(".theme-card").forEach((c) => {
        const on = c.getAttribute("data-tema") === t.id;
        c.classList.toggle("active", on);
        c.setAttribute("aria-pressed", on ? "true" : "false");
        const chk = c.querySelector(".theme-card-check");
        if (chk) chk.textContent = on ? "✔ Activo" : "";
      });
      toast(`Tema aplicado: ${t.nombre}`, "info", 2000);
    });
  });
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
  // M-N1: cableado de sliders de ganancia de mic.
  [1, 2].forEach((micNum) => {
    const slider = $(`mic${micNum}Gain`);
    const valEl = $(`mic${micNum}GainVal`);
    if (!slider || !valEl) return;
    // Cargar valor guardado.
    const savedGain = getMicGain(micNum);
    slider.value = savedGain;
    if (valEl) valEl.textContent = String(savedGain);
    safeAdd(`mic${micNum}Gain`, "input", (e) => {
      const v = Number(e.target.value);
      if (valEl) valEl.textContent = String(v);
      setMicGain(micNum, v);
    });
  });
}

export async function initSettings() {
  wireSettingsOnce();
  // M2/O1: pintar la UI de temas ANTES de enumerar micrófonos. Un fallo o una
  // lentitud de enumerateDevices() (contexto no seguro, permiso colgado) no
  // puede dejar los dos grids vacíos.
  renderThemeOptions("themeGrid", "karaokeTrain_theme", "karaokeThemeChanged", true);
  renderThemeOptions("karaokeThemeGrid", "karaokeTrain_stage", "karaokeThemeChanged", false);
  // Aplicar el tema guardado al DOM de la app (data-theme) en cada entrada.
  try {
    const savedTheme = localStorage.getItem("karaokeTrain_theme");
    if (savedTheme) {
      document.documentElement.setAttribute("data-theme", savedTheme);
      document.body.setAttribute("data-theme", savedTheme);
    }
  } catch (e) {}
  // M2: aislar la parte de hardware para que un fallo aquí no aborte initSettings().
  try {
    await loadAvailableMics();
  } catch (e) {
    console.warn("initSettings: no se pudo enumerar los micrófonos:", e);
  }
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
