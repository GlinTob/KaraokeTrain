export function $(id) {
  if (id === "document") return document;
  return typeof document !== 'undefined' ? document.getElementById(id) : null;
}

// safeAdd es idempotente por IDENTIDAD de handler (P5): un WeakMap por
// elemento → Map<evento, Set<handler>>. Antes la clave era el texto de la
// funci📝n (`handler.toString()`), as� que dos handlers distintos con el mismo
// cuerpo sobre el mismo elemento se descartaba el segundo en silencio.
const _safeAddRegistrado = new WeakMap();

export function safeAdd(id, event, handler, options) {
  const el = $(id);
  if (!el) {
    console.warn(`⚠️ No se encontr⚠️ el elemento con ID: ${id} para registrar el evento [${event}]`);
    return;
  }
  let porEvento = _safeAddRegistrado.get(el);
  if (!porEvento) {
    porEvento = new Map();
    _safeAddRegistrado.set(el, porEvento);
  }
  let handlers = porEvento.get(event);
  if (!handlers) {
    handlers = new Set();
    porEvento.set(event, handlers);
  }
  if (handlers.has(handler)) return;
  handlers.add(handler);
  // M3: casi todos los handlers son async (import perezoso + await) y un
  // rechazo no capturado se volvía un `unhandledrejection`: el clic murría en
  // silencio, sin toast ni log. Se adjunta un catch SOLO si devuelve promesa;
  // los handlers sincronos conservan su comportamiento (una excepcion sigue
  // propagandose igual que antes). La identidad guardada sigue siendo el
  // handler original, asi que la deduplicacion por `handlers.has` no cambia.
  let paraEscuchar = handler;
  if (typeof handler === "function") {
    paraEscuchar = function (...args) {
      const resultado = handler.apply(this, args);
      if (resultado && typeof resultado.then === "function" && typeof resultado.catch === "function") {
        resultado.catch((err) => {
          console.warn(`⚠️ Error en el handler [${event}] de #${id}:`, err);
        });
      }
      return resultado;
    };
  }
  // FIX: soportar options opcionales para addEventListener (capture, once, etc.)
  if (options) {
    el.addEventListener(event, paraEscuchar, options);
  } else {
    el.addEventListener(event, paraEscuchar);
  }
}

// Confirmaci⚠️n no bloqueante. Devuelve una Promise<boolean> y usa el mismo
// lenguaje visual que el resto de la app (evita confirm() nativo, que congela
// el hilo y en m📝vil se ve fuera de contexto).
let confirmDialogSeq = 0;

export function confirmDialog(message, { okText = "Aceptar", cancelText = "Cancelar", danger = false } = {}) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement;
    const msgId = `confirm-msg-${++confirmDialogSeq}`;
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-box" role="dialog" aria-modal="true" aria-labelledby="${msgId}">
        <div class="confirm-msg-wrap" style="max-height: 300px; overflow-y: auto; white-space: pre-wrap; word-break: break-word; margin-bottom: 12px; border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 10px; background: rgba(0,0,0,0.25); font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; line-height: 1.45;">
          <p class="confirm-msg" id="${msgId}" style="margin: 0;"></p>
        </div>
        <div class="confirm-actions">
          <button type="button" class="confirm-cancel"></button>
          <button type="button" class="confirm-ok"></button>
        </div>
      </div>`;
    overlay.querySelector(".confirm-msg").textContent = String(message ?? "");
    const ok = overlay.querySelector(".confirm-ok");
    const cancel = overlay.querySelector(".confirm-cancel");
    ok.textContent = okText;
    cancel.textContent = cancelText;
    if (danger) ok.classList.add("danger");

    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(false);
        return;
      }
      // Enter solo act�a sobre el bot�n que tiene el foco. Antes confirmaba
      // siempre, aunque el foco estuviera en "Cancelar".
      if (e.key === "Enter") {
        if (document.activeElement === ok) {
          e.preventDefault();
          close(true);
        } else if (document.activeElement === cancel) {
          e.preventDefault();
          close(false);
        }
        return;
      }
      // Trampa de foco: Tab/Shift+Tab se quedan dentro del diílogo.
      if (e.key === "Tab") {
        e.preventDefault();
        const orden = [cancel, ok];
        const actual = orden.indexOf(document.activeElement);
        const delta = e.shiftKey ? -1 : 1;
        const siguiente = actual === -1
          ? ok
          : orden[(actual + delta + orden.length) % orden.length];
        siguiente.focus();
      }
    };
    const close = (valor) => {
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      // Devolver el foco a quien abrií el diílogo (p. ej. el bot�n de borrar).
      if (previousFocus && typeof previousFocus.focus === "function" && document.contains(previousFocus)) {
        try { previousFocus.focus(); } catch (e) {}
      }
      resolve(valor);
    };

    ok.addEventListener("click", () => close(true));
    cancel.addEventListener("click", () => close(false));
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(overlay);
    ok.focus();
  });
}

// Toast no bloqueante (reemplazo progresivo de los alert()). Tipos: info,
// ok, warn, error. Se apila abajo a la derecha y se autodestruye.
export function toast(msg, type = "info", ms = 3500) {
  try {
    let box = document.getElementById("toastBox");
    if (!box) {
      box = document.createElement("div");
      box.id = "toastBox";
      document.body.appendChild(box);
    }
    const el = document.createElement("div");
    el.className = `toast toast-${type}`;
    el.textContent = String(msg ?? "");
    el.setAttribute("role", "status");
    box.appendChild(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => {
      el.classList.add("out");
      setTimeout(() => el.remove(), 400);
    }, ms);
  } catch (e) {
    console.log(`[toast:${type}]`, msg);
  }
}
