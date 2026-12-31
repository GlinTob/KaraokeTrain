# Mapa Arquitectónico de KaraokeTrain (ARQUITECTURA.md)

Este documento detalla la estructura, funcionamiento y flujo de datos de todos los componentes de KaraokeTrain. Se mantiene sincronizado con `AGENTS.md` y con el informe de auditoría `AUDITORIA-FLUJO.md`.

---

## Sección 1: Funcionamiento (Archivos de Interfaz y Lógica de Módulos)

Cada pestaña de la app tiene su propio módulo bajo `modules/` y se carga de forma lazy desde `script.js` mediante import dinámico con versión (`?v=N`). Cada pestaña expone una función `destroyX()` para limpieza al salir (regla de `AGENTS.md`).

---

### 1.1 `index.html`

**Propósito:** Estructura HTML principal de la aplicación SPA.

**Componentes:**
- Overlay de bienvenida interactivo (tour guiado de 5 pasos para primeros usuarios).
- Barra lateral de navegación (`.sidebar`) con botones: Config, Biblioteca, Estudio, Afinador, Cambiar Tono, Karaoke. Cada botón incluye un icono `<span class="nav-icon nav-icon-*" aria-hidden="true"></span>` (solo `<span>` interno, vacío; el dibujo se resuelve con CSS `::before` y no lleva emoji). Los ids de los botones no cambian porque los referencia el enrutador en `script.js`.
- Contenedores de pestañas (`.tab`) para cada módulo funcional.
- Canvas principal de monitoreo para Karaoke (`#karaokeCanvas`) y Afinador (`#agujaCanvas`).
- Carga diferida de scripts principales y configuración runtime para Supabase y Cloudflare R2.

**Variables globales inyectadas (`env-config.js?v=1`, script clásico en `<head>`):**
> Antes eran un `<script>` inline en `index.html`. La CSP de `vercel.json`
> (`script-src 'self'` + hashes SHA-256) lo bloqueaba en cuanto su contenido
> cambiaba, y la app arrancaba en producción SIN Supabase ni token R2
> ("Supabase configuration missing" ×8 reintentos). Al ser archivo externo,
> `'self'` lo permite siempre y ya no hay hashes que sincronizar.

- `window.VITE_SUPABASE_URL` — URL del proyecto Supabase.
- `window.VITE_SUPABASE_ANON_KEY` — clave anónima de Supabase (pública por diseño; la protección real es RLS).
- `window.VITE_CLOUDFLARE_R2_BASE_URL` — base URL del Worker de Cloudflare R2.
- `window.CLOUDFLARE_UPLOAD_TOKEN` — token Bearer para `/api/upload`, `/api/delete` y `/api/list`. Aviso: ver nota de seguridad abajo.
- `window.CLOUDFLARE_R2_CONFIG` — configuración de subida a R2.

**Nota de seguridad (token R2 expuesto):** `CLOUDFLARE_UPLOAD_TOKEN` viaja en un archivo estático público, así que cualquier visitante puede leerlo y subir/borrar objetos del bucket (el propio `wrangler.toml` lo llama SECRETO). Mitigación a corto plazo: rotarlo periódicamente con `npx wrangler secret put UPLOAD_TOKEN` y actualizar `env-config.js`. Solución de fondo: que el Worker autentique con el JWT de sesión de Supabase del usuario (o proxy serverless en Vercel) en lugar de un token fijo compartido con el navegador.

**Imports de scripts:**
- `env-config.js?v=1` — configuración runtime (clásico, sincrónico en `<head>`; los módulos son diferidos, así que siempre corre antes).
- `cloudflare-storage.js?v=7` — cliente de almacenamiento Cloudflare (módulo).
- Supabase CDN (UMD, `defer`).
- `supabase-config.js?v=3` — configuración de cliente Supabase (módulo).
- `modules/worklets.js?v=7` — cargador centralizado de AudioWorklet (módulo).
- `script.js?v=28` — enrutador y punto de entrada principal (módulo).

---

### 1.2 `script.js` (665 líneas)

**Propósito:** Enrutador dinámico (`showTab`), gestor de carga perezosa (lazy load) de pestañas con control de secuencia anti-carreras (`navSeq`), limpieza al salir de pestañas (`cleanupTab`) y punto de entrada (`DOMContentLoaded`).

**Limpieza de codificación:** Los mensajes de consola con mojibake (secuencias UTF-8 malinterpretadas en `console.log`/`console.warn`/`console.error`) se sustituyeron por texto plano entre corchetes (ej. `[Navegación]`, `[Error]`, `[Lazy Load]`). Los `toast()` de error y el `textContent` del botón Auto-scroll se corrigieron a texto plano sin símbolos corruptos.

**Estado global:**
- `state` — `{ instrumentalUrl, letraLrc, isRecording }`.
- `currentTabId` — id de la pestaña activa.
- `navSeq` — token de navegación para abortar inits tardíos cuando hay clics rápidos entre pestañas.
- `tabsIniciados` — `Set` de pestañas ya inicializadas (evita duplicar listeners al re-entrar).

**Funciones clave:**

| Función | Descripción |
|---|---|
| `cleanupTab(tabId, navAhora)` | Limpieza al salir de un tab. Importa dinámicamente el módulo correspondiente y llama a su `destroyX()` si existe. Soporta: `karaoke` (`destroyKaraoke`), `afinador` (`destroyAfinador`), `cambiar-tono` (`destroyCambiarTono`), `config` (`destroyConfig`), `estudio` (`destroyEstudio`), `biblioteca` (`pauseLibraryPreviews`, `cancelPendingSearch`). Incluye chequeo `navAhora !== navSeq` para abortar si cambió la navegación durante los awaits. |
| `showTab(tabId)` | Enrutador principal. Incrementa `navSeq`, llama a `cleanupTab` del tab anterior, activa el tab destino, importa y ejecuta el `initX()` del nuevo tab (una sola vez por sesión salvo `cambiar-tono`, que es idempotente). Cada tab carga sus dependencias con `?v=N`. |
| `drawKaraokeMonitor(currentTime, currentFreq, currentFreq2)` | Cachea una referencia al renderizador de `karaoke.js` para evitar import dinámico por frame. Lo invoca con los parámetros recibidos. |
| `iniciarAplicacion()` | Muestra la bienvenida si no se ha visto (`karaokeTrain_bienvenidaVista`) y llama a `showTab("Config")`. |

**Eventos globales registrados con `safeAdd` (idempotentes):**
- Sidebar: `btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke` → `showTab`.
- Afinador: `recordBtn` → `toggleRecording()`.
- Estudio: todos los botones de taps, cargas de pista/voz/letra, auto-scroll, conversión de karaokes, auditoría.
- Biblioteca: `saveLibraryFileBtn`, filtros de carpeta.
- Cambiar tono: `loadPitchKaraokeBtn`, `pitchPlayBtn`, `pitchStopBtn`, `pitchSaveBtn`, `pitchSendToKaraokeBtn`.
- Karaoke: `karaokeTrackSelect` (change), `karaokeDuoSplitToggleBtn`, `karaokeStartBtn`, `karaokeStopBtn`, `karaokeRestartBtn`, `karaokeMixBtn`.
- Config: `refreshMicsBtn`, `testMic1Btn`, `testMic2Btn`, `stopMic1TestBtn`, `stopMic2TestBtn`.
- Bienvenida: `welcomeStartBtn`, `welcomeOmitirBtn`, `verBienvenidaBtn`, `welcomeNextBtn`, `welcomePrevBtn`.

**DOMContentLoaded (L297-663):**
- `initSupabaseWithRetry()` — retry en segundo plano (8 intentos, backoff exponencial) para no bloquear el arranque si el CDN de Supabase falla.
- Lectura de tema guardado en `localStorage` con try/catch (modo incógnito).
- Listeners `timeupdate`/`ended` en `karaokeTrack` y `player` para sincronizar monitor y highlight.
- Carga inicial diferida de `initSettings()` desde `config.js`.

---

### 1.3 `modules/estudio.js` (4749 líneas)

**Propósito:** Entorno de mezcla, sincronización manual con taps (`TapSyncManager`), edición de letras y conversión de formatos.

**Imports:**
- `modules/utils.js?v=2` (`$`, `toast`, `confirmDialog`)
- `modules/biblioteca.js?v=12` (funciones de Supabase)
- `modules/afinador.js?v=3` (`noteToFrequency`, `frequencyToMidi`, `midiToNoteName`, `frequencyToNoteName`)
- `modules/audio-controller.js?v=4` (`getAudioController`)
- `modules/karaoke.js?v=42` (`renderKaraokeLyrics`) — import estático para evitar depender de `window`.

**Variables de estado:**
- `textSegments`, `autoScrollEnabled`, `studioTrackBlob`, `studioTrackId`, `trackLoadSeq`, `selectedVoiceBlob`, `selectedVoiceId`, `selectedTextId`, `voiceLoadSeq`, `textLoadSeq`.
- `tapSyncManager` — instancia única de `TapSyncManager` (única fuente de verdad del tap-sync, persiste en `localStorage` bajo `karaokeTrain_tapSync`).

**Clase `TapSyncManager`:**

| Método | Descripción |
|---|---|
| `constructor()` | Inicializa estado: `tapSyncMode`, `tapSyncLines`, `tapSyncTimestamps`, `tapSyncCurrentIndex`, `tapSyncParts`, `currentTapPart`, `tapSyncModeType`, `tapSyncSource`, `tapSyncText`, `tapSyncSession`. |
| `saveToStorage()` | Persiste todo el estado en `localStorage` (JSON). |
| `loadFromStorage()` | Restaura estado desde `localStorage`. Retorna `true` si hay timestamps. |
| `clearStorage()` | Limpia estado e incrementa `tapSyncSession` de forma monótona (nunca vuelve a 0). |
| `undo()` | Elimina el último timestamp y parte, ajusta el índice, reposiciona el player, persiste. |
| `validateState()` | Devuelve `true` si hay timestamps y cubren todas las líneas (`hechos >= total`). |
| `cancel()` | Cancela la sesión, detiene el player, quita listeners de teclado, resetea UI, llama `clearStorage()`. |
| `resume()` | Reanuda sesión de taps, incrementa sesión, re-engancha teclado, reanuda player. |
| `reattach()` | Re-engancha teclado y player si hay sesión activa (al volver al tab Estudio). |
| `recordTap()` | Registra un tap con `player.currentTime`, valida intervalo mínimo (50 ms) y duración, avanza índice, llama `finish()` si se completaron todas las líneas. |
| `updateTapSyncDisplay()` | Actualiza `tapCurrentLine`, `tapProgress` y auto-scroll del `lyricsText`. |
| `setAutoScroll(enabled)` | Activa/desactiva auto-scroll. |
| `finish()` | Marca sesión como terminada, persiste, detiene player, muestra panel de resultado. |
| `getState()` | Retorna `{ index, lineas, timestamps, parts, modo, activo }`. |

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `initEstudio()` | Adjunta listener de `storage` para tap-sync, refresca checklist. No pobla selects (se hace en `script.js` tras el lazy load). |
| `destroyEstudio()` | Incrementa `trackLoadSeq`/`voiceLoadSeq`/`textLoadSeq` (invalida cargas en vuelo), quita listener de teclado, desadjunta listener de `storage`, pausa reproductores del Estudio (`player`, `selectedVoicePlayer`, `window.activeTapPlayer`). No toca `<audio>` de Karaoke. |
| `refreshStudioChecklist()` | Actualiza los indicadores visuales de pista, voz y letra cargadas en texto plano (`Listo`/`Pendiente`). |
| `refreshStudioSelectors()` | Refresca los 3 selects (pista, voz, letra) en paralelo con `Promise.allSettled`. |
| `loadTrackOptionsInStudio()` | Llena `studioTrackSelect` con ítems tipo "pista" de Supabase. |
| `loadSelectedTrackFromLibraryStudio()` | Descarga el blob de la pista, crea object URL, asigna a `player`. Usa `trackLoadSeq` como token anti-carrera. Asigna `studioTrackId` solo en el punto de commit (después de verificar blob). Revoca object URLs previas (FIX #26). |
| `loadVoiceOptionsInStudio()` | Llena `voiceLibrarySelect` con ítems tipo "voz". |
| `loadSelectedVoiceFromLibrary()` | Carga voz en `selectedVoicePlayer`, usa `voiceLoadSeq` como token, objeto URL o string, rellena `lyricsText` si hay `textoPlano`. |
| `loadTextOptionsInStudio()` | Llena `textLibrarySelect` con ítems tipo "texto"/"letra". |
| `loadSelectedTextFromLibrary()` | Carga letra en `lyricsText`, usa `textLoadSeq` como token, segmenta texto plano si es necesario, llama `renderKaraokeLyrics()`. |
| `applyCorrectedLyrics()` | Aplica correcciones de letra a `selectedTextId`, guarda en Supabase (`textoPlano`, `lyrics`, `isSincronizada: false`). |
| `segmentarTextoPlano(texto)` | Segmenta texto plano en palabras con `renglon`, saltos de línea respetados, `id` global incremental. |
| `editarTiempoPalabraTap(index, nuevoStart)` | Edita el tiempo de un tap ya registrado (sesión activa o finalizada), persiste en `localStorage`. |
| `deshacerUltimoTap()` | Llama a `tapSyncManager.undo()`. |
| `decodeAudioBlobToMono(audioSource)` | Decodifica audio a mono (para análisis de pitch de palabras). |
| `fillMissingMidis(words, fallbackMidi)` | Rellena MIDI faltante usando mediana por renglón o global. |
| `detectWordMidi(audioController, slice, sampleRate)` | Detecta MIDI de una palabra usando frames de 2048 muestras, selección por energía (RMS), y mediana. |
| `findLineVoicedSpan(monoData, sampleRate, lineStart, lineEnd)` | Encuentra el tramo realmente cantado de una línea usando percentil 90 de RMS. |
| `retimeWordsToSpan(words, spanStart, spanEnd)` | Reparte tiempos de palabras dentro de un tramo cantado con peso por longitud de texto. |

**Conexiones:** `estudio.js` depende de `biblioteca.js` (datos), `afinador.js` (utilidades musicales), `audio-controller.js` (detectPitch para palabras), y `karaoke.js` (renderizado de letras). Es llamado desde `script.js` para todos sus eventos de botón.

**Tempos por palabra (sin límites artificiales — skill `sincronizar-taps-palabras-avanzado`):**
- `retimeLinesToVoicedSpan()` → cuando `findLineVoicedSpan()` no detecta voz (`null`), las palabras se reparten en porciones iguales dentro del rango real de la línea.
- `estimateWordWindowsFromLine()` → respeta EXACTAMENTE los `start`/`end` reales por palabra (sin mínimos, máximos ni gaps forzados); sin tiempos, reparte el rango real del renglón (taps) en porciones contiguas iguales. Se eliminaron `MIN_WORD_DURATION`, `MIN_WORD_GAP` y `MAX_LAST_WORD_DURATION`.
- `groupWordsToKaraokeSegments()` → no recorta duraciones reales (se eliminó el tope `MAX_WORD_DURATION`) y re-valida con `validarYCorregirTiempos()`.
- `validarYCorregirTiempos()` → conserva solo saneamiento de seguridad: orden, tiempos negativos, solapamientos y `end > start` (`MIN_DUR = 0.05` para datos inválidos). Se eliminaron los pasos de duración mínima y gap mínimo artificial.
- Opción **forzarRms** en `convertirKaraokesLineaAPalabraExistentes()` (checkbox "Re-analizar tiempos desde el audio" del modal `seleccionarKaraokesParaConvertir`, que resuelve `{ karaokes, forzarRms }`): omite la guarda M10 (`tieneTiemposReales`) y re-deriva los límites de palabra por RMS aunque existan tiempos guardados — pensado para recuperar karaokes antiguos con tiempos distorsionados por reglas ya eliminadas. La ventana de búsqueda se expande al rango real tap→tap (inicio de la línea siguiente o fin del audio). Si se continúa sin backup, exige confirmación explícita adicional.

**Auditoría y corrección de problemas no corregibles (`auditarYCorregirKaraokesExistentes()`):**
- Los karaokes que solo tienen problemas `noCorregible` (gap muy pequeño entre palabras o duración mínima imposible sin desplazar vecinos) ahora se incluyen en el lote de procesamiento y se guardan en Supabase sin tocar sus tiempos.
- El resumen final lista cada palabra que requiere revisión manual con su **línea (renglón)**, texto y tipo de problema (`requierenRevisionManual`), dentro de un diálogo `confirmDialog` con contenedor scrollable (máx. 300 px, `overflow-y: auto`) para que el listado completo sea legible aunque sea largo.
- No se desplazan taps vecinos para resolver estos problemas: requieren re-sincronización manual del usuario.

**Correcciones aplicadas (auditoría de `modules/estudio.js`):** Se restauró la codificación UTF-8 de comentarios y textos (237 caracteres de reemplazo y mojibake extendido en 379 líneas), se corrigieron textos visibles (`reproducción`, `duración inválida`, `corrección`, `Sesión`, `¿Analizar...?`, etc.) y se retiraron los 65 emojis y símbolos decorativos de strings de UI/consola: `refreshStudioChecklist()` usa `Listo`/`Pendiente`, el botón Auto-scroll usa `Auto-scroll: ON` y `forzarDesc` usa texto plano (`tap a tap`). En la auditoría de archivos raíz (31/12/2026) se corrigieron además 3 colores hardcodeados de la paleta vieja prohibidos en `AGENTS.md` §4.1: `#22c55e` (estado pista cargada) → `var(--accent-secondary)`, `#3b82f6` (botón "Seleccionar todos" del modal de conversión) → `#e84393`, `#22c55e` (modo Palabra del selector) → `#e84393`. No cambia la API exportada ni la lógica de audio; la versión de caché se mantiene en `?v=22`.

---

### 1.4 `modules/karaoke.js` (3684 líneas)

**Propósito:** Núcleo de grabación sincronizada, renderizado gráfico del monitor en Canvas y mezcla final.

**Imports:**
- `modules/utils.js?v=2` (`$`, `toast`)
- `modules/biblioteca.js?v=12` (`getLibraryItemsByIdFromSupabase`, `getLibraryItemsByTypeFromSupabase`, `saveToLibrary`)
- `modules/audio-controller.js?v=4` (`getAudioController`)
- `modules/worklets.js?v=7` (`loadVocalGateProcessor`, `createVocalGateNode`)
- `modules/config.js?v=18` (`getSelectedMicId`, `getPentagramTolerance`)
- `modules/afinador.js?v=3` (`midiToNoteName`)
- `modules/karaoke-timings.js?v=6` (`computeTextLineTimings`)
- `modules/karaoke-scoring.js?v=1` (`evaluatePitchFrame`)

**Estado global:**
- `textSegments`, `karaokeLoadedLyrics`, `pitchHistory`, `pitchHistoryP1`, `pitchHistoryP2`, `karaokePitchP1`, `karaokePitchP2`, `smoothedPitchP1`, `smoothedPitchP2`, `karaokeDuoSplitMode`.
- `karaokeAudioController`, `karaokeStream`, `karaokeStream2`, `karaokeChunks`, `karaokeRecordedBlob`, `karaokeBlobReadyResolve/Promise` (promesas diferidas para "Mezclar").
- `karaokeRec` — máquina de estados `{ phase: REC_PHASE, token, recorders: {p1, p2} }` con fases `IDLE`, `STARTING`, `RECORDING`, `STOPPING`.
- `hayTomaActiva()` — retorna `true` si la fase no es `IDLE`.
- `karaokeSelectedTrackBlob`, `karaokeSelectedTrackName`, `karaokeLoadedItem`, `avatarCache`, `avatarImageCache`, `karaokeStageThemeCache` (caché de tema para no leer localStorage por frame).
- `window.karaokeMediaRecorder` (expuesto globalmente).

**Funciones clave:**

| Función | Descripción |
|---|---|
| `toggleKaraokeDuoSplitMode()` | Alterna modo dúo split, actualiza botón y hint, reseta historiales de pitch. |
| `obtenerPaleta(hue)` | Retorna configuración de colores por tema (clasico, moderno, disco, acustico, fiesta, retrowave). Usa `karaokeStageThemeCache`. |
| `drawKaraokeMonitor(currentTime, currentFreq, currentFreq2)` | Renderiza el canvas del monitor karaoke: pentagrama (notas naturales C2-C6), barras de palabras, rastro de pitch, punto de voz, línea de disparo, letras activas. Salta repintado si `document.hidden` o canvas no visible (P15). Usa `getPentagramTolerance()` una vez por frame. El rastro de pitch (`pushPitch`) ahora conserva una ventana de 4.0 s y hasta 800 puntos para que el cantante vea más historial de afinación. `drawLyricsBar()` usa variables CSS (`--bg-main`, `--accent`, `--accent-secondary`, `--text-muted`) para respetar los 4 temas. |
| `drawRegion(...)` | Dibuja una región del pentagrama (solo o dúo): clave de sol, etiquetas de notas, barras de palabras con banda de tolerancia, rastro de pitch, punto actual, línea de disparo. |
| `drawAvatarBlock(pTop, pBottom, parte, avatarBlockW, ctx)` | Dibuja el nombre y el avatar del cantante en el monitor. Si no hay avatar elegido o la imagen falla, dibuja una silueta de persona (cabeza y hombros) en el canvas con el color del rastro: `#38bdf8` para P1 y `#fb923c` para P2. |
| `drawLyricsBar(canvas, ctx, currentTime)` | Dibuja la barra de letra actual y la siguiente en la parte inferior del canvas. |
| `startKaraokePreviewLoop()` / `stopKaraokePreviewLoop()` | Loop de rAF para repintar el monitor mientras la pista suena (fuera de grabación). |
| `buildMicConstraints(micId)` | Constraints agnósticos: sin eco, sin supresión de ruido, sin AGC. |
| `requestMicStream(micId)` | Solicita stream de micrófono con fallback sin `deviceId` si falla el exacto. |
| `rmsOfAudioBuffer(buffer)` / `singingRmsOfBuffer(buffer)` | RMS simple y robusto (percentil 90 por ventanas de 100 ms). |
| `computeVoiceNormGain(buffer)` | Ganancia estática por toma para llevar la voz a `VOICE_WORK_RMS` (0.06), tope ×16. |
| `applyStaticGain(buffer, gain)` | Multiplica el buffer in-place por una ganancia fija. |
| `combineDuoVoiceBlobs(blob1, blob2)` | Mezcla dos voces de dúo con balance automático de niveles y vocal-gate por micrófono. |
| `buildVoiceCleanupChain(ctx, sourceNode)` | Cadena de limpieza de voz: paso-alto 90 Hz + recorte 280 Hz (-3.5 dB) + presencia 3.5 kHz (+2 dB). |
| `renderVoicePreview(ctx, decoded, withGate)` | Renderiza vista previa de voz con normalización, EQ y opcionalmente vocal-gate. |
| `applyVoiceCleanupToBlob(blob)` | Aplica limpieza a un blob de voz y devuelve WAV encodificado. |
| `accumulateScore(quien, time, freq)` | Acumula puntuación de afinación por frase usando `evaluatePitchFrame` en cents. El silencio cuenta como fallo si hay nota objetivo. |
| `summarizeScore(quien)` / `renderScoreboard()` | Resumen de puntuación con estrellas de 0 a 5 (0 por debajo de 20%, 1 desde 20%, 2 desde 40%, 3 desde 60%, 4 desde 75%, 5 desde 90%) y mejor/peor línea. |
| `startKaraokeRecording()` / `stopKaraokeRecording()` / `restartKaraokeRecording()` | Inicia/detiene/reinicia grabación con MediaRecorder (P1 y opcional P2), máquina de estados `karaokeRec`, tokens por toma, watchdog para dúo. |
| `mixKaraoke()` | Mezcla final: voz + pista, normalización estática, encode WAV. |

**Conexiones:** `karaoke.js` es consumido por `cambiar-tono.js` (`loadKaraokeSong`, `renderKaraokeLyrics`) y por `estudio.js` (render de letras). Expone `window.updateKaraokeHighlight` para `script.js`.

**Prevención de barras largas en el canvas:**
- `normalizeKaraokeSegments()` → una palabra sin `end` válido usa `start + 0.3 s` en vez de heredar el `segEnd` del segmento padre (evita que una última palabra larga infle las barras de palabras previas del mismo segmento).

**Correcciones aplicadas (auditoría de `modules/karaoke.js`):** Se restauró la codificación UTF-8 (238 líneas con 277 caracteres de reemplazo y mojibake extendido; 426 palabras corregidas) y se limpiaron textos de UI y consola (`aquí`, `Línea`, `configuración`, `abrió`, `continúa`, `éxito`, `detectó`, `Aún`, `Código`, `normalización`, `Falló`, `Canción`, etc.). Se retiraron todos los emojis y símbolos decorativos de strings de UI/consola (`⚠️`, `❌`, `✅`, `🎤`, `🎧`, `⏱️`, `👋`, `🏆`, `✓`, `📼`, `📝`, `💾`, `📁`, `⏳`); `starStr()` conserva `★`/`☆` y ahora permite 0 estrellas por debajo de 20% (1 desde 20%, 2 desde 40%, 3 desde 60%, 4 desde 75%, 5 desde 90%). `drawAvatarBlock()` sustituye los emojis de respaldo `🤖`/`🦸🏽` por una silueta dibujada con `ctx.arc`/`ctx.fill` en `#38bdf8` (P1) o `#fb923c` (P2). Se reemplazaron los colores hardcodeados de la paleta vieja en controles y resultado de mezcla (`#22c55e` → `var(--accent)`/`var(--accent-secondary)`, `#3b82f6` → estilo por defecto, `#ef4444` → `var(--danger)`); en el canvas se conservan los colores funcionales de afinación y línea actual porque `fillStyle`/`strokeStyle` no resuelven variables CSS. No cambia la API exportada ni la lógica de audio; la versión de caché sube a `?v=42`.

---

### 1.5 `modules/biblioteca.js` (1525 líneas)

**Propósito:** Gestor de almacenamiento remoto en Supabase y subida de archivos binarios a Cloudflare R2.

**Imports:** `./utils.js?v=2` (`$`, `toast`, `confirmDialog`, `safeAdd`) y carga perezosa de `./mantenimiento-r2.js?v=4` desde `initBiblioteca()` (auditoría/limpieza de R2).

**Cachés y estado:**
- `libraryCache` (completo, con letras/transcripciones), `libraryCachePromise`, `libraryFetchSeq`.
- `libraryListCache` (ligero, solo columnas de lista), `libraryListPromise`, `libraryListFetchSeq`, `libraryListProjectedCache`.
- `libraryAudioPlayer`, `libraryPlayingItemId` (un solo audio a la vez).
- `librarySearchText`, `libraryCurrentFilter`, `librarySearchTimer`, `libraryRenderSeq`.
- `subidaManualEnCurso` (bloqueo de reentrada para subidas manuales).
- `LIBRARY_LIST_FIELDS` — columnas excluyendo campos pesados (lyrics, transcription, textoPlano).

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `invalidateLibraryCache()` | Invalida todos los cachés, incrementa `libraryFetchSeq`/`libraryListFetchSeq`, dispara evento `window.dispatchEvent(new Event("libraryChanged"))`. |
| `initBiblioteca()` | Enlaza inputs de subida, buscador con debounce (250 ms), botones de acciones y carga bajo demanda `mantenimiento-r2.js` (`initR2Maintenance`). |
| `initSupabase()` | Espera a que `window.supabase` esté disponible (máx. 4 s) y configura `db`. |
| `getAllLibraryItemsFromSupabase()` | Tabla completa paginada en bloques de 500, con caché caliente. Rellena `lyrics` desde `transcription` en karaokes que no lo traigan (derivados de "Cambiar tono" antiguos), para que auditoría/conversor/respaldos que filtran por `lyrics` los vean. |
| `getLibraryListItemsFromSupabase()` | Lista ligera para selectores y tarjetas, con caché y proyección. |
| `getLibraryItemsByTypeFromSupabase(type)` | Ítems de un tipo (filtra "texto"/"letra"/"texto_plano"), usa caché si está disponible, paginado 500. |
| `getLibraryItemsByIdFromSupabase(id)` | Detalle completo de un ítem (usa `maybeSingle` para evitar errores si fue borrado). |
| `updateLibraryItemsFromSupabase(id, changes)` | Actualiza un registro y invalida caché. |
| `insertLibraryItemInSupabase(payload)` | Inserta fila nueva sin subir audio a R2 (para karaokes de Estudio). |
| `tieneAudioCompartidoEnBiblioteca(id, item)` | Comprueba si otro registro usa el mismo `file_path` o `file_url`. |
| `deleteLibraryItemsFromSupabase(id)` | Borra registro en Supabase primero, luego binario en R2 (si no hay compartido). Si falla R2, el registro ya se fue. |
| `saveLibraryItemToSupabase({name, type, blob, ...})` | Sube a R2 vía `CloudflareStorage`, inserta en Supabase, compensa borrando R2 si falla el insert. |
| `saveToLibrary(blob, options)` | Contrato explícito `{ok, item, error}`, usado por mezcla de karaoke. |
| `renderLibrary(filter)` | Renderiza tarjetas con delegación de eventos (único listener en el contenedor), filtro por carpeta, buscador local, contador, botones "Cantar" para karaokes sincronizados. |
| `asignarEventosBiblioteca(filter)` | Asigna handlers de eliminación con `confirmDialog` (no bloqueante). |
| `deleteLibraryItem(id, filter)` | Borra un ítem y re-renderiza. |
| `playLibraryItem(item)` | Reproduce audio de un ítem (uno a la vez), maneja errores por identidad. |
| `pauseLibraryPreviews()` | Pausa preview en silencio al salir del tab Biblioteca (cleanup). |
| `cancelPendingSearch()` | Cancela debounce del buscador al cambiar de pestaña. |
| `pauseLibraryAudio()` / `stopLibraryAudio()` | Pausa/detiene el audio de Biblioteca. |
| `downloadLibraryItem(item)` | Descarga audio de un ítem (solo grabaciones). |
| `saveManualFileToLibrary()` | Subida manual de archivos con validación, progreso, temporizador visible, auto-carga en Estudio, bloqueo `subidaManualEnCurso`. |
| `enviarAlMonitorKaraoke(karaokeItem)` | Envía un karaoke al monitor de karaoke (requiere `file_url`). |

**Textos e iconos:** Los iconos de tipo de ítem de `renderLibrary()` (`iconoVisual`: 🎵 audio, 📝 letra, 🎸 pista, 🎤 voz, 🎙️ grabación, 🎧 karaoke) se conservan porque identifican el tipo de archivo. Los botones de acción (`Reproducir`, `Pausar`, `Detener`, `Descargar`, `Eliminar`), estados de subida, progreso, toasts y errores usan texto plano, sin emojis ni símbolos decorativos.

**Conexiones:** `biblioteca.js` es el núcleo de datos. Es importado por `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `script.js` y `cloudflare-storage.js`. Dispara evento `libraryChanged` para que otros módulos refresquen selectores sin recargar pestaña.

---

### 1.6 `modules/afinador.js` (1402 líneas)

**Propósito:** Afinador vocal en tiempo real con aguja visual basada en Canvas y sonidos guía.

**Imports:**
- `modules/audio-controller.js?v=4` (`getAudioController`)
- `modules/utils.js?v=2` (`$`, `toast`, `safeAdd`)
- `modules/config.js?v=18` (`getSelectedMicId`)

**Estado:**
- `state.isRecording`, `afinadorVisual`, `pitchLoopTimeout`, `pitchLoopRetries`, `audioContext`, `analyser`, `stream`, `recordingSession`, `afinadorStartInFlight`.
- `PITCH_SUSTAIN` — puerta de sostenimiento para evitar notas falsas por ruido.
- `pitchFramePool` — pool round-robin de 4 buffers de 2048 muestras (P15).
- `sfxCtx`, `activeGuide` — contexto y tono de efectos de sonido.

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `toggleRecording()` | Inicia/detiene grabación del afinador. Usa `afinadorStartInFlight` como guard de reentrada. Cancela tono guía pendiente al iniciar. |
| `initAfinadorUI()` | Enlaza selectores de nota, dificultad y botón "Repetir sonido" con `safeAdd`. |
| `destroyAfinador()` | Detiene micrófono, cierra `sfxCtx` (contexto de efectos), resetea UI, incrementa `recordingSession`. |
| `playGuideTone(freq, seconds)` | Reproduce tono guía (seno + octava suave) durante 4.5 s con envolvente de entrada/salida. |
| `playCheckSound()` | Dos blips ascendentes al afinar correctamente. |
| `repeatGuideSound()` | Flujo completo: mensaje → retraso 600 ms → tono guía. |
| `noteToFrequency(noteName)` / `frequencyToMidi(freq)` / `midiToNoteName(midi)` / `frequencyToNoteName(freq)` | Utilidades musicales convertidas entre nota, frecuencia y MIDI. |

**Clase `AfinadorVisual`:**
- Constructor configura Canvas 2D, `ResizeObserver`, `MutationObserver` para tema.
- `setTargetNote()`, `setDifficulty()`, `setPitch(freq)` con lógica de congelamiento (freeze) y efectos (explosión, ondas, chispas del eje).
- `start()`/`stop()`/`destroy()` para el loop de rAF y limpieza de observers.

**Funciones internas:**
- `startAfinador()` — crea `AudioContext`, solicita micrófono con `getUserMedia`, configura `AnalyserNode` (fftSize 2048), inicia `runPitchDetectionLoop` tras 200 ms. Usa variables locales (`miContexto`, `nuevoStream`) para evitar race conditions con sesiones viejas.
- `runPitchDetectionLoop(pitchBuffer, session)` — bucle throttled a ~30 Hz (33 ms). Extrae muestras, aplica filtro paso-alto 80 Hz, usa pool de buffers, llama a `audioController.detectPitch()`, valida token de sesión, aplica puerta de sostenimiento (`PITCH_SUSTAIN`), actualiza UI (nota, cents, colores). Reintenta hasta 3 veces si el worker está terminado (M4).
- `aplicarPasoAlto(buffer, sampleRate, corteHz)` — filtro IIR de paso-alto primer orden, corte 80 Hz.
- `bindAfinadorSelectors()` — registra `safeAdd` para `targetNote` (change), `afinadorDifficulty` (change), `repeatGuideBtn` (click).

**Conexiones:** `afinador.js` provee utilidades musicales a `estudio.js` y `karaoke.js`. Usa `audio-controller.js` para detección de pitch en worker. Es limpiado por `script.js` al salir del tab (`destroyAfinador`).

**Correcciones aplicadas (auditoría de afinador.js):** Se restauraron tildes y eñes perdidas o corruptas en comentarios y textos de UI (`sesión`, `módulo`, `eléctrico`, `explosión`, `posición`, `partículas`, `pestaña`, `tamaño`, `micrófono`, `detección`, `guía`, `indicación`, `también`, `después`, `próximo`, `así`, `únicamente`, `vacíos`, `huérfano`, `animación`, `núcleo`, `LÓGICA`, `Líneas`, `Decoración`, `GRABACIÓN`, entre otros) y se corrigieron caracteres corruptos en comentarios (`0×0` en `resize()`, `punto neón`, `ídem playGuideTone`). Se removieron 5 emojis de textos de UI: `❌`, `🔊`, `✅`, `⬆️` y `⬇️` (toast de error, display de cents, indicador `Afinado`, `Sube la voz` y `Baja la voz`). Estos cambios no afectan la API exportada, la lógica de audio ni el mapa de versiones `?v=3`.

---

### 1.7 `modules/cambiar-tono.js` (879 líneas)

**Propósito:** Modificador de frecuencia por semitonos (-5 a +5) para pistas y karaokes.

**Imports:**
- `modules/utils.js?v=2` (`$`, `toast`, `safeAdd`)
- `modules/biblioteca.js?v=12` (funciones de Supabase, `renderLibrary`, `invalidateLibraryCache`)
- `modules/karaoke.js?v=42` (`loadKaraokeSong`)
- `modules/worklets.js?v=7` (`loadPitchShifterProcessor`)
- `modules/audio-controller.js?v=4` (`getAudioController`)

**Estado de control de audio:**
- `pitchAudioContext`, `pitchAudioBuffer`, `pitchSelectedItem`, `pitchWorkletNode`, `pitchSourceNode`, `pitchGainNode`, `pitchIsPlaying`, `pitchStartPending`, `pitchAbortRequested`, `pitchLoadPending`, `pitchOptionsPending`, `sendPending`, `pitchLastSavedId`, `pitchRenderSession` (token anti-zombi).

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `initCambiarTono()` | Registra listeners con `safeAdd` para `pitchSemitones` (y selectores legacy `pitchUpSelect`/`pitchDownSelect`). Llama `onPitchSelectsChange()`. Idempotente (no usa `initUnaVez` en `script.js` porque `destroyCambiarTono` limpia handlers). |
| `destroyCambiarTono()` | Incrementa `pitchRenderSession`, resetea `pitchStartPending`, `pitchAbortRequested=true`, **y resetea `pitchLoadPending`, `pitchOptionsPending`, `sendPending`** (Fase 4 C1). Llama `stopPitchShifted()`, cierra `pitchAudioContext`, nula todo el estado de audio, deshabilita botones Play/Save/Send y llama `reiniciarSesionCambiarTono()` que borra la UI (selección, tono 0, estados por defecto, nombre vacío, botones deshabilitados). |
| `reiniciarSesionCambiarTono()` | Aborta todo lo que esté en vuelo (carga, render offline, codificación, subida o envío al monitor) vía `pitchRenderSession++` y limpia la UI con `limpiarUiCambiarTono()`. Compartido por `destroyCambiarTono()` (cambio de pestaña) y `cancelarCambiarTono()`. |
| `limpiarUiCambiarTono()` | Devuelve la UI a su estado inicial: selección vacía, tono en 0, estados con su texto por defecto, nombre de guardado vacío y botones Play/Save/Send deshabilitados. |
| `cancelarCambiarTono()` | Botón "Cancelar": aborta cualquier operación en vuelo y borra los datos de la pestaña (igual que al cambiar de pestaña). Notifica con `toast`. |
| `loadPitchKaraokeOptions()` | Llena `pitchKaraokeSelect` con karaokes de Supabase. Usa `pitchOptionsPending` como anti-carrera (B4). Captura `sesion = pitchRenderSession` y chequea antes de escribir en el DOM (Fase 4 C5). |
| `loadSelectedPitchKaraoke()` | Descarga y decodifica audio del ítem seleccionado. Usa `sesion = pitchRenderSession` con chequeos tras cada `await` (FIX #8). Crea `AudioContext` solo si es necesario y verifica sesión inmediatamente después (Fase 4 C2). Precarga worklet con `loadPitchShifterProcessor`. |
| `playPitchShifted()` | Reproducción en tiempo real con `AudioWorkletNode`. Usa `pitchStartPending` como anti-arranque doble, `pitchAbortRequested` para aborto por "Detener", y `sesion = pitchRenderSession` con chequeo tras crear contexto y tras `resume()` (Fase 4 C2). |
| `stopPitchShifted()` | Detiene `pitchSourceNode`, desconecta nodos, suspende contexto, marca `pitchIsPlaying=false`. |
| `audioBufferToWavBlob(buffer)` | Codificador local WAV PCM16 (máximo 2 canales, fallback si el worker falla). |
| `savePitchShiftedToLibrary()` | Render offline (o bypass si |semitones| < 0.5), codifica WAV, **transpone las notas MIDI de la transcripción al nuevo tono con `trasponerNotasMidi()` (copia profunda: el karaoke original nunca se muta ni se reemplaza)**, sube a Cloudflare/Supabase como fila nueva **heredando `lyrics`, `tapModeStyle`, `isSincronizada` e `isReadyKaraoke` del original (copia completa, visible en "Convertir a palabra")**, invalida caché de Biblioteca **después** del chequeo de sesión (Fase 4 C6), refresca librería y selectores. |
| `trasponerNotasMidi(transcripcion, semitones)` | Devuelve una copia de los segmentos con `midi` (segmento y palabras) desplazados `semitones` semitonos, acotados a 0-127. No muta la fuente. |
| `sendPitchShiftedToKaraokeMonitor()` | Usa `pitchLastSavedId` para cargar la canción en el monitor karaoke vía `loadKaraokeSong()`, marca `track.dataset.loadedId` y `karaokeTrackSelect.value`. Usa `sendPending` como anti-reentrada (T4). |
| `renderPitchShiftOffline(audioBuffer, semitones, onProgress)` | Render offline con `OfflineAudioContext`, compensa latencia del phase vocoder (2048 + 128 samples), reporta progreso mediante `suspend()`/`resume()` programados, recorta prefijo con `trimAudioBufferFront`. |
| `trimAudioBufferFront(buffer, skip)` | Crea nuevo `AudioBuffer` recortando los primeros `skip` samples. |
| `audioWorkletSoportada()` / `audioWorkletNoSoportado()` | Detección unificada de soporte de AudioWorklet (Fase 4 C3). |

**Ciclo de vida cerrado:** Tokens de sesión (`pitchRenderSession`) abortan cargas, renders y subidas si el usuario cambia de pestaña. Anti-reentrada (`pitchLoadPending`, `pitchStartPending`, `sendPending`). `AudioWorklet` obligatorio (FIX #28).

**Conexiones:** Importado por `script.js` (eventos de botón). Llama a `loadKaraokeSong` de `karaoke.js` y `invalidateLibraryCache` de `biblioteca.js`.

---

### 1.8 `modules/config.js` (977 líneas)

**Propósito:** Configuración de hardware (selección y pruebas de micrófonos), tolerancia del pentagrama, temas visuales.

**Imports:** `./utils.js?v=2` (`$`, `toast`).

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `getSelectedMicId(micNum)` | Retorna el `deviceId` guardado en `localStorage` (`karaokeTrain_mic1` / `karaokeTrain_mic2`). |
| `getPentagramTolerance()` | Retorna tolerancia en cents (default 30) con caché en memoria (P15, evita lecturas síncronas de `localStorage` por frame). |
| `setPentagramTolerance(value)` | Guarda tolerancia en `localStorage` y actualiza caché. |
| `invalidatePentagramToleranceCache()` | Invalida caché (usado por evento `storage` de otra pestaña). |
| `loadAvailableMics()` | Enumera dispositivos de audio de entrada con `navigator.mediaDevices.enumerateDevices()` y llena `mic1Select`/`mic2Select`. |
| `toggleMic2Visibility()` | Muestra/oculta el grupo del micrófono 2 según `micCount`. |
| `testMicrophone(micNum)` | Inicia prueba de micrófono con `getUserMedia`, `AudioContext`, `AnalyserNode` y `requestAnimationFrame`. Guarda `stream._rafId` correctamente para cancelación (P6). |
| `stopMicTest(micNum, {silent})` | Cancela `requestAnimationFrame`, cierra `AudioContext`, detiene tracks del stream. |
| `initSettings()` | Cablea listeners una sola vez (`settingsWiringDone`), **pinta los grids de tema primero** (para que un fallo/lentitud de `enumerateDevices()` no los deje vacíos), carga micrófonos y aplica `micCount` guardado (cada bloque aislando errores). Registra `pagehide` una sola vez (M1) y listener `storage` para invalidar caché de tolerancia. |
| `renderThemeOptions(gridId, storageKey, eventName, appTheme)` | Pinta las 6 tarjetas de tema en `#themeGrid` (tema de la app) o `#karaokeThemeGrid` (escenario de karaoke). El `id` de cada tarjeta es **único por grid** (`<gridId>-<temaId>`) y el clic se cablea sobre el elemento (no vía `getElementById`); al hacer clic guarda en `localStorage`, actualiza `data-theme` (si `appTheme`), refresca las tarjetas activas en sitio y despacha `eventName`. La lectura de `localStorage` va con `try/catch` (storage bloqueado no aborta el render). |
| `destroyConfig()` | Detiene pruebas de micrófono 1 y 2. |
| `inicializarEscenarioDesdeMemoria()` | Dispatcha evento `karaokeThemeChanged` con el tema guardado. |

**Conexiones:** `config.js` es importado por `afinador.js`, `karaoke.js`, `estudio.js` (indirecto) y `script.js`. Provee `getPentagramTolerance()` para el scoring y `getSelectedMicId()` para afinador y karaoke.

**Correcciones aplicadas (auditoría de config.js):** Se limpió la codificación del archivo (caracteres de reemplazo / mojibake en comentarios: `Módulo`, `Lógica`, `módulos`, `más`, `aquí`, `navegación`, `cambió`, `sesión`, `traído`, `opción`), se corrigió el texto de la tarjeta de escenario (`La canción` sin símbolos `♪`), se removieron los emojis innecesarios de las categorías de avatar (`icon` vacío en Superhéroes y Personajes) y se eliminó el símbolo `✓` del indicador de tema activo (`"Activo"`). Estos cambios no afectan la API exportada ni el mapa de versiones `?v=18`.

---

### 1.9 `modules/mantenimiento-r2.js` (685 líneas)

**Propósito:** Auditoría y limpieza de objetos huérfanos/duplicados en Cloudflare R2 desde la tarjeta "Mantenimiento de almacenamiento (R2)" de la pestaña Biblioteca (`#r2MaintenanceCard` en `index.html`).

**Imports:** `./utils.js?v=2` (`$`, `toast`, `confirmDialog`, `safeAdd`) y `./biblioteca.js?v=12` (`getLibraryListItemsFromSupabase`, `invalidateLibraryCache`, `escapeHTML`).

**Lógica:**
- `auditarAlmacenamientoR2()`: invalida caché, lee la tabla `library` fresca (paginada) y todos los objetos de R2 vía `CloudflareStorage.listFilesFromCloudflare` (`/api/list` paginado, tope 100 páginas × 500). Compara claves de `file_path` y `file_url` (`/api/file/<clave>` decodificada).
- Clasifica: en uso, huérfanos borrables (sin fila que los referencie y con más de 10 min desde `uploaded`), recientes excluidos, claves legadas en raíz (`<timestamp>_<tipo>_<nombre>`, sin carpeta), filas con referencia rota (apuntan a un objeto inexistente).
- Duplicados: por contenido (mismo ETag + tamaño) y por nombre lógico (quita carpeta, timestamp, uuid y prefijo de tipo; detecta re-subidas de la misma canción/tipo).
- `ejecutarAuditoria()` / `borrarHuerfanos(claves)`: pintan resumen + listas (máx. 200 filas por sección); el borrado exige `confirmDialog`, solo acepta claves marcadas como huérfanas en la última auditoría, borra secuencialmente con `deleteFileFromCloudflareDetailed` (si existe; fallback al booleano) y re-audita. Cada fallo se muestra con su motivo exacto (HTTP status + mensaje del Worker: 400 clave inválida, 401 token, 404 ruta no encontrada, 500 binding, etc.) en la tarjeta y en la consola.
- `borrarRegistroRoto(id)`: elimina de Supabase un registro con referencia rota (su objeto R2 ya no existe; no se toca R2). Reutiliza `deleteLibraryItemsFromSupabase` (conserva audio compartido entre filas y maneja textos planos) y re-audita. En "Duplicados" (contenido y nombre), cada copia en uso muestra el/los registro(s) que la referencian (`"nombre" #id`) para poder borrar el sobrante desde la lista de la biblioteca.
- `initR2Maintenance()`: engancha botones (idempotente con `dataset.r2Bound` y `safeAdd`) y delegación para el botón de eliminar por fila.

**Funciones puras exportadas (testeables):** `formatearBytes`, `claveDesdeUrlArchivo`, `clavesDeFila`, `esClaveLegada`, `nombreLogicoDeClave`.

**Conexiones:** Cargado perezosamente por `biblioteca.js`; usa `window.CloudflareStorage` (`listFilesFromCloudflare`, `deleteFileFromCloudflare`).

**Correcciones aplicadas (auditoría de `modules/mantenimiento-r2.js`):** Se corrigieron 149 ocurrencias de caracteres corruptos y palabras mal escritas que impedían la ejecución del módulo: imports rotos (`getLibraryListItemsFromSupabase`, `deleteLibraryItemsFromSupabase`), función `toast`, métodos `String` (`toLowerCase`, `lastIndexOf`), atributos DOM (`class`, `dataset`), estilo CSS (`margin-bottom`), y docstrings/UI con `í`/`á` corruptas. La versión de caché se mantiene en `?v=4`.

---

## Sección 2: Flujo (Módulos de Motor, DSP y Servicios Cloud)

---

### 2.1 `modules/audio-controller.js` (501 líneas)

**Propósito:** Controlador maestro para comunicación asíncrona con Web Workers de procesamiento de audio.

**Clases:**

| Clase | Descripción |
|---|---|
| `AudioProcessorController` | Envía comandos a un Worker clásico, maneja `pendingRequests` con IDs, timeouts por comando (60 s por defecto), rechaza pendientes si el worker muere (`onerror`/`onmessageerror`). |
| `AudioControllerRouter` | Router de canales dedicados: `realtime` para `detectPitch`, `offline` para todo lo demás (`mixAudio`, `encodeWavToBlob`, filtros, normalización). Cada canal se instancia perezosamente y se recrea si muere. |

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `getAudioController()` | Retorna el singleton `AudioControllerRouter` (se recrea si está terminado). |
| `destroyAudioController()` | Termina el router y sus canales. |
| `encodeWavToBlob(audioBuffer)` | Codifica un `AudioBuffer` a WAV PCM16Blob vía worker (zero-copy con `transferables`). |
| `mixAudio(buffers, gains, options)` | Mezcla buffers en el worker. |
| `detectPitch(buffer, sampleRate)` | Detecta pitch en el worker (canal realtime). |
| `applyGain/applyLowPassFilter/detectSilence/normalizeAudio/processInChunks` | Operaciones offline en el worker. |
| `interleave(inputL, inputR)` / `exportStereoWav(audioBuffer)` | Utilidades síncronas de interleaving y exportación WAV estéreo. |

**Notas de diseño:** Las operaciones con `transfer: true` detachan los `ArrayBuffer` de entrada (zero-copy); por defecto (`transfer: false`) se clona y el llamador conserva sus buffers. Documentado en JSDoc de cada función (B8).

**Conexiones:** Singleton compartido por `afinador.js`, `karaoke.js`, `estudio.js` y `cambiar-tono.js`. Se comunica con `audio-processor-worker.js`.

---

### 2.2 `modules/audio-processor-worker.js` (482 líneas)

**Propósito:** Web Worker clásico para procesamiento de audio en segundo plano (no bloquea el hilo principal).

**Clase `AudioProcessor`:**

| Método | Descripción |
|---|---|
| `mixAudioBuffers(buffers, gains)` | Mezcla múltiples buffers con ganancias, normaliza si hay clipping (pico > 1). |
| `detectPitch(buffer, sampleRate)` | Autocorrelación con interpolación parabólica, filtro sub-octava (exige evidencia en octava alta para evitar falsos positivos de ruido rosa), rango 55-1100 Hz. Devuelve -1 si no hay pitch válido. |
| `applyGain(buffer, gain)` | Aplica ganancia fija a un buffer. |
| `applyLowPassFilter(buffer, cutoff, sampleRate)` | Filtro pasa-bajos simple (IIR). |
| `detectSilence(buffer, threshold)` | Detecta silencio por RMS. |
| `normalizeAudio(buffer, targetLevel)` | Normaliza a un nivel objetivo. |
| `processAudioInChunks(buffer, chunkSize)` | Divide buffer en chunks. |
| `encodeWav(channels, sampleRate, numberOfChannels)` | Codifica canales Float32Array a ArrayBuffer WAV PCM16 (mono o estéreo). Valida longitudes de canales. |

**Router de mensajes (`self.onmessage`):**
- Comandos: `mix`, `detectPitch`, `applyGain`, `encodeWav`, `lowPassFilter`, `detectSilence`, `normalize`, `processChunks`.
- Responde con `{ id, result, success }` o `{ id, error, success: false }`.
- `mix`, `applyGain`, `encodeWav`, `lowPassFilter`, `normalize` transfieren el resultado por zero-copy (`[result.buffer]`).

**Conexiones:** Instanciado por `AudioProcessorController` en `audio-controller.js`. Probado por `scripts/pitch-harness.cjs`.

---

### 2.3 `modules/worklets.js` (156 líneas)

**Propósito:** Cargador centralizado e idempotente de módulos `AudioWorklet`.

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `loadPitchShifterProcessor(audioContext)` | Carga `pitch-shifter-processor` resolviendo `./pitch-shifter-processor.js?v=13` contra `import.meta.url` (B: se retiró `window.__PITCH_WORKLET_URL__`, que nunca existió porque la CSP bloquea los scripts inline de `index.html`). |
| `loadVocalGateProcessor(audioContext, timeoutMs)` | Carga `vocal-gate-processor` desde `./vocal-gate-processor.js?v=6`. |
| `createVocalGateNode(audioContext, channels)` | Crea un `AudioWorkletNode` del vocal-gate con configuración explícita de canales. |

**Función interna `addModuleOnce(audioContext, url, processorName, timeoutMs)`:**
- Caché de promesas por `AudioContext` (`WeakMap`) y por URL (`Map` anidado).
- Timeout de 15 s para evitar bloqueos en Safari con MIME/CORS malo.
- Maneja el error "name already used" reutilizando el processor si ya está registrado.

**Conexiones:** Importado por `cambiar-tono.js` y `karaoke.js`. Resuelve la URL del worklet contra `import.meta.url`, de modo que todos los módulos obtienen exactamente la misma URL y el processor solo se registra una vez.

---

### 2.4 `modules/pitch-shifter-processor.js` (364 líneas)

**Propósito:** Procesador DSP en AudioWorklet para cambio de tono mediante Phase Vocoder (Laroche-Dolson region shift).

**Clase `PitchShifterProcessor extends AudioWorkletProcessor`:**

| Miembro | Descripción |
|---|---|
| `parameterDescriptors` | `pitchRatio` (default 1.0, rango 0.5-2.0, k-rate). |
| `FFTImpl` | Implementación FFT interna (bit-reversal, tablas de coseno/seno). |
| `process(inputs, outputs, parameters)` | Loop principal: appende entrada al anillo, procesa frames completos (hop 128), salida OLA, acota contadores `headIn`/`frameStart` cada `2^31` (P14, B9). Bypass directo si `ratio ≈ 1.0` con purga total de anillos y OLA. |
| `_processFrame(ch, ratio)` | STFT con ventana Hann, `findPeaks`, `shiftPeaks` con corrección de fase `e^{j·dΩ·timeCursor}`, IFFT, OLA acumulada. `timeCursor` avanza una vez por frame (compartido por todos los canales). |
| `computeMagnitudes()`, `findPeaks()`, `shiftPeaks(pitchFactor)` | Análisis de espectro, detección de picos locales, desplazamiento de regiones con corrección de fase. |

**Constantes:** `BLOCK_SIZE=2048`, `HOP_SIZE=128`, `NB_OVERLAPS=16`, `RING_IN=2176`, `SOURCE_LEN=1920`, `BOOST=2.0`, `COUNTER_WRAP_THRESHOLD=2^31`.

**Registro:** `registerProcessor("pitch-shifter-processor", PitchShifterProcessor)`.

**Conexiones:** Cargado por `worklets.js` (`loadPitchShifterProcessor`). Usado por `cambiar-tono.js` (preview y render offline). Probado por `scripts/pitch-harness.cjs`.

---

### 2.4.1 `modules/karaoke-timings.js` (v=6)

**Propósito:** Funciones puras para recalcular tiempos de palabras/líneas de letras sincronizadas (`computeTextLineTimings`).

**Funciones clave:**
- `computeTextLineTimings(segments, totalDuration)` — respeta EXACTAMENTE los tiempos reales por palabra, reparte en porciones contiguas iguales las palabras sin tiempos dentro del rango real del renglón (corrige el bug de duración cero `end = start` que impedía iluminar la palabra), preserva `midi` real o `null` (sin inventar Do4), retorna misma referencia si no hay duración válida.

**Conexiones:** Importado por `karaoke.js` y probado por `scripts/test-audio.mjs`.

---

### 2.4.2 `modules/karaoke-scoring.js` (v=1)

**Propósito:** Evaluación pura de afinación por frame (`evaluatePitchFrame`).

**Funciones clave:**
- `evaluatePitchFrame(freq, targetMidi, tolCents)` — compara frecuencia detectada contra MIDI objetivo en **cents**; `freq <= 0` o objetivo no finito retornan `null`; retorna `{ ok, centsDiff }`.

**Conexiones:** Importado por `karaoke.js` (`accumulateScore`) y probado por `scripts/test-audio.mjs`.

---

### 2.5 `modules/vocal-gate-processor.js` (149 líneas)

**Propósito:** Procesador DSP en AudioWorklet para limpieza automática de voz (expansor descendente continuo por RMS con hold y ataque rápido).

**Clase `VocalGateProcessor extends AudioWorkletProcessor`:**

| Miembro | Descripción |
|---|---|
| `process(inputs, outputs)` | Calcula RMS de todos los canales, envolvente de nivel con attack/hold/release, ganancia objetivo expansor continuo (sin escalón) con piso -18 dB, suavizado de ganancia por muestra, aplica a todos los canales de salida. |

**Constantes:** `UMBRAL_DB=-32`, `PISO_DB=-18`, `RATIO=2.5`, `ATTACK_S=0.01`, `RELEASE_S=0.25`, `HOLD_S=0.12`, `G_ATTACK_S=0.02`, `G_RELEASE_S=0.25`.

**Registro:** `registerProcessor("vocal-gate-processor", VocalGateProcessor)`.

**Conexiones:** Cargado por `worklets.js` (`loadVocalGateProcessor`). Usado por `karaoke.js` (vista previa de voz y mezcla dúo) mediante `createVocalGateNode`. Probado por `scripts/pitch-harness.cjs`.

---

### 2.6 `modules/utils.js` (153 líneas)

**Propósito:** Utilidades globales y componentes visuales no bloqueantes.

**Funciones exportadas:**

| Función | Descripción |
|---|---|
| `$(id)` | `document.getElementById(id)` con fallback a `null` si no hay `document`. |
| `safeAdd(id, event, handler)` | Registro idempotente de listeners mediante `WeakMap` de `Map<evento, Set<handler>>` comparando referencia de la función (no el texto). Evita duplicación al re-entrar a pestañas. |
| `confirmDialog(message, options)` | Diálogo no bloqueante (Promise<boolean>), trampa de foco, Escape/Enter, clic fuera para cancelar. Reemplaza `confirm()`. |
| `toast(msg, type, ms)` | Notificación flotante no bloqueante, apilada abajo a la derecha, autodestrucción, máximo 4 visibles. Reemplaza `alert()`. |

**Conexiones:** Importado por todos los módulos de la app. Es la base para el cumplimiento de `AGENTS.md` (idempotencia de eventos, sin `alert()`/`confirm()`).

---

### 2.7 `supabase-config.js` (66 líneas)

**Propósito:** Configuración e inicialización perezosa del cliente Supabase.

**Funciones:**

| Función | Descripción |
|---|---|
| `getEnv(key, fallback)` | Resuelve variables de entorno en orden: `import.meta.env` (Vite), `window.__ENV__`, `window[key]` (global inyectado en `index.html`). |
| `getSupabaseConfig()` | Retorna `{ url, key }` o lanza error si faltan. |
| `getSupabaseClient()` | Crea y cachea el cliente Supabase (`window.supabase.createClient`). Lanza error si el CDN no cargó. |
| `supabaseApp` (Proxy) | Proxy que vincula métodos del cliente para compatibilidad con destructuring (`const { from } = supabaseApp`). |
| `window.supabaseApp`, `window.getSupabaseClient` | Exposición global para `biblioteca.js` y `cloudflare-storage.js`. |

**Conexiones:** Provee `db` a `biblioteca.js`. Usado por `cloudflare-storage.js` para insertar registros en Supabase.

---

### 2.8 `cloudflare-storage.js` (433 líneas)

**Propósito:** Interfaz cliente para subida, descarga, listado y borrado de archivos binarios en Cloudflare R2 a través del Worker.

**Funciones exportadas (vía `window.CloudflareStorage`):**

| Función | Descripción |
|---|---|
| `getCloudflareConfig()` | Resuelve `window.CLOUDFLARE_R2_BASE_URL` / `VITE_CLOUDFLARE_R2_BASE_URL`, valida HTTPS (excepto localhost). |
| `getCloudflareUploadToken()` | Retorna token Bearer para `/api/upload`, `/api/delete` y `/api/list` (de `window.CLOUDFLARE_UPLOAD_TOKEN` o env Vite). |
| `uploadFileToCloudflare(fileOrBlob, fileName, mimeType, tipo)` | Sube a R2 vía `POST /api/upload` con header `Authorization: Bearer <token>`, timeout 180 s con `AbortController`. Antepone `${tipo}_` al nombre; el Worker guarda la clave como `<tipo>/<timestamp>-<uuid>_<tipo>_<nombre>`. |
| `saveLibraryItemToCloudflare({name, type, blob, transcription, metadata, textoPlano, lyrics, tapModeStyle, isSincronizada, isReadyKaraoke})` | Para texto: inserta en Supabase sin R2. Para audio: sube a R2, inserta en Supabase con `file_path`/`file_url` + los campos opcionales (`lyrics`, `tapModeStyle`, banderas) para que un karaoke derivado se guarde como copia completa del original, compensa borrando R2 si falla el insert. Retorna `{ filePath, fileUrl, id }`. |
| `deleteFileFromCloudflare(filePath)` | Wrapper booleano de `deleteFileFromCloudflareDetailed` (`DELETE /api/delete/<path>` con token Bearer, timeout 15 s). El 404 ya NO se trata como éxito: el borrado de R2 vía Worker es idempotente (200 incluso si el objeto no existe), por lo que un 404 indica ruta/URL equivocada y se reporta como fallo. |
| `deleteFileFromCloudflareDetailed(filePath)` | Igual que acima pero retorna `{ ok, status, error }` con el motivo exacto del fallo, para la tarjeta de mantenimiento de R2. |
| `listFilesFromCloudflare({prefix, cursor, limit})` | `GET /api/list` con token Bearer (timeout 30 s), paginado; retorna `{ objects: [{key, size, uploaded, etag}], truncated, cursor }`. Si el Worker responde 404 explica que falta desplegar la versión con `/api/list`. |

**Conexiones:** Usado por `biblioteca.js` (`saveLibraryItemToSupabase`, `saveManualFileToLibrary`) y `cambiar-tono.js` (`savePitchShiftedToLibrary` vía `window.CloudflareStorage.saveLibraryItemToCloudflare`). Se comunica con `cloudflare-worker.js`.

---

## Sección 3: Los demás archivos (Configuración, Despliegue y Pruebas)

---

### 3.1 `style.css`

**Propósito:** Hoja de estilos global de KaraokeTrain (dirección visual "Escenario/Concierto": negro carbón + oro + magenta).

**Contenido:**
- **Variables (`:root`):** `--bg-main`, `--bg-sidebar`, `--bg-card` (glass), `--text-main`, `--text-muted`, `--accent` (oro `#f5b942`) + **`--btn-on-accent`** (texto oscuro sobre oro, contraste AA), `--accent-secondary` (magenta `#e84393`) con sus variantes, `--danger`, `--border`, `--input-bg` (inputs hundidos) y fuentes unificadas `--font-display` (Orbitron, solo títulos), `--font-ui` (Space Grotesk, cuerpo).
- **Componentes:** sidebar plano con indicador activo en degradado oro→magenta (borde inferior en móvil), tarjetas glassmorphism (`.card`, `.welcome-card`, `.upload-card`) con `backdrop-filter`, botones genéricos en oro + `.btn-danger`, inputs con focus dorado, scrollbars, `:focus-visible`, animación de entrada `tabEntrar` y bloque `prefers-reduced-motion` al final.
- **Fondos por pestaña:** 6 mosaicos SVG inline (data-URI, sin archivos nuevos) aplicados con `.content:has(#<pestaña>.active)` — Afinador, Estudio, Biblioteca, Karaoke, Cambiar Tono y Config; cada uno con vocabulario de formas propio para que no se repitan (ver regla 4.5 de `AGENTS.md`).
- Estilos del afinador (`.afinador-hero`, `.aguja-canvas`, `.current-note` con estados `state-on`/`state-flat`/`state-sharp`/`state-idle`, `.cents-display`, `.guide-text`, animación `note-pop`), componentes de biblioteca, estudio, karaoke, cambiar-tono, temas visuales, avatar y escenarios de karaoke.
- **Temas alternativos:** bloques `claro`/`neon`/`otono` (vía `data-theme`) que solo sobreescriben variables y detalles (p. ej. `.card` sólido en claro); el tema por defecto es `oscuro` (`:root`).

**Conexiones:** Importada en `index.html` como `style.css?v=14`. `AfinadorVisual` lee `--bg-main` mediante `getComputedStyle` en `updateThemeColors()`. Cualquier cambio visual debe actualizar también el mapa de versiones (`AGENTS.md`/`ARQUITECTURA.md`) vía `scripts/bump-version.ps1` y pasar `npm test`.

---

### 3.2 `cloudflare-worker.js` (399 líneas)

**Propósito:** Worker backend en Cloudflare Workers para endpoints HTTP con R2.

**Endpoints:**

| Endpoint | Método | Descripción |
|---|---|---|
| `/` | GET | Estado + versión del Worker (`WORKER_VERSION`) y lista de endpoints. Único endpoint sin auth; permite verificar despliegues desde el dashboard (antes la raíz daba 404 y la prueba del Worker Previews parecía un fallo). |
| `/api/upload` | POST | Sube archivo a R2. Exige `Authorization: Bearer <env.UPLOAD_TOKEN>`. Límite 100 MB (rechaza antes de consumir body). Allowlist MIME: `audio/*`, `text/plain`, `application/octet-stream`. Guarda la clave como `<tipo>/<timestamp>-<uuid>_<nombre saneado>`. Retorna `{ success, filePath, fileUrl, fileName }`. |
| `/api/delete/<key>` | DELETE | Borra objeto de R2. Exige auth. Valida que la clave empiece por prefijo permitido (`audio/`, `voz/`, `pista/`, `karaoke/`, `grabacion/`) o que sea una clave legada de la raíz con formato `<timestamp>_<tipo>_<nombre>` (`LEGACY_ROOT_KEY_PATTERN`: tipo = cualquier palabra minúscula de 1-20 caracteres, para cubrir legados como `sync`; el prefijo de timestamp garantiza que la clave salió del flujo legado), no contenga `..` ni inicie con `/`. Clave inválida → 400. El borrado es idempotente (200 aunque el objeto no exista); el cliente NO trata 404 como éxito. |
| `/api/list` | GET | Lista objetos del bucket (paginado por `cursor`, `limit` 1–1000, `prefix` opcional). Exige auth. Retorna `{ success, objects: [{key, size, uploaded, etag}], truncated, cursor }`. Lo usa la auditoría de R2 de la Biblioteca. |
| `/api/file/<key>` | GET | Descarga/streaming de archivo. Soporte `Range` (206) para `<audio>` seeking. Respuesta 200 incluye `Content-Length` y `X-Content-Type-Options: nosniff`. |

**Seguridad (P12):**
- CORS restringido a `env.ALLOWED_ORIGINS` (lista separada por comas; si no está definida, solo mismo origen del Worker; nunca `*`).
- `UPLOAD_TOKEN` comparado con `timingSafeEqualStrings` (ataque de tiempo).
- `X-Content-Type-Options: nosniff` en todas las respuestas.
- `sanitizeFileName()` normaliza nombres (elimina acentos, caracteres invalidos).

**Conexiones:** Backend de R2 para `cloudflare-storage.js`. Configurado en `wrangler.toml` con bucket `VOCAL_APP_STORAGE` y secreto `UPLOAD_TOKEN`.

---

### 3.3 `wrangler.toml`

**Propósito:** Configuración de despliegue del Worker en Cloudflare y vinculación del bucket R2.

**Variables:** `UPLOAD_TOKEN` como secreto (`npx wrangler secret put UPLOAD_TOKEN`); `ALLOWED_ORIGINS` en `[vars]` como lista separada por comas (URL de Vercel y `http://localhost:5500` para desarrollo).

---

### 3.4 `vercel.json`

**Propósito:** Configuración de despliegue y reescrituras para Vercel.

---

### 3.5 `package.json`

**Propósito:** Manifiesto del proyecto Node.js, dependencias (`supabase-js`) y scripts de prueba.

---

### 3.6 `scripts/test-audio.mjs` (242 líneas)

**Propósito:** Pruebas unitarias automatizadas para funciones de audio puras. Correr con `node scripts/test-audio.mjs`.

**Tests (24/24):**
- `afinador.js`: `noteToFrequency` (A4=440, E2≈82.41, nota inválida→E2), `frequencyToMidi` (440→69, 0/negativo/NaN→null), `midiToNoteName` (69→A4), `frequencyToNoteName` (440→A4).
- `karaoke.js`: `rmsOfAudioBuffer` (silencio=0, tono 0.5=0.5), `computeVoiceNormGain` (silencio=1, voz baja saturada ×16, voz normal≈0.06/rms), `peakOfBuffer` (pico absoluto), `applyStaticGain` (in-place, gain=1 sin cambios).
- `karaoke-timings.js`: `computeTextLineTimings` (letra plana sin words[], words vacío, tiempos reales por palabra, reparte palabras sin tiempos, sin duración válida retorna misma referencia).
- `karaoke-scoring.js`: `evaluatePitchFrame` (440 Hz vs A4 afinado, tolerancia en cents no semitonos, objetivo no finito→null, silencio→null).

---

### 3.7 `scripts/bump-version.ps1` (108 líneas)

**Propósito:** Script PowerShell para incrementar versiones de caché (`?v=N`) de un módulo en todo el proyecto.

**Funcionamiento:** Detecta la versión actual (o 0 si hay solo referencias peladas), avisa si hay versiones divergentes, reemplaza todas las referencias (`archivo.js?v=N` e imports pelados `./archivo.js`) por la nueva versión, y actualiza el mapa de versiones en `AGENTS.md` y `ARQUITECTURA.md`. Finaliza recomendando ejecutar `node scripts/check-versions.cjs`.

---

### 3.8 `scripts/pitch-harness.cjs` (107 líneas)

**Propósito:** Banco de pruebas para `pitch-shifter-processor` y `vocal-gate-processor` mediante simulación de audio en Node.js. Correr con `npm test`.

**Pruebas:**
- Pitch-shifter: seno 440 Hz a 48000 Hz, ratio +1 semitono, verifica pitch dentro de ±4 Hz, coherencia L/R (max|L-R| < 1e-6), ausencia de NaN.
- Vocal-gate: ruido bajo + tono fuerte, verifica que el tono pase con ganancia ≥10× sobre el ruido y ausencia de NaN.

---

### 3.9 `scripts/check-versions.cjs`

**Propósito:** Verificador de versionado `?v=N` en referencias locales del frontend (`index.html`, `script.js`, `modules/*.js`, `cloudflare-storage.js`, `supabase-config.js`) y de coherencia con los mapas de `AGENTS.md` y `ARQUITECTURA.md`. Se ejecuta en `npm test` y falla si falta una versión, si un módulo usa versiones divergentes o si el mapa está desactualizado.

**Resultado actual:** 97 referencias locales, 20 módulos versionados, mapas coherentes.

---

### 3.10 `AUDITORIA-FLUJO.md`

**Propósito:** Reporte técnico de auditoría de flujo, detección de bugs, riesgos de audio/memoria, propuestas de mejoras seguras y plan de acción para KaraokeTrain.

**Contenido:** 8 fases documentadas (Fases 1-3 aplicadas en disco, Fase 4 — Cambiar tono aplicada con hallazgos C1-C6) y secciones de correcciones aplicadas (config, afinador, biblioteca, estudio y karaoke). Incluye verificación automática (`check-versions.cjs`, `test-audio.mjs`, `pitch-harness.cjs`) y plan de acción manual para pruebas en navegador.

---

## Sección 4: Mapa de Versiones de Caché (`?v=`)

Todas las referencias locales a módulos llevan `?v=N`, con una única versión por archivo en todo el frontend. `scripts/bump-version.ps1` sube la versión también en imports pelados y en `AGENTS.md`/`ARQUITECTURA.md`; `node scripts/check-versions.cjs` verifica la coherencia (código y ambos documentos).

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

---

**Estado del documento:** Actualizado tras la Fase 4 — Cambiar tono (C1-C6), tras añadir la auditoría/limpieza de R2 (`modules/mantenimiento-r2.js`, `/api/list` y borrado de claves legadas en `cloudflare-worker.js`), tras la limpieza de codificación y textos de `modules/biblioteca.js`, tras la limpieza de codificación y textos de `modules/estudio.js` (versión `?v=22`) y tras la limpieza de codificación, textos, emojis y avatares de `modules/karaoke.js` (versión `?v=42`). Verificación: `npm test` OK (check-syntax 19 archivos, check-versions 97 referencias y 20 módulos, pitch-harness).



