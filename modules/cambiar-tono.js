import { $, toast, safeAdd } from "./utils.js?v=2";
import { getLibraryItemsByTypeFromSupabase, getLibraryItemsByIdFromSupabase, renderLibrary, invalidateLibraryCache } from "./biblioteca.js?v=12";
import { loadKaraokeSong, loadTrackOptionsInKaraoke } from "./karaoke.js?v=41";
import { loadPitchShifterProcessor } from "./worklets.js?v=7";
import { getAudioController } from "./audio-controller.js?v=4";

/**
 * M“DULO CAMBIAR TONO €” Modulador de frecuencia por semitonos en archivos de audio decodificados
 */

export function initCambiarTono() {
  console.log("[cambiar-tono.js] Inicializado con éxito");

  const semiSelect = $("pitchSemitones");
  // Compatibilidad con la UI anterior de dos selectores (ya retirada).
  const upSelect = $("pitchUpSelect");
  const downSelect = $("pitchDownSelect");

  if (semiSelect) safeAdd("pitchSemitones", "change", onPitchSelectsChange);
  if (upSelect) safeAdd("pitchUpSelect", "change", onPitchSelectsChange);
  if (downSelect) safeAdd("pitchDownSelect", "change", onPitchSelectsChange);

  onPitchSelectsChange();
}

export function destroyCambiarTono() {
  // Al cambiar de pestaña se borran también los datos visibles (selección,
  // tono, estados y nombre de guardado): al volver, Cambiar tono arranca
  // limpio sin restos del karaoke anterior.
  reiniciarSesionCambiarTono();
}

/**
 * Aborta todo lo que esté en vuelo (carga, render offline, codificación,
 * subida o envío al monitor) y borra los datos de la pestaña. Lo comparten
 * `destroyCambiarTono` (cambio de pestaña) y el botón "Cancelar".
 */
function reiniciarSesionCambiarTono() {
  pitchRenderSession++;
  // B2: liberar el arranque pendiente (si no, el siguiente clic en Play se
  // ignora hasta que corra el finally del arranque anterior) y abortar.
  pitchStartPending = false;
  pitchAbortRequested = true;
  // C1: resetear banderas anti-reentrada para que, al volver a la pestaña,
  // "Cargar", "Opciones" y "Enviar al monitor" sigan funcionando.
  pitchLoadPending = false;
  pitchOptionsPending = false;
  sendPending = false;
  stopPitchShifted();

  if (pitchAudioContext && pitchAudioContext.state !== "closed") {
    pitchAudioContext.close().catch(() => {});
  }
  pitchAudioContext = null;
  pitchAudioBuffer = null;
  pitchSelectedItem = null;
  pitchWorkletNode = null;
  pitchSourceNode = null;
  pitchGainNode = null;
  pitchIsPlaying = false;
  pitchLastSavedId = null;

  // B2: al re-entrar al tab los botones no deben quedar habilitados con
  // buffer null (produc�an alerts "Primero carga un archivo").
  limpiarUiCambiarTono();

  // Los listeners se registran con safeAdd (addEventListener); no hay
  // handlers de onchange directos que limpiar. safeAdd evita duplicados al
  // re-entrar al tab (AGENTS.md: idempotencia de eventos).
}

/**
 * Devuelve la UI de la pestaña a su estado inicial: selección vacía, tono en
 * 0, estados con su texto por defecto, nombre de guardado vacío y botones
 * deshabilitados (no hay buffer cargado).
 */
function limpiarUiCambiarTono() {
  const select = $("pitchKaraokeSelect");
  if (select) select.value = "";

  const semis = $("pitchSemitones");
  if (semis) semis.value = "0";

  const loadStatus = $("pitchLoadStatus");
  if (loadStatus) loadStatus.textContent = "Estado: sin archivo cargado";

  const playStatus = $("pitchPlayStatus");
  if (playStatus) playStatus.textContent = "Estado: detenido.";

  const saveStatus = $("pitchSaveStatus");
  if (saveStatus) saveStatus.textContent = "Estado: sin guardar.";

  const saveName = $("pitchSaveName");
  if (saveName) saveName.value = "";

  // B2: sin buffer los botones no deben quedar habilitados (producían
  // el aviso "Primero carga un archivo").
  const playBtn = $("pitchPlayBtn");
  if (playBtn) playBtn.disabled = true;
  const saveBtn = $("pitchSaveBtn");
  if (saveBtn) saveBtn.disabled = true;
  const sendBtn = $("pitchSendToKaraokeBtn");
  if (sendBtn) sendBtn.disabled = true;

  // Refresca "Cambio actual: 0 semitonos" (el worklet ya está en null).
  onPitchSelectsChange();
}

/**
 * Botón "Cancelar": aborta cualquier operación en vuelo (carga, render de
 * tono, subida o envío) y borra los datos de la pestaña, igual que al
 * cambiar de pestaña.
 */
export function cancelarCambiarTono() {
  const habiaDatos = Boolean(
    pitchAudioBuffer || pitchSelectedItem || pitchLastSavedId ||
    pitchLoadPending || sendPending || pitchStartPending || pitchIsPlaying
  );

  reiniciarSesionCambiarTono();

  toast(
    habiaDatos
      ? "❎ Cancelado: se borraron el karaoke cargado, el tono y los estados."
      : "No había nada que cancelar.",
    "info"
  );
}

// Variables de Control de Estado de Audio
let pitchAudioContext = null;
let pitchAudioBuffer = null;
let pitchSelectedItem = null;
let pitchWorkletNode = null;
let pitchSourceNode = null;
let pitchGainNode = null;
let pitchIsPlaying = false;
let pitchStartPending = false;
// B1: "Detener" durante la precarga del worklet debe cancelar el arranque.
let pitchAbortRequested = false;
// T5: anti-reentrada de loadSelectedPitchKaraoke (doble clic en "Cargar").
let pitchLoadPending = false;
// B4: anti-carrera de loadPitchKaraokeOptions (opciones duplicadas).
let pitchOptionsPending = false;
// T4: anti-reentrada de sendPitchShiftedToKaraokeMonitor.
let sendPending = false;
let pitchLastSavedId = null;
// Token anti-zombi: si el usuario cambia de tab a mitad del render offline,
// el save continña en segundo plano. Se invalida en destroyCambiarTono.
let pitchRenderSession = 0;

function getNetSemitones() {
  // Control único -5 a +5. Se mantiene lectura de los selectores viejos por
  // compatibilidad (si existieran, se suman como antes y se acotan al rango).
  const LIMITE = 5;
  const single = $("pitchSemitones");
  if (single) {
    const v = parseInt(single.value || "0", 10);
    return Number.isFinite(v) ? Math.max(-LIMITE, Math.min(LIMITE, v)) : 0;
  }
  const up = parseInt(($("pitchUpSelect")?.value) || "0", 10);
  const down = parseInt(($("pitchDownSelect")?.value) || "0", 10);
  return Math.max(-LIMITE, Math.min(LIMITE, up - down));
}

function getPitchRatio() {
  return Math.pow(2, getNetSemitones() / 12);
}

function onPitchSelectsChange() {
  const net = getNetSemitones();
  const display = $("pitchCurrentDisplay");

  if (display) {
    const signo = net > 0 ? "+" : "";
    display.textContent = `Cambio actual: ${signo}${net} semitono${Math.abs(net) === 1 ? "" : "s"}`;
  }

  if (pitchWorkletNode && pitchAudioContext) {
    try {
      const pitchParam = pitchWorkletNode.parameters.get("pitchRatio");
      if (pitchParam) {
        pitchParam.setValueAtTime(getPitchRatio(), pitchAudioContext.currentTime);
      }
    } catch (e) {
      console.warn("No se pudo actualizar pitchRatio en tiempo real:", e);
    }
  }
}

export async function loadPitchKaraokeOptions() {
  const select = $("pitchKaraokeSelect");
  if (!select) return;

  // B4: dos ejecuciones concurrentes hac�an innerHTML + appendChild a la vez
  // ’ lista con opciones repetidas.
  if (pitchOptionsPending) return;
  pitchOptionsPending = true;

  // C5: token de sesiín para no poblar el select si se cambií de pestaña
  // mientras se cargaba la lista.
  const sesion = pitchRenderSession;

  try {
    select.innerHTML = `<option value="">Selecciona un archivo karaoke</option>`;

    const items = await getLibraryItemsByTypeFromSupabase("karaoke");
    if (sesion !== pitchRenderSession) return;

    if (!items.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No hay archivos karaoke guardados";
      select.appendChild(opt);
      return;
    }

    items.forEach(item => {
      const opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.name;
      select.appendChild(opt);
    });
  } catch (e) {
    console.error("Error cargando karaokes en Cambiar tono:", e);
  } finally {
    pitchOptionsPending = false;
  }
}

// ====================================================================
// SELECCIONAR Y DECODIFICAR AUDIO DESDE CLOUDFLARE STORAGE / SUPABASE
// ====================================================================
export async function loadSelectedPitchKaraoke() {
  const select = $("pitchKaraokeSelect");
  const status = $("pitchLoadStatus");

  const id = select?.value;
  if (!id) {
    toast("✅ Selecciona un archivo karaoke de la lista.", "warn");
    return;
  }

  // T5: anti-reentrada ” doble clic en "Cargar" interleaveaba pitchAudioBuffer
  // y pitchSelectedItem (se guardaba el audio con el nombre de OTRO �tem).
  if (pitchLoadPending) return;
  pitchLoadPending = true;

  // FIX #8: token de sesiín. Si el usuario cambia de pestaña durante el
  // fetch/decode, destroyCambiarTono() cierra el AudioContext y limpia el
  // estado; sin esta validaciín la carga seguúa, creaba un contexto nuevo que
  // NADIE cerraba y repuebla el DOM ya destruido (con alert en otra pestaña).
  const sesion = pitchRenderSession;

  try {
    if (status) status.textContent = "Estado: cargando y decodificando audio ⏳";

    const item = await getLibraryItemsByIdFromSupabase(id);
    if (sesion !== pitchRenderSession) return;
    const audioUrlCloud = item ? (item.file_url || item.audioUrl || item.audioBlob) : null;
    console.log("[CambiarTono] item:", item ? item.id : null, item ? item.name : null);
    console.log("[CambiarTono] audioUrlCloud:", audioUrlCloud);

    if (!item || !audioUrlCloud) {
      if (status) status.textContent = "Estado: el archivo no tiene un enlace de audio válido.";
      toast("❌ Este archivo karaoke no contiene audio en la nube.", "warn");
      return;
    }

    stopPitchShifted();

    if (!pitchAudioContext || pitchAudioContext.state === "closed") {
      pitchAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // C2: si se cambií de pestaña mientras se creaba el contexto, cerrarlo
    // y abortar para no dejar un AudioContext huúrfano en segundo plano.
    if (sesion !== pitchRenderSession) {
      pitchAudioContext?.close().catch(() => {});
      pitchAudioContext = null;
      return;
    }

    try {
      const response = await fetch(audioUrlCloud);
      console.log("[CambiarTono] fetch status:", response.status, "type:", response.type, "url:", response.url);
      if (!response.ok) {
        throw new Error(`No se pudo descargar el audio (${response.status})`);
      }

      const cloudBlob = await response.blob();
      console.log("[CambiarTono] blob size:", cloudBlob.size, "tipo:", cloudBlob.type);
      const arrayBuffer = await cloudBlob.arrayBuffer();

      // Sesiín invalidada durante la descarga: abortar sin tocar el contexto
      // (puede haber sido cerrado y puesto a null por destroy).
      if (sesion !== pitchRenderSession) return;

      // Decodificar en una variable LOCAL y publicar solo si la sesiín sigue
      // viva: as� un destroy a mitad de decode no deja buffers zombi.
      let decodificado = null;
      try {
        decodificado = await pitchAudioContext.decodeAudioData(arrayBuffer.slice(0));
      } catch (decodeErr) {
        // Si destroy cerr� el contexto durante el decode, el fallo es esperado
        // (y estamos en otra pestaña): abortar en silencio, sin alert.
        if (sesion !== pitchRenderSession) return;
        console.error("[CambiarTono] decodeAudioData falló:", decodeErr);
        throw new Error("El formato de audio no se pudo decodificar: " + decodeErr.message);
      }
      if (sesion !== pitchRenderSession) return;
      pitchAudioBuffer = decodificado;
    } catch (fetchErr) {
      if (sesion !== pitchRenderSession) return;
      console.error("[CambiarTono] error descargando/decodificando:", fetchErr);
      // Limpiar el buffer viejo: si no, Play tocar�a el tema anterior.
      pitchAudioBuffer = null;
      pitchSelectedItem = null;
      const playBtn = $("pitchPlayBtn");
      if (playBtn) playBtn.disabled = true;
      const saveBtn2 = $("pitchSaveBtn");
      if (saveBtn2) saveBtn2.disabled = true;
      if (status) status.textContent = "Estado: ❌ no se pudo decodificar el audio (" + fetchErr.message + ").";
      toast("❌ No se pudo descargar/decodificar el audio: " + fetchErr.message, "error");
      return;
    }
    console.log("[CambiarTono] audio decodificado OK, duraciín:", pitchAudioBuffer.duration, "canales:", pitchAudioBuffer.numberOfChannels);
    const playBtnOk = $("pitchPlayBtn");
    if (playBtnOk) playBtnOk.disabled = false;
    const saveBtnOk = $("pitchSaveBtn");
    if (saveBtnOk) saveBtnOk.disabled = false;
    pitchSelectedItem = item;

    pitchLastSavedId = null;

    const sendBtn = $("pitchSendToKaraokeBtn");
    if (sendBtn) sendBtn.disabled = true;

        // FIX: await para evitar race condition si el usuario da a Play inmediatamente
                    try {
                      await loadPitchShifterProcessor(pitchAudioContext);
                    } catch (err) {
                      console.warn("No se pudo precargar el pitch worklet:", err);
                    }
        // FIX #8: destroy durante la precarga del worklet †’ no escribir m�s
        // estado (pitchAudioBuffer ya es null y el status tirar�a TypeError).
        if (sesion !== pitchRenderSession) return;

            if (status) {
      status.textContent = `Estado: "${item.name}" cargado (${pitchAudioBuffer.duration.toFixed(1)} s, ${pitchAudioBuffer.numberOfChannels} canal${pitchAudioBuffer.numberOfChannels === 1 ? "" : "es"}). Listo para reproducir.`;
    }

    const saveName = $("pitchSaveName");
    if (saveName && !saveName.value) {
      saveName.value = item.name + " (tono modificado)";
    }
  } catch (e) {
    if (sesion !== pitchRenderSession) return;
    console.error("Error cargando karaoke en pitch shifter:", e);
    if (status) status.textContent = "Estado: ❌ no se pudo decodificar el audio.";
    toast("❌ No se pudo decodificar el audio: " + e.message, "error");
  } finally {
    // T5: liberar la reentrada en TODOS los caminos (�xito, error y returns).
    pitchLoadPending = false;
  }
}

// ====================================================================
// Ÿ”Š REPRODUCCI“N EN TIEMPO REAL UTILIZANDO AUDIO-WORKLET
// ====================================================================
// FIX #28: AudioWorklet es obligatorio para este m�dulo (preview y render).
// Sin este chequeo el usuario solo veéa "No se pudo cargar el procesador" sin
// entender nada; en navegadores viejos conviene decirlo claro.
function audioWorkletSoportada() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  return typeof window.AudioWorkletNode !== "undefined"
    && Ctor && Ctor.prototype && ("audioWorklet" in Ctor.prototype);
}

function audioWorkletNoSoportado() {
  const soportado = audioWorkletSoportada();
  if (!soportado) {
    toast("⚠️ Tu navegador no soporta AudioWorklet, necesario para Cambiar tono.\nUsa una versión reciente de Chrome, Edge o Firefox.", "error", 6000);
  }
  return !soportado;
}

export async function playPitchShifted() {
  if (!pitchAudioBuffer) {
    toast("Primero carga un archivo karaoke desde Biblioteca.", "warn");
    return;
  }
  if (audioWorkletNoSoportado()) return;

  // FIX: evitar doble arranque (dos clicks r�pidos durante el await de carga
  // del worklet / resume) que dejaba dos BufferSource sonando a la vez, con
  // pitchSourceNode apuntando solo al �ltimo (el otro quedaba huúrfano).
  if (pitchStartPending) return;
  if (pitchIsPlaying) return;
  // B1: parar lo anterior ANTES de marcar pitchStartPending €” si no,
  // stopPitchShifted() (de abajo) auto-abortar�a este mismo arranque.
  stopPitchShifted();
  pitchStartPending = true;
  pitchAbortRequested = false;

  // FIX #17: token de sesiín para no revivir un contexto destruido.
  const sesion = pitchRenderSession;

  try {
    if (!pitchAudioContext || pitchAudioContext.state === "closed") {
      pitchAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // C2: si se cambií de pestaña mientras se creaba el contexto, cerrarlo
    // y abortar para no dejar un AudioContext huúrfano en segundo plano.
    if (sesion !== pitchRenderSession) {
      pitchAudioContext?.close().catch(() => {});
      pitchAudioContext = null;
      return;
    }

    try {
      await loadPitchShifterProcessor(pitchAudioContext);
    } catch (e) {
      if (sesion !== pitchRenderSession) return;
      console.error("Worklet no cargó:", e);
      toast("❌ No se pudo cargar el procesador de audio: " + e.message, "error");
      return;
    }
    // destroyCambiarTono() durante la carga del worklet: el contexto ya es
    // null/cerrado; abortar en silencio (el finally libera pitchStartPending).
    // B1: idem si el usuario puls� "Detener" durante la precarga.
    if (sesion !== pitchRenderSession || pitchAbortRequested) return;

    try {
      pitchSourceNode = pitchAudioContext.createBufferSource();
      pitchSourceNode.buffer = pitchAudioBuffer;

      pitchWorkletNode = new AudioWorkletNode(pitchAudioContext, "pitch-shifter-processor");

      const pitchParam = pitchWorkletNode.parameters.get("pitchRatio");
      if (pitchParam) {
        pitchParam.setValueAtTime(getPitchRatio(), pitchAudioContext.currentTime);
      }

      pitchGainNode = pitchAudioContext.createGain();
      pitchGainNode.gain.value = 1.0;

      pitchSourceNode.connect(pitchWorkletNode);
      pitchWorkletNode.connect(pitchGainNode);
      pitchGainNode.connect(pitchAudioContext.destination);

      pitchSourceNode.onended = () => {
        if (pitchIsPlaying) stopPitchShifted();
      };

      // Reanudar el contexto DESPU‰S de stopPitchShifted() (que lo suspende)
      // y de armar el grafo, justo antes de reproducir, para que s� suene.
      if (pitchAudioContext.state === "suspended") {
        await pitchAudioContext.resume();
      }
      // FIX #17: destroy durante el resume †’ no hacer start() (el contexto y
      // los nodos ya fueron destruidos por destroyCambiarTono).
      // B1: idem si se puls� "Detener" durante el resume.
      if (sesion !== pitchRenderSession || pitchAbortRequested) return;

      pitchSourceNode.start();
      pitchIsPlaying = true;

      const st = $("pitchPlayStatus");
      if (st) st.textContent = "Estado: 🔊 reproduciendo con tono modificado";
    } catch (e) {
      if (sesion !== pitchRenderSession) return;
      console.error("Error iniciando reproducciín con pitch shift:", e);
      toast("❌ Error iniciando el cambio de tono: " + e.message, "error");
      stopPitchShifted();
    }
  } finally {
    pitchStartPending = false;
  }
}

export function stopPitchShifted() {
  // B1: si hay un arranque en vuelo (precargando worklet/resume), pedir su
  // aborto para que no arranque la m�sica despuús de pulsar "Detener".
  if (pitchStartPending) pitchAbortRequested = true;

  if (pitchSourceNode) {
    try { pitchSourceNode.onended = null; } catch (e) {}
    try { pitchSourceNode.stop(); } catch (e) {}
    try { pitchSourceNode.disconnect(); } catch (e) {}
    pitchSourceNode = null;
  }

  if (pitchWorkletNode) {
    try { pitchWorkletNode.disconnect(); } catch (e) {}
    pitchWorkletNode = null;
  }

  if (pitchGainNode) {
    try { pitchGainNode.disconnect(); } catch (e) {}
    pitchGainNode = null;
  }

  if (pitchAudioContext && pitchAudioContext.state === "running") {
    try { pitchAudioContext.suspend(); } catch (e) {}
  }

  pitchIsPlaying = false;

  const st = $("pitchPlayStatus");
  if (st) st.textContent = "Estado: ⏹️ detenido.";
}

export function audioBufferToWavBlob(buffer) {
  // T3: el resto del pipeline (exportStereoWav/encodeWav) trabaja a 2 canales
  // como m�ximo. Un WAV 5.1 se guardaba con 6 canales y luego no encajaba.
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numSamples = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const bufferSize = 44 + dataSize;

  const ab = new ArrayBuffer(bufferSize);
  const view = new DataView(ab);

  function writeString(offset, str) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    for (let c = 0; c < numChannels; c++) {
      let s = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      offset += 2;
    }
  }

  return new Blob([ab], { type: "audio/wav" });
}

/**
 * Devuelve una COPIA de la transcripción con todas las notas MIDI trasladadas
 * `semitones` semitonos (para que las notas del karaoke derivado coincidan con
 * el audio ya transpuesto).
 *
 * - Nunca muta el array original: el karaoke de origen queda intacto.
 * - Los `midi` no numéricos (null) se conservan tal cual.
 * - El resultado se acota al rango MIDI válido (0-127).
 */
function trasponerNotasMidi(transcripcion, semitones) {
  if (!Array.isArray(transcripcion) || !transcripcion.length) return [];
  const shift = Number.isFinite(semitones) ? semitones : 0;
  const acotar = (m) => Math.max(0, Math.min(127, m + shift));

  return transcripcion.map((seg) => {
    if (!seg || typeof seg !== "object") return seg;
    const nuevo = { ...seg };
    if (Number.isFinite(seg.midi)) nuevo.midi = acotar(seg.midi);
    if (Array.isArray(seg.words)) {
      nuevo.words = seg.words.map((w) => {
        if (!w || typeof w !== "object") return w;
        return Number.isFinite(w.midi) ? { ...w, midi: acotar(w.midi) } : { ...w };
      });
    }
    return nuevo;
  });
}

export async function savePitchShiftedToLibrary() {
  if (!pitchAudioBuffer) {
    toast("Primero carga un archivo karaoke desde Biblioteca.", "warn");
    return;
  }

  const semitones = getNetSemitones();

  const status = $("pitchSaveStatus");
  const btn = $("pitchSaveBtn");

  if (btn) btn.disabled = true;
  if (status) status.textContent = "Estado: ⚠️ Procesando audio con el nuevo tono⚠️";

  // T2: token visible tambiín en el catch (renderSession se declaraba dentro
  // del try y no exist�a si el fallo ocurr�a antes de asignarlo).
  const sesionGuardado = pitchRenderSession;

  try {
    if (!window.CloudflareStorage?.saveLibraryItemToCloudflare) {
      throw new Error("CloudflareStorage no está disponible.");
    }

    stopPitchShifted();

    // FIX: Bypass si no hay cambio de tono (|semitones| < 0.5)
    // Evita procesamiento innecesario y preserva la calidad original.
    const renderSession = pitchRenderSession;
    let renderedBuffer;
    if (Math.abs(semitones) < 0.5) {
      renderedBuffer = pitchAudioBuffer;
    } else {
      // Progreso real del render (el phase-vocoder offline tarda minutos en
      // canciones largas: avisa el % para no parecer colgado).
      renderedBuffer = await renderPitchShiftOffline(pitchAudioBuffer, semitones, (p) => {
        // Cancelado o cambio de pestaña durante el render: no pisar la UI ya
        // reseteada con el % de progreso de un render que se descartará.
        if (renderSession !== pitchRenderSession) return;
        if (status) status.textContent = `Estado: Procesando audio con el nuevo tono ${Math.round(p * 100)}%`;
      });
    }
    // Si se cambií de tab durante el render, no seguir (ni codificar ni subir).
    if (renderSession !== pitchRenderSession) {
      console.log("Render de tono descartado: se cambio de pestaña.");
      // Sin escribir en `status`: si el aborto vino de "Cancelar" o del
      // cambio de pestaña, la UI ya fue reseteada.
      return;
    }
    if (status) status.textContent = "Estado: 💾 Codificando WAV";
    // Ceder un frame para que el estado pinte antes del trabajo pesado.
    await new Promise(r => setTimeout(r, 30));
    // Codificar en el worker (no bloquea la UI como el bucle manual).
    let wavBlob;
    try {
      wavBlob = await getAudioController().encodeWavToBlob(renderedBuffer);
    } catch (encodeErr) {
      console.warn("Encode en worker falló, usando codificador local:", encodeErr);
      wavBlob = audioBufferToWavBlob(renderedBuffer);
    }
    // El token tambiín cubre encode/upload (antes seguúan tras el destroy).
    if (renderSession !== pitchRenderSession) {
      console.log("Encode de tono descartado: se cambií de pestaña.");
      // Sin escribir en `status`: la UI ya fue reseteada por Cancelar/cambio
      // de pestaña.
      return;
    }
    if (status) status.textContent = `Estado: 📁 Subiendo a la nube (${(wavBlob.size / 1048576).toFixed(1)} MB, puede tardar)`;

    const nameInput = $("pitchSaveName");
    const signo = semitones > 0 ? "+" : "";
    const baseName = (pitchSelectedItem?.name || "Karaoke").replace(/\s*\(tono modificado\)\s*$/i, "");
    const finalName = (nameInput && nameInput.value.trim())
      ? nameInput.value.trim()
      : `${baseName} (${signo}${semitones} semitonos)`;

    // Notas al nuevo tono: se guarda una COPIA transpuesta de la transcripción
    // (el karaoke original queda intacto en la biblioteca y en memoria; el
    // nuevo registro es una fila aparte, no un reemplazo). El orden de las
    // fuentes replica el de loadKaraokeSong: primero `lyrics`, luego
    // `transcription`.
    const fuenteNotas = (Array.isArray(pitchSelectedItem?.lyrics) && pitchSelectedItem.lyrics.length)
      ? pitchSelectedItem.lyrics
      : (Array.isArray(pitchSelectedItem?.transcription) ? pitchSelectedItem.transcription : []);
    const transcriptionTranspuesta = trasponerNotasMidi(fuenteNotas, semitones);

    const resultadoSubida = await window.CloudflareStorage.saveLibraryItemToCloudflare({
      name: finalName,
      type: "karaoke",
      blob: wavBlob,
      // Copia COMPLETA del original: además de las notas transpuestas, el
      // karaoke derivado hereda lyrics, tapModeStyle y las banderas de
      // sincronización para que sea tratado "como los demás" (aparezca en
      // "Convertir a palabra", auditoría, respaldos, etc.).
      lyrics: transcriptionTranspuesta,
      transcription: transcriptionTranspuesta,
      tapModeStyle: pitchSelectedItem?.tapModeStyle || null,
      isSincronizada: pitchSelectedItem?.isSincronizada === true,
      isReadyKaraoke: pitchSelectedItem?.isReadyKaraoke === true,
      metadata: {
        ...(pitchSelectedItem?.metadata || {}),
        pitchShiftedSemitones: semitones,
        isModifiedTono: true
      }
    });

    if (resultadoSubida && resultadoSubida.id) {
      pitchLastSavedId = resultadoSubida.id;
      const sendBtn = $("pitchSendToKaraokeBtn");
      if (sendBtn) sendBtn.disabled = false;
    }

    // C6: chequear sesiín antes de invalidar el cach�: si se cambií de pestaña,
    // la subida ya no se puede cancelar, pero al menos no se toca la UI ni el
    // cach� de Biblioteca.
    if (renderSession !== pitchRenderSession) {
      console.log("Subida de tono completada tras cambiar de pestaña: no se refresca la UI.");
      return;
    }

    // La subida inserta directo en Supabase (cloudflare-storage.js): invalidar
    // el cache de Biblioteca para que el pr�ximo render traiga el archivo nuevo.
    invalidateLibraryCache();

    if (status) status.textContent = "Estado: 💾 Guardado en la nube con éxito! ✅";
    toast(`✅ "${finalName}" guardado correctamente en tu biblioteca.`, "ok");

    await renderLibrary("todos");
    // B: window.loadMyKaraokeSongs NUNCA existió (nadie lo definía): el
    // `typeof === "function"` era un no-op silencioso y el selector de la
    // pestaña Karaoke seguía sin ver el tema recién guardado. Se refresca con
    // la función real (tiene try/catch propio y no pisa el tema cargado).
    try {
      await loadTrackOptionsInKaraoke();
    } catch (refreshErr) {
      console.warn("No se pudo refrescar el selector de Karaoke:", refreshErr);
    }
    await loadPitchKaraokeOptions();
  } catch (e) {
    if (sesionGuardado !== pitchRenderSession) {
      console.log("❌Error de guardado descartado: cambiaste de pestaña.");
      return;
    }
    console.error("Error guardando audio modificado:", e);
    if (status) status.textContent = "Estado: ❌ error al guardar.";
    toast("❌ Error al guardar las modificaciones en la base de datos: " + e.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function sendPitchShiftedToKaraokeMonitor() {
  if (!pitchLastSavedId) {
    toast("Primero guarda el archivo con tono cambiado para poder enviarlo al monitor.", "warn");
    return;
  }

  // T4: token + anti-reentrada (el bot�n no se deshabilitaba: doble clic =
  // dos loadKaraokeSong concurrentes; salir del tab durante el await = alert
  // y escrituras del DOM en otra pestaña).
  if (sendPending) return;
  sendPending = true;
  const sesion = pitchRenderSession;
  const sendBtn = $("pitchSendToKaraokeBtn");
  if (sendBtn) sendBtn.disabled = true;

  try {
    stopPitchShifted();
    await loadKaraokeSong(pitchLastSavedId);
    if (sesion !== pitchRenderSession) return;

    // T1: marcar el tema como ya cargado en el selector. Sin esto, showTab
    // veéa dataset.loadedId vac�o y recargaba la misma canciín al entrar.
    const track = $("karaokeTrack");
    if (track) track.dataset.loadedId = String(pitchLastSavedId);
    const select = $("karaokeTrackSelect");
    if (select) select.value = String(pitchLastSavedId);

    const status = $("pitchSaveStatus");
    if (status) {
      status.textContent = "Estado: Archivo cargado en el monitor karaoke.";
    }

    toast("Enviado al monitor karaoke.\n\nVe a la pestaña Karaoke y presiona 'Iniciar Grabación' para empezar a cantar.", "ok", 6000);
  } catch (e) {
    if (sesion !== pitchRenderSession) return;
    console.error("Error enviando al monitor karaoke desde Cambiar tono:", e);
    toast("❌ No se pudo enviar al monitor karaoke: " + e.message, "error");
  } finally {
    sendPending = false;
    if (sendBtn && sesion === pitchRenderSession) sendBtn.disabled = false;
  }
}

export async function renderPitchShiftOffline(audioBuffer, semitones, onProgress) {
  if (!audioBuffer) {
    throw new Error("renderPitchShiftOffline requiere un audioBuffer válido.");
  }
  // FIX #28: el render offline NO tiene fallback sin worklet. Lanzar un error
  // claro (el catch de savePitchShiftedToLibrary lo muestra) en vez de un
  // "addModuleOnce: este AudioContext no soporta AudioWorklet" cr�ptico.
  if (!audioWorkletSoportada()) {
    throw new Error("Tu navegador no soporta AudioWorklet, necesario para cambiar el tono.");
  }

  const ratio = Math.pow(2, semitones / 12);
    // FIX: Duraciín invariante 1:1 para sincronña con karaoke.
    // FIX phase vocoder: el worklet es STFT con ventana de 2048 muestras.
    // Su latencia de anñlisis es exactamente 2048 muestras: los primeros
    // `latency` samples del render son silencio y el contenido del audio
    // aparece desplazado a partir de ah�. Recortamos ese prefijo y
    // compensamos con un colch�n al final para que no se pierda la cola.
    const latencySamples = 2048 + 128; // fftSize del worklet + bloque de margen
    const outputLength = audioBuffer.length + latencySamples;

  const offlineCtx = new OfflineAudioContext(
      audioBuffer.numberOfChannels,
      outputLength,
      audioBuffer.sampleRate
    );

    // FIX: usar loadPitchShifterProcessor de worklets.js (idempotente)
    await loadPitchShifterProcessor(offlineCtx);

  const source = offlineCtx.createBufferSource();
  source.buffer = audioBuffer;

  const worklet = new AudioWorkletNode(
    offlineCtx,
    "pitch-shifter-processor"
  );

  const pitchParam = worklet.parameters.get("pitchRatio");
  if (pitchParam) {
    pitchParam.setValueAtTime(ratio, offlineCtx.currentTime);
  }

  source.connect(worklet);
  worklet.connect(offlineCtx.destination);
  source.start();

  // Suspensiones programadas para reportar %: el render corre en otro hilo
  // pero suspend() permite actualizar la UI entre tramos.
  if (typeof onProgress === "function") {
    try {
      const totalSec = outputLength / audioBuffer.sampleRate;
      const steps = 10;
      for (let k = 1; k < steps; k++) {
        const t = (totalSec * k) / steps;
        offlineCtx.suspend(t).then(() => {
          try { onProgress(k / steps); } catch (e) {}
          offlineCtx.resume();
        }).catch(() => {});
      }
    } catch (e) {}
  }

  const rendered = await offlineCtx.startRendering();
  if (typeof onProgress === "function") {
    try { onProgress(1); } catch (e) {}
  }

  try { source.disconnect(); } catch (e) {}
  try { worklet.disconnect(); } catch (e) {}

  return trimAudioBufferFront(rendered, latencySamples);
}

function trimAudioBufferFront(buffer, skip) {
  if (!buffer || skip >= buffer.length) {
    throw new Error("Audio demasiado corto para el cambio de tono.");
  }
  const out = new AudioBuffer({
    length: Math.max(1, buffer.length - skip),
    numberOfChannels: buffer.numberOfChannels,
    sampleRate: buffer.sampleRate
  });
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    dst.set(src.subarray(skip));
  }
  return out;
}



