# Mapa ArquitectÃ³nico de KaraokeTrain (ARQUITECTURA.md)

Este documento detalla la estructura, funcionamiento y flujo de datos de todos los componentes de KaraokeTrain. Se mantiene sincronizado con `AGENTS.md` y con el informe de auditorÃ­a `AUDITORIA-FLUJO.md`.

---

## SecciÃ³n 1: Funcionamiento (Archivos de Interfaz y LÃ³gica de MÃ³dulos)

Cada pestaÃ±a de la app tiene su propio mÃ³dulo bajo `modules/` y se carga de forma lazy desde `script.js` mediante import dinÃ¡mico con versiÃ³n (`?v=N`). Cada pestaÃ±a expone una funciÃ³n `destroyX()` para limpieza al salir (regla de `AGENTS.md`).

---

### 1.1 `index.html`

**PropÃ³sito:** Estructura HTML principal de la aplicaciÃ³n SPA.

**Componentes:**
- Overlay de bienvenida interactivo (tour guiado de 5 pasos para primeros usuarios).
- Barra lateral de navegaciÃ³n (`.sidebar`) con botones: Config, Biblioteca, Estudio, Afinador, Cambiar Tono, Karaoke.
- Contenedores de pestaÃ±as (`.tab`) para cada mÃ³dulo funcional.
- Canvas principal de monitoreo para Karaoke (`#karaokeCanvas`) y Afinador (`#agujaCanvas`).
- Carga diferida de scripts principales y configuraciÃ³n runtime para Supabase y Cloudflare R2.

**Variables globales inyectadas (`env-config.js?v=1`, script clÃ¡sico en `<head>`):**
> Antes eran un `<script>` inline en `index.html`. La CSP de `vercel.json`
> (`script-src 'self'` + hashes SHA-256) lo bloqueaba en cuanto su contenido
> cambiaba, y la app arrancaba en producciÃ³n SIN Supabase ni token R2
> ("Supabase configuration missing" Ã—8 reintentos). Al ser archivo externo,
> `'self'` lo permite siempre y ya no hay hashes que sincronizar.

- `window.VITE_SUPABASE_URL` â€” URL del proyecto Supabase.
- `window.VITE_SUPABASE_ANON_KEY` â€” clave anÃ³nima de Supabase (pÃºblica por diseÃ±o; la protecciÃ³n real es RLS).
- `window.VITE_CLOUDFLARE_R2_BASE_URL` â€” base URL del Worker de Cloudflare R2.
- `window.CLOUDFLARE_UPLOAD_TOKEN` â€” token Bearer para `/api/upload`, `/api/delete` y `/api/list`. âš ï¸ Ver nota de seguridad abajo.
- `window.CLOUDFLARE_R2_CONFIG` â€” configuraciÃ³n de subida a R2.

**Nota de seguridad (token R2 expuesto):** `CLOUDFLARE_UPLOAD_TOKEN` viaja en un archivo estÃ¡tico pÃºblico, asÃ­ que cualquier visitante puede leerlo y subir/borrar objetos del bucket (el propio `wrangler.toml` lo llama SECRETO). MitigaciÃ³n a corto plazo: rotarlo periÃ³dicamente con `npx wrangler secret put UPLOAD_TOKEN` y actualizar `env-config.js`. SoluciÃ³n de fondo: que el Worker autentique con el JWT de sesiÃ³n de Supabase del usuario (o proxy serverless en Vercel) en lugar de un token fijo compartido con el navegador.

**Imports de scripts:**
- `env-config.js?v=1` â€” configuraciÃ³n runtime (clÃ¡sico, sincrÃ³nico en `<head>`; los mÃ³dulos son diferidos, asÃ­ que siempre corre antes).
- `cloudflare-storage.js?v=6` â€” cliente de almacenamiento Cloudflare (mÃ³dulo).
- Supabase CDN (UMD, `defer`).
- `supabase-config.js?v=3` â€” configuraciÃ³n de cliente Supabase (mÃ³dulo).
- `modules/worklets.js?v=6` â€” cargador centralizado de AudioWorklet (mÃ³dulo).
- `script.js?v=22` â€” enrutador y punto de entrada principal (mÃ³dulo).

---

### 1.2 `script.js` (641 lÃ­neas)

**PropÃ³sito:** Enrutador dinÃ¡mico (`showTab`), gestor de carga perezosa (lazy load) de pestaÃ±as con control de secuencia anti-carreras (`navSeq`), limpieza al salir de pestaÃ±as (`cleanupTab`) y punto de entrada (`DOMContentLoaded`).

**Estado global:**
- `state` â€” `{ instrumentalUrl, letraLrc, isRecording }`.
- `currentTabId` â€” id de la pestaÃ±a activa.
- `navSeq` â€” token de navegaciÃ³n para abortar inits tardÃ­os cuando hay clics rÃ¡pidos entre pestaÃ±as.
- `tabsIniciados` â€” `Set` de pestaÃ±as ya inicializadas (evita duplicar listeners al re-entrar).

**Funciones clave:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `cleanupTab(tabId, navAhora)` | Limpieza al salir de un tab. Importa dinÃ¡micamente el mÃ³dulo correspondiente y llama a su `destroyX()` si existe. Soporta: `karaoke` (`destroyKaraoke`), `afinador` (`destroyAfinador`), `cambiar-tono` (`destroyCambiarTono`), `config` (`destroyConfig`), `estudio` (`destroyEstudio`), `biblioteca` (`pauseLibraryPreviews`, `cancelPendingSearch`). Incluye chequeo `navAhora !== navSeq` para abortar si cambiÃ³ la navegaciÃ³n durante los awaits. |
| `showTab(tabId)` | Enrutador principal. Incrementa `navSeq`, llama a `cleanupTab` del tab anterior, activa el tab destino, importa y ejecuta el `initX()` del nuevo tab (una sola vez por sesiÃ³n salvo `cambiar-tono`, que es idempotente). Cada tab carga sus dependencias con `?v=N`. |
| `drawKaraokeMonitor(currentTime, currentFreq, currentFreq2)` | Cachea una referencia al renderizador de `karaoke.js` para evitar import dinÃ¡mico por frame. Lo invoca con los parÃ¡metros recibidos. |
| `iniciarAplicacion()` | Muestra la bienvenida si no se ha visto (`karaokeTrain_bienvenidaVista`) y llama a `showTab("Config")`. |

**Eventos globales registrados con `safeAdd` (idempotentes):**
- Sidebar: `btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke` â†’ `showTab`.
- Afinador: `recordBtn` â†’ `toggleRecording()`.
- Estudio: todos los botones de taps, cargas de pista/voz/letra, auto-scroll, conversiÃ³n de karaokes, auditorÃ­a.
- Biblioteca: `saveLibraryFileBtn`, filtros de carpeta.
- Cambiar tono: `loadPitchKaraokeBtn`, `pitchPlayBtn`, `pitchStopBtn`, `pitchSaveBtn`, `pitchSendToKaraokeBtn`.
- Karaoke: `karaokeTrackSelect` (change), `karaokeDuoSplitToggleBtn`, `karaokeStartBtn`, `karaokeStopBtn`, `karaokeRestartBtn`, `karaokeMixBtn`.
- Config: `refreshMicsBtn`, `testMic1Btn`, `testMic2Btn`, `stopMic1TestBtn`, `stopMic2TestBtn`.
- Bienvenida: `welcomeStartBtn`, `welcomeOmitirBtn`, `verBienvenidaBtn`, `welcomeNextBtn`, `welcomePrevBtn`.

**DOMContentLoaded (L297-663):**
- `initSupabaseWithRetry()` â€” retry en segundo plano (8 intentos, backoff exponencial) para no bloquear el arranque si el CDN de Supabase falla.
- Lectura de tema guardado en `localStorage` con try/catch (modo incÃ³gnito).
- Listeners `timeupdate`/`ended` en `karaokeTrack` y `player` para sincronizar monitor y highlight.
- Carga inicial diferida de `initSettings()` desde `config.js`.

---

### 1.3 `modules/estudio.js` (1372 lÃ­neas)

**PropÃ³sito:** Entorno de mezcla, sincronizaciÃ³n manual con taps (`TapSyncManager`), ediciÃ³n de letras y conversiÃ³n de formatos.

**Imports:**
- `modules/utils.js?v=1` (`$`, `toast`, `confirmDialog`)
- `modules/biblioteca.js?v=6` (funciones de Supabase)
- `modules/afinador.js?v=2` (`noteToFrequency`, `frequencyToMidi`, `midiToNoteName`, `frequencyToNoteName`)
- `modules/audio-controller.js?v=1` (`getAudioController`)
- `modules/karaoke.js?v=33` (`renderKaraokeLyrics`) â€” import estÃ¡tico para evitar depender de `window`.

**Variables de estado:**
- `textSegments`, `autoScrollEnabled`, `studioTrackBlob`, `studioTrackId`, `trackLoadSeq`, `selectedVoiceBlob`, `selectedVoiceId`, `selectedTextId`, `voiceLoadSeq`, `textLoadSeq`.
- `tapSyncManager` â€” instancia Ãºnica de `TapSyncManager` (Ãºnica fuente de verdad del tap-sync, persiste en `localStorage` bajo `karaokeTrain_tapSync`).

**Clase `TapSyncManager`:**

| MÃ©todo | DescripciÃ³n |
|---|---|
| `constructor()` | Inicializa estado: `tapSyncMode`, `tapSyncLines`, `tapSyncTimestamps`, `tapSyncCurrentIndex`, `tapSyncParts`, `currentTapPart`, `tapSyncModeType`, `tapSyncSource`, `tapSyncText`, `tapSyncSession`. |
| `saveToStorage()` | Persiste todo el estado en `localStorage` (JSON). |
| `loadFromStorage()` | Restaura estado desde `localStorage`. Retorna `true` si hay timestamps. |
| `clearStorage()` | Limpia estado e incrementa `tapSyncSession` de forma monÃ³tona (nunca vuelve a 0). |
| `undo()` | Elimina el Ãºltimo timestamp y parte, ajusta el Ã­ndice, reposiciona el player, persiste. |
| `validateState()` | Devuelve `true` si hay timestamps y cubren todas las lÃ­neas (`hechos >= total`). |
| `cancel()` | Cancela la sesiÃ³n, detiene el player, quita listeners de teclado, resetea UI, llama `clearStorage()`. |
| `resume()` | Reanuda sesiÃ³n de taps, incrementa sesiÃ³n, re-engancha teclado, reanuda player. |
| `reattach()` | Re-engancha teclado y player si hay sesiÃ³n activa (al volver al tab Estudio). |
| `recordTap()` | Registra un tap con `player.currentTime`, valida intervalo mÃ­nimo (50 ms) y duraciÃ³n, avanza Ã­ndice, llama `finish()` si se completaron todas las lÃ­neas. |
| `updateTapSyncDisplay()` | Actualiza `tapCurrentLine`, `tapProgress` y auto-scroll del `lyricsText`. |
| `setAutoScroll(enabled)` | Activa/desactiva auto-scroll. |
| `finish()` | Marca sesiÃ³n como terminada, persiste, detiene player, muestra panel de resultado. |
| `getState()` | Retorna `{ index, lineas, timestamps, parts, modo, activo }`. |

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `initEstudio()` | Adjunta listener de `storage` para tap-sync, refresca checklist. No pobla selects (se hace en `script.js` tras el lazy load). |
| `destroyEstudio()` | Incrementa `trackLoadSeq`/`voiceLoadSeq`/`textLoadSeq` (invalida cargas en vuelo), quita listener de teclado, desadjunta listener de `storage`, pausa reproductores del Estudio (`player`, `selectedVoicePlayer`, `window.activeTapPlayer`). No toca `<audio>` de Karaoke. |
| `refreshStudioChecklist()` | Actualiza los indicadores visuales de pista, voz y letra cargadas. |
| `refreshStudioSelectors()` | Refresca los 3 selects (pista, voz, letra) en paralelo con `Promise.allSettled`. |
| `loadTrackOptionsInStudio()` | Llena `studioTrackSelect` con Ã­tems tipo "pista" de Supabase. |
| `loadSelectedTrackFromLibraryStudio()` | Descarga el blob de la pista, crea object URL, asigna a `player`. Usa `trackLoadSeq` como token anti-carrera. Asigna `studioTrackId` solo en el punto de commit (despuÃ©s de verificar blob). Revoca object URLs previas (FIX #26). |
| `loadVoiceOptionsInStudio()` | Llena `voiceLibrarySelect` con Ã­tems tipo "voz". |
| `loadSelectedVoiceFromLibrary()` | Carga voz en `selectedVoicePlayer`, usa `voiceLoadSeq` como token, objeto URL o string, rellena `lyricsText` si hay `textoPlano`. |
| `loadTextOptionsInStudio()` | Llena `textLibrarySelect` con Ã­tems tipo "texto"/"letra". |
| `loadSelectedTextFromLibrary()` | Carga letra en `lyricsText`, usa `textLoadSeq` como token, segmenta texto plano si es necesario, llama `renderKaraokeLyrics()`. |
| `applyCorrectedLyrics()` | Aplica correcciones de letra a `selectedTextId`, guarda en Supabase (`textoPlano`, `lyrics`, `isSincronizada: false`). |
| `segmentarTextoPlano(texto)` | Segmenta texto plano en palabras con `renglon`, saltos de lÃ­nea respetados, `id` global incremental. |
| `editarTiempoPalabraTap(index, nuevoStart)` | Edita el tiempo de un tap ya registrado (sesiÃ³n activa o finalizada), persiste en `localStorage`. |
| `deshacerUltimoTap()` | Llama a `tapSyncManager.undo()`. |
| `decodeAudioBlobToMono(audioSource)` | Decodifica audio a mono (para anÃ¡lisis de pitch de palabras). |
| `fillMissingMidis(words, fallbackMidi)` | Rellena MIDI faltante usando mediana por renglÃ³n o global. |
| `detectWordMidi(audioController, slice, sampleRate)` | Detecta MIDI de una palabra usando frames de 2048 muestras, selecciÃ³n por energÃ­a (RMS), y mediana. |
| `findLineVoicedSpan(monoData, sampleRate, lineStart, lineEnd)` | Encuentra el tramo realmente cantado de una lÃ­nea usando percentil 90 de RMS. |
| `retimeWordsToSpan(words, spanStart, spanEnd)` | Reparte tiempos de palabras dentro de un tramo cantado con peso por longitud de texto. |

**Conexiones:** `estudio.js` depende de `biblioteca.js` (datos), `afinador.js` (utilidades musicales), `audio-controller.js` (detectPitch para palabras), y `karaoke.js` (renderizado de letras). Es llamado desde `script.js` para todos sus eventos de botÃ³n.

---

### 1.4 `modules/karaoke.js` (1187 lÃ­neas)

**PropÃ³sito:** NÃºcleo de grabaciÃ³n sincronizada, renderizado grÃ¡fico del monitor en Canvas y mezcla final.

**Imports:**
- `modules/utils.js?v=1` (`$`, `toast`)
- `modules/biblioteca.js?v=6` (`getLibraryItemsByIdFromSupabase`, `getLibraryItemsByTypeFromSupabase`, `saveToLibrary`)
- `modules/audio-controller.js?v=1` (`getAudioController`)
- `modules/worklets.js?v=6` (`loadVocalGateProcessor`, `createVocalGateNode`)
- `modules/config.js?v=14` (`getSelectedMicId`, `getPentagramTolerance`)
- `modules/afinador.js?v=2` (`midiToNoteName`)
- `modules/karaoke-timings.js?v=2` (`computeTextLineTimings`)
- `modules/karaoke-scoring.js?v=1` (`evaluatePitchFrame`)

**Estado global:**
- `textSegments`, `karaokeLoadedLyrics`, `pitchHistory`, `pitchHistoryP1`, `pitchHistoryP2`, `karaokePitchP1`, `karaokePitchP2`, `smoothedPitchP1`, `smoothedPitchP2`, `karaokeDuoSplitMode`.
- `karaokeAudioController`, `karaokeStream`, `karaokeStream2`, `karaokeChunks`, `karaokeRecordedBlob`, `karaokeBlobReadyResolve/Promise` (promesas diferidas para "Mezclar").
- `karaokeRec` â€” mÃ¡quina de estados `{ phase: REC_PHASE, token, recorders: {p1, p2} }` con fases `IDLE`, `STARTING`, `RECORDING`, `STOPPING`.
- `hayTomaActiva()` â€” retorna `true` si la fase no es `IDLE`.
- `karaokeSelectedTrackBlob`, `karaokeSelectedTrackName`, `karaokeLoadedItem`, `avatarCache`, `avatarImageCache`, `karaokeStageThemeCache` (cachÃ© de tema para no leer localStorage por frame).
- `window.karaokeMediaRecorder` (expuesto globalmente).

**Funciones clave:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `toggleKaraokeDuoSplitMode()` | Alterna modo dÃºo split, actualiza botÃ³n y hint, reseta historiales de pitch. |
| `obtenerPaleta(hue)` | Retorna configuraciÃ³n de colores por tema (clasico, moderno, disco, acustico, fiesta, retrowave). Usa `karaokeStageThemeCache`. |
| `drawKaraokeMonitor(currentTime, currentFreq, currentFreq2)` | Renderiza el canvas del monitor karaoke: pentagrama (notas naturales C2-C6), barras de palabras, rastro de pitch, punto de voz, lÃ­nea de disparo, letras activas. Salta repintado si `document.hidden` o canvas no visible (P15). Usa `getPentagramTolerance()` una vez por frame. |
| `drawRegion(...)` | Dibuja una regiÃ³n del pentagrama (solo o dÃºo): clave de sol, etiquetas de notas, barras de palabras con banda de tolerancia, rastro de pitch, punto actual, lÃ­nea de disparo. |
| `drawLyricsBar(canvas, ctx, currentTime)` | Dibuja la barra de letra actual y la siguiente en la parte inferior del canvas. |
| `startKaraokePreviewLoop()` / `stopKaraokePreviewLoop()` | Loop de rAF para repintar el monitor mientras la pista suena (fuera de grabaciÃ³n). |
| `buildMicConstraints(micId)` | Constraints agnÃ³sticos: sin eco, sin supresiÃ³n de ruido, sin AGC. |
| `requestMicStream(micId)` | Solicita stream de micrÃ³fono con fallback sin `deviceId` si falla el exacto. |
| `rmsOfAudioBuffer(buffer)` / `singingRmsOfBuffer(buffer)` | RMS simple y robusto (percentil 90 por ventanas de 100 ms). |
| `computeVoiceNormGain(buffer)` | Ganancia estÃ¡tica por toma para llevar la voz a `VOICE_WORK_RMS` (0.06), tope Ã—16. |
| `applyStaticGain(buffer, gain)` | Multiplica el buffer in-place por una ganancia fija. |
| `combineDuoVoiceBlobs(blob1, blob2)` | Mezcla dos voces de dÃºo con balance automÃ¡tico de niveles y vocal-gate por micrÃ³fono. |
| `buildVoiceCleanupChain(ctx, sourceNode)` | Cadena de limpieza de voz: paso-alto 90 Hz + recorte 280 Hz (-3.5 dB) + presencia 3.5 kHz (+2 dB). |
| `renderVoicePreview(ctx, decoded, withGate)` | Renderiza vista previa de voz con normalizaciÃ³n, EQ y opcionalmente vocal-gate. |
| `applyVoiceCleanupToBlob(blob)` | Aplica limpieza a un blob de voz y devuelve WAV encodificado. |
| `accumulateScore(quien, time, freq)` | Acumula puntuaciÃ³n de afinaciÃ³n por frase usando `evaluatePitchFrame` en cents. El silencio cuenta como fallo si hay nota objetivo. |
| `summarizeScore(quien)` / `renderScoreboard()` | Resumen de puntuaciÃ³n con estrellas y mejor/peor lÃ­nea. |
| `startKaraokeRecording()` / `stopKaraokeRecording()` / `restartKaraokeRecording()` | Inicia/detiene/reinicia grabaciÃ³n con MediaRecorder (P1 y opcional P2), mÃ¡quina de estados `karaokeRec`, tokens por toma, watchdog para dÃºo. |
| `mixKaraoke()` | Mezcla final: voz + pista, normalizaciÃ³n estÃ¡tica, encode WAV. |

**Conexiones:** `karaoke.js` es consumido por `cambiar-tono.js` (`loadKaraokeSong`, `renderKaraokeLyrics`) y por `estudio.js` (render de letras). Expone `window.syncKaraokeMonitor` y `window.updateKaraokeHighlight` para `script.js`.

---

### 1.5 `modules/biblioteca.js` (1414 lÃ­neas)

**PropÃ³sito:** Gestor de almacenamiento remoto en Supabase y subida de archivos binarios a Cloudflare R2.

**Imports:** `./utils.js?v=1` (`$`, `toast`, `confirmDialog`, `safeAdd`) y carga perezosa de `./mantenimiento-r2.js?v=3` desde `initBiblioteca()` (auditorÃ­a/limpieza de R2).

**CachÃ©s y estado:**
- `libraryCache` (completo, con letras/transcripciones), `libraryCachePromise`, `libraryFetchSeq`.
- `libraryListCache` (ligero, solo columnas de lista), `libraryListPromise`, `libraryListFetchSeq`, `libraryListProjectedCache`.
- `libraryAudioPlayer`, `libraryPlayingItemId` (un solo audio a la vez).
- `librarySearchText`, `libraryCurrentFilter`, `librarySearchTimer`, `libraryRenderSeq`.
- `subidaManualEnCurso` (bloqueo de reentrada para subidas manuales).
- `LIBRARY_LIST_FIELDS` â€” columnas excluyendo campos pesados (lyrics, transcription, textoPlano).

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `invalidateLibraryCache()` | Invalida todos los cachÃ©s, incrementa `libraryFetchSeq`/`libraryListFetchSeq`, dispara evento `window.dispatchEvent(new Event("libraryChanged"))`. |
| `initBiblioteca()` | Enlaza inputs de subida, buscador con debounce (250 ms), botones de acciones y carga bajo demanda `mantenimiento-r2.js` (`initR2Maintenance`). |
| `initSupabase()` | Espera a que `window.supabase` estÃ© disponible (mÃ¡x. 4 s) y configura `db`. |
| `getAllLibraryItemsFromSupabase()` | Tabla completa paginada en bloques de 500, con cachÃ© caliente. |
| `getLibraryListItemsFromSupabase()` | Lista ligera para selectores y tarjetas, con cachÃ© y proyecciÃ³n. |
| `getLibraryItemsByTypeFromSupabase(type)` | Ãtems de un tipo (filtra "texto"/"letra"/"texto_plano"), usa cachÃ© si estÃ¡ disponible, paginado 500. |
| `getLibraryItemsByIdFromSupabase(id)` | Detalle completo de un Ã­tem (usa `maybeSingle` para evitar errores si fue borrado). |
| `updateLibraryItemsFromSupabase(id, changes)` | Actualiza un registro y invalida cachÃ©. |
| `insertLibraryItemInSupabase(payload)` | Inserta fila nueva sin subir audio a R2 (para karaokes de Estudio). |
| `tieneAudioCompartidoEnBiblioteca(id, item)` | Comprueba si otro registro usa el mismo `file_path` o `file_url`. |
| `deleteLibraryItemsFromSupabase(id)` | Borra registro en Supabase primero, luego binario en R2 (si no hay compartido). Si falla R2, el registro ya se fue. |
| `saveLibraryItemToSupabase({name, type, blob, ...})` | Sube a R2 vÃ­a `CloudflareStorage`, inserta en Supabase, compensa borrando R2 si falla el insert. |
| `saveToLibrary(blob, options)` | Contrato explÃ­cito `{ok, item, error}`, usado por mezcla de karaoke. |
| `renderLibrary(filter)` | Renderiza tarjetas con delegaciÃ³n de eventos (Ãºnico listener en el contenedor), filtro por carpeta, buscador local, contador, botones "Cantar" para karaokes sincronizados. |
| `asignarEventosBiblioteca(filter)` | Asigna handlers de eliminaciÃ³n con `confirmDialog` (no bloqueante). |
| `deleteLibraryItem(id, filter)` | Borra un Ã­tem y re-renderiza. |
| `playLibraryItem(item)` | Reproduce audio de un Ã­tem (uno a la vez), maneja errores por identidad. |
| `pauseLibraryPreviews()` | Pausa preview en silencio al salir del tab Biblioteca (cleanup). |
| `cancelPendingSearch()` | Cancela debounce del buscador al cambiar de pestaÃ±a. |
| `pauseLibraryAudio()` / `stopLibraryAudio()` | Pausa/detiene el audio de Biblioteca. |
| `downloadLibraryItem(item)` | Descarga audio de un Ã­tem (solo grabaciones). |
| `saveManualFileToLibrary()` | Subida manual de archivos con validaciÃ³n, progreso, temporizador visible, auto-carga en Estudio, bloqueo `subidaManualEnCurso`. |
| `enviarAlMonitorKaraoke(karaokeItem)` | EnvÃ­a un karaoke al monitor de karaoke (requiere `file_url`). |

**Conexiones:** `biblioteca.js` es el nÃºcleo de datos. Es importado por `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `script.js` y `cloudflare-storage.js`. Dispara evento `libraryChanged` para que otros mÃ³dulos refresquen selectores sin recargar pestaÃ±a.

---

### 1.6 `modules/afinador.js` (1312 lÃ­neas)

**PropÃ³sito:** Afinador vocal en tiempo real con aguja visual basada en Canvas y sonidos guÃ­a.

**Imports:**
- `modules/audio-controller.js?v=1` (`getAudioController`)
- `modules/utils.js?v=1` (`$`, `toast`, `safeAdd`)
- `modules/config.js?v=14` (`getSelectedMicId`)

**Estado:**
- `state.isRecording`, `afinadorVisual`, `pitchLoopTimeout`, `pitchLoopRetries`, `audioContext`, `analyser`, `stream`, `recordingSession`, `afinadorStartInFlight`.
- `PITCH_SUSTAIN` â€” puerta de sostenimiento para evitar notas falsas por ruido.
- `pitchFramePool` â€” pool round-robin de 4 buffers de 2048 muestras (P15).
- `sfxCtx`, `activeGuide` â€” contexto y tono de efectos de sonido.

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `toggleRecording()` | Inicia/detiene grabaciÃ³n del afinador. Usa `afinadorStartInFlight` como guard de reentrada. Cancela tono guÃ­a pendiente al iniciar. |
| `initAfinadorUI()` | Enlaza selectores de nota, dificultad y botÃ³n "Repetir sonido" con `safeAdd`. |
| `destroyAfinador()` | Detiene micrÃ³fono, cierra `sfxCtx` (contexto de efectos), resetea UI, incrementa `recordingSession`. |
| `playGuideTone(freq, seconds)` | Reproduce tono guÃ­a (seno + octava suave) durante 4.5 s con envolvente de entrada/salida. |
| `playCheckSound()` | Dos blips ascendentes al afinar correctamente. |
| `repeatGuideSound()` | Flujo completo: mensaje â†’ retraso 600 ms â†’ tono guÃ­a. |
| `noteToFrequency(noteName)` / `frequencyToMidi(freq)` / `midiToNoteName(midi)` / `frequencyToNoteName(freq)` | Utilidades musicales convertidas entre nota, frecuencia y MIDI. |

**Clase `AfinadorVisual`:**
- Constructor configura Canvas 2D, `ResizeObserver`, `MutationObserver` para tema.
- `setTargetNote()`, `setDifficulty()`, `setPitch(freq)` con lÃ³gica de congelamiento (freeze) y efectos (explosiÃ³n, ondas, chispas del eje).
- `start()`/`stop()`/`destroy()` para el loop de rAF y limpieza de observers.

**Funciones internas:**
- `startAfinador()` â€” crea `AudioContext`, solicita micrÃ³fono con `getUserMedia`, configura `AnalyserNode` (fftSize 2048), inicia `runPitchDetectionLoop` tras 200 ms. Usa variables locales (`miContexto`, `nuevoStream`) para evitar race conditions con sesiones viejas.
- `runPitchDetectionLoop(pitchBuffer, session)` â€” bucle throttled a ~30 Hz (33 ms). Extrae muestras, aplica filtro paso-alto 80 Hz, usa pool de buffers, llama a `audioController.detectPitch()`, valida token de sesiÃ³n, aplica puerta de sostenimiento (`PITCH_SUSTAIN`), actualiza UI (nota, cents, colores). Reintenta hasta 3 veces si el worker estÃ¡ terminado (M4).
- `aplicarPasoAlto(buffer, sampleRate, corteHz)` â€” filtro IIR de paso-alto primer orden, corte 80 Hz.
- `bindAfinadorSelectors()` â€” registra `safeAdd` para `targetNote` (change), `afinadorDifficulty` (change), `repeatGuideBtn` (click).

**Conexiones:** `afinador.js` provee utilidades musicales a `estudio.js` y `karaoke.js`. Usa `audio-controller.js` para detecciÃ³n de pitch en worker. Es limpiado por `script.js` al salir del tab (`destroyAfinador`).

---

### 1.7 `modules/cambiar-tono.js` (732 lÃ­neas)

**PropÃ³sito:** Modificador de frecuencia por semitonos (-12 a +12) para pistas y karaokes.

**Imports:**
- `modules/utils.js?v=1` (`$`, `toast`, `safeAdd`)
- `modules/biblioteca.js?v=6` (funciones de Supabase, `renderLibrary`, `invalidateLibraryCache`)
- `modules/karaoke.js?v=33` (`loadKaraokeSong`)
- `modules/worklets.js?v=6` (`loadPitchShifterProcessor`)
- `modules/audio-controller.js?v=1` (`getAudioController`)

**Estado de control de audio:**
- `pitchAudioContext`, `pitchAudioBuffer`, `pitchSelectedItem`, `pitchWorkletNode`, `pitchSourceNode`, `pitchGainNode`, `pitchIsPlaying`, `pitchStartPending`, `pitchAbortRequested`, `pitchLoadPending`, `pitchOptionsPending`, `sendPending`, `pitchLastSavedId`, `pitchRenderSession` (token anti-zombi).

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `initCambiarTono()` | Registra listeners con `safeAdd` para `pitchSemitones` (y selectores legacy `pitchUpSelect`/`pitchDownSelect`). Llama `onPitchSelectsChange()`. Idempotente (no usa `initUnaVez` en `script.js` porque `destroyCambiarTono` limpia handlers). |
| `destroyCambiarTono()` | Incrementa `pitchRenderSession`, resetea `pitchStartPending`, `pitchAbortRequested=true`, **y resetea `pitchLoadPending`, `pitchOptionsPending`, `sendPending`** (Fase 4 C1). Llama `stopPitchShifted()`, cierra `pitchAudioContext`, nula todo el estado de audio, deshabilita botones Play/Save/Send. |
| `loadPitchKaraokeOptions()` | Llena `pitchKaraokeSelect` con karaokes de Supabase. Usa `pitchOptionsPending` como anti-carrera (B4). Captura `sesion = pitchRenderSession` y chequea antes de escribir en el DOM (Fase 4 C5). |
| `loadSelectedPitchKaraoke()` | Descarga y decodifica audio del Ã­tem seleccionado. Usa `sesion = pitchRenderSession` con chequeos tras cada `await` (FIX #8). Crea `AudioContext` solo si es necesario y verifica sesiÃ³n inmediatamente despuÃ©s (Fase 4 C2). Precarga worklet con `loadPitchShifterProcessor`. |
| `playPitchShifted()` | ReproducciÃ³n en tiempo real con `AudioWorkletNode`. Usa `pitchStartPending` como anti-arranque doble, `pitchAbortRequested` para aborto por "Detener", y `sesion = pitchRenderSession` con chequeo tras crear contexto y tras `resume()` (Fase 4 C2). |
| `stopPitchShifted()` | Detiene `pitchSourceNode`, desconecta nodos, suspende contexto, marca `pitchIsPlaying=false`. |
| `audioBufferToWavBlob(buffer)` | Codificador local WAV PCM16 (mÃ¡ximo 2 canales, fallback si el worker falla). |
| `savePitchShiftedToLibrary()` | Render offline (o bypass si |semitones| < 0.5), codifica WAV, sube a Cloudflare/Supabase, invalida cachÃ© de Biblioteca **despuÃ©s** del chequeo de sesiÃ³n (Fase 4 C6), refresca librerÃ­a y selectores. |
| `sendPitchShiftedToKaraokeMonitor()` | Usa `pitchLastSavedId` para cargar la canciÃ³n en el monitor karaoke vÃ­a `loadKaraokeSong()`, marca `track.dataset.loadedId` y `karaokeTrackSelect.value`. Usa `sendPending` como anti-reentrada (T4). |
| `renderPitchShiftOffline(audioBuffer, semitones, onProgress)` | Render offline con `OfflineAudioContext`, compensa latencia del phase vocoder (2048 + 128 samples), reporta progreso mediante `suspend()`/`resume()` programados, recorta prefijo con `trimAudioBufferFront`. |
| `trimAudioBufferFront(buffer, skip)` | Crea nuevo `AudioBuffer` recortando los primeros `skip` samples. |
| `audioWorkletSoportada()` / `audioWorkletNoSoportado()` | DetecciÃ³n unificada de soporte de AudioWorklet (Fase 4 C3). |

**Ciclo de vida cerrado:** Tokens de sesiÃ³n (`pitchRenderSession`) abortan cargas, renders y subidas si el usuario cambia de pestaÃ±a. Anti-reentrada (`pitchLoadPending`, `pitchStartPending`, `sendPending`). `AudioWorklet` obligatorio (FIX #28).

**Conexiones:** Importado por `script.js` (eventos de botÃ³n). Llama a `loadKaraokeSong` de `karaoke.js` y `invalidateLibraryCache` de `biblioteca.js`.

---

### 1.8 `modules/config.js` (220 lÃ­neas)

**PropÃ³sito:** ConfiguraciÃ³n de hardware (selecciÃ³n y pruebas de micrÃ³fonos), tolerancia del pentagrama, temas visuales.

**Imports:** `./utils.js?v=1` (`$`, `toast`).

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `getSelectedMicId(micNum)` | Retorna el `deviceId` guardado en `localStorage` (`karaokeTrain_mic1` / `karaokeTrain_mic2`). |
| `getPentagramTolerance()` | Retorna tolerancia en cents (default 30) con cachÃ© en memoria (P15, evita lecturas sÃ­ncronas de `localStorage` por frame). |
| `setPentagramTolerance(value)` | Guarda tolerancia en `localStorage` y actualiza cachÃ©. |
| `invalidatePentagramToleranceCache()` | Invalida cachÃ© (usado por evento `storage` de otra pestaÃ±a). |
| `loadAvailableMics()` | Enumera dispositivos de audio de entrada con `navigator.mediaDevices.enumerateDevices()` y llena `mic1Select`/`mic2Select`. |
| `toggleMic2Visibility()` | Muestra/oculta el grupo del micrÃ³fono 2 segÃºn `micCount`. |
| `testMicrophone(micNum)` | Inicia prueba de micrÃ³fono con `getUserMedia`, `AudioContext`, `AnalyserNode` y `requestAnimationFrame`. Guarda `stream._rafId` correctamente para cancelaciÃ³n (P6). |
| `stopMicTest(micNum, {silent})` | Cancela `requestAnimationFrame`, cierra `AudioContext`, detiene tracks del stream. |
| `initSettings()` | Cablea listeners una sola vez (`settingsWiringDone`), **pinta los grids de tema primero** (para que un fallo/lentitud de `enumerateDevices()` no los deje vacÃ­os), carga micrÃ³fonos y aplica `micCount` guardado (cada bloque aislando errores). Registra `pagehide` una sola vez (M1) y listener `storage` para invalidar cachÃ© de tolerancia. |
| `renderThemeOptions(gridId, storageKey, eventName, appTheme)` | Pinta las 6 tarjetas de tema en `#themeGrid` (tema de la app) o `#karaokeThemeGrid` (escenario de karaoke). El `id` de cada tarjeta es **Ãºnico por grid** (`<gridId>-<temaId>`) y el clic se cablea sobre el elemento (no vÃ­a `getElementById`); al hacer clic guarda en `localStorage`, actualiza `data-theme` (si `appTheme`), refresca las tarjetas activas en sitio y despacha `eventName`. La lectura de `localStorage` va con `try/catch` (storage bloqueado no aborta el render). |
| `destroyConfig()` | Detiene pruebas de micrÃ³fono 1 y 2. |
| `inicializarEscenarioDesdeMemoria()` | Dispatcha evento `karaokeThemeChanged` con el tema guardado. |

**Conexiones:** `config.js` es importado por `afinador.js`, `karaoke.js`, `estudio.js` (indirecto) y `script.js`. Provee `getPentagramTolerance()` para el scoring y `getSelectedMicId()` para afinador y karaoke.

---

### 1.9 `modules/mantenimiento-r2.js` (596 lÃ­neas)

**PropÃ³sito:** AuditorÃ­a y limpieza de objetos huÃ©rfanos/duplicados en Cloudflare R2 desde la tarjeta "Mantenimiento de almacenamiento (R2)" de la pestaÃ±a Biblioteca (`#r2MaintenanceCard` en `index.html`).

**Imports:** `./utils.js?v=1` (`$`, `toast`, `confirmDialog`, `safeAdd`) y `./biblioteca.js?v=6` (`getLibraryListItemsFromSupabase`, `invalidateLibraryCache`, `escapeHTML`).

**LÃ³gica:**
- `auditarAlmacenamientoR2()`: invalida cachÃ©, lee la tabla `library` fresca (paginada) y todos los objetos de R2 vÃ­a `CloudflareStorage.listFilesFromCloudflare` (`/api/list` paginado, tope 100 pÃ¡ginas Ã— 500). Compara claves de `file_path` y `file_url` (`/api/file/<clave>` decodificada).
- Clasifica: en uso, huÃ©rfanos borrables (sin fila que los referencie y con mÃ¡s de 10 min desde `uploaded`), recientes excluidos, claves legadas en raÃ­z (`<timestamp>_<tipo>_<nombre>`, sin carpeta), filas con referencia rota (apuntan a un objeto inexistente).
- Duplicados: por contenido (mismo ETag + tamaÃ±o) y por nombre lÃ³gico (quita carpeta, timestamp, uuid y prefijo de tipo; detecta re-subidas de la misma canciÃ³n/tipo).
- `ejecutarAuditoria()` / `borrarHuerfanos(claves)`: pintan resumen + listas (mÃ¡x. 200 filas por secciÃ³n); el borrado exige `confirmDialog`, solo acepta claves marcadas como huÃ©rfanas en la Ãºltima auditorÃ­a, borra secuencialmente con `deleteFileFromCloudflareDetailed` (si existe; fallback al booleano) y re-audita. Cada fallo se muestra con su motivo exacto (HTTP status + mensaje del Worker: 400 clave invÃ¡lida, 401 token, 404 ruta no encontrada, 500 binding, etc.) en la tarjeta y en la consola.
- `borrarRegistroRoto(id)`: elimina de Supabase un registro con referencia rota (su objeto R2 ya no existe; no se toca R2). Reutiliza `deleteLibraryItemsFromSupabase` (conserva audio compartido entre filas y maneja textos planos) y re-audita. En "Duplicados" (contenido y nombre), cada copia en uso muestra el/los registro(s) que la referencian (`"nombre" #id`) para poder borrar el sobrante desde la lista de la biblioteca.
- `initR2Maintenance()`: engancha botones (idempotente con `dataset.r2Bound` y `safeAdd`) y delegaciÃ³n para el botÃ³n ðŸ—‘ por fila.

**Funciones puras exportadas (testeables):** `formatearBytes`, `claveDesdeUrlArchivo`, `clavesDeFila`, `esClaveLegada`, `nombreLogicoDeClave`.

**Conexiones:** Cargado perezosamente por `biblioteca.js`; usa `window.CloudflareStorage` (`listFilesFromCloudflare`, `deleteFileFromCloudflare`).

---

## SecciÃ³n 2: Flujo (MÃ³dulos de Motor, DSP y Servicios Cloud)

---

### 2.1 `modules/audio-controller.js` (494 lÃ­neas)

**PropÃ³sito:** Controlador maestro para comunicaciÃ³n asÃ­ncrona con Web Workers de procesamiento de audio.

**Clases:**

| Clase | DescripciÃ³n |
|---|---|
| `AudioProcessorController` | EnvÃ­a comandos a un Worker clÃ¡sico, maneja `pendingRequests` con IDs, timeouts por comando (60 s por defecto), rechaza pendientes si el worker muere (`onerror`/`onmessageerror`). |
| `AudioControllerRouter` | Router de canales dedicados: `realtime` para `detectPitch`, `offline` para todo lo demÃ¡s (`mixAudio`, `encodeWavToBlob`, filtros, normalizaciÃ³n). Cada canal se instancia perezosamente y se recrea si muere. |

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `getAudioController()` | Retorna el singleton `AudioControllerRouter` (se recrea si estÃ¡ terminado). |
| `destroyAudioController()` | Termina el router y sus canales. |
| `encodeWavToBlob(audioBuffer)` | Codifica un `AudioBuffer` a WAV PCM16Blob vÃ­a worker (zero-copy con `transferables`). |
| `mixAudio(buffers, gains, options)` | Mezcla buffers en el worker. |
| `detectPitch(buffer, sampleRate)` | Detecta pitch en el worker (canal realtime). |
| `applyGain/applyLowPassFilter/detectSilence/normalizeAudio/processInChunks` | Operaciones offline en el worker. |
| `interleave(inputL, inputR)` / `exportStereoWav(audioBuffer)` | Utilidades sÃ­ncronas de interleaving y exportaciÃ³n WAV estÃ©reo. |

**Notas de diseÃ±o:** Las operaciones con `transfer: true` detachan los `ArrayBuffer` de entrada (zero-copy); por defecto (`transfer: false`) se clona y el llamador conserva sus buffers. Documentado en JSDoc de cada funciÃ³n (B8).

**Conexiones:** Singleton compartido por `afinador.js`, `karaoke.js`, `estudio.js` y `cambiar-tono.js`. Se comunica con `audio-processor-worker.js`.

---

### 2.2 `modules/audio-processor-worker.js` (478 lÃ­neas)

**PropÃ³sito:** Web Worker clÃ¡sico para procesamiento de audio en segundo plano (no bloquea el hilo principal).

**Clase `AudioProcessor`:**

| MÃ©todo | DescripciÃ³n |
|---|---|
| `mixAudioBuffers(buffers, gains)` | Mezcla mÃºltiples buffers con ganancias, normaliza si hay clipping (pico > 1). |
| `detectPitch(buffer, sampleRate)` | AutocorrelaciÃ³n con interpolaciÃ³n parabÃ³lica, filtro sub-octava (exige evidencia en octava alta para evitar falsos positivos de ruido rosa), rango 55-1100 Hz. Devuelve -1 si no hay pitch vÃ¡lido. |
| `applyGain(buffer, gain)` | Aplica ganancia fija a un buffer. |
| `applyLowPassFilter(buffer, cutoff, sampleRate)` | Filtro pasa-bajos simple (IIR). |
| `detectSilence(buffer, threshold)` | Detecta silencio por RMS. |
| `normalizeAudio(buffer, targetLevel)` | Normaliza a un nivel objetivo. |
| `processAudioInChunks(buffer, chunkSize)` | Divide buffer en chunks. |
| `encodeWav(channels, sampleRate, numberOfChannels)` | Codifica canales Float32Array a ArrayBuffer WAV PCM16 (mono o estÃ©reo). Valida longitudes de canales. |

**Router de mensajes (`self.onmessage`):**
- Comandos: `mix`, `detectPitch`, `applyGain`, `encodeWav`, `lowPassFilter`, `detectSilence`, `normalize`, `processChunks`.
- Responde con `{ id, result, success }` o `{ id, error, success: false }`.
- `mix`, `applyGain`, `encodeWav`, `lowPassFilter`, `normalize` transfieren el resultado por zero-copy (`[result.buffer]`).

**Conexiones:** Instanciado por `AudioProcessorController` en `audio-controller.js`. Probado por `scripts/pitch-harness.cjs`.

---

### 2.3 `modules/worklets.js` (168 lÃ­neas)

**PropÃ³sito:** Cargador centralizado e idempotente de mÃ³dulos `AudioWorklet`.

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `loadPitchShifterProcessor(audioContext)` | Carga `pitch-shifter-processor` usando `window.__PITCH_WORKLET_URL__` o ruta relativa `./pitch-shifter-processor.js?v=12`. |
| `loadVocalGateProcessor(audioContext, timeoutMs)` | Carga `vocal-gate-processor` desde `./vocal-gate-processor.js?v=4`. |
| `createVocalGateNode(audioContext, channels)` | Crea un `AudioWorkletNode` del vocal-gate con configuraciÃ³n explÃ­cita de canales. |

**FunciÃ³n interna `addModuleOnce(audioContext, url, processorName, timeoutMs)`:**
- CachÃ© de promesas por `AudioContext` (`WeakMap`) y por URL (`Map` anidado).
- Timeout de 15 s para evitar bloqueos en Safari con MIME/CORS malo.
- Maneja el error "name already used" reutilizando el processor si ya estÃ¡ registrado.

**Conexiones:** Importado por `cambiar-tono.js` y `karaoke.js`. Resuelve la URL del worklet priorizando `window.__PITCH_WORKLET_URL__` definida en `index.html`.

---

### 2.4 `modules/pitch-shifter-processor.js` (357 lÃ­neas)

**PropÃ³sito:** Procesador DSP en AudioWorklet para cambio de tono mediante Phase Vocoder (Laroche-Dolson region shift).

**Clase `PitchShifterProcessor extends AudioWorkletProcessor`:**

| Miembro | DescripciÃ³n |
|---|---|
| `parameterDescriptors` | `pitchRatio` (default 1.0, rango 0.5-2.0, k-rate). |
| `FFTImpl` | ImplementaciÃ³n FFT interna (bit-reversal, tablas de coseno/seno). |
| `process(inputs, outputs, parameters)` | Loop principal: appende entrada al anillo, procesa frames completos (hop 128), salida OLA, acota contadores `headIn`/`frameStart` cada `2^31` (P14, B9). Bypass directo si `ratio â‰ˆ 1.0` con purga total de anillos y OLA. |
| `_processFrame(ch, ratio)` | STFT con ventana Hann, `findPeaks`, `shiftPeaks` con correcciÃ³n de fase `e^{jÂ·dÎ©Â·timeCursor}`, IFFT, OLA acumulada. `timeCursor` avanza una vez por frame (compartido por todos los canales). |
| `computeMagnitudes()`, `findPeaks()`, `shiftPeaks(pitchFactor)` | AnÃ¡lisis de espectro, detecciÃ³n de picos locales, desplazamiento de regiones con correcciÃ³n de fase. |

**Constantes:** `BLOCK_SIZE=2048`, `HOP_SIZE=128`, `NB_OVERLAPS=16`, `RING_IN=2176`, `SOURCE_LEN=1920`, `BOOST=2.0`, `COUNTER_WRAP_THRESHOLD=2^31`.

**Registro:** `registerProcessor("pitch-shifter-processor", PitchShifterProcessor)`.

**Conexiones:** Cargado por `worklets.js` (`loadPitchShifterProcessor`). Usado por `cambiar-tono.js` (preview y render offline). Probado por `scripts/pitch-harness.cjs`.

---

### 2.4.1 `modules/karaoke-timings.js` (v=1)

**PropÃ³sito:** Funciones puras para recalcular tiempos de palabras/lÃ­neas de letras sincronizadas (`computeTextLineTimings`).

**Funciones clave:**
- `computeTextLineTimings(segments, totalDuration)` â€” reparte duraciones proporcionalmente cuando faltan tiempos reales, preserva `midi` real o `null` (sin inventar Do4), respeta `words[]` con tiempos reales, reparte palabras sin tiempos dentro del renglÃ³n, retorna misma referencia si no hay duraciÃ³n vÃ¡lida.

**Conexiones:** Importado por `karaoke.js` y probado por `scripts/test-audio.mjs`.

---

### 2.4.2 `modules/karaoke-scoring.js` (v=1)

**PropÃ³sito:** EvaluaciÃ³n pura de afinaciÃ³n por frame (`evaluatePitchFrame`).

**Funciones clave:**
- `evaluatePitchFrame(freq, targetMidi, tolCents)` â€” compara frecuencia detectada contra MIDI objetivo en **cents**; `freq <= 0` o objetivo no finito retornan `null`; retorna `{ ok, centsDiff }`.

**Conexiones:** Importado por `karaoke.js` (`accumulateScore`) y probado por `scripts/test-audio.mjs`.

---

### 2.5 `modules/vocal-gate-processor.js` (139 lÃ­neas)

**PropÃ³sito:** Procesador DSP en AudioWorklet para limpieza automÃ¡tica de voz (expansor descendente continuo por RMS con hold y ataque rÃ¡pido).

**Clase `VocalGateProcessor extends AudioWorkletProcessor`:**

| Miembro | DescripciÃ³n |
|---|---|
| `process(inputs, outputs)` | Calcula RMS de todos los canales, envolvente de nivel con attack/hold/release, ganancia objetivo expansor continuo (sin escalÃ³n) con piso -18 dB, suavizado de ganancia por muestra, aplica a todos los canales de salida. |

**Constantes:** `UMBRAL_DB=-32`, `PISO_DB=-18`, `RATIO=2.5`, `ATTACK_S=0.01`, `RELEASE_S=0.25`, `HOLD_S=0.12`, `G_ATTACK_S=0.02`, `G_RELEASE_S=0.25`.

**Registro:** `registerProcessor("vocal-gate-processor", VocalGateProcessor)`.

**Conexiones:** Cargado por `worklets.js` (`loadVocalGateProcessor`). Usado por `karaoke.js` (vista previa de voz y mezcla dÃºo) mediante `createVocalGateNode`. Probado por `scripts/pitch-harness.cjs`.

---

### 2.6 `modules/utils.js` (132 lÃ­neas)

**PropÃ³sito:** Utilidades globales y componentes visuales no bloqueantes.

**Funciones exportadas:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `$(id)` | `document.getElementById(id)` con fallback a `null` si no hay `document`. |
| `safeAdd(id, event, handler)` | Registro idempotente de listeners mediante `WeakMap` de `Map<evento, Set<handler>>` comparando referencia de la funciÃ³n (no el texto). Evita duplicaciÃ³n al re-entrar a pestaÃ±as. |
| `confirmDialog(message, options)` | DiÃ¡logo no bloqueante (Promise<boolean>), trampa de foco, Escape/Enter, clic fuera para cancelar. Reemplaza `confirm()`. |
| `toast(msg, type, ms)` | NotificaciÃ³n flotante no bloqueante, apilada abajo a la derecha, autodestrucciÃ³n, mÃ¡ximo 4 visibles. Reemplaza `alert()`. |

**Conexiones:** Importado por todos los mÃ³dulos de la app. Es la base para el cumplimiento de `AGENTS.md` (idempotencia de eventos, sin `alert()`/`confirm()`).

---

### 2.7 `supabase-config.js` (66 lÃ­neas)

**PropÃ³sito:** ConfiguraciÃ³n e inicializaciÃ³n perezosa del cliente Supabase.

**Funciones:**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `getEnv(key, fallback)` | Resuelve variables de entorno en orden: `import.meta.env` (Vite), `window.__ENV__`, `window[key]` (global inyectado en `index.html`). |
| `getSupabaseConfig()` | Retorna `{ url, key }` o lanza error si faltan. |
| `getSupabaseClient()` | Crea y cachea el cliente Supabase (`window.supabase.createClient`). Lanza error si el CDN no cargÃ³. |
| `supabaseApp` (Proxy) | Proxy que vincula mÃ©todos del cliente para compatibilidad con destructuring (`const { from } = supabaseApp`). |
| `window.supabaseApp`, `window.getSupabaseClient` | ExposiciÃ³n global para `biblioteca.js` y `cloudflare-storage.js`. |

**Conexiones:** Provee `db` a `biblioteca.js`. Usado por `cloudflare-storage.js` para insertar registros en Supabase.

---

### 2.8 `cloudflare-storage.js` (433 lÃ­neas)

**PropÃ³sito:** Interfaz cliente para subida, descarga, listado y borrado de archivos binarios en Cloudflare R2 a travÃ©s del Worker.

**Funciones exportadas (vÃ­a `window.CloudflareStorage`):**

| FunciÃ³n | DescripciÃ³n |
|---|---|
| `getCloudflareConfig()` | Resuelve `window.CLOUDFLARE_R2_BASE_URL` / `VITE_CLOUDFLARE_R2_BASE_URL`, valida HTTPS (excepto localhost). |
| `getCloudflareUploadToken()` | Retorna token Bearer para `/api/upload`, `/api/delete` y `/api/list` (de `window.CLOUDFLARE_UPLOAD_TOKEN` o env Vite). |
| `uploadFileToCloudflare(fileOrBlob, fileName, mimeType, tipo)` | Sube a R2 vÃ­a `POST /api/upload` con header `Authorization: Bearer <token>`, timeout 180 s con `AbortController`. Antepone `${tipo}_` al nombre; el Worker guarda la clave como `<tipo>/<timestamp>-<uuid>_<tipo>_<nombre>`. |
| `saveLibraryItemToCloudflare({name, type, blob, transcription, metadata, textoPlano})` | Para texto: inserta en Supabase sin R2. Para audio: sube a R2, inserta en Supabase con `file_path`/`file_url`, compensa borrando R2 si falla el insert. Retorna `{ filePath, fileUrl, id }`. |
| `deleteFileFromCloudflare(filePath)` | Wrapper booleano de `deleteFileFromCloudflareDetailed` (`DELETE /api/delete/<path>` con token Bearer, timeout 15 s). El 404 ya NO se trata como Ã©xito: el borrado de R2 vÃ­a Worker es idempotente (200 incluso si el objeto no existe), por lo que un 404 indica ruta/URL equivocada y se reporta como fallo. |
| `deleteFileFromCloudflareDetailed(filePath)` | Igual que acima pero retorna `{ ok, status, error }` con el motivo exacto del fallo, para la tarjeta de mantenimiento de R2. |
| `listFilesFromCloudflare({prefix, cursor, limit})` | `GET /api/list` con token Bearer (timeout 30 s), paginado; retorna `{ objects: [{key, size, uploaded, etag}], truncated, cursor }`. Si el Worker responde 404 explica que falta desplegar la versiÃ³n con `/api/list`. |

**Conexiones:** Usado por `biblioteca.js` (`saveLibraryItemToSupabase`, `saveManualFileToLibrary`) y `cambiar-tono.js` (`savePitchShiftedToLibrary` vÃ­a `window.CloudflareStorage.saveLibraryItemToCloudflare`). Se comunica con `cloudflare-worker.js`.

---

## SecciÃ³n 3: Los demÃ¡s archivos (ConfiguraciÃ³n, Despliegue y Pruebas)

---

### 3.1 `style.css`

**PropÃ³sito:** Hoja de estilos global de KaraokeTrain.

**Contenido:** Variables CSS (`--bg-main`, `--bg-sidebar`, `--bg-card`, `--text-main`, `--text-muted`, `--accent`, `--danger`, `--border`, fuentes unificadas `--font-display`, `--font-ui`, etc.), estilos del afinador (`.afinador-hero`, `.aguja-canvas`, `.current-note` con estados `state-on`/`state-flat`/`state-sharp`/`state-idle`, `.cents-display`, `.guide-text`, animaciÃ³n `note-pop`), componentes de biblioteca, estudio, karaoke, cambiar-tono, temas visuales, avatar y escenarios de karaoke.

**Conexiones:** Importada en `index.html` como `style.css?v=10`. `AfinadorVisual` lee `--bg-main` mediante `getComputedStyle` en `updateThemeColors()`.

---

### 3.2 `cloudflare-worker.js` (399 lÃ­neas)

**PropÃ³sito:** Worker backend en Cloudflare Workers para endpoints HTTP con R2.

**Endpoints:**

| Endpoint | MÃ©todo | DescripciÃ³n |
|---|---|---|
| `/` | GET | Estado + versiÃ³n del Worker (`WORKER_VERSION`) y lista de endpoints. Ãšnico endpoint sin auth; permite verificar despliegues desde el dashboard (antes la raÃ­z daba 404 y la prueba del Worker Previews parecÃ­a un fallo). |
| `/api/upload` | POST | Sube archivo a R2. Exige `Authorization: Bearer <env.UPLOAD_TOKEN>`. LÃ­mite 100 MB (rechaza antes de consumir body). Allowlist MIME: `audio/*`, `text/plain`, `application/octet-stream`. Guarda la clave como `<tipo>/<timestamp>-<uuid>_<nombre saneado>`. Retorna `{ success, filePath, fileUrl, fileName }`. |
| `/api/delete/<key>` | DELETE | Borra objeto de R2. Exige auth. Valida que la clave empiece por prefijo permitido (`audio/`, `voz/`, `pista/`, `karaoke/`, `grabacion/`) o que sea una clave legada de la raÃ­z con formato `<timestamp>_<tipo>_<nombre>` (`LEGACY_ROOT_KEY_PATTERN`: tipo = cualquier palabra minÃºscula de 1-20 caracteres, para cubrir legados como `sync`; el prefijo de timestamp garantiza que la clave saliÃ³ del flujo legado), no contenga `..` ni inicie con `/`. Clave invÃ¡lida â†’ 400. El borrado es idempotente (200 aunque el objeto no exista); el cliente NO trata 404 como Ã©xito. |
| `/api/list` | GET | Lista objetos del bucket (paginado por `cursor`, `limit` 1â€“1000, `prefix` opcional). Exige auth. Retorna `{ success, objects: [{key, size, uploaded, etag}], truncated, cursor }`. Lo usa la auditorÃ­a de R2 de la Biblioteca. |
| `/api/file/<key>` | GET | Descarga/streaming de archivo. Soporte `Range` (206) para `<audio>` seeking. Respuesta 200 incluye `Content-Length` y `X-Content-Type-Options: nosniff`. |

**Seguridad (P12):**
- CORS restringido a `env.ALLOWED_ORIGINS` (lista separada por comas; si no estÃ¡ definida, solo mismo origen del Worker; nunca `*`).
- `UPLOAD_TOKEN` comparado con `timingSafeEqualStrings` (ataque de tiempo).
- `X-Content-Type-Options: nosniff` en todas las respuestas.
- `sanitizeFileName()` normaliza nombres (elimina acentos, caracteres invalidos).

**Conexiones:** Backend de R2 para `cloudflare-storage.js`. Configurado en `wrangler.toml` con bucket `VOCAL_APP_STORAGE` y secreto `UPLOAD_TOKEN`.

---

### 3.3 `wrangler.toml`

**PropÃ³sito:** ConfiguraciÃ³n de despliegue del Worker en Cloudflare y vinculaciÃ³n del bucket R2.

**Variables:** `UPLOAD_TOKEN` como secreto (`npx wrangler secret put UPLOAD_TOKEN`); `ALLOWED_ORIGINS` en `[vars]` como lista separada por comas (URL de Vercel y `http://localhost:5500` para desarrollo).

---

### 3.4 `vercel.json`

**PropÃ³sito:** ConfiguraciÃ³n de despliegue y reescrituras para Vercel.

---

### 3.5 `package.json`

**PropÃ³sito:** Manifiesto del proyecto Node.js, dependencias (`supabase-js`) y scripts de prueba.

---

### 3.6 `scripts/test-audio.mjs` (242 lÃ­neas)

**PropÃ³sito:** Pruebas unitarias automatizadas para funciones de audio puras. Correr con `node scripts/test-audio.mjs`.

**Tests (24/24):**
- `afinador.js`: `noteToFrequency` (A4=440, E2â‰ˆ82.41, nota invÃ¡lidaâ†’E2), `frequencyToMidi` (440â†’69, 0/negativo/NaNâ†’null), `midiToNoteName` (69â†’A4), `frequencyToNoteName` (440â†’A4).
- `karaoke.js`: `rmsOfAudioBuffer` (silencio=0, tono 0.5=0.5), `computeVoiceNormGain` (silencio=1, voz baja saturada Ã—16, voz normalâ‰ˆ0.06/rms), `peakOfBuffer` (pico absoluto), `applyStaticGain` (in-place, gain=1 sin cambios).
- `karaoke-timings.js`: `computeTextLineTimings` (letra plana sin words[], words vacÃ­o, tiempos reales por palabra, reparte palabras sin tiempos, sin duraciÃ³n vÃ¡lida retorna misma referencia).
- `karaoke-scoring.js`: `evaluatePitchFrame` (440 Hz vs A4 afinado, tolerancia en cents no semitonos, objetivo no finitoâ†’null, silencioâ†’null).

---

### 3.7 `scripts/bump-version.ps1` (108 lÃ­neas)

**PropÃ³sito:** Script PowerShell para incrementar versiones de cachÃ© (`?v=N`) de un mÃ³dulo en todo el proyecto.

**Funcionamiento:** Detecta la versiÃ³n actual (o 0 si hay solo referencias peladas), avisa si hay versiones divergentes, reemplaza todas las referencias (`archivo.js?v=N` e imports pelados `./archivo.js`) por la nueva versiÃ³n, y actualiza el mapa de versiones en `AGENTS.md` y `ARQUITECTURA.md`. Finaliza recomendando ejecutar `node scripts/check-versions.cjs`.

---

### 3.8 `scripts/pitch-harness.cjs` (107 lÃ­neas)

**PropÃ³sito:** Banco de pruebas para `pitch-shifter-processor` y `vocal-gate-processor` mediante simulaciÃ³n de audio en Node.js. Correr con `npm test`.

**Pruebas:**
- Pitch-shifter: seno 440 Hz a 48000 Hz, ratio +1 semitono, verifica pitch dentro de Â±4 Hz, coherencia L/R (max|L-R| < 1e-6), ausencia de NaN.
- Vocal-gate: ruido bajo + tono fuerte, verifica que el tono pase con ganancia â‰¥10Ã— sobre el ruido y ausencia de NaN.

---

### 3.9 `scripts/check-versions.cjs`

**PropÃ³sito:** Verificador de versionado `?v=N` en referencias locales del frontend (`index.html`, `script.js`, `modules/*.js`, `cloudflare-storage.js`, `supabase-config.js`) y de coherencia con los mapas de `AGENTS.md` y `ARQUITECTURA.md`. Se ejecuta en `npm test` y falla si falta una versiÃ³n, si un mÃ³dulo usa versiones divergentes o si el mapa estÃ¡ desactualizado.

**Resultado actual:** 91 referencias locales, 19 mÃ³dulos versionados, mapas coherentes.

---

### 3.10 `AUDITORIA-FLUJO.md`

**PropÃ³sito:** Reporte tÃ©cnico de auditorÃ­a de flujo, detecciÃ³n de bugs, riesgos de audio/memoria, propuestas de mejoras seguras y plan de acciÃ³n para KaraokeTrain.

**Contenido:** 8 fases documentadas (Fases 1-3 aplicadas en disco, Fase 4 â€” Cambiar tono aplicada con hallazgos C1-C6). Incluye verificaciÃ³n automÃ¡tica (`check-versions.cjs`, `test-audio.mjs`, `pitch-harness.cjs`) y plan de acciÃ³n manual para pruebas en navegador.

---

## SecciÃ³n 4: Mapa de Versiones de CachÃ© (`?v=`)

Todas las referencias locales a mÃ³dulos llevan `?v=N`, con una Ãºnica versiÃ³n por archivo en todo el frontend. `scripts/bump-version.ps1` sube la versiÃ³n tambiÃ©n en imports pelados y en `AGENTS.md`/`ARQUITECTURA.md`; `node scripts/check-versions.cjs` verifica la coherencia (cÃ³digo y ambos documentos).

- `style.css?v=10`
- `cloudflare-storage.js?v=6`
- `supabase-config.js?v=3`
- `env-config.js?v=1`
- `script.js?v=22`
- `modules/utils.js?v=1`
- `modules/audio-controller.js?v=1`
- `modules/audio-processor-worker.js?v=2`
- `modules/worklets.js?v=6`
- `modules/pitch-shifter-processor.js?v=12`
- `modules/vocal-gate-processor.js?v=4`
- `modules/config.js?v=14`
- `modules/biblioteca.js?v=6`
- `modules/estudio.js?v=15`
- `modules/afinador.js?v=2`
- `modules/cambiar-tono.js?v=8`
- `modules/karaoke.js?v=33`
- `modules/karaoke-timings.js?v=2`
- `modules/karaoke-scoring.js?v=1`
- `modules/mantenimiento-r2.js?v=3`

---

**Estado del documento:** Actualizado tras la Fase 4 â€” Cambiar tono (C1-C6) y tras aÃ±adir la auditorÃ­a/limpieza de R2 (`modules/mantenimiento-r2.js`, `/api/list` y borrado de claves legadas en `cloudflare-worker.js`). VerificaciÃ³n: `npm test` OK (check-syntax, check-versions 19 mÃ³dulos, pitch-harness).



