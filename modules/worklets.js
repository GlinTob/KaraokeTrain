// ==========================================
// CENTRALIZED AUDIO WORKLET LOADER
// ==========================================
//
// Por qu⚠️ existe este archivo:
// ---------------------------
// AudioWorkletNode requiere cargar el m⚠️dulo del worklet v⚠️a `addModule(url)`
// ANTES de instanciar cualquier nodo. Si dos archivos del proyecto cargan el
// MISMO worklet con URLs que resuelven igual (e.g. ambos usan `import.meta.url`),
// el navegador lo maneja idempotentemente. Pero si las URLs resuelven DISTINTO
// (uno usa `import.meta.url`, otro usa una ruta absoluta hardcodeada), el
// navegador registra el processor DOS veces con el mismo nombre y lanza:
//
//   "DOMException: This name has already been used..."
//
// Adem�s, las llamadas concurrentes a `addModule` desde dos m⚠️dulos distintos
// (p.ej. `cambiar-tono.js?v=8` y dependencias al navegar entre pesta⚠️as)
// generaban una race condition: ambos esperan su propio `addModule`
// y durante una fraccií de segundo los registros est📁n en vuelo.
//
// Este archivo:
//   1. Resuelve la URL del worklet priorizando `window.__PITCH_WORKLET_URL__`
//      (definida en index.html).
//   2. Cachea las promesas de `addModule` por nombre de processor, de modo
//      que m⚠️ltiples llamadas concurrentes devuelven LA MISMA promesa.
//   3. Garantiza idempotencia: una vez que un processor se carg⚠️, no se
//      vuelve a llamar `addModule` para ⚠️l.
//
// Uso:
//   import { loadPitchShifterProcessor } from "./worklets.js?v=6";
//   await loadPitchShifterProcessor(audioContext);

const PROCESSOR_NAMES = {
  pitchShifter: "pitch-shifter-processor",
  vocalGate: "vocal-gate-processor"
};

// Cache de promesas por (AudioContext, nombre). Usamos un WeakMap para que
// cuando el AudioContext se cierre y pierda referencias, el GC libere la
// entrada sin que tengamos que limpiar manualmente.
const _addModuleCache = new WeakMap();

/**
 * Resuelve la URL del worklet. Prioriza la constante global definida en
 * index.html, y si no existe, usa la ruta relativa al m❌ulo actual.
 * @param {string} globalKey - "__PITCH_WORKLET_URL__"
 * @param {string} relativePath - "./pitch-shifter-processor.js?v=12"
 * @returns {string} URL absoluta o relativa resolvable por `addModule`
 */
function resolveWorkletUrl(globalKey, relativePath) {
  const globalUrl = typeof window !== "undefined" ? window[globalKey] : null;
  if (globalUrl && typeof globalUrl === "string" && globalUrl.trim()) {
    const trimmed = globalUrl.trim();
    // Absoluta (http/https/protocol-relative/root-relative) tal cual.
    if (/^(https?:)?\/\//i.test(trimmed) || trimmed.startsWith("/")) {
      return trimmed;
    }
    // P13: una ruta relativa definida en index.html es relativa al DOCUMENTO
    // (p. ej. "./modules/pitch-shifter-processor.js?v=12"), no al modulo
    // worklets.js; resolverla contra import.meta.url duplicaria "modules/".
    const base = (typeof document !== "undefined" && document.baseURI)
      ? document.baseURI
      : (typeof location !== "undefined" ? location.href : import.meta.url);
    return new URL(trimmed, base).href;
  }
  return new URL(relativePath, import.meta.url).href;
}

/**
 * Carga un AudioWorklet module de forma idempotente y concurrent-safe.
 * @param {BaseAudioContext} audioContext
 * @param {string} url - URL absoluta o relativa del worklet
 * @param {string} processorName - nombre del processor (para logging)
 * @returns {Promise<void>}
 */
async function addModuleOnce(audioContext, url, processorName, timeoutMs = 15000) {
  if (!audioContext) {
    throw new Error("addModuleOnce: audioContext es requerido.");
  }
  if (!audioContext.audioWorklet) {
    throw new Error("addModuleOnce: este AudioContext no soporta AudioWorklet.");
  }

  // Cache por AudioContext (WeakMap) y por URL (Map anidado).
  let perContextCache = _addModuleCache.get(audioContext);
  if (!perContextCache) {
    perContextCache = new Map();
    _addModuleCache.set(audioContext, perContextCache);
  }

  if (perContextCache.has(url)) {
    return perContextCache.get(url);
  }

  console.log(`�⏳[worklets] Cargando ${processorName} desde ${url}`);

  // Timeout: en Safari con MIME/CORS malo addModule puede no resolverse nunca
  // y bloquear karaoke/cambiar-tono sin mensaje.
  let timeoutId = null;
  const loadPromise = Promise.race([
    audioContext.audioWorklet.addModule(url),
    new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(`Tiempo agotado cargando ${processorName} (${timeoutMs}ms). Revisa MIME/CORS del worklet.`)), timeoutMs);
    })
  ])
    .then(() => {
      if (timeoutId) clearTimeout(timeoutId);
      console.log(`✅[worklets] ${processorName} registrado.`);
    })
    .catch((err) => {
      if (timeoutId) clearTimeout(timeoutId);
      // Si el fallo es por nombre duplicado, el processor YA qued❌registrado
      // (quiz� por un addModule tard⚠️o): conservar la entrada en vez de borrar
      // para no relanzar addModule y chocar de nuevo con "name already used".
      const dup = err && /already *(been *)?used|already registered/i.test(err.message || "");
      if (!dup) perContextCache.delete(url);
      else console.log(`ℹ️ [worklets] ${processorName} ya estaba registrado; se reutiliza.`);
      console.warn(`❌[worklets] Error cargando ${processorName}:`, err);
      if (dup) return;
      throw err;
    });

  perContextCache.set(url, loadPromise);
  return loadPromise;
}

/**
 * Carga el pitch-shifter-processor en el AudioContext dado.
 * @param {BaseAudioContext} audioContext
 * @returns {Promise<void>}
 */
export async function loadPitchShifterProcessor(audioContext) {
  const url = resolveWorkletUrl(
    "__PITCH_WORKLET_URL__",
    "./pitch-shifter-processor.js?v=12"
  );
  return addModuleOnce(audioContext, url, PROCESSOR_NAMES.pitchShifter);
}

/**
 * Carga el vocal-gate-processor (limpieza autom⏳ica de voz del mix karaoke).
 * El `?v=3` hace cache-busting del m⚠️dulo del worklet al cambiarlo.
 * @param {BaseAudioContext} audioContext
 * @returns {Promise<void>}
 */
export async function loadVocalGateProcessor(audioContext, timeoutMs = 15000) {
  const url = new URL("./vocal-gate-processor.js?v=4", import.meta.url).href;
  return addModuleOnce(audioContext, url, PROCESSOR_NAMES.vocalGate, timeoutMs);
}

/**
 * Crea un AudioWorkletNode del vocal-gate. Requiere llamar antes a
 * loadVocalGateProcessor sobre el mismo AudioContext.
 * @param {BaseAudioContext} audioContext
 * @param {number} channels - canales de salida del nodo
 * @returns {AudioWorkletNode}
 */
export function createVocalGateNode(audioContext, channels) {
  const ch = Number.isInteger(channels) && channels >= 1 && channels <= 32 ? channels : 2;
  return new AudioWorkletNode(audioContext, PROCESSOR_NAMES.vocalGate, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [ch],
    channelCount: ch,
    channelCountMode: "explicit",
    channelInterpretation: "speakers"
  });
}
