# ARQUITECTURA.md — Mapa técnico de KaraokeTrain

> Última actualización: 2026-12-17 (refresco completo de índice + fixes de la auditoría de código 2026-12-16) · 2026-12-14 (auditoría cruzada: §1, §2.1/2.2, §3.1, §3.4/3.5/3.7/3.10/3.12/3.13, §4.1/4.2, §5.2, §6, §9) · 2026-12-05 (creación inicial).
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
| `modules/estudio.js` | `script.js` (20× †, líneas 56–589), `biblioteca.js` (2× †, líneas 973 y 1071) | **Dinámico (lazy)** |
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
- **`biblioteca.js`**: `./estudio.js` (líneas 973 y 1071 — "ir al estudio"), `./karaoke.js?v=18` (línea 1306 — `enviarAlMonitorKaraoke`).
- No hay imports dinámicos en `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `afinador.js`, `config.js`.

---

## 3. Índice de funciones por archivo

Firmas reales (grep `^(export )?(async )?function`), ordenadas por línea. `C:` = contexto.

### 3.1 `script.js` (raíz, 657 líneas)

| Línea | Función | C |
|---|---|---|
| 6 | `export const state = { instrumentalUrl, letraLrc, isRecording }` | estado compartido |
| 31 | `async function cleanupTab(tabId, navAhora)` | destruye/pausa al salir de una pestaña (destroyKaraoke/destroyAfinador/destroyCambiarTono/destroyConfig; pausa `<audio>` en estudio/biblioteca). En `"estudio"` limpia `window.activeTapPlayer` (BUG-05, líneas 62–66) |
| 90 | `export async function showTab(tabId)` | router: limpia tab anterior, cambias clases, lazy-import del módulo y su init. Declarada en la línea 90; expuesta como `window.showTab` en la línea 89 |
| 219 | `export async function drawKaraokeMonitor(t, f, f2)` | delega en el render de `karaoke.js` (caché `_karaokeRenderPincel`) |
| 238 | `function leerBienvenidaVista()` | lee `localStorage` (`karaokeTrain_bienvenidaVista`) |
| 249 | `function pintarPasoBienvenida()` | pinta paso actual del tour (5 pasos) |
| 268 | `function mostrarBienvenida()` | abre overlay `welcomeOverlay`; expuesta como `window.mostrarBienvenida` (línea 294) |
| 279 | `function ocultarBienvenida(marcarVista = true)` | cierra overlay (no está expuesta en `window`) |
| 296 | `function iniciarAplicacion()` | log de arranque + bienvenida + `showTab("Config")` |

**Estructura verificada (2026-12-17):** el handler `DOMContentLoaded` (línea 305) **se cierra en la línea 567**; las líneas 569–657 (safeAdd de convertir/auditar karaokes, mics, bienvenida, init inicial y `iniciarAplicacion()`) se ejecutan a **nivel de módulo**. Es intencional desde el fix H1 de `AUDITORIA-FLUJO.md` (verificado: `<script type="module">` es defer, `safeAdd` es idempotente, `initSettings` tiene guarda). El `safeAdd("convertirALineaAPalabraBtn", …)` está restaurado en las líneas 563–566 y `convertirLineaAPalabra()` solo se ejecuta al hacer clic. Detalle: ver `AUDITORIA-FLUJO.md` H1.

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

### 3.4 `modules/biblioteca.js` (1355 líneas)

Estado: `db` (cliente Supabase), `librarySearchText`, `libraryCurrentFilter`, `libraryRenderSeq` (anti-carrera de render), `libraryCache`/`libraryCachePromise`/`libraryFetchSeq` (cache completo), `libraryListCache`/`libraryListPromise`/`libraryListFetchSeq` (cache ligero). `LIBRARY_LIST_FIELDS` (20) = columnas ligeras sin lyrics/transcription.

| Línea | Función | C |
|---|---|---|
| 38 | `export function invalidateLibraryCache()` | invalida ambos caches (llamar tras guardar/borrar) |
| 62 | `refreshAudioButtons()` | re-habilita botones de reproducción |
| 80 | `normalizarBusqueda(texto)` | quita acentos para buscar |
| 89 | `export function escapeHTML(text)` | escape de inyección |
| 98 | `export function initBiblioteca()` | listeners del tab (buscador, filtros, subida) |
| 166 | `export async function initSupabase()` | crea cliente vía `window.getSupabaseClient()` (retry lo orquesta `script.js`) |
| 188 | `getAllLibraryItemsFromSupabase()` | todos los ítems (campos pesados) |
| 234/243 | `proyectarItemListaBiblioteca` / `proyectarListaBiblioteca` | recorta a campos ligeros |
| 252 | `getLibraryListItemsFromSupabase()` | lista ligera cacheada (la que usa `renderLibrary`) |
| 295 | `updateLibraryItemsFromSupabase(id, changes)` | UPDATE |
| 322 | `insertLibraryItemInSupabase(payload)` | INSERT |
| 349 | `tieneAudioCompartidoEnBiblioteca(id, item)` | detecta audio duplicado/compartido |
| 379 | `deleteLibraryItemsFromSupabase(id)` | DELETE (y archivo en R2 si aplica) |
| 429 | `filtrarItemsPorTipo(items, type)` | filtro por tipo |
| 442 | `getLibraryItemsByTypeFromSupabase(type)` | items por tipo (cacheado) |
| 478 | `getLibraryItemsByIdFromSupabase(id)` | ítem por id (con lyrics) |
| 507 | `saveLibraryItemToSupabase({name,type,blob,transcription,metadata})` | subida a Supabase (+R2 si hay storage) |
| 582 | `export async function saveToLibrary(blob, options)` | fachada de guardado usada por karaoke/estudio/cambiar-tono |
| 614 | `export async function renderLibrary(filter)` | pinta la lista (con `libraryRenderSeq` anti-carrera) |
| 798 | `export function asignarEventosBiblioteca(filter)` | listeners de ítems renderizados |
| 815 | `deleteLibraryItem(id, currentFilter)` | borra + re-render |
| 831 | `playLibraryItem(item)` | preview `<audio>` |
| 889 | `export function pauseLibraryPreviews()` | pausa previews del módulo (llamada por `cleanupTab`) |
| 898 | `pauseLibraryAudio()` / 911 `stopLibraryAudio()` | pausa/stop del `<audio>` de preview |
| 930 | `downloadLibraryItem(item)` | descarga |
| 950 | `saveManualFileToLibrary()` | subida manual desde el form |
| 1123 | `validateFilesForUpload(files, type)` | valida tipos/tamaño |
| 1173 | `handleFileSelection(e)` | cambio de `input[type=file]` |
| 1227 | `addFileToUploadList` / 1245 `updateFileStatus` | UI de cola de subida |
| 1260 | `setBarraIndeterminada(activa)` / 1265 `updateUploadProgress` | barra de progreso |
| 1275 | `showStatus(message, type)` | mensaje de estado |
| 1296 | `enviarAlMonitorKaraoke(karaokeItem)` | envía ítem al monitor (lazy-importa `karaoke.js?v=18`) |
| 1324 | `clearUploadSelection()` | limpia selección de subida |

### 3.5 `modules/estudio.js` (4610 líneas — el más grande)

**Estado de Tap-Sync:** `tapSyncLines` (45), `tapSyncTimestamps`, `tapSyncModeType` (`"linea"`/`"palabra"`), `tapSyncSource` (60), `tapSyncSession` (52); `TapSyncManager` (clase, línea 70) + instancia `tapSyncManager` (335), expuesta en `window` (3446). Persistencia en **localStorage** (`TAP_STORAGE_KEY`, línea 63): `persistirTapSync` (340) y `limpiarTapSyncSessionStorage` (363). **H22:** `restaurarTapSyncDesdeSession()` fue eliminado (la restauración real vive en `startTapSync`). **Fix H26 (2026-12-14):** `recordTap()` → `syncToLegacy()`, `saveToStorage()` sin `syncFromLegacy()`, `finish()` → `syncToLegacy()`.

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
| 1587 | `validarYCorregirTiempos(words, tolerancia)` | corrige tiempos solapados |
| 1775–1986 | utilidades de matching: `normalizarNombreCancion` (1775), `quitarSufijoStem` (1810), `puntuarVozParaKaraoke` (1834), `metadataObjeto` (1865), `mismoArchivoFuente` (1877), `nombreKaraokeCoincide` (1884), `esKaraokeDerivado` (1891), `encontrarVozParaKaraoke` (1948), `lyricsComoArray` (1978) | empareja karaoke ↔ pista ↔ voz |
| 1908 | `export function buscarKaraokeExistenteParaPista(allItems, {sourceTrackId, pista, name})` | evita duplicados al procesar |
| 1991 | `flattenKaraokeWords(lyrics)` | aplana lyrics anidados |
| 2103 | `descargarBackupKaraokes(karaokes)` / 2141 `descargarBackupKaraokesExistentes()` | backup JSON |
| 2161 | `setReprocessStatus(text)` | estado de reproceso |
| 2166 | `export async function reprocesarKaraokesExistentes()` | reproceso masivo |
| 2387 | `export async function restaurarBackupKaraokes(file)` | restaura backup |
| 2463 | `export async function startTapSync()` | inicia sesión de taps (carga letra, teclado) |
| 2707 | `restoreTapSyncButtons()` | restaura botones |
| 2713 | `export function handleTapSyncKeypress(e)` | teclado de taps (se registra/remueve con `capture:true`) |
| 2768 | `export function cancelTapSync()` / 2795 `resumeTapSync()` / 2825 `reattachTapKeys()` | control de sesión |
| 2845 | `export function setCurrentTapPart(part)` | P1/P2/DUO (sincroniza Manager + storage, N1) |
| 2858 | `updateTapPartButtonsUI()` | UI de partes |
| 2867 | `export function recordTap()` | registra un tap (persiste en localStorage vía Manager) |
| 2914 | `updateTapSyncDisplay()` | progreso visual |
| 2942 | `export function toggleAutoScrollEstudio()` | toggle ON/OFF (retorna estado; lo consulta `script.js` — FIX #6) |
| 2957 | `setBotonesAplicarTaps(trabajando)` | bloqueo de botones |
| 2973 | `export async function finishTapSync()` | aplica taps → lyrics con tiempos + `renderKaraokeLyrics(karaokeSegments)` tras guardar (M1) |
| 3324 | `export function obtenerEstadoTap()` | estado `{index, lineas, timestamps, parts, modo, activo}` para edición externa |
| 3349/3385 | `validateStateLegacy()` / `finishLegacy()` | caminos legacy |
| 3454 | `export async function autoLoadSelectedInEstudio(type, id)` | auto-carga desde otras vistas |
| 3487 | `hasOptionValue(select, id)` | helper de options |
| 3499 | `export async function convertirKaraokesLineaAPalabraExistentes(repetirTodos = false)` | convierte karaokes existentes de línea a palabra con checkbox `convertirKaraokesRepetirTodos` |
| 3937 | `export async function convertirLineaAPalabra()` | conversión de la sesión actual (valida `tapSyncLines` + `tapSyncModeType === "linea"`) |
| 4185 | `export async function auditarYCorregirKaraokesExistentes()` | auditoría y corrección masiva de karaokes guardados (B2, M1, A4 aplicados) |
| 4411 | `async function seleccionarKaraokesParaConvertir(karaokes)` | selección/confirmación de karaokes a convertir (usada por auditoría y conversión masiva) |

### 3.6 `modules/karaoke.js` (2978 líneas)

**Estado** (líneas 13–91): segmentos/letras, historiales de pitch (`pitchHistory*`, `smoothedPitch*`), streams (`karaokeStream`, `karaokeStream2`), recorders (`karaokeMediaRecorder`, `karaokeMediaRecorder2`), blobs (`karaokeRecordedBlob*`), promesa `karaokeBlobReadyPromise` (FIX #24: espera el `onstop`), score (`scoreData`), modo dúo (`karaokeDuoSplitMode`, `karaokeDuoP2Active`, `karaokeDuoCombined`), sesiones anti-carrera (`karaokeStartSession`, `karaokeLoopSession`), `window.karaokeMediaRecorder` (91).

| Línea | Función | C |
|---|---|---|
| 37 | `resetBlobReadyPromise()` | nueva promesa de blob |
| 93 | `export function toggleKaraokeDuoSplitMode()` | alterna modo dúo |
| 118–617 | render del monitor: `obtenerPaleta` (118), `drawKaraokeMonitor` (136), `drawRegion` (193), `getAvatarForUser` (401), `drawAvatarBlock` (415), `getActiveSegmentIndex` (514), `drawLyricsBar` (536), `quickRms` (583), `setBarWidth` (594), `updateDuoLevels` (614) | canvas por frame |
| 620–719 | utilidades: `escHtml` (620), `targetMidiAt` (624), `accumulateScore` (661), `starStr` (674), `summarizeScore` (679), `renderScoreboard` (697) | puntuación |
| 722/728 | `buildMicConstraints(micId)` / `requestMicStream(micId)` | `getUserMedia` con manejo de errores |
| 752 | `export function rmsOfAudioBuffer(buffer)` | RMS global |
| 763 | `export function singingRmsOfBuffer(buffer)` | **RMS p90** por ventanas 100 ms (ignora silencios) |
| 790 | `export function computeVoiceNormGain(buffer)` | ganancia ESTÁTICA → `VOICE_WORK_RMS` (0.06), tope ×16 |
| 796 | `peakOfBuffer` / 811 `applyStaticGain` | pico / ganancia fija in-place |
| 822 | `combineDuoVoiceBlobs(blob1, blob2)` | mezcla WAVs P1+P2 con balance (+12 dB al más bajito) |
| 923 | `revokePreviewUrl()` | revoca objectURL |
| 935 | `buildVoiceCleanupChain(ctx, sourceNode)` | **EQ anti-tubo**: highpass 90 Hz (Q 0.707) → peaking 280 Hz −3.5 dB → peaking 3500 Hz +2 dB |
| 959 | `renderVoicePreview(ctx, decoded, withGate)` | render de preview (norm + EQ + gate + 0.55) |
| 987 | `applyVoiceCleanupToBlob(blob)` | aplica cadena de limpieza a blob (gate en contexto propio) |
| 1031 | `publishVoicePreview(blob, enableMix)` / 1062 `discardKaraokeVoicePreview()` | preview en DOM |
| 1083–1245 | `duoStatus` (1083), `clearFinalizeWatchdog` (1089), `closeKaraokeCaptureCtx` (1099), `tryFinalizeDuoVoice` (1111), `scheduleFinalizeWatchdog` (1158), `logStreamInfo` (1226), `setKaraokeStartEnabled` (1237), `abortKaraokeStartError` (1242) | control de sesión dúo |
| 1248 | `export async function startKaraokeRecording()` | **orquesta la grabación**: limpia sesiones anteriores, priming de pista (mute→play→pause→0), `getUserMedia` por mic, MediaRecorders, rAF `loop` |
| 1713/1724 | `programarLoop(sesion)` / `loop(sesion)` | bucle por frame: pitch (autocorr vía analyser) + render + score |
| 1852 | `releaseKaraokeCaptureStreams()` | `track.stop()` + cierra ctx de captura |
| 1863 | `export function stopKaraokeRecording()` | para recorders, publica blob vía promesa |
| 1974 | `clearMixResult()` | limpia resultado de mezcla |
| 1983 | `export function destroyKaraoke()` | **destrucción total del tab** (llamada por `cleanupTab`) |
| 2010 | `export async function restartKaraokeRecording()` | reinicia toma |
| 2045 | `export function syncKaraokeMonitor(currentTime)` | sincroniza monitor con la pista (`window.syncKaraokeMonitor`) |
| 2052–2330 | normalización de letras: `normalizeKaraokeSegments` (2052), `groupWordsByLineIntoSegments` (2158), `groupFlatWordsIntoSegments` (2218), `createSegmentFromWords` (2295), `ensureTextLineTimings` (2330) | segmentos → tiempo |
| 2434/2440 | `cargarLetrasEnMonitor()` / `export async function loadKaraokeSong(id)` | carga canción (pista + letras + select) |
| 2558 | `loadTrackOptionsInKaraoke()` | llena select de pistas karaoke |
| **2585** | **`export async function mixKaraoke()`** | **mezcla offline** — ver §5 |
| 2892 | `limpiarVariablesMonitor()` | reset de variables |
| 2919/2948 | `renderKaraokeLyrics(segments)` / `updateKaraokeHighlight(currentTime)` | pinta/resalta letras (expuestos en `window`) |
| | **Fix dibujo B1–B6 / M2–M6 (2026-12-14):** `ensureTextLineTimings` guarda temprana contra `duration` no válida; `groupFlatWordsIntoSegments` `hasRealStart` robusto (`w.start > 0`); `getActiveSegmentIndex` límites excluyentes (`currentTime < en`); `drawRegion` baseline dinámica del texto (`y + Math.min(h/2+2, pHeight/2-2)`); removida llamada prematura a `ensureTextLineTimings` en `loadKaraokeSong` antes de `loadedmetadata`. |

### 3.7 `modules/afinador.js` (1286 líneas)

| Línea | Función | C |
|---|---|---|
| 46–105 | `resetHPF`, `aplicarPasoAlto(buffer, sampleRate, corteHz)`, `resetSustain`, `getSfxCtx`, `stopGuideTone` | audio de guía + filtro paso alto (HPF_CUTOFF_HZ) |
| 117 | `export async function playGuideTone(freq, seconds)` | tono guía |
| 163 | `export async function playCheckSound()` | sonido de acierto |
| 204–236 | `getTargetNoteLabel`, `setGuideMessage`, `cancelGuideFlow`, `repeatGuideSound` | UI de guía |
| 285 | `frequencyToCentsOff(freq, targetFreq)` | desvío en cents |
| 289/302/308/317 | `export noteToFrequency`, `export frequencyToMidi`, `export midiToNoteName`, `export frequencyToNoteName` | **utilidades musicales re-exportadas a estudio.js** |
| 872 | `export async function toggleRecording()` | inicia/detiene el afinador (botón `recordBtn`) |
| 924–1090 | `resetAfinadorUI` (924), `startAfinador` (945), `onTargetNoteChanged` (1045), `bindAfinadorSelectors` (1052), `export initAfinadorUI` (1065), `export destroyAfinador` (1069), `stopAfinador` (1090) | ciclo de vida del tab |
| 1129 | `async function runPitchDetectionLoop(pitchBuffer, session)` | bucle de detección + dibujo de aguja |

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
- **Estudio:** `studioChecklistCard` (`checkPista/checkVoz/checkLetra`), `studioTrackSelect`, `loadStudioTrackBtn`, `player`, `studioStatus`, `voiceLibrarySelect`, `loadSelectedVoiceBtn`, `selectedVoicePlayer/Status`, `textLibrarySelect`, `loadSelectedTextBtn`, `selectedTextContainer/Status`, `lyricsText`, `applyCorrectedLyricsBtn`, bloque Tap-Sync completo: `tapSyncSection`, `toggleAutoScrollBtn`, `tapSyncMethodSelect`, `tapSyncSourceSelect`, `tapSyncStatus`, `startTapSyncBtn`, `cancelTapSyncBtn`, `tapSyncActive`, `tapPartP1Btn`/`P2`/`Duo` (+`data-testid` `tap-part-*`), `tapCurrentLine`, `tapProgress`, `tapBeatBtn`, `editarTiempoInput`, `aplicarEditarTiempoBtn`, `deshacerTapBtn`, `tapSyncResult`, `applyTapSyncBtn`, `redoTapSyncBtn`, `convertirALineaAPalabraBtn`, `convertirKaraokesLineaAPalabraBtn`, `convertirKaraokesStats`, `convertirKaraokesRepetirTodos` (checkbox «Repetir proceso a todos los karaokes»), `auditarKaraokesExistentesBtn`, `auditarKaraokesStats`.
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
| `window.syncKaraokeMonitor` / `updateKaraokeHighlight` / `renderKaraokeLyrics` / `cargarLetrasEnMonitor` | `karaoke.js:2904/2955/2939/2437` | `script.js` (timeupdate), `estudio.js` |
| `window.tapSyncManager` / `segmentarTextoPlano` | `estudio.js:3446/3445` | debug/externo |
| `window.activeTapPlayer` | `estudio.js:2647` | preview de taps |

---

## 5. Flujos de datos de audio

### 5.1 Grabación karaoke (en vivo)

```
click "Iniciar" → startKaraokeRecording()  [karaoke.js:1248]
 1. `karaokeStartInFlight` guard + `++karaokeStartSession / ++karaokeLoopSession`  (mata rAF anterior, cierra ctx previo; bloquea arranques concurrentes Iniciar/Reiniciar)
 2. Priming de la pista (FIX K1): volume=0 → play() → pause() → currentTime=0 → volume=0.5
 3. getUserMedia por mic (requestMicStream con buildMicConstraints(getSelectedMicId(n)))
 4. MediaRecorder(s): P1 (+P2 si dúo) → chunks; window.karaokeMediaRecorder expuesto
 5. rAF loop(sesion): pitch por analyser → drawKaraokeMonitor + accumulateScore
 6. stop → onstop publica karaokeRecordedBlob vía karaokeBlobReadyPromise (FIX #24)
    · Dúo: combineDuoVoiceBlobs → publishVoicePreview (limpieza + preview)
Destrucción: releaseKaraokeCaptureStreams() (1852: track.stop + close), destroyKaraoke() (1983) al salir del tab
```

### 5.2 Mezcla offline (`mixKaraoke`, karaoke.js:2585)

Ver cadena completa en `AGENTS.md` § Módulos clave → `karaoke.js` `mixKaraoke` (voz: norm → EQ → gate → compressor → gain 0.55; pista: trackGain adaptativo sin compresor; máster: norm -1 dBFS).

### 5.3 Cambiar tono

- **En vivo**: `playPitchShifted()` → `loadPitchShifterProcessor(ctx)` (worklet `?v=11`) → `AudioWorkletNode` con `pitchRatio = 2^(semitonos/12)`. Al cambiar `pitchRatio`, el worklet resetea `timeCursor` (BUG-07, 2026-12-16) para evitar click de fase.
- **Offline**: `renderPitchShiftOffline()` → mismo worklet en `OfflineAudioContext` → WAV → biblioteca.

### 5.4 Afinador

`toggleRecording()` (afinador.js:872) → `getUserMedia` → analyser → `runPitchDetectionLoop` (1129, autocorr) → aguja/`centsDisplay` + `playGuideTone`.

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

## 9. Gotchas verificados (2026-12-05 · actualizado 2026-12-16)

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
17. **Duración máxima por palabra al guardar (B12, 2026-12-14):** `groupWordsToKaraokeSegments()` en `estudio.js` respetaba el `end` de cada palabra tal cual, incluso cuando el análisis de límites RMS al convertir karaoke viejo asignaba `end` varios segundos después del `start`, creando barras gigantes al guardar en Supabase. Fix: agregado `MAX_WORD_DURATION = 2.0` en `groupWordsToKaraokeSegments`; si `end - start > 2 s`, se recorta `end = start + 2.0`. Se aplica tanto en `convertirKaraokesLineaAPalabraExistentes` como en `convertirLineaAPalabra`.
18. **Gate congelado en `OfflineAudioContext` (BUG-02, 2026-12-16):** `vocal-gate-processor.js` calculaba `blockSize` con `output[0] ? output[0].length : 128`; si `output[0]` existía con `length === 0` (final del render offline), el coeficiente de envolvente quedaba en 0 y el gate se congelaba. Fix: `(output[0] && output[0].length) ? output[0].length : 128` (línea 73). Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-02.
19. **`AudioContext` huérfano en `testMicrophone` (BUG-03, 2026-12-16):** doble clic rápido creaba un segundo `AudioContext`; el token `micTestSession` impedía pisar el estado, pero el primero quedaba abierto. Fix en `config.js` (líneas 765–770): cerrar el `audioContext` previo si no está `closed` antes de crear el nuevo. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-03.
20. **`activeTapPlayer` colgado al salir de Estudio (BUG-05, 2026-12-16):** `cleanupTab("estudio")` en `script.js` pausaba los `<audio>` del DOM pero no limpiaba `window.activeTapPlayer`. Fix (líneas 62–66): pausar, quitar `src`, `load()` y asignar `null` antes de pausar los audios. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-05.
21. **Transitorio de fase al cambiar semitonos en vivo (BUG-07, 2026-12-16):** `pitch-shifter-processor.js` acumulaba `timeCursor` sin reiniciarlo al cambiar `pitchRatio`. Fix: `lastRatio = 1.0` en constructor (118) y en `process()` si `|ratio − lastRatio| > 0.0001` → `timeCursor = 0` (líneas 280–284). Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-07.
22. **BUG-01 resuelto — workers separados tiempo-real/offline (2026-12-17):** `audio-controller.js` usa `AudioControllerRouter` con dos workers dedicados y creación perezosa: `realtime` para `detectPitch` y `offline` para mezcla/WAV/filtros. Si un canal muere (`onerror` o doble timeout) solo se recrea ese canal; `terminate()`/`destroyAudioController()` cierran ambos. La API pública (`getAudioController()`) y los consumidores no cambian. Ver `AUDITORIA-CODIGO-2026-12-16.md` BUG-01 / MEJORA-1.

---

## 10. Cómo mantener este documento

- **Actualizar índice** tras agregar/quitar funciones o archivos: greps `^(export )?(async )?function \w+` e `import` en los archivos tocados; editar solo la subsección.
- **Documentar flujo** de un módulo: leer solo los 2–3 archivos del flujo y enriquecer la sección correspondiente.
- **Prohibido** leer el repo completo; **exclusiones**: `separador/`, `.git/`, `.opencode/`, `.env`.
- Redactar siempre en **español neutro**.
