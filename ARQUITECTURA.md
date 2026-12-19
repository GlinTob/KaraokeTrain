# ARQUITECTURA.md — Mapa técnico de KaraokeTrain

> Última actualización: 2026-12-18 (fix de identificadores indefinidos en `drawRegion`; clave de sol en canal propio + línea de disparo al 25 % + rastro alineado con las barras; **loop de preview rAF + recorte lateral de barras**; eliminada la conversión de sesión `convertirLineaAPalabra`; checkbox «Repetir a todos» preselecciona en el modal — §9 #34–36) · 2026-12-17 (refresco completo de índice + fixes de la auditoría de código 2026-12-16; 2.ª actualización 2026-12-17: fixes BUG-A..H y MEJORAS 1–3 de la auditoría de flujo, índice y líneas re-indexadas) · 2026-12-14 (auditoría cruzada: §1, §2.1/2.2, §3.1, §3.4/3.5/3.7/3.10/3.12/3.13, §4.1/4.2, §5.2, §6, §9) · 2026-12-05 (creación inicial).
> Documento vivo mantenido por el skill `mapear-proyecto`. Si el usuario pide actualizar el índice tras agregar funciones/archivos, actualizar solo esa sección.
> Regla de contexto: este archivo existe para **no tener que releer el repo completo**. Si algo cambia en el código, actualizar la sección afectada.

---

## 1. Visión general

| Aspecto | Valor |
|---|---|
| Tipo | Sitio **estático en Vercel**, ES modules puros, **sin build ni tests de código** |
| `package.json` | Stub: `"type": "module"`; único script: `"test": "node scripts/pitch-harness.cjs"` |
| Verificación local | Útil: `node --check <archivo>.js` (los **15 `.js`** de la raíz —sin `cloudflare-worker.js`— + `modules/` pasan `node --check`; módulos de la app re-verificados 2026-12-16) |
| UI | Todo en **español**: UI, comentarios y `console` messages |
| Dominio | App de karaoke a **2 micrófonos** (P1/P2, modo dúo) |
| CSP | `vercel.json` define CSP con hashes `sha256` para inline scripts + `cdn.jsdelivr.net` (Supabase UMD), `worker-src 'self' blob:` |

**Cadena de arranque:**

```
index.html
 ├─ style.css?v=6
 ├─ inline <script> (líneas 12 y 661): define window.__PITCH_WORKLET_URL__ = "/modules/pitch-shifter-processor.js?v=11" (línea 662)
 ├─ cloudflare-storage.js?v=3          (module, línea 664) → window.CloudflareStorage (R2 legacy)
 ├─ supabase.js UMD (CDN jsdelivr, defer, línea 665)
 ├─ supabase-config.js?v=3             (module, línea 666) → window.supabaseApp / window.getSupabaseClient
 ├─ modules/worklets.js?v=5            (module, línea 667) → loader centralizado de AudioWorklets
 └─ script.js?v=17                     (module, línea 668) → router de pestañas + listeners globales
      ├─ nivel de módulo (defer, DOM ya parseado): safeAdd de las líneas 569–639,
      │    carga inicial (641–655) e iniciarAplicacion() → showTab("Config")   [ver §3.1]
      └─ DOMContentLoaded (línea 305) → initSupabaseWithRetry (2.º plano) + listeners hasta la línea 567
```

**Pestañas** (`<section id="…" class="tab">` en `index.html`): `afinador`, `estudio`, `biblioteca`, `karaoke`, `config` (inicial, `active`), `cambiar-tono`. Sidebar: `btnAfinador`, `btnEstudio`, `btnBiblioteca`, `btnCambiarTono`, `btnKaraoke`, `btnConfig`.

---

## 2. Grafo de imports y mapa `?v=`

### 2.1 Rutas versionadas vigentes (cadena `?v=` completa)

| Archivo | `?v=` actual |
|---|---|
| `style.css` | `?v=6` |
| `cloudflare-storage.js` | `?v=3` |
| `supabase-config.js` | `?v=3` |
| `modules/worklets.js` | `?v=5` |
| `script.js` | `?v=17` |
| `modules/pitch-shifter-processor.js` | `?v=11` (vía `window.__PITCH_WORKLET_URL__` en `index.html`) |
| `modules/vocal-gate-processor.js` | **`?v=3`** en `worklets.js` línea 142 (`AGENTS.md` corregido a `?v=3` el 2026-12-14) |
| `modules/audio-processor-worker.js` | `?v=2` (vía `new URL(…, import.meta.url)` en `audio-controller.js`) |
| `modules/config.js` | `?v=9` |
| `modules/biblioteca.js` | `?v=4` |
| `modules/afinador.js` | `?v=1` |
| `modules/cambiar-tono.js` | `?v=6` |
| `modules/karaoke.js` | `?v=18` |

### 2.2 Imports pelados (sin `?v=`) — **uniformes en todo el repo, sin doble instancia**

| Archivo | Importadores | Tipo |
|---|---|---|
| `modules/utils.js` | `script.js`, `config.js`, `biblioteca.js`, `cambiar-tono.js`, `afinador.js`, `estudio.js`, `karaoke.js` | Estático |
| `modules/estudio.js` | `script.js` (20× †, líneas 56–589), `biblioteca.js` (2× †, líneas 1028 y 1090) | **Dinámico (lazy)** |
| `modules/audio-controller.js` | `afinador.js`, `cambiar-tono.js`, `estudio.js`, `karaoke.js` | Estático |

> **Anti doble-instancia**: cada archivo debe importarse con el MISMO `?v=` en todos los importadores. Mezclar `./x.js` con `./x.js?v=N` ejecuta el módulo DOS veces. Verificado 2026-12-17: no hay mezclas — todos los `?v=` son uniformes por archivo.
>
> † = import dinámico (lazy) vía `await import("./modules/estudio.js")` SIN `?v=`. `estudio.js` se importa **siempre dinámicamente** desde `script.js` y `biblioteca.js` (gap documentado uniforme, sin doble instancia). `estudio.js` a su vez importa `karaoke.js?v=18` **estáticamente** (línea 24).
>
> Nota: `audio-controller.js` se importa pelado (uniforme), pero **instancia su Worker con `?v=2` internamente** (línea 5 de `audio-controller.js`: `new URL("./audio-processor-worker.js?v=2", import.meta.url)`). No hay doble instancia porque el Worker se carga vía `new URL()` una sola vez por proceso.

### 2.3 Imports estáticos por archivo

```
script.js            → modules/utils.js
modules/config.js    → modules/utils.js
modules/biblioteca.js→ modules/utils.js            (+ dynamic: ./estudio.js, ./karaoke.js?v=18)
modules/afinador.js  → ./audio-controller.js, ./utils.js, ./config.js?v=9
modules/cambiar-tono.js → ./utils.js, ./biblioteca.js?v=4, ./karaoke.js?v=18, ./worklets.js?v=5, ./audio-controller.js
modules/estudio.js   → ./utils.js, ./biblioteca.js?v=4, ./afinador.js?v=1, ./audio-controller.js, ./karaoke.js?v=18
modules/karaoke.js   → ./utils.js, ./biblioteca.js?v=4, ./audio-controller.js, ./worklets.js?v=5, ./config.js?v=9, ./afinador.js?v=1
modules/audio-controller.js → new URL("./audio-processor-worker.js?v=2", import.meta.url)  [Worker]
modules/worklets.js  → new URL("./vocal-gate-processor.js?v=3", import.meta.url) + window.__PITCH_WORKLET_URL__ [addModule]
```

### 2.4 Imports dinámicos (lazy)

- **`script.js`** (único "enrutador"): `import("./modules/<tab>.js?v=N")` al cambiar de pestaña (`showTab`, `cleanupTab`) y en cada `safeAdd` de botones (listeners con `await import(...)` para descargar solo lo necesario). Tokens anti-carreras: `navSeq`, `tabsIniciados` (Set, init de listeners una sola vez).
- **`biblioteca.js`**: `./estudio.js` (líneas 1028 y 1090 — "ir al estudio" y pre-carga de `segmentarTextoPlano`), `./karaoke.js?v=18` (línea 1326 — `enviarAlMonitorKaraoke`).
- No hay imports dinámicos en `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `afinador.js`, `config.js`.

---

## 3. Índice de funciones por archivo

Firmas reales (grep `^(export )?(async )?function`), ordenadas por línea. `C:` = contexto.

### 3.1 `script.js` (raíz, 657 líneas)

| Línea | Función | C |
|---|---|---|
| 6 | `export const state = { instrumentalUrl, letraLrc, isRecording }` | estado compartido |
| 31 | `async function cleanupTab(tabId, navAhora)` | destruye/pausa al salir de una pestaña (destroyKaraoke/destroyAfinador/destroyCambiarTono/destroyConfig; en estudio pausa solo `#player`/`#selectedVoicePlayer` y conserva `window.activeTapPlayer` pausado para que `reattachTapKeys()` reanude la sesión de taps; en biblioteca pausa previews + `<audio>`). Act. 2026-12-17: ya no quita `src`/`load()` ni pausa todos los `<audio>` (antes cortaba `#karaokeTrack`) |
| 90 | `export async function showTab(tabId)` | router: limpia tab anterior, cambias clases, lazy-import del módulo y su init. Declarada en la línea 90; expuesta como `window.showTab` en la línea 89 |
| 219 | `export async function drawKaraokeMonitor(t, f, f2)` | delega en el render de `karaoke.js` (caché `_karaokeRenderPincel`) |
| 238 | `function leerBienvenidaVista()` | lee `localStorage` (`karaokeTrain_bienvenidaVista`) |
| 249 | `function pintarPasoBienvenida()` | pinta paso actual del tour (5 pasos) |
| 268 | `function mostrarBienvenida()` | abre overlay `welcomeOverlay`; expuesta como `window.mostrarBienvenida` (línea 294) |
| 279 | `function ocultarBienvenida(marcarVista = true)` | cierra overlay (no está expuesta en `window`) |
| 296 | `function iniciarAplicacion()` | log de arranque + bienvenida + `showTab("Config")` |

**Estructura verificada (2026-12-17):** el handler `DOMContentLoaded` (línea 305) **se cierra en la línea 567**; las líneas 569–657 (safeAdd de convertir/auditar karaokes, mics, bienvenida, init inicial y `iniciarAplicacion()`) se ejecutan a **nivel de módulo**. Es intencional desde el fix H1 de `AUDITORIA-FLUJO.md` (verificado: `<script type="module">` es defer, `safeAdd` es idempotente, `initSettings` tiene guarda). El `safeAdd("convertirALineaAPalabraBtn", …)` (restaurado por H1) fue **eliminado el 2026-12-18** junto con `convertirLineaAPalabra()` — la conversión no persistía nada (ver §9 #34); los números de línea de este archivo se desplazaron ~−1 a partir de ese punto. Detalle histórico: `AUDITORIA-FLUJO.md` H1.

### 3.2 `modules/utils.js` (126 líneas)

| Línea | Función | C |
|---|---|---|
| 1 | `export function $(id)` | `getElementById` con alias |
| 9 | `export function safeAdd(id, event, handler)` | registra listener **idempotente** (WeakMap por elemento + clave `evento::handler`) — no duplica |
| 31 | `export function confirmDialog(message, {okText, cancelText, danger})` | Promise<boolean>; overlay propio, foco atrapado, Esc/Enter |
| 105 | `export function toast(msg, type, ms)` | notificación flotante (`info/ok/warn/error`), tope 4 en pantalla |

### 3.3 `modules/config.js` (915 líneas)

Constantes: `AVATAR_CATEGORIES` (línea 37, 74 avatares `assets/avatares/*.png`), `APP_THEMES` (166: oscuro/claro/neon/otono), `KARAOKE_STAGES` (173: 6 escenarios `theme-*` con variables CSS `pv`).

| Línea | Función | C |
|---|---|---|
| 9 | `safeGetItem(key, fallback)` / 12 `safeSetItem(key, value)` | localStorage protegido (try/catch) |
| 132 | `export function showSaveNotification()` | aviso "guardado" |
| 146 | `export function applyAppTheme(theme)` | tema de app (`data-theme`) |
| 156 | `export function saveSetting(key, element)` | persiste ajuste genérico |
| 182 | `syncAppThemeCard(theme)` | marca la card activa de tema |
| 190 | `export function renderAppThemeGrid()` | pinta grid de temas de app |
| 234 | `export function renderKaraokeThemeGrid()` | pinta grid de escenarios de karaoke |
| 270 | `selectKaraokeStage(stageId)` | aplica escenario al monitor |
| 285 | `export function inicializarEscenarioDesdeMemoria()` | restaura escenario (`localStorage`) — llamado al entrar a Karaoke |
| 297 | `export async function initSettings()` | orquesta el tab Config |
| 364 | `storageKeysForUser(user)` / 372 `getUserPrefix(user)` | claves `localStorage` por usuario (P1/P2) |
| 376 | `export function initializeAvatarSelector()` | panel de avatares |
| 401 | `initializeAvatarUserTabs()` | pestañas P1/P2 |
| 448 | `export function switchAvatarCategory(user, categoryKey)` | cambia categoría |
| 455 | `export function renderAvatarGrid(user, categoryKey)` | pinta grid de avatares |
| 553 | `export function selectAvatar(user, character)` | guarda avatar + `notifyAvatarChange` |
| 562 | `loadAvatarFromStorage(user)` / 587 `notifyAvatarChange(user)` | persiste/propaga cambio |
| 598 | `window.getAvatarForUser(user)` | API global leída por `karaoke.js` (devuelve `{avatar, name, userName}` — **no** devuelve `emoji1/emoji2`) |
| 615 | `export async function loadAvailableMics()` | enumera `navigator.mediaDevices` + rellena selects |
| 694 | `export function toggleMic2Visibility()` | muestra/oculta mic 2 |
| 702 | `export function getSelectedMicId(micNumber)` | mic seleccionado (localStorage) |
| 712 | `export function getPentagramTolerance()` | tolerancia pentagrama (dificultad) |
| 725/736 | `getDifficultyLevel()` / `getDifficultyLevelLabel()` | nivel de dificultad |
| 747 | `export function saveMicSelection(micNumber)` | persiste selección |
| 762 | `export async function testMicrophone(micNumber)` | test con medición de nivel (`mic*LevelFill`, `mic*Status`); cierra `AudioContext` huérfano previo (BUG-03, líneas 765–770) |
| 860 | `export function stopMicTest(micNumber, uiFeedback)` | detiene test |
| 903 | `export function destroyConfig()` | limpia listeners del tab |
| 911 | `export function initConfig()` | init del tab |

### 3.4 `modules/biblioteca.js` (1380 líneas)

Estado: `db` (cliente Supabase), `subidaManualEnCurso` (flag anti-doble subida, BUG-H), `librarySearchText`, `libraryCurrentFilter`, `libraryRenderSeq` (anti-carrera de render), `libraryCache`/`libraryCachePromise`/`libraryFetchSeq` (cache completo), `libraryListCache`/`libraryListPromise`/`libraryListFetchSeq` (cache ligero). `LIBRARY_LIST_FIELDS` (20) = columnas ligeras sin lyrics/transcription.

| Línea | Función | C |
|---|---|---|
| 40 | `export function invalidateLibraryCache()` | invalida ambos caches (llamar tras guardar/borrar) |
| 64 | `refreshAudioButtons()` | re-habilita botones de reproducción |
| 82 | `normalizarBusqueda(texto)` | quita acentos para buscar |
| 91 | `export function escapeHTML(text)` | escape de inyección |
| 100 | `export function initBiblioteca()` | listeners del tab (buscador, filtros, subida) |
| 168 | `export async function initSupabase()` | crea cliente vía `window.getSupabaseClient()` (retry lo orquesta `script.js`) |
| 190 | `getAllLibraryItemsFromSupabase()` | todos los ítems (campos pesados) |
| 236/245 | `proyectarItemListaBiblioteca` / `proyectarListaBiblioteca` | recorta a campos ligeros |
| 254 | `getLibraryListItemsFromSupabase()` | lista ligera cacheada (la que usa `renderLibrary`) |
| 297 | `updateLibraryItemsFromSupabase(id, changes)` | UPDATE |
| 324 | `insertLibraryItemInSupabase(payload)` | INSERT |
| 351 | `tieneAudioCompartidoEnBiblioteca(id, item)` | detecta audio duplicado/compartido |
| 381 | `deleteLibraryItemsFromSupabase(id)` | DELETE (y archivo en R2 si aplica) |
| 431 | `filtrarItemsPorTipo(items, type)` | filtro por tipo |
| 444 | `getLibraryItemsByTypeFromSupabase(type)` | items por tipo (cacheado) |
| 480 | `getLibraryItemsByIdFromSupabase(id)` | ítem por id (con lyrics) |
| 509 | `saveLibraryItemToSupabase({name,type,blob,transcription,metadata})` | subida a Supabase (+R2); **BUG-B:** lanza `Error` si falta `window.CloudflareStorage` (contrato fila-o-excepción) |
| 586 | `export async function saveToLibrary(blob, options)` | fachada de guardado usada por karaoke/estudio/cambiar-tono; **BUG-B:** valida `result`/`result.ok !== false` antes de reportar éxito |
| 624 | `export async function renderLibrary(filter)` | pinta la lista (con `libraryRenderSeq` anti-carrera) |
| 808 | `export function asignarEventosBiblioteca(filter)` | listeners de ítems renderizados |
| 825 | `deleteLibraryItem(id, currentFilter)` | borra + re-render |
| 841 | `playLibraryItem(item)` | preview `<audio>` |
| 899 | `export function pauseLibraryPreviews()` | pausa previews del módulo (llamada por `cleanupTab`) |
| 908 | `pauseLibraryAudio()` / 921 `stopLibraryAudio()` | pausa/stop del `<audio>` de preview |
| 940 | `downloadLibraryItem(item)` | descarga |
| 960 | `saveManualFileToLibrary()` | subida manual desde el form; **BUG-H:** `subidaManualEnCurso` + `saveBtn.disabled` antes del primer `await`, import de `estudio.js` dentro del `try`, "Limpiar" oculto durante la subida |
| 1143 | `validateFilesForUpload(files, type)` | valida tipos/tamaño |
| 1193 | `handleFileSelection(e)` | cambio de `input[type=file]` |
| 1247 | `addFileToUploadList` / 1265 `updateFileStatus` | UI de cola de subida |
| 1280 | `setBarraIndeterminada(activa)` / 1285 `updateUploadProgress` | barra de progreso |
| 1295 | `showStatus(message, type)` | mensaje de estado |
| 1316 | `enviarAlMonitorKaraoke(karaokeItem)` | envía ítem al monitor (lazy-importa `karaoke.js?v=18`) |
| 1344 | `clearUploadSelection()` | limpia selección de subida; **BUG-H:** no toca la UI si `subidaManualEnCurso` |

### 3.5 `modules/estudio.js` (4647 líneas — el más grande)

**Estado de Tap-Sync:** `tapSyncLines` (45), `tapSyncTimestamps`, `tapSyncModeType` (`"linea"`/`"palabra"`), `tapSyncSource` (60), `tapSyncSession` (52); `TapSyncManager` (clase, línea 70) + instancia `tapSyncManager` (335), expuesta en `window` (3469). Persistencia en **localStorage** (`TAP_STORAGE_KEY`, línea 63): `persistirTapSync` (340) y `limpiarTapSyncSessionStorage` (363). **H22:** `restaurarTapSyncDesdeSession()` fue eliminado (la restauración real vive en `startTapSync`). **Fix H26 (2026-12-14):** `recordTap()` → `syncToLegacy()`, `saveToStorage()` sin `syncFromLegacy()`, `finish()` → `syncToLegacy()`.

| Línea | Función | C |
|---|---|---|
| 340 | `persistirTapSync()` | guarda estado del tap-sync en localStorage vía Manager |
| 363 | `limpiarTapSyncSessionStorage()` | limpia estado + storage; suelta `window.activeTapPlayer` (N7) |
| 384 | `export function deshacerUltimoTap()` | deshace último tap |
| 416 | `export function editarTiempoPalabraTap(indexPalabra, nuevoStart)` | edita tiempo manual |
| 446 | `export function refreshStudioChecklist()` | checklist pista/voz/letra |
| 461 | `export async function refreshStudioSelectors()` | repobla los 3 selects (tras cambios en Biblioteca) |
| 475 | `export function initEstudio()` | listeners del tab (init una sola vez) |
| 490 | `buildWordTimingFromSegment(seg)` / 506 `splitSegmentsIntoKaraokeLines` | convierte segmentos ↔ líneas |
| 528 | `getMediaErrorDesc(code)` | traduce errores de `<video/audio>` |
| 537 | `export async function loadTrackOptionsInStudio()` | llena select de pistas |
| 562 | `export async function loadSelectedTrackFromLibraryStudio()` | carga pista elegida en `<audio id="player">` |
| 663 | `export async function loadVoiceOptionsInStudio()` / 698 `loadSelectedVoiceFromLibrary()` | select + carga de voz |
| 772 | `export async function loadTextOptionsInStudio()` / 820 `loadSelectedTextFromLibrary()` | select + carga de letra |
| 923 | `export async function applyCorrectedLyrics()` | aplica letra corregida al karaoke |
| 985 | `export function segmentarTextoPlano(texto)` | segmenta texto plano en líneas |
| 1021–1483 | pipeline de análisis de pitch: `isFiniteMidi` (1021), `estimateWordWindowsFromLine` (1025), `decodeAudioBlobToMono` (1062), `getMedianMidi` (1110), `fillMissingMidis` (1119), `frameRms` (1188), `framePeak` (1200), `boostQuietFrame` (1211), `pickWordPitchFrames` (1227), `combineWordMidis` (1263), `detectWordMidi` (1277), `findLineVoicedSpan` (1308), `retimeWordsToSpan` (1357), `retimeLinesToVoicedSpan` (1396), `analyzePitchForTimedWords` (1441) | detección de MIDI por palabra (usa `audio-controller`) |
| 1485 | `groupWordsToKaraokeSegments(words)` | agrupa palabras en segmentos de karaoke (recorta `end` a 2 s, B12) |
| 1587 | `validarYCorregirTiempos(words, tolerancia)` | corrige tiempos solapados; **BUG-F:** el paso 7 limita `end` por `nextStart` |
| 1781 | `let reprocesandoKaraokes = false` | **MEJORA-3:** candado compartido de operaciones masivas |
| 1783–1997 | utilidades de matching: `normalizarNombreCancion` (1783), `quitarSufijoStem` (1818), `puntuarVozParaKaraoke` (1842), `metadataObjeto` (1873), `mismoArchivoFuente` (1885), `nombreKaraokeCoincide` (1892), `esKaraokeDerivado` (1899), `encontrarVozParaKaraoke` (1956), `lyricsComoArray` (1986) | empareja karaoke ↔ pista ↔ voz |
| 1916 | `export function buscarKaraokeExistenteParaPista(allItems, {sourceTrackId, pista, name})` | evita duplicados al procesar |
| 1999 | `flattenKaraokeWords(lyrics)` | aplana lyrics anidados |
| 2111 | `descargarBackupKaraokes(karaokes)` / 2149 `descargarBackupKaraokesExistentes()` | backup JSON |
| 2169 | `setReprocessStatus(text)` | estado de reproceso |
| 2174 | `export async function reprocesarKaraokesExistentes()` | reproceso masivo (candado `reprocesandoKaraokes`; limpieza de nombre corregida BUG-G en 2342) |
| 2396 | `export async function restaurarBackupKaraokes(file)` | restaura backup (candado compartido, MEJORA-3) |
| 2476 | `export async function startTapSync()` | inicia sesión de taps (carga letra, teclado); **BUG-D:** conserva líneas/modo/fuente/sesión tras `clearStorage()` |
| 2730 | `restoreTapSyncButtons()` | restaura botones |
| 2736 | `export function handleTapSyncKeypress(e)` | teclado de taps (se registra/remueve con `capture:true`) |
| 2791 | `export function cancelTapSync()` / 2818 `resumeTapSync()` / 2848 `reattachTapKeys()` | control de sesión |
| 2868 | `export function setCurrentTapPart(part)` | P1/P2/DUO (sincroniza Manager + storage, N1) |
| 2881 | `updateTapPartButtonsUI()` | UI de partes |
| 2890 | `export function recordTap()` | registra un tap (persiste en localStorage vía Manager) |
| 2937 | `updateTapSyncDisplay()` | progreso visual |
| 2965 | `export function toggleAutoScrollEstudio()` | toggle ON/OFF (retorna estado; lo consulta `script.js` — FIX #6) |
| 2980 | `setBotonesAplicarTaps(trabajando)` | bloqueo de botones |
| 2996 | `export async function finishTapSync()` | aplica taps → lyrics con tiempos + `renderKaraokeLyrics(karaokeSegments)` tras guardar (M1) |
| 3347 | `export function obtenerEstadoTap()` | estado `{index, lineas, timestamps, parts, modo, activo}` para edición externa |
| 3372/3408 | `validateStateLegacy()` / `finishLegacy()` | caminos legacy |
| 3477 | `export async function autoLoadSelectedInEstudio(type, id)` | auto-carga desde otras vistas |
| 3510 | `hasOptionValue(select, id)` | helper de options |
| 3522 | `export async function convertirKaraokesLineaAPalabraExistentes(repetirTodos = false)` | convierte karaokes existentes de línea a palabra con checkbox `convertirKaraokesRepetirTodos` (candado compartido, MEJORA-3) |
| ~~3967~~ | ~~`export async function convertirLineaAPalabra()`~~ | **ELIMINADA (2026-12-18)**: la conversión de sesión no persistía nada; solo existe la masiva (§9 #34). Los números de línea siguientes en este índice se desplazan ~−246. |
| 4215 | `export async function auditarYCorregirKaraokesExistentes()` | auditoría y corrección masiva de karaokes guardados (B2, M1, A4 aplicados; candado compartido, MEJORA-3) |
| 4448 | `async function seleccionarKaraokesParaConvertir(karaokes, repetirTodos = false)` | selección/confirmación de karaokes a convertir (usada por auditoría y conversión masiva). 2026-12-18 (A7): con `repetirTodos` **preselecciona todos** |

### 3.6 `modules/karaoke.js` (3108 líneas)

**Estado** (líneas 13–91): segmentos/letras, historiales de pitch (`pitchHistory*`, `smoothedPitch*`), streams (`karaokeStream`, `karaokeStream2`), recorders (`karaokeMediaRecorder`, `karaokeMediaRecorder2`), blobs (`karaokeRecordedBlob*`), promesa `karaokeBlobReadyPromise` (FIX #24: espera el `onstop`), score (`scoreData`), modo dúo (`karaokeDuoSplitMode`, `karaokeDuoP2Active`, `karaokeDuoCombined`), sesiones anti-carrera (`karaokeStartSession`, `karaokeLoopSession`), `window.karaokeMediaRecorder` (91).

| Línea | Función | C |
|---|---|---|
| 37 | `resetBlobReadyPromise()` | nueva promesa de blob |
| 93 | `export function toggleKaraokeDuoSplitMode()` | alterna modo dúo |
| 118–725 | render del monitor: `obtenerPaleta` (118), `drawKaraokeMonitor` (136 — `smoothPitch()` devuelve `-1` sin pitch, BUG-E/H17), loop de preview `startKaraokePreviewLoop`/`stopKaraokePreviewLoop`/`refreshKaraokePreviewOnce` (195–250, **nuevo 2026-12-18**: repinta cada rAF fuera de grabación), `drawRegion` (252 — clave de sol en canal propio, línea de disparo al 25 %, rastro con la escala de las barras, recorte lateral en vez de descarte), `getAvatarForUser` (507), `drawAvatarBlock` (521), `getActiveSegmentIndex` (620), `drawLyricsBar` (642), `quickRms` (690), `setBarWidth` (701), `updateDuoLevels` (721) | canvas por frame |
| 727–828 | utilidades: `escHtml` (727), `targetMidiAt` (731), `accumulateScore` (768), `starStr` (781), `summarizeScore` (786), `renderScoreboard` (804) | puntuación |
| 829/835 | `buildMicConstraints(micId)` / `requestMicStream(micId)` | `getUserMedia` con manejo de errores |
| 859 | `export function rmsOfAudioBuffer(buffer)` | RMS global |
| 870 | `export function singingRmsOfBuffer(buffer)` | **RMS p90** por ventanas 100 ms (ignora silencios) |
| 897 | `export function computeVoiceNormGain(buffer)` | ganancia ESTÁTICA → `VOICE_WORK_RMS` (0.06), tope ×16 |
| 903 / 918 | `peakOfBuffer` / `applyStaticGain` | pico / ganancia fija in-place |
| 929 | `combineDuoVoiceBlobs(blob1, blob2)` | mezcla WAVs P1+P2 con balance (+12 dB al más bajito) |
| 1030 | `revokePreviewUrl()` | revoca objectURL |
| 1042 | `buildVoiceCleanupChain(ctx, sourceNode)` | **EQ anti-tubo**: highpass 90 Hz (Q 0.707) → peaking 280 Hz −3.5 dB → peaking 3500 Hz +2 dB |
| 1066 | `renderVoicePreview(ctx, decoded, withGate)` | render de preview (norm + EQ + gate + 0.55) |
| 1094 | `applyVoiceCleanupToBlob(blob)` | aplica cadena de limpieza a blob (gate en contexto propio) |
| 1138 / 1171 | `publishVoicePreview(blob, enableMix)` / `discardKaraokeVoicePreview()` | preview en DOM; **MEJORA-1:** `publishVoicePreview()` sale si `!blob` y habilita "Mezclar" solo tras la comprobación de secuencia |
| 1192–1371 | `duoStatus` (1192), `clearFinalizeWatchdog` (1198), `closeKaraokeCaptureCtx` (1208 — **MEJORA-2:** solo anula referencias si el ctx cerrado sigue vigente), `tryFinalizeDuoVoice` (1225 — **BUG-A:** captura sesión/blobs y revalida tras `combineDuoVoiceBlobs()` y en `catch`), `scheduleFinalizeWatchdog` (1282), `logStreamInfo` (1350), `setKaraokeStartEnabled` (1361), `abortKaraokeStartError` (1366) | control de sesión dúo |
| 1372 | `export async function startKaraokeRecording()` | **orquesta la grabación**: limpia sesiones anteriores, detiene el preview rAF, priming de pista (mute→play→pause→0), `getUserMedia` por mic, MediaRecorders, rAF `loop` |
| 1840/1851 | `programarLoop(sesion)` / `loop(sesion)` | bucle por frame: pitch (autocorr vía analyser) + render + score |
| 1979 | `releaseKaraokeCaptureStreams()` | `track.stop()` + cierra ctx de captura |
| 1990 | `export function stopKaraokeRecording()` | para recorders, publica blob vía promesa |
| 2101 | `clearMixResult()` | limpia resultado de mezcla |
| 2110 | `export function destroyKaraoke()` | **destrucción total del tab** (llamada por `cleanupTab`; también detiene el preview rAF) |
| 2140 | `export async function restartKaraokeRecording()` | reinicia toma |
| 2175 | `export function syncKaraokeMonitor(currentTime)` | sincroniza monitor con la pista (`window.syncKaraokeMonitor`) |
| 2182–2563 | normalización de letras: `normalizeKaraokeSegments` (2182), `groupWordsByLineIntoSegments` (2288), `groupFlatWordsIntoSegments` (2348), `createSegmentFromWords` (2425), `ensureTextLineTimings` (2460) | segmentos → tiempo |
| 2564/2570 | `cargarLetrasEnMonitor()` / `export async function loadKaraokeSong(id)` | carga canción (pista + letras + select) |
| 2688 | `loadTrackOptionsInKaraoke()` | llena select de pistas karaoke |
| **2715** | **`export async function mixKaraoke()`** | **mezcla offline** — ver §5 |
| 3022 | `limpiarVariablesMonitor()` | reset de variables |
| 3049/3078 | `renderKaraokeLyrics(segments)` / `updateKaraokeHighlight(currentTime)` | pinta/resalta letras (expuestos en `window`) |
| | **Fix dibujo B1–B6 / M2–M6 (2026-12-14):** `ensureTextLineTimings` guarda temprana contra `duration` no válida; `groupFlatWordsIntoSegments` `hasRealStart` robusto (`w.start > 0`); `getActiveSegmentIndex` límites excluyentes (`currentTime < en`); `drawRegion` baseline dinámica del texto (`y + Math.min(h/2+2, pHeight/2-2)`); removida llamada prematura a `ensureTextLineTimings` en `loadKaraokeSong` antes de `loadedmetadata`. |
| | **Nota (2026-12-18):** índice re-indexado completo tras los fixes de dibujo, el loop de preview rAF y el recorte lateral de barras (`karaoke.js` = 3108 líneas). |

### 3.7 `modules/afinador.js` (1289 líneas)

| Línea | Función | C |
|---|---|---|
| 46–105 | `resetHPF`, `aplicarPasoAlto(buffer, sampleRate, corteHz)`, `resetSustain`, `getSfxCtx`, `stopGuideTone` | audio de guía + filtro paso alto (HPF_CUTOFF_HZ) |
| 117 | `export async function playGuideTone(freq, seconds)` | tono guía |
| 163 | `export async function playCheckSound()` | sonido de acierto |
| 204–236 | `getTargetNoteLabel`, `setGuideMessage`, `cancelGuideFlow`, `repeatGuideSound` | UI de guía |
| 285 | `frequencyToCentsOff(freq, targetFreq)` | desvío en cents |
| 289/302/308/317 | `export noteToFrequency`, `export frequencyToMidi`, `export midiToNoteName`, `export frequencyToNoteName` | **utilidades musicales re-exportadas a estudio.js** |
| 872 | `export async function toggleRecording()` | inicia/detiene el afinador (botón `recordBtn`); **BUG-C:** al iniciar detiene también el tono guía ya activo (`activeGuide` → `stopGuideTone()`) |
| 927–1093 | `resetAfinadorUI` (927), `startAfinador` (948), `onTargetNoteChanged` (1048), `bindAfinadorSelectors` (1055), `export initAfinadorUI` (1068), `export destroyAfinador` (1072), `stopAfinador` (1093) | ciclo de vida del tab |
| 1132 | `async function runPitchDetectionLoop(pitchBuffer, session)` | bucle de detección + dibujo de aguja |

### 3.8 `modules/cambiar-tono.js` (732 líneas)

| Línea | Función | C |
|---|---|---|
| 11/26 | `export initCambiarTono` / `export destroyCambiarTono` | ciclo de vida del tab |
| 86/99/103 | `getNetSemitones()`, `getPitchRatio()`, `onPitchSelectsChange()` | semitonos → ratio |
| 124 | `export async function loadPitchKaraokeOptions()` | llena select de karaokes |
| 162 | `export async function loadSelectedPitchKaraoke()` | carga karaoke elegido |
| 294 | `audioWorkletNoSoportado()` | aviso sin AudioWorklet |
| 304 | `export async function playPitchShifted()` | reproducción **en vivo** con `pitch-shifter-processor` |
| 391 | `export function stopPitchShifted()` | detiene + limpia nodos |
| 423 | `export function audioBufferToWavBlob(buffer)` | WAV encoder |
| 475 | `export async function savePitchShiftedToLibrary()` | guarda resultado |
| 595 | `export async function sendPitchShiftedToKaraokeMonitor()` | envía al monitor karaoke |
| 638 | `export async function renderPitchShiftOffline(audioBuffer, semitones, onProgress)` | **render offline** del shift (para guardar) |
| 717 | `trimAudioBufferFront(buffer, skip)` | recorte de silencio inicial |

### 3.9 `modules/audio-controller.js` (443 líneas)

Router con **dos Workers dedicados** (`audio-processor-worker.js?v=2`) y creación perezosa: canal **realtime** (`detectPitch`) y canal **offline** (`mix`, `encodeWav`, `applyGain`, `lowPassFilter`, `detectSilence`, `normalize`, `processChunks`). Cada `AudioProcessorController` mantiene su propio `pendingRequests`, timeout (`execute(command, data, transferables, timeoutMs=60000)`), `rejectAllPending(error)` (58) y `terminate()` (261). Si un canal muere (`onerror` o doble timeout), el router recrea solo ese canal; `terminate()` / `destroyAudioController()` cierran ambos. **BUG-01 / MEJORA-1 aplicado (2026-12-17)**: la API pública (`getAudioController()`, métodos y clase `AudioProcessorController`) no cambia y los consumidores no se tocaron. Detalle: `AUDITORIA-CODIGO-2026-12-16.md` BUG-01 / MEJORA-1.

| Línea | Método/Fun. | C |
|---|---|---|
| 4 | `export class AudioProcessorController` | wrapper RPC de UN Worker (canal) |
| 277 | `const REALTIME_COMMANDS = new Set(["detectPitch"])` | comandos que van al canal realtime |
| 279 | `class AudioControllerRouter` | router interno: `_channel("realtime"\|"offline")`, `execute`, métodos espejo, `rejectAllPending`, `terminate` |
| 355 | `export function getAudioController()` | singleton del router (no se destruye en flujos normales — FIX #17) |
| 362 | `export function destroyAudioController()` | cierre de ambos canales (uso excepcional) |
| 373 | `export function interleave(inputL, inputR)` | intercalado para WAV |
| 390 | `export function exportStereoWav(audioBuffer)` | WAV en el hilo principal |
| — | métodos: `mixAudio`, `detectPitch`, `encodeWavToBlob`, `applyGain`, `applyLowPassFilter`, `detectSilence`, `normalizeAudio`, `processInChunks` | delegados al canal realtime u offline |

### 3.10 `modules/audio-processor-worker.js` (478 líneas)

`class AudioProcessor` (8, Worker): `mixAudioBuffers(buffers, gains)` (19), `detectPitch(buffer, sampleRate)` (74 — autocorrelación), `processAudioInChunks` (217), `applyGain` (236), `applyLowPassFilter` (252), `detectSilence` (283), `normalizeAudio` (298), `encodeWav(channels, sampleRate, nChannels)` (328).

### 3.11 `modules/worklets.js` (163 líneas) — loader centralizado

| Línea | Función | C |
|---|---|---|
| 50 | `resolveWorkletUrl(globalKey, relativePath)` | prioriza `window.__PITCH_WORKLET_URL__` |
| 71 | `addModuleOnce(audioContext, url, processorName, timeoutMs = 15000)` | `addModule` **idempotente** por (ctx, url) vía WeakMap + timeout configurable + tolerancia a "name already used" |
| 127 | `export async function loadPitchShifterProcessor(ctx)` | pitch-shifter (`?v=11`) |
| 141 | `export async function loadVocalGateProcessor(ctx, timeoutMs = 15000)` | vocal-gate (`?v=3`); `timeoutMs` parametrizable (karaoke.js pasa 4000 para la vista previa interactiva) |
| 153 | `export function createVocalGateNode(ctx, channels)` | `AudioWorkletNode` del gate |

### 3.12 Worklets (corren en hilo de audio)

- **`pitch-shifter-processor.js`** (344 líneas): port de olvb/**phaze** (Unlicense) — phase vocoder Laroche-Dolson *region-shift*. Const: `BLOCK_SIZE=2048`, `HOP_SIZE=128`, `NB_OVERLAPS=16`, `BOOST=2.0`. Clases: `genHannWindow(length)` (25), `FFTImpl` (33), `PitchShifterProcessor extends AudioWorkletProcessor` (86). Param: `pitchRatio`; passthrough si `|ratio−1| < 0.0001`. FFT forward con signo **+1** (convención de fft.js). **BUG-07 (2026-12-16):** estado `lastRatio` (118) y en `process()` si `|ratio−lastRatio| > 0.0001` se resetea `timeCursor = 0` (líneas 280–284) para evitar transitorio de fase al cambiar semitonos en vivo.
- **`vocal-gate-processor.js`** (139 líneas): `class VocalGateProcessor` (40). Constantes: `UMBRAL_DB=-32`, `PISO_DB=-18`, `RATIO=2.5`, `ATTACK_S=0.01`, `RELEASE_S=0.25`, `HOLD_S=0.12`, `G_ATTACK_S=0.02`, `G_RELEASE_S=0.25`. Expansor por RMS con ganancia suavizada; fallback sin gate en `mixKaraoke` si `addModule` falla. **BUG-02 (2026-12-16):** `blockSize = (output[0] && output[0].length) ? output[0].length : 128` (línea 73) evita coeficiente de envolvente 0 y gate congelado al final de un `OfflineAudioContext`.

### 3.13 Infra / raíz

| Archivo | Funciones |
|---|---|
| `supabase-config.js` (66 l.) | `getEnv(key, fallback)` (8), `getSupabaseConfig()` (28), `getSupabaseClient()` (42); `supabaseApp` = Proxy perezoso (55); expone `window.supabaseApp`, `window.getSupabaseClient` |
| `cloudflare-storage.js` (~330 l.) | `getCloudflareConfig()` (1), `formatBytes` (38), `readResponseSafely` (45), `uploadFileToCloudflare` (67), `saveLibraryItemToCloudflare` (155), `deleteFileFromCloudflare` (289); expone `window.CloudflareStorage` (327) |
| `cloudflare-worker.js` (~230 l., **infra aparte**) | `handleUpload` (48), `handleDelete` (132), `handleGetFile` (145), `sanitizeFileName` (215), `jsonResponse` (225), `export default` (12). Se ignora salvo tareas de archivos |
| `scripts/pitch-harness.cjs` | harness `npm.cmd test`: stub de `AudioWorkletProcessor`, mide pitch/ripple/NaN/latencia |

---

## 4. Mapa DOM

### 4.1 Pestañas y secciones

`index.html` define **6** `<section class="tab">`: `afinador` (88), `estudio` (161), `biblioteca` (328), `karaoke` (393), `config` (473, inicial), `cambiar-tono` (591); más el overlay `welcomeOverlay` (tour de 5 pasos `data-paso="0..4"`, no es `.tab`).

### 4.2 IDs por pestaña (de los ~147 del HTML; los más usados)

- **Global/sidebar:** `btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke`, `toastBox` (creado por `toast()`).
- **Bienvenida:** `welcomeOverlay`, `welcomeContador`, `welcomePrevBtn`, `welcomeOmitirBtn`, `welcomeNextBtn`, `welcomeStartBtn`, `verBienvenidaBtn`.
- **Afinador:** `agujaCanvas`, `targetNote`, `currentNoteDisplay`, `centsDisplay`, `guideText`, `repeatGuideBtn`, `recordBtn`, `afinadorDifficulty`.
- **Estudio:** `studioChecklistCard` (`checkPista/checkVoz/checkLetra`), `studioTrackSelect`, `loadStudioTrackBtn`, `player`, `studioStatus`, `voiceLibrarySelect`, `loadSelectedVoiceBtn`, `selectedVoicePlayer/Status`, `textLibrarySelect`, `loadSelectedTextBtn`, `selectedTextContainer/Status`, `lyricsText`, `applyCorrectedLyricsBtn`, bloque Tap-Sync completo: `tapSyncSection`, `toggleAutoScrollBtn`, `tapSyncMethodSelect`, `tapSyncSourceSelect`, `tapSyncStatus`, `startTapSyncBtn`, `cancelTapSyncBtn`, `tapSyncActive`, `tapPartP1Btn`/`P2`/`Duo` (+`data-testid` `tap-part-*`), `tapCurrentLine`, `tapProgress`, `tapBeatBtn`, `tapSyncEditPanel` (fuera de `tapSyncActive`), `editarIndiceInput`, `editarTiempoInput`, `aplicarEditarTiempoBtn`, `deshacerTapBtn`, `tapSyncResult`, `applyTapSyncBtn`, `redoTapSyncBtn`, `resetTapSyncBtn`, `convertirKaraokesLineaAPalabraBtn`, `convertirKaraokesStats`, `convertirKaraokesRepetirTodos` (checkbox «Repetir proceso a todos los karaokes»), `auditarKaraokesExistentesBtn`, `auditarKaraokesStats`.
- **Biblioteca:** `librarySearchInput`, `clearLibrarySearchBtn`, `selectLibraryFileBtn`, `libraryFileInput`, `libraryFileChosenText`, `libraryFileType`, `uploadProgressContainer/Bar/Text`, `uploadFilesList`, `uploadOptions`, `saveLibraryFileBtn`, `clearUploadBtn`, `uploadStatus`, `libraryCount`, `libraryList`, `bibliotecaStats`.
- **Karaoke:** `karaokeTrackSelect`, `karaokeDuoSplitToggleBtn` (+`data-testid`), `karaokeStartBtn`, `karaokeStopBtn`, `karaokeRestartBtn`, `karaokeCanvas`, `karaokeStatus`, `karaokeScore`, `karaokeMonitorChk`, `karaokeMonitorVol`, `karaokeTrack` (`<audio>`), `karaokeSoloMicIndicator`, `karaokeMic1Level`, `karaokeDuoIndicator`, `karaokeDuoMic1Level/2`, `karaokeVoicePlayer`, `karaokeMixBtn`, `karaokeMixResult`. (El teleprompter de letras **no tiene contenedor DOM**: se dibuja en el canvas vía `drawLyricsBar`.)
- **Config:** `verBienvenidaBtn`, `avatarUserPanelP1/P2`, `avatarCategoryTabsP1/P2`, `avatarGridP1/P2`, `micCount`, `refreshMicsBtn`, `mic1Select`, `mic1LevelFill`, `mic1Status`, `testMic1Btn`, `stopMic1TestBtn`, `mic2Group`, `mic2Select`, `mic2LevelFill`, `mic2Status`, `testMic2Btn`, `stopMic2TestBtn`, `themeGrid`, `karaokeThemeGrid`.
- **Cambiar tono:** `pitchKaraokeSelect`, `loadPitchKaraokeBtn`, `pitchLoadStatus`, `pitchSemitones`, `pitchCurrentDisplay`, `pitchPlayBtn`, `pitchStopBtn`, `pitchPlayStatus`, `pitchSaveName`, `pitchSaveBtn`, `pitchSendToKaraokeBtn`, `pitchSaveStatus`.
- **Dinámicos:** `saveMixToLibBtn` (creado en `mixKaraoke`), `file-<i>-<nombre>` (cola de subida), `confirm-*` (diálogos).

### 4.3 Globales `window.*` (acoplamiento entre módulos)

| Global | Origen | Consumidor |
|---|---|---|
| `window.__PITCH_WORKLET_URL__` | `index.html` | `worklets.js` |
| `window.showTab` | `script.js:89` | HTML/otros |
| `window.mostrarBienvenida` | `script.js:294` | botón Config |
| `window.supabaseReady` | `script.js` | estado de conexión |
| `window.supabaseApp` / `getSupabaseClient` | `supabase-config.js` | `biblioteca.js`, `cloudflare-storage.js` |
| `window.CloudflareStorage` | `cloudflare-storage.js` | storage R2 legacy |
| `window.getAvatarForUser` | `config.js:598` | `karaoke.js` (con caché local) |
| `window.karaokeMediaRecorder` | `karaoke.js:91` | `script.js` (evita pintar durante grabación) |
| `window.syncKaraokeMonitor` / `updateKaraokeHighlight` / `renderKaraokeLyrics` / `cargarLetrasEnMonitor` | `karaoke.js:2923/2974/2958/2456` | `script.js` (timeupdate), `estudio.js` |
| `window.tapSyncManager` / `segmentarTextoPlano` | `estudio.js:3469/3468` | debug/externo |
| `window.activeTapPlayer` | `estudio.js:2670` | preview de taps |

---

## 5. Flujos de datos de audio

### 5.1 Grabación karaoke (en vivo)

```
click "Iniciar" → startKaraokeRecording()  [karaoke.js:1267]
 1. `karaokeStartInFlight` guard + `++karaokeStartSession / ++karaokeLoopSession`  (mata rAF anterior, cierra ctx previo; bloquea arranques concurrentes Iniciar/Reiniciar)
 2. Priming de la pista (FIX K1): volume=0 → play() → pause() → currentTime=0 → volume=0.5
 3. getUserMedia por mic (requestMicStream con buildMicConstraints(getSelectedMicId(n)))
 4. MediaRecorder(s): P1 (+P2 si dúo) → chunks; window.karaokeMediaRecorder expuesto
 5. rAF loop(sesion): pitch por analyser → drawKaraokeMonitor + accumulateScore
 6. stop → onstop publica karaokeRecordedBlob vía karaokeBlobReadyPromise (FIX #24)
    · Dúo: combineDuoVoiceBlobs → publishVoicePreview (limpieza + preview)
Destrucción: releaseKaraokeCaptureStreams() (1871: track.stop + close), destroyKaraoke() (2002) al salir del tab
```

### 5.2 Mezcla offline (`mixKaraoke`, karaoke.js:2604)

Ver cadena completa en `AGENTS.md` § Módulos clave → `karaoke.js` `mixKaraoke` (voz: norm → EQ → gate → compressor → gain 0.55; pista: trackGain adaptativo sin compresor; máster: norm -1 dBFS).

### 5.3 Cambiar tono

- **En vivo**: `playPitchShifted()` → `loadPitchShifterProcessor(ctx)` (worklet `?v=11`) → `AudioWorkletNode` con `pitchRatio = 2^(semitonos/12)`. Al cambiar `pitchRatio`, el worklet resetea `timeCursor` (BUG-07, 2026-12-16) para evitar click de fase.
- **Offline**: `renderPitchShiftOffline()` → mismo worklet en `OfflineAudioContext` → WAV → biblioteca.

### 5.4 Afinador

`toggleRecording()` (afinador.js:872) → `getUserMedia` → analyser → `runPitchDetectionLoop` (1132, autocorr) → aguja/`centsDisplay` + `playGuideTone`.

### 5.5 Estudio (análisis de letra)

Carga pista/voz/letra → `analyzePitchForTimedWords` (detectWordMidi por palabra vía `audio-controller` Worker) → `validarYCorregirTiempos` → Tap-Sync (manual/automático) → `finishTapSync` → lyrics con tiempos → `saveToLibrary`/Supabase.

### 5.6 Cadena de datos Supabase

`script.js` (retry 8×) → `biblioteca.initSupabase()` → `window.getSupabaseClient()` (Proxy perezoso de `supabase-config.js`) → todo I/O de biblioteca pasa por `biblioteca.js` (única puerta). **Pendiente**: proxy `/api/db/*` en Vercel para el warning CORS de `Authorization` (opción elegida, no implementada).

---

## 6. Infraestructura y deploy

- **Vercel**: repo público `GlinTob/KaraokeTrain` → Vercel. **El usuario sube los cambios él mismo** (no hay git/gh local ni credenciales). No commitear/pushear salvo petición explícita.
- **CSP** (`vercel.json`): `script-src` incluye 2 hashes `sha256` (los inline scripts de `index.html`) + `cdn.jsdelivr.net`; `connect-src` permite `*.supabase.co`, `*.workers.dev`, `*.r2.dev`, Google Fonts; `worker-src 'self' blob:`; `Permissions-Policy: microphone=(self)`.
- **Supabase**: `@supabase/supabase-js@2.44.4` UMD por CDN con `integrity` + `crossorigin`. Claves vía `.env` en build (no en repo).
- **Cloudflare**: `cloudflare-worker.js` + `wrangler.toml` = storage R2 legacy (infra aparte). `cloudflare-storage.js` es el cliente en el navegador.

---

## 8. Recursos

- `assets/avatares/*.png`: **74 PNG**, referenciados 74 veces en `config.js` — **coinciden 1:1** (sin faltantes ni huérfanos, verificado 2026-12-05).
- No hay carpeta de imágenes más allá de `assets/avatares/` (íconos = emoji/Unicode en UI).

---

## 9. Gotchas verificados (2026-12-05 · actualizado 2026-12-18)

1. **`npm.cmd`**, **`separador/`** y **`.env`**: ver `AGENTS.md` Gotchas (canónico allí).
2. **Worklets sin browser**: `npm.cmd test` → `scripts/pitch-harness.cjs`. Criterios sano: pitch ≈ `f0·ratio` (± ~4 Hz), ripple < ~2 %, sin NaN. Tests auditivos (micrófono) los hace el usuario.
3. **`tapSyncParts` no se guardaba (H26, 2026-12-14)**: `TapSyncManager.recordTap()` actualizaba su estado interno pero no sincronizaba a legacy `tapSyncParts`; `saveToStorage()` llamaba `syncFromLegacy()` antes de guardar (sobrescribiendo estado correcto con legacy vacío); `finish()` no sincronizaba al terminar. Resultado: `finishTapSync()` leía `tapSyncParts` legacy y todos los taps caían en "P1". Fix: 3 cambios quirúrgicos (ver `AUDITORIA-FLUJO.md` H26).
4. **Dibujo de barras/letras en pentagrama (B1–B6, M2–M6, 2026-12-14):** (B1) `ensureTextLineTimings` repartía uniformemente si `track.duration` no estaba listo → guarda temprana si `totalDuration` no es finito/>1; llamada prematura en `loadKaraokeSong` eliminada. (B3) `ensureTextLineTimings` podía destruir ajustes de `retimeLinesToVoicedSpan` → mitigado por B1. (B4) `drawRegion` texto con offset fijo `y+5` → baseline dinámica `y + Math.min(h/2+2, pHeight/2-2)`. (B5) `getActiveSegmentIndex` límites inclusivos → excluyentes (`currentTime < en`). (B6) `groupFlatWordsIntoSegments` `hasRealStart` con `(w.start||0)!==0` → `Number.isFinite(w.start) && w.start > 0`. (M1) `finishTapSync()`, `convertirKaraokesLineaAPalabraExistentes()`, `auditarYCorregirKaraokesExistentes()` llaman `renderKaraokeLyrics(karaokeSegments)` tras `updateLibraryItemsFromSupabase()`.
10. **Auditoría y corrección de karaokes (A1–A5, 2026-12-14):** (A1) `flattenKaraokeWords` dejaba `renglon: null` en palabras sin renglón cuando `todasConRenglon` era true → asigna renglones por gaps temporales (>1.5s). (A2) `validarYCorregirTiempos` no garantizaba `end > start` al final → paso 9 de saneamiento final. (A3) `groupWordsToKaraokeSegments` no validaba `end > start` en palabras normalizadas → forzar `end = start + 0.3` si es necesario. (A4) `auditarYCorregirKaraokesExistentes` no actualizaba `tapModeStyle` → establece `"palabra"` tras corregir un karaoke en modo "línea". (A5) `descargarBackupKaraokes` omitía campos críticos → añade `type, date, file_url, file_path, metadata` al payload.
11. **Dibujo de barras/letras — centrado y karaokes viejos (B7–B8, 2026-12-14):** (B7) `drawRegion` usaba `textBaseline = "alphabetic"` + offset fijo → texto desalineado; ahora `textBaseline = "middle"` y Y = centro exacto de la barra. (B8) `ensureTextLineTimings` destruía tiempos reales de palabras individuales al solo verificar `span` de segmentos → ahora también verifica `hasVariedWordTimes` de palabras. `normalizeKaraokeSegments` no creaba `words[]` para segmentos vacíos → ahora divide `seg.text` en palabras con tiempos proporcionales.
12. **`auditarYCorregirKaraokesExistentes` convierte modo Línea a Palabra (A6, 2026-12-14):** ahora detecta karaokes en modo "línea" (`tapModeStyle === "linea"` o sin definir) aunque no tengan problemas de tiempo, y los incluye en el flujo de corrección cambiando `tapModeStyle` a `"palabra"` al guardar. El diálogo de confirmación muestra cuántos se convertirán.
13. **Botón "Convertir a palabra" con checkbox "Repetir proceso a todos" (A7, 2026-12-15):** se agregó el checkbox `convertirKaraokesRepetirTodos` debajo del botón "Convertir karaokes existentes". Cuando está marcado, `convertirKaraokesLineaAPalabraExistentes(true)` reprocesa todos los karaokes con letras (no solo los de modo Línea). `script.js` pasa `!!$("convertirKaraokesRepetirTodos")?.checked` al llamar a la función.
14. **Punto de voz con feedback de afinación (B9, 2026-12-14):** `drawRegion` en `karaoke.js` ahora rastrea la palabra activa durante el loop de dibujo y colorea el punto de voz: verde si está afinado con la nota objetivo, naranja si está desafinado, color del trail si no hay palabra activa. También se dibuja un pequeño indicador de la nota objetivo debajo del punto.
15. **Sensibilidad de micrófono reducida (B10, 2026-12-14):** cuatro cambios para que los mics no capten tanto ruido ambiente: (1) `MIC_SILENCE_THRESHOLD` subido de 0.005 a 0.015; (2) `pitchInputGain` bajado de 3 a 2 para P1 y P2; (3) añadido `PITCH_RMS_THRESHOLD = 0.01` y `quickRms()` para no llamar a `detectPitch` cuando el mic está en silencio/ruido bajo; (4) `UMBRAL_DB` del vocal-gate subido de -38 dB a -32 dB para atenuar más el ruido en el mix final. Archivos: `karaoke.js` y `vocal-gate-processor.js`.
16. **Barras gigantes en pentagrama tras convertir a palabra (B11, 2026-12-14):** `ensureTextLineTimings()` sobrescribía start-end reales con distribución uniforme por línea, creando barras gigantes y destruyendo silencios entre palabras. Fix en `modules/karaoke.js`: (a) `ensureTextLineTimings` respeta start-end reales segmento por segmento (no todo o nada): si un segmento tiene `words[]` con start y end finitos en todas sus palabras, se deja intacto; solo los segmentos sin tiempos reales se reparten uniformemente; (b) `normalizeKaraokeSegments` usa duración fija 0.3 s por palabra cuando un segmento no tiene `words[]`, en vez de repartir proporcionalmente `segEnd - segStart` (que creaba barras de toda la línea); (c) `drawRegion()` pinza el ancho máximo de cada barra a 4 s como defensa en profundidad.
17. **Duración máxima por palabra al guardar (B12, 2026-12-14):** `groupWordsToKaraokeSegments()` en `estudio.js` respetaba el `end` de cada palabra tal cual, incluso cuando el análisis de límites RMS al convertir karaoke viejo asignaba `end` varios segundos después del `start`, creando barras gigantes al guardar en Supabase. Fix: agregado `MAX_WORD_DURATION = 2.0` en `groupWordsToKaraokeSegments`; si `end - start > 2 s`, se recorta `end = start + 2.0`. Se aplica tanto en `convertirKaraokesLineaAPalabraExistentes` como en `convertirLineaAPalabra`. **Actualización 2026-12-17:** tope subido a `4.0` s en `groupWordsToKaraokeSegments` y en `normalizeKaraokeSegments` (`karaoke.js`) para no recortar notas sostenidas legítimas.
18. **Gate congelado en `OfflineAudioContext` (BUG-02, 2026-12-16):** `vocal-gate-processor.js` calculaba `blockSize` con `output[0] ? output[0].length : 128`; si `output[0]` existía con `length === 0` (final del render offline), el coeficiente de envolvente quedaba en 0 y el gate se congelaba. Fix: `(output[0] && output[0].length) ? output[0].length : 128` (línea 73). Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-02.
19. **`AudioContext` huérfano en `testMicrophone` (BUG-03, 2026-12-16):** doble clic rápido creaba un segundo `AudioContext`; el token `micTestSession` impedía pisar el estado, pero el primero quedaba abierto. Fix en `config.js` (líneas 765–770): cerrar el `audioContext` previo si no está `closed` antes de crear el nuevo. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-03.
20. **`activeTapPlayer` colgado al salir de Estudio (BUG-05, 2026-12-16):** `cleanupTab("estudio")` en `script.js` pausaba los `<audio>` del DOM pero no limpiaba `window.activeTapPlayer`. Fix (líneas 62–66): pausar, quitar `src`, `load()` y asignar `null` antes de pausar los audios. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-05. **Actualización 2026-12-17:** revertido parcialmente: `cleanupTab("estudio")` ya no quita `src`/`load()` ni anula la referencia (rompía `reattachTapKeys()` al volver); solo pausa `#player`/`#selectedVoicePlayer` y conserva `window.activeTapPlayer` pausado. El problema real era pausar todos los `<audio>` del documento.
21. **Transitorio de fase al cambiar semitonos en vivo (BUG-07, 2026-12-16):** `pitch-shifter-processor.js` acumulaba `timeCursor` sin reiniciarlo al cambiar `pitchRatio`. Fix: `lastRatio = 1.0` en constructor (118) y en `process()` si `|ratio − lastRatio| > 0.0001` → `timeCursor = 0` (líneas 280–284). Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-07.
22. **BUG-01 resuelto — workers separados tiempo-real/offline (2026-12-17):** `audio-controller.js` usa `AudioControllerRouter` con dos workers dedicados y creación perezosa: `realtime` para `detectPitch` y `offline` para mezcla/WAV/filtros. Si un canal muere (`onerror` o doble timeout) solo se recrea ese canal; `terminate()`/`destroyAudioController()` cierran ambos. La API pública (`getAudioController()`) y los consumidores no cambian. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-01 / MEJORA-1.
23. **Dúo: revalidación de sesión al combinar voces (BUG-A, 2026-12-17):** `tryFinalizeDuoVoice()` espera `combineDuoVoiceBlobs()` (decode + render offline); si mientras tanto se cambiaba de tema o se iniciaba otra toma, la finalización tardía resucitaba la toma vieja sobre el tema nuevo y podía cerrar streams/contexto de la sesión nueva. Fix: captura `karaokeStartSession` y `blobP1`/`blobP2` en locales y revalida tras el `await` y en el `catch` (sale sin tocar estado si cambió la sesión).
24. **Contrato de error al guardar sin Cloudflare R2 (BUG-B, 2026-12-17):** la guarda FIX #25 de `saveLibraryItemToSupabase()` devolvía `{ ok:false }`, pero `saveToLibrary()` lo tomaba como éxito, mostraba "✅ ¡Guardado!" en karaoke y dejaba el botón deshabilitado sin guardar nada. Fix: la guarda lanza `Error` (contrato fila-o-excepción) y `saveToLibrary()` valida `result`/`result.ok !== false`.
25. **Tono guía sonando al iniciar el afinador (BUG-C, 2026-12-17):** `toggleRecording()` solo cancelaba `guideStartTimeout`; si el retardo de 600 ms ya había vencido, `activeGuide` seguía sonando 4,5 s sobre la grabación. Fix: `if (guideStartTimeout || activeGuide) { cancelGuideFlow(); stopGuideTone(); resetAfinadorUI(); }`.
26. **Tap-Sync: primer "Iniciar" abortado con letra cambiada (BUG-D, 2026-12-17):** si la sesión guardada no coincidía con el texto actual, `tapSyncManager.clearStorage()` → `syncToLegacy()` pisaba `tapSyncLines` recién calculadas (y modo/fuente/sesión); el primer clic devolvía "No hay elementos de texto válidos para sincronizar". Fix: conservar `lineasCalculadas`, modo, fuente y `tapSyncSession` y restaurarlos tras `clearStorage()`.
27. **H17 cerrado de raíz — punto/rastro congelados en silencio (BUG-E, 2026-12-17):** `smoothPitch()` devolvía `stored` cuando `current <= 0`, manteniendo el punto y el rastro durante el silencio. Fix: devolver `-1` (complementa el reset del toggle aplicado el 2026-12-15).
28. **Solapamientos reintroducidos en `validarYCorregirTiempos()` (BUG-F, 2026-12-17):** el paso 7 ampliaba a 0,2 s las palabras rápidas sin mirar la siguiente. Fix: `nuevoEnd = Math.min(start + MIN_WORD_DURATION, nextStart)` cuando `nextStart > start`.
29. **Regex de nombre en `reprocesarKaraokesExistentes()` (BUG-G, 2026-12-17):** `/\[?\s*KARAOKE\]?\$/i` tenía `\$` escapado (dólar literal); fix `/\[?\s*KARAOKE\]?$/i` (línea 2342).
30. **Subida manual duplicada / "Limpiar" a mitad (BUG-H, 2026-12-17):** en `biblioteca.js`, `saveManualFileToLibrary()` hacía `await import("./estudio.js")` antes de deshabilitar Guardar y `clearUploadSelection()` lo re-habilitaba durante la subida. Fix: flag `subidaManualEnCurso`, bloqueo antes del primer `await` (import dentro del `try`), "Limpiar" oculto durante la subida y guarda en `clearUploadSelection()`.
31. **Candado compartido de operaciones masivas + mejoras (MEJORA-1/2/3, 2026-12-17):** `reprocesandoKaraokes` (línea 1781) ahora cubre reprocesar, restaurar backup, convertir línea→palabra y auditar; todas liberan en `finally`. `publishVoicePreview()` sale si `!blob` y habilita "Mezclar" solo tras la comprobación de secuencia; `closeKaraokeCaptureCtx()` no anula un contexto más nuevo si el cierre anterior resuelve tarde.
32. **Ronda tap-sync en 3 lotes (2026-12-17):** (a) `script.js`: eliminado el `});` huérfano de la línea 567 (cerraba antes de tiempo el callback de `DOMContentLoaded`; las líneas 569–657 corrían fuera del evento y `iniciarAplicacion()` se adelantaba al tema/init); listeners `redoTapSyncBtn` → `retryTapSync()` (no borra taps) y nuevo `resetTapSyncBtn` → `resetTapSync()`; edición de tiempo con `editarIndiceInput` (vacío = último tap); `cleanupTab("estudio")` solo pausa los reproductores del Estudio. (b) `modules/estudio.js`: `TapSyncManager` gana `tapSyncText` (texto capturado al iniciar; base del modo palabra) persistido; `loadFromStorage()` restaura sesiones con timestamps aunque `tapSyncMode=false` (sobreviven a recarga tras fallo); `clearStorage()` hace el token de sesión monotónico (nunca 0) y `persistirTapSync()` deja de incrementarlo; `validateState()` exige cobertura completa (`hechos >= total`); `finishTapSync()` encola el fallo sin borrar taps, exige PISTA antes del análisis (nunca usa `item.file_url` como audio del karaoke), pregunta si los taps son sobre pista y se analiza la voz (`metadata.tapSource`, sin recorte de silencio si los timelines no coinciden) y persiste la sesión en `catch`; `startTapSync()` detecta sesión restaurada completa y muestra el panel de resultado, reanuda sesiones parciales desde el último tap; `resume()` persiste; `undo()`/`editarTiempoPalabraTap()` funcionan con la sesión finalizada; panel de edición fuera de `#tapSyncActive` (`updateTapSyncEditPanel`); `setCurrentTapPart()` hace `blur()` del botón para que Space siga marcando taps; limpiado `avgInterval`; tope de palabra 4 s. (c) `modules/karaoke.js`: tope de palabra 4 s en `normalizeKaraokeSegments`. (d) `index.html`: movido el panel de edición a `#tapSyncEditPanel`, añadido `editarIndiceInput` y botón `resetTapSyncBtn`. Docs: `AGENTS.md` y `AUDITORIA-FLUJO.md` §6.

33. **Fixes de dibujo en pentagrama — fidelidad exacta (2026-12-17, 2.ª parte):** `modules/karaoke.js` `drawRegion()`:
   - Eliminado tope visual hardcoded `maxBarSecs = 2` que recortaba barras > 2 s (notas sostenidas/melismas). Ahora el ancho es `(w.end - w.start) * pixelsPerSecond` **exacto**, limitado solo por el borde del canvas (`canvas.width - x - 10`).
   - Eliminado ancho mínimo `25 px` (~140 ms) que ensanchaba palabras cortas tapando silencios. Nuevo mínimo `2 px` (~11 ms).
   - Eliminado fallback `w.midi || seg.midi || 60` que pintaba palabras sin pitch detectado a la altura de la nota media de la línea. Ahora: si `w.midi` no es válido → barra **gris neutro** (`#6b7280`), sin banda de tolerancia, sin evaluación de afinación, indicador de target omitido.
   - Umbral de nuevo segmento en `groupFlatWordsIntoSegments`: `gap > 1.5s → 1.0s` para separar frases con pausa respiratoria natural (evita fusionar líneas en un mismo segmento).
   Verificación: `node --check modules/karaoke.js` + `npm.cmd test` (pitch-shifter 463.0 Hz, vocal-gate sane, NaN 0).

34. **Identificadores indefinidos en `drawRegion()` + eliminación de la conversión de sesión + checkbox A7 (2026-12-18):** (a) La ventana de visibilidad usaba `LOOKAHEAD_SECONDS`, `LOOKBEHIND_SECONDS` y `pentagramEndX`, **nunca declarados en ningún archivo del repo** → `ReferenceError` en el primer frame con `textSegments`, tragado por el try/catch de B-e: se veían pentagrama/etiquetas/clave pero NO barras, rastro, punto de voz ni teleprompter. Fix usando lo que ya existía: eliminado el pre-filtro temporal (redundante — el recorte geométrico `x < pentagramStartX || x > canvas.width` cubre ambos lados) y `pentagramEndX` sustituido por `canvas.width`; borrada la `const words` sin usar. (b) **Eliminada** `convertirLineaAPalabra()` (botón «Convertir a palabras (voz)» + listener en `script.js` + función en `estudio.js`, 247 líneas): no persistía nada (solo memoria/monitor) y no cambiaba `tapModeStyle`; la única conversión que escribe en Supabase es la masiva (UPDATE in-place de la misma fila). (c) El checkbox «Repetir proceso a todos los karaokes» (A7) ahora **preselecciona todos** en el modal: `seleccionarKaraokesParaConvertir(karaokes, repetirTodos)` (antes el flag solo cambiaba el texto de confirmación y el modal seguía dejando solo Línea por defecto). Verificación: `node --check` en los 3 `.js` + `npm.cmd test`. Prueba manual en navegador pendiente (barras/rastro/punto/teleprompter con letras; modal con checkbox marcado).

35. **Pentagrama: clave de sol en canal propio, línea de disparo al 25 % y rastro alineado con las barras (2026-12-18, 2.ª parte):** en `modules/karaoke.js` `drawRegion()`: (a) la línea roja estaba fija en `x=130` (7 % de 1800 → solo ~0,4 s de historia visible); ahora va a ~25 % del ancho (`Math.round(canvas.width * 0.25)`) y los ~7 s de letra futura se recalculan sobre el espacio restante (`pixelsPerSecond = (canvas.width - dynLineX - 20) / 7`); (b) la clave de sol (centro en `x≈15`, mientras las barras se recortaban en `x=35`: las palabras pasadas se pintaban **debajo** del símbolo) se mide con `ctx.measureText()` y se le reserva un canal propio entre las etiquetas de nota y el inicio del pentagrama (`clefX = noteLabelsX + 8 + clefW/2`, `pentagramStartX = noteLabelsX + clefW + 18`); barras y rastro se recortan tras ella y no la pisan; (c) el rastro usa la **misma escala horizontal** que las barras (`pxPerMs = pixelsPerSecond / 1000`, antes `PX_PER_MS = 0.18` fijo, ~11 % más lento que las notas) y su Y se pinza con el mismo margen `DOT_R` que el punto (el extremo del rastro coincide con el dot también en C2/C6). **Revisado (petición del usuario):** punto y rastro **sí comparten el mismo suavizado** — `smoothPitch()` calcula `p1Smoothed`/`p2Smoothed` una vez por frame en `drawKaraokeMonitor`, `pushPitch()` guarda ese valor ya suavizado en `pitchHistory*` y `drawRegion()` recibe ese mismo `pVal` para el punto; no existe historial crudo en paralelo. Verificación: `node --check modules/karaoke.js` (pasa); prueba visual en navegador pendiente.

36. **Monitor: repintado continuo fuera de grabación (rAF de preview) + recorte lateral de barras (2026-12-18, 3.ª parte):** en `modules/karaoke.js`: (a) **loop de preview** (`startKaraokePreviewLoop`/`stopKaraokePreviewLoop`/`refreshKaraokePreviewOnce`, líneas 195–250): fuera de la grabación el canvas solo se repintaba con `timeupdate` (~4 Hz en Chrome) → a ~190 px/s las barras saltaban ~47 px por actualización. Ahora se engancha una sola vez a `#karaokeTrack` (`play` → rAF que llama `drawKaraokeMonitor(track.currentTime, -1, -1)` cada frame; `pause`/`ended` → detiene y repinta una vez; `seeked` → repintado puntual). No corre durante `karaokeRecordingActive`/`karaokeStartInFlight` (manda `programarLoop()` de la toma; evita que un preview con pitch −1 borre el punto/rastro en vivo). `startKaraokeRecording()` detiene el preview al entrar y `destroyKaraoke()` también (no repinta un canvas oculto). El listener `timeupdate` de `script.js` sigue como respaldo (idempotente). (b) **recorte lateral de barras** en `drawRegion()`: antes `if (x < pentagramStartX) return;` descartaba la palabra entera en cuanto su INICIO cruzaba el borde izquierdo, así que una nota larga desaparecía a mitad; ahora se calcula el tramo visible `[max(x, pentagramStartX), min(x + rawWidth, canvas.width - 10)]` y se dibuja solo esa parte (barra, banda de tolerancia, borde y texto). El texto se ancla al centro de la barra **completa** (`x + rawWidth / 2`) y se recorta con `ctx.clip()` al rectángulo visible (con +6 px verticales para no cortar ascendentes/descendentes), de modo que no invade palabras vecinas y sale de pantalla acompañando a la barra. Verificación: `node --check modules/karaoke.js` y `script.js` (pasan); prueba visual en navegador pendiente (barras fluidas a 60/120 Hz, seek/pausa, notas largas saliendo por la izquierda, grabación sin doble dibujo).

---

## 10. Cómo mantener este documento

- **Actualizar índice** tras agregar/quitar funciones o archivos: greps `^(export )?(async )?function \w+` e `import` en los archivos tocados; editar solo la subsección.
- **Documentar flujo** de un módulo: leer solo los 2–3 archivos del flujo y enriquecer la sección correspondiente.
- **Prohibido** leer el repo completo; **exclusiones**: `separador/`, `.git/`, `.opencode/`, `.env`.
- Redactar siempre en **español neutro**.
