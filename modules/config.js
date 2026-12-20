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
    card.innerHTML = `
      <div class="theme-preview" aria-hidden="true">
        <div class="pv-sidebar">
          <div class="pv-bar" style="background: var(--accent);"></div>
          <div class="pv-bar" style="background: var(--border);"></div>
          <div class="pv-bar" style="background: var(--bg-card);"></div>
        </div>
        <div class="pv-content">
          <div class="pv-line" style="background: var(--text-main);"></div>
          <div class="pv-line" style="background: var(--text-muted);"></div>
          <div class="pv-line" style="background: var(--border);"></div>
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
