import { $, toast, confirmDialog } from "./utils.js?v=1";
import {
  getLibraryItemsByTypeFromSupabase,
  getLibraryItemsByIdFromSupabase,
  getAllLibraryItemsFromSupabase,
  getLibraryListItemsFromSupabase,
  updateLibraryItemsFromSupabase,
  insertLibraryItemInSupabase,
  renderLibrary,
  escapeHTML
} from './biblioteca.js?v=6';
import { noteToFrequency, frequencyToMidi, midiToNoteName, frequencyToNoteName } from "./afinador.js?v=2";
// FIX #17: removido `destroyAudioController` del import. Se mantiene el
// singleton vivo durante toda la sesiÃ³n del navegador (no se destruye en
// flujos normales de karaoke/estudio) para evitar romper las promesas en
// vuelo del afinador y otros consumidores. Si en el futuro algÃºn mÃ³dulo
// necesita workers dedicados, refactorizar a un pool.
import { getAudioController } from "./audio-controller.js?v=1";
// FIX #12: import ESTÃTICO de karaoke.js (misma ruta ?v= que usan script.js,
// biblioteca y cambiar-tono â†’ sin doble instancia). Antes se llamaba a
// window.renderKaraokeLyrics / window.cargarLetrasEnMonitor con guard
// "typeof === function": si la pestaÃ±a Karaoke nunca se habÃ­a abierto,
// karaoke.js no existÃ­a y la letra "se cargaba" en silencio sin pintarse.
// O5/T6: se retirÃ³ cargarLetrasEnMonitor() (era un no-op).
import { renderKaraokeLyrics } from "./karaoke.js?v=33";

/** 
 * MÃ“DULO ESTUDIO â€” Sincronizador de Letras (Tap-Sync), SegmentaciÃ³n de Renglones e InyecciÃ³n a Supabase
 */

// Variables de Control de Estado
let textSegments = [];
let autoScrollEnabled = true;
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
// ðŸ—‚ï¸ TAPSYNCMANAGER â€” Ãšnica fuente de verdad y persistencia del tap-sync
// P17: todo el estado (modo, lÃ­neas, timestamps, Ã­ndice, partes, modo tipo,
// fuente, texto y token de sesiÃ³n) vive SOLO aquÃ­; se eliminÃ³ el espejo de
// variables globales legacy. Cada mutaciÃ³n persiste en localStorage.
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
      console.warn("âš ï¸ TapSyncManager: no se pudo guardar en localStorage:", e);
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
      // Restaurar tambiÃ©n sesiones ya finalizadas (tapSyncMode=false): tras un
      // fallo al aplicar, los taps deben sobrevivir a una recarga. Antes se
      // exigÃ­a tapSyncMode && timestamps>0 y la sesiÃ³n "conservada" se perdÃ­a.
      return this.tapSyncTimestamps.length > 0;
    } catch (e) {
      console.warn("âš ï¸ TapSyncManager: no se pudo cargar desde localStorage:", e);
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
    // Token MONOTÃ“NICO: nunca vuelve a 0. Si se reiniciara, una continuaciÃ³n
    // obsoleta de una sesiÃ³n anterior (con el mismo nÃºmero) superarÃ­a el guard
    // `session !== tapSyncSession` de startTapSync().
    this.tapSyncSession = Number.isFinite(this.tapSyncSession) && this.tapSyncSession > 0
      ? this.tapSyncSession + 1
      : 1;
    updateTapSyncEditPanel();
  }

  undo() {
    // Se permite deshacer aunque la sesiÃ³n ya se haya "finalizado" (mode=false):
    // el panel de resultado sigue visible y el Ãºltimo tap debe poder corregirse.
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
    // No requerimos tapSyncMode === true porque finish() (llamado automÃ¡ticamente
    // al completar el Ãºltimo tap en recordTap) lo pone en false. SÃ­ exigimos
    // COBERTURA COMPLETA: aplicar taps a medias dejaba las lÃ­neas sin marcar en
    // start=0 y se guardaba como karaoke "sincronizado".
    const total = this.tapSyncLines.length;
    const hechos = this.tapSyncTimestamps.length;
    if (hechos === 0 || total === 0) return false;
    return hechos >= total;
  }

  cancel() {
    this.tapSyncMode = false;
    // El incremento del token lo hace clearStorage() (monotÃ³nico).
    const player = window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
    if (player) {
      try { player.pause(); player.currentTime = 0; } catch (e) {}
    }
    // N7: al cancelar la sesiÃ³n, soltar la referencia al player (evita que un
    // undo/recordTap tardÃ­o haga seek/play sobre un elemento ya sustituido).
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
    // Persistir el nuevo token/estado: sin esto, recargar la pÃ¡gina tras
    // "reanudar" recuperaba el token viejo (o nada) y podÃ­a colisionar.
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
    // O-T3: no reproducir si la pestaÃ±a Estudio no estÃ¡ activa (evita audio
    // sonando en otra vista al reanudar/reenganchar).
    if (!document.getElementById("estudio")?.classList.contains("active")) return;
    if (player && player.src) {
      try { const p = player.play(); if (p && typeof p.catch === "function") p.catch(() => {}); } catch (e) {}
    }
  }

  reattach() {
    // Solo reanudar si hay una sesiÃ³n de taps activa; de lo contrario no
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
    // Si ya se completaron todas las lÃ­neas, detener la grabaciÃ³n
    if (this.tapSyncCurrentIndex >= this.tapSyncLines.length) {
      this.finish();
      return;
    }
    const player = getTapPlayer();
    // B10: sin player o sin src no hay tiempo fiable â€” registrar un tap con
    // now = 0 durante la carga de la sesiÃ³n metÃ­a taps fantasma al inicio.
    if (!player || !player.src) return;
    // M-T4: no aceptar taps con el audio pausado (p. ej. autoplay bloqueado o
    // pausa manual); el tiempo se congelarÃ­a y los taps siguientes se perderÃ­an
    // por el guardia de 50 ms.
    if (player.paused) return;
    const now = player.currentTime;
    if (!Number.isFinite(now) || now < 0) return;

    // Taps monÃ³tonos con intervalo mÃ­nimo: los dobles taps accidentales
    // generaban palabras de duraciÃ³n 0 o solapadas.
    const last = this.tapSyncTimestamps.length ? this.tapSyncTimestamps[this.tapSyncTimestamps.length - 1] : -1;
    const dur = Number(player.duration);
    if (now < last + 0.05) return;
    if (Number.isFinite(dur) && dur > 0 && now > dur) return;

    this.tapSyncTimestamps.push(now);
    this.tapSyncParts.push(this.currentTapPart);
    this.tapSyncCurrentIndex = this.tapSyncTimestamps.length;

    console.log(
      "ðŸŽµ [estudio.js] TAP REGISTRADO -> LÃ­nea " + (this.tapSyncCurrentIndex) + ": \"" + (this.tapSyncLines[this.tapSyncCurrentIndex - 1] || "") + "\" a los " + now.toFixed(2) + "s [" + this.currentTapPart + "]"
    );

    updateTapSyncEditPanel();

    // Si se completaron todas las lÃ­neas, detener automÃ¡ticamente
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
      const tipoUnidad = (this.tapSyncModeType === "palabra") ? "palabras" : "lÃ­neas";
      progressEl.textContent = this.tapSyncCurrentIndex + " / " + this.tapSyncLines.length + " " + tipoUnidad;
    }
    if (autoScrollEnabled) {
      const lyricsTextEl = $("lyricsText");
      if (lyricsTextEl && this.tapSyncLines.length > 1) {
        const ratio = this.tapSyncCurrentIndex / (this.tapSyncLines.length - 1);
        lyricsTextEl.scrollTop = (lyricsTextEl.scrollHeight - lyricsTextEl.clientHeight) * ratio;
      }
    }
  }

  setAutoScroll(enabled) {
    autoScrollEnabled = Boolean(enabled);
    return autoScrollEnabled;
  }

  finish() {
    this.tapSyncMode = false;
    this.saveToStorage();

    // Limpiar UI y detener audio cuando se terminan las lÃ­neas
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

// P17: sincronizaciÃ³n entre pestaÃ±as vÃ­a evento `storage`. Solo se aplica si
// esta pestaÃ±a no tiene taps en curso ni un aplicado en marcha, para no pisar
// una sesiÃ³n activa.
function handleTapSyncStorageChange(e) {
  if (e.key !== TAP_STORAGE_KEY && e.key !== null) return;
  if (tapSyncManager.tapSyncMode || finishTapEnCurso) return;
  if (e.newValue) {
    tapSyncManager.loadFromStorage();
  } else {
    // Otra pestaÃ±a borrÃ³ la clave: resetear en memoria sin tocar el audio.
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

// TapSyncManager persiste en cada mutaciÃ³n; ya no existe `persistirTapSync()`
// ni asignaciones espejo desde variables legacy (P17).

// Limpia el tap-sync de localStorage y el estado en memoria usando TapSyncManager
function limpiarTapSyncSessionStorage() {
  try {
    tapSyncManager.clearStorage();
    // N7: soltar la referencia al player de taps (evita seeks/plays tardÃ­os
    // sobre un elemento ya sustituido).
    window.activeTapPlayer = null;
    updateTapSyncEditPanel();
  } catch (e) {
    console.warn("âš ï¸ No se pudo limpiar tap-sync:", e);
  }
}

// Deshace el Ãºltimo tap registrado (Backspace o flecha izquierda).
// undo() actualiza la UI y persiste el cambio en localStorage.
export function deshacerUltimoTap() {
  tapSyncManager.undo();
}

// Muestra el panel de ediciÃ³n manual cuando hay taps registrados, tambiÃ©n con
// la sesiÃ³n ya finalizada (antes el input vivÃ­a dentro de #tapSyncActive, que
// se oculta al completar los taps, y era imposible corregir el Ãºltimo).
function getTapPlayer() {
  return window.activeTapPlayer || $("selectedVoicePlayer") || $("player");
}

function updateTapSyncEditPanel() {
  // El panel de ediciÃ³n manual de tiempos se eliminÃ³ del DOM.
  // Esta funciÃ³n se mantiene como no-op por compatibilidad con llamadas
  // pendientes, pero no hace nada visible.
}

// Checklist visible: quÃ© falta para poder crear el karaoke. Se refresca al
// entrar al tab y tras cada carga.
export function refreshStudioChecklist() {
  const set = (id, ok, label) => {
    const el = $(id);
    if (el) el.textContent = `${ok ? "âœ…" : "â¬œ"} ${label}`;
  };
  set("checkPista", !!studioTrackId, "Pista cargada");
  set("checkVoz", !!selectedVoiceId, "Voz cargada");
  set("checkLetra", !!selectedTextId, "Letra cargada");
}

// E4: repoblar TODOS los selects de la pestaÃ±a Estudio (pistas / voces /
// letras) tras borrar o convertir un Ã­tem. Cada entrada a la tab ya llama a esta
// funciÃ³n (script.js), asÃ­ que aquÃ­ NO se repueblan en initEstudio (evita fetches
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
    console.warn("âš ï¸ No se pudieron refrescar algunos selectores de Estudio:", fallos.map(f => f.err));
  }
}

export function initEstudio() {
  console.log("ðŸŽšï¸ [estudio.js] Inicializado con Ã©xito");
  attachTapSyncStorageListener();
  refreshStudioChecklist();

  // FIX: los clics de loadStudioTrackBtn / loadSelectedVoiceBtn /
  // loadSelectedTextBtn los registra ÃšNICAMENTE script.js en DOMContentLoaded.
  // AquÃ­ se duplicaban (safeAdd no deduplica) y cada clic ejecutaba la carga
  // DOS veces en paralelo: doble descarga y revokeObjectURL prematuro.
  //safeAdd("studioTrackFile", "change", cargarAudioEstudio); 

  // E4: NO poblar los selects aquÃ­. La entrada al tab ya hace refreshStudioSelectors
  // (script.js) tras el lazy-load; duplicar los fetches aquÃ­ provocaba renders
  // dobles y condiciones de carrera.
}

// P11: limpieza al salir de la pestaÃ±a Estudio sin cancelar la sesiÃ³n de taps
// (cancelTapSync borrarÃ­a el progreso). Invalida cargas en vuelo, pausa los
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
  // reanudar la sesiÃ³n al volver.
  const reproductores = new Set([
    $("player"),
    $("selectedVoicePlayer"),
    window.activeTapPlayer
  ]);
  for (const audio of reproductores) {
    if (!audio) continue;
    try { audio.pause(); } catch (e) {}
  }
  // O-T4: resetear botones de aplicar taps por si un finishTapSync quedÃ³ en vuelo.
  const btnAplicar = $("applyTapSyncBtn");
  if (btnAplicar) {
    btnAplicar.disabled = false;
    if (btnAplicar.dataset.textoOriginal) btnAplicar.textContent = btnAplicar.dataset.textoOriginal;
  }
  const btnReintentar = $("redoTapSyncBtn");
  if (btnReintentar) btnReintentar.disabled = false;
  const btnReset = $("resetTapSyncBtn");
  if (btnReset) btnReset.disabled = false;
}

// B12: se eliminaron buildWordTimingFromSegment() y splitSegmentsIntoKaraokeLines()
// (sin llamadores en todo el repo; ver AUDITORIA-FLUJO.md ronda 2026-12-19).

function getMediaErrorDesc(code) {
  const errors = { 1: "MEDIA_ERR_ABORTED", 2: "MEDIA_ERR_NETWORK", 3: "MEDIA_ERR_DECODE", 4: "MEDIA_ERR_SRC_NOT_SUPPORTED" };
  return errors[code] || "Error desconocido de reproducciÃ³n";
} 

// ==========================================
// ðŸŽµ PROCESAMIENTO Y CARGA DE PISTAS BASE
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
    toast("âš ï¸ Selecciona una pista", "warn");
    return;
  }

  // FIX #13: token de secuencia (mismo patrÃ³n que karaokeLoadSeq en
  // karaoke.js). Sin Ã©l, doble clic o red lenta hacÃ­a que la respuesta MÃS
  // VIEJA pisara el estado al final (gana el Ãºltimo fetch, no el Ãºltimo clic).
  const mySeq = ++trackLoadSeq;

  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== trackLoadSeq) return;
    if (!item) {
      toast("âš ï¸ No se encontrÃ³ la pista", "warn");
      return;
    }

    // B12: se eliminÃ³ studioTrackFileName (se escribÃ­a y nunca se leÃ­a).
    // P4: studioTrackId NO se asigna aquÃ­. Si otra carga invalida esta
    // (trackLoadSeq), estos returns tempranos dejarÃ­an la identidad apuntando
    // a una pista que nunca llegÃ³ a cargarse. Se confirma junto al blob en el
    // punto de commit, cuando la carga ya es definitivamente la vigente.
    const urlOrBlob = item.file_url || item.audioBlob;

    if (typeof urlOrBlob === 'string') {
      // Descarga ÃšNICA: el blob alimenta al reproductor (object URL) y queda
      // guardado para el anÃ¡lisis de pitch. Antes se descargaba dos veces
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

      console.log("ðŸ“¡ Descargando binario con bypass de cachÃ©:", urlConCacheBuster);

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
      // (antes la rama Blob pisaba dataset.blobUrl sin revocar â†’ fuga).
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
      throw new Error("Formato de archivo no vÃ¡lido");
    }

    status.innerHTML = `ðŸŽµ <strong>Estado:</strong> pista cargada desde Biblioteca (<span style="color:#22c55e;">${escapeHTML(item.name)}</span>)`;
    // Checklist solo con blob verificado (antes marcaba con solo el id).
    refreshStudioChecklist();

  } catch (error) {
    // Una carga vieja que falla tarde no debe borrar el estado de la nueva.
    if (mySeq !== trackLoadSeq) return;
    console.error("Error cargando pista:", error);
    studioTrackId = null;
    studioTrackBlob = null;
    // B7: sin limpiar el <audio>, seguÃ­a reproduciendo el archivo ANTERIOR y
    // el status decÃ­a "cargada" mientras el estado real era null (el anÃ¡lisis
    // de pitch terminaba usando un audio distinto del que mostraba la UI).
    if (player.dataset.blobUrl) {
      try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      delete player.dataset.blobUrl;
    }
    player.removeAttribute("src");
    try { player.load(); } catch (e) {}
    if (status) status.textContent = "Estado: âš ï¸ error al cargar la pista";
    refreshStudioChecklist();
    toast("âŒ No se pudo cargar la pista seleccionada: " + error.message, "error");
  }
}

// ==========================================
// ðŸŽ™ï¸ GESTIÃ“N Y DESPLIEGUE DE VOCES / LETRAS
// ==========================================
export async function loadVoiceOptionsInStudio() {
  const select = $("voiceLibrarySelect");
  if (!select) return;

  select.innerHTML = `<option value="">Selecciona un archivo</option>`;
  try {
    const voces = await getLibraryItemsByTypeFromSupabase("voz");
    //const grabaciones = await getLibraryItemsByTypeFromSupabase("grabacion");
    const merged = [...voces];

    console.log(`ðŸ” Buscando 'voz': se encontraron ${voces.length} coincidencias.`);
    //console.log(`ðŸ” Buscando 'grabacion': se encontraron ${grabaciones.length} coincidencias.`);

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
    toast("âš ï¸ Selecciona un archivo de voz", "warn");
    return;
  }

  // FIX #13: token de sesiÃ³n (evita que una carga vieja pise la nueva).
  const mySeq = ++voiceLoadSeq;
  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== voiceLoadSeq) return;
    if (!item) {
      toast("âš ï¸ No se encontrÃ³ el archivo de voz", "warn");
      return;
    }

    const urlOrBlob = item.file_url || item.audioBlob;

    selectedVoiceId = item.id;

    if (typeof urlOrBlob === 'string') {
      // E6: si antes habÃ­a un blob: URL activo, revocarla antes de cambiar a string.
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
      // FIX #26: revocar la URL de blob anterior si existÃ­a (evita fuga).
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
    // ("voz seleccionada -> X") mientras el estado real era null â†’ el usuario
    // tapeaba sobre un audio distinto del que la UI decÃ­a.
    if (player.dataset.blobUrl) {
      try { URL.revokeObjectURL(player.dataset.blobUrl); } catch (e) {}
      delete player.dataset.blobUrl;
    }
    player.removeAttribute("src");
    try { player.load(); } catch (e) {}
    if (status) status.textContent = "Estado: âš ï¸ error al cargar la voz";
    refreshStudioChecklist();
    toast("âŒ No se pudo cargar el archivo de voz seleccionado", "error");
  }
}

export async function loadTextOptionsInStudio() {
  const select =
    document.getElementById("textLibrarySelect") ||
    $("textLibrarySelect");

  if (!select) {
    console.warn("âš ï¸ No se encontrÃ³ el selector de letras en Estudio.");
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

    console.log(`ðŸ” Buscando letras en Estudio: se encontraron ${textItems.length} coincidencias.`);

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

    console.log("ðŸŽ¨ Opciones de letras cargadas correctamente en Estudio.");
  } catch (e) {
    console.error("âŒ Error al rellenar el menÃº de letras:", e);
  }
}

/**
 * 2. CARGAR LA LETRA SELECCIONADA EN EL MONITOR (Se ejecuta al pulsar el botÃ³n rosa)
 */
export async function loadSelectedTextFromLibrary() {
  const select = $("textLibrarySelect");
  const status = $("selectedTextStatus");
  const textInput = $("lyricsText");

  if (!select || !status || !textInput) return;

  const selectedId = select.value;
  if (!selectedId) {
    toast("âš ï¸ Selecciona una letra de la lista primero.", "warn");
    return;
  }

  // FIX #13: token de sesiÃ³n (evita que una carga vieja pise la nueva).
  const mySeq = ++textLoadSeq;
  try {
    const item = await getLibraryItemsByIdFromSupabase(selectedId);
    if (mySeq !== textLoadSeq) return;
    if (!item) {
      toast("âš ï¸ No se encontrÃ³ la letra en la base de datos.", "warn");
      return;
    }

        selectedTextId = item.id;

    const savedText = item.textoPlano || item.metadata?.textoPlano || "";

    if (Array.isArray(item.lyrics) && item.lyrics.length > 0) {
      textSegments = item.lyrics;
      renderKaraokeLyrics(textSegments);

      if (savedText.trim()) {
        // Preferir el texto original: conserva exactamente los saltos de lÃ­nea
        // con los que el usuario harÃ¡ los taps. Reconstruir desde item.lyrics
        // perdÃ­a las lÃ­neas en blanco y, si faltaba `renglon`, unÃ­a toda la
        // letra en un solo renglÃ³n.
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

      status.innerHTML = `ðŸ“„ <strong>Estado:</strong> Letra cargada respetando tus lÃ­neas de estrofa original âš¡`;
    } else if (savedText) {
      textInput.value = savedText;
      // Actualizar textSegments para que el monitor refleje el texto plano.
      const flatSegments = segmentarTextoPlano(textInput.value);
      textSegments = flatSegments;
      if (flatSegments.length > 0) {
        renderKaraokeLyrics(flatSegments);
      }
      status.innerHTML = `ðŸ“„ <strong>Estado:</strong> Letra plana cargada en el monitor âš¡`;
    } else {
      textSegments = [];
      textInput.value = "";
      status.textContent = "Estado: El archivo de texto no contiene palabras vÃ¡lidas.";
    }
    refreshStudioChecklist();
  } catch (error) {
    if (mySeq !== textLoadSeq) return;
    console.error(error);
    selectedTextId = null;
    refreshStudioChecklist();
    toast("âŒ No se pudo cargar la letra seleccionada.", "error");
  }
}

// ==========================================
// ðŸ“ MONITOR Y EDICIÃ“N MANUAL DE LETRAS
// ==========================================

export async function applyCorrectedLyrics() {
  const lyricsText = $("lyricsText");
  const text = $("text");
  const currentTextInput = lyricsText || text;
  // E1: las correcciones SIEMPRE apuntan a la fila de letra (selectedTextId).
  // Nunca a la fila de voz: mezclar una correcciÃ³n de letra con la voz
  // invalidaba el karaoke ya generado.
  const currentId = selectedTextId;
  const statusId = "selectedTextStatus";
  const status = $(statusId);

  if (!currentTextInput) return;
  const correctedText = currentTextInput.value.trim();

  if (!correctedText) {
    toast("âš ï¸ No hay texto corregido para aplicar.", "warn");
    return;
  }
  if (!currentId) {
    toast("âŒ Carga una letra desde la Biblioteca antes de aplicar correcciones.", "error");
    return;
  }

  try {
    const item = await getLibraryItemsByIdFromSupabase(currentId);
    if (!item) throw new Error("No se encontrÃ³ el Ã­tem en la base de datos");

    // Procesamos siempre como segmentaciÃ³n manual de texto plano para crear los renglones limpios
    const finalSegments = segmentarTextoPlano(correctedText);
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

    // Guardar Ãºnicamente la estructura limpia en Supabase
    await updateLibraryItemsFromSupabase(currentId, {
      name: item.name,
      textoPlano: correctedText,
      lyrics: finalSegments,
      isSincronizada: false
    });

    if (status) status.textContent = "Estado: letra corregida aplicada y guardada âœ…";
    toast("âœ… Cambios aplicados y guardados correctamente.", "ok");
  } catch (error) {
    console.error("Error al aplicar la letra corregida:", error);
    if (status) status.textContent = "Estado: Error al guardar las correcciones";
    toast("âŒ No se pudieron salvar las modificaciones del monitor.", "error");
  }
}

export function segmentarTextoPlano(texto) {
  if (!texto || texto.trim() === "") return [];

  // Normalizar SOLO los espacios horizontales (incluye NBSP y tabulaciones),
  // sin tocar los saltos de lÃ­nea. Antes se usaba split(" "), asÃ­ que una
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

    // Numerar SOLO los renglones con contenido. Antes se usaba el Ã­ndice del
    // split: una lÃ­nea en blanco desplazaba todos los renglones y, en modo
    // lÃ­nea, un tap podÃ­a caer sobre las palabras de otra lÃ­nea (o duplicar
    // la primera lÃ­nea y dejar la Ãºltima sin palabras).
    renglonActual++;
    const palabrasDeLaLinea = lineaLimpia.split(/\s+/);
    palabrasDeLaLinea.forEach((palabra) => {
      todasLasPalabras.push({
        id: palabraGlobalIndex++,
        text: palabra,
        renglon: renglonActual,
        time: 0 // Usaremos una Ãºnica marca de tiempo limpia para la sincronizaciÃ³n nativa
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

  const MIN_WORD_DURATION = 0.2;
  const MIN_WORD_GAP = 0.05;

  // Si las palabras ya tienen start/end vÃ¡lidos (p. ej. al convertir karaokes
  // existentes que ya tienen tiempos por palabra), usarlos directamente en
  // vez de repartir proporcionalmente. AsÃ­ no se inventan tiempos y no
  // hay problemas de duraciÃ³n/gap que validarYCorregirTiempos no pueda arreglar.
  const allHaveTimes = safeWords.every((w) =>
    Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start
  );

  if (allHaveTimes) {
    return safeWords.map((w) => {
      const start = Math.max(lineStartTime, Number(w.start));
      const end = Math.min(lineEndTime, Math.max(start + MIN_WORD_DURATION, Number(w.end)));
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

  // Si no hay tiempos (modo lÃ­nea puro), asignar duraciÃ³n mÃ­nima y gap
  // mÃ­nimo en lugar de repartir proporcionalmente. El reparto proporcional
  // creaba duraciones imposibles (< 0.2s) y gaps < 0.05s que luego
  // validarYCorregirTiempos marcaba como "no corregibles".
  const n = safeWords.length;
  let cursor = lineStartTime;

  return safeWords.map((w, index) => {
    const txt = (w.text || w.word || "").trim();

    // Ãšltima palabra: se lleva todo lo que resta hasta lineEndTime
    let end = index === n - 1 ? lineEndTime : cursor + MIN_WORD_DURATION;

    // Si no cabe la duraciÃ³n mÃ­nima + gap con la siguiente, recortar
    if (index < n - 1 && end > lineEndTime - MIN_WORD_GAP) {
      end = lineEndTime - MIN_WORD_GAP;
    }

    // Asegurar end > start
    if (end <= cursor) end = cursor + 0.05;

    const start = cursor;
    cursor = end + MIN_WORD_GAP;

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
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  let audioBuffer;

  try {
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    try {
      await audioCtx.close();
    } catch (_) {}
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

function fillMissingMidis(words, fallbackMidi = 60) {
  if (!Array.isArray(words) || !words.length) return words || [];

  const existing = words.map(w => isFiniteMidi(w.midi) ? w.midi : null);
  const median = getMedianMidi(existing) || fallbackMidi;

  // Nota de referencia por renglÃ³n. Antes, si una palabra no se podÃ­a analizar,
  // se copiaba la nota vÃ¡lida mÃ¡s cercana aunque estuviera en la lÃ­nea
  // anterior: una nota equivocada se propagaba a la lÃ­nea siguiente. Ahora se
  // busca dentro del mismo renglÃ³n y, si no hay ninguna, se usa la mediana de
  // ese renglÃ³n o la global.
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

// El worker de pitch analiza como mÃ¡ximo los primeros 2048 samples del buffer
// que recibe (es el tamaÃ±o de frame que usa el afinador en tiempo real). Antes
// le pasÃ¡bamos la ventana completa de la palabra (p. ej. 1.5 s), asÃ­ que solo
// miraba los primeros ~43 ms: muchas veces el ataque consonÃ¡ntico, la cola de
// la palabra anterior o silencio. Esa era la causa de que algunas barras
// aparecieran con una nota que no correspondÃ­a a la palabra.
// Ahora partimos la ventana en frames de 2048, elegimos los de mayor energÃ­a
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
  // palabra vecina). Si hay seÃ±al suficiente, la subimos sin cambiar su forma.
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

  // Evitar los bordes: ahÃ­ suele estar la cola de la palabra anterior o el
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
    // Dos frames que coinciden (Â±1 semitono) se promedian. Si estÃ¡n a una
    // octava o mÃ¡s, el primero es el de mayor energÃ­a y se usa como referencia;
    // la mediana de dos valores muy separados darÃ­a una nota inventada.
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
      console.warn("âš ï¸ Error detectando pitch para frame de palabra:", err);
    }
  }

  return combineWordMidis(midis);
}

/**
 * Busca el tramo realmente cantado de una lÃ­nea dentro de [lineStart, lineEnd].
 * En modo lÃ­nea el usuario solo marca el inicio de cada lÃ­nea: el hueco hasta
 * el siguiente tap (silencio, instrumental, outro) se repartÃ­a entre las
 * palabras y el anÃ¡lisis de pitch acababa mirando la palabra vecina o el vacÃ­o.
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
    start: Math.max(lineStart, first.offset / sampleRate - 0.08),
    end: Math.min(lineEnd, (last.offset + frameSize) / sampleRate + 0.12)
  };
}

function retimeWordsToSpan(words, spanStart, spanEnd) {
  if (!Array.isArray(words) || !words.length) return;

  const span = spanEnd - spanStart;
  if (!(span > 0)) return;

  // Pesos por longitud de texto (no por la duraciÃ³n anterior: la Ãºltima
  // palabra absorbÃ­a todo el hueco hasta el siguiente tap y quedaba inflada).
  const weights = words.map((w) => {
    const txt = (w.text || w.word || "").trim();
    return Math.max(1, txt.length);
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || words.length;

  // Reservar un mÃ­nimo por palabra ANTES de repartir el resto: si el tramo
  // cantado es muy corto y hay muchas palabras, el reparto proporcional podÃ­a
  // dejar a la Ãºltima con start > end (duraciÃ³n negativa).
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

  // Se agrupa por renglÃ³n Y parte: en un dÃºo, P1 y P2 pueden cantar tramos
  // distintos de la misma lÃ­nea; mezclarlos harÃ­a que el recorte al tramo con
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
    // E1: si no se detecta voz en el renglÃ³n, repartir uniformemente dentro
    // del tramo original en vez de saltarse el renglÃ³n (evitar barras
    // amontonadas en t=0 o sin sincronÃ­a real).
    if (!span) {
      retimeWordsToSpan(words, lineStart, lineEnd);
      continue;
    }

    const originalSpan = lineEnd - lineStart;
    const voicedSpan = span.end - span.start;

    // Si el recorte es mÃ­nimo, no tocar nada. Si es enorme (posible fallo del
    // detector de voz), tampoco: comprimir todas las palabras en un suspiro
    // serÃ­a peor que dejarlas repartidas. El umbral es bajo (5 %) porque en
    // modo lÃ­nea es normal que el hueco hasta el siguiente tap incluya un
    // interludio largo.
    if (voicedSpan < 0.3) continue;
    if (voicedSpan < originalSpan * 0.05) continue;
    if (Math.abs(voicedSpan - originalSpan) < 0.15) continue;

    retimeWordsToSpan(words, span.start, span.end);
  }
}

async function analyzePitchForTimedWords(audioSource, timedWords, options = {}) {
  if (!audioSource) {
    console.warn("âš ï¸ No hay audio fuente para analizar pitch.");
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
      // Conservar el renglÃ³n permite que un futuro reproceso (o la vista de
      // letra) siga agrupando las palabras de la misma lÃ­nea aunque un
      // renglÃ³n se haya partido en varios segmentos P1/P2.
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

    // Tope de duraciÃ³n mÃ¡xima por palabra: evita que una palabra mal analizada
    // (p. ej. lÃ­mites RMS fallidos al convertir karaoke viejo) cree una barra
    // gigante en el pentagrama. 4 s deja pasar notas sostenidas legÃ­timas
    // (antes 2 s las recortaba y se guardaban mal).
    const MAX_WORD_DURATION = 4.0;

    const normalizedWords = ordered.map((w, idx) => {
      const start = Number(w.start ?? w.startTime ?? 0);
      // Respeta el end original si existe. Si no existe, usa una duraciÃ³n fija
      // corta (0.3 s) en lugar del start de la siguiente palabra, para dejar
      // silencio entre palabras cuando corresponda.
      let end = Number(
        w.end ?? (start + 0.3)
      );
      // Saneamiento: asegurar end > start para evitar barras con duraciÃ³n negativa
      if (!Number.isFinite(end) || end <= start) {
        end = start + 0.3;
      }
      // Tope de duraciÃ³n mÃ¡xima: si el end estÃ¡ muy lejos del start (mÃ¡s de 2 s),
      // recortar para no crear barras gigantes en el pentagrama.
      if (end - start > MAX_WORD_DURATION) {
        end = start + MAX_WORD_DURATION;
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

    // E-5: re-validar tiempos dentro de este segmento tras la normalizaciÃ³n,
    // para asegurar que no queden duraciones cortas o solapamientos que
    // validarYCorregirTiempos haya dejado sin resolver.
    const validacionSegmento = validarYCorregirTiempos(normalizedWords) || { words: [], problemas: [] };
    if (validacionSegmento.problemas && validacionSegmento.problemas.length > 0) {
      console.warn(`âš ï¸ [groupWordsToKaraokeSegments] RenglÃ³n re-validado: ${validacionSegmento.problemas.length} problema(s) corregido(s)`);
    }
    const palabrasSegmentadas = validacionSegmento.words || normalizedWords;

    // Un segmento no puede mezclar P1 y P2: drawRegion filtra por seg.parte,
    // asÃ­ que las palabras de la otra parte se dibujarÃ­an con el color y el
    // estado equivocados. Se corta el renglÃ³n en tramos de una misma parte.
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
  // para evitar fragmentar el pentagrama en dÃºos con partes alternadas.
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
 * Valida y corrige automÃ¡ticamente problemas de tiempo en un array de palabras:
 *  - tiempos negativos (start < 0) â†’ se ajustan a 0
 *  - orden desordenado (start menor al anterior) â†’ se reordena por start
 *  - duraciÃ³n invÃ¡lida (end <= start) â†’ se asigna end = start + 0.15 s
 *  - solapamiento con palabra vecina â†’ se ajustan los lÃ­mites para no solaparse
 *
 * Devuelve { words: palabrasCorregidas, problemas: Array<{palabra, problema, sugerencia}> }
 */
function validarYCorregirTiempos(words, tolerancia = 0) {
  if (!Array.isArray(words) || !words.length) {
    return { words: [], problemas: [] };
  }

  const problemas = [];
  const corregidas = words.map((w) => ({ ...w }));

  // Redondear tiempos a 3 decimales para evitar problemas de precisiÃ³n de punto flotante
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

  // 3. Tiempos negativos â†’ 0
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

  // 4. DuraciÃ³n invÃ¡lida (end <= start) â†’ end = start + 0.15
  const MIN_DUR = 0.05;
  corregidas.forEach((w, i) => {
    const start = Number(w.start ?? w.startTime ?? 0);
    const end = Number(w.end ?? (start + 0.3));
    if (!Number.isFinite(end) || end <= start + tolerancia) {
      problemas.push({
        palabra: w.text || w.word || `(${i + 1})`,
        problema: "duraciÃ³n invÃ¡lida",
        sugerencia: `end = start + ${MIN_DUR}`
      });
      w.end = start + MIN_DUR;
    }
  });

  // 5-9. Solapamientos, duraciÃ³n mÃ­nima y gap mÃ­nimo: repetir hasta estabilizar
  // porque el paso 8 (gap) puede crear solapamientos nuevos (paso 5/6), y el
  // paso 7 (duraciÃ³n mÃ­nima) puede dejar duraciones cortas si estÃ¡ limitado
  // por el start de la palabra siguiente.
  const MIN_WORD_DURATION = 0.2;
  const MIN_WORD_GAP = 0.05;
  let cambios = true;
  let iteraciones = 0;
  const MAX_ITER = 10;
  while (cambios && iteraciones < MAX_ITER) {
    cambios = false;
    iteraciones++;
    // Limpiar problemas de la iteraciÃ³n anterior: solo queremos los de esta pasada.
    // Si no se limpian, los mismos problemas se cuentan N veces (una por iteraciÃ³n).
    problemas.length = 0;

    // 5. Solapamiento con la palabra anterior â†’ start = previo.end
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
        // Reajustar end si quedÃ³ menor o igual al nuevo start
        const currEnd = Number(corregidas[i].end ?? (currStart + 0.3));
        if (currEnd <= prevEnd + tolerancia) {
          corregidas[i].end = prevEnd + MIN_DUR;
        }
      }
    }

    // 6. Solapamiento con la palabra siguiente â†’ end = siguiente.start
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

    // 7. DuraciÃ³n mÃ­nima visible por palabra (evita barras amontonadas o invisibles)
    // BUG-F: sin tope por la palabra siguiente, este paso reintroducÃ­a el
    // solapamiento que el paso 6 acababa de quitar en pasajes rÃ¡pidos.
    corregidas.forEach((w, i) => {
      const start = Number(w.start ?? w.startTime ?? 0);
      const end = Number(w.end ?? start + 0.3);
      if (Number.isFinite(start) && Number.isFinite(end) && (end - start) < MIN_WORD_DURATION - tolerancia) {
        const objetivo = start + MIN_WORD_DURATION;
        let nuevoEnd = objetivo;
        if (i < corregidas.length - 1) {
          const nextStart = Number(corregidas[i + 1].start ?? corregidas[i + 1].startTime ?? 0);
          if (Number.isFinite(nextStart) && nextStart > start) nuevoEnd = Math.min(objetivo, nextStart);
        }
        // Si no hay avance real (nextStart limita el end), es un problema que
        // no puede corregirse automÃ¡ticamente: requiere re-sincronizaciÃ³n manual.
        if (nuevoEnd !== end) {
          cambios = true;
          problemas.push({
            palabra: w.text || w.word || `(${i + 1})`,
            problema: "duraciÃ³n muy corta",
            sugerencia: `end = start + ${MIN_WORD_DURATION}`
          });
          w.end = nuevoEnd;
        } else {
          problemas.push({
            palabra: w.text || w.word || `(${i + 1})`,
            problema: "duraciÃ³n muy corta (no corregible automÃ¡ticamente)",
            sugerencia: "Re-sincronizar este tap desde el Estudio (espacio insuficiente para 0.2 s)",
            noCorregible: true
          });
        }
      }
    });

    // 8. Gap mÃ­nimo entre palabras consecutivas (evita barras pegadas visualmente)
    for (let i = 0; i < corregidas.length - 1; i++) {
      const currEnd = Number(corregidas[i].end ?? (corregidas[i].start ?? corregidas[i].startTime ?? 0) + 0.3);
      const nextStart = Number(corregidas[i + 1].start ?? corregidas[i + 1].startTime ?? 0);
      const gap = nextStart - currEnd;
      if (Number.isFinite(currEnd) && Number.isFinite(nextStart) && gap > tolerancia && gap < MIN_WORD_GAP - tolerancia) {
        // Reducir end de la actual para dejar gap mÃ­nimo con la siguiente
        const nuevoEnd = nextStart - MIN_WORD_GAP;
        const currStart = Number(corregidas[i].start ?? corregidas[i].startTime ?? 0);
        if (nuevoEnd > currStart + tolerancia) {
          cambios = true;
          problemas.push({
            palabra: corregidas[i].text || corregidas[i].word || `(${i + 1})`,
            problema: "gap muy pequeÃ±o con siguiente",
            sugerencia: `end = ${nuevoEnd.toFixed(2)}`
          });
          corregidas[i].end = nuevoEnd;
        } else {
          // Si no cabe gap sin dejar duraciÃ³n negativa, mover start de la siguiente
          const nuevoStart = currEnd + MIN_WORD_GAP;
          const nextEnd = Number(corregidas[i + 1].end ?? (nuevoStart + 0.3));
          if (nextEnd > nuevoStart + tolerancia) {
            cambios = true;
            problemas.push({
              palabra: corregidas[i + 1].text || corregidas[i + 1].word || `(${i + 2})`,
              problema: "gap muy pequeÃ±o con anterior",
              sugerencia: `start = ${nuevoStart.toFixed(2)}`
            });
            corregidas[i + 1].start = nuevoStart;
            corregidas[i + 1].startTime = nuevoStart;
          } else {
            // No hay forma de corregir este gap automÃ¡ticamente.
            problemas.push({
              palabra: corregidas[i + 1].text || corregidas[i + 1].word || `(${i + 2})`,
              problema: "gap muy pequeÃ±o (no corregible automÃ¡ticamente)",
              sugerencia: "Re-sincronizar estos taps desde el Estudio (espacio insuficiente entre palabras)",
              noCorregible: true
            });
          }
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
          problema: "end <= start tras correcciÃ³n",
          sugerencia: `end = start + ${MIN_DUR}`
        });
        w.end = start + MIN_DUR;
      }
    });
  }

  // Clasificar problemas en corregibles (ya aplicados) y no corregibles
  // (requieren re-sincronizaciÃ³n manual desde el Estudio).
  const corregibles = problemas.filter((p) => !p.noCorregible);
  const noCorregibles = problemas.filter((p) => p.noCorregible);

  return { words: corregidas, problemas, corregibles, noCorregibles };
}

// ==========================================
// ðŸŽ¼ REPROCESO DE KARAOKES YA GUARDADOS
// ==========================================
// Los karaokes antiguos conservan los tiempos y las notas que se calcularon
// con el analizador anterior (solo miraba los primeros 43 ms de cada palabra).
// En vez de pedir al usuario que repita los taps de todas las canciones, esta
// herramienta reutiliza los tiempos ya guardados, recorta cada lÃ­nea al tramo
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
      // No dejar bases de 1-2 letras: "La Voz" â†’ "la" no debe emparejar con
      // cualquier canciÃ³n que empiece por "la".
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
 * La identidad principal es metadata.sourceTrackId. AsÃ­ dos canciones con el
 * MISMO nombre pero archivos distintos no se pisan. Para filas antiguas sin
 * esa clave se usa el audio reutilizado (file_path/file_url) y, solo como
 * Ãºltimo recurso, el nombre cuando no hay ambigÃ¼edad ni otro audio conocido.
 *
 * @returns {object|null} fila existente o null si hay que crear una nueva.
 */
export function buscarKaraokeExistenteParaPista(allItems, { sourceTrackId, pista, name } = {}) {
  const karaokes = (allItems || []).filter((k) => k && k.type === "karaoke");

  // 1) Identidad explÃ­cita (karaokes creados desde esta versiÃ³n). Se excluyen
  // los derivados (cambios de tono): son otra fila, no la pista original.
  if (sourceTrackId) {
    const porIdentidad = karaokes.find((k) => {
      if (esKaraokeDerivado(k)) return false;
      const meta = metadataObjeto(k);
      return meta.sourceTrackId && String(meta.sourceTrackId) === String(sourceTrackId);
    });
    if (porIdentidad) return porIdentidad;
  }

  // 2) Filas antiguas: mismo audio. Solo se consideran las que aÃºn no estÃ¡n
  // ligadas a otra pista, para no robar el karaoke de otra canciÃ³n.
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

  // 3) Nombre solo si la fila no tiene audio identificable y no hay mÃ¡s
  // candidatas. Si la pista tiene audio y la fila apunta a otro archivo, es
  // otra canciÃ³n aunque se llame igual.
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
    // Si la referencia no encontrÃ³ coincidencia en la lista actual,
    // seguimos con la heurÃ­stica de abajo (por si se subieron voces nuevas).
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
  // segmentos con .words[]. Hay que reconstruir los renglones por cercanÃ­a
  // temporal (igual que hace karaoke.js al mostrarlos); si no, cada palabra
  // acabarÃ­a siendo una "lÃ­nea" y el reproceso empeorarÃ­a el teleprompter.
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
      // Todas tienen renglÃ³n declarado, pero puede haber null entre medias.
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
    console.warn("âš ï¸ No se pudo descargar la copia de seguridad de karaokes:", err);
  }
}

// Descarga manual: se llama desde un clic directo, asÃ­ el navegador no bloquea
// la descarga por haber perdido el gesto del usuario tras varios awaits.
export async function descargarBackupKaraokesExistentes() {
  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("â„¹ï¸ No hay karaokes guardados para respaldar.", "info");
      return;
    }

    descargarBackupKaraokes(karaokes);
    toast(`âœ… Copia de seguridad descargada (${karaokes.length} karaokes)`, "ok", 5000);
  } catch (err) {
    console.error("âŒ Error descargando la copia de seguridad:", err);
    toast(`âŒ No se pudo descargar la copia: ${err.message}`, "error", 6000);
  }
}

function setReprocessStatus(text) {
  const el = $("reprocessKaraokesStatus");
  if (el) el.textContent = text;
}

export async function reprocesarKaraokesExistentes() {
  if (reprocesandoKaraokes) {
    toast("â³ Ya hay un reproceso de karaokes en curso.", "warn");
    return;
  }

  reprocesandoKaraokes = true;
  const btn = $("reprocessKaraokesBtn");
  const textoOriginal = btn?.textContent || "Reprocesar karaokes existentes";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Reprocesandoâ€¦";
  }

  try {
    setReprocessStatus("ðŸ”Ž Buscando karaokes y voces en la bibliotecaâ€¦");
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );
    const voces = (todos || []).filter((it) =>
      it && it.type === "voz" && (it.file_url || it.audioBlob)
    );

    if (!karaokes.length) {
      setReprocessStatus("No hay karaokes guardados para reprocesar.");
      toast("â„¹ï¸ No hay karaokes guardados en la biblioteca.", "info");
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
      Voz: p.voz?.name || "â€”"
    })));

    let continuar = true;

    if (conVoz > 0) {
      continuar = await confirmDialog(
        `Se encontraron ${plan.length} karaokes guardados.\n\n` +
        `âœ… ${conVoz} tienen una voz emparejada por referencia directa o nombre.\n` +
        `âš ï¸ ${sinVoz} no tienen voz emparejada.\n\n` +
        `Se reanalizarÃ¡n las notas y se recortarÃ¡n los silencios usando los tiempos ya guardados (no hay que repetir los taps).\n\n` +
        `Revisa la consola del navegador (F12) para ver quÃ© voz se asignÃ³ a cada karaoke.\n\n` +
        `El proceso puede tardar varios minutos si hay muchas canciones. MantÃ©n esta pestaÃ±a abierta hasta que termine.\n\n` +
        `Antes de modificar se descargarÃ¡ una copia de seguridad.\n\n` +
        `Â¿Reprocesar los ${conVoz} karaokes con voz?`,
        { okText: "SÃ­, reprocesar", cancelText: "Cancelar" }
      );

      if (!continuar) {
        setReprocessStatus("Reproceso cancelado.");
        return;
      }
    }

    let usarAudioKaraoke = false;

    if (sinVoz > 0) {
      usarAudioKaraoke = await confirmDialog(
        `${conVoz > 0 ? `AdemÃ¡s, hay ${sinVoz} karaokes sin una voz emparejada.\n\n` : `No hay voces emparejadas para ${sinVoz} karaokes.\n\n`}` +
        `Â¿Quieres intentar tambiÃ©n con el audio del propio karaoke?\n\n` +
        `Solo funciona si ese audio conserva la voz original. Si es una pista instrumental, las notas pueden quedar mal y es mejor omitirlos.`,
        { okText: "SÃ­, intentar tambiÃ©n", cancelText: "No, omitirlos" }
      );
    }

    const aProcesar = plan.filter(({ karaoke, voz }) => {
      if (voz && (voz.file_url || voz.audioBlob)) return true;
      if (!usarAudioKaraoke) return false;
      return !!(karaoke.file_url || karaoke.audioBlob);
    });

    if (!aProcesar.length) {
      setReprocessStatus("No hay karaokes procesables: falta una voz o un audio.");
      toast("âš ï¸ No se pudo reprocesar ninguno: no hay fuente de audio.", "warn");
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de reprocesar
    const quiereBackup = await confirmDialog(
      "Â¿Descargar copia de seguridad antes de reprocesar?",
      { okText: "SÃ­, descargar backup", cancelText: "No, continuar sin backup" }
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
      const fuenteNombre = voz?.name ? ` Â· voz: ${voz.name}` : " Â· audio del karaoke";

      setReprocessStatus(`ðŸŽ¼ ${i + 1}/${aProcesar.length}: ${karaoke.name}${fuenteNombre}â€¦`);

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
          detalles.push(`${karaoke.name}: tiempos invÃ¡lidos (start=0), requiere re-sincronizar`);
          continue;
        }

        // En modo palabra los tiempos guardados son exactos (cada tap marcÃ³
        // una palabra): no se deben repartir por longitud. Solo se reanaliza
        // la nota. En modo lÃ­nea (o si no hay dato) sÃ­ se recorta el silencio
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
          console.warn(`âš ï¸ [reprocesarKaraokesExistentes] ${karaoke.name}:`, problemasTiempo);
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
            // Quitar guion inicial y espacio (formato: "-CanciÃ³n -Artista")
            n = n.replace(/^-+\s*/, "");
            // Si despuÃ©s de quitar el inicio solo queda vacÃ­o, nombre completo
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
        console.warn(`âš ï¸ No se pudo reprocesar "${karaoke.name}":`, err);
      }
    }

    const resumen =
      `Reproceso terminado.\n\n` +
      `âœ… Actualizados: ${actualizados}\n` +
      `âš ï¸ Omitidos: ${omitidos}\n` +
      `âŒ Fallidos: ${fallidos}` +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\nâ€¦ y ${detalles.length - 8} mÃ¡s (ver consola)` : ""}`
        : "");

    console.log("ðŸŽ¼ Reproceso de karaokes:", { actualizados, omitidos, fallidos, detalles });
    setReprocessStatus(`âœ… ${actualizados} actualizados Â· âš ï¸ ${omitidos} omitidos Â· âŒ ${fallidos} fallidos`);

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    toast(
      actualizados ? `âœ… ${actualizados} karaokes reprocesados` : "âš ï¸ No se actualizÃ³ ningÃºn karaoke",
      actualizados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (err) {
      console.warn("No se pudo refrescar la biblioteca tras el reproceso:", err);
    }
  } catch (err) {
    console.error("âŒ Error en el reproceso de karaokes:", err);
    setReprocessStatus(`âŒ Error: ${err.message}`);
    toast(`âŒ No se pudo reprocesar: ${err.message}`, "error", 6000);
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

  if (reprocesandoKaraokes) {
    toast("â³ Espera a que termine otra operaciÃ³n masiva antes de restaurar una copia.", "warn");
    return;
  }

  // MEJORA-3: candado compartido con las demÃ¡s operaciones masivas.
  reprocesandoKaraokes = true;
  try {
    const texto = await file.text();
    const data = JSON.parse(texto);
    const karaokes = Array.isArray(data?.karaokes) ? data.karaokes : [];

    if (!karaokes.length) {
      toast("âš ï¸ El archivo no contiene karaokes para restaurar.", "warn");
      return;
    }

    const ok = await confirmDialog(
      `Se restaurarÃ¡n ${karaokes.length} karaokes desde la copia de seguridad.\n\n` +
      `Esto sobrescribe las notas y tiempos actuales de esos karaokes.\n\n` +
      `Â¿Continuar?`,
      { okText: "SÃ­, restaurar", cancelText: "Cancelar", danger: true }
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
        // karaokes; sin restaurarlo, "deshacer el lote completo" no devolvÃ­a
        // los nombres originales.
        if (typeof k.name === "string" && k.name.trim()) cambios.name = k.name;

        await updateLibraryItemsFromSupabase(k.id, cambios);
        restaurados++;
      } catch (err) {
        fallidos++;
        console.warn(`âš ï¸ No se pudo restaurar el karaoke "${k.name || k.id}":`, err);
      }
    }

    toast(
      `âœ… ${restaurados} karaokes restaurados${fallidos ? ` Â· âŒ ${fallidos} fallidos` : ""}`,
      restaurados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (err) {
      console.warn("No se pudo refrescar la biblioteca tras restaurar:", err);
    }
  } catch (err) {
    console.error("âŒ Error restaurando la copia de seguridad:", err);
    toast(`âŒ No se pudo restaurar: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
  }
}

// ==========================================
// â±ï¸ MOTOR TAP-SYNC EN TIEMPO REAL (Usa TapSyncManager para gestiÃ³n de estado)
// ==========================================


export async function startTapSync() {
  // P17: TapSyncManager es la Ãºnica fuente de verdad del estado tap-sync.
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

  // Fallback: si el Ã¡rea de texto estÃ¡ vacÃ­a, reconstruir desde las lÃ­neas
  // de la sesiÃ³n de taps (tapSyncLines) en vez de textSegments, para no
  // depender de segmentos de karaoke ya generados (M-T3 / O-T5).
  if (!textoActivo && Array.isArray(tapSyncManager.tapSyncLines) && tapSyncManager.tapSyncLines.length > 0) {
    textoActivo = tapSyncManager.tapSyncLines.join("\n");
    if (lyricsText) lyricsText.value = textoActivo;
  }

  if (!textoActivo) {
    toast("âš ï¸ Primero escribe, carga o corrige la letra en el Ã¡rea de texto.", "warn");
    return;
  }
  if (!activePlayer || !activePlayer.src) {
    toast("âš ï¸ Primero carga un audio (Pista o Voz) en el Estudio para hacer los Taps.", "warn");
    return;
  }

  // E7: fuente de audio elegida por el usuario (Auto / Voz / Pista).
  let playerTaps = activePlayer;
  if (fuenteSeleccionada === "voz") {
    const vozPlayer = $("selectedVoicePlayer");
    if (!vozPlayer || !vozPlayer.src) {
      toast("âš ï¸ Selecciona una voz cargada en el Estudio antes de sincronizar con voz.", "warn");
      return;
    }
    playerTaps = vozPlayer;
  } else if (fuenteSeleccionada === "pista") {
    const track = $("player");
    if (!track || !track.src) {
      toast("âš ï¸ Selecciona una pista cargada en el Estudio antes de sincronizar con pista.", "warn");
      return;
    }
    playerTaps = track;
  }
  // B9: guardar la fuente RESUELTA (nunca "auto"): los avisos de desalineaciÃ³n
  // y la decisiÃ³n de trimLineSilence en finishTapSync solo actÃºan para "pista".
  const fuenteResuelta = (playerTaps === $("selectedVoicePlayer")) ? "voz" : "pista";

  // FIX #8 / E3: cada intento parte de la sesiÃ³n guardada (si la hay) o de
  // cero; nunca arrastra progreso fantasma de la sesiÃ³n anterior.
  let restaurado = tapSyncManager.loadFromStorage();
  if (restaurado) {
    console.log(
      `ðŸ’¾ [estudio.js] SesiÃ³n de tap-sync restaurada: ${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length} taps recuperados.`
    );
    // E3: el toast de "recuperada" se muestra MÃS ABAJO, solo si la sesiÃ³n
    // restaurada sobrevive la validaciÃ³n contra el texto actual.
  }

  const statusSync = $("tapSyncStatus");
  if (statusSync) {
    statusSync.textContent = fuenteSeleccionada === "auto"
      ? "â³ Sincronizando con fuente automÃ¡ticaâ€¦"
      : `â³ Sincronizando con fuente: ${fuenteSeleccionada === "voz" ? "Voz" : "Pista"}â€¦`;
  }

  if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "none";
  if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "inline-block";
  if ($("tapSyncActive")) $("tapSyncActive").style.display = "block";
  if ($("tapSyncResult")) $("tapSyncResult").style.display = "none";

  // LÃ­neas/palabras de ESTA sesiÃ³n segÃºn el texto capturado.
  const lineasCalculadas = modoSeleccionado === "linea"
    ? textoActivo.split(/\r\n|\r|\n/).map(line => line.trim()).filter(line => line.length > 0)
    : textoActivo.split(/\s+/).map(palabra => palabra.trim()).filter(palabra => palabra.length > 0);

  // E3: validar la sesiÃ³n restaurada contra el texto ACTUAL. Si las lÃ­neas
  // guardadas no coinciden (la letra cambiÃ³), descartarla y empezar de cero.
  if (restaurado) {
    const guardadas = tapSyncManager.tapSyncLines;
    const coincide = Array.isArray(guardadas) &&
      guardadas.length === lineasCalculadas.length &&
      guardadas.every((l, i) => l === lineasCalculadas[i]);
    if (!coincide) {
      console.warn("ðŸ’¾ La sesiÃ³n de taps restaurada no coincide con el texto actual: se descarta.");
      // clearStorage() limpia localStorage/estado y avanza el token (monotÃ³nico).
      tapSyncManager.clearStorage();
      restaurado = false;
    }
  }

  // Token de sesiÃ³n: +1 en cada arranque para que cualquier continuaciÃ³n
  // obsoleta (await de carga/play) no pise esta sesiÃ³n.
  tapSyncManager.tapSyncSession = Number.isFinite(tapSyncManager.tapSyncSession)
    ? tapSyncManager.tapSyncSession
    : 0;
  const session = ++tapSyncManager.tapSyncSession;

  tapSyncManager.tapSyncMode = true;
  tapSyncManager.tapSyncModeType = modoSeleccionado;
  tapSyncManager.tapSyncSource = fuenteResuelta;
  // Capturar el texto EXACTO de esta sesiÃ³n: en modo palabra la base de
  // palabras sale de aquÃ­ aunque el textarea se edite a mitad de sesiÃ³n.
  tapSyncManager.tapSyncText = textoActivo;
  // BUG-D: asignar las lÃ­neas reciÃ©n calculadas (clearStorage() las deja en []).
  tapSyncManager.tapSyncLines = lineasCalculadas;

  if (!restaurado) {
    // Nueva sesiÃ³n (o restaurada descartada): resetear los taps.
    tapSyncManager.tapSyncTimestamps = [];
    tapSyncManager.tapSyncCurrentIndex = 0;
    tapSyncManager.tapSyncParts = [];
    tapSyncManager.currentTapPart = "P1";
  }
  // P17: persistir el estado inicial de la sesiÃ³n (modo, lÃ­neas, texto, token).
  tapSyncManager.saveToStorage();

  // M7: repintar los botones de parte DESPUÃ‰S de los resets (arriba se pone
  // currentTapPart = "P1" cuando la sesiÃ³n restaurada se descarta).
  updateTapPartButtonsUI();

  if (lineasCalculadas.length === 0) {
    tapSyncManager.tapSyncMode = false;
    tapSyncManager.saveToStorage();
    toast("âš ï¸ No hay elementos de texto vÃ¡lidos para sincronizar.", "warn");
    restoreTapSyncButtons();
    return;
  }

  // SesiÃ³n restaurada ya COMPLETA (p.ej. tras un fallo al aplicar TAPS): no
  // hace falta reproducir audio ni pedir mÃ¡s taps. Se muestra el panel de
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
      `ðŸ’¾ SesiÃ³n de taps completa recuperada (${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length}). Pulsa "Aplicar TAPS" para guardar o "Empezar de cero" para rehacerla.`,
      "info",
      6000
    );
    return;
  }

  if (restaurado) {
    // SesiÃ³n conservada a medias: avisar al usuario de cuÃ¡ntos taps trae.
    toast(
      `ðŸ’¾ SesiÃ³n de taps recuperada (${tapSyncManager.tapSyncTimestamps.length}/${tapSyncManager.tapSyncLines.length}). ContinÃºa desde el Ãºltimo tap o pulsa "Empezar de cero".`,
      "info",
      5000
    );
  }

  updateTapSyncDisplay();
  updateTapSyncEditPanel();
  // Al reanudar una sesiÃ³n parcial, seguir desde el Ãºltimo tap (no desde 0:
  // recordTap rechaza cualquier tap anterior al Ãºltimo por el guard de 0.05 s).
  // M6: el seek se aplica DESPUÃ‰S de load()/canplay (mÃ¡s abajo): load() resetea
  // currentTime a 0 y el seek anterior a la espera se perdÃ­a.
  const timestampsRestaurados = tapSyncManager.tapSyncTimestamps;
  const ultimoTapRestaurado = (restaurado && timestampsRestaurados.length)
    ? Number(timestampsRestaurados[timestampsRestaurados.length - 1])
    : 0;

  console.log('â³ Esperando a que el audio cargue en segundo plano...');

  try {
    await new Promise((resolve, reject) => {
      if (playerTaps.readyState >= 3) {
        window.activeTapPlayer = playerTaps;
        resolve();
        return;
      }

      const timeout = setTimeout(() => reject(new Error('Audio load timeout (60s)')), 60000);

      playerTaps.addEventListener('canplay', () => {
        clearTimeout(timeout);
        // H1: si esta sesiÃ³n fue reemplazada mientras cargaba, no tocar el
        // player global (puede pertenecer a la sesiÃ³n mÃ¡s nueva).
        if (session === tapSyncManager.tapSyncSession) window.activeTapPlayer = playerTaps;
        resolve();
      }, { once: true });

      playerTaps.addEventListener('error', () => {
        clearTimeout(timeout);
        const mediaError = playerTaps.error;
        reject(new Error('Audio error: ' + (mediaError ? getMediaErrorDesc(mediaError.code) : "Desconocido")));
      }, { once: true });

      playerTaps.load();
    });

    // H1: una sesiÃ³n mÃ¡s nueva manda: no tocar su UI ni su audio.
    if (session !== tapSyncManager.tapSyncSession) return;
    // Si se cancelÃ³ durante la espera, no hacer play ni enganchar teclado.
    // Se restauran los botones para no dejar la UI trabada.
    if (!tapSyncManager.tapSyncMode) {
      restoreTapSyncButtons();
      return;
    }

    // M6: seek al Ãºltimo tap restaurado, ya con el audio cargado (load() arriba
    // lo habrÃ­a pisado). Si el seek falla, se arranca desde 0 igual que antes.
    const seekA = Number.isFinite(ultimoTapRestaurado) && ultimoTapRestaurado > 0
      ? ultimoTapRestaurado
      : 0;
    if (seekA > 0) {
      try { playerTaps.currentTime = seekA; } catch (seekErr) {}
    }

    await playerTaps.play();
  } catch (e) {
    // H1: solo abortar si esta sesiÃ³n sigue siendo la vigente. Un error
    // tardÃ­o (timeout de 60 s o error del player viejo) no debe matar la
    // sesiÃ³n nueva que ya estÃ¡ en marcha.
    if (session === tapSyncManager.tapSyncSession) {
      tapSyncManager.tapSyncMode = false;
      // Persistir el cierre: sin esto, recargar o volver al tab dejaba el
      // Manager en modo activo y reattachTapKeys re-enganchaba el teclado.
      tapSyncManager.saveToStorage();
      toast('âŒ No se pudo reproducir el audio de taps: ' + e.message, "error");
      restoreTapSyncButtons();
    }
    return;
  }

  if (session !== tapSyncManager.tapSyncSession) return;
  if (!tapSyncManager.tapSyncMode) {
    restoreTapSyncButtons();
    return;
  }

  // E6: si el usuario cambiÃ³ de pestaÃ±a durante la espera (await de carga/play),
  // NO enganchar el teclado globalmente: Space/1/2/3 se capturarÃ­an en otra
  // vista. La sesiÃ³n queda activa y reattachTapKeys() la reengancha al volver.
  const seccionEstudio = document.getElementById("estudio");
  if (!seccionEstudio || !seccionEstudio.classList.contains("active")) {
    try { playerTaps.pause(); } catch (e) {}
    restoreTapSyncButtons();
    return;
  }

  document.removeEventListener("keydown", handleTapSyncKeypress, { capture: true });
  document.addEventListener("keydown", handleTapSyncKeypress, { capture: true });
}

// Restaura los botones de tap-sync sin borrar el progreso (taps e Ã­ndice).
function restoreTapSyncButtons() {
  if ($("startTapSyncBtn")) $("startTapSyncBtn").style.display = "inline-block";
  if ($("cancelTapSyncBtn")) $("cancelTapSyncBtn").style.display = "none";
  if ($("tapSyncActive")) $("tapSyncActive").style.display = "none";
  updateTapSyncEditPanel();
}

export function handleTapSyncKeypress(e) {
  if (!tapSyncManager.tapSyncMode) return;
  // M-T2: no registrar taps desde otra pestaÃ±a (evita timestamps en el tab equivocado).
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

  // Deshacer Ãºltimo tap con Backspace o flecha izquierda
  if (key === "Backspace" || key === "ArrowLeft") {
    e.preventDefault();
    deshacerUltimoTap();
    return;
  }

  if (key === "1" || code === "Digit1" || code === "Numpad1") {
    e.preventDefault();
    setCurrentTapPart("P1");
    console.log("ðŸŽ¤ Parte activa: P1");
    return;
  }

  if (key === "2" || code === "Digit2" || code === "Numpad2") {
    e.preventDefault();
    setCurrentTapPart("P2");
    console.log("ðŸŽ¤ Parte activa: P2");
    return;
  }

  if (key === "3" || code === "Digit3" || code === "Numpad3") {
    e.preventDefault();
    setCurrentTapPart("DUO");
    console.log("ðŸŽ¤ Parte activa: DÃšO");
    return;
  }

  if (isEscape) {
    e.preventDefault();
    cancelTapSync();
  }
}

export function cancelTapSync() {
  // P17: TapSyncManager es la Ãºnica fuente de verdad (pausa audio, suelta
  // listener/player, limpia UI y almacenamiento, y avanza el token de sesiÃ³n).
  tapSyncManager.cancel();
  console.log("â¹ï¸ SesiÃ³n de marcaciÃ³n de taps cancelada.");
}

// Vuelve a la sesiÃ³n de taps en curso sin borrar el progreso (taps, Ã­ndice,
// parte). Se usa al responder "No" en el confirm o cuando falta el currentId.
export function resumeTapSync() {
  tapSyncManager.resume();
  console.log("â–¶ï¸ SesiÃ³n de taps reanudada sin perder el progreso.");
}

// "Reintentar con los taps guardados": NO borra nada.
// - SesiÃ³n completa â†’ vuelve a intentar aplicarla (p.ej. tras un fallo de red).
// - SesiÃ³n parcial   â†’ la reanuda desde el Ãºltimo tap.
// - Sin taps         â†’ inicia una sesiÃ³n nueva.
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
// arranca una sesiÃ³n limpia (antes "Volver a intentar" llamaba a cancel() y
// borraba el progreso, haciendo imposible reintentar un fallo al aplicar).
export function resetTapSync() {
  limpiarTapSyncSessionStorage();
  startTapSync();
}

// Re-engancha el teclado tras volver al tab (el cleanup lo suelta sin
// cancelar la sesiÃ³n). No-op si no hay taps en curso. TambiÃ©n reanuda el
// audio: el cleanup lo pausa y sin esto los taps graban el tiempo detenido.
export function reattachTapKeys() {
  // P17: el listener `storage` se suelta en destroyEstudio(); re-engancharlo
  // al volver a la pestaÃ±a (initEstudio solo corre una vez).
  attachTapSyncStorageListener();
  tapSyncManager.reattach();
}

export function setCurrentTapPart(part) {
  if (part !== "P1" && part !== "P2" && part !== "DUO") return;
  tapSyncManager.currentTapPart = part;
  tapSyncManager.saveToStorage();
  updateTapPartButtonsUI();
  // Al pulsar P1/P2/DÃºo con el ratÃ³n el foco quedaba en ese <button> y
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
  return tapSyncManager.setAutoScroll(!autoScrollEnabled);
}

// Puerta anti doble-clic: el aplicado tarda (red + pitch) y un segundo clic
// duplicaba guardados. Mientras estÃ¡ en curso se ignora y el botÃ³n se ve
// oscuro/deshabilitado hasta terminar.
// M9: refresca el monitor del pentagrama SOLO si el karaoke procesado es el
// que estÃ¡ cargado en la vista de Karaoke. Sin esta guarda, las operaciones
// masivas dejaban textSegments con la letra del Ãºltimo karaoke del lote y el
// teleprompter/barras se sincronizaban contra el audio de otra canciÃ³n.
function refrescarMonitorSiCargado(karaokeId, segmentos) {
  if (typeof renderKaraokeLyrics !== "function") return;
  if (!Array.isArray(segmentos) || !segmentos.length) return;
  const track = document.getElementById("karaokeTrack");
  const loadedId = track?.dataset?.loadedId;
  if (!loadedId || String(loadedId) !== String(karaokeId)) return;
  try {
    renderKaraokeLyrics(segmentos);
  } catch (renderErr) {
    console.warn("âš ï¸ No se pudo refrescar el monitor de karaoke:", renderErr);
  }
}

let finishTapEnCurso = false;
let finishTapSeq = 0;

function setBotonesAplicarTaps(trabajando) {
  const aplicar = $("applyTapSyncBtn");
  if (aplicar) {
    if (trabajando) {
      if (!aplicar.dataset.textoOriginal) aplicar.dataset.textoOriginal = aplicar.textContent;
      aplicar.disabled = true;
      aplicar.textContent = "â³ Aplicando TAPS... no cierres ni repitas el clic";
    } else {
      aplicar.disabled = false;
      if (aplicar.dataset.textoOriginal) aplicar.textContent = aplicar.dataset.textoOriginal;
    }
  }
  const reintentar = $("redoTapSyncBtn");
  if (reintentar) reintentar.disabled = !!trabajando;
  // M8: "Empezar de cero" vive en #tapSyncResult (ya visible durante el
  // anÃ¡lisis largo); sin bloquearlo, un clic a mitad de finishTapSync creaba
  // una sesiÃ³n nueva que la limpieza del finish viejo borraba al terminar.
  const reset = $("resetTapSyncBtn");
  if (reset) reset.disabled = !!trabajando;
}

export async function finishTapSync() {
  if (finishTapEnCurso) {
    console.log("â³ Aplicado de TAPS ya en curso, se ignora el clic repetido.");
    return;
  }
  finishTapEnCurso = true;
  const myFinishSeq = ++finishTapSeq;

  // B11: no aplicar taps mientras corre una operaciÃ³n masiva (reprocesar /
  // restaurar / convertir / auditorÃ­a). Esas operaciones hacen UPDATE con el
  // snapshot leÃ­do al inicio y sobrescribirÃ­an los taps reciÃ©n guardados.
  if (reprocesandoKaraokes) {
    finishTapEnCurso = false;
    toast("â³ Hay una operaciÃ³n masiva en curso (reprocesar/auditar): espera a que termine antes de aplicar los TAPS.", "warn", 6000);
    return;
  }

  // VALIDACIÃ“N CENTRALIZADA usando TapSyncManager (Ãºnica fuente de verdad).
  const valido = tapSyncManager.validateState();

  const totalElementos = tapSyncManager.tapSyncLines.length;
  const tapsHechos = tapSyncManager.tapSyncTimestamps.length;

  if (!valido) {
    finishTapEnCurso = false;
    if (tapsHechos === 0) {
      toast("âš ï¸ No hay taps registrados. Pulsa Iniciar SincronizaciÃ³n y marca al menos el primer elemento.", "warn", 5000);
    } else if (totalElementos === 0) {
      toast("âš ï¸ No hay elementos de texto para sincronizar. Vuelve a iniciar la sincronizaciÃ³n.", "warn", 5000);
    } else {
      const tipoUnidad = tapSyncManager.tapSyncModeType === "palabra" ? "palabras" : "lÃ­neas";
      toast(`âš ï¸ SincronizaciÃ³n incompleta: ${tapsHechos}/${totalElementos} ${tipoUnidad}. Pulsa "Reintentar con los taps guardados" para continuar o "Empezar de cero".`, "warn", 7000);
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
    // Flujo vÃ¡lido (letra pegada + pista, sin exportar desde Biblioteca):
    // antes morÃ­a en silencio. Avisar quÃ© falta sin borrar los taps.
    const statusId = selectedVoiceId ? "selectedVoiceStatus" : "selectedTextStatus";
    const status = $(statusId);
    if (status) status.textContent = "Estado: âš ï¸ guarda la letra/voz en Biblioteca y vuelve a cargar para sincronizar.";
    toast("âš ï¸ Para terminar la sincronizaciÃ³n, la voz o la letra deben venir de la Biblioteca (cÃ¡rgalas en el Estudio y repite los taps). Tus taps se conservan.", "warn");
    finishTapEnCurso = false;
    resumeTapSync();
    return;
  }

  // Validaciones listas: empieza el trabajo largo (red + pitch). Se oscurece
  // e inhabilita el botÃ³n hasta terminar para evitar clics repetidos.
  setBotonesAplicarTaps(true);

  const statusId = selectedVoiceId ? "selectedVoiceStatus" : "selectedTextStatus";
  const status = $(statusId);
  if (status) {
    status.textContent = "Estado: sincronizando tiempos y analizando pitch... â³";
  }

  const audioDuration = activePlayer && Number.isFinite(activePlayer.duration) && activePlayer.duration > 0
    ? activePlayer.duration
    : 0;
  // Intervalo medio entre taps (antes habÃ­a dos ramas idÃ©nticas muertas).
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
    // Se resuelve ANTES del anÃ¡lisis de pitch para fallar rÃ¡pido si falta:
    // antes se analizaba toda la voz y al final, sin pista, fileUrlFinal caÃ­a a
    // item.file_url (el audio de la VOZ) y la fila karaoke apuntaba a la voz.
    const trackItem = studioTrackId
      ? await getLibraryItemsByIdFromSupabase(studioTrackId)
      : null;
    const pistaFuente = trackItem || (item.type === "pista" ? item : null);
    const sourceTrackId = pistaFuente?.id || null;
    const fileUrlFinal = pistaFuente?.file_url || pistaFuente?.audioUrl || null;
    const filePathFinal = pistaFuente?.file_path || null;

    if (!pistaFuente || !fileUrlFinal) {
      if (status) status.textContent = "Estado: âš ï¸ falta cargar la PISTA desde la Biblioteca.";
      toast("âš ï¸ Para crear el karaoke necesitas una PISTA cargada desde la Biblioteca: el audio del karaoke es la pista, nunca la voz. Tus taps se conservan.", "warn", 8000);
      return;
    }

    // En modo lÃ­nea la base son EXACTAMENTE las lÃ­neas que se tapsearon
    // (tapSyncLines). En modo palabra la base es el texto CAPTURADO al iniciar
    // la sesiÃ³n (tapSyncText), no el textarea actual: si la letra se edita a
    // mitad de sesiÃ³n los taps y las palabras ya no se desalinean.
    const textoEditorActual = (($("lyricsText")?.value || "").trim()
      ? $("lyricsText").value
      : ($("text")?.value || "")).trim();
    const textoBasePalabras = isWordMode
      ? ((typeof tapSyncManager.tapSyncText === "string" && tapSyncManager.tapSyncText.trim())
          ? tapSyncManager.tapSyncText
          : textoEditorActual)
      : "";
    if (isWordMode && textoBasePalabras.trim() !== textoEditorActual) {
      console.log("â„¹ï¸ Modo palabra: se usa el texto capturado al iniciar los taps (el editor cambiÃ³ durante la sesiÃ³n).");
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
    // isWordMode ya se calculÃ³ arriba (se usa para elegir baseWords).

    if (isWordMode) {
      const timestampsTaps = tapSyncManager.tapSyncTimestamps;
      const partsTaps = tapSyncManager.tapSyncParts;
      timedWords = baseWords.map((word, index) => {
        const startTime = timestampsTaps[index] || 0;
        // Usar una duraciÃ³n fija corta para cada palabra en lugar del start
        // de la siguiente, para respetar silencios entre palabras.
        const endTime = startTime + 0.3;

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
        // La Ãºltima lÃ­nea no tiene siguiente tap. Antes se comprimÃ­a al
        // intervalo medio, asÃ­ que sus Ãºltimas palabras podÃ­an quedar antes de
        // donde realmente se cantaban. Usar la duraciÃ³n real del audio; el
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
      status.textContent = "Estado: detectando notas por palabra desde la voz seleccionada... ðŸŽµ";
    }

    // E3: fuente EXPLÃCITA del anÃ¡lisis de pitch. Prioridad: la voz cargada
    // en Estudio. Si no hay voz, preguntar al usuario antes de continuar con la
    // nota por defecto (nunca usar silenciosamente la pista como fuente).
    // Si los taps se hicieron sobre la PISTA y hay voz, se pregunta de forma
    // explÃ­cita: si pista y voz no comparten timeline, las notas se desplazan.
    const fuenteTaps = tapSyncManager.tapSyncSource || "auto";
    let audioSourceForPitch = selectedVoiceBlob;
    let analisisSobreVoz = !!selectedVoiceBlob;

    if (audioSourceForPitch && fuenteTaps === "pista") {
      const analizarVoz = await confirmDialog(
        "Los taps se hicieron sobre la PISTA y las notas se analizan desde la VOZ cargada.\n\nSi la voz y la pista no empiezan/terminan igual, las notas quedarÃ¡n desplazadas.\n\nÂ¿Analizar la voz con estos tiempos? (No = nota por defecto Do4 / MIDI 60)",
        { okText: "SÃ­, analizar la voz", cancelText: "No, nota por defecto" }
      );
      if (!analizarVoz) {
        audioSourceForPitch = null;
        analisisSobreVoz = false;
      }
    } else if (!audioSourceForPitch) {
      const continuarConDefecto = await confirmDialog(
        "Â¿No hay una voz cargada en el Estudio? Â¿Continuar la sincronizaciÃ³n con la nota por defecto (Do4 / MIDI 60)?",
        { okText: "SÃ­, continuar", cancelText: "Cancelar" }
      );
      if (!continuarConDefecto) {
        if (status) status.textContent = "Estado: sincronizaciÃ³n cancelada: no hay voz para analizar.";
        return;
      }
      audioSourceForPitch = item.file_url || item.audioBlob || null;
      analisisSobreVoz = item.type === "voz";
    }

    // El recorte al tramo con voz real solo es vÃ¡lido si los taps y el audio
    // analizado comparten timeline; con taps sobre pista y anÃ¡lisis de voz se
    // desactivarÃ­a (recortarÃ­a usando la lÃ­nea de tiempo equivocada).
    const fuentesDesalineadas = fuenteTaps === "pista" && analisisSobreVoz;
    const analyzedWords = await analyzePitchForTimedWords(audioSourceForPitch, timedWords, {
      // En modo lÃ­nea los tiempos de palabra son estimados; recortarlos al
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

    // ðŸ” ValidaciÃ³n automÃ¡tica de tiempos: negativos, orden, duraciÃ³n y solapamiento
    const validacion = validarYCorregirTiempos(finalWords) || { words: [], problemas: [] };
    const palabrasValidas = validacion.words;
    const problemasTiempo = validacion.problemas;

    let palabrasAGuardar = palabrasValidas;

    if (problemasTiempo && problemasTiempo.length > 0) {
      const resumenProblemas = problemasTiempo
        .slice(0, 10)
        .map((p) => `â€¢ ${p.palabra}: ${p.problema} â†’ ${p.sugerencia}`)
        .join("\n");
      const mas = problemasTiempo.length > 10 ? `\nâ€¦ y ${problemasTiempo.length - 10} mÃ¡s` : "";

      const corregir = await confirmDialog(
        `âš ï¸ Se detectaron ${problemasTiempo.length} problemas de tiempo en las palabras:\n\n${resumenProblemas}${mas}\n\nÂ¿Aplicar correcciÃ³n automÃ¡tica antes de guardar?`,
        { okText: "SÃ­, corregir y guardar", cancelText: "Guardar sin corregir" }
      );

      if (!corregir) {
        palabrasAGuardar = finalWords; // usar originales sin corregir
      }
    }

    const karaokeSegments = groupWordsToKaraokeSegments(palabrasAGuardar);

    // B6: textSegments guarda SEGMENTOS (con .text/.renglon/.words), no una
    // lista plana de palabras: con la lista plana, el fallback de startTapSync
    // reescribÃ­a el textarea con una palabra por lÃ­nea (en modo lÃ­nea cada
    // palabra pasaba a ser un tap/segmento).
    // M-T3 / O-T5: no sobrescribir textSegments de ediciÃ³n con los segmentos
    // generados; los guarda aparte para no corromper el texto base de la sesiÃ³n.
    const karaokeSegmentsGenerados = karaokeSegments;

    // (pistaFuente / sourceTrackId / fileUrlFinal / filePathFinal ya se
    // resolvieron y validaron antes del anÃ¡lisis de pitch).

    // E2: crear un KARAOKE NUEVO (fila separada) reutilizando el audio de la
    // pista. Nunca convertimos ni sobrescribimos la fila original de pista/voz/
    // texto: eso destruÃ­a la fuente original y mezclaba registros distintos.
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
    // voiceRef/sourceTrackId y enviarlas como claves sueltas hacÃ­a fallar el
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
      tapModeStyle: tapSyncManager.tapSyncModeType,
      file_url: fileUrlFinal,
      file_path: filePathFinal,
      metadata: metadataKaraoke
    };

    let idAplicado = null;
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
    // pero SOLO si el karaoke aplicado es el que estÃ¡ cargado en Karaoke.
    // Se envuelve en try/catch para que un error de dibujo no rompa el flujo
    // de guardado (toast de Ã©xito, renderLibrary, limpieza de sesiÃ³n, etc.).
    if (idAplicado != null) {
      refrescarMonitorSiCargado(idAplicado, karaokeSegments);
    }

    if (status) {
      status.textContent = "Estado: Â¡Karaoke generado con tiempos y notas automÃ¡ticas! âœ…";
    }

    console.log("âœ… Karaoke generado con pitch automÃ¡tico por palabra.", {
      totalWords: finalWords.length,
      totalSegments: karaokeSegments.length,
      mode: tapSyncManager.tapSyncModeType,
      actualizado: !!karaokeExistente,
      sourceTrackId
    });

    if (myFinishSeq !== finishTapSeq) return;
    await renderLibrary("todos");

    toast("âœ… Â¡SincronizaciÃ³n completada!\n\nSe guardaron los tiempos y las notas automÃ¡ticas por palabra.", "ok");

    // E2: limpiar el storage SOLO en Ã©xito. Antes iba en el finally y un fallo
    // transitorio de red borraba los taps, haciendo imposible reintentar.
    limpiarTapSyncSessionStorage();

  } catch (error) {
    console.error("Error al finalizar sincronizaciÃ³n:", error);
    if (status) status.textContent = "Estado: Error al guardar la sincronizaciÃ³n";
    toast("âŒ Error al aplicar taps y analizar pitch: " + error.message + "\n\nTus taps se conservan: pulsa \"Reintentar con los taps guardados\" o \"Empezar de cero\".", "error", 8000);
    // E2: en error se CONSERVAN los taps. Se persiste el estado actual (con
    // timestamps) para que sobreviva a una recarga; loadFromStorage() ya
    // restaura sesiones finalizadas. "Reintentar" ya NO llama a cancel().
    try {
      tapSyncManager.saveToStorage();
      updateTapSyncEditPanel();
    } catch (e) {}
  } finally {
    finishTapEnCurso = false;
    setBotonesAplicarTaps(false);
  }
}

// Devuelve el estado actual de la sesiÃ³n de tap-sync (Ãºtil para editar desde UI externa)
export function obtenerEstadoTap() {
  return tapSyncManager.getState();
}

// ==========================================
// ðŸ¦¤ B12 (2026-12-19): se eliminaron validateStateLegacy() y finishLegacy()
// (fallbacks inalcanzables: tapSyncManager es una constante de mÃ³dulo con
// validateState() y finish()). Quedan solo las rutas del TapSyncManager.
// ==========================================

// Exponer globalmente para cloudflare-storage.js (script no-module)
window.segmentarTextoPlano = segmentarTextoPlano;
window.tapSyncManager = tapSyncManager;

/**
 * AUTO-CARGA EN ESTUDIO: refresca el selector correspondiente y 
 * carga el Ã­tem reciÃ©n subido a la Biblioteca para usar sin buscarlo.
 * @param {string} type - "pista" | "voz" | "texto" / "letra"
 * @param {string} id - id del Ã­tem reciÃ©n guardado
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
    console.warn("âš ï¸ No se pudo auto-cargar en Estudio:", e);
  }
}

function hasOptionValue(select, id) {
  for (const option of select.options) {
    if (String(option.value) === String(id)) return true;
  }
  return false;
}

/**
 * Convierte automÃ¡ticamente karaokes existentes de "modo lÃ­nea" a "modo palabra",
 * analizando la voz para detectar dÃ³nde empieza cada palabra.
 * No requiere hacer taps manuales. Descarga un backup antes de modificar.
 */
export async function convertirKaraokesLineaAPalabraExistentes(repetirTodos = false) {
  console.log("ðŸŽ¼ [estudio.js] convertirKaraokesLineaAPalabraExistentes iniciado", { repetirTodos });
  // MEJORA-3: candado compartido con reprocesar/restaurar/auditar.
  if (reprocesandoKaraokes) {
    toast("â³ Ya hay otra operaciÃ³n masiva de karaokes en curso.", "warn");
    return;
  }
  reprocesandoKaraokes = true;
  const btn = $("convertirKaraokesLineaAPalabraBtn");
  const textoOriginal = btn?.textContent || "Convertir karaokes existentes";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Convirtiendoâ€¦";
  }

  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("â„¹ï¸ No hay karaokes guardados para convertir.", "info");
      return;
    }

    // Identificar los que estÃ¡n en modo lÃ­nea (o sin modo definido)
    const enModoLinea = karaokes.filter((k) =>
      String(k.tapModeStyle || "").toLowerCase() === "linea" || !k.tapModeStyle
    );
    const yaPalabra = karaokes.length - enModoLinea.length;

    // Mostrar modal de selecciÃ³n: el usuario elige quÃ© karaokes convertir.
    // Con "Repetir a todos" marcado (A7), el modal preselecciona TODOS.
    const seleccionados = await seleccionarKaraokesParaConvertir(karaokes, repetirTodos);
    if (!seleccionados) {
      // Usuario cancelÃ³
      if (btn) {
        btn.disabled = false;
        btn.textContent = textoOriginal;
      }
      return;
    }
    const karaokesAProcesar = seleccionados;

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
        <strong>ðŸ“Š Resumen:</strong><br>
        Total karaokes: ${karaokes.length}<br>
        ðŸ”„ En modo LÃ­nea (a convertir): ${enModoLinea.length}<br>
        âœ… Ya en modo Palabra: ${yaPalabra}<br>
        ðŸŽ¤ Con voz emparejada: ${conVoz}<br>
        âš ï¸ Sin voz emparejada: ${sinVoz}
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
          "<strong>âš ï¸ Sin voz emparejada (se omitirÃ¡n a menos que uses audio del karaoke):</strong><br>" +
          // H4: escapar nombres â€” vienen de Supabase (BD compartida): XSS almacenado.
          sinVozNombres.map((n) => "â€¢ " + escapeHTML(n)).join("<br>");
      } else {
        sinVozListEl.style.display = "none";
        sinVozListEl.innerHTML = "";
      }
    }

    const mensajeRepetir = repetirTodos
      ? `ðŸ”„ ${karaokesAProcesar.length} karaokes se reprocesarÃ¡n (todos los que tienen letras).\n`
      : `ðŸ”„ ${enModoLinea.length} estÃ¡n en modo LÃ­nea (o sin modo definido).\n`;

    const continuar = await confirmDialog(
      `Se encontraron ${karaokes.length} karaokes guardados.\n\n` +
      `${repetirTodos ? "Repitiendo proceso en todos los karaokes.\n\n" : ""}` +
      `${mensajeRepetir}` +
      `âœ… ${conVoz} tienen una voz emparejada para analizar.\n` +
      `âš ï¸ ${sinVoz} no tienen voz emparejada.\n` +
      `âœ… Ya estÃ¡n en modo Palabra: ${yaPalabra}.\n\n` +
      `Â¿Convertir los ${karaokesAProcesar.length} karaokes a modo Palabra?`,
      { okText: "SÃ­, convertir", cancelText: "Cancelar" }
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
        `Hay ${sinVoz} karaokes sin voz emparejada.\n\nÂ¿Quieres intentar tambiÃ©n con el audio del propio karaoke?`,
        { okText: "SÃ­, intentar con audio del karaoke", cancelText: "No, omitirlos" }
      );
    }

    const aProcesar = plan.filter(({ karaoke, voz }) => {
      if (voz && (voz.file_url || voz.audioBlob)) return true;
      if (!usarAudioKaraoke) return false;
      return !!(karaoke.file_url || karaoke.audioBlob);
    });

    if (!aProcesar.length) {
      toast("âš ï¸ No hay karaokes procesables: falta fuente de audio.", "warn");
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de modificar
    const quiereBackup = await confirmDialog(
      "Â¿Descargar copia de seguridad antes de modificar?",
      { okText: "SÃ­, descargar backup", cancelText: "No, continuar sin backup" }
    );
    if (quiereBackup) {
      descargarBackupKaraokes(aProcesar.map((p) => p.karaoke));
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

      setReprocessStatus(`ðŸŽ¼ ${i + 1}/${aProcesar.length}: ${karaoke.name} (${fuenteNombre})â€¦`);

      try {
        const words = flattenKaraokeWords(karaoke.lyrics);
        if (!words.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: sin palabras`);
          continue;
        }

        // Validar tiempos de lÃ­nea (no start=0 en mÃ¡s del 50 %)
        const sinTiempo = words.filter((w) => w.start === 0).length;
        if (sinTiempo > words.length * 0.5) {
          omitidos++;
          detalles.push(`${karaoke.name}: tiempos invÃ¡lidos, requiere re-sincronizar`);
          continue;
        }

        // Decodificar audio a mono
        const { monoData, sampleRate } = await decodeAudioBlobToMono(audioSource);
        const audioDuration = monoData.length / sampleRate;

        // Agrupar palabras por renglÃ³n (cada renglÃ³n = una lÃ­nea)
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

          // Recortar al tramo realmente cantado
          const span = findLineVoicedSpan(monoData, sampleRate, startLine, endLine);
          const spanStart = span ? span.start : startLine;
          const spanEnd = span ? span.end : endLine;
          const spanDuration = spanEnd - spanStart;

          // Si las palabras del renglÃ³n ya tienen tiempos reales vÃ¡lidos,
          // respetarlos en lugar del anÃ¡lisis RMS (que los sobreescribe).
          // M10: con `some` bastaba UNA palabra vÃ¡lida para copiar en crudo el
          // renglÃ³n entero, incluidas las normalizadas a start=0/endâ‰ˆ0 (barra
          // fantasma en t=0 y orden alterado). Ahora exige TODAS vÃ¡lidas; si
          // falta alguna, el renglÃ³n cae al reparto RMS de abajo.
          const tieneTiemposReales = palabrasLinea.length > 0 && palabrasLinea.every(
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
            // Sin voz detectable: usar duraciones mÃ­nimas vÃ¡lidas (0.2s + 0.05s gap)
            // en lugar de reparto proporcional que creaba duraciones imposibles.
            const estimated = estimateWordWindowsFromLine(
              palabrasLinea.map((w) => ({ ...w, start: startLine, end: endLine })),
              startLine,
              endLine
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

          // Detectar lÃ­mites de palabra por energÃ­a (RMS)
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
            // Sin frames RMS: usar duraciones mÃ­nimas vÃ¡lidas (0.2s + 0.05s gap)
            const estimated = estimateWordWindowsFromLine(
              textosLinea.map((txt) => ({ text: txt, word: txt, start: spanStart, end: spanEnd })),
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

          const limits = [startSample];
          for (let f = 1; f < rmsFrames.length - 1; f++) {
            const prev = rmsFrames[f - 1].rms;
            const curr = rmsFrames[f].rms;
            const next = rmsFrames[f + 1].rms;
            if (curr < threshold && curr <= prev && curr <= next) {
              limits.push(rmsFrames[f].offset);
            }
          }
          limits.push(endSample);

          if (limits.length - 1 < textosLinea.length) {
            // Pocos segmentos detectados: usar duraciones mÃ­nimas vÃ¡lidas (0.2s + 0.05s gap)
            const estimated = estimateWordWindowsFromLine(
              textosLinea.map((txt) => ({ text: txt, word: txt, start: spanStart, end: spanEnd })),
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

          // Ajustar nÃºmero de segmentos al nÃºmero de palabras
          if (segmentos.length > textosLinea.length) {
            const extra = segmentos.length - textosLinea.length;
            for (let e = 0; e < extra; e++) {
              segmentos[segmentos.length - 2 - e].end = segmentos[segmentos.length - 1 - e].end;
            }
            segmentos.length = textosLinea.length;
          }

          while (segmentos.length < textosLinea.length) {
            const last = segmentos.pop();
            const mid = (last.start + last.end) / 2;
            segmentos.push({ start: last.start, end: mid });
            segmentos.push({ start: mid, end: last.end });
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

        // Detectar pitch por palabra
        const audioController = getAudioController();
        const analyzedWords = await analyzePitchForTimedWords(audioSource, baseWords, {
          trimLineSilence: false // ya recortamos con findLineVoicedSpan
        }) || [];

        // ðŸ” ValidaciÃ³n automÃ¡tica de tiempos en karaoke existente (corrige sin preguntar en lote)
        const validacion = validarYCorregirTiempos(analyzedWords) || { words: [], problemas: [] };
        const palabrasValidas = validacion.words;
        const problemasTiempo = validacion.problemas;
        if (problemasTiempo.length > 0) {
          detalles.push(`${karaoke.name}: ${problemasTiempo.length} problema(s) de tiempo corregido(s)`);
          console.warn(`âš ï¸ [convertirKaraokesLineaAPalabraExistentes] ${karaoke.name}:`, problemasTiempo);
        }

        const karaokeSegments = groupWordsToKaraokeSegments(palabrasValidas);

        if (!karaokeSegments.length) {
          omitidos++;
          detalles.push(`${karaoke.name}: no se generaron segmentos`);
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
        // el que estÃ¡ cargado (si no, el pentagrama quedarÃ­a con letra ajena).
        refrescarMonitorSiCargado(karaoke.id, karaokeSegments);

        actualizados++;
      } catch (err) {
        fallidos++;
        detalles.push(`${karaoke.name}: ${err.message}`);
        console.warn(`âš ï¸ No se pudo convertir "${karaoke.name}":`, err);
      }
    }

    const resumen =
      `ConversiÃ³n terminada.\n\n` +
      `âœ… Convertidos: ${actualizados}\n` +
      `âš ï¸ Omitidos: ${omitidos}\n` +
      `âŒ Fallidos: ${fallidos}` +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\nâ€¦ y ${detalles.length - 8} mÃ¡s (ver consola)` : ""}`
        : "");

    console.log("ðŸŽ¼ ConversiÃ³n lÃ­neaâ†’palabra:", { actualizados, omitidos, fallidos, detalles });
    setReprocessStatus(`âœ… ${actualizados} convertidos Â· âš ï¸ ${omitidos} omitidos Â· âŒ ${fallidos} fallidos`);

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    toast(
      actualizados ? `âœ… ${actualizados} karaokes convertidos` : "âš ï¸ No se convirtiÃ³ ningÃºn karaoke",
      actualizados ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (e) {
      console.warn("No se pudo refrescar la biblioteca tras la conversiÃ³n:", e);
    }
  } catch (err) {
    console.error("âŒ Error en conversiÃ³n lÃ­neaâ†’palabra:", err);
    setReprocessStatus(`âŒ Error: ${err.message}`);
    toast(`âŒ No se pudo convertir: ${err.message}`, "error", 6000);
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
 * duraciÃ³n invÃ¡lida y solapamientos entre palabras. Corrige automÃ¡ticamente
 * y guarda el resultado.
 */
export async function auditarYCorregirKaraokesExistentes() {
  // MEJORA-3: candado compartido con reprocesar/restaurar/convertir.
  if (reprocesandoKaraokes) {
    toast("â³ Ya hay otra operaciÃ³n masiva de karaokes en curso.", "warn");
    return;
  }
  reprocesandoKaraokes = true;
  const btn = $("auditarKaraokesExistentesBtn");
  const statsEl = $("auditarKaraokesStats");
  const textoOriginal = btn?.textContent || "Auditar y corregir karaokes ya hechos";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Auditandoâ€¦";
  }
  if (statsEl) statsEl.innerHTML = "";

  try {
    const todos = await getAllLibraryItemsFromSupabase();
    const karaokes = (todos || []).filter((it) =>
      it && it.type === "karaoke" && lyricsComoArray(it.lyrics).length > 0
    );

    if (!karaokes.length) {
      toast("â„¹ï¸ No hay karaokes guardados para auditar.", "info");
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

      // Detectar karaokes en modo "lÃ­nea" aunque no tengan problemas de tiempo.
      // Necesitan conversiÃ³n a modo "palabra" para que el pentagrama dibuje
      // palabra por palabra en lugar de lÃ­nea por lÃ­nea.
      const esModoLinea = karaoke.tapModeStyle === "linea" || !karaoke.tapModeStyle;

      resultados.push({
        karaoke,
        palabras: validacionPost.words, // usar palabras ya validadas tras segmentaciÃ³n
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

    // Mostrar estadÃ­sticas visibles
    if (statsEl) {
      statsEl.innerHTML = `
        <strong>ðŸ” AuditorÃ­a completada:</strong><br>
        Total karaokes: ${resultados.length}<br>
        âœ… Sin problemas: ${sinProblemas}<br>
        âš ï¸ Con problemas de tiempo: ${conProblemasTiempo}<br>
        ðŸ”„ En modo LÃ­nea (a convertir a Palabra): ${enModoLinea}<br>
        ðŸ”§ Problemas de tiempo detectados en total: ${totalProblemas}<br>
        ${totalNoCorregibles > 0 ? `âš ï¸ De estos, ${totalNoCorregibles} no se pueden corregir automÃ¡ticamente (requieren re-sincronizaciÃ³n manual)` : ""}
      `;
    }

    if (conProblemas === 0) {
      toast("âœ… Todos los karaokes estÃ¡n en modo Palabra y tienen tiempos correctos. No hay nada que corregir.", "ok", 5000);
      return;
    }

    const listaProblemas = resultados
      .filter((r) => r.tieneProblemas)
      .map((r) => {
        const muestra = r.problemas.slice(0, 3).map((p) => `â€¢ ${p.palabra}: ${p.problema}`).join("\n");
        const mas = r.problemas.length > 3 ? `\nâ€¦ y ${r.problemas.length - 3} mÃ¡s` : "";
        return `ðŸŽµ ${r.karaoke.name}: ${r.problemas.length} problema(s)${mas}\n${muestra}`;
      })
      .join("\n\n");

    const listaModoLinea = resultados
      .filter((r) => r.esModoLinea)
      .map((r) => `ðŸŽµ ${r.karaoke.name} (modo LÃ­nea â†’ se convertirÃ¡ a Palabra)`)
      .join("\n");

    // E-4 / M-E2: separar confirmaciones â€” corregir tiempos vs convertir modo lÃ­nea
    const soloProblemasTiempo = resultados.filter((r) => r.problemas.length > 0);
    const soloProblemasNoCorregibles = resultados.filter(
      (r) => r.noCorregibles.length > 0 && r.corregibles.length === 0
    );
    const soloModoLinea = resultados.filter((r) => r.esModoLinea && r.problemas.length === 0);

    // ConfirmaciÃ³n 1: corregir problemas de tiempo (solo los corregibles automÃ¡ticamente)
    let corregirTiempos = true;
    if (soloProblemasTiempo.length > 0) {
      const soloCorregibles = soloProblemasTiempo.filter((r) => r.corregibles.length > 0);
      const msgNoCorregibles = soloProblemasNoCorregibles.length > 0
        ? `\n\nâš ï¸ ${soloProblemasNoCorregibles.length} karaoke(s) solo tienen problemas que NO se pueden corregir automÃ¡ticamente (requieren re-sincronizaciÃ³n manual desde el Estudio).`
        : "";
      corregirTiempos = await confirmDialog(
        `âš ï¸ ${soloProblemasTiempo.length} karaoke(s) con ${totalProblemas} problema(s) de tiempo detectado(s):\n` +
        `   â€¢ ${totalCorregibles} corregibles automÃ¡ticamente` +
        (totalNoCorregibles > 0 ? `   â€¢ ${totalNoCorregibles} requieren re-sincronizaciÃ³n manual\n` : "\n") +
        `${listaProblemas.slice(0, 500)}${listaProblemas.length > 500 ? "\nâ€¦" : ""}${msgNoCorregibles}\n\n` +
        `Â¿Corregir y guardar los ${soloCorregibles.length} karaoke(s) con problemas corregibles?`,
        { okText: "SÃ­, corregir tiempos", cancelText: "No, omitir correcciÃ³n de tiempos" }
      );
    }

    // ConfirmaciÃ³n 2: convertir modo lÃ­nea a palabra
    let convertirPalabra = false;
    if (enModoLinea > 0) {
      convertirPalabra = await confirmDialog(
        `ðŸ”„ ${enModoLinea} karaoke(s) estÃ¡n en modo LÃ­nea y se convertirÃ¡n a modo Palabra.\n\n` +
        `${listaModoLinea.slice(0, 500)}${listaModoLinea.length > 500 ? "\nâ€¦" : ""}\n\n` +
        `Â¿Convertir estos ${enModoLinea} karaoke(s) a modo Palabra?`,
        { okText: "SÃ­, convertir a Palabra", cancelText: "No, omitir conversiÃ³n" }
      );
    }

    if (!corregirTiempos && !convertirPalabra) {
      return;
    }

    // Preguntar si quiere descargar copia de seguridad antes de modificar
    const quiereBackup = await confirmDialog(
      "Â¿Descargar copia de seguridad antes de modificar?",
      { okText: "SÃ­, descargar backup", cancelText: "No, continuar sin backup" }
    );

    // Lista de karaokes a procesar:
    // - Los que tienen problemas corregibles: se guardan con tiempos corregidos.
    // - Los que solo tienen problemas no corregibles: se notifican pero no se
    //   pueden "corregir" automÃ¡ticamente; requieren re-sincronizaciÃ³n manual.
    const aCorregirConCorregibles = resultados.filter((r) => r.corregibles.length > 0);
    const aSoloNoCorregibles = resultados.filter(
      (r) => r.noCorregibles.length > 0 && r.corregibles.length === 0
    );
    const aModoLinea = resultados.filter((r) => r.esModoLinea);

    const aCorregir = [...aCorregirConCorregibles, ...aModoLinea.filter((r) => !aCorregirConCorregibles.includes(r))];

    if (quiereBackup) {
      descargarBackupKaraokes(aCorregir.map((r) => r.karaoke));
    }

    let corregidos = 0;
    let convertidos = 0;
    let fallidos = 0;
    let noCorregiblesCount = 0;
    const detalles = [];
    const MAX_INTENTOS = 3;

    // Procesar secuencialmente (uno tras otro) para no saturar Supabase
    for (let i = 0; i < aCorregir.length; i++) {
      const r = aCorregir[i];
      let exito = false;
      let ultimoError = "error desconocido";

      for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
        try {
          // Las palabras ya estÃ¡n validadas (antes y despuÃ©s de segmentaciÃ³n)
          const karaokeSegments = groupWordsToKaraokeSegments(r.palabras);

          if (!karaokeSegments.length) {
            ultimoError = "no se generaron segmentos";
            continue;
          }

          await updateLibraryItemsFromSupabase(r.karaoke.id, {
            lyrics: karaokeSegments,
            transcription: karaokeSegments,
            isSincronizada: true,
            isReadyKaraoke: true,
            // Tras corregir tiempos vÃ¡lidos por palabra, el modo deja de ser "lÃ­nea"
            tapModeStyle: r.karaoke.tapModeStyle === "linea" ? "palabra" : (r.karaoke.tapModeStyle || "palabra")
          });

          // M1/M9: refrescar el monitor tras corregir cada karaoke, solo si es
          // el que estÃ¡ cargado (si no, el pentagrama quedarÃ­a con letra ajena).
          refrescarMonitorSiCargado(r.karaoke.id, karaokeSegments);

          if (r.corregibles.length > 0) corregidos++;
          if (r.esModoLinea) convertidos++;
          exito = true;
          break;
        } catch (err) {
          ultimoError = err.message;
          console.warn(`âš ï¸ Intento ${intento} fallÃ³ para "${r.karaoke.name}":`, err);
          if (intento < MAX_INTENTOS) {
            await new Promise(resolve => setTimeout(resolve, 500 * intento)); // retraso exponencial
          }
        }
      }

      if (exito) {
      } else {
        fallidos++;
        detalles.push(`${r.karaoke.name}: ${ultimoError}`);
      }

      // Actualizar progreso visible tras cada karaoke
      setReprocessStatus(`ðŸ”§ Procesando ${i + 1}/${aCorregir.length}: ${r.karaoke.name}`);
    }

    // Contar karaokes que solo tienen problemas no corregibles (no se pudieron tocar)
    noCorregiblesCount = aSoloNoCorregibles.length;

    // E-1 / M-E4: re-auditorÃ­a automÃ¡tica para mostrar que los problemas se resolvieron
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
      console.warn("No se pudo re-auditar automÃ¡ticamente:", e);
    }

    const resumen =
      `Procesamiento terminado.\n\n` +
      `âœ… Tiempos corregidos: ${corregidos}\n` +
      `ðŸ”„ Convertidos a Palabra: ${convertidos}\n` +
      `âŒ Fallidos: ${fallidos}` +
      (noCorregiblesCount > 0 ? `\nâš ï¸ ${noCorregiblesCount} karaoke(s) con problemas NO corregibles (requieren re-sincronizaciÃ³n manual desde el Estudio)` : "") +
      (problemasRestantes > 0 ? `\nâš ï¸ Problemas de tiempo corregibles restantes: ${problemasRestantes}` : "") +
      (noCorregiblesRestantes > 0 ? `\nâš ï¸ Problemas NO corregibles restantes: ${noCorregiblesRestantes}` : "") +
      (problemasRestantes === 0 && noCorregiblesRestantes === 0 ? "\nâœ… Todos los problemas de tiempo corregibles se resolvieron" : "") +
      (detalles.length
        ? `\n\nDetalles:\n${detalles.slice(0, 8).join("\n")}${detalles.length > 8 ? `\nâ€¦ y ${detalles.length - 8} mÃ¡s (ver consola)` : ""}`
        : "");

    console.log("ðŸ” [estudio.js] AuditorÃ­a y correcciÃ³n:", {
      corregidos,
      convertidos,
      fallidos,
      noCorregiblesCount,
      problemasRestantes,
      noCorregiblesRestantes,
      detalles
    });
    setReprocessStatus(
      `âœ… ${corregidos} corregidos Â· ðŸ”„ ${convertidos} convertidos Â· âŒ ${fallidos} fallidos` +
      (noCorregiblesCount > 0 ? ` Â· âš ï¸ ${noCorregiblesCount} manual` : "")
    );

    await confirmDialog(resumen, { okText: "Entendido", cancelText: "Cerrar" });
    const msgNoCorregibles = noCorregiblesCount > 0
      ? ` Â· âš ï¸ ${noCorregiblesCount} requieren re-sincronizaciÃ³n manual`
      : "";
    toast(
      corregidos || convertidos
        ? `âœ… ${corregidos} corregidos Â· ðŸ”„ ${convertidos} convertidos${msgNoCorregibles}`
        : "âš ï¸ No se pudo corregir ningÃºn karaoke",
      corregidos || convertidos ? "ok" : "warn",
      6000
    );

    try {
      await renderLibrary("karaoke");
    } catch (e) {
      console.warn("No se pudo refrescar la biblioteca tras la auditorÃ­a:", e);
    }

  } catch (err) {
    console.error("âŒ Error en auditorÃ­a de karaokes:", err);
    setReprocessStatus(`âŒ Error: ${err.message}`);
    toast(`âŒ No se pudo auditar: ${err.message}`, "error", 6000);
  } finally {
    reprocesandoKaraokes = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  }
}

/**
 * Muestra un modal con checkboxes para que el usuario elija quÃ© karaokes
 * convertir a modo palabra. Devuelve el array de karaokes seleccionados
 * o null si el usuario cancela.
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
  titulo.textContent = "ðŸ”„ Convertir a palabra â€” elige quÃ© karaokes reprocesar";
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

  // Contenedor de botones rÃ¡pidos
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
    const modo = String(k.tapModeStyle || "").toLowerCase() === "linea" || !k.tapModeStyle ? "LÃ­nea" : "Palabra";
    const colorModo = modo === "LÃ­nea" ? "#f59e0b" : "#22c55e";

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
    // Por defecto, solo los de LÃ­nea. Con "Repetir a todos" (A7): TODOS preseleccionados.
    cb.checked = repetirTodos || modo === "LÃ­nea";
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

  // Botones de acciÃ³n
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

  // FunciÃ³n para limpiar
  const limpiar = () => {
    document.body.removeChild(overlay);
  };

  // Promesa que se resuelve con los seleccionados o null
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
      resolve(sel.length > 0 ? sel : null);
    };
    // Clic fuera del modal tambiÃ©n cancela
    overlay.onclick = (e) => {
      if (e.target === overlay) {
        limpiar();
        resolve(null);
      }
    };
  });

  return resultado;
}




