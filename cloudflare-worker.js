// cloudflare-worker.js

// P12: prefijos de clave que el Worker puede crear (upload) y borrar (delete).
const ALLOWED_STORAGE_PREFIXES = new Set([
  "audio",
  "voz",
  "pista",
  "karaoke",
  "grabacion"
]);

// Claves antiguas: versiones previas del Worker subían los objetos a la raíz
// del bucket como "<timestamp>_<tipo>_<nombre>" (sin carpeta). El tipo conocido
// include audio/voz/pista/karaoke/grabacion, pero el flujo viejo también
// generaba otros (p. ej. "sync" para letras sincronizadas:
// "<ts>_sync_<cancion>_sync.txt"); el patrón original los rechazaba con 400
// "Clave inválida" e impedía limpiarlos. Ahora el tipo es cualquier palabra
// minúscula corta: el prefijo de timestamp (10-16 dígitos) garantiza que la
// clave salió del flujo legado; cualquier otra clave raíz sigue rechazándose.
const LEGACY_ROOT_KEY_PATTERN = /^\d{10,16}_[a-z0-9]{1,20}_[^/]+$/;

// Versión del Worker: incrementarla en cada cambio desplegado. La ruta "/" la
// expone SIN auth para poder verificar de un vistazo qué código está vivo
// (antes la raíz devolvía 404 y la prueba del dashboard parecía un fallo).
const WORKER_VERSION = "v2 (patrón legado ampliado: sync/texto/letra borrables)";

function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function parseAllowedOrigins(env) {
  const raw = env && env.ALLOWED_ORIGINS;
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
  return list.map(normalizeOrigin).filter(Boolean);
}

// P12: CORS restringido a env.ALLOWED_ORIGINS (lista separada por comas).
// Si no está definida, solo se admite el mismo origen del Worker (nunca "*").
function buildCorsHeaders(request, env) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, ETag",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff"
  };

  const origin = request.headers.get("origin");
  if (!origin) return headers;

  const allowedOrigins = parseAllowedOrigins(env);
  const sameOrigin = origin === new URL(request.url).origin;
  const permitido = allowedOrigins.includes(origin) || (allowedOrigins.length === 0 && sameOrigin);
  if (permitido) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function getBearerToken(request) {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : "";
}

function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// P12: upload/delete exigen Bearer <env.UPLOAD_TOKEN>. Devuelve una Response
// de error si falla, o null si la petición está autorizada.
function requireUploadAuth(request, env, corsHeaders) {
  const expected = env && typeof env.UPLOAD_TOKEN === "string" ? env.UPLOAD_TOKEN.trim() : "";
  if (!expected) {
    console.error("[AUTH] Falta configurar el secreto UPLOAD_TOKEN del Worker.");
    return jsonResponse({ error: "Servicio de subida no configurado." }, 503, corsHeaders);
  }
  const provided = getBearerToken(request);
  if (!provided || !timingSafeEqualStrings(provided, expected)) {
    return jsonResponse({ error: "No autorizado." }, 401, corsHeaders);
  }
  return null;
}

function isAllowedStorageKey(key) {
  if (typeof key !== "string" || !key || key.includes("..") || key.startsWith("/")) {
    return false;
  }
  const slash = key.indexOf("/");
  // Objeto plano en la raíz: solo se acepta el formato legado conocido.
  if (slash <= 0) return LEGACY_ROOT_KEY_PATTERN.test(key);
  return ALLOWED_STORAGE_PREFIXES.has(key.slice(0, slash));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const corsHeaders = buildCorsHeaders(request, env);

    // PREFLIGHT CORS
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders
      });
    }

    // Raíz pública: estado + versión (único endpoint sin auth; no revela
    // datos sensibles). Sirve para verificar despliegues desde el dashboard.
    if (request.method === "GET" && path === "/") {
      return jsonResponse({
        ok: true,
        worker: "vocal-app-storage-worker",
        version: WORKER_VERSION,
        endpoints: {
          "POST /api/upload": "sube un objeto a R2 (exige Bearer)",
          "DELETE /api/delete/<clave>": "borra un objeto (exige Bearer)",
          "GET /api/list": "lista objetos paginado (exige Bearer)",
          "GET /api/file/<clave>": "sirve un objeto (público)"
        },
        hint: "Las rutas /api/* responden 401 sin token: es el comportamiento esperado."
      }, 200, corsHeaders);
    }

    try {
      if (request.method === "POST" && path === "/api/upload") {
        return await handleUpload(request, env, corsHeaders);
      }

      if (request.method === "DELETE" && path.startsWith("/api/delete/")) {
        const key = decodeURIComponent(path.replace("/api/delete/", ""));
        return await handleDelete(request, key, env, corsHeaders);
      }

      if (request.method === "GET" && path === "/api/list") {
        return await handleList(request, env, corsHeaders);
      }

      if (request.method === "GET" && path.startsWith("/api/file/")) {
        const key = decodeURIComponent(path.replace("/api/file/", ""));
        return await handleGetFile(request, key, env, corsHeaders);
      }

      return jsonResponse({ error: "Not found" }, 404, corsHeaders);
    } catch (error) {
      console.error("Worker error:", error);
      return jsonResponse({ error: error.message || "Worker internal error" }, 500, corsHeaders);
    }
  }
};

async function handleUpload(request, env, corsHeaders) {
  const t0 = Date.now();

  const authError = requireUploadAuth(request, env, corsHeaders);
  if (authError) return authError;

  try {
    const url = new URL(request.url);
    const fileName = url.searchParams.get("fileName") || `upload_${Date.now()}`;
    const mimeType =
      url.searchParams.get("mimeType") ||
      request.headers.get("content-type") ||
      "application/octet-stream";

    if (!request.body) {
      throw new Error("La solicitud no contiene body.");
    }

    // Límite del Worker (~100 MB reales): rechazar antes de consumir el body.
    const contentLength = parseInt(request.headers.get("content-length") || "0", 10);
    const MAX_BYTES = 100 * 1024 * 1024;
    if (contentLength > MAX_BYTES) {
      return jsonResponse({ error: `Archivo muy grande (${(contentLength / 1048576).toFixed(1)} MB). Máximo 100 MB: comprime o divide el audio.` }, 413, corsHeaders);
    }

    // Allowlist laxa: audios y texto sí; HTML/ejecutables no (se servirían inline).
    const mt = String(mimeType || "").split(";")[0].trim().toLowerCase();
    const permitido = mt.startsWith("audio/") || mt === "text/plain" || mt === "application/octet-stream";
    if (!permitido) {
      return jsonResponse({ error: `Tipo no permitido (${mt}). Solo audio y texto.` }, 415, corsHeaders);
    }

    const cleanName = sanitizeFileName(fileName);
    // uuid evita colisiones (mismo ms + mismo nombre). El tipo se infiere del
    // prefijo que el cliente antepone (pista_/voz_/karaoke_/...) o del query.
    let tipo = (url.searchParams.get("tipo") || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 20);
    if (!tipo) {
      const m = /^([a-z]+)_/.exec(cleanName);
      tipo = (m && m[1]) || "audio";
    }
    // Debe ser un prefijo que delete también acepte; si no, se usa "audio".
    if (!ALLOWED_STORAGE_PREFIXES.has(tipo)) {
      tipo = "audio";
    }
    const safePath = `${tipo}/${Date.now()}-${crypto.randomUUID()}_${cleanName}`;

    // R3: el Content-Length se puede omitir con chunked. Este contador corta
    // el stream en cuanto se pasa del límite real.
    let totalBytes = 0;
    let tooLarge = false;
    const limitedBody = request.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_BYTES) {
          tooLarge = true;
          controller.error(new Error("UPLOAD_TOO_LARGE"));
          return;
        }
        controller.enqueue(chunk);
      }
    }));

    try {
      await env.VOCAL_APP_STORAGE.put(safePath, limitedBody, {
        httpMetadata: { contentType: mimeType }
      });
    } catch (err) {
      if (tooLarge) {
        return jsonResponse({ error: "Archivo muy grande. Máximo 100 MB: comprime o divide el audio." }, 413, corsHeaders);
      }
      throw err;
    }

    const publicUrl = `${env.R2_PUBLIC_URL}/api/file/${encodeURIComponent(safePath)}`;
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);

    console.log("[UPLOAD] OK", { safePath, elapsed });

    return jsonResponse({
      success: true,
      filePath: safePath,
      fileUrl: publicUrl,
      fileName: cleanName
    }, 200, corsHeaders);
  } catch (error) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    console.error("[UPLOAD] Error", elapsed, error);
    return jsonResponse({ error: `No se pudo subir el archivo: ${error.message || error}` }, 500, corsHeaders);
  }
}

async function handleDelete(request, key, env, corsHeaders) {
  const authError = requireUploadAuth(request, env, corsHeaders);
  if (authError) return authError;

  try {
    if (!isAllowedStorageKey(key)) {
      return jsonResponse({ error: "Clave inválida." }, 400, corsHeaders);
    }
    await env.VOCAL_APP_STORAGE.delete(key);
    return jsonResponse({ success: true }, 200, corsHeaders);
  } catch (error) {
    console.error("[DELETE] Error", error);
    return jsonResponse({ error: `No se pudo eliminar: ${error.message || error}` }, 500, corsHeaders);
  }
}

// Lista objetos del bucket (paginado) para auditar huérfanos/duplicados desde
// la Biblioteca. Exige el mismo Bearer que upload/delete.
async function handleList(request, env, corsHeaders) {
  const authError = requireUploadAuth(request, env, corsHeaders);
  if (authError) return authError;

  try {
    const url = new URL(request.url);
    const prefix = url.searchParams.get("prefix") || "";
    const cursor = url.searchParams.get("cursor") || "";
    const rawLimit = parseInt(url.searchParams.get("limit") || "500", 10);
    const limit = Math.min(1000, Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 500));

    const options = { limit };
    if (prefix) options.prefix = prefix;
    if (cursor) options.cursor = cursor;

    const listed = await env.VOCAL_APP_STORAGE.list(options);
    const objects = (listed.objects || []).map((obj) => ({
      key: obj.key,
      size: obj.size,
      uploaded: obj.uploaded instanceof Date ? obj.uploaded.toISOString() : (obj.uploaded || null),
      etag: obj.etag || ""
    }));

    return jsonResponse({
      success: true,
      objects,
      truncated: !!listed.truncated,
      cursor: listed.truncated ? (listed.cursor || null) : null
    }, 200, corsHeaders);
  } catch (error) {
    console.error("[LIST] Error", error);
    return jsonResponse({ error: `No se pudo listar el almacenamiento: ${error.message || error}` }, 500, corsHeaders);
  }
}

async function handleGetFile(request, key, env, corsHeaders) {
  try {
    const rangeHeader = request.headers.get("range");

    // Con Range: pedir solo ese tramo a R2 y responder 206 (seek del <audio>).
    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!m) {
        return new Response("Rango inválido", { status: 416, headers: corsHeaders });
      }
      // Necesitamos el tamaño total: HEAD via get con solo metadatos.
      const head = await env.VOCAL_APP_STORAGE.head(key);
      if (!head) {
        return new Response("Archivo no encontrado", { status: 404, headers: corsHeaders });
      }
      const size = head.size;
      // R2: `bytes=-N` significa "los últimos N bytes". Antes se calculaba
      // start = size-N pero end = N, así que casi siempre daba 416.
      let start;
      let end;
      if (m[1] === "") {
        const suffix = parseInt(m[2] || "0", 10);
        start = Math.max(0, size - suffix);
        end = size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] === "" ? size - 1 : parseInt(m[2], 10);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || end < start) {
        return new Response("Rango no satisfacible", { status: 416, headers: corsHeaders });
      }
      end = Math.min(end, size - 1);
      const object = await env.VOCAL_APP_STORAGE.get(key, { range: { offset: start, length: end - start + 1 } });
      if (!object) {
        return new Response("Archivo no encontrado", { status: 404, headers: corsHeaders });
      }
      const headers = new Headers(corsHeaders);
      object.writeHttpMetadata(headers);
      if (object.httpEtag) headers.set("ETag", object.httpEtag);
      headers.set("Accept-Ranges", "bytes");
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
      headers.set("Content-Length", String(end - start + 1));
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(object.body, { status: 206, headers });
    }

    const object = await env.VOCAL_APP_STORAGE.get(key);

    if (!object) {
      return new Response("Archivo no encontrado", {
        status: 404,
        headers: corsHeaders
      });
    }

    const headers = new Headers(corsHeaders);
    object.writeHttpMetadata(headers);

    if (object.httpEtag) headers.set("ETag", object.httpEtag);
    headers.set("Accept-Ranges", "bytes");
    // P12: Content-Length explícito y nosniff también en la respuesta 200.
    if (typeof object.size === "number") {
      headers.set("Content-Length", String(object.size));
    }
    headers.set("X-Content-Type-Options", "nosniff");

    return new Response(object.body, {
      status: 200,
      headers
    });
  } catch (error) {
    console.error("[GET] Error", error);
    return jsonResponse({ error: error.message || "Read error" }, 500, corsHeaders);
  }
}

function sanitizeFileName(fileName) {
  return String(fileName)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/_+/g, "_")
    .trim();
}

function jsonResponse(data, status = 200, corsHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json"
    }
  });
}
