import { $, toast, safeAdd } from "./utils.js?v=1";
import { getLibraryItemsByTypeFromSupabase, getLibraryItemsByIdFromSupabase, renderLibrary, invalidateLibraryCache } from "./biblioteca.js?v=6";
import { loadKaraokeSong } from "./karaoke.js?v=33";
import { loadPitchShifterProcessor } from "./worklets.js?v=6";
import { getAudioController } from "./audio-controller.js?v=1";

/**
 * MÃ“DULO CAMBIAR TONO â€” Modulador de frecuencia por semitonos en archivos de audio decodificados
 */

export function initCambiarTono() {
  console.log("ðŸŽ¼ [cambiar-tono.js] Inicializado con Ã©xito");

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
  pitchRenderSession++;
  // B2: liberar el arranque pendiente (si no, el siguiente clic en Play se
  // ignora hasta que corra el finally del arranque anterior) y abortar.
  pitchStartPending = false;
  pitchAbortRequested = true;
  // C1: resetear banderas anti-reentrada para que, al volver a la pestaÃ±a,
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
  // buffer null (producÃ­an alerts "Primero carga un archivoâ€¦").
  const playBtn = $("pitchPlayBtn");
  if (playBtn) playBtn.disabled = true;
  const saveBtn = $("pitchSaveBtn");
  if (saveBtn) saveBtn.disabled = true;
  const sendBtn = $("pitchSendToKaraokeBtn");
  if (sendBtn) sendBtn.disabled = true;

  // Los listeners se registran con safeAdd (addEventListener); no hay
  // handlers de onchange directos que limpiar. safeAdd evita duplicados al
  // re-entrar al tab (AGENTS.md: idempotencia de eventos).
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
// el save continÃºa en segundo plano. Se invalida en destroyCambiarTono.
let pitchRenderSession = 0;

function getNetSemitones() {
  // Control Ãºnico -12â€¦+12. Se mantiene lectura de los selectores viejos por
  // compatibilidad (si existieran, se suman como antes).
  const single = $("pitchSemitones");
  if (single) {
    const v = parseInt(single.value || "0", 10);
    return Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0;
  }
  const up = parseInt(($("pitchUpSelect")?.value) || "0", 10);
  const down = parseInt(($("pitchDownSelect")?.value) || "0", 10);
  return up - down;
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

  // B4: dos ejecuciones concurrentes hacÃ­an innerHTML + appendChild a la vez
  // â†’ lista con opciones repetidas.
  if (pitchOptionsPending) return;
  pitchOptionsPending = true;

  // C5: token de sesiÃ³n para no poblar el select si se cambiÃ³ de pestaÃ±a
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
// ðŸŽ§ SELECCIONAR Y DECODIFICAR AUDIO DESDE CLOUDFLARE STORAGE / SUPABASE
// ====================================================================
export async function loadSelectedPitchKaraoke() {
  const select = $("pitchKaraokeSelect");
  const status = $("pitchLoadStatus");

  const id = select?.value;
  if (!id) {
    toast("âš ï¸ Selecciona un archivo karaoke de la lista.", "warn");
    return;
  }

  // T5: anti-reentrada â€” doble clic en "Cargar" interleaveaba pitchAudioBuffer
  // y pitchSelectedItem (se guardaba el audio con el nombre de OTRO Ã­tem).
  if (pitchLoadPending) return;
  pitchLoadPending = true;

  // FIX #8: token de sesiÃ³n. Si el usuario cambia de pestaÃ±a durante el
  // fetch/decode, destroyCambiarTono() cierra el AudioContext y limpia el
  // estado; sin esta validaciÃ³n la carga seguÃ­a, creaba un contexto nuevo que
  // NADIE cerraba y repuebla el DOM ya destruido (con alert en otra pestaÃ±a).
  const sesion = pitchRenderSession;

  try {
    if (status) status.textContent = "Estado: cargando y decodificando audioâ€¦";

    const item = await getLibraryItemsByIdFromSupabase(id);
    if (sesion !== pitchRenderSession) return;
    const audioUrlCloud = item ? (item.file_url || item.audioUrl || item.audioBlob) : null;
    console.log("[CambiarTono] item:", item ? item.id : null, item ? item.name : null);
    console.log("[CambiarTono] audioUrlCloud:", audioUrlCloud);

    if (!item || !audioUrlCloud) {
      if (status) status.textContent = "Estado: el archivo no tiene un enlace de audio vÃ¡lido.";
      toast("âš ï¸ Este archivo karaoke no contiene audio en la nube.", "warn");
      return;
    }

    stopPitchShifted();

    if (!pitchAudioContext || pitchAudioContext.state === "closed") {
      pitchAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // C2: si se cambiÃ³ de pestaÃ±a mientras se creaba el contexto, cerrarlo
    // y abortar para no dejar un AudioContext huÃ©rfano en segundo plano.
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

      // SesiÃ³n invalidada durante la descarga: abortar sin tocar el contexto
      // (puede haber sido cerrado y puesto a null por destroy).
      if (sesion !== pitchRenderSession) return;

      // Decodificar en una variable LOCAL y publicar solo si la sesiÃ³n sigue
      // viva: asÃ­ un destroy a mitad de decode no deja buffers zombi.
      let decodificado = null;
      try {
        decodificado = await pitchAudioContext.decodeAudioData(arrayBuffer.slice(0));
      } catch (decodeErr) {
        // Si destroy cerrÃ³ el contexto durante el decode, el fallo es esperado
        // (y estamos en otra pestaÃ±a): abortar en silencio, sin alert.
        if (sesion !== pitchRenderSession) return;
        console.error("[CambiarTono] decodeAudioData fallÃ³:", decodeErr);
        throw new Error("El formato de audio no se pudo decodificar: " + decodeErr.message);
      }
      if (sesion !== pitchRenderSession) return;
      pitchAudioBuffer = decodificado;
    } catch (fetchErr) {
      if (sesion !== pitchRenderSession) return;
      console.error("[CambiarTono] error descargando/decodificando:", fetchErr);
      // Limpiar el buffer viejo: si no, Play tocarÃ­a el tema anterior.
      pitchAudioBuffer = null;
      pitchSelectedItem = null;
      const playBtn = $("pitchPlayBtn");
      if (playBtn) playBtn.disabled = true;
      const saveBtn2 = $("pitchSaveBtn");
      if (saveBtn2) saveBtn2.disabled = true;
      if (status) status.textContent = "Estado: âŒ no se pudo decodificar el audio (" + fetchErr.message + ").";
      toast("âŒ No se pudo descargar/decodificar el audio: " + fetchErr.message, "error");
      return;
    }
    console.log("[CambiarTono] audio decodificado OK, duraciÃ³n:", pitchAudioBuffer.duration, "canales:", pitchAudioBuffer.numberOfChannels);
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
        // FIX #8: destroy durante la precarga del worklet â†’ no escribir mÃ¡s
        // estado (pitchAudioBuffer ya es null y el status tirarÃ­a TypeError).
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
    if (status) status.textContent = "Estado: âŒ no se pudo decodificar el audio.";
    toast("âŒ No se pudo decodificar el audio: " + e.message, "error");
  } finally {
    // T5: liberar la reentrada en TODOS los caminos (Ã©xito, error y returns).
    pitchLoadPending = false;
  }
}

// ====================================================================
// ðŸ”Š REPRODUCCIÃ“N EN TIEMPO REAL UTILIZANDO AUDIO-WORKLET
// ====================================================================
// FIX #28: AudioWorklet es obligatorio para este mÃ³dulo (preview y render).
// Sin este chequeo el usuario solo veÃ­a "No se pudo cargar el procesador" sin
// entender nada; en navegadores viejos conviene decirlo claro.
function audioWorkletSoportada() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  return typeof window.AudioWorkletNode !== "undefined"
    && Ctor && Ctor.prototype && ("audioWorklet" in Ctor.prototype);
}

function audioWorkletNoSoportado() {
  const soportado = audioWorkletSoportada();
  if (!soportado) {
    toast("âŒ Tu navegador no soporta AudioWorklet, necesario para Cambiar tono.\nUsa una versiÃ³n reciente de Chrome, Edge o Firefox.", "error", 6000);
  }
  return !soportado;
}

export async function playPitchShifted() {
  if (!pitchAudioBuffer) {
    toast("âš ï¸ Primero carga un archivo karaoke desde Biblioteca.", "warn");
    return;
  }
  if (audioWorkletNoSoportado()) return;

  // FIX: evitar doble arranque (dos clicks rÃ¡pidos durante el await de carga
  // del worklet / resume) que dejaba dos BufferSource sonando a la vez, con
  // pitchSourceNode apuntando solo al Ãºltimo (el otro quedaba huÃ©rfano).
  if (pitchStartPending) return;
  if (pitchIsPlaying) return;
  // B1: parar lo anterior ANTES de marcar pitchStartPending â€” si no,
  // stopPitchShifted() (de abajo) auto-abortarÃ­a este mismo arranque.
  stopPitchShifted();
  pitchStartPending = true;
  pitchAbortRequested = false;

  // FIX #17: token de sesiÃ³n para no revivir un contexto destruido.
  const sesion = pitchRenderSession;

  try {
    if (!pitchAudioContext || pitchAudioContext.state === "closed") {
      pitchAudioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // C2: si se cambiÃ³ de pestaÃ±a mientras se creaba el contexto, cerrarlo
    // y abortar para no dejar un AudioContext huÃ©rfano en segundo plano.
    if (sesion !== pitchRenderSession) {
      pitchAudioContext?.close().catch(() => {});
      pitchAudioContext = null;
      return;
    }

    try {
      await loadPitchShifterProcessor(pitchAudioContext);
    } catch (e) {
      if (sesion !== pitchRenderSession) return;
      console.error("Worklet no cargÃ³:", e);
      toast("âŒ No se pudo cargar el procesador de audio: " + e.message, "error");
      return;
    }
    // destroyCambiarTono() durante la carga del worklet: el contexto ya es
    // null/cerrado; abortar en silencio (el finally libera pitchStartPending).
    // B1: idem si el usuario pulsÃ³ "Detener" durante la precarga.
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

      // Reanudar el contexto DESPUÃ‰S de stopPitchShifted() (que lo suspende)
      // y de armar el grafo, justo antes de reproducir, para que sÃ­ suene.
      if (pitchAudioContext.state === "suspended") {
        await pitchAudioContext.resume();
      }
      // FIX #17: destroy durante el resume â†’ no hacer start() (el contexto y
      // los nodos ya fueron destruidos por destroyCambiarTono).
      // B1: idem si se pulsÃ³ "Detener" durante el resume.
      if (sesion !== pitchRenderSession || pitchAbortRequested) return;

      pitchSourceNode.start();
      pitchIsPlaying = true;

      const st = $("pitchPlayStatus");
      if (st) st.textContent = "Estado: â–¶ï¸ reproduciendo con tono modificadoâ€¦";
    } catch (e) {
      if (sesion !== pitchRenderSession) return;
      console.error("Error iniciando reproducciÃ³n con pitch shift:", e);
      toast("âŒ Error iniciando el cambio de tono: " + e.message, "error");
      stopPitchShifted();
    }
  } finally {
    pitchStartPending = false;
  }
}

export function stopPitchShifted() {
  // B1: si hay un arranque en vuelo (precargando worklet/resume), pedir su
  // aborto para que no arranque la mÃºsica despuÃ©s de pulsar "Detener".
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
  if (st) st.textContent = "Estado: â¹ï¸ detenido.";
}

export function audioBufferToWavBlob(buffer) {
  // T3: el resto del pipeline (exportStereoWav/encodeWav) trabaja a 2 canales
  // como mÃ¡ximo. Un WAV 5.1 se guardaba con 6 canales y luego no encajaba.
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

export async function savePitchShiftedToLibrary() {
  if (!pitchAudioBuffer) {
    toast("âš ï¸ Primero carga un archivo karaoke desde Biblioteca.", "warn");
    return;
  }

  const semitones = getNetSemitones();

  const status = $("pitchSaveStatus");
  const btn = $("pitchSaveBtn");

  if (btn) btn.disabled = true;
  if (status) status.textContent = "Estado: ðŸ”„ procesando audio con el nuevo tonoâ€¦";

  // T2: token visible tambiÃ©n en el catch (renderSession se declaraba dentro
  // del try y no existÃ­a si el fallo ocurrÃ­a antes de asignarlo).
  const sesionGuardado = pitchRenderSession;

  try {
    if (!window.CloudflareStorage?.saveLibraryItemToCloudflare) {
      throw new Error("CloudflareStorage no estÃ¡ disponible.");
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
        if (status) status.textContent = `Estado: ðŸ”„ procesando audio con el nuevo tonoâ€¦ ${Math.round(p * 100)}%`;
      });
    }
    // Si se cambiÃ³ de tab durante el render, no seguir (ni codificar ni subir).
    if (renderSession !== pitchRenderSession) {
      console.log("ðŸ§¹ Render de tono descartado: se cambiÃ³ de pestaÃ±a.");
      if (status) status.textContent = "Estado: cancelado (cambiaste de pestaÃ±a).";
      return;
    }
    if (status) status.textContent = "Estado: ðŸ’¾ codificando WAVâ€¦";
    // Ceder un frame para que el estado pinte antes del trabajo pesado.
    await new Promise(r => setTimeout(r, 30));
    // Codificar en el worker (no bloquea la UI como el bucle manual).
    let wavBlob;
    try {
      wavBlob = await getAudioController().encodeWavToBlob(renderedBuffer);
    } catch (encodeErr) {
      console.warn("Encode en worker fallÃ³, usando codificador local:", encodeErr);
      wavBlob = audioBufferToWavBlob(renderedBuffer);
    }
    // El token tambiÃ©n cubre encode/upload (antes seguÃ­an tras el destroy).
    if (renderSession !== pitchRenderSession) {
      console.log("ðŸ§¹ Encode de tono descartado: se cambiÃ³ de pestaÃ±a.");
      if (status) status.textContent = "Estado: cancelado (cambiaste de pestaÃ±a).";
      return;
    }
    if (status) status.textContent = `Estado: â˜ï¸ subiendo a la nube (${(wavBlob.size / 1048576).toFixed(1)} MB, puede tardar)â€¦`;

    const nameInput = $("pitchSaveName");
    const signo = semitones > 0 ? "+" : "";
    const baseName = (pitchSelectedItem?.name || "Karaoke").replace(/\s*\(tono modificado\)\s*$/i, "");
    const finalName = (nameInput && nameInput.value.trim())
      ? nameInput.value.trim()
      : `${baseName} (${signo}${semitones} semitonos)`;

    const resultadoSubida = await window.CloudflareStorage.saveLibraryItemToCloudflare({
      name: finalName,
      type: "karaoke",
      blob: wavBlob,
      transcription: pitchSelectedItem?.transcription || [],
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

    // C6: chequear sesiÃ³n antes de invalidar el cachÃ©: si se cambiÃ³ de pestaÃ±a,
    // la subida ya no se puede cancelar, pero al menos no se toca la UI ni el
    // cachÃ© de Biblioteca.
    if (renderSession !== pitchRenderSession) {
      console.log("ðŸ§¹ Subida de tono completada tras cambiar de pestaÃ±a: no se refresca la UI.");
      return;
    }

    // La subida inserta directo en Supabase (cloudflare-storage.js): invalidar
    // el cache de Biblioteca para que el prÃ³ximo render traiga el archivo nuevo.
    invalidateLibraryCache();

    if (status) status.textContent = "Estado: Â¡Guardado en la nube con Ã©xito! âœ…";
    toast(`ðŸŽ¯ "${finalName}" guardado correctamente en tu biblioteca.`, "ok");

    await renderLibrary("todos");
    if (typeof window.loadMyKaraokeSongs === "function") {
      await window.loadMyKaraokeSongs();
    }
    await loadPitchKaraokeOptions();
  } catch (e) {
    if (sesionGuardado !== pitchRenderSession) {
      console.log("ðŸ§¹ Error de guardado descartado: cambiaste de pestaÃ±a.");
      return;
    }
    console.error("Error guardando audio modificado:", e);
    if (status) status.textContent = "Estado: âŒ error al guardar.";
    toast("âŒ Error al guardar las modificaciones en la base de datos: " + e.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function sendPitchShiftedToKaraokeMonitor() {
  if (!pitchLastSavedId) {
    toast("âš ï¸ Primero guarda el archivo con tono cambiado para poder enviarlo al monitor.", "warn");
    return;
  }

  // T4: token + anti-reentrada (el botÃ³n no se deshabilitaba: doble clic =
  // dos loadKaraokeSong concurrentes; salir del tab durante el await = alert
  // y escrituras del DOM en otra pestaÃ±a).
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
    // veÃ­a dataset.loadedId vacÃ­o y recargaba la misma canciÃ³n al entrar.
    const track = $("karaokeTrack");
    if (track) track.dataset.loadedId = String(pitchLastSavedId);
    const select = $("karaokeTrackSelect");
    if (select) select.value = String(pitchLastSavedId);

    const status = $("pitchSaveStatus");
    if (status) {
      status.textContent = "Estado: âœ… archivo cargado en el monitor karaoke.";
    }

    toast("âœ… Enviado al monitor karaoke.\n\nVe a la pestaÃ±a Karaoke y presiona 'ðŸŽ™ï¸ Iniciar GrabaciÃ³n' para empezar a cantar.", "ok", 6000);
  } catch (e) {
    if (sesion !== pitchRenderSession) return;
    console.error("Error enviando al monitor karaoke desde Cambiar tono:", e);
    toast("âŒ No se pudo enviar al monitor karaoke: " + e.message, "error");
  } finally {
    sendPending = false;
    if (sendBtn && sesion === pitchRenderSession) sendBtn.disabled = false;
  }
}

export async function renderPitchShiftOffline(audioBuffer, semitones, onProgress) {
  if (!audioBuffer) {
    throw new Error("renderPitchShiftOffline requiere un audioBuffer vÃ¡lido.");
  }
  // FIX #28: el render offline NO tiene fallback sin worklet. Lanzar un error
  // claro (el catch de savePitchShiftedToLibrary lo muestra) en vez de un
  // "addModuleOnce: este AudioContext no soporta AudioWorklet" crÃ­ptico.
  if (!audioWorkletSoportada()) {
    throw new Error("Tu navegador no soporta AudioWorklet, necesario para cambiar el tono.");
  }

  const ratio = Math.pow(2, semitones / 12);
    // FIX: DuraciÃ³n invariante 1:1 para sincronÃ­a con karaoke.
    // FIX phase vocoder: el worklet es STFT con ventana de 2048 muestras.
    // Su latencia de anÃ¡lisis es exactamente 2048 muestras: los primeros
    // `latency` samples del render son silencio y el contenido del audio
    // aparece desplazado a partir de ahÃ­. Recortamos ese prefijo y
    // compensamos con un colchÃ³n al final para que no se pierda la cola.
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



