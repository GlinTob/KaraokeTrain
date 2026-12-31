# Reglas de Arquitectura y Restricciones (AGENTS.md) - KaraokeTrain

## 1. Reglas de Arquitectura y Convenciones de Código
- **Enrutamiento Dinámico y Lazy Import:** Toda la lógica pesada e inicialización de pestañas (`config`, `biblioteca`, `estudio`, `afinador`, `cambiar-tono`, `karaoke`) se carga bajo demanda mediante imports dinámicos con versiones (`?v=N`) en `script.js`.
- **Limpieza al salir (`cleanupTab`):** Cada pestaña debe implementar una función de limpieza/destrucción (`destroyX`) para liberar audios, flujos de micrófono (`MediaStream`), animaciones y listeners al cambiar de pestaña, evitando fugas de memoria y uso de hardware en segundo plano.
- **Gestión centralizada del estado de tap-sync:** Todas las variables relacionadas con el tap-sync (modo, líneas, timestamps, índice, partes, modo tipo, fuente, texto y token de sesión) se gestionan exclusivamente a través de la clase `TapSyncManager`. Esto evita la duplicación de variables globales que podían generar estados inconsistentes, fugas de memoria y errores difíciles de reproducir al restaurar sesiones guardadas en `localStorage`.
- **Idempotencia de Eventos (`safeAdd`):** Usar siempre `safeAdd(id, event, handler)` de `modules/utils.js`. `safeAdd` registra listeners de forma idempotente usando un `WeakMap` de `Set` de handlers por evento (comparando la referencia de la función), evitando duplicación de eventos al reingresar a las pestañas o al hacer recargas en caliente.
- **Codificación de archivos:** Todos los archivos `.js`, `.css` y `.html` deben guardarse en **UTF-8 válido**, sin caracteres de reemplazo (`U+FFFD`) ni mojibake. Escribir acentos y eñes directamente (á, é, í, ó, ú, ü, ñ) sin escapes ni entidades innecesarias.
- **Sin emojis ni símbolos decorativos en JS:** No incrustar emojis (🦸, 🎭, ❌, 🔊, ✅, ⬆️, ⬇️, …) ni símbolos decorativos (✓, ♪, …) en strings de JavaScript que se rendericen en la UI. Usar texto plano o iconos mediante `<span>`/CSS según la convención de la sidebar. Los iconos de la sidebar (`.nav-icon`) y los chips de color de tap-sync (`.tap-chip`) se resuelven exclusivamente con `<span>` vacío + CSS (`::before` o `background`), sin emojis ni caracteres Unicode dentro del HTML/JS.
- **Excepción de iconos de tipo de ítem en Biblioteca:** En `modules/biblioteca.js`, los iconos de tipo de archivo de `iconoVisual` (🎵 audio, 📝 letra, 🎸 pista, 🎤 voz, 🎙️ grabación, 🎧 karaoke) se conservan porque identifican el tipo de ítem. Los botones de acción, estados, progreso, toasts y errores de la Biblioteca usan texto plano sin emojis.
- **Excepción de estrellas de puntaje en Karaoke:** En `modules/karaoke.js`, `starStr()` conserva los símbolos `★`/`☆` porque representan la calificación de afinación de 0 a 5 estrellas (0 por debajo de 20%, 1 desde 20%, 2 desde 40%, 3 desde 60%, 4 desde 75% y 5 desde 90%). Son parte funcional del puntaje, no decoración.
- **Avatares de Karaoke sin emoji:** En `drawAvatarBlock()` de `modules/karaoke.js`, si no hay imagen de avatar o falla su carga, se dibuja una silueta de persona en el canvas (cabeza y hombros con `ctx.arc`/`ctx.fill`) usando `#38bdf8` para P1 y `#fb923c` para P2. No usar emojis de respaldo.
- **Excepción `safeAdd` para listeners globales:** `safeAdd` requiere un elemento DOM con `id`. Los listeners sobre `window`/`document` (p. ej. evento `storage`, `pagehide`) son una excepción justificada; deben usar una bandera de guardia para ser idempotentes y documentarse como tal.
- **Diálogos y Notificaciones No Bloqueantes:** Prohibido usar `alert()` o `confirm()` nativos que congelen el hilo principal. Usar `toast(msg, type)` y `confirmDialog(msg, options)`.

## 2. Restricciones de Procesamiento Digital de Señal (DSP) y Audio
- **AudioWorklets:** Los procesadores DSP personalizados (cambio de tono `pitch-shifter-processor.js`, puerta de voz `vocal-gate-processor.js`) corren en hilos de trabajo dedicados (AudioWorkletGlobalScope) registrados a través de `modules/worklets.js`.
- **Manejo de Buffers y Tasa de Muestreo:** Las operaciones de Web Audio API deben respetar la frecuencia de muestreo del contexto de audio (`audioCtx.sampleRate`) y evitar asignaciones de memoria pesadas dentro de los callbacks de renderizado en tiempo real (`process()` / `onaudioprocess`).
- **Monitoreo y Acople:** Eliminado el monitoreo en vivo de micrófono en Karaoke (checkbox "Escucharme mientras canto"). La mayoría de los usuarios no cantan con audífonos, por lo que el monitoreo en vivo se retiró para prevenir realimentación acústica (acople) por altavoces.

### Correciones aplicadas — Auditoría de archivos raíz (31/12/2026)

| Archivo | Corrección |
|---------|------------|
| `index.html` | Removidos emojis de la sidebar (`.nav-icon` vacío con clases `nav-icon-*`), bienvenida, afinador, estudio, biblioteca, karaoke y config. Los 3 cuadrados de parte de tap-sync (`tapPartP1Btn/P2/Duo`) usan `<span class="tap-chip tap-chip-p1|p2|duo">` con color vía CSS. Removidos emojis de botones y títulos. |
| `script.js` | Mojibake de consola (`ðŸ“Œ`, `âš ï¸`, etc.) reemplazado por texto plano entre corchetes. `btn.textContent` del Auto-scroll y mensajes de `toast()` con `âŒ` corregidos a texto plano. |
| `style.css` | Colores hardcodeados de la paleta vieja reemplazados por variables CSS (`#22c55e` → `var(--accent-secondary)`, `#3b82f6` → `var(--accent-secondary)`, `#60a5fa` → `var(--accent-secondary)`, `#2563eb` → `var(--accent-secondary)`). Añadidos estilos `.tap-chip` y `.nav-icon-*::before`. |
| `cloudflare-storage.js` | Emojis de consola (`⚠️`, `❌`, `☁️`, `📊`, `📡`, `⏱️`, `📦`, `🗑️`, `✅`) reemplazados por texto plano entre corchetes. |
| `supabase-config.js` | Emoji `❌` de consola reemplazado por `[Error]`. |
| `modules/estudio.js` | Colores hardcodeados de la paleta vieja reemplazados: `#22c55e` (estado pista cargada, línea 628) → `var(--accent-secondary)`; `#3b82f6` (botón "Seleccionar todos" del modal de conversión, línea 4567) → `#e84393` + texto blanco; `#22c55e` (modo Palabra del selector, línea 4603) → `#e84393`. |
| `modules/mantenimiento-r2.js` | 149 reemplazos de caracteres corruptos y palabras mal escritas: imports rotos (`getLibraryListItemsFromSupabase`, `deleteLibraryItemsFromSupabase`), `toast`, métodos `String` (`toLowerCase`, `lastIndexOf`), atributos DOM (`class`, `dataset`), estilos CSS (`margin-bottom`), variables con `í`/`á` corruptas (`auditoría`, `filas`, `referencias`, `Supabase`), y docstrings/UI (comentarios, mensajes de estado, tarjetas HTML). |
| `modules/karaoke.js` | Rastro de voz extendido de 2.2 s a 4.0 s y de 400 a 800 puntos máximos en `pushPitch()` (líneas 292-293), para que el cantante vea más historial de afinación en el monitor. Colores hardcodeados de `drawLyricsBar()` reemplazados por variables CSS (`--bg-main`, `--accent`, `--accent-secondary`, `--text-muted`) para respetar los 4 temas. |
| `modules/mantenimiento-r2.js` | 149 reemplazos de caracteres corruptos y palabras mal escritas: imports rotos (`getLibraryListItemsFromSupabase`, `deleteLibraryItemsFromSupabase`), `toast`, métodos `String` (`toLowerCase`, `lastIndexOf`), atributos DOM (`class`, `dataset`), estilos CSS (`margin-bottom`), variables con `í`/`á` corruptas (`auditoría`, `filas`, `referencias`, `Supabase`), y docstrings/UI (comentarios, mensajes de estado, tarjetas HTML). |

## 3. Mapa de Versiones de Caché (`?v=`) en Imports Dinámicos e Inclusiones
Todas las referencias locales a módulos (imports estáticos/dinámicos, `new URL(..., import.meta.url)`, `new Worker(...)` y `src`/`href` en `index.html`) deben llevar `?v=N` y usar la **misma versión** para el mismo archivo. `node scripts/check-versions.cjs` (incluido en `npm test`) verifica código y este mapa; `scripts/bump-version.ps1` actualiza imports versionados, pelados y ambos documentos.

- `style.css?v=14`
- `cloudflare-storage.js?v=7`
- `supabase-config.js?v=3`
- `env-config.js?v=1`
- `script.js?v=28`
- `modules/utils.js?v=2`
- `modules/audio-controller.js?v=4`
- `modules/audio-processor-worker.js?v=4`
- `modules/worklets.js?v=7`
- `modules/pitch-shifter-processor.js?v=13`
- `modules/vocal-gate-processor.js?v=6`
- `modules/config.js?v=18`
- `modules/biblioteca.js?v=12`
- `modules/estudio.js?v=22`
- `modules/afinador.js?v=3`
- `modules/cambiar-tono.js?v=13`
- `modules/karaoke.js?v=42`
- `modules/karaoke-timings.js?v=6`
- `modules/karaoke-scoring.js?v=1`
- `modules/mantenimiento-r2.js?v=4`

## 4. Dirección Visual — Rediseño "Escenario/Concierto"

Todo el aspecto de la app sigue la dirección visual **Escenario/Concierto** (negro carbón + oro de foco + magenta de cortina). Está implementada íntegramente en `style.css?v=14` + `index.html`; la lógica de audio y funciones no se toca.

### 4.1 Paleta (variables en `:root`)
- `--bg-main: #0c0a10` (negro carbón), `--bg-sidebar: #110e16`, `--bg-card: rgba(255,255,255,0.045)` (glass).
- `--accent: #f5b942` (oro) con `--accent-hover` y **`--btn-on-accent: #1a1206`** — todo botón con fondo `--accent` debe llevar `color: var(--btn-on-accent)` (contraste AA con texto oscuro).
- `--accent-secondary: #e84393` (magenta de cortina) con sus variantes `-hover`, `-border`, `-shadow`.
- `--danger: #ef476f`, `--input-bg: rgba(0,0,0,0.35)` (inputs "hundidos" en tarjetas glass).
- **Prohibido** reintroducir colores hardcodeados de la paleta vieja (`#3b82f6`, `#60a5fa`, `#2563eb`, `#8b5cf6`, `#6366f1`, `#22c55e` en UI, etc.): usar siempre variables CSS para que los 4 temas funcionen.

### 4.2 Tipografía
- `--font-display: 'Orbitron'` solo para títulos (`h1–h4`, `.tab h1`); `--font-ui: 'Space Grotesk'` para el cuerpo. `body` **no** usa Orbitron global.
- Los títulos de pestaña (`.tab h1`) llevan barra de luz dorada a la izquierda.

### 4.3 Sidebar
- Plano (sin degradados), hover con `translateX`, estado activo con borde dorado e **indicador en degradado oro→magenta** (`.sidebar button.active::before`); en móvil (<768px) el indicador pasa al borde inferior.
- Iconos: `<span class="nav-icon" aria-hidden="true">` **solo con `<span>` interno** (sin `<i>`, sin clases de librerías). Los botones conservan sus ids (`btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke`) porque los referencia el JS.

### 4.4 Componentes
- **Tarjetas:** glassmorphism (`.card`, `.welcome-card`, `.upload-card`) con `backdrop-filter: blur`; en el tema `claro` se reemplazan por fondo sólido blanco.
- **Botones:** genéricos en oro; existe `.btn-danger` (rojo `--danger`) para acciones destructivas — usarlo en vez de dejarlo con el estilo normal.
- **Inputs:** fondo `--input-bg`, focus con anillo dorado (`:focus-visible`).
- Microinteracciones: animación de entrada `tabEntrar` al cambiar de pestaña, scrollbars personalizadas, `prefers-reduced-motion` respetado al final del archivo.

### 4.5 Fondos decorativos por pestaña
- Son **6 mosaicos SVG inline (data-URI)** aplicados sobre `.content` con `.content:has(#<pestaña>.active)` — sin JS, cubren el padding y funcionan en los 4 temas porque el fondo del tema sigue siendo la base.
- Cada pestaña tiene su **propio vocabulario de formas** para que no se repitan entre sí: Afinador (círculos con puntos grises, triángulos, rombos punteados/sólidos, esferas), Estudio (hexágonos, anillos, ecualizador), Biblioteca (arcos, lomos de libros, círculos punteados), Karaoke (estrellas, ondas, barras), Cambiar Tono (faders, medios círculos, triángulos), Config (cruces, cuadrados redondeados, retículas de puntos).
- Regla al agregar una pestaña nueva: crear su bloque `.content:has(#nueva.active)` con formas **distintas** a las existentes y opacidades bajas (0.06–0.22) para no competir con el texto. No reutilizar el mismo motivo en dos pestañas.

### 4.6 Temas alternativos
- Los 4 temas (`oscuro`/`claro`/`neon`/`otono` vía `data-theme`, gestionados en `modules/config.js`) siguen funcionando: cada tema solo **sobreescribe** variables y detalles (sidebar plano, `.card` sólido en claro, etc.). Cualquier cambio visual nuevo debe incluir su variante para `claro` al menos cuando el elemento use transparencias o colores claros sobre fondo oscuro.


