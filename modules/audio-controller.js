// modules/audio-controller.js
// PROCESADOR ACTIVO COMPARTIDO Y ENCODER WAV PCM

export class AudioProcessorController {
  constructor(workerPath = new URL("./audio-processor-worker.js?v=4", import.meta.url)) {
    this.pendingRequests = new Map();
    this.requestId = 0;
    this.isTerminated = false;

    // Cambio crítico: Worker clásico (sin { type: "module" }) para compatibilidad total
    // (Firefox, Safari, WebViews, Electron antiguos, etc.)
    this.worker = new Worker(workerPath);

    this.worker.onmessage = (event) => {
      const data = event.data;

      if (!data || typeof data.id === "undefined") {
        console.warn("Mensaje inválido recibido del audio worker:", data);
        return;
      }

      const { id, result, error, success } = data;
      const request = this.pendingRequests.get(id);

      if (!request) {
        console.warn(`No se encontró request pendiente para id=${id}`);
        return;
      }

      if (success) {
        request.resolve(result);
      } else {
        request.reject(new Error(error || "Error desconocido en audio worker"));
      }

      this.pendingRequests.delete(id);
    };

    this.worker.onerror = (error) => {
      console.error("Audio Worker Error:", error);
      this.rejectAllPending(new Error("El audio worker falló"));
      // El worker queda en estado roto: marcarlo terminado para que el
      // prximo getAudioController() cree uno sano en vez de colgarse.
      try { this.worker.terminate(); } catch (e) {}
      this.isTerminated = true;
    };

    this.worker.onmessageerror = (error) => {
      console.error("Audio Worker Message Error:", error);
      this.rejectAllPending(new Error("Error al deserializar mensaje del audio worker."));
      // Igual que en onerror: no reutilizar un worker en estado dudoso.
      try { this.worker.terminate(); } catch (e) {}
      this.isTerminated = true;
    };
    this._timeoutStrikes = 0;
  }

  rejectAllPending(error) {
    for (const [, request] of this.pendingRequests) {
      request.reject(error);
    }
    this.pendingRequests.clear();
  }

  /**
   * Ejecuta un comando en el worker con soporte para Transferable Objects (Zero-Copy).
   * @param {string} command
   * @param {object} data - Payload que puede contener Float32Array.
   * @param {ArrayBuffer[]} [transferables] - Lista de ArrayBuffers a transferir (zero-copy).
   */
  // Timeout por comando: sin esto, un worker roto/silencioso deja la promesa
  // colgada para siempre (toda la UI que espera mix/encodeWav queda frita).
  // El encodeWav de canciones largas tarda: 60 s de margen.
  async execute(command, data = {}, transferables = [], timeoutMs = 60000) {
    if (this.isTerminated) {
      throw new Error("El audio controller fue terminado y no puede procesar más comandos.");
    }

    return new Promise((resolve, reject) => {
      const id = this.requestId++;
      const timer = setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          // Dos timeouts seguidos = worker roto: terminarlo para que el
          // próximo getAudioController() cree uno sano.
          this._timeoutStrikes = (this._timeoutStrikes || 0) + 1;
          if (this._timeoutStrikes >= 2 && !this.isTerminated) {
            this._timeoutStrikes = 0;
            try { this.worker.terminate(); } catch (e) {}
            this.isTerminated = true;
            // FIX: al dar por muerto al worker hay que rechazar YA el resto de
            // peticiones pendientes; si no, cada una esperará su propio
            // timeout de 60 s con el worker ya inexistente (UI congelada).
            this.rejectAllPending(new Error("El audio worker fue terminado por timeout."));
          }
          reject(new Error(`El audio worker no respondería comando "${command}" (${timeoutMs}ms). Reintenta.`));
        }
      }, timeoutMs);
      const wrappedResolve = (v) => { clearTimeout(timer); this._timeoutStrikes = 0; resolve(v); };
      const wrappedReject = (e) => { clearTimeout(timer); reject(e); };
      this.pendingRequests.set(id, { resolve: wrappedResolve, reject: wrappedReject });

      // FIX #16: si el worker se destruye mientras la promesa está pendiente,
      // onmessage ya habría llamado reject con "Audio worker terminado".
      // Pero si postMessage falla síncronamente (p.ej. worker.terminate()
      // justo antes), capturamos ese caso.
      try {
        this.worker.postMessage({ command, data, id }, transferables);
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(error);
      }
    });
  }

  /**
   * Mezcla varios buffers con ganancias opcionales.
   * @param {Float32Array[]} buffers
   * @param {number[]|null} [gains]
   * @param {{ transfer?: boolean }} [options]
   *   `transfer: true` mueve los ArrayBuffer al worker (zero-copy) y DETACHA
   *   los buffers de entrada en el hilo principal (quedan con length 0).
   *   Por defecto `false`: el worker recibe una copia estructurada y el
   *   llamador puede seguir reutilizando sus buffers.
   */
  async mixAudio(buffers, gains = null, options = {}) {
    if (!Array.isArray(buffers) || buffers.length === 0) {
      throw new Error("mixAudio requiere un array no vacío de buffers.");
    }

    const normalizedBuffers = buffers.map((b, index) => {
      try {
        return b instanceof Float32Array ? b : new Float32Array(b);
      } catch {
        throw new Error(`Buffer inválido en posición ${index} dentro de mixAudio.`);
      }
    });

    // P14 (B8): transferir un ArrayBuffer DETACHA el buffer en el hilo
    // principal. Solo se transfiere si el llamador lo pide explícitamente;
    // por defecto postMessage clona sin detachar. Se deduplican los
    // ArrayBuffers para evitar DataCloneError si el mismo buffer se repite.
    const transferables = options && options.transfer
      ? Array.from(new Set(normalizedBuffers.map(b => b.buffer)))
      : [];

    const result = await this.execute("mix", {
      buffers: normalizedBuffers,
      gains
    }, transferables);

    return result;
  }

  // O2 (auditoría punto/rastro): timeout opcional por llamada. El bucle del
  // karaoke pasa 1500 ms (el monitor se recupera rápido de un worker colgado);
  // el afinador conserva el default de 5000 ms.
  async detectPitch(buffer, sampleRate, timeoutMs = 5000) {
    if (!buffer) throw new Error("detectPitch requiere un buffer válido.");
    if (!sampleRate) throw new Error("detectPitch requiere sampleRate.");

    // FIX #16: si el controller fue terminado por otro módulo (p.ej. karaoke
    // al detener grabación), el singleton se recrea automáticamente vía
    // getAudioController(). Aquí solo verificamos que esta instancia siga
    // viva antes de enviar el mensaje.
    if (this.isTerminated) {
      throw new Error("Audio controller terminado. Solicita uno nuevo con getAudioController().");
    }

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);

    // Sin transferencia zero-copy a propósito: transferir DETACHA el buffer y
    // los llamadores (karaoke) reutilizan el suyo entre frames. Clonar 8 KB
    // por llamada es despreciable frente al costo de la autocorrelación.
    // O3: tope de 5 s. Este comando corre en el bucle de pitch (afinador y
    // karaoke): con el default de 60 s, un worker colgado congelaba el bucle
    // durante un minuto entero antes de que el caller pudiera recuperarse.
    const result = await this.execute("detectPitch", {
      buffer: floatBuffer,
      sampleRate
    }, [], timeoutMs);

    return result;
  }

  /**
   * Clona los canales del AudioBuffer y los transfiere al worker (el
   * AudioBuffer original nunca se detacha).
   */
  async encodeWavToBlob(audioBuffer) {
    if (!audioBuffer || !audioBuffer.numberOfChannels) {
      throw new Error("encodeWavToBlob requiere un audioBuffer válido.");
    }

    // Copiamos los canales para transferirlos al worker SIN detachar el
    // AudioBuffer original (getChannelData devuelve una vista en vivo).
    const channels = [];
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      channels.push(new Float32Array(audioBuffer.getChannelData(c)));
    }

    const result = await this.execute("encodeWav", {
      channels,
      sampleRate: audioBuffer.sampleRate,
      numberOfChannels: audioBuffer.numberOfChannels
    }, channels.map((c) => c.buffer));

    return new Blob([result], { type: "audio/wav" });
  }

  /**
   * @param {Float32Array} buffer
   * @param {number} gain
   * @param {{ transfer?: boolean }} [options]
   *   Por defecto `false` (copia estructurada). Con `transfer: true` el
   *   ArrayBuffer de `buffer` se DETACHA en el hilo principal (length 0).
   */
  async applyGain(buffer, gain, options = {}) {
    if (!buffer) throw new Error("applyGain requiere un buffer válido.");

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);
    const transferables = options && options.transfer ? [floatBuffer.buffer] : [];
    const result = await this.execute("applyGain", { buffer: floatBuffer, gain }, transferables);

    return result;
  }

  /**
   * @param {Float32Array} buffer
   * @param {number} cutoffFrequency
   * @param {number} sampleRate
   * @param {{ transfer?: boolean }} [options]
   *   Por defecto `false`. Con `transfer: true` el buffer de entrada queda
   *   DETACHADO en el hilo principal.
   */
  async applyLowPassFilter(buffer, cutoffFrequency, sampleRate, options = {}) {
    if (!buffer) throw new Error("applyLowPassFilter requiere un buffer válido.");
    if (!cutoffFrequency || !sampleRate) {
      throw new Error("applyLowPassFilter requiere cutoffFrequency y sampleRate.");
    }

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);
    const transferables = options && options.transfer ? [floatBuffer.buffer] : [];
    const result = await this.execute("lowPassFilter", {
      buffer: floatBuffer,
      cutoffFrequency,
      sampleRate
    }, transferables);

    return result;
  }

  /**
   * @param {Float32Array} buffer
   * @param {number} [threshold]
   * @param {{ transfer?: boolean }} [options]
   *   Por defecto `false`. Con `transfer: true` el buffer de entrada queda
   *   DETACHADO en el hilo principal.
   */
  async detectSilence(buffer, threshold = 0.01, options = {}) {
    if (!buffer) throw new Error("detectSilence requiere un buffer válido.");

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);
    const transferables = options && options.transfer ? [floatBuffer.buffer] : [];

    return await this.execute("detectSilence", {
      buffer: floatBuffer,
      threshold
    }, transferables);
  }

  /**
   * @param {Float32Array} buffer
   * @param {number} [targetLevel]
   * @param {{ transfer?: boolean }} [options]
   *   Por defecto `false`. Con `transfer: true` el buffer de entrada queda
   *   DETACHADO en el hilo principal.
   */
  async normalizeAudio(buffer, targetLevel = 0.9, options = {}) {
    if (!buffer) throw new Error("normalizeAudio requiere un buffer válido.");

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);
    const transferables = options && options.transfer ? [floatBuffer.buffer] : [];
    const result = await this.execute("normalize", {
      buffer: floatBuffer,
      targetLevel
    }, transferables);

    return result;
  }

  /**
   * @param {Float32Array} buffer
   * @param {number} [chunkSize]
   * @param {{ transfer?: boolean }} [options]
   *   Por defecto `false`. Con `transfer: true` el buffer de entrada queda
   *   DETACHADO en el hilo principal.
   */
  async processInChunks(buffer, chunkSize = 4096, options = {}) {
    if (!buffer) throw new Error("processInChunks requiere un buffer válido.");

    const floatBuffer = buffer instanceof Float32Array ? buffer : new Float32Array(buffer);
    const transferables = options && options.transfer ? [floatBuffer.buffer] : [];
    const chunks = await this.execute("processChunks", {
      buffer: floatBuffer,
      chunkSize
    }, transferables);

    if (!Array.isArray(chunks)) {
      throw new Error("Respuesta inválida del worker en processInChunks.");
    }

    // El worker ya devuelve Float32Array independientes (los clona), no hace falta copiar.
    return chunks.map((c) => (c instanceof Float32Array ? c : new Float32Array(c)));
  }

  terminate() {
    if (this.isTerminated) return;

    this.isTerminated = true;
    this.rejectAllPending(new Error("Audio worker terminado."));
    this.worker.terminate();
  }
}

// ====================================================================
// BUG-01 (2026-12-17): router de workers dedicados
// El canal de tiempo real (detectPitch) y el canal offline (mezcla, WAV,
// filtros, procesamiento por lotes) usan workers distintos para que una
// tarea pesada no bloquee ni haga timeout al bucle de pitch.
// La API pblica (getAudioController) no cambia.
// ====================================================================
const REALTIME_COMMANDS = new Set(["detectPitch"]);

class AudioControllerRouter {
  constructor() {
    // Creacin perezosa: cada canal se instancia en su primer uso.
    this._realtime = null;
    this._offline = null;
    this.isTerminated = false;
  }

  _channel(name) {
    if (this.isTerminated) {
      throw new Error("El audio controller fue terminado y no puede procesar más comandos.");
    }
    let channel = name === "realtime" ? this._realtime : this._offline;
    // Si un worker murió(onerror o timeout), se recrea solo el canal afectado.
    if (!channel || channel.isTerminated) {
      channel = new AudioProcessorController();
      if (name === "realtime") this._realtime = channel;
      else this._offline = channel;
    }
    return channel;
  }

  async execute(command, data = {}, transferables = [], timeoutMs = 60000) {
    const name = REALTIME_COMMANDS.has(command) ? "realtime" : "offline";
    return this._channel(name).execute(command, data, transferables, timeoutMs);
  }

  async mixAudio(buffers, gains = null, options = {}) {
    return this._channel("offline").mixAudio(buffers, gains, options);
  }

  async detectPitch(buffer, sampleRate, timeoutMs = 5000) {
    return this._channel("realtime").detectPitch(buffer, sampleRate, timeoutMs);
  }

  async encodeWavToBlob(audioBuffer) {
    return this._channel("offline").encodeWavToBlob(audioBuffer);
  }

  async applyGain(buffer, gain, options = {}) {
    return this._channel("offline").applyGain(buffer, gain, options);
  }

  async applyLowPassFilter(buffer, cutoffFrequency, sampleRate, options = {}) {
    return this._channel("offline").applyLowPassFilter(buffer, cutoffFrequency, sampleRate, options);
  }

  async detectSilence(buffer, threshold = 0.01, options = {}) {
    return this._channel("offline").detectSilence(buffer, threshold, options);
  }

  async normalizeAudio(buffer, targetLevel = 0.9, options = {}) {
    return this._channel("offline").normalizeAudio(buffer, targetLevel, options);
  }

  async processInChunks(buffer, chunkSize = 4096, options = {}) {
    return this._channel("offline").processInChunks(buffer, chunkSize, options);
  }

  rejectAllPending(error) {
    this._realtime?.rejectAllPending(error);
    this._offline?.rejectAllPending(error);
  }

  terminate() {
    if (this.isTerminated) return;
    this.isTerminated = true;
    this._realtime?.terminate();
    this._offline?.terminate();
    this._realtime = null;
    this._offline = null;
  }
}

let audioController = null;

export function getAudioController() {
  if (!audioController || audioController.isTerminated) {
    audioController = new AudioControllerRouter();
  }
  return audioController;
}

export function destroyAudioController() {
  if (audioController) {
    audioController.terminate();
    audioController = null;
  }
}

// ====================================================================
// SUBRUTINAS DE CODIFICACIÓN WAV
// ====================================================================

export function interleave(inputL, inputR) {
  if (!inputL || !inputR) {
    throw new Error("interleave requiere dos buffers válidos.");
  }

  const minLength = Math.min(inputL.length, inputR.length);
  const result = new Float32Array(minLength * 2);

  let index = 0;
  for (let i = 0; i < minLength; i++) {
    result[index++] = inputL[i];
    result[index++] = inputR[i];
  }

  return result;
}

export function exportStereoWav(audioBuffer) {
  if (!audioBuffer) return null;

  const originalChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const format = 1;
  const bitDepth = 16;

  let result;
  let outputChannels;

  if (originalChannels >= 2) {
    result = interleave(
      audioBuffer.getChannelData(0),
      audioBuffer.getChannelData(1)
    );
    outputChannels = 2;
  } else {
    result = audioBuffer.getChannelData(0);
    outputChannels = 1;
  }

  const buffer = new ArrayBuffer(44 + result.length * 2);
  const view = new DataView(buffer);

  const writeString = (viewObj, offset, string) => {
    for (let i = 0; i < string.length; i++) {
      viewObj.setUint8(offset + i, string.charCodeAt(i));
    }
  };

  writeString(view, 0, "RIFF");
  view.setUint32(4, 36 + result.length * 2, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, format, true);
  view.setUint16(22, outputChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * outputChannels * (bitDepth / 8), true);
  view.setUint16(32, outputChannels * (bitDepth / 8), true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, "data");
  view.setUint32(40, result.length * 2, true);

  let offset = 44;
  for (let i = 0; i < result.length; i++) {
    const sample = Math.max(-1, Math.min(1, result[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}
