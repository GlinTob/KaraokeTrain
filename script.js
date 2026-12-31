import { $, toast, safeAdd } from "./modules/utils.js?v=2";

// Referencia de versión para el worklet de pitch-shifter, cargado dinámicamente
// desde modules/worklets.js (resolveWorkletUrl). Esta entrada mantiene sincronizado
// el mapa de versiones con scripts/check-versions.cjs ya que el worklet no se
// importa estáticamente aquí.
new URL("./modules/pitch-shifter-processor.js?v=13", import.meta.url);

// FIX #18: se eliminó la copia local de safeAdd (no idempotente, duplicaba
// listeners). Ahora se usa el de utils.js (idempotente por WeakMap).

// B: se retiró `export const state` (instrumentalUrl/letraLrc/isRecording):
// nadie lo importaba en todo el proyecto (código muerto que sugiere un estado
// que en realidad vive en estudio.js/karaoke.js).

// FIX #6: eliminada la variable local `autoScrollEnabled` que duplicaba la de
// `estudio.js?v=22`. Ahora el botón consulta el estado real via `toggleAutoScrollEstudio()`
// (que retorna el valor actualizado) para evitar desincronización en hot-reload
// o reimportaciones del módulo.

// ============================================
// ðŸš€ ENRUTADOR DINÁMICO Y DESCARGA BAJO DEMANDA (LAZY IMPORT)
// ============================================
// Limpieza al salir de un tab: detiene audios/mics/renders que de otro modo
// seguirían vivos en segundo plano (grabación karaoke, mic del afinador,
// guía sonando, render offline de tono, test de mics).
let currentTabId = null;
// Puerta anti-carreras: clics rápidos a tabs disparan showTab concurrentes;
// el init tardío de un tab anterior no debe ejecutarse sobre el tab actual.
let navSeq = 0;
// Inits que registran listeners: una sola vez (re-entrar duplicaba handlers).
const tabsIniciados = new Set();
// B: se retiró `window.supabaseReady` (código muerto: solo se escribía, nadie
// lo leía en todo el proyecto; el estado real vive en `db` de biblioteca.js).

async function cleanupTab(tabId, navAhora) {
  // V3: recibe el token de navegación. Si durante los awaits de abajo arranca
  // otra navegación, NO ejecutar el destroy: llegaría DESPUÉS de que la nueva
  // navegación re-inicializó el mismo tab (Aâ†’Bâ†’A rápido = tab destruido en vivo).
  try {
    if (tabId === "karaoke") {
      const { destroyKaraoke } = await import("./modules/karaoke.js?v=42");
      if (navAhora !== navSeq) return;
      // M2: esperar a que termine la limpieza (detiene la toma en vuelo con
      // await stopKaraokeRecording). Sin await, la nueva pestaña se
      // inicializaba CON el micrófono y el AudioContext de la anterior aún
      // abiertos, y la toma vieja podía publicar sobre la vista nueva.
      if (typeof destroyKaraoke === "function") await destroyKaraoke();
    } else if (tabId === "afinador") {
      const { destroyAfinador } = await import("./modules/afinador.js?v=3");
      if (navAhora !== navSeq) return;
      if (typeof destroyAfinador === "function") destroyAfinador();
    } else if (tabId === "cambiar-tono") {
      const { destroyCambiarTono } = await import("./modules/cambiar-tono.js?v=13");
      if (navAhora !== navSeq) return;
      if (typeof destroyCambiarTono === "function") destroyCambiarTono();
    } else if (tabId === "config") {
      const { destroyConfig } = await import("./modules/config.js?v=18");
      if (navAhora !== navSeq) return;
      if (typeof destroyConfig === "function") destroyConfig();
    } else if (tabId === "estudio") {
      // P11: el módulo Estudio expone su propia limpieza (invalida cargas en
      // vuelo, pausa reproductores y suelta el teclado de taps sin cancelar la
      // sesión).
      const { destroyEstudio } = await import("./modules/estudio.js?v=22");
      if (navAhora !== navSeq) return;
      if (typeof destroyEstudio === "function") destroyEstudio();
    } else if (tabId === "biblioteca") {
      // V2: pausar las previews del módulo (revocan blob URLs y apagan el
      // flag de reproducción) además de pausar los <audio> del DOM.
      try {
        const { pauseLibraryPreviews, cancelPendingSearch } = await import("./modules/biblioteca.js?v=12");
        if (navAhora !== navSeq) return;
        if (typeof pauseLibraryPreviews === "function") pauseLibraryPreviews();
        if (typeof cancelPendingSearch === "function") cancelPendingSearch();
      } catch (e) {}
      document.querySelectorAll("audio").forEach((a) => {
        try { a.pause(); } catch (e) {}
      });
    }
  } catch (e) {
    console.warn(`No se pudo limpiar el tab [${tabId}]:`, e);
  }
}

// Expuesto para módulos que no pueden importar script.js (importarlo pelado
// duplicaría la instancia y sus listeners).
window.showTab = showTab;
export async function showTab(tabId) {
  const originalTabId = String(tabId);
  const normalizedTabId = originalTabId.toLowerCase();
  // Token primero: si durante la limpieza arranca otra navegación, se aborta.
  const navAhora = ++navSeq;

  console.log(`\n[Navegación] [Navegación] Solicitando cambio a la pestaña: [${normalizedTabId.toUpperCase()}]`);

  if (currentTabId && currentTabId !== normalizedTabId) {
    await cleanupTab(currentTabId, navAhora);
    if (navAhora !== navSeq) return;
  }

  // M5: validar el target ANTES de quitar "active" — si el ID no existe, el
  // return de abajo dejaba TODAS las pestañas sin active (UI en blanco).
  const target = document.getElementById(normalizedTabId);
  if (!target) {
    console.warn(`[Aviso] No se encontró la pestaña con ID: ${normalizedTabId}`);
    return;
  }

  document.querySelectorAll(".tab").forEach(tab => tab.classList.remove("active"));
  target.classList.add("active");

  currentTabId = normalizedTabId;

  document.querySelectorAll(".sidebar button").forEach(btn => btn.classList.remove("active"));

  const btnMap = {
    config: "btnConfig",
    biblioteca: "btnBiblioteca",
    estudio: "btnEstudio",
    afinador: "btnAfinador",
    "cambiar-tono": "btnCambiarTono",
    karaoke: "btnKaraoke"
  };

  const activeBtn = document.getElementById(btnMap[normalizedTabId]);
  if (activeBtn) activeBtn.classList.add("active");

  // Si durante la limpieza arrancó otra navegación, abortar: el init tardío
  // no debe ejecutarse sobre el tab nuevo.
  if (navAhora !== navSeq) return;

  // Inits con listeners: una sola vez por sesión (re-entrar duplicaba handlers).
  const initUnaVez = (tab) => {
    if (tabsIniciados.has(tab)) return false;
    tabsIniciados.add(tab);
    return true;
  };

  try {
    if (normalizedTabId === "config") {
      console.log("âš™ï¸ [Lazy Load] Cargando configuraciones de hardware...");
      const { initSettings } = await import("./modules/config.js?v=18");
      if (navAhora !== navSeq) return;
      // P3: initSettings() cablea listeners una vez y refresca la lista de
      // micrófonos (una sola enumeración por entrada; antes showTab llamaba
      // además a loadAvailableMics() y se enumeraba dos veces).
      // M6: initSettings es async — sin .catch dejaba un rejection sin capturar.
      if (typeof initSettings === "function") {
        Promise.resolve(initSettings()).catch((err) =>
          console.warn("No se pudo initSettings:", err)
        );
      }
    } else if (normalizedTabId === "biblioteca") {
      console.log("[Lazy Load] [Lazy Load] Cargando visor de Base de Datos...");
      const { initBiblioteca, renderLibrary } = await import("./modules/biblioteca.js?v=12");
      if (navAhora !== navSeq) return;
      if (typeof initBiblioteca === "function" && initUnaVez("biblioteca")) {
        initBiblioteca();
      }
      // B1: sin esta llamada la primera visita mostraba solo el placeholder
      // hasta pulsar un filtro o escribir en el buscador.
      if (typeof renderLibrary === "function") await renderLibrary("todos");
      if (navAhora !== navSeq) return;
    } else if (normalizedTabId === "estudio") {
      console.log("[Lazy Load] [Lazy Load] Cargando entorno de sincronización y listados...");
      const { initEstudio, refreshStudioChecklist, reattachTapKeys, refreshStudioSelectors } = await import("./modules/estudio.js?v=22");
      if (navAhora !== navSeq) return;
      if (typeof initEstudio === "function" && initUnaVez("estudio")) {
        await initEstudio();
      }
      // E4: repoblar los selects en cada entrada (tras borrar o convertir un
      // ítem en Biblioteca, las opciones viejas quedaban obsoletas).
      if (typeof refreshStudioSelectors === "function") await refreshStudioSelectors();
      if (navAhora !== navSeq) return;
      if (typeof refreshStudioChecklist === "function") refreshStudioChecklist();
      // Si había taps en curso al salir, re-enganchar el teclado.
      if (typeof reattachTapKeys === "function") reattachTapKeys();
    } else if (normalizedTabId === "afinador") {
      console.log("[Lazy Load] [Lazy Load] Módulo Afinador Vocal listo.");
      const { initAfinadorUI } = await import("./modules/afinador.js?v=3");
      if (navAhora !== navSeq) return;
      if (typeof initAfinadorUI === "function") initAfinadorUI();
    } else if (normalizedTabId === "cambiar-tono") {
      console.log("[Lazy Load] [Lazy Load] Módulo Cambiar Tono listo.");
      const { initCambiarTono, loadPitchKaraokeOptions } = await import("./modules/cambiar-tono.js?v=13");
      if (navAhora !== navSeq) return;
      // T3: sin gate initUnaVez — destroyCambiarTono() (al salir del tab) limpia
      // los handlers (onchange = null); con el gate, la segunda entrada dejaba
      // los selects muertos. initCambiarTono es idempotente (solo re-engancha).
      if (typeof initCambiarTono === "function") initCambiarTono();
      if (typeof loadPitchKaraokeOptions === "function") await loadPitchKaraokeOptions();
    } else if (normalizedTabId === "karaoke") {
      console.log("[Lazy Load] [Lazy Load] Inicializando Canvas e Históricos de Canto...");
      const { loadTrackOptionsInKaraoke, loadKaraokeSong } = await import("./modules/karaoke.js?v=42");
      const { inicializarEscenarioDesdeMemoria } = await import("./modules/config.js?v=18");
      if (navAhora !== navSeq) return;

      if (typeof inicializarEscenarioDesdeMemoria === "function") inicializarEscenarioDesdeMemoria();
      if (typeof loadTrackOptionsInKaraoke === "function") await loadTrackOptionsInKaraoke();
      if (navAhora !== navSeq) return;

      const track = $("karaokeTrack");
      // Solo carga si el ID cambió desde la última carga (evita recargar
      // red en cada entrada al tab).
      const kid = track?.dataset.karaokeId;
      if (track && kid && track.dataset.loadedId !== kid && typeof loadKaraokeSong === "function") {
        await loadKaraokeSong(kid);
        if (navAhora !== navSeq) return;
        track.dataset.loadedId = kid;
      }
    }
  } catch (error) {
    console.error(`[Error] [Lazy Load Error] Falló el módulo [${normalizedTabId}]:`, error);
  }
}

// --- CONTROLADOR COMPARTIDO DEL MONITOR DE KARAOKE GRAPHICS ---
let _karaokeRenderPincel = null;
export async function drawKaraokeMonitor(currentTime, currentFreq, currentFreq2 = 0) {
  const canvas = $("karaokeCanvas");
  if (!canvas) return;

  // Cachear la referencia al renderizador para evitar un import dinámico por cada repintado
  if (!_karaokeRenderPincel) {
    const { drawKaraokeMonitor: renderPincel } = await import('./modules/karaoke.js?v=42');
    _karaokeRenderPincel = renderPincel;
  }
  if (typeof _karaokeRenderPincel === "function") {
    _karaokeRenderPincel(currentTime, currentFreq, currentFreq2);
  }
}

// ============================================
// ðŸ‘‹ BIENVENIDA (pantalla completa, primera vez)
// ============================================
const WELCOME_KEY = "karaokeTrain_bienvenidaVista";

function leerBienvenidaVista() {
  try {
    return localStorage.getItem(WELCOME_KEY) === "1";
  } catch (e) {
    return true;
  }
}

let welcomePaso = 0;
const WELCOME_TOTAL = 5;

function pintarPasoBienvenida() {
  document.querySelectorAll(".welcome-step").forEach((el) => {
    const n = Number(el.dataset.paso || 0);
    el.hidden = n !== welcomePaso;
  });
  document.querySelectorAll(".welcome-dots span").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.dot || 0) === welcomePaso);
  });
  const contador = $("welcomeContador");
  if (contador) contador.textContent = `Paso ${welcomePaso + 1} de ${WELCOME_TOTAL}`;
  const prev = $("welcomePrevBtn");
  const next = $("welcomeNextBtn");
  const empezar = $("welcomeStartBtn");
  const ultimo = welcomePaso === WELCOME_TOTAL - 1;
  if (prev) prev.disabled = welcomePaso === 0;
  if (next) next.hidden = ultimo;
  if (empezar) empezar.hidden = !ultimo;
}

function mostrarBienvenida() {
  const overlay = $("welcomeOverlay");
  if (!overlay) return;
  welcomePaso = 0;
  pintarPasoBienvenida();
  overlay.hidden = false;
  try {
    document.body.style.overflow = "hidden";
  } catch (e) {}
}

function ocultarBienvenida(marcarVista = true) {
  const overlay = $("welcomeOverlay");
  if (!overlay) return;
  overlay.hidden = true;
  try {
    document.body.style.overflow = "";
  } catch (e) {}
  if (marcarVista) {
    try {
      localStorage.setItem(WELCOME_KEY, "1");
    } catch (e) {}
  }
}

// Expuesta para reabrirla desde Configuración sin borrar la marca.
window.mostrarBienvenida = () => mostrarBienvenida();

function iniciarAplicacion() {
  console.log("[karaokeTrain] [karaokeTrain] El núcleo del sistema ha arrancado exitosamente.");
  if (!leerBienvenidaVista()) mostrarBienvenida();
  showTab("Config");
}

// ============================================
// DomContentLoaded — CAPA GENERAL DE INYECCIÓN DE EVENTOS
// ============================================
document.addEventListener("DOMContentLoaded", async () => {
  // --- INICIALIZACIÓN DE SUPABASE CON RETRY ---
  const initSupabaseWithRetry = async (retries = 8, delay = 500) => {
    for (let i = 0; i < retries; i++) {
      if (window.supabase) {
        try {
          const { initSupabase } = await import("./modules/biblioteca.js?v=12");
          if (typeof initSupabase === "function") {
            await initSupabase();
            console.log("âœ… Supabase inicializado correctamente.");
            return true;
          }
        } catch (err) {
          console.warn(`[Aviso] Intento ${i + 1} de inicializar Supabase falló:`, err);
        }
      }
      console.log(`[Esperando] Esperando a Supabase... (intento ${i + 1}/${retries})`);
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(delay * 1.5, 3000);
    }
    console.error("[Error] No se pudo inicializar Supabase tras varios intentos.");
    toast("No se pudo conectar con la base de datos. Revisa tu conexión y recarga.", "error", 6000);
    return false;
  };

  // FIX #5: NO esperamos al retry en frío. Antes, un fallo del CDN de
  // Supabase (o del integrity) dejaba la app muerta ~16 s: sin listeners del
  // sidebar, sin tema y sin bienvenida. El retry pasa a segundo plano y los
  // módulos que necesitan DB esperan por su cuenta (initSupabase reintentará).
  initSupabaseWithRetry().catch((e) => console.warn("Retry de Supabase abortado:", e));


  // FIX #20: localStorage protegido con try/catch (modo incógito/privado puede
  // lanzar SecurityError y dejar la app muerta en el arranque).
  let temaGuardado = "oscuro";
  try {
    temaGuardado = localStorage.getItem("karaokeTrain_theme") || "oscuro";
  } catch (e) {
    console.warn("localStorage no disponible, usando tema por defecto.", e);
  }
  document.documentElement.setAttribute("data-theme", temaGuardado);
  document.body.setAttribute("data-theme", temaGuardado);

  // El tema/escenario del karaoke no aplica clases a un teleprompter DOM:
  // el escenario se refleja en el canvas (paleta por frame) vía
  // karaokeStageThemeCache y en el evento "karaokeThemeChanged".

  const karaokePlayer = $("karaokeTrack") || $("trackPlayer");
  if (karaokePlayer) {
    // M4 (auditoría punto/rastro): safeAdd idempotente (regla de AGENTS.md).
    // El repintado de "ended" lo controla karaoke.js (refreshKaraokePreviewOnce):
    // antes script.js dibujaba en t=0 y karaoke.js en currentTime≈duración,
    // y ganaba el último en registrarse. Una sola fuente de verdad.
    safeAdd(karaokePlayer.id, "timeupdate", () => {
      if (typeof drawKaraokeMonitor === "function" && (typeof window.karaokeMediaRecorder === "undefined" || !window.karaokeMediaRecorder || window.karaokeMediaRecorder.state !== "recording")) {
        drawKaraokeMonitor(karaokePlayer.currentTime, -1, -1);
      }
    });
  }

  const studioPlayer = $("player");
  if (studioPlayer) {
    studioPlayer.addEventListener("timeupdate", () => {
      if (typeof window.updateKaraokeHighlight === "function") {
        window.updateKaraokeHighlight(studioPlayer.currentTime);
      }
    });
    studioPlayer.addEventListener("ended", () => {
      if (typeof window.updateKaraokeHighlight === "function") {
        window.updateKaraokeHighlight(0);
      }
    });
  }

  // --- NAVEGACIÓN SIDEBAR ---
  safeAdd("btnAfinador", "click", () => showTab("afinador"));
  safeAdd("btnEstudio", "click", () => showTab("estudio"));
  safeAdd("btnBiblioteca", "click", () => showTab("biblioteca"));
  safeAdd("btnCambiarTono", "click", () => showTab("cambiar-tono"));
  safeAdd("btnKaraoke", "click", () => showTab("karaoke"));
  safeAdd("btnConfig", "click", () => showTab("Config"));

  // --- EVENTOS AFINADOR ---
  safeAdd("recordBtn", "click", async () => {
    const { toggleRecording } = await import("./modules/afinador.js?v=3");
    if (typeof toggleRecording === "function") toggleRecording();
  });

  // --- EVENTOS ESTUDIO ---
  safeAdd("loadStudioTrackBtn", "click", async () => {
    const { loadSelectedTrackFromLibraryStudio } = await import("./modules/estudio.js?v=22");
    if (typeof loadSelectedTrackFromLibraryStudio === "function") loadSelectedTrackFromLibraryStudio();
  });
  safeAdd("loadSelectedVoiceBtn", "click", async () => {
    const { loadSelectedVoiceFromLibrary } = await import("./modules/estudio.js?v=22");
    if (typeof loadSelectedVoiceFromLibrary === "function") loadSelectedVoiceFromLibrary();
  });
  safeAdd("loadSelectedTextBtn", "click", async () => {
    const { loadSelectedTextFromLibrary } = await import("./modules/estudio.js?v=22");
    if (typeof loadSelectedTextFromLibrary === "function") loadSelectedTextFromLibrary();
  });
  safeAdd("applyCorrectedLyricsBtn", "click", async () => {
    const { applyCorrectedLyrics } = await import("./modules/estudio.js?v=22");
    if (typeof applyCorrectedLyrics === "function") applyCorrectedLyrics();
  });

    safeAdd("toggleAutoScrollBtn", "click", async () => {
    // FIX #6: ahora pedimos a estudio.js que togglee Y nos devuelva el estado
    // actualizado. No guardamos una copia local para evitar desincronización.
    const estudioModule = await import("./modules/estudio.js?v=22");
    const enabled = typeof estudioModule.toggleAutoScrollEstudio === "function"
      ? estudioModule.toggleAutoScrollEstudio()
      : !document.getElementById("toggleAutoScrollBtn")?.textContent.includes("ON");
    const btn = $("toggleAutoScrollBtn");
    if (btn) {
      btn.textContent = enabled ? "Auto-scroll: ON" : "Auto-scroll: OFF";
      btn.style.background = enabled ? "#f59e0b" : "#6b7280";
    }
  });

  safeAdd("startTapSyncBtn", "click", async () => {
    const { startTapSync } = await import("./modules/estudio.js?v=22");
    if (typeof startTapSync === "function") startTapSync();
  });
  safeAdd("cancelTapSyncBtn", "click", async () => {
    const { cancelTapSync } = await import("./modules/estudio.js?v=22");
    if (typeof cancelTapSync === "function") cancelTapSync();
  });
  safeAdd("tapBeatBtn", "click", async () => {
    const { recordTap } = await import("./modules/estudio.js?v=22");
    if (typeof recordTap === "function") recordTap();
  });

  safeAdd("applyTapSyncBtn", "click", async () => {
    const { finishTapSync } = await import("./modules/estudio.js?v=22");
    if (typeof finishTapSync === "function") finishTapSync();
  });
  safeAdd("redoTapSyncBtn", "click", async () => {
    // No borra los taps: reintenta aplicar si la sesión está completa, la
    // reanuda si está a medias o arranca si no hay nada guardado.
    const { retryTapSync } = await import("./modules/estudio.js?v=22");
    if (typeof retryTapSync === "function") retryTapSync();
  });
  safeAdd("resetTapSyncBtn", "click", async () => {
    // "Empezar de cero": conserva letra y audio, borra SOLO los taps.
    const { resetTapSync } = await import("./modules/estudio.js?v=22");
    if (typeof resetTapSync === "function") resetTapSync();
  });
  safeAdd("tapPartP1Btn", "click", async () => {
    const { setCurrentTapPart } = await import("./modules/estudio.js?v=22");
    if (typeof setCurrentTapPart === "function") setCurrentTapPart("P1");
  });
  safeAdd("tapPartP2Btn", "click", async () => {
    const { setCurrentTapPart } = await import("./modules/estudio.js?v=22");
    if (typeof setCurrentTapPart === "function") setCurrentTapPart("P2");
  });
  safeAdd("tapPartDuoBtn", "click", async () => {
    const { setCurrentTapPart } = await import("./modules/estudio.js?v=22");
    if (typeof setCurrentTapPart === "function") setCurrentTapPart("DUO");
  });

  // --- EVENTOS BIBLIOTECA ---
  // Filtros de carpeta con safeAdd (idempotente, cumple AGENTS.md). Cada botón
  // tiene su propio ID para poder registrar el listener sin duplicación.
  safeAdd("folderBtnTodos", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("todos");
  });
  safeAdd("folderBtnPista", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("pista");
  });
  safeAdd("folderBtnVoz", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("voz");
  });
  safeAdd("folderBtnGrabacion", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("grabacion");
  });
  safeAdd("folderBtnKaraoke", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("karaoke");
  });
  safeAdd("folderBtnLetra", "click", async () => {
    const { renderLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof renderLibrary === "function") renderLibrary("letra");
  });
  safeAdd("saveLibraryFileBtn", "click", async () => {
    const { saveManualFileToLibrary } = await import("./modules/biblioteca.js?v=12");
    if (typeof saveManualFileToLibrary === "function") saveManualFileToLibrary();
  });
  // B2/B3: el accept de `libraryFileType` lo gestiona SOLO biblioteca.js
  // (fuente única) y `libraryFileName` no existe en el HTML: se eliminaron
  // los handlers duplicados/muertos.

  // --- EVENTOS CAMBIAR TONO ---
  safeAdd("loadPitchKaraokeBtn", "click", async () => {
    const { loadSelectedPitchKaraoke } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof loadSelectedPitchKaraoke === "function") loadSelectedPitchKaraoke();
  });
  safeAdd("pitchPlayBtn", "click", async () => {
    const { playPitchShifted } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof playPitchShifted === "function") playPitchShifted();
  });
  safeAdd("pitchStopBtn", "click", async () => {
    const { stopPitchShifted } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof stopPitchShifted === "function") stopPitchShifted();
  });
  safeAdd("pitchSaveBtn", "click", async () => {
    const { savePitchShiftedToLibrary } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof savePitchShiftedToLibrary === "function") savePitchShiftedToLibrary();
  });
  safeAdd("pitchSendToKaraokeBtn", "click", async () => {
    const { sendPitchShiftedToKaraokeMonitor } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof sendPitchShiftedToKaraokeMonitor === "function") sendPitchShiftedToKaraokeMonitor();
  });
  safeAdd("pitchCancelBtn", "click", async () => {
    const { cancelarCambiarTono } = await import("./modules/cambiar-tono.js?v=13");
    if (typeof cancelarCambiarTono === "function") cancelarCambiarTono();
  });

  // --- EVENTOS KARAOKE ---
  safeAdd("karaokeTrackSelect", "change", async () => {
    const { loadKaraokeSong } = await import("./modules/karaoke.js?v=42");
    const id = $("karaokeTrackSelect")?.value;
    if (id && typeof loadKaraokeSong === "function") loadKaraokeSong(id);
  });
  safeAdd("karaokeDuoSplitToggleBtn", "click", async () => {
    const { toggleKaraokeDuoSplitMode } = await import("./modules/karaoke.js?v=42");
    if (typeof toggleKaraokeDuoSplitMode === "function") toggleKaraokeDuoSplitMode();
  });
  safeAdd("karaokeStartBtn", "click", async () => {
    const { startKaraokeRecording } = await import("./modules/karaoke.js?v=42");
    if (typeof startKaraokeRecording === "function") {
      const r = startKaraokeRecording();
      if (r && typeof r.catch === "function") r.catch((e) => console.error("Error al iniciar karaoke:", e));
    }
  });
  safeAdd("karaokeStopBtn", "click", async () => {
    // M4: manejo de errores idéntico al de "Iniciar"; sin esto un rechazo del
    // import() o de la función se convertía en un clic muerto para el usuario.
    try {
      const { stopKaraokeRecording } = await import("./modules/karaoke.js?v=42");
      if (typeof stopKaraokeRecording === "function") await stopKaraokeRecording();
    } catch (e) {
      console.error("Error al detener karaoke:", e);
      toast("No se pudo detener la grabación. Recarga la pestaña (F5).", "error");
    }
  });
  safeAdd("karaokeRestartBtn", "click", async () => {
    const { restartKaraokeRecording } = await import("./modules/karaoke.js?v=42");
    if (typeof restartKaraokeRecording === "function") restartKaraokeRecording();
  });
  safeAdd("karaokeMixBtn", "click", async () => {
    const { mixKaraoke } = await import("./modules/karaoke.js?v=42");
    if (typeof mixKaraoke === "function") mixKaraoke();
  });

  // --- EVENTOS ESTUDIO (tap-sync) ---
  // (2026-12-18: eliminado el listener de convertirALineaAPalabraBtn — la
  // conversión de sesión "Convertir a palabras (voz)" se retiró porque no
  // persistía nada; existe solo la conversión masiva de karaokes guardados.)

  safeAdd("convertirKaraokesLineaAPalabraBtn", "click", async () => {
    console.log("[Lazy Load] [script.js] clic en convertir karaokes existentes");
    try {
      const { convertirKaraokesLineaAPalabraExistentes } = await import("./modules/estudio.js?v=22");
      if (typeof convertirKaraokesLineaAPalabraExistentes === "function") {
        // A7: pasar el checkbox "Repetir proceso a todos" (marcado = reprocesar
        // también los karaokes ya en modo Palabra).
        convertirKaraokesLineaAPalabraExistentes(!!$("convertirKaraokesRepetirTodos")?.checked);
      } else {
        console.error("[Error] [script.js] convertirKaraokesLineaAPalabraExistentes no es función");
      }
    } catch (err) {
      console.error("[Error] [script.js] Error al importar/ejecutar convertir karaokes:", err);
      toast("Error al convertir karaokes: " + err.message, "error", 6000);
    }
  });

  safeAdd("auditarKaraokesExistentesBtn", "click", async () => {
    console.log("[Auditoría] [script.js] clic en auditar karaokes existentes");
    try {
      const { auditarYCorregirKaraokesExistentes } = await import("./modules/estudio.js?v=22");
      if (typeof auditarYCorregirKaraokesExistentes === "function") {
        console.log("[Auditoría] [script.js] ejecutando auditarYCorregirKaraokesExistentes");
        auditarYCorregirKaraokesExistentes();
      } else {
        console.error("[Error] [script.js] auditarYCorregirKaraokesExistentes no es función");
      }
    } catch (err) {
      console.error("[Error] [script.js] Error al importar/ejecutar auditoría de karaokes:", err);
      toast("Error al auditar karaokes: " + err.message, "error", 6000);
    }
  });

  // --- EVENTOS CONFIGURACIÓN HARDWARE MICS ---
  safeAdd("refreshMicsBtn", "click", async () => {
    const { loadAvailableMics } = await import("./modules/config.js?v=18");
    if (typeof loadAvailableMics === "function") loadAvailableMics();
  });
  safeAdd("testMic1Btn", "click", async () => {
    const { testMicrophone } = await import("./modules/config.js?v=18");
    // C1: sin catch, un rechazo (p. ej. permiso denegado) se volvía unhandled
    // rejection y un clic muerto.
    if (typeof testMicrophone === "function") testMicrophone(1).catch((e) => console.warn("testMicrophone:", e));
  });
  safeAdd("testMic2Btn", "click", async () => {
    const { testMicrophone } = await import("./modules/config.js?v=18");
    if (typeof testMicrophone === "function") testMicrophone(2).catch((e) => console.warn("testMicrophone:", e));
  });
  safeAdd("stopMic1TestBtn", "click", async () => {
    const { stopMicTest } = await import("./modules/config.js?v=18");
    if (typeof stopMicTest === "function") stopMicTest(1);
  });
  safeAdd("stopMic2TestBtn", "click", async () => {
    const { stopMicTest } = await import("./modules/config.js?v=18");
    if (typeof stopMicTest === "function") stopMicTest(2);
  });

  // --- EVENTOS BIENVENIDA (tour 5 pasos) ---
  safeAdd("welcomeStartBtn", "click", () => ocultarBienvenida(true));
  safeAdd("welcomeOmitirBtn", "click", () => ocultarBienvenida(true));
  safeAdd("verBienvenidaBtn", "click", () => mostrarBienvenida());
  safeAdd("welcomeNextBtn", "click", () => {
    if (welcomePaso < WELCOME_TOTAL - 1) {
      welcomePaso += 1;
      pintarPasoBienvenida();
    }
  });
  safeAdd("welcomePrevBtn", "click", () => {
    if (welcomePaso > 0) {
      welcomePaso -= 1;
      pintarPasoBienvenida();
    }
  });

  // --- REFUERZO VISUAL BIBLIOTECA: clases por tipo de ítem ---
  // modules/biblioteca.js renderiza .library-item con un .item-icon que contiene el emoji de tipo.
  // Como no hay clase de tipo en el div, este observer lee el emoji y añade lib-item--<tipo>
  // para aplicar borde izquierdo de color sin tocar modules/biblioteca.js.
  const TIPO_POR_EMOJI = {
    pista: "🎸",
    voz: "🎤",
    letra: "📝",
    karaoke: "🎧",
    grabacion: "🎙",
    audio: "🎵"
  };
  function tipoPorIcono(emoji) {
    for (const [tipo, icono] of Object.entries(TIPO_POR_EMOJI)) {
      if (emoji.includes(icono)) return tipo;
    }
    return null;
  }
  function aplicarClasesTipoBiblioteca() {
    const lista = $("libraryList");
    if (!lista) return;
    lista.querySelectorAll(".library-item").forEach((item) => {
      const icono = item.querySelector(".item-icon");
      if (!icono) return;
      const tipo = tipoPorIcono(icono.textContent.trim());
      if (!tipo) return;
      item.classList.forEach((c) => { if (c.startsWith("lib-item--")) item.classList.remove(c); });
      item.classList.add(`lib-item--${tipo}`);
    });
  }
  const listaBiblioteca = $("libraryList");
  if (listaBiblioteca) {
    const obsBiblioteca = new MutationObserver(aplicarClasesTipoBiblioteca);
    obsBiblioteca.observe(listaBiblioteca, { childList: true, subtree: true });
    aplicarClasesTipoBiblioteca();
  }

  // Carga inicial diferida
  // H20: se quitó la llamada redundante a loadAvailableMics() — initSettings()
  // (config.js) ya la hace al final (y showTab la repite al entrar al tab).
  try {
    const { initSettings, toggleMic2Visibility } = await import("./modules/config.js?v=18");
    // M6: capturar la promesa para no dejar un rejection sin manejar.
    if (typeof initSettings === "function") {
      Promise.resolve(initSettings()).catch((err) =>
        console.warn("No se pudo initSettings (arranque):", err)
      );
    }
    if (typeof toggleMic2Visibility === "function") toggleMic2Visibility();
  } catch (e) {
    console.warn("Inicialización inicial diferida para interacción con usuario.");
  }

  iniciarAplicacion();
});



