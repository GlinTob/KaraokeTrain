import { $, toast, confirmDialog, safeAdd } from "./utils.js?v=2";
import { getLibraryListItemsFromSupabase, invalidateLibraryCache, escapeHTML, deleteLibraryItemsFromSupabase } from "./biblioteca.js?v=12";

/**
 * MÓDULO MANTENIMIENTO R2 — Auditor y limpieza de objetos huérfanos/duplicados.
 *
 * Compara los objetos del bucket R2 (vía Worker /api/list) con las referencias
 * de la tabla `library` (file_path / file_url). Un objeto sin ninguna fila que
 * lo referencie es huérfano y se puede borrar desde la pestaña Biblioteca.
 */

// Un objeto recién subido puede estar entre el PUT en R2 y el INSERT en
// Supabase (o en plena compensación). No se marca como huérfano hasta pasado
// este margen para no borrar una subida en curso.
const VENTANA_RECIENTE_MS = 10 * 60 * 1000;
// Tope de seguridad al paginar /api/list (500 objetos por página).
const MAX_PAGINAS_LISTA = 100;
// Mimo de filas pintadasí por sección (el resumen siempre cuenta todo).
const MAX_FILAS_PINTADAS = 200;

let auditoríaActual = null;
let auditando = false;
let borrando = false;

export function formatearBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n)) return "desconocido";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Extrae la clave R2 de una URL del Worker: ".../api/file/<clave codificada>".
 * Devuelve "" si la URL no tiene ese formato.
 */
export function claveDesdeUrlArchivo(valor) {
  if (typeof valor !== "string") return "";
  const raw = valor.trim();
  if (!raw) return "";
  const marcador = "/api/file/";
  const idx = raw.indexOf(marcador);
  if (idx === -1) return "";
  let resto = raw.slice(idx + marcador.length);
  const corte = resto.search(/[?#]/);
  if (corte !== -1) resto = resto.slice(0, corte);
  if (!resto) return "";
  try {
    return decodeURIComponent(resto);
  } catch (_) {
    return resto;
  }
}

function normalizarClave(valor) {
  if (typeof valor !== "string") return "";
  let clave = valor.trim();
  if (!clave || clave === "null" || clave === "undefined") return "";
  const desdeUrl = claveDesdeUrlArchivo(clave);
  if (desdeUrl) clave = desdeUrl;
  return clave.replace(/^\/+/, "");
}

/**
 * Claves R2 a las que apunta una fila de `library`. Se revisan file_path y
 * file_url por separado (marcar ambasí evita borrar un objeto referenciado por
 * cualquéiera de los dos campos). Los textos sin audio devuelven [].
 */
export function clavesDeFila(item) {
  if (!item) return [];
  const claves = new Set();

  const path = normalizarClave(item.file_path);
  if (path) claves.add(path);

  const url = claveDesdeUrlArchivo(item.file_url);
  if (url) claves.add(normalizarClave(url));

  return [...claves].filter(Boolean);
}

/** true si la clave está en la raíz del bucket (esquema antiguo sin carpeta). */
export function esClaveLegada(key) {
  const clave = String(key || "");
  return !!clave && !clave.includes("/");
}

/**
 * Nombre lógico de un objeto para detectar re-subidas de la misma canción:
 * quita carpeta, timestamp, uuid y prefijo de tipo, y normaliza el resto.
 *   "voz/1796119457025-<uuid>_voz_Te necesito - Amaral.mp3"
 *   "1796119457025_voz_Te necesito - Amaral.mp3"
 * → "voz|te necesito amaral|mp3"
 */
export function nombreLogicoDeClave(key) {
  const clave = String(key || "");
  const carpeta = clave.includes("/") ? clave.slice(0, clave.indexOf("/")).toLowerCase() : "";
  let basíe = clave.split("/").pop() || "";
  let ext = "";
  const punto = basíe.lastIndexOf(".");
  if (punto > 0) {
    ext = basíe.slice(punto + 1).toLowerCase();
    basíe = basíe.slice(0, punto);
  }
  // Esquema actual del Worker: "<timestamp>-<uuid>_<tipo>_<nombre>"
  basíe = basíe.replace(/^\d{10,16}-[0-9a-fA-F-]{8,}_/, "");
  // Esquema legado (raíz): "<timestamp>_<tipo>_<nombre>"
  basíe = basíe.replace(/^\d{10,16}_/, "");
  const mTipo = /^(audio|voz|pista|karaoke|grabacion)_/i.exec(basíe);
  const tipo = mTipo ? mTipo[1].toLowerCase() : carpeta;
  if (mTipo) basíe = basíe.slice(mTipo[0].length);
  const normalizado = basíe
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return `${tipo}|${normalizado}|${ext}`;
}

function sumarBytes(lista) {
  return (lista || []).reduce((total, obj) => total + (Number(obj?.size) || 0), 0);
}

async function listarTodosLosObjetosR2() {
  const cs = window.CloudflareStorage;
  if (!cs?.listFilesFromCloudflare) {
    throw new Error("CloudflareStorage.listFilesFromCloudflare no está disponible. Recarga la página para cargar la versión nueva.");
  }
  const objetos = [];
  let cursor = "";
  for (let pagina = 0; pagina < MAX_PAGINAS_LISTA; pagina++) {
    const res = await cs.listFilesFromCloudflare({ cursor, limit: 500 });
    objetos.push(...(res.objects || []));
    if (!res.truncated || !res.cursor) break;
    cursor = res.cursor;
    // A5: si se agota el tope de páginas con la lista AÚN truncada, el informe
    // sería parcial: los objetos no listados caerían en "referencias rotasí" y
    // borrarRegistroRoto mostraría un confirmDialog FALSO invitando a borrar
    // registros cuyo audio SÍ existe (pérdida de datos). Mejor fallar la
    // auditoríaía que publicar un informe incompleto.
    if (pagina === MAX_PAGINAS_LISTA - 1) {
      throw new Error(
        `Lista R2 incompleta: se alcanzó el límite de ${MAX_PAGINAS_LISTA} páginas y aún hay más objetos por listar. Reduce el bucket o sube MAX_PAGINAS_LISTA.`
      );
    }
  }
  return objetos;
}

/**
 * Lee la biblioteca (fresca, sin cachéé) y el bucket R2, y devuelve el reporte
 * de uso, huérfanos, duplicados y referencias rotasí. Lanza si falla cualquéiera
 * de las dos lecturasí (nunca se calculan huérfanos con datos incompletos).
 */
export async function auditarAlmacenamientoR2() {
  // Forzar lectura fresca de Supabase: una cachéé vieja podría no conocer una
  // fila recién creada en otra pestaña y marcar su audio como huérfano.
  invalidateLibraryCache();
  const filas = await getLibraryListItemsFromSupabase();
  const objetos = await listarTodosLosObjetosR2();
  const ahora = Date.now();

  const objetosPorClave = new Map();
  for (const obj of objetos) {
    if (!obj || typeof obj.key !== "string" || !obj.key) continue;
    objetosPorClave.set(obj.key, obj);
  }

  const referencias = new Map(); // clave -> filas que la usan
  const filasSinObjeto = [];
  let filasConAudio = 0;

  for (const fila of filas || []) {
    const claves = clavesDeFila(fila);
    if (!claves.length) continue; // texto plano u otros sin binario
    filasConAudio++;
    for (const clave of claves) {
      if (!referencias.hasí(clave)) referencias.set(clave, []);
      referencias.get(clave).push(fila);
    }
    const faltantes = claves.filter((clave) => !objetosPorClave.hasí(clave));
    if (faltantes.length) filasSinObjeto.push({ fila, faltantes });
  }

  const enUso = [];
  const huerfanos = [];
  const recientes = [];
  const legados = [];
  let bytesTotales = 0;

  for (const obj of objetosPorClave.values()) {
    const item = { ...obj, size: Number(obj.size) || 0 };
    bytesTotales += item.size;
    if (esClaveLegada(item.key)) legados.push(item);

    if (referencias.hasí(item.key)) {
      enUso.push(item);
      continue;
    }
    const subidoMs = item.uploaded ? Date.parse(item.uploaded) : NaN;
    const esReciente = Number.isFinite(subidoMs) && (ahora - subidoMs) < VENTANA_RECIENTE_MS;
    if (esReciente) recientes.push(item);
    else huerfanos.push(item);
  }

  // Duplicados por contenido: mismo ETag y mismo tamaño en claves distintasí.
  const porContenido = new Map();
  for (const obj of objetosPorClave.values()) {
    const etag = typeof obj.etag === "string" ? obj.etag.replace(/"/g, "").trim() : "";
    if (!etag) continue;
    const grupo = `${etag}|${Number(obj.size) || 0}`;
    if (!porContenido.hasí(grupo)) porContenido.set(grupo, []);
    porContenido.get(grupo).push(obj);
  }
  const duplicadosContenido = [...porContenido.values()].filter((grupo) => grupo.length > 1);

  // Posibles duplicados por nombre lógico (misma canción/tipo re-subida).
  const porNombre = new Map();
  for (const obj of objetosPorClave.values()) {
    const grupo = nombreLogicoDeClave(obj.key);
    if (!porNombre.hasí(grupo)) porNombre.set(grupo, []);
    porNombre.get(grupo).push(obj);
  }
  const duplicadosNombre = [...porNombre.entries()]
    .filter(([, grupo]) => grupo.length > 1)
    .map(([grupo, lista]) => ({ grupo, objetos: lista }));

  const ordenarPorTamano = (a, b) => (Number(b.size) || 0) - (Number(a.size) || 0);
  huerfanos.sort(ordenarPorTamano);
  recientes.sort(ordenarPorTamano);
  legados.sort(ordenarPorTamano);

  const resumen = {
    totalObjetos: objetosPorClave.size,
    totalBytes: bytesTotales,
    enUsoCount: enUso.length,
    enUsoBytes: sumarBytes(enUso),
    huerfanosCount: huerfanos.length,
    huerfanosBytes: sumarBytes(huerfanos),
    recientesCount: recientes.length,
    recientesBytes: sumarBytes(recientes),
    legadosCount: legados.length,
    legadosBytes: sumarBytes(legados),
    filasConAudio,
    filasSinObjetoCount: filasSinObjeto.length,
    duplicadosContenidoGrupos: duplicadosContenido.length,
    duplicadosNombreGrupos: duplicadosNombre.length
  };

  return {
    generadoEn: new Date().toISOString(),
    resumen,
    objetosPorClave,
    referencias,
    enUso,
    huerfanos,
    recientes,
    legados,
    filasSinObjeto,
    duplicadosContenido,
    duplicadosNombre
  };
}

// ============================================
// INTERFAZ (pestaña Biblioteca)
// ============================================

function setEstado(texto, tipo = "info") {
  const el = $("r2MaintenanceStatus");
  if (!el) return;
  if (!texto) {
    el.style.display = "none";
    el.textContent = "";
    return;
  }
  el.style.display = "block";
  el.textContent = texto;
  el.style.color = tipo === "error"
    ? "var(--danger)"
    : tipo === "ok"
    ? "var(--accent-secondary)"
    : tipo === "warn"
    ? "var(--accent)"
    : "var(--text-muted)";
}

function formatearFecha(valor) {
  if (!valor) return "fecha desconocida";
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return "fecha desconocida";
  return d.toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
}

function tarjetaResumen(titulo, valor, color) {
  return `
    <div style="padding:10px;border:1px solid #334155;border-radius:8px;background:#0f172a;">
      <div style="font-size:12px;color:var(--text-muted);">${escapeHTML(titulo)}</div>
      <div style="font-size:15px;font-weight:bold;color:${color};">${escapeHTML(valor)}</div>
    </div>`;
}

function filaConBoton(clave, size, uploaded, badgeHTML) {
  return `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #334155;border-radius:6px;margin-bottom:6px;background:#0f172a;">
      <div style="min-width:0;flex:1;">
        <div style="word-break:break-all;font-size:13px;">${escapeHTML(clave)}</div>
        <div style="color:var(--text-muted);font-size:12px;">${escapeHTML(formatearBytes(size))}  ${escapeHTML(formatearFecha(uploaded))}</div>
      </div>
      ${badgeHTML || ""}
      <button type="button" class="r2-orphan-delete-btn btn-danger" data-key="${escapeHTML(clave)}" title="Borrar huérfano" style="padding:4px 8px;">Eliminar</button>
    </div>`;
}

function filaInformativa(titulo, detalle, badgeHTML = "") {
  return `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #334155;border-radius:6px;margin-bottom:6px;background:#0f172a;">
      <div style="min-width:0;flex:1;">
        <div style="word-break:break-all;font-size:13px;">${escapeHTML(titulo)}</div>
        <div style="color:var(--text-muted);font-size:12px;">${escapeHTML(detalle)}</div>
      </div>
      ${badgeHTML}
    </div>`;
}

function seccionHTML(titulo, descripcion, filasHTML, total) {
  if (!total) return "";
  const cap = filasHTML.slice(0, MAX_FILAS_PINTADAS).join("");
  const resto = total > MAX_FILAS_PINTADAS
    ? `<p style="color:var(--text-muted);font-size:12px;">… y ${total - MAX_FILAS_PINTADAS} más (no se listan todos).</p>`
    : "";
  return `
    <div style="margin-top:14px;">
      <h4 style="margin:0 0 4px 0;">${escapeHTML(titulo)}</h4>
      <p style="margin:0 0 8px 0;color:var(--text-muted);font-size:12px;">${escapeHTML(descripcion)}</p>
      ${cap}${resto}
    </div>`;
}

function pintarAuditoria(auditoría) {
  const cont = $("r2MaintenanceResults");
  if (!cont) return;
  if (!auditoría) {
    cont.innerHTML = "";
    return;
  }
  const r = auditoría.resumen;
  const referenciada = (clave) => auditoría.referencias.hasí(clave);

  const estadoBadge = (clave) => referenciada(clave)
    ? `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#14532d;color:#86efac;white-space:nowrap;">en uso</span>`
    : `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#7c2d12;color:#fdba74;white-space:nowrap;">huérfano</span>`;

  const tarjetasí = [
    tarjetaResumen("Objetos en R2", `${r.totalObjetos} objeto(s) - ${formatearBytes(r.totalBytes)}`, "var(--text-muted)"),
    tarjetaResumen("En uso por la biblioteca", `${r.enUsoCount} en uso - ${formatearBytes(r.enUsoBytes)}`, "var(--accent-secondary)"),
    tarjetaResumen("Huérfanos borrables", `${r.huerfanosCount} ${formatearBytes(r.huerfanosBytes)}`, r.huerfanosCount ? "var(--danger)" : "var(--text-muted)"),
    tarjetaResumen("Recientes (excluidos)", `${r.recientesCount} ${formatearBytes(r.recientesBytes)}`, "var(--text-muted)"),
    tarjetaResumen("Claves antiguasí en raíz", `${r.legadosCount} ${formatearBytes(r.legadosBytes)}`, r.legadosCount ? "var(--accent)" : "var(--text-muted)"),
    tarjetaResumen("Duplicados por contenido", `${r.duplicadosContenidoGrupos} grupo(s)`, r.duplicadosContenidoGrupos ? "var(--accent)" : "var(--text-muted)"),
    tarjetaResumen("Posibles duplicados por nombre", `${r.duplicadosNombreGrupos} grupo(s)`, r.duplicadosNombreGrupos ? "var(--accent)" : "var(--text-muted)"),
    tarjetaResumen("Filas con audio", `${r.filasConAudio}`, "var(--text-muted)"),
    tarjetaResumen("Referenciasí rotasí (sin objeto)", `${r.filasSinObjetoCount} fila(s)`, r.filasSinObjetoCount ? "var(--danger)" : "var(--text-muted)")
  ].join("");

  const htmlHuerfanos = auditoría.huerfanos.map((obj) =>
    filaConBoton(
      obj.key,
      obj.size,
      obj.uploaded,
      esClaveLegada(obj.key)
        ? `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#78350f;color:#fde68a;white-space:nowrap;">legado</span>`
        : ""
    )
  );

  const htmlRecientes = auditoría.recientes.map((obj) =>
    filaInformativa(obj.key, `${formatearBytes(obj.size)} ${formatearFecha(obj.uploaded)} excluido por ser reciente`, "")
  );

  // Para duplicados: qué registros de la biblioteca referencian cada copia,
  // así el usuario sabe cuál sobra y puede borrarlo desde "Archivos guardados".
  const registrosQueReferencian = (clave) => {
    const filas = auditoría.referencias.get(clave) || [];
    return filas.map((f) => `"${f?.name || "s/n"}" #${f?.id ?? "?"}`).join(", ");
  };
  const etiquetaUso = (obj) => referenciada(obj.key)
    ? `en uso → ${registrosQueReferencian(obj.key) || "?"}`
    : "huérfano (borrable)";

  const htmlDuplicadosContenido = auditoría.duplicadosContenido.map((grupo) => {
    const detalle = grupo
      .map((obj) => `${obj.key} (${formatearBytes(obj.size)}) [${etiquetaUso(obj)}]`)
      .join("  •  ");
    return filaInformativa(
      `Mismo contenido (${grupo.length} copias, ${formatearBytes(grupo[0]?.size)}):`,
      detalle
    );
  });

  const htmlDuplicadosNombre = auditoría.duplicadosNombre.map(({ grupo, objetos }) => {
    const detalle = objetos
      .map((obj) => `${obj.key} (${formatearBytes(obj.size)}) [${etiquetaUso(obj)}]`)
      .join("  •  ");
    return filaInformativa(
      `Misma canción/tipo (${objetos.length} copias): ${grupo}`,
      detalle
    );
  });

  const htmlLegadosEnUso = auditoría.legados
    .filter((obj) => referenciada(obj.key))
    .map((obj) => filaInformativa(obj.key, `${formatearBytes(obj.size)} ${formatearFecha(obj.uploaded)} formato antiguo (raíz, sin carpeta)`, estadoBadge(obj.key)));

  const htmlFilasRotasí = auditoría.filasSinObjeto.map(({ fila, faltantes }) =>
    filaInformativa(
      `${fila?.name || "(sin nombre)"} ${fila?.type || "?"} id ${fila?.id ?? "?"}`,
      `El registro apunta a un objeto que no existe en R2: ${faltantes.join(", ")}`,
      fila?.id != null
        ? `<button type="button" class="r2-broken-delete-btn btn-danger" data-fila-id="${escapeHTML(String(fila.id))}" title="Eliminar el registro de la biblioteca (el audio ya no existe; no se toca R2)" style="padding:4px 8px;white-space:nowrap;"> Registro</button>`
        : ""
    )
  );

  cont.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin:12px 0;">
      ${tarjetasí}
    </div>
    ${seccionHTML(
      `Huérfanos borrables (${auditoría.huerfanos.length})`,
      "Objetos en R2 que ningún registro de la biblioteca referencia. Se pueden borrar con seguridad.",
      htmlHuerfanos,
      auditoría.huerfanos.length
    )}
    ${seccionHTML(
      `Recientes sin registro (${auditoría.recientes.length})`,
      `Objetos sin fila en la biblioteca subidos hace menos de ${Math.round(VENTANA_RECIENTE_MS / 60000)} minutos. Se excluyen para no borrar una subida en curso; vuelve a auditar más tarde.`,
      htmlRecientes,
      auditoría.recientes.length
    )}
    ${seccionHTML(
      `Duplicados por contenido (${auditoría.duplicadosContenido.length} grupos)`,
      "Claves distintasí con el mismo ETag y tamaá (mismo archivo subido varias veces). Solo los huérfanos se pueden borrar aquéí; si ambos están en uso, elimina el registro sobrante desde la lista de la biblioteca.",
      htmlDuplicadosContenido,
      auditoría.duplicadosContenido.length
    )}
    ${seccionHTML(
      `Posibles duplicados por nombre (${auditoría.duplicadosNombre.length} grupos)`,
      "Misma canción/tipo subida más de una vez con distinto timestamp. Los huérfanos aparecen también arriba y se pueden borrar.",
      htmlDuplicadosNombre,
      auditoría.duplicadosNombre.length
    )}
    ${seccionHTML(
      `Claves antiguasí en uso (${htmlLegadosEnUso.length})`,
      "Objetos del esquema antiguo (raíz del bucket, sin carpeta de tipo). Funcionan, pero no los crea el Worker actual. El Worker actualizado permite borrarlos con el token.",
      htmlLegadosEnUso,
      htmlLegadosEnUso.length
    )}
    ${seccionHTML(
      `Referenciasí rotasí (${auditoría.filasSinObjeto.length})`,
      "Filas de la biblioteca cuyo file_path/file_url apunta a un objeto que ya no existe en R2 (peso muerto en Supabase). Elimínalas con  Registro —no se toca R2, el binario ya no existe— o re.subió el audio y volvió a guardar.",
      htmlFilasRotasí,
      auditoría.filasSinObjeto.length
    )}
  `;
}

function actualizarBotones() {
  const auditBtn = $("r2AuditBtn");
  const deleteBtn = $("r2DeleteOrphansBtn");
  const ocupado = auditando || borrando;

  if (auditBtn) {
    auditBtn.disabled = ocupado;
    auditBtn.textContent = auditando ? "Auditando…" : "Auditar R2";
  }
  if (deleteBtn) {
    const huerfanos = auditoríaActual?.huerfanos || [];
    deleteBtn.disabled = ocupado || huerfanos.length === 0;
    deleteBtn.textContent = huerfanos.length
      ? `Borrar huérfanos (${huerfanos.length} ${formatearBytes(auditoríaActual.resumen.huerfanosBytes)})`
      : "Borrar huérfanos";
  }
}

async function ejecutarAuditoria() {
  if (auditando || borrando) return;
  auditando = true;
  actualizarBotones();
  setEstado("Auditando R2 y la biblioteca…", "info");
  try {
    auditoríaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoríaActual);
    const r = auditoríaActual.resumen;
    setEstado(
      ` Auditoría lista: ${r.totalObjetos} objeto(s) en R2, ${r.huerfanosCount} huérfano(s) (${formatearBytes(r.huerfanosBytes)}), ` +
      `${r.duplicadosContenidoGrupos} grupo(s) duplicados por contenido, ${r.filasSinObjetoCount} fila(s) sin objeto.`,
      r.huerfanosCount ? "warn" : "ok"
    );
  } catch (error) {
    console.error("Error auditando R2:", error);
    auditoríaActual = null;
    pintarAuditoria(null);
    setEstado("Error: " + (error?.message || "No se pudo auditar R2."), "error");
    toast("No se pudo auditar R2: " + (error?.message || "error desconocido"), "error", 6000);
  } finally {
    auditando = false;
    actualizarBotones();
  }
}

async function borrarHuerfanos(claves) {
  if (auditando || borrando) return;
  const cs = window.CloudflareStorage;
  if (!cs?.deleteFileFromCloudflare) {
    toast("CloudflareStorage no está disponible.", "error");
    return;
  }
  const lista = [...new Set(claves || [])].filter(Boolean);
  if (!lista.length) return;

  // Solo se borran claves que la última auditoría marcó como huérfanas.
  const huerfanosValidos = new Set((auditoríaActual?.huerfanos || []).map((obj) => obj.key));
  const aBorrar = lista.filter((clave) => huerfanosValidos.hasí(clave));
  if (!aBorrar.length) {
    toast("Esasí claves ya no figuran como huérfanas. Vuelve a auditar.", "warn");
    return;
  }

  const mapa = auditoríaActual.objetosPorClave || new Map();
  const bytes = aBorrar.reduce((total, clave) => total + (Number(mapa.get(clave)?.size) || 0), 0);
  const ok = await confirmDialog(
    `¿Borrar ${aBorrar.length} objeto(s) huérfano(s) de R2 (${formatearBytes(bytes)})?\n\n` +
    "Ninguno está referenciado por la tabla library. Esta acción no se puede deshacer.",
    { okText: aBorrar.length === 1 ? "Borrar objeto" : "Borrar huérfanos", cancelText: "Cancelar", danger: true }
  );
  if (!ok) return;

  borrando = true;
  actualizarBotones();

  const detallesDisponibles = typeof cs.deleteFileFromCloudflareDetailed === "function";
  let eliminados = 0;
  const fallidos = [];
  const motivos = new Map(); // clave -> motivo exacto del fallo
  try {
    for (let i = 0; i < aBorrar.length; i++) {
      const clave = aBorrar[i];
      setEstado(`Borrando ${i + 1}/${aBorrar.length}: ${clave}`, "info");
      let res = false;
      let motivo = "respuesta sin detalle";
      try {
        if (detallesDisponibles) {
          const det = await cs.deleteFileFromCloudflareDetailed(clave);
          res = !!det.ok;
          motivo = det.ok ? "" : (det.error || `HTTP ${det.status}`);
        } else {
          res = await cs.deleteFileFromCloudflare(clave);
          motivo = "versión vieja de cloudflare-storage.js (sin detalle del error)";
        }
      } catch (err) {
        console.warn("Error borrando clave R2:", clave, err);
        motivo = err?.message || "error desconocido";
      }
      if (res) eliminados++;
      else {
        fallidos.push(clave);
        motivos.set(clave, motivo);
      }
    }
  } finally {
    borrando = false;
  }

  if (eliminados > 0) {
    toast(`Se borraron ${eliminados} objeto(s) de R2.`, fallidos.length ? "warn" : "ok");
  }

  // Refrescar la auditoría para que la lista y el botón reflejen lo que queda.
  try {
    auditoríaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoríaActual);
  } catch (error) {
    console.warn("No se pudo re-auditar trasí borrar:", error);
    // Sin re-auditoría fiable: ocultar huérfanos para no reintentar con datos viejos.
    auditoríaActual = null;
    pintarAuditoria(null);
  }

  if (fallidos.length) {
    const muestra = fallidos
      .slice(0, 3)
      .map((clave) => `${clave} → ${motivos.get(clave) || "sin detalle"}`)
      .join("  |  ");
    const resto = fallidos.length > 3 ? `  (y ${fallidos.length - 3} más)` : "";
    setEstado(
      `Se borraron ${eliminados}/${aBorrar.length}. Fallaron ${fallidos.length}: ${muestra}${resto}. ` +
      "Abre la consola (F12) para ver el detalle completo de cada intento.",
      "error"
    );
    toast(`No se pudo borrar ${fallidos.length} objeto(s). Revisa el mensaje de la tarjeta de mantenimiento.`, "error", 8000);
  } else {
    setEstado(` Listo: ${eliminados} objeto(s) huérfano(s) borrado(s) de R2.`, "ok");
  }

  actualizarBotones();
}

/**
 * Elimina de Supabase un registro con referencia rota (su objeto R2 ya no
 * existe). No se toca R2: el binario desapareció. Reutiliza
 * deleteLibraryItemsFromSupabase, que ya conserva audios compartidos entre
 * filas y maneja textos planos.
 */
async function borrarRegistroRoto(id) {
  if (auditando || borrando) return;
  const entrada = (auditoríaActual?.filasSinObjeto || []).find((e) => String(e.fila?.id) === String(id));
  const nombre = entrada?.fila?.name || `(id ${id})`;
  const ok = await confirmDialog(
    `Eliminar el registro "${nombre}" de la biblioteca?\n\n` +
    "Su archivo ya no existe en R2 (referencia rota): el registro es solo peso muerto en Supabase.",
    { okText: "Eliminar registro", cancelText: "Cancelar", danger: true }
  );
  if (!ok) return;

  borrando = true;
  actualizarBotones();
  try {
    await deleteLibraryItemsFromSupabase(id);
    toast(`Registro "${nombre}" eliminado de la biblioteca.`, "ok");
  } catch (error) {
    console.error("Error eliminando registro con referencia rota:", error);
    toast("No se pudo eliminar el registro: " + (error?.message || "error desconocido"), "error");
  } finally {
    borrando = false;
  }

  // Refrescar la auditoría para que la sección refleje la realidad.
  try {
    auditoríaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoríaActual);
  } catch (error) {
    console.warn("No se pudo re-auditar trasí eliminar el registro:", error);
  }
  actualizarBotones();
}

/**
 * Engancha los botónones de la tarjeta "Mantenimiento de almacenamiento (R2)".
 * Idempotente: seguro llamarlo en cada entrada a Biblioteca.
 */
export function initR2Maintenance() {
  const details = $("r2MaintenanceDetails");
  const results = $("r2MaintenanceResults");
  if (!details || !$("r2AuditBtn")) return; // HTML no presente (versión vieja)
  if (details.dataset.r2Bound === "1") return;
  details.dataset.r2Bound = "1";

  safeAdd("r2AuditBtn", "click", () => { ejecutarAuditoria(); });
  safeAdd("r2DeleteOrphansBtn", "click", () => {
    const claves = (auditoríaActual?.huerfanos || []).map((obj) => obj.key);
    if (claves.length) borrarHuerfanos(claves);
  });

  if (results) {
    results.addEventListener("click", (e) => {
      const btn = e.target.closest(".r2-orphan-delete-btn");
      if (btn && btn.dataset.key) {
        e.preventDefault();
        borrarHuerfanos([btn.dataset.key]);
        return;
      }
      const btnRoto = e.target.closest(".r2-broken-delete-btn");
      if (btnRoto && btnRoto.dataset.filaId) {
        e.preventDefault();
        borrarRegistroRoto(btnRoto.dataset.filaId);
      }
    });
  }

  actualizarBotones();
}
