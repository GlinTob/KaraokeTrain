import { $, toast, safeAdd } from "./utils.js?v=2";

/**
 * M�dulo de Configuración.
 * Gestiona preferencias locales, tema/escenario, micrófonos y avatares.
 * (L�gica base traída del repo antiguo y adaptada a la arquitectura actual.)
 */

// -------------------------------------------------------------------
// STORAGE SEGURO
// -------------------------------------------------------------------
function safeGetItem(key, fallback = null) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch (e) {
    return fallback;
  }
}

function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (e) {
    return false;
  }
}

// -------------------------------------------------------------------
// CONSTANTES / ESTADO
// -------------------------------------------------------------------
const DEFAULT_MIC_GAIN = 100;
export const MIC_SILENCE_THRESHOLD = 0.008;  // por debajo: silencio absoluto
export const PITCH_RMS_THRESHOLD = 0.006;    // por debajo: no detectar pitch
export const MIC_NOISE_HIGH_THRESHOLD = 0.03; // por encima: ruido/fondo alto

const DEFAULT_PENTAGRAM_TOLERANCE = 100; // cents (1 semitono: banda amplia; más permisivo para voces sin entrenamiento y palabras largas/melismáticas)
let pentagramToleranceCache = null;
let micGainCache = { 1: DEFAULT_MIC_GAIN, 2: DEFAULT_MIC_GAIN };

let settingsWiringDone = false;
let loadMicsSeq = 0;
const micTestState = {
  1: { stream: null, audioContext: null, animationId: null, timeoutId: null },
  2: { stream: null, audioContext: null, animationId: null, timeoutId: null }
};
const micTestSeq = { 1: 0, 2: 0 };

let activeAvatarUser = "P1";
const deckIndex = {};

// -------------------------------------------------------------------
// AVATARES (traádo del config antiguo)
// -------------------------------------------------------------------
const AVATAR_CATEGORIES = {
  superheroes: {
    name: "Superhéroes",
    icon: "🦸",
    color: "#FF6B6B",
    characters: [
      { id: "batman", name: "Batman", img: "../assets/avatares/batman.png" },
      { id: "black-panther", name: "Black Panther", img: "../assets/avatares/black-panther.png" },
      { id: "captain-america", name: "Captain America", img: "../assets/avatares/captain-america.png" },
      { id: "cyclops", name: "Cyclops", img: "../assets/avatares/cyclops.png" },
      { id: "deadpool", name: "Deadpool", img: "../assets/avatares/deadpool.png" },
      { id: "flash", name: "Flash", img: "../assets/avatares/flash.png" },
      { id: "gambit", name: "Gambit", img: "../assets/avatares/gambit.png" },
      { id: "hulk", name: "Hulk", img: "../assets/avatares/hulk.png" },
      { id: "iron-man", name: "Iron Man", img: "../assets/avatares/iron-man.png" },
      { id: "jean-grey", name: "Jean Grey", img: "../assets/avatares/jean-grey.png" },
      { id: "spider-man", name: "Spider Man", img: "../assets/avatares/spider-man.png" },
      { id: "storm", name: "Storm", img: "../assets/avatares/storm.png" },
      { id: "superman", name: "Superman", img: "../assets/avatares/superman.png" },
      { id: "thor", name: "Thor", img: "../assets/avatares/thor.png" },
      { id: "venom", name: "Venom", img: "../assets/avatares/venom.png" },
      { id: "wonder-woman", name: "Wonder Woman", img: "../assets/avatares/wonder-woman.png" },
      { id: "human-torch", name: "Human Torch", img: "../assets/avatares/human-torch.png" },
      { id: "beast", name: "Beast", img: "../assets/avatares/beast.png" },
      { id: "fantastic-four", name: "Fantastic Four", img: "../assets/avatares/fantastic-four.png" },
      { id: "wolverine", name: "Wolverine", img: "../assets/avatares/wolverine.png" },
      { id: "green-lantern", name: "Green Lantern", img: "../assets/avatares/green-lantern.png" },
      { id: "grey", name: "Grey", img: "../assets/avatares/grey.png" },
      { id: "magneto", name: "Magneto", img: "../assets/avatares/magneto.png" },
      { id: "mysterio", name: "Mysterio", img: "../assets/avatares/mysterio.png" },
      { id: "professor-x", name: "Professor X", img: "../assets/avatares/professor-x.png" },
      { id: "avengers", name: "Avengers", img: "../assets/avatares/avengers.png" },
      { id: "x-men", name: "X-Men", img: "../assets/avatares/x-men.png" }
    ]
  },
  personajes: {
    name: "Personajes",
    icon: "🎭",
    color: "#AB8CFF",
    characters: [
      { id: "anonymous", name: "Anonymous", img: "../assets/avatares/anonymous.png" },
      { id: "baby-yoda", name: "Baby Yoda", img: "../assets/avatares/baby-yoda.png" },
      { id: "bart-simpson", name: "Bart", img: "../assets/avatares/bart.png" },
      { id: "brave", name: "Brave", img: "../assets/avatares/brave.png" },
      { id: "brutus", name: "Brutus", img: "../assets/avatares/brutus.png" },
      { id: "chucky", name: "Chucky", img: "../assets/avatares/chucky.png" },
      { id: "cookie-monster", name: "C Monster", img: "../assets/avatares/cookie-monster.png" },
      { id: "darth-vader", name: "Darth Vader", img: "../assets/avatares/darth-vader.png" },
      { id: "donald", name: "Donald", img: "../assets/avatares/donald.png" },
      { id: "finn", name: "Finn", img: "../assets/avatares/finn.png" },
      { id: "freddy", name: "Freddy", img: "../assets/avatares/freddy.png" },
      { id: "genie", name: "Genie", img: "../assets/avatares/genie.png" },
      { id: "groot", name: "Groot", img: "../assets/avatares/groot.png" },
      { id: "harry", name: "H.P", img: "../assets/avatares/harry.png" },
      { id: "hello-kitty", name: "H. Kitty", img: "../assets/avatares/hello-kitty.png" },
      { id: "homer", name: "Homero", img: "../assets/avatares/homer.png" },
      { id: "jake", name: "Jake", img: "../assets/avatares/jake.png" },
      { id: "jason", name: "Jason", img: "../assets/avatares/jason.png" },
      { id: "joker", name: "Joker", img: "../assets/avatares/joker.png" },
      { id: "lumpy-princess", name: "Lumpy Space", img: "../assets/avatares/lumpy-princess.png" },
      { id: "marceline", name: "Marceline", img: "../assets/avatares/marceline.png" },
      { id: "money-dali", name: "Money Dali", img: "../assets/avatares/money-dali.png" },
      { id: "morty", name: "Morty", img: "../assets/avatares/morty.png" },
      { id: "neo", name: "Neo", img: "../assets/avatares/neo.png" },
      { id: "pennywise", name: "Pennywise", img: "../assets/avatares/pennywise.png" },
      { id: "popeye", name: "Popeye", img: "../assets/avatares/popeye.png" },
      { id: "predator", name: "Predator", img: "../assets/avatares/predator.png" },
      { id: "r2-d2", name: "R2-D2", img: "../assets/avatares/r2-d2.png" },
      { id: "rick", name: "Rick", img: "../assets/avatares/rick.png" },
      { id: "sonic", name: "Sonic", img: "../assets/avatares/sonic.png" },
      { id: "stich", name: "Stitch", img: "../assets/avatares/stich.png" },
      { id: "stormtrooper", name: "Stormtrooper", img: "../assets/avatares/stormtrooper.png" },
      { id: "super-mario", name: "Super Mario", img: "../assets/avatares/super-mario.png" },
      { id: "walter", name: "Walter", img: "../assets/avatares/walter.png" },
      { id: "bender", name: "Bender", img: "../assets/avatares/bender.png" },
      { id: "c-3po", name: "C-3PO", img: "../assets/avatares/c-3po.png" },
      { id: "cheburashka", name: "Cheburashka", img: "../assets/avatares/cheburashka.png" },
      { id: "ice-king", name: "Ice King", img: "../assets/avatares/ice-king.png" },
      { id: "knight-helmet", name: "Knight Helmet", img: "../assets/avatares/knight-helmet.png" },
      { id: "martian", name: "Martian", img: "../assets/avatares/martian.png" },
      { id: "mummy", name: "Mummy", img: "../assets/avatares/mummy.png" },
      { id: "navi", name: "Na'vi", img: "../assets/avatares/navi.png" },
      { id: "ninja-turtle", name: "Ninja Turtle", img: "../assets/avatares/ninja-turtle.png" },
      { id: "olive-oyl", name: "Olive Oyl", img: "../assets/avatares/olive-oyl.png" },
      { id: "princess-bubblegum", name: "Princess Bubblegum", img: "../assets/avatares/princess-bubblegum.png" },
      { id: "woody-woodpecker", name: "Woody Woodpecker", img: "../assets/avatares/woody-woodpecker.png" },
      { id: "yoda", name: "Yoda", img: "../assets/avatares/yoda.png" }
    ]
  }
};

// Temas de APP (viejos, solicitados por el usuario)
const APP_THEMES = [
  { id: "oscuro", name: "Oscuro" },
  { id: "claro", name: "Claro" },
  { id: "neon", name: "Neón" },
  { id: "otono", name: "Otoño" }
];

// Escenarios de karaoke (compatibles con karaoke.js actual)
const KARAOKE_STAGES = [
  { id: "theme-clasico", name: "Clásico", pv: { fondo: "#1c2534", linea: "#59647a", texto: "#8aa6cc" } },
  { id: "theme-moderno", name: "Moderno", pv: { fondo: "#113543", linea: "rgba(121,194,208,0.3)", texto: "#79c2d0" } },
  { id: "theme-disco", name: "Disco", pv: { fondo: "#382a52", linea: "rgba(207,146,182,0.32)", texto: "#cf92b6" } },
  { id: "theme-acustico", name: "Acústico", pv: { fondo: "#46331f", linea: "rgba(217,168,106,0.35)", texto: "#d9a86a" } },
  { id: "theme-fiesta", name: "Fiesta", pv: { fondo: "#42283a", linea: "rgba(229,147,187,0.32)", texto: "#e593bb" } },
  { id: "theme-retrowave", name: "RetroWave", pv: { fondo: "#272450", linea: "rgba(198,160,207,0.35)", texto: "#93c8da" } }
];

function showSaveNotification() {
  // B: se retiró la rama `$("saveNotification")`: ese elemento NO existe en
  // index.html (la CSP impide scripts inline, y el div nunca se agregó), así
  // que siempre caía al toast. Dejar solo el toast elimina la rama muerta.
  toast("Configuración guardada", "ok", 1400);
}

function emitKaraokeThemeChanged(stageId) {
  const tema = stageId || safeGetItem("karaokeTrain_stage") || "theme-clasico";
  window.dispatchEvent(new CustomEvent("karaokeThemeChanged", { detail: { stageId: tema, tema } }));
}

export function applyAppTheme(theme) {
  const safeTheme = APP_THEMES.some((t) => t.id === theme) ? theme : "oscuro";
  document.documentElement.setAttribute("data-theme", safeTheme);
  if (document.body) document.body.setAttribute("data-theme", safeTheme);
  syncAppThemeCard(safeTheme);
}

function syncAppThemeCard(theme) {
  document.querySelectorAll("#themeGrid .theme-card").forEach((card) => {
    const on = card.dataset.themeId === theme;
    card.classList.toggle("active", on);
    card.setAttribute("aria-pressed", on ? "true" : "false");
    const check = card.querySelector(".theme-card-check");
    if (check) check.textContent = on ? "✓ Activo" : "";
  });
}

export function renderAppThemeGrid() {
  const grid = $("themeGrid");
  if (!grid) return;

  const current = safeGetItem("karaokeTrain_theme") || "oscuro";
  applyAppTheme(current);

  if (grid.dataset.rendered === "true") {
    syncAppThemeCard(current);
    return;
  }

  grid.innerHTML = "";
  APP_THEMES.forEach((theme) => {
    const isActive = current === theme.id;
    const card = document.createElement("div");
    card.className = `theme-card${isActive ? " active" : ""}`;
    card.dataset.themeId = theme.id;
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-pressed", isActive ? "true" : "false");
    card.innerHTML = `
      <div class="theme-preview ${theme.id}" aria-hidden="true">
        <div class="pv-sidebar">
          <div class="pv-bar"></div><div class="pv-bar"></div><div class="pv-bar"></div><div class="pv-bar"></div>
        </div>
        <div class="pv-content">
          <div class="pv-line"></div><div class="pv-line short"></div><div class="pv-block"></div>
        </div>
      </div>
      <div class="theme-card-name">${theme.name}</div>
      <span class="theme-card-check">${isActive ? "✓ Activo" : ""}</span>
    `;
    const selectTheme = () => {
      safeSetItem("karaokeTrain_theme", theme.id);
      applyAppTheme(theme.id);
      showSaveNotification();
    };
    card.addEventListener("click", selectTheme);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectTheme(); }
    });
    grid.appendChild(card);
  });

  grid.dataset.rendered = "true";
}

function syncKaraokeThemeCard(stageId) {
  document.querySelectorAll("#karaokeThemeGrid .theme-card").forEach((card) => {
    const on = card.dataset.themeId === stageId;
    card.classList.toggle("active", on);
    card.setAttribute("aria-pressed", on ? "true" : "false");
    const check = card.querySelector(".theme-card-check");
    if (check) check.textContent = on ? "✓ Activo" : "";
  });
}

function selectKaraokeStage(stageId) {
  const safeStage = KARAOKE_STAGES.some((s) => s.id === stageId) ? stageId : "theme-clasico";
  safeSetItem("karaokeTrain_stage", safeStage);
  syncKaraokeThemeCard(safeStage);
  emitKaraokeThemeChanged(safeStage);
  showSaveNotification();
}

export function renderKaraokeThemeGrid() {
  const grid = $("karaokeThemeGrid");
  if (!grid) return;

  const current = safeGetItem("karaokeTrain_stage") || "theme-clasico";
  if (grid.dataset.rendered === "true") {
    syncKaraokeThemeCard(current);
    return;
  }

  grid.innerHTML = "";
  KARAOKE_STAGES.forEach((stage) => {
    const isActive = current === stage.id;
    const card = document.createElement("div");
    card.className = `theme-card${isActive ? " active" : ""}`;
    card.dataset.themeId = stage.id;
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.setAttribute("aria-pressed", isActive ? "true" : "false");
    card.innerHTML = `
      <div class="theme-preview stage" style="background: ${stage.pv.fondo};">
        <div class="pv-sidebar">
          <div class="pv-bar" style="background: ${stage.pv.texto};"></div>
          <div class="pv-bar" style="background: ${stage.pv.linea};"></div>
          <div class="pv-bar" style="background: ${stage.pv.texto};"></div>
        </div>
        <div class="pv-content">
          <div class="pv-lyric" style="color: ${stage.pv.texto}; background: ${stage.pv.linea};">♪ La canciín ♪</div>
          <div class="pv-line" style="background: ${stage.pv.texto};"></div>
          <div class="pv-line short" style="background: ${stage.pv.linea};"></div>
          <div class="pv-block" style="background: ${stage.pv.texto};"></div>
        </div>
      </div>
      <div class="theme-card-name">${stage.name}</div>
      <span class="theme-card-check">${isActive ? "✓ Activo" : ""}</span>
    `;
    card.addEventListener("click", () => selectKaraokeStage(stage.id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectKaraokeStage(stage.id); }
    });
    grid.appendChild(card);
  });

  grid.dataset.rendered = "true";
}

export function inicializarEscenarioDesdeMemoria() {
  renderKaraokeThemeGrid();
  emitKaraokeThemeChanged(safeGetItem("karaokeTrain_stage") || "theme-clasico");
}

// -------------------------------------------------------------------
// API usada por otros m�dulos (compat)
// -------------------------------------------------------------------
export function getSelectedMicId(micNum = 1) {
  const select = $(micNum === 2 ? "mic2Select" : "mic1Select");
  if (select && select.value) return select.value;
  return safeGetItem(micNum === 2 ? "karaokeTrain_mic2" : "karaokeTrain_mic1") || "";
}

function readMicGainFromStorage(micNum) {
  const raw = safeGetItem(`karaokeTrain_micGain${micNum}`);
  if (raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= 100) return n;
  }
  return DEFAULT_MIC_GAIN;
}

export function getMicGain(micNum = 1) {
  if (!(micNum in micGainCache)) micGainCache[micNum] = readMicGainFromStorage(micNum);
  return micGainCache[micNum];
}

export function setMicGain(micNum, value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return false;
  micGainCache[micNum] = n;
  return safeSetItem(`karaokeTrain_micGain${micNum}`, String(n));
}

export function invalidateMicGainCache() {
  micGainCache = { 1: DEFAULT_MIC_GAIN, 2: DEFAULT_MIC_GAIN };
}

function readPentagramToleranceFromStorage() {
  const raw = safeGetItem("karaokeTrain_tolerance");
  if (raw !== null) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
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

export function setPentagramTolerance(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return false;
  pentagramToleranceCache = n;
  return safeSetItem("karaokeTrain_tolerance", String(n));
}

export function getMicCount() {
  const el = $("micCount");
  if (el && (el.value === "1" || el.value === "2")) return el.value;
  return safeGetItem("karaokeTrain_micCount") === "2" ? "2" : "1";
}

// Dificultad de karaoke (pentagrama): la app actual usa una sola opciín efectiva.
export function getPentagramDifficultyLevelLabel() {
  return "F�cil (�3 semitonos)";
}

// Dificultad del afinador: la app actual usa una sola opciín efectiva.
export function getDifficultyLevel() { return 1; }
export function getDifficultyLevelLabel() { return "Medio (�30�)"; }

export function saveSetting(key, element) {
  if (!element) return;
  safeSetItem(key, element.value);
  showSaveNotification();
}
export function toggleMic2Visibility() {
  const micCountSel = $("micCount");
  const mic2Group = $("mic2Group");
  if (!micCountSel || !mic2Group) return;
  mic2Group.style.display = micCountSel.value === "2" ? "block" : "none";
}

function setMicStatus(micNum, text) {
  const statusEl = $(`mic${micNum}Status`);
  if (statusEl) statusEl.textContent = text;
}

function setMicFill(micNum, rms = 0) {
  const fillEl = $(`mic${micNum}LevelFill`);
  if (!fillEl) return;
  const pct = Math.min(100, (Math.max(0, rms) / 0.1) * 100);
  fillEl.style.width = pct + "%";
  fillEl.className = "mic-level-fill";
  if (rms > MIC_NOISE_HIGH_THRESHOLD) fillEl.classList.add("level-high");
  else if (rms > MIC_SILENCE_THRESHOLD) fillEl.classList.add("level-mid");
  else fillEl.classList.add("level-low");
}

function clearMicTestState(micNum) {
  const st = micTestState[micNum];
  if (!st) return;
  if (st.timeoutId) {
    clearTimeout(st.timeoutId);
    st.timeoutId = null;
  }
  if (st.animationId) {
    cancelAnimationFrame(st.animationId);
    st.animationId = null;
  }
  if (st.audioContext) {
    try { st.audioContext.close(); } catch (e) {}
    st.audioContext = null;
  }
  if (st.stream) {
    try { st.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    st.stream = null;
  }
}

export function stopMicTest(micNum, { silent = false } = {}) {
  if (!micTestState[micNum]) return;
  micTestSeq[micNum] = (micTestSeq[micNum] || 0) + 1;
  clearMicTestState(micNum);
  setMicFill(micNum, 0);
  if (!silent) setMicStatus(micNum, "Prueba detenida");
}

export async function loadAvailableMics() {
  const mySeq = ++loadMicsSeq;
  const btn = $("refreshMicsBtn");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("btn-actualizando");
  }

  try {
    if (!navigator.mediaDevices?.enumerateDevices) {
      const mic1Select = $("mic1Select");
      const mic2Select = $("mic2Select");
      if (mic1Select) mic1Select.innerHTML = `<option value="">Navegador no compatible</option>`;
      if (mic2Select) mic2Select.innerHTML = `<option value="">Navegador no compatible</option>`;
      return;
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    if (mySeq !== loadMicsSeq) return;
    const mics = devices.filter((d) => d.kind === "audioinput");

    const populateMicSelect = (selectEl, storageKey, labelPrefix) => {
      if (!selectEl) return;
      selectEl.innerHTML = "";
      if (mics.length === 0) {
        selectEl.innerHTML = `<option value="">No se detectaron micrófonos</option>`;
        return;
      }
      mics.forEach((mic, index) => {
        const option = document.createElement("option");
        option.value = mic.deviceId;
        option.textContent = mic.label || `${labelPrefix} ${index + 1} (nombre al probar)`;
        selectEl.appendChild(option);
      });
      const savedMic = safeGetItem(storageKey);
      if (savedMic && mics.some((mic) => mic.deviceId === savedMic)) {
        selectEl.value = savedMic;
      }
    };

    populateMicSelect($("mic1Select"), "karaokeTrain_mic1", "Micr�fono");
    populateMicSelect($("mic2Select"), "karaokeTrain_mic2", "Micr�fono");

    const mic1Select = $("mic1Select");
    const mic2Select = $("mic2Select");
    if (mic1Select && mic2Select && mics.length > 1 && mic1Select.value && mic1Select.value === mic2Select.value) {
      const otro = mics.find((m) => m.deviceId !== mic1Select.value);
      if (otro) {
        mic2Select.value = otro.deviceId;
        safeSetItem("karaokeTrain_mic2", otro.deviceId);
      }
    }
  } catch (error) {
    if (mySeq !== loadMicsSeq) return;
    console.error("Error al enumerar micrófonos:", error);
    const mic1Select = $("mic1Select");
    const mic2Select = $("mic2Select");
    if (mic1Select) mic1Select.innerHTML = `<option value="">Error al detectar micrófonos</option>`;
    if (mic2Select) mic2Select.innerHTML = `<option value="">Error al detectar micrófonos</option>`;
  } finally {
    if (btn && mySeq === loadMicsSeq) {
      btn.disabled = false;
      btn.classList.remove("btn-actualizando");
    }
  }
}

export function saveMicSelection(micNumber) {
  const selectId = micNumber === 1 ? "mic1Select" : "mic2Select";
  const storageKey = micNumber === 1 ? "karaokeTrain_mic1" : "karaokeTrain_mic2";
  const select = $(selectId);
  if (!select) return;

  safeSetItem(storageKey, select.value);

  const other = $(micNumber === 1 ? "mic2Select" : "mic1Select");
  if (other && other.value && other.value === select.value) {
    toast("Mic 1 y Mic 2 usan el mismo dispositivo. El dúo necesita dos micrófonos distintos.", "warn", 3200);
  }
  showSaveNotification();
}

export async function testMicrophone(micNumber) {
  if (micNumber !== 1 && micNumber !== 2) return;
  stopMicTest(micNumber, { silent: true });
  const mySeq = ++micTestSeq[micNumber];

  const selectId = micNumber === 1 ? "mic1Select" : "mic2Select";
  const select = $(selectId);
  if (!select?.value) {
    toast("Selecciona un micrófono antes de probar.", "warn");
    return;
  }

  let stream = null;
  let audioContext = null;
  const st = micTestState[micNumber];

  try {
    setMicStatus(micNumber, "Solicitando permiso...");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: select.value }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });

    if (mySeq !== micTestSeq[micNumber]) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    // Permiso concedido: refrescar labels reales de dispositivos.
    try { await loadAvailableMics(); } catch (e) {}
    if (mySeq !== micTestSeq[micNumber]) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const CtxCtor = window.AudioContext || window.webkitAudioContext;
    audioContext = new CtxCtor();
    if (audioContext.state === "suspended") await audioContext.resume();
    if (mySeq !== micTestSeq[micNumber]) {
      stream.getTracks().forEach((t) => t.stop());
      if (audioContext.state !== "closed") audioContext.close().catch(() => {});
      return;
    }

    const source = audioContext.createMediaStreamSource(stream);
    const gainNode = audioContext.createGain();
    gainNode.gain.value = 3;
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.25;
    source.connect(gainNode);
    gainNode.connect(analyser);

    const data = new Uint8Array(analyser.fftSize);
    st.stream = stream;
    st.audioContext = audioContext;
    st.animationId = null;
    st.timeoutId = null;

    const tick = () => {
      if (mySeq !== micTestSeq[micNumber] || micTestState[micNumber].stream !== stream) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      setMicFill(micNumber, rms);
      st.animationId = requestAnimationFrame(tick);
    };

    setMicStatus(micNumber, "Micr�fono activo y sonando");
    tick();

    st.timeoutId = setTimeout(() => {
      if (mySeq === micTestSeq[micNumber]) stopMicTest(micNumber);
    }, 30000);
  } catch (err) {
    console.error(`Error probando mic ${micNumber}:`, err);
    if (stream) {
      try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    }
    if (audioContext && audioContext.state !== "closed") {
      try { await audioContext.close(); } catch (e) {}
    }
    if (mySeq !== micTestSeq[micNumber]) return;
    // C1: el parámetro es micNumber (no micNum) — en strict mode un nombre
    // inexistente lanzaba ReferenceError AQUÍ y abortaba el catch: la UI
    // quedaba pegada en "Solicitando permiso..." sin toast ni status de error.
    clearMicTestState(micNumber);
    setMicFill(micNumber, 0);
    setMicStatus(micNumber, "Error al acceder al mic");
    toast("No se pudo acceder al micrófono. Revisa permisos o el dispositivo.", "error");
  }
}
// -------------------------------------------------------------------
// AVATARES
// -------------------------------------------------------------------
function storageKeysForUser(user) {
  const prefix = user === "P2" ? "karaokeTrain_p2" : "karaokeTrain_p1";
  return { avatar: `${prefix}_avatar`, name: `${prefix}_name` };
}

function getUserPrefix(user) {
  return user === "P2" ? "P2" : "P1";
}

function loadAvatarFromStorage(user) {
  try {
    const keys = storageKeysForUser(user);
    const saved = safeGetItem(keys.avatar);
    if (!saved) return null;
    const parsed = JSON.parse(saved);
    if (!parsed || !parsed.id) return null;

    if (parsed.category && AVATAR_CATEGORIES[parsed.category]) {
      const char = AVATAR_CATEGORIES[parsed.category].characters.find((c) => c.id === parsed.id);
      if (char) return { ...char, category: parsed.category };
    }

    for (const [categoryKey, category] of Object.entries(AVATAR_CATEGORIES)) {
      const char = category.characters.find((c) => c.id === parsed.id);
      if (char) return { ...char, category: categoryKey };
    }
    return null;
  } catch (e) {
    return null;
  }
}

function notifyAvatarChange(user) {
  const avatar = loadAvatarFromStorage(user);
  const keys = storageKeysForUser(user);
  window.dispatchEvent(new CustomEvent("avatarChanged", {
    detail: {
      user,
      avatar,
      name: avatar ? avatar.name : null,
      userName: safeGetItem(keys.name) || ""
    }
  }));
}

// Compatibilidad con karaoke.js (usa window.getAvatarForUser)
window.getAvatarForUser = function (user) {
  const avatar = loadAvatarFromStorage(user);
  const keys = storageKeysForUser(user);
  return {
    avatar: avatar || null,
    name: avatar ? avatar.name : null,
    userName: safeGetItem(keys.name) || ""
  };
};

export function selectAvatar(user, character) {
  if (!character || !character.id) return;
  const keys = storageKeysForUser(user);
  safeSetItem(keys.avatar, JSON.stringify(character));
  notifyAvatarChange(user);
}

function initializeAvatarUserTabs() {
  const defaultNames = { P1: "Usuario 1", P2: "Usuario 2" };

  document.querySelectorAll(".avatar-user-tab").forEach((tab) => {
    if (tab.dataset.bound) return;
    tab.dataset.bound = "true";

    tab.addEventListener("click", (e) => {
      const target = e.target && e.target.closest ? e.target.closest(".avatar-user-input") : null;
      if (target) return;
      const user = tab.dataset.avatarUser || "P1";
      activeAvatarUser = user;
      const panel = $(`avatarUserPanel${user}`);
      document.querySelectorAll(".avatar-user-panel").forEach((p) => { p.style.display = "none"; });
      document.querySelectorAll(".avatar-user-tab").forEach((t) => {
        t.classList.remove("active");
        t.setAttribute("aria-selected", "false");
      });
      if (panel) panel.style.display = "block";
      tab.classList.add("active");
      tab.setAttribute("aria-selected", "true");
    });
  });

  document.querySelectorAll(".avatar-user-input").forEach((input) => {
    const user = getUserPrefix(input.dataset.user || "P1");
    const keys = storageKeysForUser(user);
    input.value = safeGetItem(keys.name) || defaultNames[user];

    if (input.dataset.bound) return;
    input.dataset.bound = "true";
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("input", () => {
      safeSetItem(keys.name, input.value);
      notifyAvatarChange(user);
    });
    input.addEventListener("blur", () => {
      if (!input.value.trim()) {
        input.value = defaultNames[user];
        safeSetItem(keys.name, input.value);
        notifyAvatarChange(user);
      }
    });
  });
}

// Renderiza los DOS mazos de categoría (Superhéroes + Personajes) uno al lado
// del otro dentro de avatarGrid{user}, cada uno con su título. Reemplaza al
// esquema viejo de pestañas + un solo mazo (dejaba mucho espacio horizontal sin
// usar). El estado de volteo ya vive en deckIndex[`user-categoria`], así que
// cada mazo es independiente del otro.
function renderAvatarDecks(user) {
  const container = $(`avatarGrid${user}`);
  if (!container) return;
  container.innerHTML = "";
  Object.entries(AVATAR_CATEGORIES).forEach(([categoryKey, category]) => {
    const col = document.createElement("div");
    col.className = "avatar-deck-col";
    const title = document.createElement("div");
    title.className = "avatar-deck-title";
    title.textContent = `${category.icon} ${category.name}`;
    col.appendChild(title);
    const holder = document.createElement("div");
    holder.className = "avatar-deck-holder";
    col.appendChild(holder);
    container.appendChild(col);
    renderAvatarDeck(user, categoryKey, holder);
  });
}

// Dibuja un solo mazo (pila de cartas + flechas + contador) dentro de `holder`.
function renderAvatarDeck(user, categoryKey, deckHolder) {
  if (!deckHolder) return;

  const category = AVATAR_CATEGORIES[categoryKey] || AVATAR_CATEGORIES.superheroes;
  const characters = category.characters || [];
  if (characters.length === 0) {
    deckHolder.innerHTML = "";
    return;
  }

  const deckKey = `${user}-${categoryKey}`;
  let idx = 0;
  const saved = loadAvatarFromStorage(user);
  if (saved && saved.category === categoryKey) {
    const found = characters.findIndex((c) => c.id === saved.id);
    if (found !== -1) idx = found;
  }
  deckIndex[deckKey] = Math.min(Math.max(idx, 0), characters.length - 1);
  idx = deckIndex[deckKey];

  deckHolder.innerHTML = "";

  const deck = document.createElement("div");
  deck.className = "avatar-deck";

  const stack = document.createElement("div");
  stack.className = "avatar-deck-stack";

  characters.forEach((character, i) => {
    const card = document.createElement("button");
    card.type = "button";
    const isActive = i === idx;
    card.className = `avatar-deck-card${isActive ? " active" : ""}`;
    card.dataset.avatarId = character.id;

    if (!isActive) {
      const distance = Math.abs(i - idx);
      card.style.zIndex = String(Math.max(1, 10 - distance));
      card.style.transform = `translateX(-50%) translateY(0) scale(${1 - distance * 0.06})`;
      card.style.opacity = String(Math.max(0.15, 0.5 - distance * 0.08));
    }

    card.addEventListener("click", () => {
      deckIndex[deckKey] = i;
      selectAvatar(user, { ...character, category: categoryKey });
      renderAvatarDeck(user, categoryKey, deckHolder);
    });

    const avatarImg = character.img
      ? `<img src="${character.img}" alt="${character.name}" style="width:72px;height:72px;border-radius:8px;object-fit:contain;background:var(--bg-main);" />`
      : `<div style="width:72px;height:72px;background:var(--bg-main);border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:2em;">${(character.name || "?").charAt(0).toUpperCase()}</div>`;

    card.innerHTML = `<div style="text-align:center;margin:4px 0;">${avatarImg}<div style="font-size:0.68em;margin-top:5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px;">${character.name}</div></div>`;
    stack.appendChild(card);
  });

  const total = characters.length;
  const arrowLeft = document.createElement("button");
  arrowLeft.type = "button";
  arrowLeft.className = "avatar-deck-arrow left";
  arrowLeft.title = "Anterior";
  arrowLeft.textContent = "‹";
  arrowLeft.addEventListener("click", (e) => {
    e.stopPropagation();
    let n = deckIndex[deckKey] ?? 0;
    n = n > 0 ? n - 1 : total - 1;
    deckIndex[deckKey] = n;
    selectAvatar(user, { ...characters[n], category: categoryKey });
    renderAvatarDeck(user, categoryKey, deckHolder);
  });

  const arrowRight = document.createElement("button");
  arrowRight.type = "button";
  arrowRight.className = "avatar-deck-arrow right";
  arrowRight.title = "Siguiente";
  arrowRight.textContent = "›";
  arrowRight.addEventListener("click", (e) => {
    e.stopPropagation();
    let n = deckIndex[deckKey] ?? 0;
    n = n < total - 1 ? n + 1 : 0;
    deckIndex[deckKey] = n;
    selectAvatar(user, { ...characters[n], category: categoryKey });
    renderAvatarDeck(user, categoryKey, deckHolder);
  });

  const counter = document.createElement("div");
  counter.className = "avatar-deck-counter";
  counter.textContent = `${idx + 1} / ${total}`;

  deck.appendChild(stack);
  deck.appendChild(arrowLeft);
  deck.appendChild(arrowRight);
  deck.appendChild(counter);
  deckHolder.appendChild(deck);
}

export function initializeAvatarSelector() {
  initializeAvatarUserTabs();

  ["P1", "P2"].forEach((user) => {
    // Dos mazos lado a lado (Superhéroes + Personajes), sin pestañas de categoría.
    renderAvatarDecks(user);
  });

  // Notificar estado actual para que karaoke refresque nombres/avatares si ya estaba montado.
  notifyAvatarChange("P1");
  notifyAvatarChange("P2");
}
function handleSettingsPageHide() {
  stopMicTest(1, { silent: true });
  stopMicTest(2, { silent: true });
}

function handleStorageSync(e) {
  if (!e || e.key === "karaokeTrain_tolerance" || e.key === null) {
    invalidatePentagramToleranceCache();
  }
  if (!e || e.key === "karaokeTrain_micGain1" || e.key === "karaokeTrain_micGain2" || e.key === null) {
    invalidateMicGainCache();
    [1, 2].forEach((micNum) => {
      const slider = $(`mic${micNum}Gain`);
      const valEl = $(`mic${micNum}GainVal`);
      if (slider) slider.value = String(getMicGain(micNum));
      if (valEl) valEl.textContent = String(getMicGain(micNum));
    });
  }
  if (!e || e.key === "karaokeTrain_theme" || e.key === null) {
    applyAppTheme(safeGetItem("karaokeTrain_theme") || "oscuro");
  }
  if (!e || e.key === "karaokeTrain_stage" || e.key === null) {
    renderKaraokeThemeGrid();
  }
}

function wireSettingsOnce() {
  if (settingsWiringDone) return;
  settingsWiringDone = true;

  window.addEventListener("pagehide", handleSettingsPageHide);
  window.addEventListener("storage", handleStorageSync);

  // Mic count / gain sliders se cablean aquú por si initSettings se llama m�s de una vez.
  const micCountSel = $("micCount");
  if (micCountSel) {
    safeAdd("micCount", "change", (e) => {
      const sel = e?.currentTarget || $("micCount");
      if (sel) safeSetItem("karaokeTrain_micCount", sel.value);
      toggleMic2Visibility();
      showSaveNotification();
    });
  }

  safeAdd("mic1Select", "change", () => saveMicSelection(1));
  safeAdd("mic2Select", "change", () => saveMicSelection(2));
  // refreshMicsBtn lo cablea script.js (evita doble binding).

  [1, 2].forEach((micNum) => {
    const slider = $(`mic${micNum}Gain`);
    const valEl = $(`mic${micNum}GainVal`);
    if (!slider || !valEl) return;
    slider.value = String(getMicGain(micNum));
    valEl.textContent = String(getMicGain(micNum));
    safeAdd(`mic${micNum}Gain`, "input", (e) => {
      const v = Number(e?.target?.value);
      if (valEl) valEl.textContent = String(Number.isFinite(v) ? v : getMicGain(micNum));
      setMicGain(micNum, v);
    });
  });

  // Botones "Primeros pasos" / navegaciín declarativa.
  document.querySelectorAll("[data-go]").forEach((btn) => {
    if (!(btn instanceof HTMLElement)) return;
    if (btn.dataset.goBound === "true") return;
    btn.dataset.goBound = "true";
    btn.addEventListener("click", () => {
      if (typeof window.showTab === "function") window.showTab(btn.dataset.go);
      else console.warn("No se pudo navegar a", btn.dataset.go);
    });
  });
}

export async function initSettings() {
  wireSettingsOnce();

  // Pintar UI visual primero (temas/avatares) para que no dependa de permisos de mic.
  renderAppThemeGrid();
  renderKaraokeThemeGrid();
  applyAppTheme(safeGetItem("karaokeTrain_theme") || "oscuro");
  inicializarEscenarioDesdeMemoria();
  initializeAvatarSelector();

  // Restaurar micCount.
  const micCountSel = $("micCount");
  if (micCountSel) {
    const saved = safeGetItem("karaokeTrain_micCount");
    if (saved === "1" || saved === "2") micCountSel.value = saved;
  }
  toggleMic2Visibility();

  // Sliders de ganancia (por si cambií en otra sesiín antes de montar listeners).
  [1, 2].forEach((micNum) => {
    const slider = $(`mic${micNum}Gain`);
    const valEl = $(`mic${micNum}GainVal`);
    if (slider) slider.value = String(getMicGain(micNum));
    if (valEl) valEl.textContent = String(getMicGain(micNum));
  });

  try {
    await loadAvailableMics();
  } catch (e) {
    console.warn("initSettings: no se pudo enumerar los micrófonos:", e);
  }
}

export function destroyConfig() {
  stopMicTest(1, { silent: true });
  stopMicTest(2, { silent: true });
}
