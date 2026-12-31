function getCloudflareConfig() {
  const baseUrl =
    window.CLOUDFLARE_R2_BASE_URL ||
    window.VITE_CLOUDFLARE_R2_BASE_URL ||
    (typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_CLOUDFLARE_R2_BASE_URL
      : undefined);

  if (!baseUrl) {
    console.warn("[Aviso] Cloudflare R2 no configurado. Define window.CLOUDFLARE_R2_BASE_URL antes de usar CloudflareStorage.");
    return null;
  }

  const normalized = baseUrl.replace(/\/$/, "");

  try {
    const parsed = new URL(normalized);
    const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized);

    // R4: aceptar cualquier host HTTPS (workers.dev, dominio propio, CDN de
    // R2...). Antes solo pasaban *.workers.dev/localhost, así que mover el
    // storage a un dominio propio rompía toda la biblioteca.
    if (parsed.protocol !== "https:" && !isLocalhost) {
      console.error(
        `[Error] Cloudflare R2 debe usar HTTPS: "${normalized}". ` +
        `Solo se permite HTTP para localhost.`
      );
      return null;
    }
  } catch (e) {
    console.error("[Error] Cloudflare R2 URL malformada:", normalized, e);
    return null;
  }

  return { baseUrl: normalized };
}

// P12: token Bearer para /api/upload y /api/delete. Se lee de una global
// (window.CLOUDFLARE_UPLOAD_TOKEN) o de una variable de entorno Vite; nunca se
// registra en consola.
function getCloudflareUploadToken() {
  const raw =
    window.CLOUDFLARE_UPLOAD_TOKEN ||
    window.VITE_CLOUDFLARE_UPLOAD_TOKEN ||
    (typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_CLOUDFLARE_UPLOAD_TOKEN
      : undefined);
  return typeof raw === "string" ? raw.trim() : "";
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "desconocido";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function readResponseSafely(response) {
  const rawText = await response.text();

  let json = null;
  try {
    json = rawText ? JSON.parse(rawText) : null;
  } catch (_) {}

  return {
    rawText,
    json
  };
}

/**
 * Sube archivo a Cloudflare R2 via Worker
 * @param {File|Blob} fileOrBlob
 * @param {string} fileName
 * @param {string} mimeType
 * @param {string} tipo
 * @returns {Promise<{filePath: string, fileUrl: string, fileName: string}>}
 */
async function uploadFileToCloudflare(
  fileOrBlob,
  fileName,
  mimeType = "application/octet-stream",
  tipo = "audio"
) {
  const config = getCloudflareConfig();

  if (!config) {
    throw new Error("Cloudflare R2 no configurado. Define CLOUDFLARE_R2_BASE_URL");
  }

  const uploadToken = getCloudflareUploadToken();
  if (!uploadToken) {
    throw new Error("Cloudflare R2: falta configurar el token de subida (VITE_CLOUDFLARE_UPLOAD_TOKEN o window.CLOUDFLARE_UPLOAD_TOKEN).");
  }

  const fullFileName = `${tipo}_${fileName}`;
  const size = typeof fileOrBlob?.size === "number" ? fileOrBlob.size : NaN;
  const uploadUrl = `${config.baseUrl}/api/upload?fileName=${encodeURIComponent(fullFileName)}&mimeType=${encodeURIComponent(mimeType)}`;

  console.log(`[Cloudflare] Subiendo a Cloudflare R2: ${fullFileName}`);
  console.log(`[Tamaño] Tamaño del archivo: ${formatBytes(size)}`);
  console.log(`[Tamaño] Tipo MIME: ${mimeType}`);
  console.log(`[Enviando] Enviando a: ${uploadUrl}`);

  const controller = new AbortController();
  const timeoutMs = 180000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = performance.now();

  try {
    const response = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${uploadToken}`
      },
      body: fileOrBlob,
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
    console.log(`[Tiempo] Respuesta recibida en ${elapsed}s con status ${response.status}`);

    const { rawText, json } = await readResponseSafely(response);

    if (!response.ok) {
      const errorMessage =
        json?.error ||
        json?.message ||
        rawText ||
        `Error HTTP ${response.status}`;
      throw new Error(`Error subiendo a R2 (${response.status}): ${errorMessage}`);
    }

    const result = json;
    if (!result) {
      throw new Error("El Worker devolvió una respuesta vacía o no JSON.");
    }

    if (!result.success) {
      throw new Error(`Error R2: ${result.error || result.message || "Unknown error"}`);
    }

    if (!result.fileUrl && !result.url) {
      throw new Error("El Worker respondió sin fileUrl/url.");
    }

    return {
      filePath: result.filePath || result.key || null,
      fileUrl: result.fileUrl || result.url || null,
      fileName: result.fileName || fullFileName
    };
  } catch (error) {
    clearTimeout(timeoutId);

    const elapsed = ((performance.now() - t0) / 1000).toFixed(2);

    if (error.name === "AbortError") {
      throw new Error(
        `La subida tardó demasiado (${timeoutMs / 1000}s) y se canceló. ` +
        `Archivo: ${fullFileName} (${formatBytes(size)}). ` +
        `Tiempo transcurrido: ${elapsed}s.`
      );
    }

    console.error(`[Error] Error subiendo a Cloudflare tras ${elapsed}s:`, error);
    throw error;
  }
}

/**
 * Guarda item en Supabase + Cloudflare R2 (según tipo)
 *
 * `lyrics`, `tapModeStyle`, `isSincronizada` e `isReadyKaraoke` son opcionales
 * y se usan en la rama de audio: permiten que un karaoke derivado (p. ej.
 * "Cambiar tono") se guarde como copia COMPLETA del original, de modo que
 * aparezca en "Convertir a palabra" y demás flujos que leen `lyrics`.
 */
async function saveLibraryItemToCloudflare({
  name,
  type,
  blob,
  transcription = [],
  metadata = {},
  textoPlano = null,
  lyrics = [],
  tapModeStyle = null,
  isSincronizada = false,
  isReadyKaraoke = false
}) {
  const config = getCloudflareConfig();

  if (!config) {
    throw new Error("Cloudflare R2 no configurado");
  }

  const isTextType =
    type === "texto" ||
    type === "ultrastar_txt" ||
    type === "texto_plano" ||
    type === "letra";

  const db =
    typeof getSupabaseClient === "function"
      ? getSupabaseClient()
      : window.supabaseClient;

  if (!db) throw new Error("[Error] Supabase no inicializado");

  if (isTextType) {
    const lyrics =
      typeof window.segmentarTextoPlano === "function" && textoPlano
        ? window.segmentarTextoPlano(textoPlano)
        : [];

    let cleanTextName = name;
    if (cleanTextName.toLowerCase().endsWith(".txt")) {
      cleanTextName = cleanTextName.substring(0, cleanTextName.length - 4);
    }

    const insertData = {
      name: cleanTextName,
      type,
      textoPlano: textoPlano || (blob instanceof Blob ? await blob.text() : ""),
      lyrics,
      isSincronizada: false,
      transcription: [],
      metadata,
      date: new Date().toISOString()
    };

    const { data, error } = await db.from("library").insert([insertData]).select();

    if (error) {
      console.error("[Error] Error guardando texto en Supabase:", error);
      throw error;
    }

    console.log("[OK] Archivo de texto guardado en Supabase (sin R2)");
    return { filePath: null, fileUrl: null, id: data?.[0]?.id };
  }

  if (!blob) {
    throw new Error("No se recibió blob para subir a Cloudflare.");
  }

  const mimeType = blob.type || "application/octet-stream";

  const extension = mimeType.includes("wav")
    ? "wav"
    : mimeType.includes("mpeg") || mimeType.includes("mp3")
    ? "mp3"
    : mimeType.includes("webm")
    ? "webm"
    : mimeType.includes("ogg")
    ? "ogg"
    : mimeType.includes("mp4") || mimeType.includes("m4a")
    ? "m4a"
    : "bin";

  let baseName = name;
  if (baseName.toLowerCase().endsWith(`.${extension}`)) {
    baseName = baseName.substring(0, baseName.length - (extension.length + 1));
  } else if (baseName.match(/\.[a-zA-Z0-9]{3,4}$/)) {
    baseName = baseName.substring(0, baseName.lastIndexOf("."));
  }

  let safeBaseName = baseName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!safeBaseName) {
    safeBaseName = `archivo_${Date.now()}`;
  }

  const fileName = `${safeBaseName}.${extension}`;

  console.log(`[Cloudflare] Nombre original: "${name}" -> Archivo Seguro: "${fileName}"`);
  console.log(`[Tamaño] Tipo MIME: ${mimeType} -> Extensión: ${extension}`);
  console.log(`[Blob] Blob listo para subir: ${formatBytes(blob.size)}`);

  const { filePath, fileUrl } = await uploadFileToCloudflare(blob, fileName, mimeType, type);

  const insertData = {
    name: baseName,
    type,
    file_path: filePath,
    file_url: fileUrl,
    lyrics: Array.isArray(lyrics) ? lyrics : [],
    transcription,
    tapModeStyle: tapModeStyle || null,
    isSincronizada: !!isSincronizada,
    isReadyKaraoke: !!isReadyKaraoke,
    metadata,
    date: new Date().toISOString()
  };

  const { data, error } = await db.from("library").insert([insertData]).select();

  if (error) {
    console.error("[Error] Error guardando en Supabase:", error);
    try {
      await deleteFileFromCloudflare(filePath);
    } catch (_) {}
    throw error;
  }

  console.log("[OK] Item guardado en Supabase con URL de Cloudflare");

  return { filePath, fileUrl, id: data?.[0]?.id };
}

/**
 * Elimina archivo de Cloudflare R2.
 * Retorna true si se eliminó, false si no (el llamador decide: reintentar o
 * conservar el registro). Las claves con espacios/unicode se codifican.
 */
async function deleteFileFromCloudflare(filePath) {
  const { ok } = await deleteFileFromCloudflareDetailed(filePath);
  return ok;
}

/**
 * Igual que deleteFileFromCloudflare pero retorna { ok, status, error } con el
 * motivo exacto del fallo, para que la tarjeta de mantenimiento de R2 pueda
 * mostrarlo (antes solo devolvía un booleano y los fallos quedaban ocultos).
 *
 * B4 corregido: el borrado de R2 vía Worker es IDEMPOTENTE — responde 200 incluso
 * si el objeto no existe. Por eso un 404 en este endpoint NO puede significar
 * "el objeto ya no está": significa que la petición no llegó a la ruta (URL o
 * Worker equivocado/desactualizado). Antes se trataba como éxito y la UI decía
 * "borrado" sin borrar nada; ahora se reporta como fallo con su motivo.
 */
async function deleteFileFromCloudflareDetailed(filePath) {
  const config = getCloudflareConfig();

  if (!config || !filePath) {
    return { ok: false, status: 0, error: "Falta la configuración de R2 o la clave a borrar." };
  }

  const uploadToken = getCloudflareUploadToken();
  if (!uploadToken) {
    console.warn("[Aviso] Cloudflare R2: falta configurar el token de subida; no se puede eliminar el archivo.");
    return { ok: false, status: 0, error: "Falta el token de subida (CLOUDFLARE_UPLOAD_TOKEN)." };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const deleteUrl = `${config.baseUrl}/api/delete/${encodeURIComponent(filePath)}`;
    console.log(`[Eliminando] Eliminando: ${deleteUrl}`);

    const response = await fetch(deleteUrl, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${uploadToken}`
      },
      signal: controller.signal
    });

    const { rawText, json } = await readResponseSafely(response);

    if (response.status === 404) {
      console.warn(`[Aviso] El Worker respondió 404 al eliminar (ruta no encontrada): ${filePath}`);
      return {
        ok: false,
        status: 404,
        error: "El Worker respondió 404 (ruta no encontrada). Revisa que el Worker desplegado sea el actualizado y la URL de R2."
      };
    }

    if (!response.ok) {
      const errorText = json?.error || json?.message || rawText || `Error HTTP ${response.status}`;
      console.warn(`[Aviso] Error al eliminar de R2 (${response.status}): ${errorText}`);
      return { ok: false, status: response.status, error: String(errorText).slice(0, 200) };
    }

    console.log(`[Eliminando] Eliminado de R2: ${filePath}`);
    return { ok: true, status: response.status, error: "" };
  } catch (error) {
    const msg = error?.name === "AbortError" ? "timeout de 15 s" : (error?.message || String(error));
    console.warn("No se pudo eliminar de R2:", msg);
    return { ok: false, status: 0, error: msg };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Lista objetos de R2 vía Worker (paginado). Sirve para auditar huérfanos y
 * duplicados desde la Biblioteca; requiere el mismo token Bearer que subir/borrar.
 * @param {{prefix?: string, cursor?: string, limit?: number}} [opts]
 * @returns {Promise<{objects: Array<{key: string, size: number, uploaded: string|null, etag: string}>, truncated: boolean, cursor: string|null}>}
 */
async function listFilesFromCloudflare({ prefix = "", cursor = "", limit = 500 } = {}) {
  const config = getCloudflareConfig();

  if (!config) {
    throw new Error("Cloudflare R2 no configurado. Define CLOUDFLARE_R2_BASE_URL");
  }

  const uploadToken = getCloudflareUploadToken();
  if (!uploadToken) {
    throw new Error("Cloudflare R2: falta configurar el token de subida (VITE_CLOUDFLARE_UPLOAD_TOKEN o window.CLOUDFLARE_UPLOAD_TOKEN).");
  }

  const params = new URLSearchParams();
  if (prefix) params.set("prefix", prefix);
  if (cursor) params.set("cursor", cursor);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  const listUrl = `${config.baseUrl}/api/list${query ? `?${query}` : ""}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(listUrl, {
      headers: {
        Authorization: `Bearer ${uploadToken}`
      },
      signal: controller.signal
    });

    const { rawText, json } = await readResponseSafely(response);

    // 404 = el Worker desplegado aún no tiene /api/list (versión anterior).
    if (response.status === 404) {
      throw new Error("El Worker desplegado no tiene /api/list. Despliega cloudflare-worker.js actualizado (wrangler deploy).");
    }

    if (!response.ok) {
      const errorMessage =
        json?.error ||
        json?.message ||
        rawText ||
        `Error HTTP ${response.status}`;
      throw new Error(`Error listando R2 (${response.status}): ${errorMessage}`);
    }

    if (!json || json.success === false) {
      throw new Error(`Error R2: ${json?.error || json?.message || "respuesta inválida del Worker"}`);
    }

    return {
      objects: Array.isArray(json.objects) ? json.objects : [],
      truncated: !!json.truncated,
      cursor: json.cursor || null
    };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("La lista de R2 tardó demasiado (timeout de 30 s).");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

window.CloudflareStorage = {
  uploadFileToCloudflare,
  saveLibraryItemToCloudflare,
  deleteFileFromCloudflare,
  deleteFileFromCloudflareDetailed,
  listFilesFromCloudflare,
  getCloudflareConfig
};
