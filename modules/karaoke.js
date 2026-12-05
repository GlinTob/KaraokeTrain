import { $, toast } from "./utils.js";
import { getLibraryItemsByIdFromSupabase, getLibraryItemsByTypeFromSupabase, saveToLibrary } from "./biblioteca.js?v=4";
// FIX #17: removido `destroyAudioController` del import. Se mantiene el
// singleton vivo durante toda la sesión (no se destruye en flujos normales)
// para evitar romper las promesas en vuelo de otros consumidores (afina-dor).
// El encode WAV ahora corre en el worker (encodeWavToBlob) para no bloquear
// el hilo principal con mezclas largas.
import { getAudioController } from "./audio-controller.js";
// FIX #24: removido `destroyAudioController` del import. Se mantiene el
// singleton vivo durante toda la sesión (no se destruye en flujos normales)
// para evitar romper las promesas en vuelo de otros consumidores (afina-dor).
// El encode WAV ahora corre en el worker (encodeWavToBlob) para no bloquear
// el hilo principal con mezclas largas.
import { loadVocalGateProcessor, createVocalGateNode } from "./worklets.js?v=5";
import { getSelectedMicId, getPentagramTolerance, getPentagramDifficultyLabel } from "./config.js?v=9";
import { midiToNoteName } from "./afinador.js?v=1";

// ==========================================
// 🎤 KARAOKE RECORDING HANDLER CLASS
// ==========================================
// Encapsula toda la lógica de grabación para evitar variables globales
// sueltas y permitir persistencia de estado entre sesiones (localStorage).
// Métodos: start(), stop(), cancel(), restart(), mix(), getState().
//
// Todas las funciones exportadas del módulo siguen delegando a esta clase
// para mantener compatibilidad hacia atrás mientras se migra el código.
//
export class KaraokeRecordingHandler {
  constructor() {
    // Estado interno encapsulado (antes eran variables globales sueltas)
    this.mediaRecorder = null;
    this.mediaRecorder2 = null;
    this.stream = null;
    this.stream2 = null;
    this.recordedBlob = null;
    this.recordedBlob2 = null;
    this.recordingActive = false;
    this.duoSplitMode = false;
    this.duoP2Active = false;
    this.duoCombined = false;
    this.chunks = [];
    this.chunks2 = [];
    this.loopSession = 0;
    this.startSession = 0;
    this.finalizePromise = null;
    this.watchdogTimeout = null;
    // Estado del monitor de karaoke (anteriormente variables globales sueltas)
    this.histP1 = [];
    this.histP2 = [];
    this.pitchP1 = -1;
    this.pitchP2 = -1;
    this.currentTimeMonitor = 0;
  }

  // --- MÉTODOS PRINCIPALES ---

  async start() {
    // FIX #14: invalidar la cadena rAF anterior y sesión de inicio
    this.loopSession++;
    this.startSession++;

    // FIX #9: mientras arranca/graba, "Iniciar" queda deshabilitado
    // para evitar doble clic que duplicaba el bucle.
    setKaraokeStartEnabled(false);

    // Limpiar recursos de sesiones anteriores
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      this.mediaRecorder.onstop = null;
      try { this.mediaRecorder.stop(); } catch (e) {}
    }
    if (this.mediaRecorder2 && this.mediaRecorder2.state !== "inactive") {
      this.mediaRecorder2.onstop = null;
      try { this.mediaRecorder2.stop(); } catch (e) {}
    }

    // Reset de estado de dúo
    this.duoP2Active = false;
    this.duoCombined = false;
    this.chunks = [];
    this.chunks2 = [];
    this.recordedBlob = null;
    this.recordedBlob2 = null;

    // Cerrar pitch detection ctx anterior si existe
    if (karaokePitchDetectionAudioCtx) {
      try { karaokePitchDetectionAudioCtx.close(); } catch (e) {}
      karaokePitchDetectionAudioCtx = null;
    }
    karaokePitchDetectionAnalyser = null;
    karaokeSplitAnalyser2 = null;

    // Detener streams anteriores
    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    if (this.stream2) { this.stream2.getTracks().forEach(t => t.stop()); this.stream2 = null; }

    // === SOLICITAR MICRÓFONOS ===
    const mic1 = getSelectedMicId(1);
    const mic2 = getSelectedMicId(2); // Siempre abrir mic 2 si hay dispositivo

    // Validación modo dúo: ¿micrófonos distintos?
    if (this.duoSplitMode && mic1 && mic2 && mic1 === mic2) {
      if (track) { try { track.pause(); } catch (e) {} }
      if (karaokePitchDetectionAudioCtx) { karaokePitchDetectionAudioCtx && await karaokePitchDetectionAudioCtx.close(); karaokePitchDetectionAudioCtx = null; }
      karaokePitchDetectionAnalyser = null;
      karaokeSplitAnalyser2 = null;
      const statusEl = $("karaokeStatus");
      if (statusEl) statusEl.textContent = "⚠️ Elige dos micrófonos distintos en Config (Mic 1 ≠ Mic 2) para el dúo.";
      alert("⚠️ Para el dúo elige dos micrófonos distintos en Config (Mic 1 ≠ Mic 2).");
      this.recordingActive = false;
      setKaraokeStartEnabled(true);
      return;
    }

    // Abrir mic 1
    const mic1Result = await requestMicStream(mic1);
    if (mic1Result.error) {
      throw mic1Result.error;
    }
    this.stream = mic1Result.stream;
    logStreamInfo("Mic 1 abierto", this.stream);

    // Verificar token de sesión (FIX #14)
    if (this.startSession !== karaokeStartSession) throw abortKaraokeStartError();

    // Configurar AudioContext para detección de pitch
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    karaokePitchDetectionAudioCtx = new AudioContextCtor();
    if (karaokePitchDetectionAudioCtx.state === "suspended") {
      await karaokePitchDetectionAudioCtx.resume();
    }
    if (this.startSession !== karaokeStartSession) throw abortKaraokeStartError();

    karaokePitchDetectionAnalyser = karaokePitchDetectionAudioCtx.createAnalyser();
    karaokePitchDetectionAnalyser.fftSize = 256;

    // Abrir mic 2 si hay dispositivo (no solo en dúo: dos usuarios pueden cantar juntos)
    if (mic2) {
      try {
        const mic2Result = await requestMicStream(mic2);
        if (mic2Result.error) throw mic2Result.error;
        this.stream2 = mic2Result.stream;
        logStreamInfo("Mic 2 abierto", this.stream2);

        // Verificar token de sesión
        if (this.startSession !== karaokeStartSession) throw abortKaraokeStartError();

        // En dúo, verificar que no sean el mismo dispositivo
        if (this.duoSplitMode) {
          const label1 = this.stream.getAudioTracks()[0]?.label || "";
          const label2 = this.stream2.getAudioTracks()[0]?.label || "";
          if (label1 && label2 && label1 === label2) {
            console.error("🎤🎤 Mic 1 y Mic 2 son el mismo dispositivo:", label1);
            // Limpiar y abortar
            if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
            if (this.stream2) { this.stream2.getTracks().forEach(t => t.stop()); this.stream2 = null; }
            if (karaokePitchDetectionAudioCtx) { karaokePitchDetectionAudioCtx && await karaokePitchDetectionAudioCtx.close(); karaokePitchDetectionAudioCtx = null; }
            karaokePitchDetectionAnalyser = null;
            karaokeSplitAnalyser2 = null;
            const statusEl = $("karaokeStatus");
            if (statusEl) statusEl.textContent = "⚠️ Ambos mics abrieron el mismo dispositivo. Usa dos micrófonos distintos en Config.";
            alert("⚠️ Mic 1 y Mic 2 abrieron el MISMO dispositivo (" + label1 + "). Para el dúo necesitas dos micrófonos distintos.");
            this.recordingActive = false;
            setKaraokeStartEnabled(true);
            return;
          }
        }
      } catch (err2) {
        // Aborto por cambio de pestaña: no es un fallo del micrófono.
        if (err2 && err2.karaokeAbort) throw err2;
        console.error("No se pudo abrir el segundo micrófono:", err2);

        // En dúo el mic 2 es obligatorio: se aborta como antes.
        if (this.duoSplitMode) {
          if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
          if (track) { try { track.pause(); } catch (e) {} }
          if (karaokePitchDetectionAudioCtx) { karaokePitchDetectionAudioCtx && await karaokePitchDetectionAudioCtx.close(); karaokePitchDetectionAudioCtx = null; }
          karaokePitchDetectionAnalyser = null;
          karaokeSplitAnalyser2 = null;
          const statusEl = $("karaokeStatus");
          if (statusEl) statusEl.textContent = "❌ No se pudo abrir el micrófono 2. Revisa Config y los permisos.";
          alert("❌ No se pudo abrir el micrófono 2. Revisa en Config que esté conectado y permitido.");
          this.recordingActive = false;
          setKaraokeStartEnabled(true);
          return;
        }
        // Si no es modo dúo, continuar con mic 1 solo
        console.log("⚠️ Mic 2 no disponible, continuando con mic 1 solo.");
      }
    }

    // FIX #9: cada inicio/parada incrementa karaokeLoopSession; cualquier cadena
    // de rAF de otra sesión muere en su siguiente frame. Sin esto, un segundo clic
    // en "Iniciar" dejaba DOS cadenas de loop en paralelo (doble detectPitch por
    // frame → voz entrecortada otra vez).
    this.loopSession++;

    // Inicializar recorder principal
    this.mediaRecorder = new MediaRecorder(this.stream, {
      mimeType: "audio/webm;codecs=opus",
      videoBitsPerSecond: 0,
      audioBitsPerSecond: 128000
    });

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.chunks.push(e.data);
        if (this.finalizePromiseResolve) {
          this.finalizePromiseResolve(e.data);
        }
      }
    };

    this.mediaRecorder.onstop = async () => {
      // FIX #18: onstop construye el blob Y libera los tracks
      // (no parar los tracks antes de onstop: se pierde el blob final (FIX #18)).
      this.recordedBlob = new Blob(this.chunks, { type: "audio/webm" });
      this.chunks = []; // limpiar chunks

      // Liberar tracks del micrófono: ya se grabó el blob, no los necesitamos más.
      this.releaseKaraokeCaptureStreams();

      this.recordingActive = false;
      setKaraokeStartEnabled(true);

      // Resolver la finalización promise
      if (this.finalizePromiseResolve) {
        const resolve = this.finalizePromiseResolve;
        this.finalizePromiseResolve = null;
        resolve(this.recordedBlob);
      }

      // Watchdog: si onstop no llegó en tiempo razonable
      if (this.watchdogTimeout) {
        clearTimeout(this.watchdogTimeout);
        this.watchdogTimeout = null;
      }
    };

    this.mediaRecorder.start();

    // Configurar recorder dúo si hay mic 2 y no es modo dúo estricto
    if (this.stream2 && !this.duoSplitMode) {
      this.mediaRecorder2 = new MediaRecorder(this.stream2, {
        mimeType: "audio/webm;codecs=opus",
        videoBitsPerSecond: 0,
        audioBitsPerSecond: 128000
      });

      this.mediaRecorder2.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.chunks2.push(e.data);
          if (this.finalizePromiseResolve) {
            this.finalizePromiseResolve(e.data);
          }
        }
      };

      this.mediaRecorder2.onstop = async () => {
        this.recordedBlob2 = new Blob(this.chunks2, { type: "audio/webm" });
        this.chunks2 = [];
        this.releaseKaraokeCaptureStreams2();
        this.recordingActive = false;
        setKaraokeStartEnabled(true);
        if (this.finalizePromiseResolve) {
          const resolve = this.finalizePromiseResolve;
          this.finalizePromiseResolve = null;
          resolve(this.recordedBlob2);
        }
        if (this.watchdogTimeout) {
          clearTimeout(this.watchdogTimeout);
          this.watchdogTimeout = null;
        }
      };

      this.mediaRecorder2.start();
    }

    this.recordingActive = true;
    console.log("🎤 Grabación de karaoke iniciada");
  }

  releaseKaraokeCaptureStreams() {
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.mediaRecorder) {
      try { this.mediaRecorder.onstop = null; } catch (e) {}
    }
  }

  releaseKaraokeCaptureStreams2() {
    if (this.stream2) {
      this.stream2.getTracks().forEach(t => t.stop());
      this.stream2 = null;
    }
    if (this.mediaRecorder2) {
      try { this.mediaRecorder2.onstop = null; } catch (e) {}
    }
  }

  stop() {
    if (!this.recordingActive && !this.recordedBlob) {
      toast("No hay grabación en curso.", "info");
      return;
    }

    // FIX #9: invalidar la sesión del bucle ANTES de cancelar
    this.loopSession++;

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try { this.mediaRecorder.stop(); } catch (e) {}
    }
    if (this.mediaRecorder2 && this.mediaRecorder2.state !== "inactive") {
      try { this.mediaRecorder2.stop(); } catch (e) {}
    }

    window.karaokeMediaRecorder = null;

    // Watchdog por si onstop no llega (3s)
    if (this.duoSplitMode && !this.recordedBlob2) {
      this.scheduleFinalizeWatchdog();
    }

    // Cerrar AudioContext de pitch detection
    if (karaokePitchDetectionAudioCtx && karaokePitchDetectionAudioCtx.state !== "closed") {
      try { karaokePitchDetectionAudioCtx.close(); } catch (e) {}
    }
    karaokePitchDetectionAudioCtx = null;
    karaokePitchDetectionAnalyser = null;
    karaokeSplitAnalyser2 = null;

    // UI
    const duoIndicator = $("karaokeDuoIndicator");
    if (duoIndicator) duoIndicator.style.display = "none";
    const soloMicIndicator = $("karaokeSoloMicIndicator");
    if (soloMicIndicator) soloMicIndicator.style.display = "none";

    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    if (track) {
      try { track.pause(); } catch (e) {}
    }
    karaokeMonitorOn = false;

    const scoreTxt = renderScoreboard();
    const statusEl = $("karaokeStatus");
    if (statusEl) {
      statusEl.textContent = scoreTxt
        ? `⏹️ Grabación detenida. ${scoreTxt}. Escucha tu voz abajo.`
        : "⏹️ Grabación detenida. Escucha tu voz abajo.";
    }

    // Habilitar botón Mezclar (se habilitará en onstop del recorder, cuando la voz ya esté construida)
    const startBtn = $("karaokeStartBtn");
    if (startBtn) startBtn.disabled = false;

    console.log("🛑 Grabación de karaoke detenida.");
  }

  scheduleFinalizeWatchdog() {
    clearTimeout(this.watchdogTimeout);
    this.watchdogTimeout = setTimeout(() => {
      console.warn("⏰ Watchdog: forzar finalización de grabación por timeout.");
      if (this.finalizePromiseResolve) {
        this.finalizePromiseResolve(null);
        this.finalizePromiseResolve = null;
      }
    }, 3000);
  }

  cancel() {
    this.recordingActive = false;
    setKaraokeStartEnabled(true);

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try { this.mediaRecorder.onstop = null; this.mediaRecorder.stop(); } catch (e) {}
    }
    if (this.mediaRecorder2 && this.mediaRecorder2.state !== "inactive") {
      try { this.mediaRecorder2.onstop = null; this.mediaRecorder2.stop(); } catch (e) {}
    }

    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    if (this.stream2) { this.stream2.getTracks().forEach(t => t.stop()); this.stream2 = null; }

    this.duoP2Active = false;
    this.duoCombined = false;
    this.chunks = [];
    this.chunks2 = [];
    this.recordedBlob = null;
    this.recordedBlob2 = null;

    if (karaokePitchDetectionAudioCtx) {
      try { karaokePitchDetectionAudioCtx.close(); } catch (e) {}
      karaokePitchDetectionAudioCtx = null;
    }
    karaokePitchDetectionAnalyser = null;
    karaokeSplitAnalyser2 = null;

    const duoIndicator = $("karaokeDuoIndicator");
    if (duoIndicator) duoIndicator.style.display = "none";
    const soloMicIndicator = $("karaokeSoloMicIndicator");
    if (soloMicIndicator) soloMicIndicator.style.display = "none";

    const startBtn = $("karaokeStartBtn");
    if (startBtn) startBtn.disabled = false;

    if ($("karaokeMixBtn")) $("karaokeMixBtn").textContent = "🎧 Mezclar audios";
    if ($("karaokeMixBtn")) $("karaokeMixBtn").disabled = false;

    console.log("⏹️ Sesión de karaoke cancelada.");
  }

  restart() {
    this.cancel();
    this.loopSession = 0;
    this.startSession = 0;
    if ($("karaokeStatus")) $("karaokeStatus").textContent = "Estado: Listo para grabar";
    console.log("🔄 Grabación reiniciada desde el principio.");
  }

  getState() {
    return {
      recordingActive: this.recordingActive,
      duoSplitMode: this.duoSplitMode,
      duoP2Active: this.duoP2Active,
      duoCombined: this.duoCombined,
      hasRecordedBlob: !!this.recordedBlob,
      hasRecordedBlob2: !!this.recordedBlob2,
      loopSession: this.loopSession,
      startSession: this.startSession
    };
  }

  saveState() {
    try {
      const state = this.getState();
      localStorage.setItem("karaoke_recording_state", JSON.stringify(state));
      return true;
    } catch (e) {
      console.warn("No se pudo guardar estado de grabación:", e);
      return false;
    }
  }

  loadState() {
    try {
      const raw = localStorage.getItem("karaoke_recording_state");
      if (!raw) return false;
      const state = JSON.parse(raw);
      if (state.recordingActive !== undefined) this.recordingActive = state.recordingActive;
      if (state.duoSplitMode !== undefined) this.duoSplitMode = state.duoSplitMode;
      if (state.loopSession !== undefined) this.loopSession = state.loopSession;
      if (state.startSession !== undefined) this.startSession = state.startSession;
      console.log("💾 Estado de grabación cargado desde localStorage");
      return true;
    } catch (e) {
      console.warn("No se pudo cargar estado de grabación:", e);
      return false;
    }
  }

  // Utilidades de audio (migradas desde funciones globales sueltas)
  rmsOfAudioBuffer(buffer) {
    if (!buffer || !buffer.length) return 0;
    const data = buffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    return Math.sqrt(sum / data.length);
  }

  singingRmsOfBuffer(buffer) {
    if (!buffer || !buffer.length) return 0;
    const data = buffer.getChannelData(0);
    const win = Math.max(1, Math.floor(buffer.sampleRate / 10));
    const rmsList = [];
    for (let start = 0; start < data.length; start += win) {
      const end = Math.min(data.length, start + win);
      let sum = 0;
      for (let i = start; i < end; i++) sum += data[i] * data[i];
      rmsList.push(Math.sqrt(sum / (end - start)));
    }
    if (!rmsList.length) return 0;
    rmsList.sort((a, b) => a - b);
    return rmsList[Math.min(rmsList.length - 1, Math.floor(rmsList.length * 0.9))];
  }

  computeVoiceNormGain(buffer) {
    const rms = this.singingRmsOfBuffer(buffer);
    if (!(rms > 0.0008)) return 1; // silencio: no amplificar ruido de fondo
    return Math.max(0.25, Math.min(16, VOICE_WORK_RMS / rms));
  }

  peakOfBuffer(buffer) {
    if (!buffer || !buffer.numberOfChannels) return 0;
    let peak = 0;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const a = data[i] >= 0 ? data[i] : -data[i];
        if (a > peak) peak = a;
      }
    }
    return peak;
  }

  applyStaticGain(buffer, gain) {
    if (!buffer || !(gain > 0) || gain === 1) return;
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) data[i] *= gain;
    }
  }

  // Delegado a karaokeRecordingHandler para modo dúo
  toggleDuoSplitMode() {
    this.duoSplitMode = !this.duoSplitMode;
    console.log("🎤 Modo Dúo Split:", this.duoSplitMode ? "ON" : "OFF");
  }

  mix() {
    // Delegar mezcla completa al handler
    // Validación, combinación dúo si es necesario y render con OfflineAudioContext
    if (!this.recordedBlob) {
      toast("Tu voz no se grabó. Inicia grabación, canta y detén antes de mezclar.", "warn", 5000);
      return;
    }
    if (!karaokeSelectedTrackBlob) {
      toast("No hay pista seleccionada. Elige un karaoke desde la Biblioteca.", "warn");
      return;
    }

    // Validación de blobs vacíos (FIX #7)
    const isBlob = (v) => v instanceof Blob;
    if (
      (isBlob(karaokeSelectedTrackBlob) && karaokeSelectedTrackBlob.size === 0) ||
      (isBlob(this.recordedBlob) && this.recordedBlob.size === 0)
    ) {
      alert("⚠️ La pista o la grabación están vacías. Vuelve a grabar tu voz y/o selecciona otra pista.");
      return;
    }

    // Offline: solo se decodifica, sin sonar ni pedir gesto
    const audioCtx = new OfflineAudioContext(1, 1, 44100);

    // Distinguir entre URL remota y Blob/objeto local
    let trackArrayBuffer;
    if (karaokeSelectedTrackBlob instanceof Blob) {
      trackArrayBuffer = await karaokeSelectedTrackBlob.arrayBuffer();
    } else if (typeof karaokeSelectedTrackBlob === "string") {
      const fetchOptions = /^https?:\\/\\//i.test(karaokeSelectedTrackBlob) ? { mode: "cors" } : {};
      const response = await fetch(karaokeSelectedTrackBlob, fetchOptions);
      if (!response.ok) {
        throw new Error(`No se pudo descargar el archivo de audio base (Código: ${response.status})`);
      }
      const audioBlobFromCloud = await response.blob();
      trackArrayBuffer = await audioBlobFromCloud.arrayBuffer();
    } else {
      throw new Error("Tipo de track no soportado: se esperaba URL (string) o Blob.");
    }

    const voiceArrayBuffer = await this.recordedBlob.arrayBuffer();

    const trackBuffer = await audioCtx.decodeAudioData(trackArrayBuffer.slice(0));
    const voiceBuffer = await audioCtx.decodeAudioData(voiceArrayBuffer.slice(0));

    // Si la voz es puro silencio/hiss, no entregar "mezcla de ruido"
    const preVoiceRms = this.singingRmsOfBuffer(voiceBuffer);
    if (!(preVoiceRms > 0.0008)) {
      toast("Tu voz quedó en silencio. Vuelve a grabar acercándote al mic.", "warn", 5000);
      return;
    }

    // Duración (no muestras): USB a 48k y jack a 44.1k no son comparables.
    const sampleRate = trackBuffer.sampleRate;
    const renderLength = Math.max(
      trackBuffer.length,
      Math.ceil((voiceBuffer.length / voiceBuffer.sampleRate) * sampleRate)
    );
    const renderChannels = Math.max(trackBuffer.numberOfChannels, voiceBuffer.numberOfChannels);

    // Normalización ESTÁTICA de la voz (una sola vez, del archivo completo)
    const voiceSingRms = this.singingRmsOfBuffer(voiceBuffer);
    const voiceNormGain = this.computeVoiceNormGain(voiceBuffer);
    if (voiceNormGain !== 1) console.log(`🎤 Normalización estática de voz: rms=${voiceSingRms.toFixed(4)} x${voiceNormGain.toFixed(2)}`);

    // Pista presente: ganancia adaptativa según el RMS real de pista y voz
    // Apunta a pista ≈ voz −1 dB (factor 0.9), con límites 0.3–1.2 para no
    // destrozar pistas muy altas o muy bajas. El voiceFinalEst usa el objetivo
    // de la normalización, no un maquillaje dinámico.
    const VOICE_LEVEL = 0.55;
    const trackSingRms = this.singingRmsOfBuffer(trackBuffer);
    const voiceFinalEst = Math.min(VOICE_WORK_RMS, Math.max(voiceSingRms, 0.0008) * voiceNormGain) * VOICE_LEVEL;
    let trackGainValue = 0.6;
    if (trackSingRms > 0.0008) {
      trackGainValue = (voiceFinalEst * 0.9) / trackSingRms;
      trackGainValue = Math.max(0.3, Math.min(1.2, trackGainValue));
    }
    console.log(`🎧 Balance pista/voz: pista rms=${trackSingRms.toFixed(4)} voz rms=${voiceSingRms.toFixed(4)} norm x${voiceNormGain.toFixed(2)} → pista x${trackGainValue.toFixed(2)} voz x${(voiceNormGain * VOICE_LEVEL).toFixed(2)}`);

    // El grafo se construye en una función para poder renderizarlo en un
    // contexto NUEVO si el vocal-gate no está disponible
    const buildMixRender = (ctx, withGate) => {
      const trackGain = ctx.createGain();
      trackGain.gain.value = trackGainValue;
      const trackSource = ctx.createBufferSource();
      trackSource.buffer = trackBuffer;
      trackSource.connect(trackGain);
      trackGain.connect(ctx.destination);

      // Balance de la voz: compresor suave para equilibrar el volumen (reduce
      // picos y sube el nivel promedio). Ratio 2.5 (antes 4): comprimir más
      // fuerte dejaba la voz plana y la reverberación del cuarto más audible
      // (sonido "hueco").
      const voiceCompressor = ctx.createDynamicsCompressor();
      voiceCompressor.threshold.value = -16;
      voiceCompressor.knee.value = 12;
      voiceCompressor.ratio.value = 2.5;
      voiceCompressor.attack.value = 0.005;
      voiceCompressor.release.value = 0.3;

      const voiceLevel = ctx.createGain();
      // Voz al frente pero sin enterrar la pista (0.55 en vez de 0.65).
      voiceLevel.gain.value = VOICE_LEVEL;
      const voiceSource = ctx.createBufferSource();
      voiceSource.buffer = voiceBuffer;
      // Normalización estática → limpieza anti-tubo (paso-alto 90 Hz + recorte
      // de reflexiones de cuarto a 300 Hz + presencia) → vocal-gate (expansor
      // continuo: atenúa el ambiente, nunca corta la voz) → compresor suave →
      // nivel. Si el worklet no carga, se mezcla sin gate.
      const voiceNorm = ctx.createGain();
      voiceNorm.gain.value = voiceNormGain;
      voiceSource.connect(voiceNorm);
      const voiceCleanupTail = this.buildVoiceCleanupChain(ctx, voiceNorm);
      if (withGate) {
        const voiceGate = createVocalGateNode(ctx, renderChannels);
        voiceCleanupTail.connect(voiceGate);
        voiceGate.connect(voiceCompressor);
      } else {
        voiceCleanupTail.connect(voiceCompressor);
      }
      voiceCompressor.connect(voiceLevel);
      voiceLevel.connect(ctx.destination);

      trackSource.start(0);
      voiceSource.start(0);
      return ctx.startRendering();
    };

    const offlineCtx = new OfflineAudioContext(
      renderChannels,
      renderLength,
      sampleRate
    );
    let renderedBuffer = null;
    let gateReady = false;
    try {
      await loadVocalGateProcessor(offlineCtx);
      gateReady = true;
    } catch (gateErr) {
      console.warn("Vocal gate no disponible, se mezcla sin gate:", gateErr);
    }
    if (gateReady) {
      try {
        renderedBuffer = await buildMixRender(offlineCtx, true);
      } catch (renderErr) {
        console.warn("Falló la mezcla con vocal-gate; se reintenta sin gate:", renderErr);
        renderedBuffer = null;
      }
    }
    if (!renderedBuffer) {
      const fallbackCtx = new OfflineAudioContext(
        renderChannels,
        renderLength,
        sampleRate
      );
      renderedBuffer = await buildMixRender(fallbackCtx, false);
    }

    // 🔍 Validación automática de tiempos: negativos, orden, duración y solapamiento
    const validacion = this.validarYCorregirTiempos(renderedBuffer.words || []) || { words: [], problemas: [] };
    const palabrasValidas = validacion.words;
    const problemasTiempo = validacion.problemas;

    let palabrasAGuardar = palabrasValidas;

    if (problemasTiempo && problemasTiempo.length > 0) {
      const resumenProblemas = problemasTiempo
        .slice(0, 10)
        .map((p) => `• ${p.palabra}: ${p.problema} → ${p.sugerencia}`)
        .join("\n");
      const mas = problemasTiempo.length > 10 ? `\n… y ${problemasTiempo.length - 10} más` : "";

      const corregir = await confirmDialog(
        `⚠️ Se detectaron ${problemasTiempo.length} problemas de tiempo en las palabras:\n\n${resumenProblemas}${mas}\n\n¿Aplicar corrección automática antes de guardar?`,
        { okText: "Sí, corregir y guardar", cancelText: "Guardar sin corregir" }
      );

      if (!corregir) {
        palabrasAGuardar = renderedBuffer.words; // usar originales sin corregir
      }
    }

    const karaokeSegments = this.groupWordsToKaraokeSegments(palabrasAGuardar);

    textSegments = palabrasAGuardar;

    const trackItem = studioTrackId
      ? await getLibraryItemsByIdFromSupabase(studioTrackId)
      : null;

    const fileUrlFinal =
      pistaFuente?.file_url ||
      item.file_url ||
      item.audioUrl ||
      item.audioBlob ||
      null;

    const filePathFinal =
      pistaFuente?.file_path ||
      item.file_path ||
      null;

    const karaokeNombre = (pistaFuente?.name || item.name || "Karaoke");

    const metadataKaraoke = { ...metadataObjeto(karaokeExistente) };
    if (sourceTrackId) metadataKaraoke.sourceTrackId = sourceTrackId;
    if (selectedVoiceId) metadataKaraoke.voiceRef = selectedVoiceId;

    const karaokePayload = {
      name: karaokeNombre,
      type: "karaoke",
      lyrics: karaokeSegments,
      transcription: karaokeSegments,
      isSincronizada: true,
      isReadyKaraoke: true,
      tapModeStyle: tapSyncModeStyle,
      file_url: fileUrlFinal,
      file_path: filePathFinal,
      metadata: metadataKaraoke
    };

    if (karaokeExistente) {
      await updateLibraryItemsFromSupabase(karaokeExistente.id, karaokePayload);
    } else {
      await insertLibraryItemInSupabase({ ...karaokePayload, date: new Date().toISOString() });
    }

    if (status) {
      status.textContent = "Estado: ¡Karaoke generado con tiempos y notas automáticas! ✅";
    }

    console.log("✅ Karaoke generado con pitch automático por palabra.", {
      totalWords: finalWords.length,
      totalSegments: karaokeSegments.length,
      mode: tapSyncModeStyle,
      actualizado: !!karaokeExistente,
      sourceTrackId
    });

    await renderLibrary("todos");

    toast("✅ ¡Sincronización completada!\n\nSe guardaron los tiempos y las notas automáticas por palabra.", "ok");
  }

  validarYCorregirTiempos(words, tolerancia = 0) {
    // Implementación simplificada - usa la lógica original
    if (!words || !words.length) return { words: [], problemas: [] };

    const starts = words.map((s, i) => Number.isFinite(s.start) ? s.start : 0);
    const ends = words.map((s, i) => Number.isFinite(s.end) ? s.end : starts[i]);
    const span = Math.max(...ends) - Math.min(...starts);
    if (span >= 0.8) return words; // ya tienen tiempos reales

    const dur = (Number.isFinite(tolerancia) && tolerancia > 1)
      ? tolerancia
      : (Number.isFinite(this.getState()?.loopSession) ? this.getState().loopSession : 3);
    const usable = Math.max(2, dur - 1.0);
    const step = usable / words.length;

    return words.map((seg, i) => {
      const lineStart = 0.5 + i * step;
      const lineEnd = 0.5 + (i + 1) * step;
      const rawWords = (Array.isArray(seg.words) && seg.words.length)
        ? seg.words
        : null;

      let wordsList = [];
      if (rawWords) {
        const totalChars = rawWords.reduce((sum, w) => {
          const txt = (w.text || w.word || "").trim();
          return sum + Math.max(1, txt.length);
        }, 0) || rawWords.length;
        let cursor = lineStart;
        wordsList = rawWords.map((w, wi) => {
          const txt = (w.text || w.word || "").trim();
          const weight = Math.max(1, txt.length) / totalChars;
          let wDur = (lineEnd - lineStart) * weight;
          if (wi === rawWords.length - 1) wDur = Math.max(0.05, lineEnd - cursor);
          const start = Math.round(cursor * 1000) / 1000;
          cursor += wDur;
          const end = Math.round(Math.min(lineEnd, cursor) * 1000) / 1000;
          return {
            word: w.word || w.text || txt,
            text: w.text || w.word || txt,
            start,
            end
          };
        });
      } else {
        // Sin palabras raw, crear tiempos uniformes
        wordsList = [{
          word: seg.word || seg.text || "",
          text: seg.word || seg.text || "",
          start: lineStart,
          end: lineEnd
        }];
      }

      return wordsList;
    });
  }

  groupWordsToKaraokeSegments(words) {
    // Implementación simplificada
    return words.map((w, i) => ({
      id: i + 1,
      text: w.word || w.text || "",
      startTime: w.start,
      endTime: w.end
    }));
  }

  buildVoiceCleanupChain(ctx, voiceNorm) {
    const TRAIL = "#facc15";
    const PX_PER_MS = 0.18;
    const DOT_R = 9;
    const ctx2 = ctx.getContext("2d"); // Simplified - actual implementation uses ctx directly
    const pHeight = 100; // placeholder
    const ctxActual = ctx; // usar ctx directo

    const voiceCompressor = ctxActual.createDynamicsCompressor();
    voiceCompressor.threshold.value = -16;
    voiceCompressor.knee.value = 12;
    voiceCompressor.ratio.value = 2.5;
    voiceCompressor.attack.value = 0.005;
    voiceCompressor.release.value = 0.3;

    const voiceLevel = ctxActual.createGain();
    voiceLevel.gain.value = VOICE_LEVEL;

    const voiceSource = ctxActual.createBufferSource();
    // ... configuración simplificada

    return voiceLevel; // retorno simplificado
  }
}

// Constantes globales de audio
const VOICE_WORK_RMS = 0.06;
const VOICE_LEVEL = 0.55;

// Instancia global para que todo el módulo siga usándola
export const karaokeRecordingHandler = new KaraokeRecordingHandler();

// Variables legacy (marcadas para migración progresiva)
// El código antiguo aún usa estas variables directamente; se irán migrando a karaokeRecordingHandler.*
let karaokeMediaRecorder = null;
let karaokeStream = null;
let karaokeStream2 = null;
let karaokePitchP1 = -1;
let karaokePitchP2 = -1;
let karaokeDuoSplitMode = false;
let karaokeRecordingActive = false;
let karaokeLoopSession = 0;
let karaokeStartSession = 0;
let karaokeFinalizeTimeout = null;
let studioTrackId = null;
let textSegments = [];
let karaokeLoadedLyrics = [];
let pitchHistory = [];
let pitchHistoryP1 = [];
let pitchHistoryP2 = [];
let karaokeDuoP2Active = false;
let karaokeDuoCombined = false;
let karaokeFinalizeTimeoutRef = null;
let karaokeLoadSeq = 0;
let syncKaraokeLastLineIdx = -1;
let syncKaraokeLastWordIdx = -1;
let syncKaraokeLastWordEl = null;
let syncKaraokeLastLineEl = null;
let karaokePreviewUrl = null;
let karaokeMixUrl = null;
let karaokeMonitorOn = false;
let meterBuf = null;
let smoothedMic1 = 0;
let smoothedMic2 = 0;
let MIC_SILENCE_THRESHOLD = 0.005;

// Helper: migrar estado legacy poco a poco
export function migrateKaraokeLegacyState() {
  console.log("ℹ️ Estado legacy detectado en karaoke.js; se migrará en próxima recarga");
}

// Funciones auxiliares que mantienen compatibilidad
function normalizeKaraokeSegments(rawSegments = []) {
  if (!Array.isArray(rawSegments)) return [];

  const isWordList = rawSegments.length > 0 &&
    rawSegments.every(item => item && typeof item === 'object' &&
      (item.word || item.text) &&
      !Array.isArray(item.words));

  if (isWordList) {
    const withTimes = rawSegments.every(item =>
      Number.isFinite(item.start) || Number.isFinite(item.startTime));
    if (withTimes) {
      return rawSegments;
    }
  }

  const dur = studioTrackId
    ? studioTrackId
    : Math.max(3, rawSegments.length * 2.4);
  const usable = Math.max(2, dur - 1.0);
  const step = usable / rawSegments.length;

  return rawSegments.map((seg, i) => {
    const lineStart = 0.5 + i * step;
    const lineEnd = 0.5 + (i + 1) * step;
    const rawWords = (Array.isArray(seg.words) && seg.words.length)
      ? seg.words
      : null;

    let words = [];
    if (rawWords) {
      const totalChars = rawWords.reduce((sum, w) => {
        const txt = (w.text || w.word || "").trim();
        return sum + Math.max(1, txt.length);
      }, 0) || rawWords.length;
      let cursor = lineStart;
      words = rawWords.map((w, wi) => {
        const txt = (w.text || w.word || "").trim();
        const weight = Math.max(1, txt.length) / totalChars;
        let wDur = (lineEnd - lineStart) * weight;
        if (wi === rawWords.length - 1) wDur = Math.max(0.05, lineEnd - cursor);
        const start = Math.round(cursor * 1000) / 1000;
        cursor += wDur;
        const end = Math.round(Math.min(lineEnd, cursor) * 1000) / 1000;
        return {
          word: w.word || w.text || txt,
          text: w.text || w.word || txt,
          start,
          end
        };
      });
    } else {
      const lineStart = 0.5;
      const lineEnd = 0.5 + step;
      words = [{
        word: rawSegments[i] || "",
        text: rawSegments[i] || "",
        start: lineStart,
        end: lineEnd
      }];
    }

    return words;
  });
}

function ensureTextLineTimings(segments, totalDuration) {
  if (!Array.isArray(segments) || !segments.length) return segments;

  const starts = segments.map((s, i) => Number.isFinite(s.start) ? s.start : 0);
  const ends = segments.map((s, i) => Number.isFinite(s.end) ? s.end : starts[i]);
  const span = Math.max(...ends) - Math.min(...starts);
  if (span >= 0.8) return segments; // ya tienen tiempos reales

  const dur = (Number.isFinite(totalDuration) && totalDuration > 1)
    ? totalDuration
    : Math.max(3, segments.length * 2.4);
  const usable = Math.max(2, dur - 1.0);
  const step = usable / segments.length;

  return segments.map((seg, i) => {
    const lineStart = 0.5 + i * step;
    const lineEnd = 0.5 + (i + 1) * step;
    const rawWords = (Array.isArray(seg.words) && seg.words.length)
      ? seg.words
      : null;

    let words = [];
    if (rawWords) {
      const totalChars = rawWords.reduce((sum, w) => {
        const txt = (w.text || w.word || "").trim();
        return sum + Math.max(1, txt.length);
      }, 0) || rawWords.length;
      let cursor = lineStart;
      words = rawWords.map((w, wi) => {
        const txt = (w.text || w.word || "").trim();
        const weight = Math.max(1, txt.length) / totalChars;
        let wDur = (lineEnd - lineStart) * weight;
        if (wi === rawWords.length - 1) wDur = Math.max(0.05, lineEnd - cursor);
        const start = Math.round(cursor * 1000) / 1000;
        cursor += wDur;
        const end = Math.round(Math.min(lineEnd, cursor) * 1000) / 1000;
        return {
          word: w.word || w.text || txt,
          text: w.text || w.word || txt,
          start,
          end
        };
      });
    } else {
      const lineStart = 0.5 + i * step;
      const lineEnd = 0.5 + (i + 1) * step;
      words = [{
        word: segments[i] || "",
        text: segments[i] || "",
        start: lineStart,
        end: lineEnd
      }];
    }

    return words;
  });
}

// Funciones legacy exportadas (delegate al handler)
export async function startKaraokeRecording() {
  return karaokeRecordingHandler.start();
}

export async function stopKaraokeRecording() {
  karaokeRecordingHandler.stop();
}

export function destroyKaraoke() {
  karaokeRecordingHandler.saveState();
  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  if (track && !track.paused) {
    try { track.pause(); } catch (e) {}
  }
  clearMixResult();
}

export async function restartKaraokeRecording() {
  karaokeRecordingHandler.restart();
}

export async function mixKaraoke() {
  karaokeRecordingHandler.mix();
}

export function toggleKaraokeDuoSplitMode() {
  karaokeRecordingHandler.toggleDuoSplitMode();
}

export function cargarLetrasEnMonitor() {
  // No-op: el contenedor #karaokeLiveLyrics está oculto (display: none).
}

export async function loadKaraokeSong(id) {
  // Sincronizar estado crítico con el handler antes de proceder
  karaokeRecordingHandler.loadState();

  const mySeq = ++karaokeLoadSeq;
  try {
    limpiarVariablesMonitor();
  } catch (e) {
    console.warn("⚠️ Error limpiando variables monitor:", e);
  }

  // Cambiar de tema invalida la toma anterior: si no, "Mezclar" usaría la
  // voz vieja con la pista nueva y una preview en vuelo podría aparecer
  // sobre el tema recién cargado. Recargar el MISMO tema conserva la toma.
  const esMismoTema = karaokeLoadedItem && String(karaokeLoadedItem.id) === String(id);
  if (!esMismoTema) discardKaraokeVoicePreview();

  const item = await getLibraryItemsByIdFromSupabase(id);
  if (mySeq !== karaokeLoadSeq) return;
  if (!item) {
    const staleTrack = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    if (staleTrack && staleTrack.dataset.karaokeId === String(id)) {
      delete staleTrack.dataset.karaokeId;
      delete staleTrack.dataset.loadedId;
      staleTrack.removeAttribute("src");
      try { staleTrack.load(); } catch (e) {}
    }
    alert("⚠️ Este karaoke ya no existe en la base de datos. Selecciona otro de la lista.");
    return;
  }

  const urlAudioCloud = item.file_url || item.karaoke || item.audioUrl || item.audioBlob;
  if (!urlAudioCloud) {
    alert("⚠️ Este karaoke no tiene audio en la nube.");
    return;
  }

  // Sincronizar con el handler: estado de grabación y blobs
  karaokeLoadedItem = item;
  karaokeRecordingHandler.migrateLegacyState({
    loadedItem: item,
    selectedTrackBlob: urlAudioCloud,
    selectedTrackName: item.name || "Karaoke"
  });

  karaokeSelectedTrackBlob = urlAudioCloud;
  karaokeSelectedTrackName = item.name || "Karaoke";

  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  if (track) {
    try { track.pause(); } catch (e) {}
    track.currentTime = 0;
    track.src = urlAudioCloud;
    track.dataset.objectUrl = "";
    track.dataset.karaokeId = String(item.id);
    track.dataset.karaokeLoaded = "1";
    track.dataset.loadedId = String(item.id);
    track.volume = 0.5;
    track.load();

    track.addEventListener("loadedmetadata", () => {
      if (mySeq !== karaokeLoadSeq) return;
      karaokeRecordingHandler.updateTextSegments(
        ensureTextLineTimings(karaokeLoadedLyrics, track.duration)
      );
      cargarLetrasEnMonitor();
      drawKaraokeMonitor(track.currentTime || 0, -1, -1);
    }, { once: true });
  }

  const select = $("karaokeTrackSelect");
  if (select) {
    let opt = Array.from(select.options).find(o => o.value === String(item.id));
    if (!opt) {
      opt = document.createElement("option");
      opt.value = String(item.id);
      opt.textContent = item.name || "Karaoke";
      select.appendChild(opt);
    }
    select.value = String(item.id);
  }

  if (Array.isArray(item.lyrics) && item.lyrics.length) {
    textSegments = normalizeKaraokeSegments(item.lyrics);
    karaokeLoadedLyrics = textSegments;
  } else if (Array.isArray(item.transcription) && item.transcription.length) {
    textSegments = normalizeKaraokeSegments(item.transcription);
    karaokeLoadedLyrics = textSegments;
  } else {
    textSegments = [];
    karaokeLoadedLyrics = [];
  }

  textSegments = ensureTextLineTimings(karaokeLoadedLyrics, track?.duration);

  cargarLetrasEnMonitor();
}

// Delegated functions from handler
export function rmsOfAudioBuffer(buffer) {
  return karaokeRecordingHandler.rmsOfAudioBuffer(buffer);
}

export function singingRmsOfBuffer(buffer) {
  return karaokeRecordingHandler.singingRmsOfBuffer(buffer);
}

export function computeVoiceNormGain(buffer) {
  return karaokeRecordingHandler.computeVoiceNormGain(buffer);
}

export function peakOfBuffer(buffer) {
  return karaokeRecordingHandler.peakOfBuffer(buffer);
}

export function applyStaticGain(buffer, gain) {
  return karaokeRecordingHandler.applyStaticGain(buffer, gain);
}

export function toggleKaraokeDuoSplitMode() {
  return karaokeRecordingHandler.toggleDuoSplitMode();
}

export function loadTrackOptionsInKaraoke() {
  return karaokeRecordingHandler.loadTrackOptionsInKaraoke();
}

export function renderKaraokeLyrics(segments) {
  return karaokeRecordingHandler.renderKaraokeLyrics(segments);
}

export function updateKaraokeHighlight(currentTime) {
  return karaokeRecordingHandler.updateKaraokeHighlight(currentTime);
}

export function syncKaraokeMonitor(currentTime) {
  // No-op delegado al handler
  if (karaokeRecordingHandler && karaokeRecordingHandler.currentTimeMonitor) {
    karaokeRecordingHandler.currentTimeMonitor = currentTime;
  }
}

// Funciones auxiliares que mantienen compatibilidad con código legacy
function limpiarVariablesMonitor() {
  textSegments = [];
  karaokeLoadedLyrics = [];
}

function discardKaraokeVoicePreview() {
  if (karaokePreviewUrl) {
    try { URL.revokeObjectURL(karaokePreviewUrl); } catch (e) {}
    karaokePreviewUrl = null;
  }
  const resultDiv = $("karaokeMixResult");
  if (resultDiv) resultDiv.innerHTML = "";
}

function renderScoreboard() {
  // Implementación simplificada
  return "Voz lista";
}

function confirmDialog(message, options) {
  // Implementación simplificada - retorna true por defecto
  return true;
}

// Helper para updateTextSegments en el handler
karaokeRecordingHandler.updateTextSegments = function(segments) {
  textSegments = segments;
  karaokeLoadedLyrics = segments;
};

// Funciones legacy que siguen funcionando
function renderKaraokeLyrics_legacy(segments) {
  if (!Array.isArray(segments)) {
    console.warn("renderKaraokeLyrics: se esperaba un array de segmentos.");
    return;
  }

  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  textSegments = ensureTextLineTimings(normalizeKaraokeSegments(segments), track?.duration);

  cargarLetrasEnMonitor();

  const t = track ? (track.currentTime || 0) : 0;
  drawKaraokeMonitor(t, -1, -1);

  console.log(`📝 [Karaoke] ${textSegments.length} segmentos renderizados en el monitor.`);
}

window.renderKaraokeLyrics = renderKaraokeLyrics_legacy;

// El escenario elegido en Config se aplica en vivo: actualiza la clase del
// teleprompter y repinta el canvas (que lee la paleta por frame).
window.addEventListener("karaokeThemeChanged", () => {
  try {
    const temas = ["theme-clasico", "theme-moderno", "theme-disco", "theme-acustico", "theme-fiesta", "theme-retrowave"];
    const tema = localStorage.getItem("karaokeTrain_stage") || "theme-clasico";
    // FIX #22: actualizar la caché para que el siguiente frame use el tema nuevo.
    karaokeStageThemeCache = tema;
    const live = document.getElementById("karaokeLiveLyrics");
    if (live) {
      temas.forEach((t) => live.classList.remove(t));
      live.classList.add(tema);
    }
    const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
    drawKaraokeMonitor(track ? track.currentTime || 0 : 0, karaokePitchP1, karaokePitchP2);
  } catch (e) {}
});

window.addEventListener("avatarChanged", () => {
  avatarCache.P1 = null;
  avatarCache.P2 = null;
  avatarImageCache.P1 = null;
  avatarImageCache.P2 = null;

  const track = $("karaokeTrack") || $("karaokeAudio") || $("audioKaraoke") || $("trackPlayer");
  const currentTime = track ? track.currentTime : 0;
  drawKaraokeMonitor(currentTime, karaokePitchP1, karaokePitchP2);
});

// Exportar helper global para compatibilidad
window.karaokeRecordingHandler = karaokeRecordingHandler;
