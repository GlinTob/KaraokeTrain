import { $, toast, confirmDialog } from "./utils.js?v=2";
import {
  getLibraryItemsByTypeFromSupabase,
  getLibraryItemsByIdFromSupabase,
  getAllLibraryItemsFromSupabase,
  getLibraryListItemsFromSupabase,
  updateLibraryItemsFromSupabase,
  insertLibraryItemInSupabase,
  renderLibrary,
  escapeHTML
} from './biblioteca.js?v=11';
import { noteToFrequency, frequencyToMidi, midiToNoteName, frequencyToNoteName } from "./afinador.js?v=3";
// FIX #17: removido `destroyAudioController` del import. Se mantiene el
// singleton vivo durante toda la sesiín del navegador (no se destruye en
// flujos normales de karaoke/estudio) para evitar romper las promesas en
// vuelo del afinador y otros consumidores. Si en el futuro alg�n m�dulo
// necesita workers dedicados, refactorizar a un pool.
import { getAudioController } from "./audio-controller.js?v=4";
// FIX #12: import EST�TICO de karaoke.js (misma ruta ?v= que usan script.js,
// biblioteca y cambiar-tono ⚠️†’ sin doble instancia). Antes se llamaba a
// window.renderKaraokeLyrics / window.cargarLetrasEnMonitor con guard
// "typeof === function": si la pestaña Karaoke nunca se hab�a abierto,
// karaoke.js no exist�a y la letra "se cargaba" en silencio sin pintarse.
// O5/T6: se retir� cargarLetrasEnMonitor() (era un no-op).
import { renderKaraokeLyrics } from "./karaoke.js?v=40";

/** 
 * M⚠️“DULO ESTUDIO ✅” Sincronizador de Letras (Tap-Sync), Segmentaciín de Renglones e Inyecciín a Supabase
 */

// Variables de Control de Estado
let textSegments = [];
let studioTrackBlob = null;
let studioTrackId = null;
let trackLoadSeq = 0;
let selectedVoiceBlob = null;
let selectedVoiceId = null;
let selectedTextId = null; 
let voiceLoadSeq = 0;
let textLoadSeq = 0;

// Clave para persistencia en localStorage (sobrevive a recargas/cambio de tab)
const TAP_STORAGE_KEY = "karaokeTrain_tapSync";

// ====================================================================
// 📝Ÿ—‚️ TAPSYNCMANAGER 📝€” 🎤šnica fuente de verdad y persistencia del tap-sync
// P17: todo el estado (modo, l�neas, timestamps, �ndice, partes, modo tipo,
// fuente, texto y token de sesiín) vive SOLO aqu�; se eliminñ el espejo de
// variables globales legacy. Cada mutaciín persiste en localStorage.
// ====================================================================
class TapSyncManager {
  constructor() {
    this.tapSyncMode = false;
    this.tapSyncLines = [];
    this.tapSyncTimestamps = [];
    this.tapSyncCurrentIndex = 0;
    this.tapSyncParts = [];
    this.currentTapPart = "P1";
    this.tapSyncModeType = "linea";
    this.tapSyncSource = "auto";
    this.tapSyncText = "";
    this.tapSyncSession = 0;
    this.storageKey = TAP_STORAGE_KEY;
  }

  saveToStorage() {
    try {
      const payload = {
        tapSyncMode: this.tapSyncMode,
        tapSyncLines: this.tapSyncLines,
        tapSyncTimestamps: this.tapSyncTimestamps,
        tapSyncCurrentIndex: this.tapSyncCurrentIndex,
        tapSyncParts: this.tapSyncParts,
        currentTapPart: this.currentTapPart,
        tapSyncModeType: this.tapSyncModeType,
        tapSyncSource: this.tapSyncSource,
        tapSyncText: this.tapSyncText,
        tapSyncSession: this.tapSyncSession,
      };
      localStorage.setItem(this.storageKey, JSON.stringify(payload));
      return true;
    } catch (e) {
      console.warn("�š❌ TapSyncManager: no se pudo guardar en localStorage:", e);
      return false;
    }
  }

  loadFromStorage() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return null;
      const payload = JSON.parse(raw);
      if (!payload || typeof payload !== "object") return null;
      this.tapSyncMode = Boolean(payload.tapSyncMode);
      this.tapSyncLines = Array.isArray(payload.tapSyncLines) ? payload.tapSyncLines : [];
      this.tapSyncTimestamps = Array.isArray(payload.tapSyncTimestamps) ? payload.tapSyncTimestamps : [];
      this.tapSyncCurrentIndex = Number.isFinite(payload.tapSyncCurrentIndex) ? payload.tapSyncCurrentIndex : 0;
      this.tapSyncParts = Array.isArray(payload.tapSyncParts) ? payload.tapSyncParts : [];
      this.currentTapPart = payload.currentTapPart || "P1";
      this.tapSyncModeType = payload.tapSyncModeType || "linea";
      this.tapSyncSource = payload.tapSyncSource || "auto";
      this.tapSyncText = typeof payload.tapSyncText === "string" ? payload.tapSyncText : "";
      this.tapSyncSession = Number.isFinite(payload.tapSyncSession) ? payload.tapSyncSession : 0;
      // Restaurar tambiín sesiones ya finalizadas (tapSyncMode=false): tras un
      // fallo al aplicar, los taps deben sobrevivir a una recarga. Antes se
      // exig�a tapSyncMode && timestamps>0 y la sesiín "conservada" se perd�a.
      return this.tapSyncTimestamps.length > 0;
    } catch (e) {
      console.warn("📝š❌ TapSyncManager: no se pudo cargar desde localStorage:", e);
      return null;
    }
  }

  clearStorage() {
    try { localStorage.removeItem(this.storageKey); } catch (e) {}
    this.tapSyncMode = false;
    this.tapSyncLines = [];
    this.tapSyncTimestamps = [];
    this.tapSyncCurrentIndex = 0;
    this.tapSyncParts = [];
    this.currentTapPart = "P1";
    this.tapSyncModeType = "linea";
    this.tapSyncSource = "auto";
    this.tapSyncText = "";
    // Token MONOT⚠️“NICO: nunca vuelve a 0. Si se reiniciara, una continuaciín
    // obsoleta de una sesiín anterior (con el mismo nñmero) superar�a el guard
    // `session !== tapSyncSession` de startTapSync().
    this.tapSyncSession = Number.isFinite(this.tapSyncSession) && this.tapSyncSession > 0
      ? this.tapSyncSession + 1
      : 1;
    updateTapSyncEditPanel();
  }

  undo() {
    // Se permite deshacer aunque la sesiín ya se haya "finalizado" (mode=false):
    // el panel de resultado sigue visible y el �ltimo tap debe poder corregirse.
    if (this.tapSyncTimestamps.length === 0) return;
    this.tapSyncTimestamps.pop();
    this.tapSyncParts.pop();
    this.tapSyncCurrentIndex = Math.max(0, this.tapSyncCurrentIndex - 1);
    const player = window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
    if (player && player.src) {
      try { player.currentTime = this.tapSyncTimestamps[this.tapSyncCurrentIndex - 1] || 0; } catch (e) {}
    }
    updateTapSyncDisplay();
    updateTapSyncEditPanel();
    this.saveToStorage();
  }

  validateState() {
    // No requerimos tapSyncMode === true porque finish() (llamado autom�ticamente
    // al completar el �ltimo tap en recordTap) lo pone en false. S� exigimos
    // COBERTURA COMPLETA: aplicar taps a medias dejaba las l�neas sin marcar en
    // start=0 y se guardaba como karaoke "sincronizado".
    const total = this.tapSyncLines.length;
    const hechos = this.tapSyncTimestamps.length;
    if (hechos === 0 || total === 0) return false;
    return hechos >= total;
  }

  cancel() {
    this.tapSyncMode = false;
    // El incremento del token lo hace clearStorage() (monot�nico).
    const player = window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
    if (player) {
      try { player.pause(); player.currentTime = 0; } catch (e) {}
    }
    // N7: al cancelar la sesiín, soltar la referencia al player (evita que un
    // undo/recordTap tardúo haga seek/play sobre un elemento ya sustituido).
    window.activeTapPlayer = null;
    document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
    if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";
    if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
    if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
    this.clearStorage();
  }

  resume() {
    this.tapSyncMode = true;
    this.tapSyncSession++;
    // Persistir el nuevo token/estado: sin esto, recargar la página tras
    // "reanudar" recuperaba el token viejo (o nada) y pod�a colisionar.
    this.saveToStorage();
    updateTapSyncDisplay();
    updateTapSyncEditPanel();
    if ($("tapSyncActive")) $("tapSyncActive").style.display = "block";
    if ($("tapSyncResult")) $("tapSyncResult").style.display = "none";
    if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "inline-block";
    if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "none";
    document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
    document.addEventListener("keydown", handleTapSyncKeypress, { capture: true });
    const player = getTapPlayer();
    // O-T3: no reproducir si la pestaña Estudio no está activa (evita audio
    // sonando en otra vista al reanudar/reenganchar).
    if (!document.getElementById("estudio")?.classList.contains("active")) return;
    if (player && player.src) {
      try { const p = player.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } catch (e) {}
    }
  }

  reattach() {
    // Solo reanudar si hay una sesiín de taps activa; de lo contrario no
    // tocar el audio (evita que la voz o pista empiecen a sonar solas al entrar al tab).
    if (!this.tapSyncMode) return;
    document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
    document.addEventListener("keydown", handleTapSyncKeypress, { capture: true });
    const player = getTapPlayer();
    if (!document.getElementById("estudio")?.classList.contains("active")) return;
    if (player && player.src && player.paused) {
      try { const p = player.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } catch (e) {}
    }
  }

  recordTap() {
    if (!this.tapSyncMode) return;
    // Si ya se completaron todas las l�neas, detener la grabación
    if (this.tapSyncCurrentIndex >= this.tapSyncLines.length) {
      this.finish();
      return;
    }
    const player = getTapPlayer();
    // B10: sin player o sin src no hay tiempo fiable ⚠️€” registrar un tap con
    // now = 0 durante la carga de la sesiín met�a taps fantasma al inicio.
    if (!player || !player.src) return;
    // M-T4: no aceptar taps con el audio pausado (p. ej. autoplay bloqueado o
    // pausa manual); el tiempo se congelar�a y los taps siguientes se perder�an
    // por el guardia de 50 ms.
    if (player.paused) return;
    const now = player.currentTime;
    if (!Number.isFinite(now) || now < 0) return;

    // Taps monñtonos con intervalo m�nimo: los dobles taps accidentales
    // generaban palabras de duraciín 0 o solapadas.
    const last = this.tapSyncTimestamps.length ? this.tapSyncTimestamps[this.tapSyncTimestamps.length - 1] : -1;
    const dur = Number(player.duration);
    if (now < last + 0.05) return;
    if (Number.isFinite(dur) && dur > 0 && now > dur) return;

    this.tapSyncTimestamps.push(now);
    this.tapSyncParts.push(this.currentTapPart);
    this.tapSyncCurrentIndex = this.tapSyncTimestamps.length;

    console.log(
      "📝ŸŽ📝 [estudio.js] TAP REGISTRADO -> L�nea " + (this.tapSyncCurrentIndex) + ": \"" + (this.tapSyncLines[this.tapSyncCurrentIndex - 1] || "") + "\" a los " + now.toFixed(2) + "s [" + this.currentTapPart + "]"
    );

    updateTapSyncEditPanel();

    // Si se completaron todas las l�neas, detener autom�ticamente
    // (finish() persiste el estado con tapSyncMode=false).
    if (this.tapSyncCurrentIndex >= this.tapSyncLines.length) {
      this.finish();
      return;
    }

    updateTapSyncDisplay();
    this.saveToStorage();
  }

  updateTapSyncDisplay() {
    const currentLineEl = $("tapCurrentLine");
    const progressEl = $("tapProgress");
    if (currentLineEl && this.tapSyncCurrentIndex < this.tapSyncLines.length) {
      currentLineEl.textContent = this.tapSyncLines[this.tapSyncCurrentIndex];
    }
    if (progressEl) {
      const tipoUnidad = (this.tapSyncModeType === "palabra") ? "palabras" : "l�neas";
      progressEl.textContent = this.tapSyncCurrentIndex + " / " + this.tapSyncLines.length + " " + tipoUnidad;
    }
    if (this.autoScrollEnabled) {
      const lyricsTextEl = $("lyricsText");
      if (lyricsTextEl && this.tapSyncLines.length > 1) {
        const ratio = this.tapSyncCurrentIndex / (this.tapSyncLines.length - 1);
        lyricsTextEl.scrollTop = (lyricsTextEl.scrollHeight - lyricsTextEl.clientHeight) * ratio;
      }
    }
  }

  setAutoScroll(enabled) {
    this.autoScrollEnabled = Boolean(enabled);
    return this.autoScrollEnabled;
  }

  finish() {
    this.tapSyncMode = false;
    this.saveToStorage();

    // Limpiar UI y detener audio cuando se terminan las l�neas
    const player = window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
    if (player) {
      try { player.pause(); } catch (e) {}
    }
    document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
    if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
    if ($("tapSyncResult")) $("tapSyncResult").style.display = "block";
    if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
    if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";
    updateTapSyncDisplay();
    updateTapSyncEditPanel();
    return true;
  }

  get timestamps() {
    return this.tapSyncTimestamps;
  }

  getState() {
    return {
      index: this.tapSyncCurrentIndex,
      lineas: this.tapSyncLines,
      timestamps: this.tapSyncTimestamps,
      parts: this.tapSyncParts,
      modo: this.tapSyncModeType,
      activo: this.tapSyncMode,
    };
  }
}

const tapSyncManager = new TapSyncManager();

// P17: sincronización entre pestañas v�a evento `storage`. Solo se aplica si
// esta pestaña no tiene taps en curso ni un aplicado en marcha, para no pisar
// una sesiín activa.
function handleTapSyncStorageChange(e) {
  if (e.key !== TAP_STORAGE_KEY && e.key !== null) return;
  if (tapSyncManager.tapSyncMode || finishTapEnCurso) return;
  // A8: el evento `storage` llega en TODAS las demas pestanas, y
  // loadFromStorage() reemplaza tapSyncTimestamps/tapSyncLines en memoria.
  // Si esta pestana tiene taps de SU sesion y la otra escribio una sesion
  // DISTINTA (o borro la clave), los taps locales se perdia sin aviso. Solo
  // se adopta el estado ajeno si esta pestana no tiene taps propios, o si es
  // exactamente la misma sesion.
  if (tapSyncManager.tapSyncTimestamps.length > 0) {
    if (e.key === null) return; // localStorage.clear() de otra pestana
    if (!e.newValue) return;    // otra pestana borro la clave
    let sesionEntrante = null;
    try {
      const payload = JSON.parse(e.newValue);
      if (payload && Number.isFinite(payload.tapSyncSession)) sesionEntrante = payload.tapSyncSession;
    } catch (parseErr) {
      return; // JSON corrupto: no pisar el estado valido local
    }
    if (sesionEntrante !== tapSyncManager.tapSyncSession) return;
  }
  if (e.newValue) {
    tapSyncManager.loadFromStorage();
  } else {
    // Otra pestaña borr� la clave: resetear en memoria sin tocar el audio.
    tapSyncManager.clearStorage();
  }
  updateTapSyncDisplay();
  updateTapSyncEditPanel();
  updateTapPartButtonsUI();
}

let tapSyncStorageListenerAttached = false;
function attachTapSyncStorageListener() {
  if (tapSyncStorageListenerAttached) return;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  tapSyncStorageListenerAttached = true;
  window.addEventListener("storage", handleTapSyncStorageChange);
}
function detachTapSyncStorageListener() {
  if (!tapSyncStorageListenerAttached) return;
  if (typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
  tapSyncStorageListenerAttached = false;
  window.removeEventListener("storage", handleTapSyncStorageChange);
}

// TapSyncManager persiste en cada mutaciín; ya no existe `persistirTapSync()`
// ni asignaciones espejo desde variables legacy (P17).

// Limpia el tap-sync de localStorage y el estado en memoria usando TapSyncManager
function limpiarTapSyncSessionStorage() {
  try {
    tapSyncManager.clearStorage();
    // N7: soltar la referencia al player de taps (evita seeks/plays tardúos
    // sobre un elemento ya sustituido).
    window.activeTapPlayer = null;
    updateTapSyncEditPanel();
  } catch (e) {
    console.warn("📝š❌ No se pudo limpiar tap-sync:", e);
  }
}

// Deshace el �ltimo tap registrado (Backspace o flecha izquierda).
// undo() actualiza la UI y persiste el cambio en localStorage.
export function deshacerUltimoTap() {
  tapSyncManager.undo();
}

// Muestra el panel de ediciín manual cuando hay taps registrados, tambiín con
// la sesiín ya finalizada (antes el input viv�a dentro de #tapSyncActive, que
// se oculta al completar los taps, y era imposible corregir el �ltimo).
function getTapPlayer() {
  return window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
}

function updateTapSyncEditPanel() {
  // El panel de ediciín manual de tiempos se eliminñ del DOM.
  // Esta funciín se mantiene como no-op por compatibilidad con llamadas
  // pendientes, pero no hace nada visible.
}

// Checklist visible: quú falta para poder crear el karaoke. Se refresca al
// entrar al tab y tras cada carga.
export function refreshStudioChecklist() {
  const set = (id, ok, label) => {
    const el = $(id);
    if (el) el.textContent = `${ok ? "✅" : "⏳"} ${label}`;
  };
  set("checkPista", !!studioTrackId, "Pista cargada");
  set("checkVoz", !!selectedVoiceId, "Voz cargada");
  set("checkLetra", !!selectedTextId, "Letra cargada");
}

// E4: repoblar TODOS los selects de la pestaña Estudio (pistas / voces /
// letras) tras borrar o convertir un �tem. Cada entrada a la tab ya llama a esta
// funciín (script.js), as� que aquú NO se repueblan en initEstudio (evita fetches
// dobles). Se hace en paralelo con Promise.allSettled: un fallo de un tipo no debe
// bloquear los otros dos.
export async function refreshStudioSelectors() {
  const results = await Promise.allSettled([
    loadTrackOptionsInStudio(),
    loadVoiceOptionsInStudio(),
    loadTextOptionsInStudio()
  ]);
  const fallos = results
    .map((r, i) => (r.status === "rejected" ? { i, err: r.reason } : null))
    .filter(Boolean);
  if (fallos.length) {
    console.warn("❌❌ No se pudieron refrescar algunos selectores de Estudio:", fallos.map(f => f.err));
  }
}

export function initEstudio() {
  console.log("✅Žš️ [estudio.js] Inicializado con �xito");
  attachTapSyncStorageListener();
  refreshStudioChecklist();

  // FIX: los clics de loadStudioTrackBtn / loadSelectedVoiceBtn /
  // loadSelectedTextBtn los registra ⚠️šNICAMENTE script.js en DOMContentLoaded.
  // Aquú se duplicaban (safeAdd no deduplica) y cada clic ejecutaba la carga
  // DOS veces en paralelo: doble descarga y revokeObjectURL prematuro.
  //safeAdd("studioTrackFile", "change", cargarAudioEstudio); 

  // E4: NO poblar los selects aquú. La entrada al tab ya hace refreshStudioSelectors
  // (script.js) tras el lazy-load; duplicar los fetches aquú provocaba renders
  // dobles y condiciones de carrera.
}

// P11: limpieza al salir de la pestaña Estudio sin cancelar la sesiín de taps
// (cancelTapSync borrar�a el progreso). Invalida cargas en vuelo, pausa los
// reproductores del Estudio y suelta el listener de teclado; el estado de
// TapSyncManager se conserva para reattachTapKeys() al volver.
export function destroyEstudio() {
  trackLoadSeq++;
  voiceLoadSeq++;
  textLoadSeq++;
  // M-T1/M-T5: invalidar cualquier finishTapSync en vuelo para que no escriba
  // en Supabase ni borre el tap-sync tras salir del tab.
  finishTapEnCurso = false;
  finishTapSeq++;
  document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
  detachTapSyncStorageListener();
  // Mismo conjunto que pausaba cleanupTab, sin tocar el <audio> de Karaoke.
  // window.activeTapPlayer NO se anula: reattachTapKeys() lo necesita para
  // reanudar la sesiín al volver.
  const reproductores = new Set([
    $("player"),
    $("selectedVoicePlayer"),
    window.activeTapPlayer
  ]);
  for (const audio of reproductores) {
    if (!audio) continue;
    try { audio.pause(); } catch (e) {}
  }
  // O-T4: resetear botones de aplicar taps por si un finishTapSync quedó en vuelo.
  const btnAplicar = $("applyTapSyncBtn");
  if (btnAplicar) {
    btnAplicar.disabled = false;
    if (btnAplicar.dataset.textoOriginal) btnAplicar.textContent = btnAplicar.dataset.textoOriginal;
  }
  const btnReintentar = $("redoTapSyncBtn");
  if (btnReintentar) btnReintentar.disabled = false;
  const btnReset = $("resetTapSyncBtn");
  if (btnReset) btnReset.disabled = false;
  // Resetear auto-scroll al valor por defecto al salir del tab, para que el
  // estado visual y lógico queden sincronizados al volver (reattachTapKeys
  // no toca auto-scroll; initEstudio lee el valor actual del manager).
  tapSyncManager.autoScrollEnabled = true;
  const btnAuto = $("toggleAutoScrollBtn");
  if (btnAuto) {
    btnAuto.textContent = "🔒 Auto-scroll: ON";
    btnAuto.style.background = "#f59e0b";
  }
  // Resetear candado de operaciones masivas para que no quede bloqueado
  // permanentemente si el usuario cambia de tab a mitad de una conversión
  // o auditoría de karaokes.
  reprocesandoKaraokes = false;
  closeSharedDecodeAudioCtx();
}

// B12: se eliminaron buildWordTimingFromSegment() y splitSegmentsIntoKaraokeLines()
// (sin llamadores en todo el repo; ver AUDITORIA-FLUJO.md ronda 2026-12-19).

function getMediaErrorDesc(code) {
  const errors = { 1: "MEDIA_ERR_ABORTED", 2: "MEDIA_ERR_NETWORK", 3: "MEDIA_ERR_DECODE", 4: "MEDIA_ERR_SRC_NOT_SUPPORTED" };
  return errors[code] || "Error desconocido de reproducciín";
} 

// ==========================================
// 🔊ŸŽ⏳PROCESAMIENTO Y CARGA DE PISTAS BASE
// ========================================== 

export async function loadTrackOptionsInStudio() {
  const select = $("studioTrackSelect");
  if (!select) return; 

  select.innerHTML = `<option value="">Selecciona una pista desde Biblioteca</option>`;
  try {
    const tracks = await getLibraryItemsByTypeFromSupabase("pista");
    if (!tracks.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No hay pistas guardadas";
      select.appendChild(option);
      return;
    }
    tracks.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.name} (${item.date ? new Date(item.date).toLocaleDateString() : "sin fecha"})`;
      select.appendChild(option);
    });
  } catch (error) {
    console.error(error);
  }
}

export async function loadSelectedTrackFromLibraryStudio() {
  const select = $("studioTrackSelect");
  const player = $("player");
  let status = $("studioStatus");

  if (!status && player) {
    status = document.createElement("p");
    status.id = "studioStatus";
    status.style.fontSize = "14px";
    status.style.marginTop = "10px";
    player.parentNode.insertBefore(status, player.nextSibling);
  }

  if (!select || !player || !status) return;

  const selectedId = select.value;
  if (!selectedId) {
    toast("🎤👤 Selecciona una pista", "warn");
    return;
  }

  // FIX #13: token de secuencia (mismo patr�n que karaokeLoadSeq en
  // karaoke.js). Sin �l, doble clic o red lenta hac�a que la respuesta M�S
  // VIEJA pisara el estado al final (gana el �ltimo fetch, no el �ltimo clic).
  const mySeq = ++trackLoadSeq;

  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== trackLoadSeq) return;
    if (!item) {
      toast("📁⚠️ No se encontró la pista", "warn");
      return;
    }

    // B12: se eliminñ studioTrackFileName (se escrib�a y nunca se leéa).
    // P4: studioTrackId NO se asigna aquú. Si otra carga invalida esta
    // (trackLoadSeq), estos returns tempranos dejar�an la identidad apuntando
    // a una pista que nunca lleg� a cargarse. Se confirma junto al blob en el
    // punto de commit, cuando la carga ya es definitivamente la vigente.
    const urlOrBlob = item.file_url || item.audioBlob;

    if (typeof urlOrBlob === 'string') {
      // Descarga ✅NICA: el blob alimenta al reproductor (object URL) y queda
      // guardado para el anñlisis de pitch. Antes se descargaba dos veces
      // (stream del player + fetch del blob).
      let urlConCacheBuster = urlOrBlob;
      try {
        const parsedUrl = new URL(urlOrBlob, window.location.href);
        parsedUrl.searchParams.set('_cb', String(Date.now()));
        urlConCacheBuster = parsedUrl.toString();
      } catch (_) {
        urlConCacheBuster = urlOrBlob.includes('?')
          ? `${urlOrBlob}&_cb=${Date.now()}`
          : `${urlOrBlob}?_cb=${Date.now()}`;
      }

      console.log("⚠️Ÿ“✅Descargando binario con bypass de cach�:", urlConCacheBuster);

      const response = await fetch(urlConCacheBuster);
      if (mySeq !== trackLoadSeq) return;
      if (!response.ok) {
        throw new Error(`No se pudo descargar la pista (HTTP ${response.status})`);
      }
      const blobDescargado = await response.blob();
      if (mySeq !== trackLoadSeq) return;
      studioTrackBlob = blobDescargado;
      studioTrackId = item.id;
      // FIX #26: revocar SIEMPRE la URL anterior antes de crear la nueva
      // (antes la rama Blob pisaba dataset.blobUrl sin revocar 🔊†’ fuga).
      if (player.dataset.blobUrl) {
        try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      }
      player.dataset.blobUrl = URL.createObjectURL(studioTrackBlob);
      player.removeAttribute("crossorigin");
      player.src = player.dataset.blobUrl;
    } else if (urlOrBlob instanceof Blob) {
      studioTrackBlob = urlOrBlob;
      studioTrackId = item.id;
      if (player.dataset.blobUrl) {
        try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      }
      player.dataset.blobUrl = URL.createObjectURL(urlOrBlob);
      player.src = player.dataset.blobUrl;
    } else {
      throw new Error("Formato de archivo no válido");
    }

    status.innerHTML = `❌Ž⏳<strong>Estado:</strong> pista cargada desde Biblioteca (<span style="color:#22c55e;">${escapeHTML(item.name)}</span>)`;
    // Checklist solo con blob verificado (antes marcaba con solo el id).
    refreshStudioChecklist();

  } catch (error) {
    // Una carga vieja que falla tarde no debe borrar el estado de la nueva.
    if (mySeq !== trackLoadSeq) return;
    console.error("Error cargando pista:", error);
    studioTrackId = null;
    studioTrackBlob = null;
    // B7: sin limpiar el <audio>, seguúa reproduciendo el archivo ANTERIOR y
    // el status dec�a "cargada" mientras el estado real era null (el anñlisis
    // de pitch terminaba usando un audio distinto del que mostraba la UI).
    if (player.dataset.blobUrl) {
      try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      delete player.dataset.blobUrl;
    }
    player.removeAttribute("src");
    try { player.load(); } catch (e) {}
    if (status) status.textContent = "Estado: 🔊š❌ error al cargar la pista";
    refreshStudioChecklist();
    toast("❌ No se pudo cargar la pista seleccionada: " + error.message, "error");
  }
}

// ==========================================
// ❌Ž™️ GESTI📝“N Y DESPLIEGUE DE VOCES / LETRAS
// ==========================================
export async function loadVoiceOptionsInStudio() {
  const select = $("voiceLibrarySelect");
  if (!select) return;

  select.innerHTML = `<option value="">Selecciona un archivo</option>`;
  try {
    const voces = await getLibraryItemsByTypeFromSupabase("voz");
    //const grabaciones = await getLibraryItemsByTypeFromSupabase("grabacion");
    const merged = [...voces];

    console.log(`🎤Ÿ”🎤 Buscando 'voz': se encontraron ${voces.length} coincidencias.`);
    //console.log(`🎤Ÿ”🎤 Buscando 'grabacion': se encontraron ${grabaciones.length} coincidencias.`);

    if (!merged.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No hay voces guardadas";
      select.appendChild(option);
      return;
    }

    merged.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.name} (${item.date ? new Date(item.date).toLocaleDateString() : "sin fecha"})`;
      select.appendChild(option);
    });
  } catch (error) {
    console.error(error);
  }
}

/**
 * Carga el archivo de audio de voz en el reproductor de la tarjeta de VOZ
 */
export async function loadSelectedVoiceFromLibrary() {
  const select = $("voiceLibrarySelect");
  const player = $("selectedVoicePlayer");
  const status = $("selectedVoiceStatus");
  const lyricsText = $("lyricsText");

  if (!select || !player || !status) return;

  const selectedId = select.value;
  if (!selectedId) {
    toast("🎤👤 Selecciona un archivo de voz", "warn");
    return;
  }

  // FIX #13: token de sesiín (evita que una carga vieja pise la nueva).
  const mySeq = ++voiceLoadSeq;
  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== voiceLoadSeq) return;
    if (!item) {
      toast("📁⚠️ No se encontró el archivo de voz", "warn");
      return;
    }

    const urlOrBlob = item.file_url || item.audioBlob;

    selectedVoiceId = item.id;

    if (typeof urlOrBlob === 'string') {
      // E6: si antes hab�a un blob: URL activo, revocarla antes de cambiar a string.
      if (player.dataset.blobUrl) {
        try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
        player.dataset.blobUrl = "";
      }
      selectedVoiceBlob = urlOrBlob;

      const urlConCacheBuster = urlOrBlob.includes('?')
        ? `${urlOrBlob}&_cb=${Date.now()}`
        : `${urlOrBlob}?_cb=${Date.now()}`;

      player.src = urlConCacheBuster;
    } else if (urlOrBlob instanceof Blob) {
      selectedVoiceBlob = urlOrBlob;
      // FIX #26: revocar la URL de blob anterior si exist�a (evita fuga).
      if (player.dataset.blobUrl) {
        try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      }
      player.dataset.blobUrl = URL.createObjectURL(urlOrBlob);
      player.src = player.dataset.blobUrl;
    } else {
      selectedVoiceBlob = null;
      player.removeAttribute('src');
      player.load();
    }

    status.textContent = `Estado: voz seleccionada -> ${item.name}`;

    if (lyricsText && item.textoPlano) {
      lyricsText.value = item.textoPlano;
    }

    refreshStudioChecklist();

  } catch (error) {
    if (mySeq !== voiceLoadSeq) return;
    console.error(error);
    selectedVoiceId = null;
    selectedVoiceBlob = null;
    // B7: el <audio> y el status quedaban apuntando a la voz ANTERIOR
    // ("voz seleccionada -> X") mientras el estado real era null 🎤†’ el usuario
    // tapeaba sobre un audio distinto del que la UI dec�a.
    if (player.dataset.blobUrl) {
      try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      delete player.dataset.blobUrl;
    }
    player.removeAttribute("src");
    try { player.load(); } catch (e) {}
    if (status) status.textContent = "Estado: 🔊š❌ error al cargar la voz";
    refreshStudioChecklist();
    toast("❌ No se pudo cargar el archivo de voz seleccionado", "error");
  }
}

export async function loadTextOptionsInStudio() {
  const select =
    document.getElementById("textLibrarySelect") ||
    $("textLibrarySelect");

  if (!select) {
    console.warn("�š⚠️️ No se encontr� el selector de letras en Estudio.");
    return;
  }

  select.innerHTML = "";

  const defaultOption = document.createElement("option");
  defaultOption.value = "";
  defaultOption.textContent = "Selecciona un archivo";
  select.appendChild(defaultOption);

  try {
    // Solo letras: evita descargar toda la tabla al entrar en Estudio.
    // Con el cache completo ya cargado, esta llamada se resuelve en memoria.
    const textItems = await getLibraryItemsByTypeFromSupabase("texto");

    console.log(`📁Ÿ”📁 Buscando letras en Estudio: se encontraron ${textItems.length} coincidencias.`);

    if (!textItems.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No hay letras guardadas";
      select.appendChild(option);
      return;
    }

    textItems.forEach(item => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = `${item.name} (${item.date ? new Date(item.date).toLocaleDateString() : "sin fecha"})`;
      select.appendChild(option);
    });

    console.log("�ŸŽ⏳Opciones de letras cargadas correctamente en Estudio.");
  } catch (e) {
    console.error("❌ Error al rellenar el menñ de letras:", e);
  }
}

/**
 * 2. CARGAR LA LETRA SELECCIONADA EN EL MONITOR (Se ejecuta al pulsar el bot�n rosa)
 */
export async function loadSelectedTextFromLibrary() {
  const select = $("textLibrarySelect");
  const status = $("selectedTextStatus");
  const textInput = $("lyricsText");

  if (!select || !status || !textInput) return;

  const selectedId = select.value;
  if (!selectedId) {
    toast("✅ Selecciona una letra de la lista primero.", "warn");
    return;
  }

  // FIX #13: token de sesiín (evita que una carga vieja pise la nueva).
  const mySeq = ++textLoadSeq;
  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== textLoadSeq) return;
    if (!item) {
      toast("📁⚠️ No se encontró la letra en la base de datos.", "warn");
      return;
    }

        selectedTextId = item.id;

    const savedText = item.textoPlano || item.metadata?.textoPlano || "";

    if (Array.isArray(item.lyrics) && item.lyrics.length > 0) {
      textSegments = item.lyrics;
      renderKaraokeLyrics(textSegments);

      if (savedText.trim()) {
        // Preferir el texto original: conserva exactamente los saltos de l�nea
        // con los que el usuario har� los taps. Reconstruir desde item.lyrics
        // perd�a las l�neas en blanco y, si faltaba `renglon`, unña toda la
        // letra en un solo rengl�n.
        textInput.value = savedText;
      } else {
        // Compatibilidad con letras antiguas: aceptar tanto lista plana de
        // palabras como lista de segmentos con .words[].
        const flatWords = [];
        textSegments.forEach((seg, segIndex) => {
          if (Array.isArray(seg.words) && seg.words.length) {
            seg.words.forEach((w) => {
              flatWords.push({
                ...w,
                text: w.text || w.word || "",
                renglon: w.renglon ?? seg.renglon ?? (segIndex + 1)
              });
            });
          } else {
            flatWords.push({
              ...seg,
              text: seg.text || seg.word || "",
              renglon: seg.renglon ?? (segIndex + 1)
            });
          }
        });

        let textoFormateadoParaPantalla = "";
        let prevRenglon = null;
        flatWords.forEach((word, index) => {
          const wordText = word.text || word.word || "";
          const renglon = word.renglon ?? prevRenglon ?? 1;
          if (index > 0) {
            textoFormateadoParaPantalla += renglon !== prevRenglon ? "\n" : " ";
          }
          textoFormateadoParaPantalla += wordText;
          prevRenglon = renglon;
        });

        textInput.value = textoFormateadoParaPantalla;
      }

      status.innerHTML = `⏳“„ <strong>Estado:</strong> Letra cargada respetando tus l�neas de estrofa original ⏳💾`;
    } else if (savedText) {
      textInput.value = savedText;
      // Actualizar textSegments para que el monitor refleje el texto plano.
      const flatSegments = segmentarTextoPlano(textInput.value);
      textSegments = flatSegments;
      if (flatSegments.length > 0) {
        renderKaraokeLyrics(flatSegments);
      }
      status.innerHTML = `⏳“„ <strong>Estado:</strong> Letra plana cargada en el monitor ⏳`;
    } else {
      textSegments = [];
      textInput.value = "";
      status.textContent = "Estado: El archivo de texto no contiene palabras válidas.";
    }
    refreshStudioChecklist();
  } catch (error) {
    if (mySeq !== textLoadSeq) return;
    console.error(error);
    selectedTextId = null;
    refreshStudioChecklist();
    toast("❌ No se pudo cargar la letra seleccionada.", "error");
  }
}

// ==========================================
// ❌“🎤 MONITOR Y EDICI🎤“N MANUAL DE LETRAS
// ==========================================

// M5: candado de reentrada para applyCorrectedLyrics (dos clics rapidos
// interleaveaban los awaits y el segundo UPDATE podia pisar al primero).
let applyLyricsEnCurso = false;

export async function applyCorrectedLyrics() {
  const lyricsText = $("lyricsText");
  const text = $("text");
  const currentTextInput = lyricsText || text;
  // E1: las correcciones SIEMPRE apuntan a la fila de letra (selectedTextId).
  // Nunca a la fila de voz: mezclar una correcciín de letra con la voz
  // invalidaba el karaoke ya generado.
  const currentId = selectedTextId;
  const statusId = "selectedTextStatus";
  const status = $(statusId);

  if (!currentTextInput) return;
  const correctedText = currentTextInput.value.trim();

  if (!correctedText) {
    toast("⚠️ No hay texto corregido para aplicar.", "warn");
    return;
  }
  if (!currentId) {
    toast("❌ Carga una letra desde la Biblioteca antes de aplicar correcciones.", "error");
    return;
  }

  if (applyLyricsEnCurso) return;
  applyLyricsEnCurso = true;

  try {
    const item = await getLibraryItemsByIdFromSupabase(currentId);
    if (!item) throw new Error("No se encontr� el �tem en la base de datos");

    // Procesamos siempre como segmentaciín manual de texto plano para crear los renglones limpios
    const finalSegments = segmentarTextoPlano(correctedText);
    if (!finalSegments.length) {
      toast("⚠️ El texto no contiene palabras válidas: no se guardó nada.", "warn");
      return;
    }

    // M5: guardar PRIMERO y pintar DESPUÉS. Antes se hacía
    // `textSegments = ...` + `renderKaraokeLyrics()` antes del UPDATE: si la
    // escritura fallaba (red/permisos), la UI mostraba la letra corregida
    // mientras la base seguía con la antigua, y el usuario creía que había
    // guardado.
    await updateLibraryItemsFromSupabase(currentId, {
      name: item.name,
      textoPlano: correctedText,
      lyrics: finalSegments,
      isSincronizada: false
    });

    // Escritura confirmada: recién ahora actualizar el estado local y pintar.
    textSegments = finalSegments;
    renderKaraokeLyrics(textSegments);

    let textoFormateado = "";
    textSegments.forEach((word, index) => {
      textoFormateado += word.text;
      const nextWord = textSegments[index + 1];
      if (nextWord) {
        textoFormateado += (nextWord.renglon !== word.renglon) ? "\n" : " ";
      }
    });

    if (text) text.value = textoFormateado;
    if (lyricsText) lyricsText.value = textoFormateado;

    if (status) status.textContent = "Estado: letra corregida aplicada y guardada ✅…";
    toast("❌… Cambios aplicados y guardados correctamente.", "ok");
  } catch (error) {
    console.error("Error al aplicar la letra corregida:", error);
    if (status) status.textContent = "Estado: Error al guardar las correcciones";
    toast("❌ No se pudieron salvar las modificaciones del monitor.", "error");
  } finally {
    applyLyricsEnCurso = false;
  }
}

export function segmentarTextoPlano(texto) {
  if (!texto || texto.trim() === "") return [];

  // Normalizar SOLO los espacios horizontales (incluye NBSP y tabulaciones),
  // sin tocar los saltos de l�nea. Antes se usaba split(" "), as� que una
  // palabra separada por NBSP quedaba pegada a la anterior (dos palabras en
  // una sola barra).
  const textoLimpio = texto.replace(/[^\S\r\n]+/g, ' ').trim();
  const lineas = textoLimpio.split(/\r\n|\r|\n/);
  let palabraGlobalIndex = 1;
  let renglonActual = 0;
  let todasLasPalabras = [];

  lineas.forEach((lineaTexto) => {
    const lineaLimpia = lineaTexto.trim();
    if (!lineaLimpia) return;

    // Numerar SOLO los renglones con contenido. Antes se usaba el �ndice del
    // split: una l�nea en blanco desplazaba todos los renglones y, en modo
    // l�nea, un tap pod�a caer sobre las palabras de otra l�nea (o duplicar
    // la primera l�nea y dejar la �ltima sin palabras).
    renglonActual++;
    const palabrasDeLaLinea = lineaLimpia.split(/\s+/);
    palabrasDeLaLinea.forEach((palabra) => {
      todasLasPalabras.push({
        id: palabraGlobalIndex++,
        text: palabra,
        renglon: renglonActual,
        time: 0 // Usaremos una �nica marca de tiempo limpia para la sincronización nativa
      });
    });
  });

  return todasLasPalabras;
}

function isFiniteMidi(value) {
  return Number.isFinite(value) && value > 0 && value < 128;
}

function estimateWordWindowsFromLine(lineWords, lineStart, lineEnd) {
  const safeWords = Array.isArray(lineWords) ? lineWords : [];
  const lineStartTime = Number.isFinite(lineStart) ? lineStart : 0;
  const lineEndTime =
    Number.isFinite(lineEnd) && lineEnd > lineStartTime ? lineEnd : lineStartTime + 0.3;

  if (!safeWords.length) return [];

  // Si las palabras ya tienen start/end válidos (p. ej. al convertir karaokes
  // existentes que ya tienen tiempos por palabra), respetarlos EXACTAMENTE:
  // sin estirar duraciones mínimas, sin recortar al rango del renglón ni
  // imponer gaps artificiales que distorsionen los tiempos analizados.
  const allHaveTimes = safeWords.every((w) =>
    Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start
  );

  if (allHaveTimes) {
    return safeWords.map((w) => {
      const start = Number(w.start);
      const end = Number(w.end);
      return {
        ...w,
        text: w.text || w.word || "",
        word: w.word || w.text || "",
        startTime: start,
        start,
        end
      };
    });
  }

  // Si no hay tiempos (modo línea puro), repartir el rango REAL del renglón
  // (definido por los taps o por el span de voz detectado) en porciones
  // contiguas iguales. No se imponen duraciones mínimas, máximas ni gaps
  // artificiales: cada palabra recibe una porción del rango real disponible.
  const n = safeWords.length;
  const ancho = (lineEndTime - lineStartTime) / n;

  return safeWords.map((w, index) => {
    const txt = (w.text || w.word || "").trim();
    const start = lineStartTime + index * ancho;
    // La última palabra cierra exactamente en lineEndTime (evita deriva de
    // punto flotante y barras que no llegan al final del renglón).
    const end = index === n - 1 ? lineEndTime : start + ancho;

    return {
      ...w,
      text: txt,
      word: txt,
      startTime: start,
      start,
      end
    };
  });
}

async function decodeAudioBlobToMono(audioSource) {
  if (!audioSource) throw new Error("No hay audio para analizar pitch.");

  let blob = audioSource;

  if (typeof audioSource === "string") {
    const response = await fetch(audioSource);
    if (!response.ok) {
      throw new Error(`No se pudo descargar el audio para analizar (${response.status}).`);
    }
    blob = await response.blob();
  }

  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = getSharedDecodeAudioCtx();
  let audioBuffer;

  try {
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    // No cerramos el contexto compartido aquí: se reutiliza en la siguiente
    // llamada para evitar crear/destruir contextos en bucle.
  }

  if (!audioBuffer) throw new Error("Error al decodificar el audio.");

  const sampleRate = audioBuffer.sampleRate;

  let monoData;

  if (audioBuffer.numberOfChannels === 1) {
    monoData = new Float32Array(audioBuffer.getChannelData(0));
  } else {
    const length = audioBuffer.length;
    monoData = new Float32Array(length);

    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
      const channel = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        monoData[i] += channel[i] / audioBuffer.numberOfChannels;
      }
    }
  }

  return { monoData, sampleRate };
}

function getMedianMidi(values) {
  const valid = values.filter(isFiniteMidi).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0
    ? Math.round((valid[mid - 1] + valid[mid]) / 2)
    : valid[mid];
}

function fillMissingMidis(words, fallbackMidi = null) {
  if (!Array.isArray(words) || !words.length) return words || [];

  const existing = words.map(w => isFiniteMidi(w.midi) ? w.midi : null);
  const median = getMedianMidi(existing) ?? fallbackMidi;

  // Nota de referencia por rengl�n. Antes, si una palabra no se pod�a analizar,
  // se copiaba la nota v�lida m�s cercana aunque estuviera en la l�nea
  // anterior: una nota equivocada se propagaba a la l�nea siguiente. Ahora se
  // busca dentro del mismo rengl�n y, si no hay ninguna, se usa la mediana de
  // ese rengl�n o la global.
  const lineMedians = new Map();
  const wordsByLine = new Map();

  words.forEach((w) => {
    const key = w.renglon ?? 1;
    if (!wordsByLine.has(key)) wordsByLine.set(key, []);
    wordsByLine.get(key).push(w);
  });

  wordsByLine.forEach((lineWords, key) => {
    const lineMedian = getMedianMidi(lineWords.map(w => w.midi));
    if (isFiniteMidi(lineMedian)) lineMedians.set(key, lineMedian);
  });

  for (let i = 0; i < words.length; i++) {
    if (isFiniteMidi(words[i].midi)) continue;

    const key = words[i].renglon ?? 1;
    let replacement = null;

    for (let left = i - 1; left >= 0; left--) {
      if ((words[left].renglon ?? 1) !== key) continue;
      if (isFiniteMidi(words[left].midi)) {
        replacement = words[left].midi;
        break;
      }
    }

    if (!isFiniteMidi(replacement)) {
      for (let right = i + 1; right < words.length; right++) {
        if ((words[right].renglon ?? 1) !== key) continue;
        if (isFiniteMidi(words[right].midi)) {
          replacement = words[right].midi;
          break;
        }
      }
    }

    if (!isFiniteMidi(replacement)) replacement = lineMedians.get(key);
    words[i].midi = isFiniteMidi(replacement) ? replacement : median;
  }

  return words;
}

// El worker de pitch analiza como m�ximo los primeros 2048 samples del buffer
// que recibe (es el tamaáo de frame que usa el afinador en tiempo real). Antes
// le pas�bamos la ventana completa de la palabra (p. ej. 1.5 s), as� que solo
// miraba los primeros ~43 ms: muchas veces el ataque consonñntico, la cola de
// la palabra anterior o silencio. Esa era la causa de que algunas barras
// aparecieran con una nota que no correspond�a a la palabra.
// Ahora partimos la ventana en frames de 2048, elegimos los de mayor energ�a
// (las vocales) y combinamos sus notas con la mediana.
const WORD_PITCH_FRAME_SIZE = 2048;
const WORD_PITCH_MAX_CANDIDATES = 10;
const WORD_PITCH_MAX_ATTEMPTS = 3;
const WORD_PITCH_MAX_VALID = 3;

function frameRms(frame) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i];
    if (!Number.isFinite(v)) continue;
    sum += v * v;
    count++;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

function framePeak(frame) {
  let peak = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i];
    if (!Number.isFinite(v)) continue;
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
  }
  return peak;
}

function boostQuietFrame(frame) {
  // detectPitch descarta frames con RMS < 0.006. Una toma de voz grabada
  // suave puede quedar por debajo y perder la nota (y luego heredar la de la
  // palabra vecina). Si hay seéal suficiente, la subimos sin cambiar su forma.
  const peak = framePeak(frame);
  if (peak < 0.002) return frame;
  const rms = frameRms(frame);
  if (rms >= 0.006 || rms <= 0) return frame;
  const gain = Math.min(8, 0.05 / rms);
  const out = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i++) {
    out[i] = Number.isFinite(frame[i]) ? frame[i] * gain : 0;
  }
  return out;
}

function pickWordPitchFrames(slice) {
  const len = slice.length;
  if (len <= WORD_PITCH_FRAME_SIZE) return [boostQuietFrame(slice)];

  // Evitar los bordes: ah� suele estar la cola de la palabra anterior o el
  // silencio antes de la siguiente. Se analiza el 80% central.
  const margin = Math.floor(len * 0.1);
  const start = margin;
  const end = len - margin;
  const available = end - start;

  if (available <= WORD_PITCH_FRAME_SIZE) {
    const center = Math.max(0, Math.floor((len - WORD_PITCH_FRAME_SIZE) / 2));
    return [boostQuietFrame(slice.slice(center, center + WORD_PITCH_FRAME_SIZE))];
  }

  const span = available - WORD_PITCH_FRAME_SIZE;
  const steps = Math.min(
    WORD_PITCH_MAX_CANDIDATES - 1,
    Math.max(1, Math.floor(span / 512))
  );
  const hop = Math.floor(span / steps);
  const candidates = [];

  for (let k = 0; k <= steps; k++) {
    const offset = start + k * hop;
    const frame = slice.slice(offset, offset + WORD_PITCH_FRAME_SIZE);
    candidates.push({ frame, rms: frameRms(frame) });
  }

  candidates.sort((a, b) => b.rms - a.rms);
  return candidates
    .slice(0, WORD_PITCH_MAX_ATTEMPTS)
    .map(c => boostQuietFrame(c.frame));
}

function combineWordMidis(midis) {
  if (!midis.length) return null;
  if (midis.length === 1) return midis[0];
  if (midis.length === 2) {
    // Dos frames que coinciden (�1 semitono) se promedian. Si están a una
    // octava o m�s, el primero es el de mayor energ�a y se usa como referencia;
    // la mediana de dos valores muy separados dar�a una nota inventada.
    return Math.abs(midis[0] - midis[1]) <= 1
      ? getMedianMidi(midis)
      : midis[0];
  }
  return getMedianMidi(midis);
}

async function detectWordMidi(audioController, slice, sampleRate) {
  const frames = pickWordPitchFrames(slice);
  const midis = [];
  const FREQ_MIN = 50;
  const FREQ_MAX = 2000;

  for (const frame of frames) {
    try {
      const freq = await audioController.detectPitch(frame, sampleRate);
      if (typeof freq === "number" && freq > 0 && freq >= FREQ_MIN && freq <= FREQ_MAX) {
        const midi = frequencyToMidi(freq);
        if (isFiniteMidi(midi)) midis.push(midi);
        // Dos frames que coinciden ya son suficientes; si no, se pide un
        // tercero y decide la mediana.
        if (midis.length >= 2 && Math.abs(midis[0] - midis[1]) <= 1) break;
        if (midis.length >= WORD_PITCH_MAX_VALID) break;
      }
    } catch (err) {
      console.warn("�š❌ Error detectando pitch para frame de palabra:", err);
    }
  }

  return combineWordMidis(midis);
}

/**
 * Busca el tramo realmente cantado de una l�nea dentro de [lineStart, lineEnd].
 * En modo l�nea el usuario solo marca el inicio de cada l�nea: el hueco hasta
 * el siguiente tap (silencio, instrumental, outro) se repart�a entre las
 * palabras y el anñlisis de pitch acababa mirando la palabra vecina o el vac�o.
 */
function findLineVoicedSpan(monoData, sampleRate, lineStart, lineEnd) {
  const startSample = Math.max(0, Math.floor(lineStart * sampleRate));
  const endSample = Math.min(monoData.length, Math.floor(lineEnd * sampleRate));
  const frameSize = 2048;
  const hop = 1024;

  if (endSample - startSample < frameSize) return null;

  const frames = [];
  let maxRms = 0;

  for (let offset = startSample; offset + frameSize <= endSample; offset += hop) {
    let sum = 0;
    for (let i = 0; i < frameSize; i++) {
      const v = monoData[offset + i];
      if (Number.isFinite(v)) sum += v * v;
    }
    const rms = Math.sqrt(sum / frameSize);
    frames.push({ offset, rms });
    if (rms > maxRms) maxRms = rms;
  }

  if (!frames.length || maxRms <= 0) return null;

  // Referencia robusta: percentil 90 en vez del pico absoluto, para que un
  // golpe de consonante (p/t/k) no eleve el umbral y borre las vocales.
  const sortedRms = frames.map(f => f.rms).sort((a, b) => a - b);
  const referenceRms = sortedRms[Math.floor(sortedRms.length * 0.9)] || maxRms;

  // Umbral relativo a la referencia (-30 dB aprox.), con un piso absoluto para
  // no confundir el ruido de fondo con voz.
  const threshold = Math.max(0.004, referenceRms * 0.03);
  let first = null;
  let last = null;

  for (const frame of frames) {
    if (frame.rms < threshold) continue;
    if (!first) first = frame;
    last = frame;
  }

  if (!first || !last) return null;

  return {
    start: Math.max(lineStart, first.offset / sampleRate - 0.03),
    end: Math.min(lineEnd, (last.offset + frameSize) / sampleRate + 0.05)
  };
}

function retimeWordsToSpan(words, spanStart, spanEnd) {
  if (!Array.isArray(words) || !words.length) return;

  const span = spanEnd - spanStart;
  if (!(span > 0)) return;

  // Pesos por longitud de texto (no por la duraciín anterior: la �ltima
  // palabra absorb�a todo el hueco hasta el siguiente tap y quedaba inflada).
  const weights = words.map((w) => {
    const txt = (w.text || w.word || "").trim();
    return Math.max(1, txt.length);
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || words.length;

  // Reservar un m�nimo por palabra ANTES de repartir el resto: si el tramo
  // cantado es muy corto y hay muchas palabras, el reparto proporcional pod�a
  // dejar a la �ltima con start > end (duraciín negativa).
  const minDuration = Math.min(0.05, span / words.length);
  const distributable = Math.max(0, span - minDuration * words.length);

  let cursor = spanStart;

  words.forEach((w, index) => {
    const isLast = index === words.length - 1;
    const share = minDuration + distributable * (weights[index] / totalWeight);
    const duration = isLast
      ? Math.max(minDuration, spanEnd - cursor)
      : share;

    const start = cursor;
    const end = Math.max(start + 0.05, Math.min(spanEnd, cursor + duration));

    w.start = start;
    w.startTime = start;
    w.end = end;
    cursor = Math.min(spanEnd, end);
  });
}

function retimeLinesToVoicedSpan(timedWords, monoData, sampleRate) {
  if (!Array.isArray(timedWords) || !timedWords.length) return;

  // Se agrupa por rengl�n Y parte: en un dúo, P1 y P2 pueden cantar tramos
  // distintos de la misma l�nea; mezclarlos har�a que el recorte al tramo con
  // voz y el reparto por longitud se comieran la alternancia entre ambos.
  const lines = new Map();
  timedWords.forEach((w) => {
    const key = `${w.renglon ?? 1}|${w.parte ?? "P1"}`;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(w);
  });

  for (const words of lines.values()) {
    if (!words.length) continue;

    words.sort((a, b) => {
      const sa = Number(a.start ?? a.startTime ?? 0);
      const sb = Number(b.start ?? b.startTime ?? 0);
      return sa - sb;
    });

    const lineStart = Math.min(...words.map(w => Number(w.start ?? w.startTime ?? 0)));
    const lineEnd = Math.max(...words.map(w => Number(w.end ?? (w.start ?? w.startTime ?? 0))));
    if (!(lineEnd > lineStart)) continue;

    const span = findLineVoicedSpan(monoData, sampleRate, lineStart, lineEnd);
    // E1: si no se detecta voz en el rengl�n, repartir uniformemente dentro
    // del tramo original en vez de saltarse el rengl�n (evitar barras
    // amontonadas en t=0 o sin sincronña real).
    if (!span) {
      // Sin voz detectable: no repartir sobre todo el rango de la línea
      // (crearía barras gigantes en pasajes de instrumental/silencio).
      // Usar duraciones mínimas en su lugar.
      const minDuration = 0.1;
      const minGap = 0.02;
      let cursor = lineStart;
      words.forEach((w) => {
        const end = Math.min(lineEnd, cursor + minDuration);
        w.start = cursor;
        w.startTime = cursor;
        w.end = end > cursor ? end : cursor + minDuration;
        cursor = end + minGap;
      });
      continue;
    }

    const originalSpan = lineEnd - lineStart;
    const voicedSpan = span.end - span.start;

    // Si el recorte es m�nimo, no tocar nada. Si es enorme (posible fallo del
    // detector de voz), tampoco: comprimir todas las palabras en un suspiro
    // ser�a peor que dejarlas repartidas. El umbral es bajo (5 %) porque en
    // modo l�nea es normal que el hueco hasta el siguiente tap incluya un
    // interludio largo.
    if (voicedSpan < 0.3) continue;
    if (voicedSpan < originalSpan * 0.05) continue;
    if (Math.abs(voicedSpan - originalSpan) < 0.15) continue;

    retimeWordsToSpan(words, span.start, span.end);
  }
}

async function analyzePitchForTimedWords(audioSource, timedWords, options = {}) {
  if (!audioSource) {
    console.warn("🔊š⚠️️ No hay audio fuente para analizar pitch.");
    return fillMissingMidis(
      timedWords.map(w => ({ ...w, midi: null })),
      60
    );
  }

  const { monoData, sampleRate } = await decodeAudioBlobToMono(audioSource);

  if (options.trimLineSilence) {
    retimeLinesToVoicedSpan(timedWords, monoData, sampleRate);
  }

  const audioController = getAudioController();

  const analyzedWords = [];

  for (const w of timedWords) {
    const start = Math.max(0, Number(w.start ?? w.startTime ?? 0));
    const end = Math.max(start + 0.05, Number(w.end ?? (start + 0.3)));

    const startSample = Math.max(0, Math.floor(start * sampleRate));
    const endSample = Math.min(monoData.length, Math.floor(end * sampleRate));

    let midi = null;

    if (endSample - startSample >= 256) {
      const slice = monoData.slice(startSample, endSample);
      midi = await detectWordMidi(audioController, slice, sampleRate);
    }

    analyzedWords.push({
      ...w,
      text: w.text || w.word || "",
      word: w.word || w.text || "",
      midi: isFiniteMidi(midi) ? midi : null
    });
  }

  return fillMissingMidis(analyzedWords, 60);
}

function groupWordsToKaraokeSegments(words) {
  if (!Array.isArray(words) || !words.length) return [];

  const grouped = new Map();

  words.forEach((w) => {
    const renglon = w.renglon || 1;
    if (!grouped.has(renglon)) {
      grouped.set(renglon, []);
    }
    grouped.get(renglon).push(w);
  });

  const segments = [];

  const makeSegment = (normalizedWords) => {
    if (!normalizedWords.length) return null;

    // P10: sin MIDI real no se inventa Do4 (60); se propaga null.
    const midiLinea = normalizedWords.find(w => isFiniteMidi(w.midi))?.midi ?? null;

    return {
      start: normalizedWords[0]?.start || 0,
      end: normalizedWords[normalizedWords.length - 1]?.end || 0,
      text: normalizedWords.map(w => w.word).join(" "),
      parte: normalizedWords[0]?.parte || "P1",
      // Conservar el rengl�n permite que un futuro reproceso (o la vista de
      // letra) siga agrupando las palabras de la misma l�nea aunque un
      // rengl�n se haya partido en varios segmentos P1/P2.
      renglon: normalizedWords[0]?.renglon ?? null,
      midi: isFiniteMidi(midiLinea) ? midiLinea : null,
      words: normalizedWords
    };
  };

  for (const [, rowWords] of grouped.entries()) {
    const ordered = [...rowWords].sort((a, b) => {
      const sa = Number(a.start ?? a.startTime ?? 0);
      const sb = Number(b.start ?? b.startTime ?? 0);
      return sa - sb;
    });

    const normalizedWords = ordered.map((w, idx) => {
      const start = Number(w.start ?? w.startTime ?? 0);
      // Respeta el end original si existe. Si no existe, usa una duraciín fija
      // corta (0.3 s) en lugar del start de la siguiente palabra, para dejar
      // silencio entre palabras cuando corresponda.
      let end = Number(
        w.end ?? (start + 0.3)
      );
      // Saneamiento: asegurar end > start para evitar barras con duraciín negativa
      if (!Number.isFinite(end) || end <= start) {
        end = start + 0.3;
      }

      return {
        word: w.word || w.text || "",
        text: w.text || w.word || "",
        start,
        end,
        midi: isFiniteMidi(w.midi) ? w.midi : null,
        parte: w.parte || "P1",
        renglon: w.renglon ?? null
      };
    });

    // E-5: re-validar tiempos dentro de este segmento tras la normalizaciín,
    // para asegurar que no queden solapamientos que
    // validarYCorregirTiempos haya dejado sin resolver.
    const validacionSegmento = validarYCorregirTiempos(normalizedWords) || { words: [], problemas: [] };
    if (validacionSegmento.problemas && validacionSegmento.problemas.length > 0) {
      console.warn(`�š🎤️ [groupWordsToKaraokeSegments] Rengl�n re-validado: ${validacionSegmento.problemas.length} problema(s) corregido(s)`);
    }
    const palabrasSegmentadas = validacionSegmento.words || normalizedWords;

    // Un segmento no puede mezclar P1 y P2: drawRegion filtra por seg.parte,
    // as� que las palabras de la otra parte se dibujar�an con el color y el
    // estado equivocados. Se corta el rengl�n en tramos de una misma parte.
    let run = [];
    for (const word of palabrasSegmentadas) {
      if (run.length && word.parte !== run[0].parte) {
        const seg = makeSegment(run);
        if (seg) segments.push(seg);
        run = [];
      }
      run.push(word);
    }

    const lastSeg = makeSegment(run);
    if (lastSeg) segments.push(lastSeg);
  }

  // E3: fusionar segmentos adyacentes de una sola palabra con la misma parte,
  // para evitar fragmentar el pentagrama en dúos con partes alternadas.
  const mergedSegments = [];
  for (const seg of segments) {
    const prev = mergedSegments[mergedSegments.length - 1];
    if (
      prev &&
      prev.parte === seg.parte &&
      prev.words.length === 1 &&
      seg.words.length === 1 &&
      Math.abs(seg.start - prev.end) < 0.05
    ) {
      prev.end = seg.end;
      prev.text = `${prev.text} ${seg.text}`.trim();
      prev.words.push(seg.words[0]);
    } else {
      mergedSegments.push(seg);
    }
  }

  return mergedSegments.sort((a, b) => (a.start || 0) - (b.start || 0));
}

/**
 * Valida y corrige autom�ticamente problemas de tiempo en un array de palabras:
 *  - tiempos negativos (start < 0) ⚠️†’ se ajustan a 0
 *  - orden desordenado (start menor al anterior) ⚠️†’ se reordena por start
 *  - duraciín inv�lida (end <= start) 📝†’ se asigna end = start + 0.05 s
 *  - solapamiento con palabra vecina ⚠️†’ se ajustan los l�mites para no solaparse
 *
 * Devuelve { words: palabrasCorregidas, problemas: Array<{palabra, problema, sugerencia}> }
 */
function validarYCorregirTiempos(words, tolerancia = 0) {
  if (!Array.isArray(words) || !words.length) {
    return { words: [], problemas: [] };
  }

  const problemas = [];
  const corregidas = words.map((w) => ({ ...w }));

  // Redondear tiempos a 3 decimales para evitar problemas de precisiín de punto flotante
  // (ej. 0.19999999999999998 en lugar de 0.2 al leer de Supabase)
  corregidas.forEach((w) => {
    if (Number.isFinite(w.start)) w.start = Math.round(w.start * 1000) / 1000;
    if (Number.isFinite(w.startTime)) w.startTime = Math.round(w.startTime * 1000) / 1000;
    if (Number.isFinite(w.end)) w.end = Math.round(w.end * 1000) / 1000;
  });

  // 1. Detectar orden desordenado ANTES de ordenar (comparar start de cada palabra con la anterior en el orden original)
  for (let i = 1; i < corregidas.length; i++) {
    const prevStart = Number(corregidas[i - 1].start ?? corregidas[i - 1].startTime ?? 0);
    const currStart = Number(corregidas[i].start ?? corregidas[i].startTime ?? 0);
    if (!Number.isFinite(currStart) || !Number.isFinite(prevStart)) continue;
    if (currStart < prevStart - tolerancia) {
      problemas.push({
        palabra: corregidas[i].text || corregidas[i].word || `(${i + 1})`,
        problema: "orden desordenado",
        sugerencia: `start >= ${prevStart.toFixed(2)}`
      });
    }
  }

  // 2. Ordenar por start ascendente
  corregidas.sort((a, b) => {
    const sa = Number(a.start ?? a.startTime ?? 0);
    const sb = Number(b.start ?? b.startTime ?? 0);
    return sa - sb;
  });

  // 3. Tiempos negativos 🏆†’ 0
  corregidas.forEach((w, i) => {
    const start = Number(w.start ?? w.startTime ?? 0);
    if (start < -tolerancia) {
      problemas.push({
        palabra: w.text || w.word || `(${i + 1})`,
        problema: "tiempo negativo",
        sugerencia: "start = 0"
      });
      w.start = 0;
      w.startTime = 0;
    } else if (start < 0) {
      w.start = 0;
      w.startTime = 0;
    }
  });

  // 4. Duraciín inv�lida (end <= start) 🏆†’ end = start + 0.05
  const MIN_DUR = 0.05;
  corregidas.forEach((w, i) => {
    const start = Number(w.start ?? w.startTime ?? 0);
    const end = Number(w.end ?? (start + 0.3));
    if (!Number.isFinite(end) || end <= start + tolerancia) {
      problemas.push({
        palabra: w.text || w.word || `(${i + 1})`,
        problema: "duraciín inv�lida",
        sugerencia: `end = start + ${MIN_DUR}`
      });
      w.end = start + MIN_DUR;
    }
  });

  // 5-6. Solapamientos: repetir hasta estabilizar porque el paso 6 (end =
  // siguiente.start) puede crear solapamientos nuevos con la palabra anterior
  // (paso 5) y viceversa. Los antiguos pasos de duración mínima y gap mínimo
  // artificial se eliminaron: distorsionaban tiempos reales (skill
  // sincronizar-taps-palabras-avanzado).
  let cambios = true;
  let iteraciones = 0;
  const MAX_ITER = 25;
  while (cambios && iteraciones < MAX_ITER) {
    cambios = false;
    iteraciones++;
    // M6: ANTES se hacía `problemas.length = 0` aquí, lo que borraba los
    // hallazgos de los pasos 1-4 (orden, negativos, duración inválida) y de
    // las pasadas anteriores: la última pasada estable informaba "0 problemas"
    // aunque se hubieran corregido cosas. Ahora se acumulan y se deduplican
    // al final (una entrada por palabra+tipo de problema).

    // 5. Solapamiento con la palabra anterior 📝†’ start = previo.end
    for (let i = 1; i < corregidas.length; i++) {
      const prevEnd = Number(corregidas[i - 1].end ?? (corregidas[i - 1].start ?? corregidas[i - 1].startTime ?? 0) + 0.3);
      const currStart = Number(corregidas[i].start ?? corregidas[i].startTime ?? 0);
      if (currStart < prevEnd - tolerancia) {
        cambios = true;
        problemas.push({
          palabra: corregidas[i].text || corregidas[i].word || `(${i + 1})`,
          problema: "solapamiento con palabra anterior",
          sugerencia: `start = ${prevEnd.toFixed(2)}`
        });
        corregidas[i].start = prevEnd;
        corregidas[i].startTime = prevEnd;
        // Reajustar end si quedó menor o igual al nuevo start
        const currEnd = Number(corregidas[i].end ?? (currStart + 0.3));
        if (currEnd <= prevEnd + tolerancia) {
          corregidas[i].end = prevEnd + MIN_DUR;
        }
      }
    }

    // 6. Solapamiento con la palabra siguiente 📝†’ end = siguiente.start
    for (let i = 0; i < corregidas.length - 1; i++) {
      const currEnd = Number(corregidas[i].end ?? (corregidas[i].start ?? corregidas[i].startTime ?? 0) + 0.3);
      const nextStart = Number(corregidas[i + 1].start ?? corregidas[i + 1].startTime ?? 0);
      if (currEnd > nextStart + tolerancia) {
        cambios = true;
        problemas.push({
          palabra: corregidas[i].text || corregidas[i].word || `(${i + 1})`,
          problema: "solapamiento con palabra siguiente",
          sugerencia: `end = ${nextStart.toFixed(2)}`
        });
        corregidas[i].end = nextStart;
        // Asegurar que end siga siendo > start
        const currStart = Number(corregidas[i].start ?? corregidas[i].startTime ?? 0);
        if (corregidas[i].end <= currStart + tolerancia) {
          corregidas[i].end = currStart + MIN_DUR;
        }
      }
    }

    // 9. Saneamiento final: asegurar end > start para todas las palabras
    corregidas.forEach((w, i) => {
      const start = Number(w.start ?? w.startTime ?? 0);
      const end = Number(w.end ?? start + 0.3);
      if (!Number.isFinite(end) || end <= start) {
        cambios = true;
        problemas.push({
          palabra: w.text || w.word || `(${i + 1})`,
          problema: "end <= start tras correcciín",
          sugerencia: `end = start + ${MIN_DUR}`
        });
        w.end = start + MIN_DUR;
      }
    });
  }

  // M6: deduplicar por palabra + tipo de problema (sin limpiar en cada
  // iteración, para no perder los hallazgos de los pasos 1-4).
  const problemasUnicos = [];
  const problemasVistos = new Set();
  for (const p of problemas) {
    const clave = `${p.palabra}\u0000${p.problema}`;
    if (problemasVistos.has(clave)) continue;
    problemasVistos.add(clave);
    problemasUnicos.push(p);
  }

  // Clasificar problemas en corregibles (ya aplicados) y no corregibles
  // (requieren re-sincronización manual desde el Estudio).
  const corregibles = problemasUnicos.filter((p) => !p.noCorregible);
  const noCorregibles = problemasUnicos.filter((p) => p.noCorregible);

  return { words: corregidas, problemas: problemasUnicos, corregibles, noCorregibles };
}

// ==========================================
// ⚠️ŸŽ✅REPROCESO DE KARAOKES YA GUARDADOS
// ==========================================
// Los karaokes antiguos conservan los tiempos y las notas que se calcularon
// con el analizador anterior (solo miraba los primeros 43 ms de cada palabra).
// En vez de pedir al usuario que repita los taps de todas las canciones, esta
// herramienta reutiliza los tiempos ya guardados, recorta cada l�nea al tramo
// realmente cantado y vuelve a detectar las notas con el analizador nuevo.
// La fuente de audio preferida es la voz de la biblioteca emparejada por
// nombre; si no hay voz, se puede intentar con el audio del propio karaoke.

const REPROCESS_MATCH_MIN_SCORE = 60;
let reprocesandoKaraokes = false;

function normalizarNombreCancion(nombre) {
  return String(nombre ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const STEM_SUFFIXES = [
  "voz principal",
  "lead vocals",
  "main vocals",
  "backing track",
  "lead vocal",
  "main vocal",
  "voz 1",
  "voz 2",
  "vocals",
  "vocal",
  "acapella",
  "a capella",
  "pista",
  "instrumental",
  "inst",
  "karaoke",
  "backing",
  "coros",
  "coro",
  "stems",
  "stem",
  "voz"
];

function quitarSufijoStem(nombre) {
  let base = normalizarNombreCancion(nombre);
  let changed = true;

  while (changed) {
    changed = false;
    for (const suffix of STEM_SUFFIXES) {
      const re = new RegExp(`(?:^|\\s)${suffix.replace(/ /g, "\\s+")}$`, "i");
      if (!re.test(base)) continue;

      const next = base.replace(re, "").trim();
      // No dejar bases de 1-2 letras: "La Voz" ⚠️†’ "la" no debe emparejar con
      // cualquier canciín que empiece por "la".
      if (next.length >= 3) {
        base = next;
        changed = true;
        break;
      }
    }
  }

  return base;
}

function puntuarVozParaKaraoke(karaokeName, vozName) {
  const kFull = normalizarNombreCancion(karaokeName);
  const vFull = normalizarNombreCancion(vozName);
  if (!kFull || !vFull) return 0;
  if (kFull === vFull) return 100;

  const kBase = quitarSufijoStem(karaokeName);
  const vBase = quitarSufijoStem(vozName);

  if (kBase.length >= 3 && kBase === vBase) return 90;

  if (kBase.length >= 5 && vBase.length >= 5) {
    if (kBase.includes(vBase) || vBase.includes(kBase)) {
      const ratio = Math.min(kBase.length, vBase.length) / Math.max(kBase.length, vBase.length);
      if (ratio >= 0.4) return Math.round(50 + ratio * 30);
    }
  }

  const kTokens = new Set(kBase.split(" ").filter(t => t.length > 1 || /^\d+$/.test(t)));
  const vTokens = new Set(vBase.split(" ").filter(t => t.length > 1 || /^\d+$/.test(t)));
  if (!kTokens.size || !vTokens.size) return 0;

  let common = 0;
  kTokens.forEach((token) => {
    if (vTokens.has(token)) common++;
  });
  const union = kTokens.size + vTokens.size - common;
  const jaccard = union > 0 ? common / union : 0;
  return jaccard >= 0.6 ? Math.round(jaccard * 60) : 0;
}

function metadataObjeto(item) {
  const raw = item?.metadata;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return {};
}

function mismoArchivoFuente(karaoke, pista) {
  if (!karaoke || !pista) return false;
  if (pista.file_path && karaoke.file_path === pista.file_path) return true;
  if (pista.file_url && karaoke.file_url === pista.file_url) return true;
  return false;
}

function nombreKaraokeCoincide(nombreKaraoke, nombrePista) {
  const nombre = String(nombrePista || "");
  if (!nombre) return false;
  const actual = String(nombreKaraoke || "");
  return actual === nombre || actual === `${nombre} - [KARAOKE]`;
}

function esKaraokeDerivado(karaoke) {
  const meta = metadataObjeto(karaoke);
  if (meta.isModifiedTono === true) return true;
  const semitonos = Number(meta.pitchShiftedSemitones);
  return Number.isFinite(semitonos) && semitonos !== 0;
}

/**
 * Elige la fila de karaoke que corresponde a una pista concreta.
 *
 * La identidad principal es metadata.sourceTrackId. As� dos canciones con el
 * MISMO nombre pero archivos distintos no se pisan. Para filas antiguas sin
 * esa clave se usa el audio reutilizado (file_path/file_url) y, solo como
 * �ltimo recurso, el nombre cuando no hay ambig�edad ni otro audio conocido.
 *
 * @returns {object|null} fila existente o null si hay que crear una nueva.
 */
export function buscarKaraokeExistenteParaPista(allItems, { sourceTrackId, pista, name } = {}) {
  const karaokes = (allItems || []).filter((k) => k && k.type === "karaoke");

  // 1) Identidad expl�cita (karaokes creados desde esta versión). Se excluyen
  // los derivados (cambios de tono): son otra fila, no la pista original.
  if (sourceTrackId) {
    const porIdentidad = karaokes.find((k) => {
      if (esKaraokeDerivado(k)) return false;
      const meta = metadataObjeto(k);
      return meta.sourceTrackId && String(meta.sourceTrackId) === String(sourceTrackId);
    });
    if (porIdentidad) return porIdentidad;
  }

  // 2) Filas antiguas: mismo audio. Solo se consideran las que aán no están
  // ligadas a otra pista, para no robar el karaoke de otra canciín.
  const mismoAudio = karaokes.filter((k) => {
    if (esKaraokeDerivado(k)) return false;
    if (metadataObjeto(k).sourceTrackId) return false;
    return mismoArchivoFuente(k, pista);
  });
  if (mismoAudio.length === 1) return mismoAudio[0];
  if (mismoAudio.length > 1) {
    const mismoAudioYNombre = mismoAudio.filter((k) => nombreKaraokeCoincide(k.name, name));
    return mismoAudioYNombre.length === 1 ? mismoAudioYNombre[0] : null;
  }

  // 3) Nombre solo si la fila no tiene audio identificable y no hay m�s
  // candidatas. Si la pista tiene audio y la fila apunta a otro archivo, es
  // otra canciín aunque se llame igual.
  const porNombre = karaokes.filter((k) => {
    if (!nombreKaraokeCoincide(k.name, name)) return false;
    if (esKaraokeDerivado(k)) return false;
    if (metadataObjeto(k).sourceTrackId) return false;
    if (pista && (pista.file_path || pista.file_url) && (k.file_path || k.file_url)) return false;
    return true;
  });
  return porNombre.length === 1 ? porNombre[0] : null;
}

function encontrarVozParaKaraoke(karaoke, voces) {
  // 1) Match directo por la referencia de voz guardada al crear el karaoke.
  // Se aceptan las claves nuevas (metadata.voiceRef) y las antiguas
  // (metadata.vocalSourceUrl de la app previa, o voiceRef de versiones que
  // intentaron guardarlo como columna).
  const meta = metadataObjeto(karaoke);
  const vozRef = karaoke?.voiceRef || meta.voiceRef || meta.vocalSourceUrl;
  if (vozRef) {
    const vozDirecta = voces.find((v) => v && v.id === vozRef);
    if (vozDirecta) {
      return vozDirecta; // match seguro, score 100
    }
    // Si la referencia no encontr� coincidencia en la lista actual,
    // seguimos con la heur�stica de abajo (por si se subieron voces nuevas).
  }

  let mejor = null;
  let mejorPuntaje = 0;

  for (const voz of voces) {
    const puntaje = puntuarVozParaKaraoke(karaoke?.name, voz?.name);
    if (puntaje > mejorPuntaje) {
      mejorPuntaje = puntaje;
      mejor = voz;
    }
  }

  return mejorPuntaje >= REPROCESS_MATCH_MIN_SCORE ? mejor : null;
}

function lyricsComoArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

function flattenKaraokeWords(lyrics) {
  const items = lyricsComoArray(lyrics);
  if (!items.length) return [];

  // Algunos karaokes antiguos guardaron una lista PLANA de palabras en vez de
  // segmentos con .words[]. Hay que reconstruir los renglones por cercanña
  // temporal (igual que hace karaoke.js al mostrarlos); si no, cada palabra
  // acabar�a siendo una "l�nea" y el reproceso empeorar�a el teleprompter.
  const esListaPlana = items.every((it) =>
    it && typeof it === "object" && (it.word || it.text) && !Array.isArray(it.words)
  );

  if (esListaPlana) {
    const words = items
      .map((w) => {
        const text = String(w.word || w.text || "").trim();
        if (!text) return null;

        const rawStart = Number(w.start ?? w.startTime ?? 0);
        const start = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0;
        const rawEnd = Number(w.end ?? (start + 0.3));
        const end = Number.isFinite(rawEnd) ? Math.max(start + 0.05, rawEnd) : start + 0.3;
        const tieneRenglon = w.renglon !== undefined && w.renglon !== null && String(w.renglon).trim() !== "";
        const renglonNum = tieneRenglon ? Number(w.renglon) : NaN;

        return {
          text,
          word: text,
          renglon: Number.isFinite(renglonNum) ? renglonNum : null,
          parte: w.parte || "P1",
          start,
          startTime: start,
          end,
          midi: isFiniteMidi(w.midi) ? w.midi : null
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);

    const todasConRenglon = words.every((w) => w.renglon !== null);

    if (!todasConRenglon) {
      let linea = 0;
      let prevEnd = null;
      let prevParte = null;

      words.forEach((w) => {
        const cambiaParte = prevParte !== null && w.parte !== prevParte;
        if (prevEnd === null || cambiaParte || w.start - prevEnd > 1.5) linea++;
        w.renglon = linea;
        prevEnd = w.end;
        prevParte = w.parte;
      });
    } else {
      // Todas tienen rengl�n declarado, pero puede haber null entre medias.
      // Asignar renglones basados en gaps temporales para las que no lo tengan.
      let lineaActual = 1;
      let prevEnd = null;
      words.forEach((w) => {
        if (w.renglon === null || w.renglon === undefined) {
          if (prevEnd !== null && w.start - prevEnd > 1.5) lineaActual++;
          w.renglon = lineaActual;
        } else {
          lineaActual = w.renglon;
        }
        prevEnd = w.end;
      });
    }

    words.forEach((w, index) => { w.id = index + 1; });
    return words;
  }

  const out = [];
  let id = 0;

  items.forEach((seg, segIndex) => {
    if (!seg) return;

    const parte = seg.parte || "P1";
    const tieneRenglon = seg.renglon !== undefined && seg.renglon !== null && String(seg.renglon).trim() !== "";
    const renglonSeg = tieneRenglon ? Number(seg.renglon) : NaN;
    const renglon = Number.isFinite(renglonSeg) ? renglonSeg : (segIndex + 1);
    const rawWords = Array.isArray(seg.words) && seg.words.length ? seg.words : [seg];

    rawWords.forEach((w) => {
      if (!w) return;
      const text = String(w.word || w.text || "").trim();
      if (!text) return;

      const rawStart = Number(w.start ?? w.startTime ?? seg.start ?? 0);
      const start = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0;
      const rawEnd = Number(w.end ?? seg.end ?? (start + 0.3));
      const end = Number.isFinite(rawEnd) ? Math.max(start + 0.05, rawEnd) : start + 0.3;

      out.push({
        id: ++id,
        text,
        word: text,
        renglon,
        parte: w.parte || parte,
        start,
        startTime: start,
        end,
        midi: isFiniteMidi(w.midi) ? w.midi : null
      });
    });
  });

  return out;
}

function descargarBackupKaraokes(karaokes) {
  try {
    const payload = {
      fecha: new Date().toISOString(),
      total: karaokes.length,
      karaokes: karaokes.map((k) => ({
        id: k.id,
        name: k.name,
        type: k.type,
        date: k.date,
        lyrics: k.lyrics,
        transcription: k.transcription,
        isSincronizada: k.isSincronizada,
        isReadyKaraoke: k.isReadyKaraoke,
        tapModeStyle: k.tapModeStyle,
        file_url: k.file_url,
        file_path: k.file_path,
        metadata: k.metadata
      }))
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    a.href = url;
    a.download = `karaokes_backup_${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    console.warn("�š❌ No se pudo descargar la copia de seguridad de karaokes:", err);
  }
}

// Descarga manual: se llama desde un clic directo, as� el navegador no bloquea
// la descarga por haber perdido el gesto del usuario tras varios awaits.
export async function descargarBackupKaraokesExistentes() {
  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("🎤„⚠️️ No hay karaokes guardados para respaldar.", "info");
      return;
    }

    descargarBackupKaraokes(karaokes);
    toast(`✅… Copia de seguridad descargada (${karaokes.length} karaokes)`, "ok", 5000);
  } catch (err) {
    console.error("❌ Error descargando la copia de seguridad:", err);
    toast(`❌ No se pudo descargar la copia: ${err.message}`, "error", 6000);
  }
}

function setReprocessStatus(text) {
  const el = $("reprocessKaraokesStatus");
  if (el) el.textContent = text;
}

export async function reprocesarKaraokesExistentes() {
  // A1: esperar a que termine un finishTapSync en vuelo. Ese finish hizo un
  // snapshot de la biblioteca ANTES de analizar (minutos) y luego escribe con
  // updateLibraryItemsFromSupabase; si esta operación masiva arranca en medio
  // y escribe con su propio snapshot, sobrescribe los taps recién aplicados.
  if (finishTapEnCurso) {
    toast("⏳Se están aplicando TAPS; espera a que terminen antes de reprocesar.", "warn");
    return;
  }
  if (reprocesandoKaraokes) {
    toast("⏳Ya hay un reproceso de karaokes en curso.", "warn");
    return;
  }

  reprocesandoKaraokes = true;
  const btn = $("reprocessKaraokesBtn");
  const textoOriginal = btn?.textContent || "Reprocesar karaokes existentes";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Reprocesando…";
  }

  try {
    setReprocessStatus("⏳ Buscando karaokes y voces en la biblioteca📁");
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );
    const voces = (todos || []).filter((it) =>
      it && it.type === "voz" && (it.file_url || it.audioBlob)
    );

    if (!karaokes.length) {
      setReprocessStatus("No hay karaokes guardados para reprocesar.");
      toast("⚠️„⚠️️ No hay karaokes guardados en la biblioteca.", "info");
      return;
    }

    const plan = karaokes.map((karaoke) => ({
      karaoke,
      voz: encontrarVozParaKaraoke(karaoke, voces)
    }));

    const conVoz = plan.filter((p) => !!p.voz).length;
    const sinVoz = plan.length - conVoz;

    console.table(plan.map((p) => ({
      Karaoke: p.karaoke.name,
      Voz: p.voz?.name || "🎤€”"
    })));

    let continuar = true;

    if (conVoz > 0) {
      continuar = await confirmDialog(
        `Se encontraron ${plan.length} karaokes guardados.\n\n` +
        `⚠️œ… ${conVoz} tienen una voz emparejada por referencia directa o nombre.\n` +
        `⚠️š❌ ${sinVoz} no tienen voz emparejada.\n\n` +
        `Se reanalizar�n las notas y se recortar�n los silencios usando los tiempos ya guardados (no hay que repetir los taps)..\n\n` +
        `Revisa la consola del navegador (F12) para ver quú voz se asignñ a cada karaoke.\n\n` +
        `El proceso puede tardar varios minutos si hay muchas canciones. Mant�n esta pestaña abierta hasta que termine.\n\n` +
        `Antes de modificar se descargar� una copia de seguridad.\n\n` +
        `�Reprocesar los ${conVoz} karaokes con voz?`,
        { okText: "S�, reprocesar", cancelText: "Cancelar" }
      );

      if (!continuar) {
        setReprocessStatus("Reproceso cancelado.");
        return;
      }
    }

    let usarAudioKaraoke = false;

    if (sinVoz > 0) {
      usarAudioKaraoke = await confirmDialog(
        `${conVoz > 0 ? `Adem�s, hay ${sinVoz} karaokes sin una voz emparejada.\n\n` : `No hay voces emparejadas para ${sinVoz} karaokes.\n\n`}` +
        `�Quieres intentar tambiín con el audio del propio karaoke?\n\n` +
        `Solo funciona si ese audio conserva la voz original. Si es una pista instrumental, las notas pueden quedar mal y es mejor omitirlos.`,
        { okText: "S�, intentar tambiín", cancelText: "No, omitirlos" }
      );
    }

    const aProcesar = plan.filter(({ karaoke, voz }) => {
      if (voz && (voz.file_url || voz.audioBlob)) return true;
      if (!usarAudioKaraoke) return false;
      return !!(karaoke.file_url || karaoke.audioBlob);
    });

    if (!aProcesar.length) {
      setReprocessStatus("No hay karaokes procesables: falta una voz o un audio.");
      toast("⚠️š❌ No se pudo reprocesar ninguno: no hay fuente de audio.", "warn");
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de reprocesar
    const quiereBackup = await confirmDialog(
      "�Descargar copia de seguridad antes de reprocesar?",
      { okText: "S�, descargar backup", cancelText: "No, continuar sin backup" }
    );
    if (quiereBackup) {
      descargarBackupKaraokes(aProcesar.map((p) => p.karaoke));
    }

    const idsAProcesar = new Set(aProcesar.map((p) => p.karaoke.id));
    let actualizados = 0;
    let omitidos = plan.length - aProcesar.length;
    let fallidos = 0;
    const detalles = plan
      .filter((p) => !idsAProcesar.has(p.karaoke.id))
      .map((p) => `${p.karaoke.name}: sin fuente de audio`);

    for (let i = 0; i < aProcesar.length; i++) {
      const { karaoke, voz } = aProcesar[i];
      const source = voz?.file_url || voz?.audioBlob || karaoke.file_url || karaoke.audioBlob;
      const fuenteNombre = voz?.name ? ` � voz: ${voz.name}` : " � audio del karaoke";

      setReprocessStatus(`⏳Ž⚠️ ${i + 1}/${aProcesar.length}: ${karaoke.name}${fuenteNombre}⚠️€🎤`);

      try {
        const words = flattenKaraokeWords(karaoke.lyrics);
        if (!words.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: sin palabras`);
          continue;
        }

        // Karaokes antiguos con el bug de start=0 no se pueden reparar con los
        // tiempos guardados: hay que volver a sincronizarlos.
        const sinTiempo = words.filter((w) => w.start === 0).length;
        if (sinTiempo > words.length * 0.5) {
          omitidos++;
          detalles.push(`${karaoke.name}: tiempos inválidos (start=0), requiere re-sincronizar`);
          continue;
        }

        // En modo palabra los tiempos guardados son exactos (cada tap marc�
        // una palabra): no se deben repartir por longitud. Solo se reanaliza
        // la nota. En modo l�nea (o si no hay dato) s� se recorta el silencio
        // y se redistribuyen las palabras dentro del tramo cantado.
        const esModoPalabra = String(karaoke.tapModeStyle || "").toLowerCase() === "palabra";
        const analyzed = await analyzePitchForTimedWords(source, words, {
          trimLineSilence: !esModoPalabra
        }) || [];
        const validacion = validarYCorregirTiempos(analyzed) || { words: [], problemas: [] };
        const palabrasValidas = validacion.words;
        const problemasTiempo = validacion.problemas;
        if (problemasTiempo.length > 0) {
          detalles.push(`${karaoke.name}: ${problemasTiempo.length} problema(s) de tiempo corregido(s)`);
          console.warn(`�š⏳ [reprocesarKaraokesExistentes] ${karaoke.name}:`, problemasTiempo);
        }
        const segments = groupWordsToKaraokeSegments(palabrasValidas);

        if (!segments.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: no se generaron segmentos`);
          continue;
        }

        await updateLibraryItemsFromSupabase(karaoke.id, {
          lyrics: segments,
          transcription: segments,
          isSincronizada: true,
          isReadyKaraoke: true,
          name: (() => {
            let n = karaoke.name;
            // Quitar "karaoke" al inicio (case insensitive)
            n = n.replace(/^karaoke\s+/i, "");
            // Quitar guion inicial y espacio (formato: "-Canciín -Artista")
            n = n.replace(/^-+\s*/, "");
            // Si despuús de quitar el inicio solo queda vac�o, nombre completo
            if (!n.trim()) return karaoke.name.trim();
            // Quitar "karaoke" al final (palabra suelta o entre corchetes)
            n = n.replace(/\s+karaoke$/i, "");
            // BUG-G: `$` es fin de cadena; antes estaba escapado (`\$`) y no limpiaba nada.
            n = n.replace(/\[?\s*KARAOKE\]?$/i, "");
            // Limpiar posibles separadores sobrantes al final
            n = n.replace(/\s+[^\w\s]\s*$/, "");
            return n.trim();
          })()
        });

        actualizados++;
      } catch (err) {
        fallidos++;
        detalles.push(`${karaoke.name}: ${err.message}`);
        console.warn(`🎤š❌ No se pudo reprocesar "${karaoke.name}":`, err);
      }
    }

    const resumen =
      `Reproceso terminado.\n\n` +
      `⏳… Actualizados: ${actualizados}\n` +
      `�š�️ Omitidos: ${omitidos}\n` +
      `❌ Fallidos: ${fallidos}` +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\n� y ${detalles.length - 8} m�s (ver consola)` : ""}`
        : "");

    console.log("�ŸŽ❌Reproceso de karaokes:", { actualizados, omitidos, fallidos, detalles });
    setReprocessStatus(`❌… ${actualizados} actualizados � �š�️ ${omitidos} omitidos � ❌ ${fallidos} fallidos`);

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    toast(
      actualizados ? `⏳… ${actualizados} karaokes reprocesados` : "⏳⚠️️ No se actualiz� ningún karaoke",
      actualizados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (err) {
      console.warn("No se pudo refrescar la biblioteca tras el reproceso:", err);
    }
  } catch (err) {
    console.error("❌ Error en el reproceso de karaokes:", err);
    setReprocessStatus(`❌ Error: ${err.message}`);
    toast(`❌ No se pudo reprocesar: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  }
}

// Restaura un JSON descargado por "Reprocesar karaokes existentes". Sirve para
// deshacer el lote completo si alguna coincidencia de voz fue incorrecta.
export async function restaurarBackupKaraokes(file) {
  if (!file) return;

  // A1: no restaurar un backup encima de un finishTapSync en vuelo (mismo
  // snapshot desactualizado que en reprocesar/convertir/auditar).
  if (finishTapEnCurso) {
    toast("⏳Se están aplicando TAPS; espera a que terminen antes de restaurar.", "warn");
    return;
  }
  if (reprocesandoKaraokes) {
    toast("⏳Espera a que termine otra operación masiva antes de restaurar una copia.", "warn");
    return;
  }

  // MEJORA-3: candado compartido con las dem�s operaciones masivas.
  reprocesandoKaraokes = true;
  try {
    const texto = await file.text();
    const data = JSON.parse(texto);
    const karaokes = Array.isArray(data?.karaokes) ? data.karaokes : [];

    if (!karaokes.length) {
      toast("🎤š⚠️️ El archivo no contiene karaokes para restaurar.", "warn");
      return;
    }

    const ok = await confirmDialog(
      `Se restaurar�n ${karaokes.length} karaokes desde la copia de seguridad.\n\n` +
      `Esto sobrescribe las notas y tiempos actuales de esos karaokes.\n\n` +
      `�Continuar?`,
      { okText: "S�, restaurar", cancelText: "Cancelar", danger: true }
    );

    if (!ok) return;

    let restaurados = 0;
    let fallidos = 0;

    for (const k of karaokes) {
      if (!k?.id) {
        fallidos++;
        continue;
      }

      try {
        const cambios = {
          lyrics: lyricsComoArray(k.lyrics),
          transcription: lyricsComoArray(k.transcription || k.lyrics)
        };

        if (typeof k.isSincronizada === "boolean") cambios.isSincronizada = k.isSincronizada;
        if (typeof k.isReadyKaraoke === "boolean") cambios.isReadyKaraoke = k.isReadyKaraoke;
        if (k.tapModeStyle) cambios.tapModeStyle = k.tapModeStyle;
        // B8: el backup incluye `name` (A5) y el reproceso renombra los
        // karaokes; sin restaurarlo, "deshacer el lote completo" no devolv�a
        // los nombres originales.
        if (typeof k.name === "string" && k.name.trim()) cambios.name = k.name;

        await updateLibraryItemsFromSupabase(k.id, cambios);
        restaurados++;
      } catch (err) {
        fallidos++;
        console.warn(`❌❌ No se pudo restaurar el karaoke "${k.name || k.id}":`, err);
      }
    }

    toast(
      `❌… ${restaurados} karaokes restaurados${fallidos ? ` � ❌ ${fallidos} fallidos` : ""}`,
      restaurados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (err) {
      console.warn("No se pudo refrescar la biblioteca tras restaurar:", err);
    }
  } catch (err) {
    console.error("❌ Error restaurando la copia de seguridad:", err);
    toast(`❌ No se pudo restaurar: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
  }
}

// ==========================================
// ⏱️ MOTOR TAP-SYNC EN TIEMPO REAL (Usa TapSyncManager para gestiín de estado)
// ==========================================


export async function startTapSync() {
  // A2: no iniciar una sesiín nueva mientras corre un finishTapSync. El
  // aplicado en vuelo llama limpiarTapSyncSessionStorage() al final (y ahora
  // tambiím con guard de token): empezar aquú dejaba los taps nuevos listos
  // para ser borrados por ese finish, o peor, el finish guardaba en Supabase
  // los taps de DOS sesiones mezcladas.
  if (finishTapEnCurso) {
    toast("⏳Ya se están aplicando los TAPS; espera a que termine antes de iniciar otra sesión.", "warn", 6000);
    return;
  }
  // P17: TapSyncManager es la �nica fuente de verdad del estado tap-sync.
  const lyricsText = $("lyricsText");
  const text = $("text");
  const voicePlayer = $("selectedVoicePlayer");
  const trackPlayer = $("player");
  const methodSelect = $("tapSyncMethodSelect");
  const modoSeleccionado = methodSelect ? methodSelect.value : "linea";
  const sourceSelect = $("tapSyncSourceSelect");
  const fuenteSeleccionada = sourceSelect ? sourceSelect.value : "auto";
  const activePlayer = (voicePlayer && voicePlayer.src) ? voicePlayer : trackPlayer;
  let textoActivo = (lyricsText && lyricsText.value.trim()) ? lyricsText.value.trim() : (text ? text.value.trim() : "");

  // Fallback: si el �rea de texto está vac�a, reconstruir desde las l�neas
  // de la sesiín de taps (tapSyncLines) en vez de textSegments, para no
  // depender de segmentos de karaoke ya generados (M-T3 / O-T5).
  if (!textoActivo && Array.isArray(tapSyncManager.tapSyncLines) && tapSyncManager.tapSyncLines.length > 0) {
    textoActivo = tapSyncManager.tapSyncLines.join("\n");
    if (lyricsText) lyricsText.value = textoActivo;
  }

  if (!textoActivo) {
    toast("📝⏳ Primero escribe, carga o corrige la letra en el área de texto.", "warn");
    return;
  }
  if (!activePlayer || !activePlayer.src) {
    toast("🔊š⏳ Primero carga un audio (Pista o Voz) en el Estudio para hacer los Taps.", "warn");
    return;
  }

  // E7: fuente de audio elegida por el usuario (Auto / Voz / Pista).
  let playerTaps = activePlayer;
  if (fuenteSeleccionada === "voz") {
    const vozPlayer = $("selectedVoicePlayer");
    if (!vozPlayer || !vozPlayer.src) {
      toast("🎤š✅ Selecciona una voz cargada en el Estudio antes de sincronizar con voz.", "warn");
      return;
    }
    playerTaps = vozPlayer;
  } else if (fuenteSeleccionada === "pista") {
    const track = $("player");
    if (!track || !track.src) {
      toast("🔊š✅ Selecciona una pista cargada en el Estudio antes de sincronizar con pista.", "warn");
      return;
    }
    playerTaps = track;
  }
  // B9: guardar la fuente RESUELTA (nunca "auto"): los avisos de desalineaciín
  // y la decisiín de trimLineSilence en finishTapSync solo act�an para "pista".
  const fuenteResuelta = (playerTaps === $("selectedVoicePlayer")) ? "voz" : "pista";

  // FIX #8 / E3: cada intento parte de la sesiín guardada (si la hay) o de
  // cero; nunca arrastra progreso fantasma de la sesiín anterior.
  let restaurado = tapSyncManager.loadFromStorage();
  if (restaurado) {
    console.log(
      `✅’✅[estudio.js] Sesiín de tap-sync restaurada: ${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length} taps recuperados.`
    );
    // E3: el toast de "recuperada" se muestra M�S ABAJO, solo si la sesiín
    // restaurada sobrevive la validaciín contra el texto actual.
  }

  const statusSync = $("tapSyncStatus");
  if (statusSync) {
    statusSync.textContent = fuenteSeleccionada === "auto"
      ? "⏳Sincronizando con fuente automática✅✅"
      : `⏳Sincronizando con fuente: ${fuenteSeleccionada === "voz" ? "Voz" : "Pista"}✅⚠️`;
  }

  if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "none";
  if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "inline-block";
  if ($("tapSyncActive")) $("tapSyncActive").style.display = "block";
  if ($("tapSyncResult")) $("tapSyncResult").style.display = "none";

  // L�neas/palabras de ESTA sesiín seg�n el texto capturado.
  const lineasCalculadas = modoSeleccionado === "linea"
    ? textoActivo.split(/\r\n|\r|\n/).map(line => line.trim()).filter(line => line.length > 0)
    : textoActivo.split(/\s+/).map(palabra => palabra.trim()).filter(palabra => palabra.length > 0);

  // E3: validar la sesiín restaurada contra el texto ACTUAL. Si las l�neas
  // guardadas no coinciden (la letra cambi�), descartarla y empezar de cero.
  if (restaurado) {
    const guardadas = tapSyncManager.tapSyncLines;
    const coincide = Array.isArray(guardadas) &&
      guardadas.length === lineasCalculadas.length &&
      guardadas.every((l, i) => l === lineasCalculadas[i]);
    if (!coincide) {
      console.warn("�Ÿ’⚠️ La sesiín de taps restaurada no coincide con el texto actual: se descarta.");
      // clearStorage() limpia localStorage/estado y avanza el token (monot�nico).
      tapSyncManager.clearStorage();
      restaurado = false;
    }
  }

  // Token de sesiín: +1 en cada arranque para que cualquier continuaciín
  // obsoleta (await de carga/play) no pise esta sesiín.
  tapSyncManager.tapSyncSession = Number.isFinite(tapSyncManager.tapSyncSession)
    ? tapSyncManager.tapSyncSession
    : 0;
  const session = ++tapSyncManager.tapSyncSession;

  tapSyncManager.tapSyncMode = true;
  tapSyncManager.tapSyncModeType = modoSeleccionado;
  tapSyncManager.tapSyncSource = fuenteResuelta;
  // Capturar el texto EXACTO de esta sesiín: en modo palabra la base de
  // palabras sale de aquú aunque el textarea se edite a mitad de sesiín.
  tapSyncManager.tapSyncText = textoActivo;
  // BUG-D: asignar las l�neas reciín calculadas (clearStorage() las deja en []).
  tapSyncManager.tapSyncLines = lineasCalculadas;

  if (!restaurado) {
    // Nueva sesiín (o restaurada descartada): resetear los taps.
    tapSyncManager.tapSyncTimestamps = [];
    tapSyncManager.tapSyncCurrentIndex = 0;
    tapSyncManager.tapSyncParts = [];
    tapSyncManager.currentTapPart = "P1";
  }
  // P17: persistir el estado inicial de la sesiín (modo, l�neas, texto, token).
  tapSyncManager.saveToStorage();

  // M7: repintar los botones de parte DESPU🎤‰S de los resets (arriba se pone
  // currentTapPart = "P1" cuando la sesiín restaurada se descarta).
  updateTapPartButtonsUI();

  if (lineasCalculadas.length === 0) {
    tapSyncManager.tapSyncMode = false;
    tapSyncManager.saveToStorage();
    toast("💾š⚠️️ No hay elementos de texto válidos para sincronizar.", "warn");
    restoreTapSyncButtons();
    return;
  }

  // Sesiín restaurada ya COMPLETA (p.ej. tras un fallo al aplicar TAPS): no
  // hace falta reproducir audio ni pedir m�s taps. Se muestra el panel de
  // resultado para reintentar el guardado sin borrar nada.
  if (restaurado && tapSyncManager.tapSyncTimestamps.length >= lineasCalculadas.length) {
    tapSyncManager.tapSyncMode = false;
    tapSyncManager.saveToStorage();
    updateTapSyncDisplay();
    updateTapSyncEditPanel();
    document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
    if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";
    if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
    if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
    if ($("tapSyncResult")) $("tapSyncResult").style.display = "block";
    toast(
      `📝Ÿ’✅Sesiín de taps completa recuperada (${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length}). Pulsa "Aplicar TAPS" para guardar o "Empezar de cero" para rehacerla.`,
      "info",
      6000
    );
    return;
  }

  if (restaurado) {
    // Sesiín conservada a medias: avisar al usuario de cuúntos taps trae.
    toast(
      `📝Ÿ’📝 Sesiín de taps recuperada (${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length}). Continña desde el �ltimo tap o pulsa "Empezar de cero".`,
      "info",
      5000
    );
  }

  updateTapSyncDisplay();
  updateTapSyncEditPanel();
  // Al reanudar una sesiín parcial, seguir desde el �ltimo tap (no desde 0:
  // recordTap rechaza cualquier tap anterior al �ltimo por el guard de 0.05 s).
  // M6: el seek se aplica DESPU💾‰S de load()/canplay (m�s abajo): load() resetea
  // currentTime a 0 y el seek anterior a la espera se perd�a.
  const timestampsRestaurados = tapSyncManager.tapSyncTimestamps;
  const ultimoTapRestaurado = (restaurado && timestampsRestaurados.length)
    ? Number(timestampsRestaurados[timestampsRestaurados.length - 1])
    : 0;

  console.log('⏳Esperando a que el audio cargue en segundo plano...');

  try {
    await new Promise((resolve, reject) => {
      if (playerTaps.readyState >= 3) {
        window.activeTapPlayer = playerTaps;
        resolve();
        return;
      }

      const PASO_MS = 60000;
      const TOPE_MS = 300000; // 5 min
      let timeout = null;
      let esperaMs = 0;

      const limpiar = () => {
        if (timeout) { clearTimeout(timeout); timeout = null; }
        playerTaps.removeEventListener('canplay', onCanPlay);
        playerTaps.removeEventListener('error', onError);
      };

      function onCanPlay() {
        limpiar();
        // H1: si esta sesiín fue reemplazada mientras cargaba, no tocar el
        // player global (puede pertenecer a la sesiín m�s nueva).
        if (session === tapSyncManager.tapSyncSession) window.activeTapPlayer = playerTaps;
        resolve();
      }

      function onError() {
        limpiar();
        const mediaError = playerTaps.error;
        reject(new Error('Audio error: ' + (mediaError ? getMediaErrorDesc(mediaError.code) : "Desconocido")));
      }

      // B7: avisos escalonados (60 s → aviso, 5 min → aborto) y listeners
      // retirados al salir (antes quedaban huervanos en cada reintento).
      const armar = () => {
        timeout = setTimeout(() => {
          timeout = null;
          esperaMs += PASO_MS;
          if (esperaMs >= TOPE_MS) {
            limpiar();
            reject(new Error(`Audio load timeout (${TOPE_MS / 1000} s)`));
            return;
          }
          toast(`⏳El audio tarda mas de ${esperaMs / 1000} s en cargar; sigo esperando...`, "warn", 6000);
          armar();
        }, PASO_MS);
      };

      playerTaps.addEventListener('canplay', onCanPlay, { once: true });
      playerTaps.addEventListener('error', onError, { once: true });
      armar();
      playerTaps.load();
    });

    // H1: una sesiín m�s nueva manda: no tocar su UI ni su audio.
    if (session !== tapSyncManager.tapSyncSession) return;
    // Si se cancel� durante la espera, no hacer play ni enganchar teclado.
    // Se restauran los botones para no dejar la UI trabada.
    if (!tapSyncManager.tapSyncMode) {
      restoreTapSyncButtons();
      return;
    }

    // M6: seek al �ltimo tap restaurado, ya con el audio cargado (load() arriba
    // lo habr�a pisado). Si el seek falla, se arranca desde 0 igual que antes.
    const seekA = Number.isFinite(ultimoTapRestaurado) && ultimoTapRestaurado > 0
      ? ultimoTapRestaurado
      : 0;
    if (seekA > 0) {
      try { playerTaps.currentTime = seekA; } catch (seekErr) {}
    }

    await playerTaps.play();
  } catch (e) {
    // H1: solo abortar si esta sesiín sigue siendo la vigente. Un error
    // tardúo (timeout de 60 s o error del player viejo) no debe matar la
    // sesiín nueva que ya está en marcha.
    if (session === tapSyncManager.tapSyncSession) {
      tapSyncManager.tapSyncMode = false;
      // Persistir el cierre: sin esto, recargar o volver al tab dejaba el
      // Manager en modo activo y reattachTapKeys re-enganchaba el teclado.
      tapSyncManager.saveToStorage();
      toast('❌ No se pudo reproducir el audio de taps: ' + e.message, "error");
      restoreTapSyncButtons();
    }
    return;
  }

  if (session !== tapSyncManager.tapSyncSession) return;
  if (!tapSyncManager.tapSyncMode) {
    restoreTapSyncButtons();
    return;
  }

  // E6: si el usuario cambií de pestaña durante la espera (await de carga/play),
  // NO enganchar el teclado globalmente: Space/1/2/3 se capturar�an en otra
  // vista. La sesiín queda activa y reattachTapKeys() la reengancha al volver.
  const seccionEstudio = document.getElementById("estudio");
  if (!seccionEstudio || !seccionEstudio.classList.contains("active")) {
    try { playerTaps.pause(); } catch (e) {}
    restoreTapSyncButtons();
    return;
  }

  document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
  document.addEventListener("keydown", handleTapSyncKeypress, { capture: true });
}

// Restaura los botones de tap-sync sin borrar el progreso (taps e �ndice).
function restoreTapSyncButtons() {
  if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";
  if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
  if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
  updateTapSyncEditPanel();
}

export function handleTapSyncKeypress(e) {
  if (!tapSyncManager.tapSyncMode) return;
  // M-T2: no registrar taps desde otra pestaña (evita timestamps en el tab equivocado).
  if (!document.getElementById("estudio")?.classList.contains("active")) return;

  const key = e.key;
  const code = e.code;
  const isEscape = code === "Escape" || key === "Escape";

  // No robar teclas mientras se escribe en campos de texto (el espacio en el
  // editor de letra registraba taps fantasmas). Escape siempre funciona.
  if (!isEscape) {
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (t && t.tagName === "BUTTON" && t.id !== "tapBeatBtn") return;
  }

  if (code === "Space" || key === " ") {
    e.preventDefault();
    recordTap();
    return;
  }

  // Deshacer �ltimo tap con Backspace o flecha izquierda
  if (key === "Backspace" || key === "ArrowLeft") {
    e.preventDefault();
    deshacerUltimoTap();
    return;
  }

  if (key === "1" || code === "Digit1" || code === "Numpad1") {
    e.preventDefault();
    setCurrentTapPart("P1");
    console.log("🎤ŸŽ🎤 Parte activa: P1");
    return;
  }

  if (key === "2" || code === "Digit2" || code === "Numpad2") {
    e.preventDefault();
    setCurrentTapPart("P2");
    console.log("🎤ŸŽ🎤 Parte activa: P2");
    return;
  }

  if (key === "3" || code === "Digit3" || code === "Numpad3") {
    e.preventDefault();
    setCurrentTapPart("DUO");
    console.log("🎤ŸŽ� Parte activa: D�šO");
    return;
  }

  if (isEscape) {
    e.preventDefault();
    cancelTapSync();
  }
}

export function cancelTapSync() {
  // P17: TapSyncManager es la �nica fuente de verdad (pausa audio, suelta
  // listener/player, limpia UI y almacenamiento, y avanza el token de sesiín).
  tapSyncManager.cancel();
  console.log("⏹️ Sesiín de marcaciín de taps cancelada.");
}

// Vuelve a la sesiín de taps en curso sin borrar el progreso (taps, �ndice,
// parte). Se usa al responder "No" en el confirm o cuando falta el currentId.
export function resumeTapSync() {
  tapSyncManager.resume();
  console.log("📝–📝️ Sesiín de taps reanudada sin perder el progreso.");
}

// "Reintentar con los taps guardados": NO borra nada.
// - Sesiín completa ❌’ vuelve a intentar aplicarla (p.ej. tras un fallo de red).
// - Sesiín parcial   ❌’ la reanuda desde el �ltimo tap.
// - Sin taps         📝†’ inicia una sesiín nueva.
export function retryTapSync() {
  const total = tapSyncManager.tapSyncLines.length;
  const hechos = tapSyncManager.tapSyncTimestamps.length;
  if (hechos > 0 && total > 0 && hechos >= total) {
    finishTapSync();
    return;
  }
  if (hechos > 0 && total > 0) {
    resumeTapSync();
    return;
  }
  startTapSync();
}

// "Empezar de cero": conserva la letra y el audio, borra SOLO los taps y
// arranca una sesiín limpia (antes "Volver a intentar" llamaba a cancel() y
// borraba el progreso, haciendo imposible reintentar un fallo al aplicar).
export function resetTapSync() {
  limpiarTapSyncSessionStorage();
  startTapSync();
}

// Re-engancha el teclado tras volver al tab (el cleanup lo suelta sin
// cancelar la sesiín). No-op si no hay taps en curso. Tambiín reanuda el
// audio: el cleanup lo pausa y sin esto los taps graban el tiempo detenido.
export function reattachTapKeys() {
  // P17: el listener `storage` se suelta en destroyEstudio(); re-engancharlo
  // al volver a la pestaña (initEstudio solo corre una vez).
  attachTapSyncStorageListener();
  tapSyncManager.reattach();
}

export function setCurrentTapPart(part) {
  if (part !== "P1" && part !== "P2" && part !== "DUO") return;
  tapSyncManager.currentTapPart = part;
  tapSyncManager.saveToStorage();
  updateTapPartButtonsUI();
  // Al pulsar P1/P2/D�o con el rat�n el foco quedaba en ese <button> y
  // handleTapSyncKeypress ignora el teclado cuando el target es un BUTTON
  // (salvo tapBeatBtn): la barra espaciadora dejaba de hacer tap. Soltar el
  // foco devuelve el teclado a document para que Space/1/2/3 sigan funcionando.
  const activo = document.activeElement;
  if (activo && activo.tagName === "BUTTON" && activo.id !== "tapBeatBtn") {
    try { activo.blur(); } catch (e) {}
  }
}

function updateTapPartButtonsUI() {
  const btnP1 = $("tapPartP1Btn");
  const btnP2 = $("tapPartP2Btn");
  const btnDuo = $("tapPartDuoBtn");
  const parteActiva = tapSyncManager.currentTapPart;
  if (btnP1) btnP1.classList.toggle("active", parteActiva === "P1");
  if (btnP2) btnP2.classList.toggle("active", parteActiva === "P2");
  if (btnDuo) btnDuo.classList.toggle("active", parteActiva === "DUO");
}

export function recordTap() {
  // P17: el Manager valida, registra, actualiza UI y persiste en localStorage.
  tapSyncManager.recordTap();
}

function updateTapSyncDisplay() {
  tapSyncManager.updateTapSyncDisplay();
}

export function toggleAutoScrollEstudio() {
  const current = tapSyncManager.autoScrollEnabled !== undefined ? tapSyncManager.autoScrollEnabled : true;
  return tapSyncManager.setAutoScroll(!current);
}

// Puerta anti doble-clic: el aplicado tarda (red + pitch) y un segundo clic
// duplicaba guardados. Mientras está en curso se ignora y el bot�n se ve
// oscuro/deshabilitado hasta terminar.
// M9: refresca el monitor del pentagrama SOLO si el karaoke procesado es el
// que está cargado en la vista de Karaoke. Sin esta guarda, las operaciones
// masivas dejaban textSegments con la letra del �ltimo karaoke del lote y el
// teleprompter/barras se sincronizaban contra el audio de otra canciín.
function refrescarMonitorSiCargado(karaokeId, segmentos) {
  if (typeof renderKaraokeLyrics !== "function") return;
  if (!Array.isArray(segmentos) || !segmentos.length) return;
  const track = document.getElementById("karaokeTrack");
  const loadedId = track?.dataset?.loadedId;
  if (!loadedId || String(loadedId) !== String(karaokeId)) return;
  try {
    renderKaraokeLyrics(segmentos);
  } catch (renderErr) {
    console.warn("🎤š❌ No se pudo refrescar el monitor de karaoke:", renderErr);
  }
}

let finishTapEnCurso = false;
let finishTapSeq = 0;
// AudioContext compartido para decodeAudioBlobToMono, evitando crear y destruir
// uno por llamada (evita agotar el límite de contextos del navegador en
// conversión masiva de karaokes). Se crea perezosamente y se cierra al destruir
// el módulo Estudio.
let sharedDecodeAudioCtx = null;
function getSharedDecodeAudioCtx() {
  if (!sharedDecodeAudioCtx) {
    const CtxCtor = window.AudioContext || window.webkitAudioContext;
    sharedDecodeAudioCtx = new CtxCtor();
    if (sharedDecodeAudioCtx.state === "suspended") {
      sharedDecodeAudioCtx.resume().catch(() => {});
    }
  }
  return sharedDecodeAudioCtx;
}
function closeSharedDecodeAudioCtx() {
  if (sharedDecodeAudioCtx) {
    try { sharedDecodeAudioCtx.close().catch(() => {}); } catch (_) {}
    sharedDecodeAudioCtx = null;
  }
}

function setBotonesAplicarTaps(trabajando) {
  const aplicar = $("applyTapSyncBtn");
  if (aplicar) {
    if (trabajando) {
      if (!aplicar.dataset.textoOriginal) aplicar.dataset.textoOriginal = aplicar.textContent;
      aplicar.disabled = true;
      aplicar.textContent = "⏳Aplicando TAPS... no cierres ni repitas el clic";
    } else {
      aplicar.disabled = false;
      if (aplicar.dataset.textoOriginal) aplicar.textContent = aplicar.dataset.textoOriginal;
    }
  }
  const reintentar = $("redoTapSyncBtn");
  if (reintentar) reintentar.disabled = !!trabajando;
  // M8: "Empezar de cero" vive en #tapSyncResult (ya visible durante el
  // anñlisis largo); sin bloquearlo, un clic a mitad de finishTapSync creaba
  // una sesiín nueva que la limpieza del finish viejo borraba al terminar.
  const reset = $("resetTapSyncBtn");
  if (reset) reset.disabled = !!trabajando;
}

export async function finishTapSync() {
  if (finishTapEnCurso) {
    console.log("⏳Aplicado de TAPS ya en curso, se ignora el clic repetido.");
    return;
  }
  finishTapEnCurso = true;
  const myFinishSeq = ++finishTapSeq;

  // C3: congelar modo/fuente de la SESIÓN actual ANTES del primer await.
  // Tras los awaits (Supabase/confirm), tapSyncManager puede haber cambiado:
  // grabar tapModeStyle/tapSource con los valores de otra sesión corrompía
  // los metadatos del karaoke guardado.
  const modoTapCapturado = tapSyncManager.tapSyncModeType;
  const fuenteTaps = tapSyncManager.tapSyncSource || "auto";

  // B11: no aplicar taps mientras corre una operación masiva (reprocesar /
  // restaurar / convertir / auditor�a). Esas operaciones hacen UPDATE con el
  // snapshot leédo al inicio y sobrescribir�an los taps reciín guardados.
  if (reprocesandoKaraokes) {
    finishTapEnCurso = false;
    toast("⏳Hay una operación masiva en curso (reprocesar/auditar): espera a que termine antes de aplicar los TAPS.", "warn", 6000);
    return;
  }

  // VALIDACI📝“N CENTRALIZADA usando TapSyncManager (�nica fuente de verdad).
  const valido = tapSyncManager.validateState();

  const totalElementos = tapSyncManager.tapSyncLines.length;
  const tapsHechos = tapSyncManager.tapSyncTimestamps.length;

  if (!valido) {
    finishTapEnCurso = false;
    if (tapsHechos === 0) {
      toast("📝š⚠️️ No hay taps registrados. Pulsa Iniciar Sincronización y marca al menos el primer elemento.", "warn", 5000);
    } else if (totalElementos === 0) {
      toast("⚠️ No hay elementos de texto para sincronizar. Vuelve a iniciar la sincronización.", "warn", 5000);
    } else {
      const tipoUnidad = tapSyncManager.tapSyncModeType === "palabra" ? "palabras" : "líneas";
      toast(`📝✅ Sincronización incompleta: ${tapsHechos}/${totalElementos} ${tipoUnidad}. Pulsa "Reintentar con los taps guardados" para continuar o "Empezar de cero".`, "warn", 7000);
    }
    return;
  }

  // finish() marca tapSyncMode=false, persiste en localStorage y limpia la UI.
  const finishResult = tapSyncManager.finish();

  if (finishResult === false) {
    finishTapEnCurso = false;
    return;
  }

  const activePlayer = window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
  if (activePlayer) {
    try { activePlayer.pause(); } catch (e) {}
  }

  document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });

  if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
  if ($("tapSyncResult")) $("tapSyncResult").style.display = "block";
  if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
  if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";

  const currentId = selectedVoiceId || selectedTextId;
  if (!currentId) {
    // Flujo válido (letra pegada + pista, sin exportar desde Biblioteca):
    // antes mor�a en silencio. Avisar quú falta sin borrar los taps.
    const statusId = selectedVoiceId ? "selectedVoiceStatus" : "selectedTextStatus";
    const status = $(statusId);
    if (status) status.textContent = "Estado: ✅ guarda la letra/voz en Biblioteca y vuelve a cargar para sincronizar.";
    toast("✅✅ Para terminar la sincronización, la voz o la letra deben venir de la Biblioteca (cárgalas en el Estudio y repite los taps). Tus taps se conservan.", "warn");
    finishTapEnCurso = false;
    resumeTapSync();
    return;
  }

  // Validaciones listas: empieza el trabajo largo (red + pitch). Se oscurece
  // e inhabilita el bot�n hasta terminar para evitar clics repetidos.
  setBotonesAplicarTaps(true);

  const statusId = selectedVoiceId ? "selectedVoiceStatus" : "selectedTextStatus";
  const status = $(statusId);
  if (status) {
    status.textContent = "Estado: sincronizando tiempos y analizando pitch... ⏳";
  }

  const audioDuration = activePlayer && Number.isFinite(activePlayer.duration) && activePlayer.duration > 0
    ? activePlayer.duration
    : 0;
  // Intervalo medio entre taps (antes hab�a dos ramas id�nticas muertas).
  const tapsRegistrados = tapSyncManager.tapSyncTimestamps;
  const avgInterval = tapsRegistrados.length >= 2
    ? (tapsRegistrados[tapsRegistrados.length - 1] - tapsRegistrados[0]) / (tapsRegistrados.length - 1)
    : (audioDuration || 3.0);

  try {
    const item = await getLibraryItemsByIdFromSupabase(currentId);
    if (myFinishSeq !== finishTapSeq) return;
    if (!item) throw new Error("No se pudo obtener el elemento de la biblioteca remota");

    const isWordMode = (tapSyncManager.tapSyncModeType === "palabra");
    let wordIdCounter = 0;

    // La PISTA es el audio del karaoke y su identidad estable (sourceTrackId).
    // Se resuelve ANTES del anñlisis de pitch para fallar r�pido si falta:
    // antes se analizaba toda la voz y al final, sin pista, fileUrlFinal caáa a
    // item.file_url (el audio de la VOZ) y la fila karaoke apuntaba a la voz.
    const trackItem = studioTrackId
      ? await getLibraryItemsByIdFromSupabase(studioTrackId)
      : null;
    const pistaFuente = trackItem || (item.type === "pista" ? item : null);
    const sourceTrackId = pistaFuente?.id || null;
    const fileUrlFinal = pistaFuente?.file_url || pistaFuente?.audioUrl || null;
    const filePathFinal = pistaFuente?.file_path || null;

    if (!pistaFuente || !fileUrlFinal) {
      if (status) status.textContent = "Estado: ⏳ falta cargar la PISTA desde la Biblioteca.";
      toast("⏳⏳ Para crear el karaoke necesitas una PISTA cargada desde la Biblioteca: el audio del karaoke es la pista, nunca la voz. Tus taps se conservan.", "warn", 8000);
      return;
    }

    // En modo l�nea la base son EXACTAMENTE las l�neas que se tapsearon
    // (tapSyncLines). En modo palabra la base es el texto CAPTURADO al iniciar
    // la sesiín (tapSyncText), no el textarea actual: si la letra se edita a
    // mitad de sesiín los taps y las palabras ya no se desalinean.
    const textoEditorActual = (($("lyricsText")?.value || "").trim()
      ? $("lyricsText").value
      : ($("text")?.value || "")).trim();
    const textoBasePalabras = isWordMode
      ? ((typeof tapSyncManager.tapSyncText === "string" && tapSyncManager.tapSyncText.trim())
          ? tapSyncManager.tapSyncText
          : textoEditorActual)
      : "";
    if (isWordMode && textoBasePalabras.trim() !== textoEditorActual) {
      console.log("📝„⚠️️ Modo palabra: se usa el texto capturado al iniciar los taps (el editor cambií durante la sesiín).");
    }
    const baseWords = isWordMode
      ? segmentarTextoPlano(textoBasePalabras)
      : tapSyncManager.tapSyncLines.flatMap((lineText, lineIndex) =>
          lineText.split(/\s+/).filter(Boolean).map((txt) => ({
            id: ++wordIdCounter,
            text: txt,
            word: txt,
            renglon: lineIndex + 1,
            parte: tapSyncManager.tapSyncParts[lineIndex] || "P1"
          }))
        );

    if (!baseWords.length) {
      throw new Error("No hay palabras base para sincronizar.");
    }

    let timedWords = [];
    // isWordMode ya se calcul� arriba (se usa para elegir baseWords).

    if (isWordMode) {
      const timestampsTaps = tapSyncManager.tapSyncTimestamps;
      const partsTaps = tapSyncManager.tapSyncParts;
      timedWords = baseWords.map((word, index) => {
        const startTime = timestampsTaps[index] || 0;
        // El end de la palabra es el start de la siguiente tap (si existe),
        // o start + 0.5 s para la última. Así cada palabra respeta el ritmo
        // real entre taps en lugar de una duración fija de 0.3 s.
        const endTime = index + 1 < timestampsTaps.length
          ? Math.max(startTime + 0.05, timestampsTaps[index + 1])
          : startTime + 0.5;

        return {
          id: word.id || (index + 1),
          text: word.text || word.word || "",
          word: word.word || word.text || "",
          renglon: word.renglon || 1,
          parte: partsTaps[index] || word.parte || "P1",
          startTime,
          start: startTime,
          end: endTime
        };
      });
    } else {
      let globalWordIndex = 0;
      const lineasTap = tapSyncManager.tapSyncLines;
      const timestampsTaps = tapSyncManager.tapSyncTimestamps;
      const partsTaps = tapSyncManager.tapSyncParts;

      lineasTap.forEach((lineText, lineIndex) => {
        const startTimeLine = timestampsTaps[lineIndex] || 0;
        const nextTap = timestampsTaps[lineIndex + 1];
        const isLastLine = lineIndex >= lineasTap.length - 1;
        // La �ltima l�nea no tiene siguiente tap. Antes se comprim�a al
        // intervalo medio, as� que sus �ltimas palabras pod�an quedar antes de
        // donde realmente se cantaban. Usar la duraciín real del audio; el
        // recorte por voz (retimeLinesToVoicedSpan) quita luego el outro.
        const endTimeLine = Number.isFinite(nextTap)
          ? nextTap
          : (isLastLine && Number.isFinite(audioDuration) && audioDuration > startTimeLine
              ? audioDuration
              : startTimeLine + avgInterval);
        const parteLinea = partsTaps[lineIndex] || "P1";

        const wordsInRow = baseWords.filter(w => (w.renglon || 1) === (lineIndex + 1));

        const sourceWords = wordsInRow.length
          ? wordsInRow
          : lineText.split(/\s+/).filter(Boolean).map((txt) => ({
              id: ++globalWordIndex,
              text: txt,
              word: txt,
              renglon: lineIndex + 1,
              parte: parteLinea
            }));

        const estimated = estimateWordWindowsFromLine(sourceWords, startTimeLine, endTimeLine);

        estimated.forEach((w) => {
          timedWords.push({
            id: w.id || (++globalWordIndex),
            text: w.text || w.word || "",
            word: w.word || w.text || "",
            renglon: w.renglon || (lineIndex + 1),
            parte: parteLinea,
            startTime: w.startTime,
            start: w.start,
            end: w.end
          });
        });
      });
    }

    if (status) {
      status.textContent = "Estado: detectando notas por palabra desde la voz seleccionada... ⚠️";
    }

    // E3: fuente EXPL�CITA del anñlisis de pitch. Prioridad: la voz cargada
    // en Estudio. Si no hay voz, preguntar al usuario antes de continuar con la
    // nota por defecto (nunca usar silenciosamente la pista como fuente).
    // Si los taps se hicieron sobre la PISTA y hay voz, se pregunta de forma
    // expl�cita: si pista y voz no comparten timeline, las notas se desplazan.
    // (fuenteTaps se capturó al inicio de finishTapSync, antes del primer
    // await — C3: tras los awaits el estado de tapSyncManager puede haber
    // cambiado por otra sesión.)
    let audioSourceForPitch = selectedVoiceBlob;
    let analisisSobreVoz = !!selectedVoiceBlob;

    if (audioSourceForPitch && fuenteTaps === "pista") {
      const analizarVoz = await confirmDialog(
        "Los taps se hicieron sobre la PISTA y las notas se analizan desde la VOZ cargada.\n\nSi la voz y la pista no empiezan/terminan igual, las notas quedar�n desplazadas.\n\nñAnalizar la voz con estos tiempos? (No = nota por defecto Do4 / MIDI 60)",
        { okText: "S�, analizar la voz", cancelText: "No, nota por defecto" }
      );
      if (!analizarVoz) {
        audioSourceForPitch = null;
        analisisSobreVoz = false;
      }
    } else if (!audioSourceForPitch) {
      const continuarConDefecto = await confirmDialog(
        "�No hay una voz cargada en el Estudio? �Continuar la sincronización con la nota por defecto (Do4 / MIDI 60)?",
        { okText: "S�, continuar", cancelText: "Cancelar" }
      );
      if (!continuarConDefecto) {
        if (status) status.textContent = "Estado: sincronización cancelada: no hay voz para analizar.";
        return;
      }
      audioSourceForPitch = item.file_url || item.audioBlob || null;
      analisisSobreVoz = item.type === "voz";
    }

    // El recorte al tramo con voz real solo es válido si los taps y el audio
    // analizado comparten timeline; con taps sobre pista y anñlisis de voz se
    // desactivar�a (recortar�a usando la l�nea de tiempo equivocada).
    const fuentesDesalineadas = fuenteTaps === "pista" && analisisSobreVoz;
    const analyzedWords = await analyzePitchForTimedWords(audioSourceForPitch, timedWords, {
      // En modo l�nea los tiempos de palabra son estimados; recortarlos al
      // tramo con voz real mejora tanto las barras como la nota detectada.
      // En modo palabra cada tap ya marca el inicio exacto: no se toca.
      trimLineSilence: !isWordMode && !fuentesDesalineadas
    });

    const finalWords = analyzedWords.map((w, index) => ({
      id: w.id || (index + 1),
      text: w.text || w.word || "",
      word: w.word || w.text || "",
      renglon: w.renglon || 1,
      parte: w.parte || "P1",
      startTime: Number(w.startTime ?? w.start ?? 0),
      start: Number(w.start ?? w.startTime ?? 0),
      end: Number(w.end ?? ((w.start ?? w.startTime ?? 0) + 0.3)),
      midi: isFiniteMidi(w.midi) ? w.midi : null
    }));

    // 📁Ÿ”� Validaciín autom�tica de tiempos: negativos, orden, duraciín y solapamiento
    const validacion = validarYCorregirTiempos(finalWords) || { words: [], problemas: [] };
    const palabrasValidas = validacion.words;
    const problemasTiempo = validacion.problemas;

    let palabrasAGuardar = palabrasValidas;

    if (problemasTiempo && problemasTiempo.length > 0) {
      const resumenProblemas = problemasTiempo
        .slice(0, 10)
        .map((p) => `📝 ${p.palabra}: ${p.problema} 📝†’ ${p.sugerencia}`)
        .join("\n");
      const mas = problemasTiempo.length > 10 ? `\n� y ${problemasTiempo.length - 10} m�s` : "";

      const corregir = await confirmDialog(
        `�š📝️ Se detectaron ${problemasTiempo.length} problemas de tiempo en las palabras:\n\n${resumenProblemas}${mas}\n\nñAplicar correcciín autom�tica antes de guardar?`,
        { okText: "S�, corregir y guardar", cancelText: "Guardar sin corregir" }
      );

      if (!corregir) {
        palabrasAGuardar = finalWords; // usar originales sin corregir
      }
    }

    const karaokeSegments = groupWordsToKaraokeSegments(palabrasAGuardar);

    // B6: textSegments guarda SEGMENTOS (con .text/.renglon/.words), no una
    // lista plana de palabras: con la lista plana, el fallback de startTapSync
    // reescrib�a el textarea con una palabra por l�nea (en modo l�nea cada
    // palabra pasaba a ser un tap/segmento).
    // M-T3 / O-T5: no sobrescribir textSegments de ediciín con los segmentos
    // generados; los guarda aparte para no corromper el texto base de la sesiín.
    const karaokeSegmentsGenerados = karaokeSegments;

    // (pistaFuente / sourceTrackId / fileUrlFinal / filePathFinal ya se
    // resolvieron y validaron antes del anñlisis de pitch).

    // E2: crear un KARAOKE NUEVO (fila separada) reutilizando el audio de la
    // pista. Nunca convertimos ni sobrescribimos la fila original de pista/voz/
    // texto: eso destruúa la fuente original y mezclaba registros distintos.
    // El nombre NO lleva sufijo (el usuario no quiere la palabra "karaoke" en el
    // karaoke final); el tipo "karaoke" ya lo distingue en las listas.
    const karaokeNombre = (pistaFuente?.name || item.name || "Karaoke");
    // Para emparejar solo hacen falta identidad y audio, no letras completas.
    const allItems = await getLibraryListItemsFromSupabase();
    const karaokeExistente = buscarKaraokeExistenteParaPista(allItems, {
      sourceTrackId,
      pista: pistaFuente,
      name: karaokeNombre
    });

    // La identidad se guarda en metadata (jsonb): `library` no tiene columnas
    // voiceRef/sourceTrackId y enviarlas como claves sueltas hac�a fallar el
    // UPDATE ("column library.voiceRef does not exist").
    const metadataKaraoke = { ...metadataObjeto(karaokeExistente) };
    if (sourceTrackId) metadataKaraoke.sourceTrackId = sourceTrackId;
    if (selectedVoiceId) metadataKaraoke.voiceRef = selectedVoiceId;
    // Trazabilidad de la fuente usada para los taps (auto/voz/pista).
    metadataKaraoke.tapSource = fuenteTaps;

    const karaokePayload = {
      name: karaokeNombre,
      type: "karaoke",
      lyrics: karaokeSegments,
      transcription: karaokeSegments,
      isSincronizada: true,
      isReadyKaraoke: true,
      tapModeStyle: modoTapCapturado,
      file_url: fileUrlFinal,
      file_path: filePathFinal,
      metadata: metadataKaraoke
    };

    let idAplicado = null;
    // C3: el guard estaba DESPUÉS de estas escrituras (antes solo había uno
    // tras el UPDATE/INSERT): al salir del tab a mitad del análisis, la fila
    // del karaoke se escribía igual. Invalidar ANTES de tocar Supabase.
    if (myFinishSeq !== finishTapSeq) return;
    if (karaokeExistente) {
      await updateLibraryItemsFromSupabase(karaokeExistente.id, karaokePayload);
      idAplicado = karaokeExistente.id;
    } else {
      const filaNueva = await insertLibraryItemInSupabase({ ...karaokePayload, date: new Date().toISOString() });
      idAplicado = filaNueva?.id ?? null;
    }
    if (myFinishSeq !== finishTapSeq) return;

    // M1/M9: refrescar el monitor de karaoke para que las barras se vean
    // inmediatamente tras aplicar los TAPS (sin tener que recargar el tema),
    // pero SOLO si el karaoke aplicado es el que está cargado en Karaoke.
    // Se envuelve en try/catch para que un error de dibujo no rompa el flujo
    // de guardado (toast de �xito, renderLibrary, limpieza de sesiín, etc.).
    if (idAplicado != null) {
      refrescarMonitorSiCargado(idAplicado, karaokeSegments);
    }

    if (status) {
      status.textContent = "Estado: 📝Karaoke generado con tiempos y notas automáticas! ⚠️";
    }

    console.log("🎤œ… Karaoke generado con pitch automático por palabra.", {
      totalWords: finalWords.length,
      totalSegments: karaokeSegments.length,
      // M/C3: el valor congelado al inicio (tras los awaits, tapSyncManager
      // pudo cambiar de sesión).
      mode: modoTapCapturado,
      actualizado: !!karaokeExistente,
      sourceTrackId
    });

    if (myFinishSeq !== finishTapSeq) return;
    await renderLibrary("todos");

    toast("⚠️ Sincronización completada!\n\nSe guardaron los tiempos y las notas automáticas por palabra.", "ok");

    // E2: limpiar el storage SOLO en �xito. Antes iba en el finally y un fallo
    // transitorio de red borraba los taps, haciendo imposible reintentar.
    // C3: tras el await de renderLibrary el token pudo cambiar (salir del tab
    // o un finish nuevo): borrar aquí destruiría taps de otra sesión.
    if (myFinishSeq !== finishTapSeq) return;
    limpiarTapSyncSessionStorage();

  } catch (error) {
    console.error("Error al finalizar sincronización:", error);
    if (status) status.textContent = "Estado: Error al guardar la sincronización";
    toast("❌ Error al aplicar taps y analizar pitch: " + error.message + "\n\nTus taps se conservan: pulsa \"Reintentar con los taps guardados\" o \"Empezar de cero\".", "error", 8000);
    // E2: en error se CONSERVAN los taps. Se persiste el estado actual (con
    // timestamps) para que sobreviva a una recarga; loadFromStorage() ya
    // restaura sesiones finalizadas. "Reintentar" ya NO llama a cancel().
    try {
      tapSyncManager.saveToStorage();
      updateTapSyncEditPanel();
    } catch (e) {}
  } finally {
    // M10: sin token, el finally de un finish VIEJO (invalidado por
    // destroyEstudio o por un finish nuevo) liberaba el candado
    // `finishTapEnCurso` y re-habilitaba los botones mientras el finish NUEVO
    // seguia trabajando: permitia doble ejecucion concurrente y dejaba la UI
    // mintiendo ("Aplicar" activo a mitad de un analisis).
    if (myFinishSeq === finishTapSeq) {
      finishTapEnCurso = false;
      setBotonesAplicarTaps(false);
    }
  }
}

// Devuelve el estado actual de la sesiín de tap-sync (�til para editar desde UI externa)
export function obtenerEstadoTap() {
  return tapSyncManager.getState();
}

// ==========================================
// �Ÿ�� B12 (2026-12-19): se eliminaron validateStateLegacy() y finishLegacy()
// (fallbacks inalcanzables: tapSyncManager es una constante de m�dulo con
// validateState() y finish()). Quedan solo las rutas del TapSyncManager.
// ==========================================

// Exponer globalmente para cloudflare-storage.js (script no-module)
window.segmentarTextoPlano = segmentarTextoPlano;
window.tapSyncManager = tapSyncManager;

/**
 * AUTO-CARGA EN ESTUDIO: refresca el selector correspondiente y 
 * carga el �tem reciín subido a la Biblioteca para usar sin buscarlo.
 * @param {string} type - "pista" | "voz" | "texto" / "letra"
 * @param {string} id - id del �tem reciín guardado
 */
export async function autoLoadSelectedInEstudio(type, id) {
  if (!id) return;

  const isText = ["texto", "texto_plano", "letra", "ultrastar_txt", "letras"].includes(type);

  try {
    if (type === "pista") {
      await loadTrackOptionsInStudio();
      const select = $("studioTrackSelect");
      if (select && hasOptionValue(select, id)) {
        select.value = String(id);
        await loadSelectedTrackFromLibraryStudio();
      }
    } else if (type === "voz") {
      await loadVoiceOptionsInStudio();
      const select = $("voiceLibrarySelect");
      if (select && hasOptionValue(select, id)) {
        select.value = String(id);
        await loadSelectedVoiceFromLibrary();
      }
    } else if (isText) {
      await loadTextOptionsInStudio();
      const select = $("textLibrarySelect");
      if (select && hasOptionValue(select, id)) {
        select.value = String(id);
        await loadSelectedTextFromLibrary();
      }
    }
  } catch (e) {
    console.warn("�š❌ No se pudo auto-cargar en Estudio:", e);
  }
}

function hasOptionValue(select, id) {
  for (const option of select.options) {
    if (String(option.value) === String(id)) return true;
  }
  return false;
}

/**
 * Convierte autom�ticamente karaokes existentes de "modo l�nea" a "modo palabra",
 * analizando la voz para detectar d�nde empieza cada palabra.
 * No requiere hacer taps manuales. Descarga un backup antes de modificar.
  * Opción "Re-analizar tiempos desde el audio" (forzarRms): ignora los tiempos guardados y re-deriva los límites de palabra por energía RMS aunque existan; la ventana de búsqueda se expande al rango real tap→tap (inicio de la línea siguiente o fin del audio). Si se continúa sin backup, pide confirmación extra.
 */
export async function convertirKaraokesLineaAPalabraExistentes(repetirTodos = false) {
  console.log("🎤ŸŽ✅[estudio.js] convertirKaraokesLineaAPalabraExistentes iniciado", { repetirTodos });
  // A1: esperar a que termine un finishTapSync en vuelo (su UPDATE posterior
  // pisaría los taps, o esta conversión escribiría sobre ellos).
  if (finishTapEnCurso) {
    toast("⏳Se están aplicando TAPS; espera a que terminen antes de convertir.", "warn");
    return;
  }
  // MEJORA-3: candado compartido con reprocesar/restaurar/auditar.
  if (reprocesandoKaraokes) {
    toast("⏳Ya hay otra operación masiva de karaokes en curso.", "warn");
    return;
  }
  reprocesandoKaraokes = true;
  const btn = $("convertirKaraokesLineaAPalabraBtn");
  const textoOriginal = btn?.textContent || "Convertir karaokes existentes";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Convirtiendo📁";
  }

  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("🎤„⚠️️ No hay karaokes guardados para convertir.", "info");
      return;
    }

    // Identificar los que están en modo l�nea (o sin modo definido)
    const enModoLinea = karaokes.filter((k) =>
      String(k.tapModeStyle || "").toLowerCase() === "linea" || !k.tapModeStyle
    );
    const yaPalabra = karaokes.length - enModoLinea.length;

    // Mostrar modal de selecciín: el usuario elige quú karaokes convertir.
    // Con "Repetir a todos" marcado (A7), el modal preselecciona TODOS.
    const seleccion = await seleccionarKaraokesParaConvertir(karaokes, repetirTodos);
    if (!seleccion) {
      // Usuario canceló
      if (btn) {
        btn.disabled = false;
        btn.textContent = textoOriginal;
      }
      return;
    }
    const karaokesAProcesar = seleccion.karaokes;
    // ForzarRms (modal de selección): re-derivar los tiempos por RMS aunque el
    // karaoke ya tenga tiempos guardados (recuperación de datos antiguos).
    const forzarRms = seleccion.forzarRms === true;

    const voces = (todos || []).filter((it) =>
      it && it.type === "voz" && (it.file_url || it.audioBlob)
    );

    const plan = karaokesAProcesar.map((karaoke) => ({
      karaoke,
      voz: encontrarVozParaKaraoke(karaoke, voces)
    }));

    const conVoz = plan.filter((p) => !!p.voz).length;
    const sinVoz = plan.length - conVoz;

    // --- Mostrar conteo visible al usuario antes de confirmar ---
    const statsEl = $("convertirKaraokesStats");
    const sinVozListEl = $("convertirKaraokesSinVozList");

    if (statsEl) {
      statsEl.innerHTML = `
        <strong>✅“Š Resumen:</strong><br>
        Total karaokes: ${karaokes.length}<br>
        ✅”„ En modo L�nea (a convertir): ${enModoLinea.length}<br>
        ✅… Ya en modo Palabra: ${yaPalabra}<br>
        📝ŸŽ🎤 Con voz emparejada: ${conVoz}<br>
        🎤š⚠️️ Sin voz emparejada: ${sinVoz}
      `;
    }

    // Listado de los que NO tienen voz emparejada
    const sinVozNombres = plan
      .filter((p) => !p.voz)
      .map((p) => p.karaoke.name || "Sin nombre");

    if (sinVozListEl) {
      if (sinVozNombres.length > 0) {
        sinVozListEl.style.display = "block";
        sinVozListEl.innerHTML =
          "<strong>✅⚠️️ Sin voz emparejada (se omitir�n a menos que uses audio del karaoke):</strong><br>" +
          // H4: escapar nombres ⚠️€” vienen de Supabase (BD compartida): XSS almacenado.
          sinVozNombres.map((n) => "⚠️€✅" + escapeHTML(n)).join("<br>");
      } else {
        sinVozListEl.style.display = "none";
        sinVozListEl.innerHTML = "";
      }
    }

    const mensajeRepetir = repetirTodos
      ? `⏳”„ ${karaokesAProcesar.length} karaokes se reprocesar�n (todos los que tienen letras).\n`
      : `⏳”„ ${enModoLinea.length} están en modo L�nea (o sin modo definido).\n`;

    const continuar = await confirmDialog(
      `Se encontraron ${karaokes.length} karaokes guardados.\n\n` +
      `${repetirTodos ? "Repitiendo proceso en todos los karaokes.\n\n" : ""}` +
      `${mensajeRepetir}` +
      `🎤œ… ${conVoz} tienen una voz emparejada para analizar.\n` +
      `🎤š❌ ${sinVoz} no tienen voz emparejada.\n` +
      `❌… Ya están en modo Palabra: ${yaPalabra}.\n\n` +
      (forzarRms ? "\n⚠️ MODO FORZAR RMS: los tiempos guardados serán SOBRESCRITOS con los detectados por energía en el audio.\n\n" : "") +
      `�Convertir los ${karaokesAProcesar.length} karaokes a modo Palabra?`,
      { okText: "S�, convertir", cancelText: "Cancelar" }
    );

    if (!continuar) {
      // Limpiar stats si se cancela
      if (statsEl) statsEl.innerHTML = "";
      if (sinVozListEl) { sinVozListEl.style.display = "none"; sinVozListEl.innerHTML = ""; }
      return;
    }

    let usarAudioKaraoke = false;
    if (sinVoz > 0) {
      usarAudioKaraoke = await confirmDialog(
        `Hay ${sinVoz} karaokes sin voz emparejada.\n\nñQuieres intentar tambiín con el audio del propio karaoke?`,
        { okText: "S�, intentar con audio del karaoke", cancelText: "No, omitirlos" }
      );
    }

    const aProcesar = plan.filter(({ karaoke, voz }) => {
      if (voz && (voz.file_url || voz.audioBlob)) return true;
      if (!usarAudioKaraoke) return false;
      return !!(karaoke.file_url || karaoke.audioBlob);
    });

    if (!aProcesar.length) {
      toast("⏳⚠️️ No hay karaokes procesables: falta fuente de audio.", "warn");
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de modificar
    const quiereBackup = await confirmDialog(
      "�Descargar copia de seguridad antes de modificar?",
      { okText: "S�, descargar backup", cancelText: "No, continuar sin backup" }
    );
    if (quiereBackup) {
      descargarBackupKaraokes(aProcesar.map((p) => p.karaoke));
    } else if (forzarRms) {
      // Backup de facto obligatorio al sobrescribir tiempos reales del audio:
      // exigir confirmación explícita para continuar sin copia de seguridad.
      const seguro = await confirmDialog(
        "⚠️ Vas a SOBRESCRIBIR los tiempos guardados de los karaokes seleccionados SIN copia de seguridad.\n\n¿Continuar de todos modos?",
        { okText: "Sí, continuar sin backup", cancelText: "Cancelar" }
      );
      if (!seguro) {
        if (statsEl) statsEl.innerHTML = "";
        if (sinVozListEl) { sinVozListEl.style.display = "none"; sinVozListEl.innerHTML = ""; }
        return;
      }
    }

    let actualizados = 0;
    let omitidos = plan.length - aProcesar.length;
    let fallidos = 0;
    const detalles = [];

    for (let i = 0; i < aProcesar.length; i++) {
      const { karaoke, voz } = aProcesar[i];
      const audioSource =
        voz?.file_url || voz?.audioBlob || karaoke.file_url || karaoke.audioBlob || null;
      const fuenteNombre = voz?.name ? `voz: ${voz.name}` : "audio del karaoke";

      setReprocessStatus(`⏳Ž⚠️ ${i + 1}/${aProcesar.length}: ${karaoke.name} (${fuenteNombre})⚠️€🎤`);

      try {
        const words = flattenKaraokeWords(karaoke.lyrics);
        if (!words.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: sin palabras`);
          continue;
        }

        // Validar tiempos de l�nea (no start=0 en m�s del 50 %)
        const sinTiempo = words.filter((w) => w.start === 0).length;
        if (sinTiempo > words.length * 0.5) {
          omitidos++;
          detalles.push(`${karaoke.name}: tiempos inválidos, requiere re-sincronizar`);
          continue;
        }

        // Decodificar audio a mono
        const { monoData, sampleRate } = await decodeAudioBlobToMono(audioSource);
        const audioDuration = monoData.length / sampleRate;

        // Agrupar palabras por rengl�n (cada rengl�n = una l�nea)
        const lineas = new Map();
        words.forEach((w) => {
          const renglon = w.renglon ?? 1;
          if (!lineas.has(renglon)) lineas.set(renglon, []);
          lineas.get(renglon).push(w);
        });

        const baseWords = [];
        let ordenGlobal = 1;

        for (const [renglonNum, palabrasLinea] of lineas.entries()) {
          palabrasLinea.sort(
            (a, b) => Number(a.start ?? a.startTime ?? 0) - Number(b.start ?? b.startTime ?? 0)
          );

          const startLine = Math.min(...palabrasLinea.map((w) => Number(w.start ?? w.startTime ?? 0)));
          const endLine = Math.max(...palabrasLinea.map((w) => Number(w.end ?? (w.start ?? w.startTime ?? 0))));
          if (!(endLine > startLine)) continue;

          const parte = palabrasLinea[0]?.parte || "P1";

          // ForzarRms: la ventana de búsqueda no debe quedar limitada por los
          // tiempos guardados (el estimador antiguo los comprimía a ~0.1 s por
          // palabra). Se expande al rango real tap→tap: inicio de la línea
          // siguiente (por número de renglón) o fin del audio para la última.
          let endLineBusqueda = endLine;
          if (forzarRms) {
            let nextStart = Infinity;
            for (const [otroRenglon, otrasPalabras] of lineas.entries()) {
              if (otroRenglon <= renglonNum) continue;
              for (const w of otrasPalabras) {
                const ws = Number(w.start ?? w.startTime);
                if (Number.isFinite(ws) && ws < nextStart) nextStart = ws;
              }
            }
            const candidato = Number.isFinite(nextStart)
              ? nextStart
              : (Number.isFinite(audioDuration) && audioDuration > startLine ? audioDuration : endLine);
            endLineBusqueda = Math.max(candidato, endLine, startLine + 0.3);
          }

          // Recortar al tramo realmente cantado
          const span = findLineVoicedSpan(monoData, sampleRate, startLine, endLineBusqueda);
          const spanStart = span ? span.start : startLine;
          const spanEnd = span ? span.end : endLineBusqueda;
          const spanDuration = spanEnd - spanStart;

          // Si las palabras del rengl�n ya tienen tiempos reales válidos,
          // respetarlos en lugar del anñlisis RMS (que los sobreescribe).
          // M10: con `some` bastaba UNA palabra v�lida para copiar en crudo el
          // rengl�n entero, incluidas las normalizadas a start=0/end⚠️‰ˆ0 (barra
          // fantasma en t=0 y orden alterado). Ahora exige TODAS válidas; si
          // falta alguna, el rengl�n cae al reparto RMS de abajo.
          // ForzarRms omite esta guarda: los tiempos guardados se re-derivan por RMS
          // aunque existan (recuperación de karaokes antiguos con tiempos
          // distorsionados por reglas ya eliminadas).
          const tieneTiemposReales = !forzarRms && palabrasLinea.length > 0 && palabrasLinea.every(
            (w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start && w.start > 0
          );
          if (tieneTiemposReales) {
            palabrasLinea.forEach((w) => {
              const s = Number(w.start);
              const e = Number(w.end);
              baseWords.push({
                id: ordenGlobal++,
                text: w.text || w.word || "",
                word: w.word || w.text || "",
                renglon: renglonNum,
                parte,
                start: s,
                end: e,
              });
            });
            continue;
          }

          if (spanDuration <= 0.1) {
            // Sin voz detectable: usar el rango real del renglón repartido en porciones iguales (sin mínimos ni gaps artificiales)
            // Sin start/end en las palabras: si se pasaran, estimateWordWindowsFromLine
            // las creería "con tiempos válidos" (todos idénticos) y las devolvería en
            // crudo; la validación posterior colapsaba el renglón en una primera
            // palabra que cubría todo el span más colas de 0.05 s. Sin esos campos,
            // la función reparte el rango en porciones iguales como se pretende aquí.
            const estimated = estimateWordWindowsFromLine(
              palabrasLinea.map((w) => ({ text: w.text || w.word || "", word: w.word || w.text || "" })),
              startLine,
              endLineBusqueda
            );
            estimated.forEach((w) => {
              baseWords.push({
                id: ordenGlobal++,
                text: w.text || w.word || "",
                word: w.word || w.text || "",
                renglon: renglonNum,
                parte,
                start: w.start,
                end: w.end
              });
            });
            continue;
          }

          const textosLinea = palabrasLinea.map((w) => w.text || w.word || "").filter(Boolean);
          if (textosLinea.length === 0) continue;

          // Detectar l�mites de palabra por energ�a (RMS)
          const startSample = Math.max(0, Math.floor(spanStart * sampleRate));
          const endSample = Math.min(monoData.length, Math.floor(spanEnd * sampleRate));
          const frameSize = 512; // ~11.6 ms a 44.1 kHz
          const hop = 256;

          const rmsFrames = [];
          for (let offset = startSample; offset + frameSize <= endSample; offset += hop) {
            let sum = 0;
            for (let j = 0; j < frameSize; j++) {
              const v = monoData[offset + j];
              if (Number.isFinite(v)) sum += v * v;
            }
            rmsFrames.push({ offset, rms: Math.sqrt(sum / frameSize) });
          }

          if (rmsFrames.length === 0) {
            // Sin frames RMS: usar el rango real del renglón repartido en porciones iguales (sin mínimos ni gaps artificiales)
            // Sin start/end (ver nota del fallback "spanDuration <= 0.1"): se reparte en porciones iguales.
            const estimated = estimateWordWindowsFromLine(
              textosLinea.map((txt) => ({ text: txt, word: txt })),
              spanStart,
              spanEnd
            );
            estimated.forEach((w) => {
              baseWords.push({
                id: ordenGlobal++,
                text: w.text || w.word || "",
                word: w.word || w.text || "",
                renglon: renglonNum,
                parte,
                start: w.start,
                end: w.end
              });
            });
            continue;
          }

          const maxRms = Math.max(...rmsFrames.map((f) => f.rms));
          const threshold = Math.max(0.002, maxRms * 0.30);

          // Agrupar los frames consecutivos bajo el umbral en UNA pausa: una
          // respiración o silencio puede cubrir decenas de frames y antes cada
          // frame de mínimo local generaba su propio límite, produciendo
          // segmentos diminutos (barras comprimidas) y un sobrante de
          // segmentos que terminaba acumulándose en la última palabra. Un
          // límite por pausa (en su frame más profundo), ignorando pausas
          // anteriores a cualquier voz (silencio de entrada del span) y con
          // separación mínima para que ninguna barra quede < ~0.1 s.
          const minSpacingSamples = 0.1 * sampleRate;
          const limits = [startSample];
          let lastLimitOffset = startSample;
          let seenVoice = false;
          let gapRun = null; // { idx, minRms }

          for (let f = 1; f < rmsFrames.length - 1; f++) {
            if (rmsFrames[f].rms < threshold) {
              if (!gapRun || rmsFrames[f].rms < gapRun.minRms) {
                gapRun = { idx: f, minRms: rmsFrames[f].rms };
              }
              continue;
            }
            if (gapRun) {
              if (seenVoice && rmsFrames[gapRun.idx].offset - lastLimitOffset >= minSpacingSamples) {
                limits.push(rmsFrames[gapRun.idx].offset);
                lastLimitOffset = rmsFrames[gapRun.idx].offset;
              }
              gapRun = null;
            }
            seenVoice = true;
          }
          limits.push(endSample);

          if (limits.length - 1 < textosLinea.length) {
            // Pocos segmentos detectados: usar el rango real del renglón repartido en porciones iguales (sin mínimos ni gaps artificiales)
            // Sin start/end (ver nota del fallback "spanDuration <= 0.1"): se reparte en porciones iguales.
            const estimated = estimateWordWindowsFromLine(
              textosLinea.map((txt) => ({ text: txt, word: txt })),
              spanStart,
              spanEnd
            );
            estimated.forEach((w) => {
              baseWords.push({
                id: ordenGlobal++,
                text: w.text || w.word || "",
                word: w.word || w.text || "",
                renglon: renglonNum,
                parte,
                start: w.start,
                end: w.end
              });
            });
            continue;
          }

          const segmentos = [];
          for (let l = 0; l < limits.length - 1; l++) {
            segmentos.push({
              start: limits[l] / sampleRate,
              end: limits[l + 1] / sampleRate
            });
          }

          // Ajustar número de segmentos al número de palabras.
          // Fusión equilibrada: se fusiona repetidamente el par adyacente de
          // menor duración combinada. Antes TODO el sobrante se acumulaba en
          // cascada en la última palabra, que absorbía el renglón entero.
          while (segmentos.length > textosLinea.length) {
            let pairIdx = 0;
            let pairDur = Infinity;
            for (let s = 0; s < segmentos.length - 1; s++) {
              const dur =
                segmentos[s].end - segmentos[s].start +
                segmentos[s + 1].end - segmentos[s + 1].start;
              if (dur < pairDur) {
                pairDur = dur;
                pairIdx = s;
              }
            }
            segmentos[pairIdx].end = segmentos[pairIdx + 1].end;
            segmentos.splice(pairIdx + 1, 1);
          }

          while (segmentos.length < textosLinea.length) {
            // Dividir el segmento MÁS GRANDE por la mitad (antes se bisectaba
            // siempre el último, dejando a las primeras palabras con todo el
            // espacio y rebanando la cola en barras diminutas).
            let maxIdx = 0;
            let maxDur = -Infinity;
            for (let s = 0; s < segmentos.length; s++) {
              const dur = segmentos[s].end - segmentos[s].start;
              if (dur > maxDur) {
                maxDur = dur;
                maxIdx = s;
              }
            }
            const seg = segmentos[maxIdx];
            const mid = (seg.start + seg.end) / 2;
            segmentos.splice(maxIdx, 1, { start: seg.start, end: mid }, { start: mid, end: seg.end });
          }

          textosLinea.forEach((txt, idx) => {
            const seg = segmentos[idx];
            baseWords.push({
              id: ordenGlobal++,
              text: txt,
              word: txt,
              renglon: renglonNum,
              parte,
              start: seg.start,
              end: seg.end
            });
          });
        }

        if (baseWords.length === 0) {
          omitidos++;
          detalles.push(`${karaoke.name}: no se generaron palabras`);
          continue;
        }

        // Advertencia si la fuente de audio (voz o karaoke) probablemente no
        // comparte timeline con los tiempos guardados: las notas detectadas
        // quedarían desplazadas respecto a las barras.
        const totalWordSpan = baseWords.length
          ? Math.max(0, Math.max(...baseWords.map(w => Number(w.end ?? w.start ?? 0))) - Math.min(...baseWords.map(w => Number(w.start ?? 0))))
          : 0;
        // monoData/sampleRate aún no se han decodificado aquí; usar una
        // heurística ligera: si el span de palabras es muy corto (>80 % menor)
        // que una duración típica de karaoke, avisar.
        if (totalWordSpan > 0 && audioDuration > 0 && Math.abs(audioDuration - totalWordSpan) / audioDuration > 0.5) {
          const alineado = await confirmDialog(
            `⚠️ Los tiempos guardados de "${karaoke.name}" (≈${totalWordSpan.toFixed(1)} s) difieren mucho de la duración del audio fuente (≈${audioDuration.toFixed(1)} s).\n\nSi la voz y el audio no comparten la misma línea de tiempo, las notas detectadas quedarán desplazadas respecto a las barras.\n\n¿Continuar con el análisis de pitch?`,
            { okText: "Sí, continuar", cancelText: "No, omitir este karaoke" }
          );
          if (!alineado) {
            omitidos++;
            detalles.push(`${karaoke.name}: omitido por desalignación de timelines`);
            continue;
          }
        }

        // Detectar pitch por palabra
        const audioController = getAudioController();
        const analyzedWords = await analyzePitchForTimedWords(audioSource, baseWords, {
          trimLineSilence: false // ya recortamos con findLineVoicedSpan
        }) || [];

        // �Ÿ”🎤 Validaciín autom�tica de tiempos en karaoke existente (corrige sin preguntar en lote)
        const validacion = validarYCorregirTiempos(analyzedWords) || { words: [], problemas: [] };
        const palabrasValidas = validacion.words;
        const problemasTiempo = validacion.problemas;
        if (problemasTiempo.length > 0) {
          detalles.push(`${karaoke.name}: ${problemasTiempo.length} problema(s) de tiempo corregido(s)`);
          console.warn(`�š✅ [convertirKaraokesLineaAPalabraExistentes] ${karaoke.name}:`, problemasTiempo);
        }

        const karaokeSegments = groupWordsToKaraokeSegments(palabrasValidas);

        if (!karaokeSegments.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: no se generaron segmentos`);
          continue;
        }

        // Validar que ningún segmento tenga duraciín inválida (end <= start)
        const segmentosInvalidos = karaokeSegments.filter(s =>
          !Number.isFinite(s.end) || !Number.isFinite(s.start) || s.end <= s.start
        );
        if (segmentosInvalidos.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: ${segmentosInvalidos.length} segmento(s) con duraciín inválida, requiere re-sincronizar`);
          continue;
        }

        await updateLibraryItemsFromSupabase(karaoke.id, {
          lyrics: karaokeSegments,
          transcription: karaokeSegments,
          isSincronizada: true,
          isReadyKaraoke: true,
          tapModeStyle: "palabra"
        });

        // M1/M9: refrescar el monitor tras convertir cada karaoke, solo si es
        // el que está cargado (si no, el pentagrama quedar�a con letra ajena).
        refrescarMonitorSiCargado(karaoke.id, karaokeSegments);

        actualizados++;
      } catch (err) {
        fallidos++;
        detalles.push(`${karaoke.name}: ${err.message}`);
        console.warn(`🎤š❌ No se pudo convertir "${karaoke.name}":`, err);
      }
    }

    const resumen =
      `Conversión terminada.\n\n` +
      `✅… Convertidos: ${actualizados}\n` +
      `✅️ Omitidos: ${omitidos}\n` +
      `❌ Fallidos: ${fallidos}` +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\n� y ${detalles.length - 8} m�s (ver consola)` : ""}`
        : "");

    console.log("�ŸŽ� Conversión l�nea❌’palabra:", { actualizados, omitidos, fallidos, detalles });
    setReprocessStatus(`❌… ${actualizados} convertidos � ✅️ ${omitidos} omitidos � ❌ ${fallidos} fallidos`);

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    toast(
      actualizados ? `✅… ${actualizados} karaokes convertidos` : "✅⚠️️ No se convirtií ningún karaoke",
      actualizados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (e) {
      console.warn("No se pudo refrescar la biblioteca tras la conversión:", e);
    }
  } catch (err) {
    console.error("❌ Error en conversión l�nea❌’palabra:", err);
    setReprocessStatus(`❌ Error: ${err.message}`);
    toast(`❌ No se pudo convertir: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  }
}

/**
 * Audita y corrige karaokes ya guardados en Supabase.
 * Revisa cada karaoke en busca de tiempos negativos, orden desordenado,
 * duraciín inv�lida y solapamientos entre palabras. Corrige autom�ticamente
 * y guarda el resultado.
 */
export async function auditarYCorregirKaraokesExistentes() {
  // A1: esperar a que termine un finishTapSync en vuelo (la auditoría escribe
  // con un snapshot leído al inicio y borraría los taps recién aplicados).
  if (finishTapEnCurso) {
    toast("⏳Se están aplicando TAPS; espera a que terminen antes de auditar.", "warn");
    return;
  }
  // MEJORA-3: candado compartido con reprocesar/restaurar/convertir.
  if (reprocesandoKaraokes) {
    toast("⏳Ya hay otra operación masiva de karaokes en curso.", "warn");
    return;
  }
  reprocesandoKaraokes = true;
  const btn = $("auditarKaraokesExistentesBtn");
  const statsEl = $("auditarKaraokesStats");
  const textoOriginal = btn?.textContent || "Auditar y corregir karaokes ya hechos";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Auditando⏳";
  }
  if (statsEl) statsEl.innerHTML = "";

  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("🎤„⚠️️ No hay karaokes guardados para auditar.", "info");
      return;
    }

    // Analizar cada karaoke para detectar problemas
    const resultados = [];

    for (const karaoke of karaokes) {
      const words = flattenKaraokeWords(karaoke.lyrics);
      if (!words.length) {
        resultados.push({ karaoke, problemas: [], palabras: [], error: "sin palabras" });
        continue;
      }

      // Validar tiempos originales
      const validacion = validarYCorregirTiempos(words, 0.01) || { words: [], problemas: [] };
      const palabrasValidas = validacion.words;
      const problemas = validacion.problemas;

      // Agrupar en segmentos y validar de nuevo los tiempos resultantes
      // (groupWordsToKaraokeSegments puede recalcular end de palabras)
      const segments = groupWordsToKaraokeSegments(palabrasValidas);
      const palabrasSegmentadas = segments.flatMap(s => s.words || []);
      const validacionPost = validarYCorregirTiempos(palabrasSegmentadas, 0.01) || { words: [], problemas: [] };

      // Detectar karaokes en modo "l�nea" aunque no tengan problemas de tiempo.
      // Necesitan conversión a modo "palabra" para que el pentagrama dibuje
      // palabra por palabra en lugar de l�nea por l�nea.
      const esModoLinea = karaoke.tapModeStyle === "linea" || !karaoke.tapModeStyle;

      resultados.push({
        karaoke,
        palabras: validacionPost.words, // usar palabras ya validadas tras segmentaciín
        problemas: validacionPost.problemas,
        corregibles: validacionPost.corregibles || [],
        noCorregibles: validacionPost.noCorregibles || [],
        tieneProblemas: validacionPost.problemas.length > 0 || esModoLinea,
        esModoLinea,
        segmentoCount: segments.length
      });
    }

    const conProblemasTiempo = resultados.filter((r) => r.problemas.length > 0).length;
    const enModoLinea = resultados.filter((r) => r.esModoLinea).length;
    const conProblemas = resultados.filter((r) => r.tieneProblemas).length;
    const sinProblemas = resultados.length - conProblemas;
    const totalProblemas = resultados.reduce((sum, r) => sum + r.problemas.length, 0);
    const totalNoCorregibles = resultados.reduce((sum, r) => sum + r.noCorregibles.length, 0);
    const totalCorregibles = totalProblemas - totalNoCorregibles;

    // Mostrar estad�sticas visibles
    if (statsEl) {
      statsEl.innerHTML = `
        <strong>�Ÿ”✅Auditor�a completada:</strong><br>
        Total karaokes: ${resultados.length}<br>
        🎤œ… Sin problemas: ${sinProblemas}<br>
        �š�️ Con problemas de tiempo: ${conProblemasTiempo}<br>
        ✅”„ En modo L�nea (a convertir a Palabra): ${enModoLinea}<br>
        ✅”� Problemas de tiempo detectados en total: ${totalProblemas}<br>
        ${totalNoCorregibles > 0 ? `⚠️š⚠️️ De estos, ${totalNoCorregibles} no se pueden corregir autom�ticamente (requieren re-sincronización manual)` : ""}
      `;
    }

    if (conProblemas === 0) {
      toast("⚠️œ… Todos los karaokes están en modo Palabra y tienen tiempos correctos. No hay nada que corregir.", "ok", 5000);
      return;
    }

    const listaProblemas = resultados
      .filter((r) => r.tieneProblemas)
      .map((r) => {
        const muestra = r.problemas.slice(0, 3).map((p) => `📝 ${p.palabra}: ${p.problema}`).join("\n");
        const mas = r.problemas.length > 3 ? `\n� y ${r.problemas.length - 3} m�s` : "";
        return `�ŸŽ🎤 ${r.karaoke.name}: ${r.problemas.length} problema(s)${mas}\n${muestra}`;
      })
      .join("\n\n");

    const listaModoLinea = resultados
      .filter((r) => r.esModoLinea)
      .map((r) => `�ŸŽ🎤 ${r.karaoke.name} (modo L�nea ✅’ se convertir� a Palabra)`)
      .join("\n");

    // E-4 / M-E2: separar confirmaciones ✅” corregir tiempos vs convertir modo l�nea
    const soloProblemasTiempo = resultados.filter((r) => r.problemas.length > 0);
    const soloProblemasNoCorregibles = resultados.filter(
      (r) => r.noCorregibles.length > 0 && r.corregibles.length === 0
    );
    const soloModoLinea = resultados.filter((r) => r.esModoLinea && r.problemas.length === 0);

    // Confirmaciín 1: corregir problemas de tiempo (solo los corregibles autom�ticamente)
    let corregirTiempos = true;
    if (soloProblemasTiempo.length > 0) {
      const soloCorregibles = soloProblemasTiempo.filter((r) => r.corregibles.length > 0);
      const msgNoCorregibles = soloProblemasNoCorregibles.length > 0
        ? `\n\n⚠️š⚠️️ ${soloProblemasNoCorregibles.length} karaoke(s) solo tienen problemas que NO se pueden corregir autom�ticamente (requieren re-sincronización manual desde el Estudio).`
        : "";
      corregirTiempos = await confirmDialog(
        `�š🎤️ ${soloProblemasTiempo.length} karaoke(s) con ${totalProblemas} problema(s) de tiempo detectado(s):\n` +
        `   ⚠️ ${totalCorregibles} corregibles autom�ticamente` +
        (totalNoCorregibles > 0 ? `   ⚠️€⚠️ ${totalNoCorregibles} requieren re-sincronización manual\n` : "\n") +
        `${listaProblemas.slice(0, 500)}${listaProblemas.length > 500 ? "\n✅⚠️" : ""}${msgNoCorregibles}\n\n` +
        `�Corregir y guardar los ${soloCorregibles.length} karaoke(s) con problemas corregibles?`,
        { okText: "S�, corregir tiempos", cancelText: "No, omitir correcciín de tiempos" }
      );
    }

    // Confirmaciín 2: convertir modo l�nea a palabra
    let convertirPalabra = false;
    if (enModoLinea > 0) {
      convertirPalabra = await confirmDialog(
        `✅”„ ${enModoLinea} karaoke(s) están en modo L�nea y se convertir�n a modo Palabra.\n\n` +
        `${listaModoLinea.slice(0, 500)}${listaModoLinea.length > 500 ? "\n✅✅" : ""}\n\n` +
        `�Convertir estos ${enModoLinea} karaoke(s) a modo Palabra?`,
        { okText: "S�, convertir a Palabra", cancelText: "No, omitir conversión" }
      );
    }

    if (!corregirTiempos && !convertirPalabra) {
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de modificar
    const quiereBackup = await confirmDialog(
      "�Descargar copia de seguridad antes de modificar?",
      { okText: "S�, descargar backup", cancelText: "No, continuar sin backup" }
    );

    // Lista de karaokes a procesar:
    // - Los que tienen problemas corregibles: se guardan con tiempos corregidos.
    // - Los que solo tienen problemas no corregibles: se notifican pero no se
    //   pueden "corregir" autom�ticamente; requieren re-sincronización manual.
    const aCorregirConCorregibles = resultados.filter((r) => r.corregibles.length > 0);
    const aSoloNoCorregibles = resultados.filter(
      (r) => r.noCorregibles.length > 0 && r.corregibles.length === 0
    );
    const aModoLinea = resultados.filter((r) => r.esModoLinea);

    // Se incluyen también los karaokes que solo tienen problemas NO corregibles
    // (gaps muy pequeños o duraciones imposibles sin espacio entre palabras).
    // No se desplazan taps vecinos: se guardan tal cual y se señala cuál palabra
    // requiere revisión manual del usuario.
    const aCorregir = [
      ...aCorregirConCorregibles,
      ...aSoloNoCorregibles,
      ...aModoLinea.filter((r) => !aCorregirConCorregibles.includes(r) && !aSoloNoCorregibles.includes(r))
    ];

    if (quiereBackup) {
      descargarBackupKaraokes(aCorregir.map((r) => r.karaoke));
    }

    let corregidos = 0;
    let convertidos = 0;
    let fallidos = 0;
    let noCorregiblesCount = 0;
    const detalles = [];
    const requierenRevisionManual = [];
    const MAX_INTENTOS = 3;

    // Procesar secuencialmente (uno tras otro) para no saturar Supabase
    for (let i = 0; i < aCorregir.length; i++) {
      const r = aCorregir[i];
      let exito = false;
      let ultimoError = "error desconocido";

      for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
        try {
          // Las palabras ya están validadas (antes y despuús de segmentaciín)
          let palabrasParaGuardar = r.palabras;

          // Si se convierte de modo Línea a Palabra, re-analizar pitch por
          // palabra usando el audio del karaoke para no dejar notas null/Do4.
          const esConversionALineaAPalabra = r.esModoLinea && r.karaoke.tapModeStyle === "linea";
          if (esConversionALineaAPalabra) {
            const audioUrl = r.karaoke.file_url || r.karaoke.audioBlob || null;
            if (audioUrl) {
              try {
                const { monoData, sampleRate } = await decodeAudioBlobToMono(audioUrl);
                const audioController = getAudioController();
                const analyzed = await analyzePitchForTimedWords(audioUrl, palabrasParaGuardar, {
                  trimLineSilence: false
                }) || [];
                // Sobrescribir solo el midi de las palabras analizadas
                palabrasParaGuardar = analyzed.map((aw, idx) => ({
                  ...palabrasParaGuardar[idx],
                  midi: isFiniteMidi(aw.midi) ? aw.midi : palabrasParaGuardar[idx]?.midi ?? null
                }));
              } catch (pitchErr) {
                console.warn(`⚠️ No se pudo re-analizar pitch de "${r.karaoke.name}":`, pitchErr.message);
                // Continuar con las palabras originales (sin midi nuevo)
              }
            }
          }

          const karaokeSegments = groupWordsToKaraokeSegments(palabrasParaGuardar);

          if (!karaokeSegments.length) {
            ultimoError = "no se generaron segmentos";
            continue;
          }

          await updateLibraryItemsFromSupabase(r.karaoke.id, {
            lyrics: karaokeSegments,
            transcription: karaokeSegments,
            isSincronizada: true,
            isReadyKaraoke: true,
            // Tras corregir tiempos válidos por palabra, el modo deja de ser "l�nea"
            tapModeStyle: r.karaoke.tapModeStyle === "linea" ? "palabra" : (r.karaoke.tapModeStyle || "palabra")
          });

          // M1/M9: refrescar el monitor tras corregir cada karaoke, solo si es
          // el que está cargado (si no, el pentagrama quedar�a con letra ajena).
          refrescarMonitorSiCargado(r.karaoke.id, karaokeSegments);

          if (r.corregibles.length > 0) corregidos++;
          if (r.esModoLinea) convertidos++;
          exito = true;
          break;
        } catch (err) {
          ultimoError = err.message;
          console.warn(`❌❌ Intento ${intento} fall� para "${r.karaoke.name}":`, err);
          if (intento < MAX_INTENTOS) {
            await new Promise(resolve => setTimeout(resolve, 500 * intento)); // retraso exponencial
          }
        }
      }

      if (exito) {
        // Señalar las palabras con problemas NO corregibles (requieren revisión manual del usuario)
        if (r.noCorregibles.length > 0) {
          for (const p of r.noCorregibles) {
            const palabraObj = r.palabras.find(w => (w.text || w.word) === p.palabra);
            requierenRevisionManual.push({
              name: r.karaoke.name,
              linea: palabraObj?.renglon ?? '?',
              palabra: p.palabra,
              problema: p.problema
            });
          }
        }
      } else {
        fallidos++;
        detalles.push(`${r.karaoke.name}: ${ultimoError}`);
      }

      // Actualizar progreso visible tras cada karaoke
      setReprocessStatus(`⏳”⏳Procesando ${i + 1}/${aCorregir.length}: ${r.karaoke.name}`);
    }

    // Contar karaokes que solo tienen problemas no corregibles (no se pudieron tocar)
    noCorregiblesCount = aSoloNoCorregibles.length;

    // E-1 / M-E4: re-auditor�a autom�tica para mostrar que los problemas se resolvieron
    let problemasRestantes = 0;
    let noCorregiblesRestantes = 0;
    try {
      const todos2 = await getAllLibraryItemsFromSupabase();
      const karaokes2 = (todos2 || []).filter((it) =>
        it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
      );
      for (const karaoke of karaokes2) {
        const words = flattenKaraokeWords(karaoke.lyrics);
        if (!words.length) continue;
        const validacion = validarYCorregirTiempos(words, 0.01) || { words: [], problemas: [] };
        const segments = groupWordsToKaraokeSegments(validacion.words);
        const palabrasSegmentadas = segments.flatMap(s => s.words || []);
        const validacionPost = validarYCorregirTiempos(palabrasSegmentadas, 0.01) || { words: [], problemas: [], corregibles: [], noCorregibles: [] };
        problemasRestantes += validacionPost.corregibles.length;
        noCorregiblesRestantes += validacionPost.noCorregibles.length;
      }
    } catch (e) {
      console.warn("No se pudo re-auditar autom�ticamente:", e);
    }

    const resumen =
      `Procesamiento terminado.\n\n` +
      `⏳… Tiempos corregidos: ${corregidos}\n` +
      `✅”„ Convertidos a Palabra: ${convertidos}\n` +
      `❌ Fallidos: ${fallidos}` +
      (noCorregiblesCount > 0 ? `\n❌⚠️️ ${noCorregiblesCount} karaoke(s) con problemas NO corregibles (requieren re-sincronización manual desde el Estudio)` : "") +
      (problemasRestantes > 0 ? `\n�š�️ Problemas de tiempo corregibles restantes: ${problemasRestantes}` : "") +
      (noCorregiblesRestantes > 0 ? `\n⚠️š⚠️️ Problemas NO corregibles restantes: ${noCorregiblesRestantes}` : "") +
      (requierenRevisionManual.length > 0 ? `\n⚠️š⚠️️ Revisión manual requerida (${requierenRevisionManual.length} palabra(s)):\n${requierenRevisionManual.map(r => `  • ${r.name} — línea ${r.linea}: "${r.palabra}" (${r.problema})`).join("\n")}` : "") +
      (problemasRestantes === 0 && noCorregiblesRestantes === 0 ? "\n⚠️œ… Todos los problemas de tiempo corregibles se resolvieron" : "") +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\n� y ${detalles.length - 8} m�s (ver consola)` : ""}`
        : "");

    console.log("�Ÿ”✅[estudio.js] Auditor�a y correcciín:", {
      corregidos,
      convertidos,
      fallidos,
      noCorregiblesCount,
      problemasRestantes,
      noCorregiblesRestantes,
      detalles
    });
    setReprocessStatus(
      `⏳… ${corregidos} corregidos � ✅”„ ${convertidos} convertidos � ❌ ${fallidos} fallidos` +
      (noCorregiblesCount > 0 ? ` � ❌⚠️️ ${noCorregiblesCount} manual` : "")
    );

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    const msgNoCorregibles = noCorregiblesCount > 0
      ? ` � ⚠️š⚠️️ ${noCorregiblesCount} requieren re-sincronización manual`
      : "";
    toast(
      corregidos || convertidos
        ? `✅… ${corregidos} corregidos � ⚠️Ÿ”„ ${convertidos} convertidos${msgNoCorregibles}`
        : "⚠️š❌ No se pudo corregir ningún karaoke",
      corregidos || convertidos ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (e) {
      console.warn("No se pudo refrescar la biblioteca tras la auditor�a:", e);
    }

  } catch (err) {
    console.error("❌ Error en auditor�a de karaokes:", err);
    setReprocessStatus(`❌ Error: ${err.message}`);
    toast(`❌ No se pudo auditar: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  }
}

/**
 * Muestra un modal con checkboxes para que el usuario elija quú karaokes
 * convertir a modo palabra. Devuelve { karaokes, forzarRms } o null si el
 * usuario cancela. Con forzarRms=true se omite la guarda M10 (tiempos guardados)
 * y se re-derivan los tiempos por RMS desde el audio.
 */
async function seleccionarKaraokesParaConvertir(karaokes, repetirTodos = false) {
  // Crear overlay
  const overlay = document.createElement("div");
  overlay.style.position = "fixed";
  overlay.style.top = "0";
  overlay.style.left = "0";
  overlay.style.width = "100%";
  overlay.style.height = "100%";
  overlay.style.background = "rgba(0,0,0,0.6)";
  overlay.style.display = "flex";
  overlay.style.alignItems = "center";
  overlay.style.justifyContent = "center";
  overlay.style.zIndex = "10000";

  const modal = document.createElement("div");
  modal.style.background = "#1e293b";
  modal.style.color = "#f1f5f9";
  modal.style.padding = "24px";
  modal.style.borderRadius = "12px";
  modal.style.minWidth = "420px";
  modal.style.maxWidth = "600px";
  modal.style.maxHeight = "80vh";
  modal.style.overflowY = "auto";
  modal.style.boxShadow = "0 10px 40px rgba(0,0,0,0.5)";
  modal.style.fontFamily = "system-ui, -apple-system, sans-serif";

  const titulo = document.createElement("h3");
  titulo.textContent = "✅”„ Convertir a palabra ✅” elige quú karaokes reprocesar";
  titulo.style.margin = "0 0 12px 0";
  titulo.style.fontSize = "18px";
  titulo.style.color = "#facc15";
  modal.appendChild(titulo);

  const contador = document.createElement("p");
  contador.textContent = repetirTodos
    ? `Se encontraron ${karaokes.length} karaokes con letras. Todos quedan preseleccionados (repetir a todos); desmarca los que no quieras convertir.`
    : `Se encontraron ${karaokes.length} karaokes con letras. Marca los que quieres convertir:`;
  contador.style.margin = "0 0 12px 0";
  contador.style.fontSize = "14px";
  contador.style.color = "#94a3b8";
  modal.appendChild(contador);

  // Contenedor de botones r�pidos
  const btnsRapidos = document.createElement("div");
  btnsRapidos.style.display = "flex";
  btnsRapidos.style.gap = "8px";
  btnsRapidos.style.marginBottom = "12px";

  const btnTodos = document.createElement("button");
  btnTodos.type = "button";
  btnTodos.textContent = "Seleccionar todos";
  btnTodos.style.padding = "6px 12px";
  btnTodos.style.fontSize = "12px";
  btnTodos.style.background = "#3b82f6";
  btnTodos.style.color = "white";
  btnTodos.style.border = "none";
  btnTodos.style.borderRadius = "6px";
  btnTodos.style.cursor = "pointer";

  const btnNinguno = document.createElement("button");
  btnNinguno.type = "button";
  btnNinguno.textContent = "Ninguno";
  btnNinguno.style.padding = "6px 12px";
  btnNinguno.style.fontSize = "12px";
  btnNinguno.style.background = "#475569";
  btnNinguno.style.color = "white";
  btnNinguno.style.border = "none";
  btnNinguno.style.borderRadius = "6px";
  btnNinguno.style.cursor = "pointer";

  btnsRapidos.appendChild(btnTodos);
  btnsRapidos.appendChild(btnNinguno);
  modal.appendChild(btnsRapidos);

  // Lista de checkboxes
  const lista = document.createElement("div");
  lista.style.display = "flex";
  lista.style.flexDirection = "column";
  lista.style.gap = "8px";
  lista.style.maxHeight = "40vh";
  lista.style.overflowY = "auto";
  lista.style.border = "1px solid #334155";
  lista.style.borderRadius = "6px";
  lista.style.padding = "10px";
  lista.style.background = "#0f172a";

  const checks = [];
  karaokes.forEach((k) => {
    const modo = String(k.tapModeStyle || "").toLowerCase() === "linea" || !k.tapModeStyle ? "L�nea" : "Palabra";
    const colorModo = modo === "L�nea" ? "#f59e0b" : "#22c55e";

    const item = document.createElement("label");
    item.style.display = "flex";
    item.style.alignItems = "center";
    item.style.gap = "8px";
    item.style.padding = "6px";
    item.style.borderRadius = "4px";
    item.style.cursor = "pointer";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = k.id;
    // Por defecto, solo los de L�nea. Con "Repetir a todos" (A7): TODOS preseleccionados.
    cb.checked = repetirTodos || modo === "L�nea";
    cb.style.accentColor = "#8b55f7";

    const info = document.createElement("span");
    info.style.flex = "1";
    info.style.fontSize = "13px";

    const nombre = document.createElement("strong");
    nombre.textContent = k.name || "Sin nombre";

    const modoSpan = document.createElement("span");
    modoSpan.textContent = ` (${modo})`;
    modoSpan.style.color = colorModo;
    modoSpan.style.fontSize = "11px";
    modoSpan.style.marginLeft = "6px";

    info.appendChild(nombre);
    info.appendChild(modoSpan);
    item.appendChild(cb);
    item.appendChild(info);
    lista.appendChild(item);
    checks.push({ cb, id: k.id });
  });
  modal.appendChild(lista);

  // Opción avanzada (forzarRms): re-analizar tiempos desde el audio aunque el
  // karaoke ya tenga tiempos guardados (recuperación de karaokes antiguos con
  // tiempos distorsionados por reglas antiguas ya eliminadas).
  const forzarWrap = document.createElement("label");
  forzarWrap.style.display = "flex";
  forzarWrap.style.alignItems = "flex-start";
  forzarWrap.style.gap = "8px";
  forzarWrap.style.marginTop = "12px";
  forzarWrap.style.padding = "10px";
  forzarWrap.style.border = "1px solid #7c3aed";
  forzarWrap.style.borderRadius = "6px";
  forzarWrap.style.background = "rgba(124, 58, 237, 0.12)";
  forzarWrap.style.cursor = "pointer";
  forzarWrap.style.fontSize = "13px";

  const cbForzar = document.createElement("input");
  cbForzar.type = "checkbox";
  cbForzar.checked = false;
  cbForzar.style.accentColor = "#f59e0b";
  cbForzar.style.marginTop = "2px";

  const forzarInfo = document.createElement("span");
  const forzarTitulo = document.createElement("strong");
  forzarTitulo.textContent = "Re-analizar tiempos desde el audio (forzar RMS)";
  const forzarDesc = document.createElement("span");
  forzarDesc.textContent = " — sobrescribe los tiempos guardados con los límites detectados por energía en la voz/audio del karaoke y expande la ventana de búsqueda al rango real tap→tap. Recomendado para karaokes antiguos con tiempos distorsionados. Se pedirá backup antes de modificar.";
  forzarDesc.style.color = "#cbd5e1";
  forzarInfo.appendChild(forzarTitulo);
  forzarInfo.appendChild(forzarDesc);
  forzarWrap.appendChild(cbForzar);
  forzarWrap.appendChild(forzarInfo);
  modal.appendChild(forzarWrap);

  // Botones de acciín
  const acciones = document.createElement("div");
  acciones.style.display = "flex";
  acciones.style.gap = "10px";
  acciones.style.justifyContent = "flex-end";
  acciones.style.marginTop = "16px";
  acciones.style.paddingTop = "12px";
  acciones.style.borderTop = "1px solid #334155";

  const btnCancelar = document.createElement("button");
  btnCancelar.type = "button";
  btnCancelar.textContent = "Cancelar";
  btnCancelar.style.padding = "8px 16px";
  btnCancelar.style.fontSize = "14px";
  btnCancelar.style.background = "#475569";
  btnCancelar.style.color = "white";
  btnCancelar.style.border = "none";
  btnCancelar.style.borderRadius = "6px";
  btnCancelar.style.cursor = "pointer";

  const btnConvertir = document.createElement("button");
  btnConvertir.type = "button";
  btnConvertir.textContent = "Convertir seleccionados";
  btnConvertir.style.padding = "8px 16px";
  btnConvertir.style.fontSize = "14px";
  btnConvertir.style.background = "#8b55f7";
  btnConvertir.style.color = "white";
  btnConvertir.style.border = "none";
  btnConvertir.style.borderRadius = "6px";
  btnConvertir.style.cursor = "pointer";

  acciones.appendChild(btnCancelar);
  acciones.appendChild(btnConvertir);
  modal.appendChild(acciones);

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  // Funciín para limpiar
  const limpiar = () => {
    document.body.removeChild(overlay);
  };

  // Promesa que se resuelve con { karaokes, forzarRms } o null (cancelado)
  const resultado = await new Promise((resolve) => {
    btnTodos.onclick = () => {
      checks.forEach((c) => (c.cb.checked = true));
    };
    btnNinguno.onclick = () => {
      checks.forEach((c) => (c.cb.checked = false));
    };
    btnCancelar.onclick = () => {
      limpiar();
      resolve(null);
    };
    btnConvertir.onclick = () => {
      const sel = checks
        .filter((c) => c.cb.checked)
        .map((c) => karaokes.find((k) => String(k.id) === String(c.id)))
        .filter(Boolean);
      limpiar();
      resolve(sel.length > 0 ? { karaokes: sel, forzarRms: !!cbForzar.checked } : null);
    };
    // Clic fuera del modal tambiín cancela
    overlay.onclick = (e) => {
      if (e.target === overlay) {
        limpiar();
        resolve(null);
      }
    };
  });

  return resultado;
}




