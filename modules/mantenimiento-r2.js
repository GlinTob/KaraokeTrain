import { $, toast, confirmDialog, safeAdd } from "./utils.js?v=2";
import { getLibraryListItemsFromSupabase, invalidateLibraryCache, escapeHTML, deleteLibraryItemsFromSupabase } from "./biblioteca.js?v=10";

/**
 * M⏳ULO MANTENIMIENTO R2 — Auditor⏳ y limpieza de objetos hu⚠️rfanos/duplicados.
 *
 * Compara los objetos del bucket R2 (v⚠️a Worker /api/list) con las referencias
 * de la tabla `library` (file_path / file_url). Un objeto sin ninguna fila que
 * lo referencie es hu⚠️rfano y se puede borrar desde la pesta⚠️a Biblioteca.
 */

// Un objeto recií subido puede estar entre el PUT en R2 y el INSERT en
// Supabase (o en plena compensaci⚠️n). No se marca como hu⚠️rfano hasta pasado
// este margen para no borrar una subida en curso.
const VENTANA_RECIENTE_MS = 10 * 60 * 1000;
// Tope de seguridad al paginar /api/list (500 objetos por p✅ina).
const MAX_PAGINAS_LISTA = 100;
// M✅imo de filas pintadas por seccií (el resumen siempre cuenta todo).
const MAX_FILAS_PINTADAS = 200;

let auditoriaActual = null;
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
 * file_url por separado (marcar ambas evita borrar un objeto referenciado por
 * cualquiera de los dos campos). Los textos sin audio devuelven [].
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

/** true si la clave está en la raáz del bucket (esquema antiguo sin carpeta). */
export function esClaveLegada(key) {
  const clave = String(key || "");
  return !!clave && !clave.includes("/");
}

/**
 * Nombre l⚠️gico de un objeto para detectar re-subidas de la misma canci⚠️n:
 * quita carpeta, timestamp, uuid y prefijo de tipo, y normaliza el resto.
 *   "voz/1796119457025-<uuid>_voz_Te necesito - Amaral.mp3"
 *   "1796119457025_voz_Te necesito - Amaral.mp3"
 * → "voz|te necesito amaral|mp3"
 */
export function nombreLogicoDeClave(key) {
  const clave = String(key || "");
  const carpeta = clave.includes("/") ? clave.slice(0, clave.indexOf("/")).toLowerCase() : "";
  let base = clave.split("/").pop() || "";
  let ext = "";
  const punto = base.lastIndexOf(".");
  if (punto > 0) {
    ext = base.slice(punto + 1).toLowerCase();
    base = base.slice(0, punto);
  }
  // Esquema actual del Worker: "<timestamp>-<uuid>_<tipo>_<nombre>"
  base = base.replace(/^\d{10,16}-[0-9a-fA-F-]{8,}_/, "");
  // Esquema legado (ra⚠️z): "<timestamp>_<tipo>_<nombre>"
  base = base.replace(/^\d{10,16}_/, "");
  const mTipo = /^(audio|voz|pista|karaoke|grabacion)_/i.exec(base);
  const tipo = mTipo ? mTipo[1].toLowerCase() : carpeta;
  if (mTipo) base = base.slice(mTipo[0].length);
  const normalizado = base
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
    throw new Error("CloudflareStorage.listFilesFromCloudflare no está disponible. Recarga la p⏳ina para cargar la versií nueva.");
  }
  const objetos = [];
  let cursor = "";
  for (let pagina = 0; pagina < MAX_PAGINAS_LISTA; pagina++) {
    const res = await cs.listFilesFromCloudflare({ cursor, limit: 500 });
    objetos.push(...(res.objects || []));
    if (!res.truncated || !res.cursor) break;
    cursor = res.cursor;
    // A5: si se agota el tope de páginas con la lista AÚN truncada, el informe
    // sería parcial: los objetos no listados caerían en "referencias rotas" y
    // borrarRegistroRoto mostraría un confirmDialog FALSO invitando a borrar
    // registros cuyo audio SÍ existe (pérdida de datos). Mejor fallar la
    // auditoría que publicar un informe incompleto.
    if (pagina === MAX_PAGINAS_LISTA - 1) {
      throw new Error(
        `Lista R2 incompleta: se alcanzó el límite de ${MAX_PAGINAS_LISTA} páginas y aún hay más objetos por listar. Reduce el bucket o sube MAX_PAGINAS_LISTA.`
      );
    }
  }
  return objetos;
}

/**
 * Lee la biblioteca (fresca, sin cach📁) y el bucket R2, y devuelve el reporte
 * de uso, huúfanos, duplicados y referencias rotas. Lanza si falla cualquiera
 * de las dos lecturas (nunca se calculan huúfanos con datos incompletos).
 */
export async function auditarAlmacenamientoR2() {
  // Forzar lectura fresca de Supabase: una cach⏳vieja podr⚠️a no conocer una
  // fila reci⚠️n creada en otra pesta🔊a y marcar su audio como hu⚠️rfano.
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
      if (!referencias.has(clave)) referencias.set(clave, []);
      referencias.get(clave).push(fila);
    }
    const faltantes = claves.filter((clave) => !objetosPorClave.has(clave));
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

    if (referencias.has(item.key)) {
      enUso.push(item);
      continue;
    }
    const subidoMs = item.uploaded ? Date.parse(item.uploaded) : NaN;
    const esReciente = Number.isFinite(subidoMs) && (ahora - subidoMs) < VENTANA_RECIENTE_MS;
    if (esReciente) recientes.push(item);
    else huerfanos.push(item);
  }

  // Duplicados por contenido: mismo ETag y mismo tama⚠️o en claves distintas.
  const porContenido = new Map();
  for (const obj of objetosPorClave.values()) {
    const etag = typeof obj.etag === "string" ? obj.etag.replace(/"/g, "").trim() : "";
    if (!etag) continue;
    const grupo = `${etag}|${Number(obj.size) || 0}`;
    if (!porContenido.has(grupo)) porContenido.set(grupo, []);
    porContenido.get(grupo).push(obj);
  }
  const duplicadosContenido = [...porContenido.values()].filter((grupo) => grupo.length > 1);

  // Posibles duplicados por nombre l⚠️gico (misma canci⚠️n/tipo re-subida).
  const porNombre = new Map();
  for (const obj of objetosPorClave.values()) {
    const grupo = nombreLogicoDeClave(obj.key);
    if (!porNombre.has(grupo)) porNombre.set(grupo, []);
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
// ⚠️�️ INTERFAZ (pesta📁a Biblioteca)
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
    ? "#ef4444"
    : tipo === "ok"
    ? "#22c55e"
    : tipo === "warn"
    ? "#fbbf24"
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
        <div style="color:var(--text-muted);font-size:12px;">${escapeHTML(formatearBytes(size))} � ${escapeHTML(formatearFecha(uploaded))}</div>
      </div>
      ${badgeHTML || ""}
      <button type="button" class="r2-orphan-delete-btn btn-danger" data-key="${escapeHTML(clave)}" title="Borrar hu⚠️rfano" style="padding:4px 8px;">⚠️�</button>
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
    ? `<p style="color:var(--text-muted);font-size:12px;">… y ${total - MAX_FILAS_PINTADAS} m⚠️s (no se listan todos).</p>`
    : "";
  return `
    <div style="margin-top:14px;">
      <h4 style="margin:0 0 4px 0;">${escapeHTML(titulo)}</h4>
      <p style="margin:0 0 8px 0;color:var(--text-muted);font-size:12px;">${escapeHTML(descripcion)}</p>
      ${cap}${resto}
    </div>`;
}

function pintarAuditoria(auditoria) {
  const cont = $("r2MaintenanceResults");
  if (!cont) return;
  if (!auditoria) {
    cont.innerHTML = "";
    return;
  }
  const r = auditoria.resumen;
  const referenciada = (clave) => auditoria.referencias.has(clave);

  const estadoBadge = (clave) => referenciada(clave)
    ? `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#14532d;color:#86efac;white-space:nowrap;">en uso</span>`
    : `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#7c2d12;color:#fdba74;white-space:nowrap;">hu⚠️rfano</span>`;

  const tarjetas = [
    tarjetaResumen("Objetos en R2", `${r.totalObjetos} 📁 ${formatearBytes(r.totalBytes)}`, "#e2e8f0"),
    tarjetaResumen("En uso por la biblioteca", `${r.enUsoCount} 📁 ${formatearBytes(r.enUsoBytes)}`, "#22c55e"),
    tarjetaResumen("Hu⚠️rfanos borrables", `${r.huerfanosCount} ⚠️ ${formatearBytes(r.huerfanosBytes)}`, r.huerfanosCount ? "#f97316" : "#94a3b8"),
    tarjetaResumen("Recientes (excluidos)", `${r.recientesCount} � ${formatearBytes(r.recientesBytes)}`, "#94a3b8"),
    tarjetaResumen("Claves antiguas en raáz", `${r.legadosCount} � ${formatearBytes(r.legadosBytes)}`, r.legadosCount ? "#fbbf24" : "#94a3b8"),
    tarjetaResumen("Duplicados por contenido", `${r.duplicadosContenidoGrupos} grupo(s)`, r.duplicadosContenidoGrupos ? "#fbbf24" : "#94a3b8"),
    tarjetaResumen("Posibles duplicados por nombre", `${r.duplicadosNombreGrupos} grupo(s)`, r.duplicadosNombreGrupos ? "#fbbf24" : "#94a3b8"),
    tarjetaResumen("Filas con audio", `${r.filasConAudio}`, "#e2e8f0"),
    tarjetaResumen("Referencias rotas (sin objeto)", `${r.filasSinObjetoCount} fila(s)`, r.filasSinObjetoCount ? "#ef4444" : "#94a3b8")
  ].join("");

  const htmlHuerfanos = auditoria.huerfanos.map((obj) =>
    filaConBoton(
      obj.key,
      obj.size,
      obj.uploaded,
      esClaveLegada(obj.key)
        ? `<span style="font-size:11px;padding:2px 6px;border-radius:999px;background:#78350f;color:#fde68a;white-space:nowrap;">legado</span>`
        : ""
    )
  );

  const htmlRecientes = auditoria.recientes.map((obj) =>
    filaInformativa(obj.key, `${formatearBytes(obj.size)} � ${formatearFecha(obj.uploaded)} � excluido por ser reciente`, "")
  );

  // Para duplicados: qu📁 registros de la biblioteca referencian cada copia,
  // as📁 el usuario sabe cuú sobra y puede borrarlo desde "Archivos guardados".
  const registrosQueReferencian = (clave) => {
    const filas = auditoria.referencias.get(clave) || [];
    return filas.map((f) => `"${f?.name || "s/n"}" #${f?.id ?? "?"}`).join(", ");
  };
  const etiquetaUso = (obj) => referenciada(obj.key)
    ? `en uso → ${registrosQueReferencian(obj.key) || "?"}`
    : "hu⚠️rfano (borrable)";

  const htmlDuplicadosContenido = auditoria.duplicadosContenido.map((grupo) => {
    const detalle = grupo
      .map((obj) => `${obj.key} (${formatearBytes(obj.size)}) [${etiquetaUso(obj)}]`)
      .join("  •  ");
    return filaInformativa(
      `Mismo contenido (${grupo.length} copias, ${formatearBytes(grupo[0]?.size)}):`,
      detalle
    );
  });

  const htmlDuplicadosNombre = auditoria.duplicadosNombre.map(({ grupo, objetos }) => {
    const detalle = objetos
      .map((obj) => `${obj.key} (${formatearBytes(obj.size)}) [${etiquetaUso(obj)}]`)
      .join("  •  ");
    return filaInformativa(
      `Misma canciín/tipo (${objetos.length} copias): ${grupo}`,
      detalle
    );
  });

  const htmlLegadosEnUso = auditoria.legados
    .filter((obj) => referenciada(obj.key))
    .map((obj) => filaInformativa(obj.key, `${formatearBytes(obj.size)} � ${formatearFecha(obj.uploaded)} � formato antiguo (raá, sin carpeta)`, estadoBadge(obj.key)));

  const htmlFilasRotas = auditoria.filasSinObjeto.map(({ fila, faltantes }) =>
    filaInformativa(
      `${fila?.name || "(sin nombre)"} ⚠️ ${fila?.type || "?"} ❌id ${fila?.id ?? "?"}`,
      `El registro apunta a un objeto que no existe en R2: ${faltantes.join(", ")}`,
      fila?.id != null
        ? `<button type="button" class="r2-broken-delete-btn btn-danger" data-fila-id="${escapeHTML(String(fila.id))}" title="Eliminar el registro de la biblioteca (el audio ya no existe; no se toca R2)" style="padding:4px 8px;white-space:nowrap;">❌ Registro</button>`
        : ""
    )
  );

  cont.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px;margin:12px 0;">
      ${tarjetas}
    </div>
    ${seccionHTML(
      `�� Hu⚠️rfanos borrables (${auditoria.huerfanos.length})`,
      "Objetos en R2 que ning⚠️n registro de la biblioteca referencia. Se pueden borrar con seguridad.",
      htmlHuerfanos,
      auditoria.huerfanos.length
    )}
    ${seccionHTML(
      `⚠️⏳Recientes sin registro (${auditoria.recientes.length})`,
      `Objetos sin fila en la biblioteca subidos hace menos de ${Math.round(VENTANA_RECIENTE_MS / 60000)} minutos. Se excluyen para no borrar una subida en curso; vuelve a auditar m⚠️s tarde.`,
      htmlRecientes,
      auditoria.recientes.length
    )}
    ${seccionHTML(
      `♻️ Duplicados por contenido (${auditoria.duplicadosContenido.length} grupos)`,
      "Claves distintas con el mismo ETag y tamaá (mismo archivo subido varias veces). Solo los hu⚠️rfanos se pueden borrar aqu⚠️; si ambos est✅ en uso, elimina el registro sobrante desde la lista de la biblioteca.",
      htmlDuplicadosContenido,
      auditoria.duplicadosContenido.length
    )}
    ${seccionHTML(
      `⏳️ Posibles duplicados por nombre (${auditoria.duplicadosNombre.length} grupos)`,
      "Misma canci⚠️n/tipo subida m⏳ de una vez con distinto timestamp. Los hu⚠️rfanos aparecen tambi⚠️n arriba y se pueden borrar.",
      htmlDuplicadosNombre,
      auditoria.duplicadosNombre.length
    )}
    ${seccionHTML(
      `⚠️� Claves antiguas en uso (${htmlLegadosEnUso.length})`,
      "Objetos del esquema antiguo (ra⚠️z del bucket, sin carpeta de tipo). Funcionan, pero no los crea el Worker actual. El Worker actualizado permite borrarlos con el token.",
      htmlLegadosEnUso,
      htmlLegadosEnUso.length
    )}
    ${seccionHTML(
      `⚠️ Referencias rotas (${auditoria.filasSinObjeto.length})`,
      "Filas de la biblioteca cuyo file_path/file_url apunta a un objeto que ya no existe en R2 (peso muerto en Supabase). Eliminalas con ❌ Registro —no se toca R2, el binario ya no existe— o re.sub❌el audio y volv⚠️ a guardar.",
      htmlFilasRotas,
      auditoria.filasSinObjeto.length
    )}
  `;
}

function actualizarBotones() {
  const auditBtn = $("r2AuditBtn");
  const deleteBtn = $("r2DeleteOrphansBtn");
  const ocupado = auditando || borrando;

  if (auditBtn) {
    auditBtn.disabled = ocupado;
    auditBtn.textContent = auditando ? "⏳Auditando…" : "⏳️ Auditar R2";
  }
  if (deleteBtn) {
    const huerfanos = auditoriaActual?.huerfanos || [];
    deleteBtn.disabled = ocupado || huerfanos.length === 0;
    deleteBtn.textContent = huerfanos.length
      ? `⚠️� Borrar hu⚠️rfanos (${huerfanos.length} ⚠️ ${formatearBytes(auditoriaActual.resumen.huerfanosBytes)})`
      : "⚠️� Borrar hu⚠️rfanos";
  }
}

async function ejecutarAuditoria() {
  if (auditando || borrando) return;
  auditando = true;
  actualizarBotones();
  setEstado("⏳Auditando R2 y la biblioteca…", "info");
  try {
    auditoriaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoriaActual);
    const r = auditoriaActual.resumen;
    setEstado(
      `✅Auditor⚠️a lista: ${r.totalObjetos} objeto(s) en R2, ${r.huerfanosCount} hu⚠️rfano(s) (${formatearBytes(r.huerfanosBytes)}), ` +
      `${r.duplicadosContenidoGrupos} grupo(s) duplicados por contenido, ${r.filasSinObjetoCount} fila(s) sin objeto.`,
      r.huerfanosCount ? "warn" : "ok"
    );
  } catch (error) {
    console.error("Error auditando R2:", error);
    auditoriaActual = null;
    pintarAuditoria(null);
    setEstado("❌" + (error?.message || "No se pudo auditar R2."), "error");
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

  // Solo se borran claves que la ✅tima auditor⏳ marc� como huérfanas.
  const huerfanosValidos = new Set((auditoriaActual?.huerfanos || []).map((obj) => obj.key));
  const aBorrar = lista.filter((clave) => huerfanosValidos.has(clave));
  if (!aBorrar.length) {
    toast("Esas claves ya no figuran como huérfanas. Vuelve a auditar.", "warn");
    return;
  }

  const mapa = auditoriaActual.objetosPorClave || new Map();
  const bytes = aBorrar.reduce((total, clave) => total + (Number(mapa.get(clave)?.size) || 0), 0);
  const ok = await confirmDialog(
    `�Borrar ${aBorrar.length} objeto(s) hu⚠️rfano(s) de R2 (${formatearBytes(bytes)})?\n\n` +
    "Ninguno est⚠️ referenciado por la tabla library. Esta acci⚠️n no se puede deshacer.",
    { okText: aBorrar.length === 1 ? "Borrar objeto" : "Borrar hu⚠️rfanos", cancelText: "Cancelar", danger: true }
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
      setEstado(`⏳Borrando ${i + 1}/${aBorrar.length}: ${clave}`, "info");
      let res = false;
      let motivo = "respuesta sin detalle";
      try {
        if (detallesDisponibles) {
          const det = await cs.deleteFileFromCloudflareDetailed(clave);
          res = !!det.ok;
          motivo = det.ok ? "" : (det.error || `HTTP ${det.status}`);
        } else {
          res = await cs.deleteFileFromCloudflare(clave);
          motivo = "versií vieja de cloudflare-storage.js (sin detalle del error)";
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

  // Refrescar la auditor❌ para que la lista y el bot✅ reflejen lo que queda.
  try {
    auditoriaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoriaActual);
  } catch (error) {
    console.warn("No se pudo re-auditar tras borrar:", error);
    // Sin re-auditor❌ fiable: ocultar hu⚠️rfanos para no reintentar con datos viejos.
    auditoriaActual = null;
    pintarAuditoria(null);
  }

  if (fallidos.length) {
    const muestra = fallidos
      .slice(0, 3)
      .map((clave) => `${clave} → ${motivos.get(clave) || "sin detalle"}`)
      .join("  |  ");
    const resto = fallidos.length > 3 ? `  (y ${fallidos.length - 3} m❌)` : "";
    setEstado(
      `⚠️ Se borraron ${eliminados}/${aBorrar.length}. Fallaron ${fallidos.length}: ${muestra}${resto}. ` +
      "Abre la consola (F12) para ver el detalle completo de cada intento.",
      "error"
    );
    toast(`No se pudo borrar ${fallidos.length} objeto(s). Revisa el mensaje de la tarjeta de mantenimiento.`, "error", 8000);
  } else {
    setEstado(`✅Listo: ${eliminados} objeto(s) huúfano(s) borrado(s) de R2.`, "ok");
  }

  actualizarBotones();
}

/**
 * Elimina de Supabase un registro con referencia rota (su objeto R2 ya no
 * existe). No se toca R2: el binario desapareci⚠️. Reutiliza
 * deleteLibraryItemsFromSupabase, que ya conserva audios compartidos entre
 * filas y maneja textos planos.
 */
async function borrarRegistroRoto(id) {
  if (auditando || borrando) return;
  const entrada = (auditoriaActual?.filasSinObjeto || []).find((e) => String(e.fila?.id) === String(id));
  const nombre = entrada?.fila?.name || `(id ${id})`;
  const ok = await confirmDialog(
    `⚠️Eliminar el registro "${nombre}" de la biblioteca?\n\n` +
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

  // Refrescar la auditor❌ para que la seccií refleje la realidad.
  try {
    auditoriaActual = await auditarAlmacenamientoR2();
    pintarAuditoria(auditoriaActual);
  } catch (error) {
    console.warn("No se pudo re-auditar tras eliminar el registro:", error);
  }
  actualizarBotones();
}

/**
 * Engancha los botones de la tarjeta "Mantenimiento de almacenamiento (R2)".
 * Idempotente: seguro llamarlo en cada entrada a Biblioteca.
 */
export function initR2Maintenance() {
  const details = $("r2MaintenanceDetails");
  const results = $("r2MaintenanceResults");
  if (!details || !$("r2AuditBtn")) return; // HTML no presente (versi⚠️n vieja)
  if (details.dataset.r2Bound === "1") return;
  details.dataset.r2Bound = "1";

  safeAdd("r2AuditBtn", "click", () => { ejecutarAuditoria(); });
  safeAdd("r2DeleteOrphansBtn", "click", () => {
    const claves = (auditoriaActual?.huerfanos || []).map((obj) => obj.key);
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
