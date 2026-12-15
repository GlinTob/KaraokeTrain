# ARQUITECTURA.md — Mapa técnico de KaraokeTrain

> Última actualización: 2026-12-05 (creación inicial) · 2026-12-14 (auditoría cruzada: §1, §2.1/2.2, §3.1, §3.4/3.5/3.7/3.10/3.12/3.13, §4.1/4.2, §5.2, §6, §9).
> Documento vivo mantenido por el skill `mapear-proyecto`. Si el usuario pide actualizar el índice tras agregar funciones/archivos, actualizar solo esa sección.
> Regla de contexto: este archivo existe para **no tener que releer el repo completo**. Si algo cambia en el código, actualizar la sección afectada.

---

## 1. Visión general

| Aspecto | Valor |
|---|---|
| Tipo | Sitio **estático en Vercel**, ES modules puros, **sin build ni tests de código** |
| `package.json` | Stub: `"type": "module"`; único script: `"test": "node scripts/pitch-harness.cjs"` |
| Verificación local | Útil: `node --check <archivo>.js` (los **15 `.js`** de la raíz —sin `cloudflare-worker.js`— + `modules/` pasan `node --check`, verificado 2026-12-05) |
| UI | Todo en **español**: UI, comentarios y `console` messages |
| Dominio | App de karaoke a **2 micrófonos** (P1/P2, modo dúo) |
| CSP | `vercel.json` define CSP con hashes `sha256` para inline scripts + `cdn.jsdelivr.net` (Supabase UMD), `worker-src 'self' blob:` |

**Cadena de arranque:**

```
index.html
 ├─ style.css?v=6
 ├─ inline <script> (líneas 12 y 655): define window.__PITCH_WORKLET_URL__ = "/modules/pitch-shifter-processor.js?v=11"
 ├─ cloudflare-storage.js?v=3          (module)  → window.CloudflareStorage (R2 legacy)
 ├─ supabase.js UMD (CDN jsdelivr, defer)
 ├─ supabase-config.js?v=3             (module)  → window.supabaseApp / window.getSupabaseClient
 ├─ modules/worklets.js?v=5            (module)  → loader centralizado de AudioWorklets
 └─ script.js?v=17                     (module)  → router de pestañas + listeners globales
      ├─ nivel de módulo (defer, DOM ya parseado): safeAdd de las líneas 550–619,
      │    carga inicial (622–629) e iniciarAplicacion() → showTab("Config")   [ver §3.1, estado actual]
      └─ DOMContentLoaded → initSupabaseWithRetry (2.º plano) + listeners hasta la línea 548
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
| `modules/vocal-gate-processor.js` | **`?v=3`** en `worklets.js` línea 143 (`AGENTS.md` corregido a `?v=3` el 2026-12-14) |
| `modules/audio-processor-worker.js` | `?v=2` (vía `new URL(…, import.meta.url)` en `audio-controller.js`) |
| `modules/config.js` | `?v=9` |
| `modules/biblioteca.js` | `?v=4` |
| `modules/afinador.js` | `?v=1` |
| `modules/cambiar-tono.js` | `?v=6` |
| `modules/karaoke.js` | `?v=18` |

### 2.2 Imports pelados (sin `?v=`) — **uniformes en todo el repo, sin doble instancia**

| Archivo | Importadores |
|---|---|
| `modules/utils.js` | `script.js`, `config.js`, `biblioteca.js`, `cambiar-tono.js`, `afinador.js`, `estudio.js`, `karaoke.js` |
| `modules/estudio.js` | `script.js` (20×), `biblioteca.js` (2×) |
| `modules/audio-controller.js` | `afinador.js`, `cambiar-tono.js`, `estudio.js`, `karaoke.js` |

> **Anti doble-instancia**: cada archivo debe importarse con el MISMO `?v=` en todos los importadores. Mezclar `./x.js` con `./x.js?v=N` ejecuta el módulo DOS veces. Verificado 2026-12-05: no hay mezclas — todos los `?v=` son uniformes por archivo.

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
- **`biblioteca.js`**: `./estudio.js` (líneas 958, 1056 — "ir al estudio"), `./karaoke.js?v=18` (línea 1291 — `enviarAlMonitorKaraoke`).
- No hay imports dinámicos en `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `afinador.js`, `config.js`.

---

## 3. Índice de funciones por archivo

Firmas reales (grep `^(export )?(async )?function`), ordenadas por línea. `C:` = contexto.

### 3.1 `script.js` (raíz, ~631 líneas)

| Línea | Función | C |
|---|---|---|
| 6 | `export const state = { instrumentalUrl, letraLrc, isRecording }` | estado compartido |
| 32 | `async function cleanupTab(tabId)` | destruye/pausa al salir de una pestaña (destroyKaraoke/destroyAfinador/destroyCambiarTono/destroyConfig; pausa `<audio>` en estudio/biblioteca) |
| 72 | `export async function showTab(tabId)` | router: limpia tab anterior, cambias clases, lazy-import del módulo y su init. Declarada en la 72; expuesta como `window.showTab` en la **71** |
| 192 | `export async function drawKaraokeMonitor(t, f, f2)` | delega en el render de `karaoke.js` (caché `_karaokeRenderPincel`) |
| 211 | `function leerBienvenidaVista()` | lee `localStorage` (`karaokeTrain_bienvenidaVista`) |
| 222 | `function pintarPasoBienvenida()` | pinta paso actual del tour (5 pasos) |
| 241 | `function mostrarBienvenida()` | abre overlay `welcomeOverlay`; expuesta como `window.mostrarBienvenida` (línea 267) |
| 252 | `function ocultarBienvenida(marcarVista)` | cierra overlay (no está expuesta en `window`) |
| 269 | `function iniciarAplicacion()` | log de arranque + bienvenida + `showTab("Config")` |

**Estructura anómala verificada (2026-12-05):** el handler `DOMContentLoaded` (línea 278) **se cierra en la línea 548**; las líneas 550–631 (safeAdd de convertir/auditar karaokes, mics, bienvenida, init inicial y `iniciarAplicacion()`) quedan ejecutándose a **nivel de módulo**. Además, en 546–547 `convertirLineaAPalabra()` se invocó **directamente** dentro de `DOMContentLoaded` (el `safeAdd("convertirALineaAPalabraBtn", …)` desapareció). **Criterio unificado (2026-12-14):** tras aplicar el fix H1 de `AUDITORIA-FLUJO.md`, el bloque 550–631 **queda a nivel de módulo de forma intencional** (verificado: `<script type="module">` es defer, `safeAdd` es idempotente, `initSettings` tiene guarda) — el `safeAdd` perdido de 545–548 se restauró (líneas 534–538) y `convertirLineaAPalabra()` ya solo se ejecuta al hacer clic en el botón. Detalle: ver `AUDITORIA-FLUJO.md` H1.

### 3.2 `modules/utils.js` (126 líneas)

| Línea | Función | C |
|---|---|---|
| 1 | `export function $(id)` | `getElementById` con alias |
| 9 | `export function safeAdd(id, event, handler)` | registra listener **idempotente** (WeakMap por elemento + clave `evento::handler`) — no duplica |
| 31 | `export function confirmDialog(message, {okText, cancelText, danger})` | Promise<boolean>; overlay propio, foco atrapado, Esc/Enter |
| 105 | `export function toast(msg, type, ms)` | notificación flotante (`info/ok/warn/error`), tope 4 en pantalla |

### 3.3 `modules/config.js` (~900 líneas)

Constantes: `AVATAR_CATEGORIES` (línea 35, 74 avatares `assets/avatares/*.png`), `APP_THEMES` (164: oscuro/claro/neon/otono), `KARAOKE_STAGES` (171: 6 escenarios `theme-*` con variables CSS `pv`).

| Línea | Función | C |
|---|---|---|
| 9 | `safeGetItem(key, fallback)` / 12 `safeSetItem(key, value)` | localStorage protegido (try/catch) |
| 130 | `export function showSaveNotification()` | aviso "guardado" |
| 144 | `export function applyAppTheme(theme)` | tema de app (`data-theme`) |
| 154 | `export function saveSetting(key, element)` | persiste ajuste genérico |
| 180 | `syncAppThemeCard(theme)` | marca la card activa de tema |
| 188 | `export function renderAppThemeGrid()` | pinta grid de temas de app |
| 232 | `export function renderKaraokeThemeGrid()` | pinta grid de escenarios de karaoke |
| 268 | `selectKaraokeStage(stageId)` | aplica escenario al monitor |
| 283 | `export function inicializarEscenarioDesdeMemoria()` | restaura escenario (`localStorage`) — llamado al entrar a Karaoke |
| 303 | `export async function initSettings()` | orquesta el tab Config |
| 370 | `storageKeysForUser(user)` / 378 `getUserPrefix(user)` | claves `localStorage` por usuario (P1/P2) |
| 382 | `export function initializeAvatarSelector()` | panel de avatares |
| 403 | `initializeAvatarUserTabs()` | pestañas P1/P2 |
| 450 | `export function switchAvatarCategory(user, categoryKey)` | cambia categoría |
| 457 | `export function renderAvatarGrid(user, categoryKey)` | pinta grid de avatares |
| 555 | `export function selectAvatar(user, character)` | guarda avatar + `notifyAvatarChange` |
| 564 | `loadAvatarFromStorage(user)` / 589 `notifyAvatarChange(user)` | persiste/propaga cambio |
| 600 | `window.getAvatarForUser(user)` | API global leída por `karaoke.js` (devuelve `{avatar, name, userName}` — **no** devuelve `emoji1/emoji2`) |
| 617 | `export async function loadAvailableMics()` | enumera `navigator.mediaDevices` + rellena selects |
| 696 | `export function toggleMic2Visibility()` | muestra/oculta mic 2 |
| 704 | `export function getSelectedMicId(micNumber)` | mic seleccionado (localStorage) |
| 714 | `export function getPentagramTolerance()` | tolerancia pentagrama (dificultad) |
| 727/738 | `getDifficultyLevel()` / `getDifficultyLevelLabel()` | nivel de dificultad |
| 749 | `export function saveMicSelection(micNumber)` | persiste selección |
| 764 | `export async function testMicrophone(micNumber)` | test con medición de nivel (`mic*LevelFill`, `mic*Status`) |
| 843 | `export function stopMicTest(micNumber, uiFeedback)` | detiene test |
| 886 | `export function destroyConfig()` | limpia listeners del tab |
| 894 | `export function initConfig()` | init del tab |

### 3.4 `modules/biblioteca.js` (1337 líneas)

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
| 234/243 | `proyectarItemListaBiblioteca` / `proyectarListaBiblioteca` | recorta a campos ligeres |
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
| 831 | `playLibraryItem(item)` / 884 `pauseLibraryAudio()` / 897 `stopLibraryAudio()` | preview `<audio>` |
| 915 | `downloadLibraryItem(item)` | descarga |
| 935 | `saveManualFileToLibrary()` | subida manual desde el form |
| 1108 | `validateFilesForUpload(files, type)` | valida tipos/tamaño |
| 1158 | `handleFileSelection(e)` | cambio de `input[type=file]` |
| 1212 | `addFileToUploadList` / 1230 `updateFileStatus` | UI de cola de subida |
| 1245 | `setBarraIndeterminada(activa)` / 1250 `updateUploadProgress` | barra de progreso |
| 1260 | `showStatus(message, type)` | mensaje de estado |
| 1281 | `enviarAlMonitorKaraoke(karaokeItem)` | envía ítem al monitor (lazy-importa `karaoke.js?v=18`) |
| 1306 | `clearUploadSelection()` | limpia selección de subida |

### 3.5 `modules/estudio.js` (4232 líneas — el más grande)

**Estado de Tap-Sync:** `tapSyncLines` (45), `tapSyncTimestamps`, `tapSyncModeType` (`"linea"`/`"palabra"`), manager legacy (`tapSyncManager`, línea 3349 expuesto en `window`), persistencia en `sessionStorage` (`persistirTapSync` 327 / `restaurarTapSyncDesdeSession` 348 / `limpiarTapSyncSessionStorage` 375). **Fix H26 (2026-12-14):** 3 cambios en `TapSyncManager` para sincronizar `tapSyncParts` (P1/P2/DUO) entre Manager y legacy: `recordTap()` → `syncToLegacy()`, `saveToStorage()` sin `syncFromLegacy()`, `finish()` → `syncToLegacy()`.

| Línea | Función | C |
|---|---|---|
| 393 | `export function deshacerUltimoTap()` | deshace último tap |
| 425 | `export function editarTiempoPalabraTap(indexPalabra, nuevoStart)` | edita tiempo manual |
| 456 | `export function refreshStudioChecklist()` | checklist pista/voz/letra |
| 471 | `export async function refreshStudioSelectors()` | repobla los 3 selects (tras cambios en Biblioteca) |
| 485 | `export function initEstudio()` | listeners del tab (init una sola vez) |
| 500 | `buildWordTimingFromSegment(seg)` / 516 `splitSegmentsIntoKaraokeLines` | convierte segmentos ↔ líneas |
| 538 | `getMediaErrorDesc(code)` | traduce errores de `<video/audio>` |
| 547 | `export async function loadTrackOptionsInStudio()` | llena select de pistas |
| 572 | `loadSelectedTrackFromLibraryStudio()` | carga pista elegida en `<audio id="player">` |
| 673 | `loadVoiceOptionsInStudio()` / 708 `loadSelectedVoiceFromLibrary()` | select + carga de voz |
| 782 | `loadTextOptionsInStudio()` / 830 `loadSelectedTextFromLibrary()` | select + carga de letra |
| 933 | `export async function applyCorrectedLyrics()` | aplica letra corregida al karaoke |
| 995 | `export function segmentarTextoPlano(texto)` | segmenta texto plano en líneas |
| 1031–1491 | pipeline de análisis de pitch: `isFiniteMidi`, `estimateWordWindowsFromLine`, `decodeAudioBlobToMono`, `getMedianMidi`, `fillMissingMidis`, `frameRms`, `framePeak`, `boostQuietFrame`, `pickWordPitchFrames`, `combineWordMidis`, `detectWordMidi`, `findLineVoicedSpan`, `retimeWordsToSpan`, `retimeLinesToVoicedSpan`, `analyzePitchForTimedWords` | detección de MIDI por palabra (usa `audio-controller`) |
| 1495 | `groupWordsToKaraokeSegments(words)` | agrupa palabras en segmentos de karaoke |
| 1583 | `validarYCorregirTiempos(words, tolerancia)` | corrige tiempos solapados |
| 1757–1960 | utilidades de matching: `normalizarNombreCancion`, `quitarSufijoStem`, `puntuarVozParaKaraoke`, `metadataObjeto`, `mismoArchivoFuente`, `nombreKaraokeCoincide`, `esKaraokeDerivado`, `encontrarVozParaKaraoke`, `lyricsComoArray` | empareja karaoke ↔ pista ↔ voz |
| 1890 | `export function buscarKaraokeExistenteParaPista(allItems, {sourceTrackId, pista, name})` | evita duplicados al procesar |
| 1973 | `flattenKaraokeWords(lyrics)` | aplana lyrics anidados |
| 2071 | `descargarBackupKaraokes(karaokes)` / 2104 `export …Existentes()` | backup JSON |
| 2124 | `setReprocessStatus(text)` | estado de reproceso |
| 2129 | `export async function reprocesarKaraokesExistentes()` | reproceso masivo |
| 2350 | `export async function restaurarBackupKaraokes(file)` | restaura backup |
| 2426 | `export async function startTapSync()` | inicia sesión de taps (carga letra, teclado) |
| 2628 | `restoreTapSyncButtons()` | restaura botones |
| 2634 | `export function handleTapSyncKeypress(e)` | teclado de taps (se registra/remueve con `capture:true`) |
| 2689 | `export function cancelTapSync()` / 2716 `resumeTapSync()` / 2746 `reattachTapKeys()` | control de sesión |
| 2766 | `setCurrentTapPart(part)` | P1/P2/DUO |
| 2772 | `updateTapPartButtonsUI()` | UI de partes |
| 2781 | `export function recordTap()` | registra un tap (guarda en `sessionStorage`) |
| 2828 | `updateTapSyncDisplay()` | progreso visual |
| 2856 | `export function toggleAutoScrollEstudio()` | toggle ON/OFF (retorna estado; lo consulta `script.js` — FIX #6) |
| 2871 | `setBotonesAplicarTaps(trabajando)` | bloqueo de botones |
| 2887 | `export async function finishTapSync()` | aplica taps → lyrics con tiempos + `renderKaraokeLyrics(karaokeSegments)` tras guardar (M1) |
| 4071 | `export async function auditarYCorregirKaraokesExistentes()` | auditoría y corrección masiva de karaokes guardados (B2, M1, A4 aplicados) |
| 3218 | `export function obtenerEstadoTap()` | estado `{index, lines…}` para edición externa |
| 3243/3288 | `validateStateLegacy()` / `finishLegacy()` | caminos legacy |
| 3357 | `export async function autoLoadSelectedInEstudio(type, id)` | auto-carga desde otras vistas |
| 3390 | `hasOptionValue(select, id)` | helper de options |
| 3402 | `convertirKaraokesLineaAPalabraExistentes()` | convierte karaokes existentes de línea a palabra con selección por checkboxes en modal (ya no usa `repetirTodos`) |
| 3791 | `export async function convertirLineaAPalabra()` | conversión de la sesión actual (valida `tapSyncLines` + `tapSyncModeType === "linea"`) |
| 4039 | `export async function auditarYCorregirKaraokesExistentes()` | auditoría masiva de karaokes |

### 3.6 `modules/karaoke.js` (~2700 líneas)

**Estado** (líneas 13–90): segmentos/letras, historiales de pitch (`pitchHistory*`, `smoothedPitch*`), streams (`karaokeStream`, `karaokeStream2`), recorders (`karaokeMediaRecorder`, `karaokeMediaRecorder2`), blobs (`karaokeRecordedBlob*`), promesa `karaokeBlobReadyPromise` (FIX #24: espera el `onstop`), score (`scoreData`), modo dúo (`karaokeDuoSplitMode`, `karaokeDuoP2Active`, `karaokeDuoCombined`), sesiones anti-carrera (`karaokeStartSession`, `karaokeLoopSession`), `window.karaokeMediaRecorder`.

| Línea | Función | C |
|---|---|---|
| 38 | `resetBlobReadyPromise()` | nueva promesa de blob |
| 91 | `export function toggleKaraokeDuoSplitMode()` | alterna modo dúo |
| 114–557 | render del monitor: `obtenerPaleta`, `drawKaraokeMonitor`, `drawRegion`, `getAvatarForUser`, `drawAvatarBlock`, `getActiveSegmentIndex`, `drawLyricsBar`, `setBarWidth`, `updateDuoLevels` | canvas por frame |
| 563–640 | utilidades: `escHtml`, `targetMidiAt`, `accumulateScore`, `starStr`, `summarizeScore`, `renderScoreboard` | puntuación |
| 665/671 | `buildMicConstraints(micId)` / `requestMicStream(micId)` | `getUserMedia` con manejo de errores |
| 695 | `export function rmsOfAudioBuffer(buffer)` | RMS global |
| 706 | `export function singingRmsOfBuffer(buffer)` | **RMS p90** por ventanas 100 ms (ignora silencios) |
| 733 | `export function computeVoiceNormGain(buffer)` | ganancia ESTÁTICA → `VOICE_WORK_RMS` (0.06), tope ×16 |
| 739 | `peakOfBuffer` / 754 `applyStaticGain` | pico / ganancia fija in-place |
| 766 | `combineDuoVoiceBlobs(blob1, blob2)` | mezcla WAVs P1+P2 con balance (+12 dB al más bajito) |
| 866 | `revokePreviewUrl()` | revoca objectURL |
| 878 | `buildVoiceCleanupChain(ctx, sourceNode)` | **EQ anti-tubo**: highpass 90 Hz (Q 0.707) → peaking 280 Hz −3.5 dB → peaking 3500 Hz +2 dB |
| 902 | `renderVoicePreview(ctx, decoded, withGate)` | render de preview (norm + EQ + gate + 0.55) |
| 930 | `applyVoiceCleanupToBlob(blob)` | aplica cadena de limpieza a blob (gate en contexto propio) |
| 974 | `publishVoicePreview(blob, enableMix)` / 1003 `discardKaraokeVoicePreview()` | preview en DOM |
| 1024–1124 | `duoStatus`, `clearFinalizeWatchdog`, `tryFinalizeDuoVoice`, `scheduleFinalizeWatchdog`, `logStreamInfo`, `setKaraokeStartEnabled`, `abortKaraokeStartError` | control de sesión dúo |
| 1130 | `export async function startKaraokeRecording()` | **orquesta la grabación**: limpia sesiones anteriores, priming de pista (mute→play→pause→0), `getUserMedia` por mic, MediaRecorders, rAF `loop` |
| 1563/1574 | `programarLoop(sesion)` / `loop(sesion)` | bucle por frame: pitch (autocorr vía analyser) + render + score |
| 1673 | `releaseKaraokeCaptureStreams()` | `track.stop()` + cierra ctx de captura |
| 1684 | `export function stopKaraokeRecording()` | para recorders, publica blob vía promesa |
| 1798 | `clearMixResult()` | limpia resultado de mezcla |
| 1807 | `export function destroyKaraoke()` | **destrucción total del tab** (llamada por `cleanupTab`) |
| 1824 | `restartKaraokeRecording()` | reinicia toma |
| 1853 | `syncKaraokeMonitor(currentTime)` | sincroniza monitor con la pista (`window.syncKaraokeMonitor`) |
| 1860–2166 | normalización de letras: `normalizeKaraokeSegments`, `groupWordsByLineIntoSegments`, `groupFlatWordsIntoSegments`, `createSegmentFromWords`, `ensureTextLineTimings` | segmentos → tiempo |
| 2168/2174 | `cargarLetrasEnMonitor()` / `export async function loadKaraokeSong(id)` | carga canción (pista + letras + select) |
| 2287 | `loadTrackOptionsInKaraoke()` | llena select de pistas karaoke |
| **2314** | **`export async function mixKaraoke()`** | **mezcla offline** — ver §5 |
| 2608 | `limpiarVariablesMonitor()` | reset de variables |
| 2636/2665 | `renderKaraokeLyrics(segments)` / `updateKaraokeHighlight(currentTime)` | pinta/resalta letras (expuestos en `window`) |
| | **Fix dibujo B1–B6 / M2–M6 (2026-12-14):** `ensureTextLineTimings` guarda temprana contra `duration` no válida; `groupFlatWordsIntoSegments` `hasRealStart` robusto (`w.start > 0`); `getActiveSegmentIndex` límites excluyentes (`currentTime < en`); `drawRegion` baseline dinámica del texto (`y + Math.min(h/2+2, pHeight/2-2)`); removida llamada prematura a `ensureTextLineTimings` en `loadKaraokeSong` antes de `loadedmetadata`. |

### 3.7 `modules/afinador.js` (1261 líneas)

| Línea | Función | C |
|---|---|---|
| 43–102 | `resetHPF`, `aplicarPasoAlto(buffer, sampleRate, corteHz)`, `resetSustain`, `getSfxCtx`, `stopGuideTone` | audio de guía + filtro paso alto (HPF_CUTOFF_HZ) |
| 114 | `export async function playGuideTone(freq, seconds)` | tono guía |
| 153 | `export async function playCheckSound()` | sonido de acierto |
| 189–221 | `getTargetNoteLabel`, `setGuideMessage`, `cancelGuideFlow`, `repeatGuideSound` | UI de guía |
| 270 | `frequencyToCentsOff(freq, targetFreq)` | desvío en cents |
| 274/287/293/302 | `export noteToFrequency`, `export frequencyToMidi`, `export midiToNoteName`, `export frequencyToNoteName` | **utilidades musicales re-exportadas a estudio.js** |
| 865 | `export async function toggleRecording()` | inicia/detiene el afinador (botón `recordBtn`) |
| 910–1068 | `resetAfinadorUI`, `startAfinador`, `onTargetNoteChanged`, `bindAfinadorSelectors`, `export initAfinadorUI`, `export destroyAfinador`, `stopAfinador` | ciclo de vida del tab |
| 1107 | `async function runPitchDetectionLoop(pitchBuffer)` | bucle de detección + dibujo de aguja |

### 3.8 `modules/cambiar-tono.js` (~680 líneas)

| Línea | Función | C |
|---|---|---|
| 11/65 | `export initCambiarTono` / `destroyCambiarTono` | ciclo de vida del tab |
| 65/78/82 | `getNetSemitones()`, `getPitchRatio()`, `onPitchSelectsChange()` | semitonos → ratio |
| 103 | `export async function loadPitchKaraokeOptions()` | llena select de karaokes |
| 134 | `export async function loadSelectedPitchKaraoke()` | carga karaoke elegido |
| 258 | `audioWorkletNoSoportado()` | aviso sin AudioWorklet |
| 268 | `export async function playPitchShifted()` | reproducción **en vivo** con `pitch-shifter-processor` |
| 351 | `export function stopPitchShifted()` | detiene + limpia nodos |
| 379 | `export function audioBufferToWavBlob(buffer)` | WAV encoder |
| 431 | `export async function savePitchShiftedToLibrary()` | guarda resultado |
| 551 | `export async function sendPitchShiftedToKaraokeMonitor()` | envía al monitor karaoke |
| 580 | `export async function renderPitchShiftOffline(audioBuffer, semitones, onProgress)` | **render offline** del shift (para guardar) |
| 659 | `trimAudioBufferFront(buffer, skip)` | recorte de silencio inicial |

### 3.9 `modules/audio-controller.js` (~360 líneas)

Singleton con Worker (`audio-processor-worker.js?v=2`), promesas pendientes con timeout (`execute(command, data, transferables, timeoutMs=60000)`), `rejectAllPending(error)` (línea 58), `terminate()` (261).

| Línea | Método/Fun. | C |
|---|---|---|
| 4 | `export class AudioProcessorController` | wrapper RPC al Worker |
| 272 | `export function getAudioController()` | singleton (no se destruye en flujos normales — FIX #17) |
| 279 | `export function destroyAudioController()` | cierre (uso excepcional) |
| 290 | `export function interleave(inputL, inputR)` | intercalado para WAV |
| 307 | `export function exportStereoWav(audioBuffer)` | WAV en el hilo principal |
| — | métodos: `mixAudio`, `detectPitch`, `encodeWavToBlob`, `applyGain`, `applyLowPassFilter`, `detectSilence`, `normalizeAudio`, `processInChunks` | delegados al Worker |

### 3.10 `modules/audio-processor-worker.js` (478 líneas)

`class AudioProcessor` (Worker): `mixAudioBuffers(buffers, gains)` (19), `detectPitch(buffer, sampleRate)` (74 — autocorrelación), `processAudioInChunks` (217), `applyGain` (236), `applyLowPassFilter` (252), `detectSilence` (283), `normalizeAudio` (298), `encodeWav(channels, sampleRate, nChannels)` (328).

### 3.11 `modules/worklets.js` (164 líneas) — loader centralizado

| Línea | Función | C |
|---|---|---|
| 50 | `resolveWorkletUrl(globalKey, relativePath)` | prioriza `window.__PITCH_WORKLET_URL__` |
| 71 | `addModuleOnce(audioContext, url, processorName)` | `addModule` **idempotente** por (ctx, url) vía WeakMap + timeout 15 s + tolerancia a "name already used" |
| 128 | `export async function loadPitchShifterProcessor(ctx)` | pitch-shifter (`?v=11`) |
| 142 | `export async function loadVocalGateProcessor(ctx, timeoutMs = 15000)` | vocal-gate (`?v=3`); `timeoutMs` parametrizable (karaoke.js pasa 4000 para la vista previa interactiva) |
| 154 | `export function createVocalGateNode(ctx, channels)` | `AudioWorkletNode` del gate |

### 3.12 Worklets (corren en hilo de audio)

- **`pitch-shifter-processor.js`** (337 líneas): port de olvb/**phaze** (Unlicense) — phase vocoder Laroche-Dolson *region-shift*. Const: `BLOCK_SIZE=2048`, `HOP_SIZE=128`, `NB_OVERLAPS=16`, `BOOST=2.0`. Clases: `genHannWindow(length)` (25), `FFTImpl` (33), `PitchShifterProcessor extends AudioWorkletProcessor` (86). Param: `pitchRatio`; passthrough si `|ratio−1| < 0.0001`. FFT forward con signo **+1** (convención de fft.js).
- **`vocal-gate-processor.js`** (138 líneas): `class VocalGateProcessor` (39). Constantes: `UMBRAL_DB=-32`, `PISO_DB=-18`, `RATIO=2.5`, `ATTACK_S=0.01`, `RELEASE_S=0.25`, `HOLD_S=0.12`, `G_ATTACK_S=0.02`, `G_RELEASE_S=0.25`. Expansor por RMS con ganancia suavizada; fallback sin gate en `mixKaraoke` si `addModule` falla.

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

`index.html` define **6** `<section class="tab">`: `afinador` (88), `estudio` (161), `biblioteca` (322), `karaoke` (387), `config` (467, inicial), `cambiar-tono` (585); más el overlay `welcomeOverlay` (tour de 5 pasos `data-paso="0..4"`, no es `.tab`).

### 4.2 IDs por pestaña (de los ~147 del HTML; los más usados)

- **Global/sidebar:** `btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke`, `toastBox` (creado por `toast()`).
- **Bienvenida:** `welcomeOverlay`, `welcomeContador`, `welcomePrevBtn`, `welcomeOmitirBtn`, `welcomeNextBtn`, `welcomeStartBtn`, `verBienvenidaBtn`.
- **Afinador:** `agujaCanvas`, `targetNote`, `currentNoteDisplay`, `centsDisplay`, `guideText`, `repeatGuideBtn`, `recordBtn`, `afinadorDifficulty`.
- **Estudio:** `studioChecklistCard` (`checkPista/checkVoz/checkLetra`), `studioTrackSelect`, `loadStudioTrackBtn`, `player`, `studioStatus`, `voiceLibrarySelect`, `loadSelectedVoiceBtn`, `selectedVoicePlayer/Status`, `textLibrarySelect`, `loadSelectedTextBtn`, `selectedTextContainer/Status`, `lyricsText`, `applyCorrectedLyricsBtn`, bloque Tap-Sync completo: `tapSyncSection`, `toggleAutoScrollBtn`, `tapSyncMethodSelect`, `tapSyncSourceSelect`, `tapSyncStatus`, `startTapSyncBtn`, `cancelTapSyncBtn`, `tapSyncActive`, `tapPartP1Btn`/`P2`/`Duo` (+`data-testid` `tap-part-*`), `tapCurrentLine`, `tapProgress`, `tapBeatBtn`, `editarTiempoInput`, `aplicarEditarTiempoBtn`, `deshacerTapBtn`, `tapSyncResult`, `applyTapSyncBtn`, `redoTapSyncBtn`, `convertirALineaAPalabraBtn`, `convertirKaraokesLineaAPalabraBtn`, `convertirKaraokesStats`, `auditarKaraokesExistentesBtn`, `auditarKaraokesStats`.
- **Biblioteca:** `librarySearchInput`, `clearLibrarySearchBtn`, `selectLibraryFileBtn`, `libraryFileInput`, `libraryFileChosenText`, `libraryFileType`, `uploadProgressContainer/Bar/Text`, `uploadFilesList`, `uploadOptions`, `saveLibraryFileBtn`, `clearUploadBtn`, `uploadStatus`, `libraryCount`, `libraryList`, `bibliotecaStats`.
- **Karaoke:** `karaokeTrackSelect`, `karaokeDuoSplitToggleBtn` (+`data-testid`), `karaokeStartBtn`, `karaokeStopBtn`, `karaokeRestartBtn`, `karaokeCanvas`, `karaokeStatus`, `karaokeScore`, `karaokeMonitorChk`, `karaokeMonitorVol`, `karaokeTrack` (`<audio>`), `karaokeSoloMicIndicator`, `karaokeMic1Level`, `karaokeDuoIndicator`, `karaokeDuoMic1Level/2`, `karaokeVoicePlayer`, `karaokeMixBtn`, `karaokeMixResult`. (El teleprompter de letras **no tiene contenedor DOM**: se dibuja en el canvas vía `drawLyricsBar`; el antiguo ID `karaokeLiveLyrics` fue eliminado — ver `AUDITORIA-FLUJO.md` H25.)
- **Config:** `verBienvenidaBtn`, `avatarUserPanelP1/P2`, `avatarCategoryTabsP1/P2`, `avatarGridP1/P2`, `micCount`, `refreshMicsBtn`, `mic1Select`, `mic1LevelFill`, `mic1Status`, `testMic1Btn`, `stopMic1TestBtn`, `mic2Group`, `mic2Select`, `mic2LevelFill`, `mic2Status`, `testMic2Btn`, `stopMic2TestBtn`, `themeGrid`, `karaokeThemeGrid`.
- **Cambiar tono:** `pitchKaraokeSelect`, `loadPitchKaraokeBtn`, `pitchLoadStatus`, `pitchSemitones`, `pitchCurrentDisplay`, `pitchPlayBtn`, `pitchStopBtn`, `pitchPlayStatus`, `pitchSaveName`, `pitchSaveBtn`, `pitchSendToKaraokeBtn`, `pitchSaveStatus`.
- **Dinámicos:** `saveMixToLibBtn` (creado en `mixKaraoke`), `file-<i>-<nombre>` (cola de subida), `confirm-*` (diálogos).

### 4.3 Globales `window.*` (acoplamiento entre módulos)

| Global | Origen | Consumidor |
|---|---|---|
| `window.__PITCH_WORKLET_URL__` | `index.html` | `worklets.js` |
| `window.showTab` | `script.js:71` | HTML/otros |
| `window.mostrarBienvenida` | `script.js:267` | botón Config |
| `window.supabaseReady` | `script.js` | estado de conexión |
| `window.supabaseApp` / `getSupabaseClient` | `supabase-config.js` | `biblioteca.js`, `cloudflare-storage.js` |
| `window.CloudflareStorage` | `cloudflare-storage.js` | storage R2 legacy |
| `window.getAvatarForUser` | `config.js:600` | `karaoke.js` (con caché local) |
| `window.karaokeMediaRecorder` | `karaoke.js` | `script.js` (evita pintar durante grabación) |
| `window.syncKaraokeMonitor` / `updateKaraokeHighlight` / `renderKaraokeLyrics` / `cargarLetrasEnMonitor` | `karaoke.js` | `script.js` (timeupdate), `estudio.js` |
| `window.tapSyncManager` / `segmentarTextoPlano` | `estudio.js:3348-3349` | debug/externo |
| `window.activeTapPlayer` | `estudio.js` | preview de taps |

---

## 5. Flujos de datos de audio

### 5.1 Grabación karaoke (en vivo)

```
click "Iniciar" → startKaraokeRecording()  [karaoke.js:1130]
 1. `karaokeStartInFlight` guard + `++karaokeStartSession / ++karaokeLoopSession`  (mata rAF anterior, cierra ctx previo; bloquea arranques concurrentes Iniciar/Reiniciar)
 2. Priming de la pista (FIX K1): volume=0 → play() → pause() → currentTime=0 → volume=0.5
 3. getUserMedia por mic (requestMicStream con buildMicConstraints(getSelectedMicId(n)))
 4. MediaRecorder(s): P1 (+P2 si dúo) → chunks; window.karaokeMediaRecorder expuesto
 5. rAF loop(sesion): pitch por analyser → drawKaraokeMonitor + accumulateScore
 6. stop → onstop publica karaokeRecordedBlob vía karaokeBlobReadyPromise (FIX #24)
    · Dúo: combineDuoVoiceBlobs → publishVoicePreview (limpieza + preview)
Destrucción: releaseKaraokeCaptureStreams() (track.stop + close), destroyKaraoke() al salir del tab
```

### 5.2 Mezcla offline (`mixKaraoke`, karaoke.js:2314)

`mixKaraoke()` lleva guard de reentrada (`if (btn?.disabled) return;`) y `btn.disabled = true` inmediato al inicio, con `try/finally` que re-habilita el botón también en retornos tempranos (validaciones).

```
OfflineAudioContext (decode) → buildMixRender(ctx, withGate):
  PISTA:  bufferSource → trackGain (valor adaptativo 0.3–1.2 según RMS, fórmula línea 2448) → destination
          (SIN compresor de pista: comprimirla causaba bombeo — decisión documentada)
  VOZ:    bufferSource → voiceNorm (computeVoiceNormGain, estático ×0.25–16, target 0.06)
       → buildVoiceCleanupChain: highpass 90 Hz → peaking 280 Hz −3.5 → peaking 3500 Hz +2
       → [vocal-gate-processor (worklet, ?v=3)  |  fallback: sin gate]
       → DynamicsCompressor (−16, knee 12, ratio 2.5, attack 5 ms, release 300 ms)
       → voiceGain 0.55 → destination
  Render → normalización estática de máster (peak → ×0.25–4 hacia 0.89 = −1 dBFS) → encodeWavToBlob
  finally: cierra contextos; botón se rehabilita
```
> Nota: los valores anteriores coinciden con el código actual (verificado 2026-12-05/14). `AGENTS.md` quedó **alineado con esta cadena el 2026-12-14** (antes describía una versión antigua: gate −24/−50, compresor −18/ratio 4/gain 0.65, pista compresor −14 — ver `AUDITORIA-FLUJO.md` H24).

### 5.3 Cambiar tono

- **En vivo**: `playPitchShifted()` → `loadPitchShifterProcessor(ctx)` (worklet `?v=11`) → `AudioWorkletNode` con `pitchRatio = 2^(semitonos/12)`.
- **Offline**: `renderPitchShiftOffline()` → mismo worklet en `OfflineAudioContext` → WAV → biblioteca.

### 5.4 Afinador

`toggleRecording()` → `getUserMedia` → analyser → `runPitchDetectionLoop` (autocorr) → aguja/`centsDisplay` + `playGuideTone`.

### 5.5 Estudio (análisis de letra)

Carga pista/voz/letra → `analyzePitchForTimedWords` (detectWordMidi por palabra vía `audio-controller` Worker) → `validarYCorregirTiempos` → Tap-Sync (manual/automático) → `finishTapSync` → lyrics con tiempos → `saveToLibrary`/Supabase.

### 5.6 Cadena de datos Supabase

`script.js` (retry 8×) → `biblioteca.initSupabase()` → `window.getSupabaseClient()` (Proxy perezoso de `supabase-config.js`) → todo I/O de biblioteca pasa por `biblioteca.js` (única puerta). **Pendiente**: proxy `/api/db/*` en Vercel para el warning CORS de `Authorization` (opción elegida, no implementada).

---

## 6. Reglas de cache-busting (`?v=`) — resumen operativo

> **Fuente canónica:** `AGENTS.md` (sección «Cache-busting»). Si este resumen difiere de allí, **manda `AGENTS.md`**.

1. `vercel.json` envía `Cache-Control: no-cache, must-revalidate` para `*.js`, `*.css`, `*.html` y `/` → el navegador revalida cada carga. **No hay que subir `?v=` al editar**; los `?v=` existentes quedan por consistencia/legacy (inofensivos).
2. No agregar `?v=` a imports nuevos si el resto del repo usa ruta pelada para ese archivo (uniformidad > versión).
3. Si se versiona un archivo, usar el MISMO `?v=` en **todos** los importadores (estáticos y dinámicos, incluido `index.html` y `new URL(...)` de workers/worklets).
4. `scripts/pitch-harness.cjs` (`npm.cmd test`) no depende de `?v=`.

---

## 7. Infraestructura y deploy

- **Vercel**: repo público `GlinTob/KaraokeTrain` → Vercel. **El usuario sube los cambios él mismo** (no hay git/gh local ni credenciales). No commitear/pushear salvo petición explícita.
- **CSP** (`vercel.json`): `script-src` incluye 2 hashes `sha256` (los inline scripts de `index.html`) + `cdn.jsdelivr.net`; `connect-src` permite `*.supabase.co`, `*.workers.dev`, `*.r2.dev`, Google Fonts; `worker-src 'self' blob:`; `Permissions-Policy: microphone=(self)`.
- **Supabase**: `@supabase/supabase-js@2.44.4` UMD por CDN con `integrity` + `crossorigin`. Claves vía `.env` en build (no en repo).
- **Cloudflare**: `cloudflare-worker.js` + `wrangler.toml` = storage R2 legacy (infra aparte). `cloudflare-storage.js` es el cliente en el navegador.

---

## 8. Recursos

- `assets/avatares/*.png`: **74 PNG**, referenciados 74 veces en `config.js` — **coinciden 1:1** (sin faltantes ni huérfanos, verificado 2026-12-05).
- No hay carpeta de imágenes más allá de `assets/avatares/` (íconos = emoji/Unicode en UI).

---

## 9. Gotchas verificados (2026-12-05)

1. **`npm.cmd`**: `npm` desde PowerShell falla por `npm.ps1` (policy) — canónico en `AGENTS.md` Gotchas.
2. **`separador/`**: `.venv` Python (torch/einops) — no escanear, no commitear; canónico en `AGENTS.md`.
3. **`.env`**: secretos Supabase — nunca loguear ni incluir (`.gitignore` lo cubre); canónico en `AGENTS.md`.
4. **Módulos eliminados** (sep-2026): `vocal-processor.js`, `vocal-settings.js`, `liveAudioService.js` — **sin referencias residuales** en el código (grep 2026-12-05: 0 coincidencias). No reintroducir.
5. **CORS Supabase** → opción elegida: proxy `/api/db/*` en Vercel (NO implementado aún; no insistir con otras vías) — canónico en `AGENTS.md` (detalle en §5.6).
6. **`AGENTS.md` alineado (2026-12-14):** `vocal-gate ?v=3`, sin `EMOJI_OPTIONS` y cadena `mixKaraoke` real (antes describía versiones antiguas — ver `AUDITORIA-FLUJO.md` H24). Gap `emoji1/emoji2` **cerrado el 2026-12-14**: emojis fijos por decisión (P1 `⚛️/🤖`, P2 `🐱/🤔`) hardcodeados en `drawAvatarBlock()` de `karaoke.js` (ver §4 de AUDITORIA).
7. **Estructura rota en `script.js`** (líneas 545–548): el handler `DOMContentClosed` cierra antes de tiempo y `convertirLineaAPalabra()` se ejecuta en cada carga; el botón `convertirALineaAPalabraBtn` quedó sin listener. **Fix aplicado** (2026-12-14, ver `AUDITORIA-FLUJO.md` H1).
8. **Verificación local**: `node --check` pasa en los 15 `.js` de la raíz/`modules` (2026-12-05) — recuerda que `node --check` valida sintaxis, no este tipo de errores estructurales (el punto 7 pasa `node --check`).
9. **Worklets sin browser**: `npm.cmd test` → `scripts/pitch-harness.cjs`. Criterios sano: pitch ≈ `f0·ratio` (± ~4 Hz), ripple < ~2 %, sin NaN. Tests auditivos (micrófono) los hace el usuario.
10. **`tapSyncParts` no se guardaba (H26, 2026-12-14)**: `TapSyncManager.recordTap()` actualizaba su estado interno pero no sincronizaba a legacy `tapSyncParts`; `saveToStorage()` llamaba `syncFromLegacy()` antes de guardar (sobrescribiendo estado correcto con legacy vacío); `finish()` no sincronizaba al terminar. Resultado: `finishTapSync()` leía `tapSyncParts` legacy y todos los taps caían en "P1". Fix: 3 cambios quirúrgicos (ver `AUDITORIA-FLUJO.md` H26).
11. **Dibujo de barras/letras en pentagrama (B1–B6, M2–M6, 2026-12-14):** (B1) `ensureTextLineTimings` repartía uniformemente si `track.duration` no estaba listo → guarda temprana si `totalDuration` no es finito/>1; llamada prematura en `loadKaraokeSong` eliminada. (B3) `ensureTextLineTimings` podía destruir ajustes de `retimeLinesToVoicedSpan` → mitigado por B1. (B4) `drawRegion` texto con offset fijo `y+5` → baseline dinámica `y + Math.min(h/2+2, pHeight/2-2)`. (B5) `getActiveSegmentIndex` límites inclusivos → excluyentes (`currentTime < en`). (B6) `groupFlatWordsIntoSegments` `hasRealStart` con `(w.start||0)!==0` → `Number.isFinite(w.start) && w.start > 0`. (M1) `finishTapSync()`, `convertirKaraokesLineaAPalabraExistentes()`, `auditarYCorregirKaraokesExistentes()` llaman `renderKaraokeLyrics(karaokeSegments)` tras `updateLibraryItemsFromSupabase()`.
12. **Auditoría y corrección de karaokes (A1–A5, 2026-12-14):** (A1) `flattenKaraokeWords` dejaba `renglon: null` en palabras sin renglón cuando `todasConRenglon` era true → asigna renglones por gaps temporales (>1.5s). (A2) `validarYCorregirTiempos` no garantizaba `end > start` al final → paso 9 de saneamiento final. (A3) `groupWordsToKaraokeSegments` no validaba `end > start` en palabras normalizadas → forzar `end = start + 0.3` si es necesario. (A4) `auditarYCorregirKaraokesExistentes` no actualizaba `tapModeStyle` → establece `"palabra"` tras corregir un karaoke en modo "línea". (A5) `descargarBackupKaraokes` omitía campos críticos → añade `type, date, file_url, file_path, metadata` al payload.
13. **Dibujo de barras/letras — centrado y karaokes viejos (B7–B8, 2026-12-14):** (B7) `drawRegion` usaba `textBaseline = "alphabetic"` + offset fijo → texto desalineado; ahora `textBaseline = "middle"` y Y = centro exacto de la barra. (B8) `ensureTextLineTimings` destruía tiempos reales de palabras individuales al solo verificar `span` de segmentos → ahora también verifica `hasVariedWordTimes` de palabras. `normalizeKaraokeSegments` no creaba `words[]` para segmentos vacíos → ahora divide `seg.text` en palabras con tiempos proporcionales.
14. **`auditarYCorregirKaraokesExistentes` convierte modo Línea a Palabra (A6, 2026-12-14):** ahora detecta karaokes en modo "línea" (`tapModeStyle === "linea"` o sin definir) aunque no tengan problemas de tiempo, y los incluye en el flujo de corrección cambiando `tapModeStyle` a `"palabra"` al guardar. El diálogo de confirmación muestra cuántos se convertirán.
15. **Botón "Convertir a palabra" con selección por checkbox (2026-12-14):** se reemplazó el checkbox "Repetir proceso a todos los karaokes" y el botón "Convertir karaokes existentes" por un único botón "Convertir a palabra". Al hacer clic se abre un modal con checkboxes (uno por karaoke con letras) donde el usuario elige cuáles reprocesar. Por defecto están marcados los de modo Línea. `script.js` llama a `convertirKaraokesLineaAPalabraExistentes()` sin parámetros; `estudio.js` muestra el modal y procesa solo los seleccionados. Nueva función privada `seleccionarKaraokesParaConvertir()` en `estudio.js`.
16. **Punto de voz con feedback de afinación (B9, 2026-12-14):** `drawRegion` en `karaoke.js` ahora rastrea la palabra activa durante el loop de dibujo y colorea el punto de voz: verde si está afinado con la nota objetivo, naranja si está desafinado, color del trail si no hay palabra activa. También se dibuja un pequeño indicador de la nota objetivo debajo del punto.
17. **Sensibilidad de micrófono reducida (B10, 2026-12-14):** cuatro cambios para que los mics no capten tanto ruido ambiente: (1) `MIC_SILENCE_THRESHOLD` subido de 0.005 a 0.015; (2) `pitchInputGain` bajado de 3 a 2 para P1 y P2; (3) añadido `PITCH_RMS_THRESHOLD = 0.01` y `quickRms()` para no llamar a `detectPitch` cuando el mic está en silencio/ruido bajo; (4) `UMBRAL_DB` del vocal-gate subido de -38 dB a -32 dB para atenuar más el ruido en el mix final. Archivos: `karaoke.js` y `vocal-gate-processor.js`.
18. **Barras gigantes en pentagrama tras convertir a palabra (B11, 2026-12-14):** `ensureTextLineTimings()` sobrescribía start-end reales con distribución uniforme por línea, creando barras gigantes y destruyendo silencios entre palabras. Fix en `modules/karaoke.js`: (a) `ensureTextLineTimings` respeta start-end reales segmento por segmento (no todo o nada): si un segmento tiene `words[]` con start y end finitos en todas sus palabras, se deja intacto; solo los segmentos sin tiempos reales se reparten uniformemente; (b) `normalizeKaraokeSegments` usa duración fija 0.3 s por palabra cuando un segmento no tiene `words[]`, en vez de repartir proporcionalmente `segEnd - segStart` (que creaba barras de toda la línea); (c) `drawRegion()` pinza el ancho máximo de cada barra a 4 s como defensa en profundidad.
19. **Duración máxima por palabra al guardar (B12, 2026-12-14):** `groupWordsToKaraokeSegments()` en `estudio.js` respetaba el `end` de cada palabra tal cual, incluso cuando el análisis de límites RMS al convertir karaoke viejo asignaba `end` varios segundos después del `start`, creando barras gigantes al guardar en Supabase. Fix: agregado `MAX_WORD_DURATION = 2.0` en `groupWordsToKaraokeSegments`; si `end - start > 2 s`, se recorta `end = start + 2.0`. Se aplica tanto en `convertirKaraokesLineaAPalabraExistentes` como en `convertirLineaAPalabra`.

---

## 10. Cómo mantener este documento

- **Actualizar índice** tras agregar/quitar funciones o archivos: greps `^(export )?(async )?function \w+` e `import` en los archivos tocados; editar solo la subsección.
- **Documentar flujo** de un módulo: leer solo los 2–3 archivos del flujo y enriquecer la sección correspondiente.
- **Prohibido** leer el repo completo; **exclusiones**: `separador/`, `.git/`, `.opencode/`, `.env`.
- Redactar siempre en **español neutro**.
