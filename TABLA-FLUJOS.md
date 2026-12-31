# Tabla de Flujos — KaraokeTrain

Este documento consolida en tablas los **flujos de datos y de audio** de la aplicación, módulo por módulo. Es el complemento operativo de `ARQUITECTURA.md` (Sección 2: Flujo) y de `AGENTS.md`.

> Convención: "→" indica dirección de datos/control. "∥" indica pasos que ocurren en paralelo. Cada tabla cita el archivo y función responsable.

---

## 0. Índice de flujos

| # | Flujo | Módulo principal | Arquivo |
|---|-------|------------------|---------|
| 1 | Navegación y lazy-load de pestañas | Enrutador | `script.js` |
| 2 | Inicio de aplicación (arranque) | Enrutador | `script.js`, `config.js` |
| 3 | Tap-sync (sincronización manual) | Estudio | `modules/estudio.js` (`TapSyncManager`) |
| 4 | Conversión de karaokes línea→palabra | Estudio | `modules/estudio.js` |
| 5 | Auditoría y corrección de karaokes | Estudio | `modules/estudio.js` |
| 6 | Biblioteca: subir archivo (PC → R2 + Supabase) | Biblioteca | `modules/biblioteca.js`, `cloudflare-storage.js`, `cloudflare-worker.js` |
| 7 | Biblioteca: listar / buscar / reproducir | Biblioteca | `modules/biblioteca.js` |
| 8 | Biblioteca: borrar ítem y audio en R2 | Biblioteca | `modules/biblioteca.js`, `cloudflare-storage.js` |
| 9 | Mantenimiento R2 (auditar / borrar huérfanos) | Mantenimiento R2 | `modules/mantenimiento-r2.js` |
| 10 | Afinador vocal en tiempo real | Afinador | `modules/afinador.js`, `modules/audio-controller.js` |
| 11 | Cambiar tono (preview + render offline + guardar) | Cambiar Tono | `modules/cambiar-tono.js`, `modules/worklets.js` |
| 12 | Karaoke: cargar canción y monitor | Karaoke | `modules/karaoke.js` |
| 13 | Karaoke: grabación sincronizada (P1/P2) | Karaoke | `modules/karaoke.js` |
| 14 | Karaoke: mezcla final (voz + pista) | Karaoke | `modules/karaoke.js`, `modules/audio-controller.js` |
| 15 | Karaoke: puntuación de afinación | Karaoke | `modules/karaoke.js`, `modules/karaoke-scoring.js` |
| 16 | DSP: pitch-shifter (AudioWorklet) | Cambiar Tono | `modules/pitch-shifter-processor.js` |
| 17 | DSP: vocal-gate (AudioWorklet) | Karaoke | `modules/vocal-gate-processor.js` |
| 18 | Audio controller (worker maestro) | Compartido | `modules/audio-controller.js`, `modules/audio-processor-worker.js` |
| 19 | Limpieza al salir de pestaña (`destroyX`) | Enrutador | `script.js` |

---

## 1. Flujo de navegación y lazy-load de pestañas

**Archivo:** `script.js` (`showTab`, `cleanupTab`, `iniciarAplicacion`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Usuario | Clic en botón de la sidebar (`btnConfig`, `btnBiblioteca`, `btnEstudio`, `btnAfinador`, `btnCambiarTono`, `btnKaraoke`) | `tabId` (id del tab destino) |
| 2 | `showTab(tabId)` | Incrementa `navSeq` (token anti-carrera por clics rápidos) | `navSeq++` |
| 3 | `cleanupTab(tabAnterior, navAhora)` | Importa dinámicamente el módulo del tab previo y llama a su `destroyX()` si existe | `navAhora !== navSeq` → aborta si cambió la navegación durante los awaits |
| 4 | `showTab` | Activa el tab destino (clase `.active`) | — |
| 5 | `showTab` | Importa dinámicamente el módulo destino con `?v=N` y ejecuta su `initX()` (una sola vez por sesión salvo `cambiar-tono`, idempotente) | Versión de caché del módulo |
| 6 | `script.js` DOMContentLoaded | `initSupabaseWithRetry()` (8 intentos, backoff exponencial), lectura de tema en `localStorage`, listeners `timeupdate`/`ended` en `karaokeTrack` y `player`, carga diferida de `initSettings()` | `window.VITE_SUPABASE_URL`, `window.VITE_CLOUDFLARE_R2_BASE_URL`, etc. |

**Regla de limpieza (`AGENTS.md`):** cada tab expone `destroyX()` para liberar audios, flujos de micrófono (`MediaStream`), animaciones y listeners al cambiar de pestaña.

---

## 2. Flujo de arranque de la aplicación

**Archivos:** `script.js`, `config.js` (`initSettings`)

```
DOMContentLoaded
  ├─ initSupabaseWithRetry() ──┬─ Supabase CDN carga OK → getSupabaseClient()
  │                            └─ falla → reintento (8×, backoff exp.)
  ├─ lee tema de localStorage (try/catch, modo incógnito)
  ├─ listeners timeupdate/ended en karaokeTrack y player
  └─ initSettings() (diferido)
       ├─ pinta grids de tema primero (no bloquear si enumerateDevices() tarda)
       ├─ loadAvailableMics() → mic1Select / mic2Select
       ├─ aplica micCount guardado
       ├─ registra pagehide (una vez) y listener storage (invalidar caché de tolerancia)
       └─ settingsWiringDone (cablea listeners una sola vez)
```

---

## 3. Flujo de tap-sync (sincronización manual con taps)

**Archivo:** `modules/estudio.js` (clase `TapSyncManager`)

| Paso | Actor | Acción | Estado tocado |
|------|-------|--------|---------------|
| 1 | Usuario | Clic "Iniciar Sincronización" (`startTapSyncBtn`) | `tapSyncMode`, `tapSyncSession`, `tapSyncCurrentIndex` |
| 2 | `TapSyncManager.resume()` | Incrementa sesión, re-engancha teclado y player, reanuda reproductor del Estudio | `tapSyncParts`, `tapSyncTimestamps`, `tapSyncLines` |
| 3 | Usuario | Barra espaciadora / `tapBeatBtn` → `recordTap()` | Registra `player.currentTime` como timestamp; valida intervalo mínimo 50 ms |
| 4 | `recordTap()` | Avanza `tapSyncCurrentIndex`; si se completaron todas las líneas → `finish()` | `tapSyncTimestamps[index]`, `tapSyncParts[index]` |
| 5 | `updateTapSyncDisplay()` | Actualiza `tapCurrentLine`, `tapProgress` y auto-scroll de `lyricsText` | UI del tap-sync |
| 6 | `finish()` | Marca sesión terminada, persiste en `localStorage` (`karaokeTrain_tapSync`), detiene player, muestra panel de resultado | `localStorage`, `tapSyncSession` (monótona, nunca vuelve a 0) |
| 7 | Salir del tab Estudio | `destroyEstudio()` → quita listener de teclado, desadjunta listener de `storage`, pausa reproductores (`player`, `selectedVoicePlayer`, `window.activeTapPlayer`) | — |

**Persistencia:** todo el estado se guarda/restaura mediante `saveToStorage()` / `loadFromStorage()` / `clearStorage()` en `localStorage` bajo la clave `karaokeTrain_tapSync`.

---

## 4. Flujo de conversión de karaokes línea → palabra

**Archivo:** `modules/estudio.js` (`convertirKaraokesLineaAPalabraExistentes`, `auditarYCorregirKaraokesExistentes`)

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Clic "Convertir a palabra" (opcional: "Repetir proceso a todos los karaokes") |
| 2 | Estudio | Lee karaokes de Supabase en modo Línea; descarga copia de seguridad antes de modificar |
| 3 | `findLineVoicedSpan()` | Encuentra el tramo realmente cantado de una línea usando percentil 90 de RMS del audio mono |
| 4 | `retimeWordsToSpan()` / `estimateWordWindowsFromLine()` | Reparte tiempos de palabras dentro del tramo cantado con peso por longitud de texto (sin mínimos/máximos/gaps forzados) |
| 5 | `groupWordsToKaraokeSegments()` | Agrupa palabras en segmentos de karaoke; re-valida con `validarYCorregirTiempos()` |
| 6 | Opción `forzarRms` | Omite la guarda `tieneTiemposReales` y re-deriva límites de palabra por RMS aunque existan tiempos guardados (recupera karaokes antiguos distorsionados) |
| 7 | `validarYCorregirTiempos()` | Saneamiento de seguridad: orden, tiempos negativos, solapamientos, `end > start` (`MIN_DUR = 0.05`) |
| 8 | Guarda en Supabase | Invalida caché de biblioteca (`invalidateLibraryCache` → evento `libraryChanged`) |
| 9 | Auditoría | `auditarYCorregirKaraokesExistentes()` lista problemas `noCorregible` (gap muy pequeño, duración mínima imposible) en diálogo scrollable; requieren re-sincronización manual |

---

## 5. Flujo de biblioteca: subir archivo (PC → R2 + Supabase)

**Archivos:** `modules/biblioteca.js` (`saveManualFileToLibrary`, `saveLibraryItemToSupabase`), `cloudflare-storage.js` (`uploadFileToCloudflare`, `saveLibraryItemToCloudflare`), `cloudflare-worker.js` (`POST /api/upload`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Usuario | Selecciona archivo (audio/*, .txt) y tipo (pista/voz/letra) | `File` / `Blob`, `tipo` |
| 2 | `saveManualFileToLibrary()` | Valida archivo, muestra progreso con temporizador visible, bloqueo `subidaManualEnCurso` (anti reentrada) | — |
| 3 | `CloudflareStorage.uploadFileToCloudflare()` | `POST /api/upload` con `Authorization: Bearer <token>`, timeout 180 s, `AbortController` | Blob + `tipo_` antepuesto al nombre |
| 4 | Cloudflare Worker | Guarda en R2 como `<tipo>/<timestamp>-<uuid>_<tipo>_<nombre>` | `{ success, filePath, fileUrl, fileName }` |
| 5 | `saveLibraryItemToSupabase()` | Inserta fila en Supabase con `file_path`/`file_url` + campos opcionales (`lyrics`, `tapModeStyle`, `isSincronizada`, `isReadyKaraoke`) | Registro de Supabase |
| 6 | Compensación | Si falla el insert en Supabase → borra el objeto subido en R2 | — |
| 7 | `invalidateLibraryCache()` | Invalida cachés y dispara `window.dispatchEvent(new Event("libraryChanged"))` | Otros módulos refrescan selectores |

**Nota de seguridad:** `CLOUDFLARE_UPLOAD_TOKEN` viaja en `env-config.js` (estático público). Mitigación: rotar periódicamente o autenticar con JWT de Supabase.

---

## 6. Flujo de biblioteca: listar / buscar / reproducir

**Archivo:** `modules/biblioteca.js`

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | `renderLibrary(filter)` | Lee `libraryListCache` (ligero, sin campos pesados) con paginación 500; filtro por carpeta + buscador local con debounce 250 ms |
| 2 | `getLibraryItemsByTypeFromSupabase(type)` | Usa `libraryByTypeCache` (Map por tipo) para selectores de Estudio y Cambiar Tono sin re-consultar Supabase |
| 3 | `playLibraryItem(item)` | Reproduce audio de un ítem (uno a la vez), maneja errores por identidad; `libraryAudioPlayer` / `libraryPlayingItemId` |
| 4 | Salir del tab Biblioteca | `pauseLibraryPreviews()` / `cancelPendingSearch()` (cleanup) |

---

## 7. Flujo de biblioteca: borrar ítem y audio en R2

**Archivos:** `modules/biblioteca.js` (`deleteLibraryItemsFromSupabase`), `cloudflare-storage.js` (`deleteFileFromCloudflare`, `deleteFileFromCloudflareDetailed`), `cloudflare-worker.js` (`DELETE /api/delete/<key>`)

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Clic borrar en fila → `confirmDialog` (no bloqueante) |
| 2 | `deleteLibraryItemsFromSupabase(id)` | Borra registro en Supabase **primero** |
| 3 | `tieneAudioCompartidoEnBiblioteca(id, item)` | Comprueba si otro registro usa el mismo `file_path` o `file_url`; si hay uso compartido, no borra el binario de R2 |
| 4 | `deleteFileFromCloudflareDetailed(filePath)` | `DELETE /api/delete/<path>` con token Bearer, timeout 15 s; borrado idempotente (200 aunque no exista); 404 = ruta/URL equivocada (no éxito) |
| 5 | Si falla R2 | El registro de Supabase ya se borró; se reporta el motivo exacto (400, 401, 404, 500 binding) |

---

## 8. Flujo de mantenimiento R2 (auditar / borrar huérfanos)

**Archivo:** `modules/mantenimiento-r2.js` (`auditarAlmacenamientoR2`, `ejecutarAuditoria`, `borrarHuerfanos`)

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Clic "🔍 Auditar R2" (`r2AuditBtn`) |
| 2 | `auditarAlmacenamientoR2()` | Invalida caché, lee tabla `library` fresca (paginada) y todos los objetos de R2 vía `GET /api/list` (paginado, tope 100 páginas × 500) |
| 3 | Comparación | Compara claves de `file_path` y `file_url` (`/api/file/<clave>` decodificada) |
| 4 | Clasificación | En uso / huérfanos borrables (sin fila que los reference y >10 min desde `uploaded`) / recientes excluidos / claves legadas en raíz / filas con referencia rota |
| 5 | Duplicados | Por contenido (mismo ETag + tamaño) y por nombre lógico (quita carpeta, timestamp, uuid, prefijo de tipo) |
| 6 | `borrarHuerfanos(claves)` | Exige `confirmDialog`; borra secuencialmente con `deleteFileFromCloudflareDetailed`; re-audita |
| 7 | `borrarRegistroRoto(id)` | Elimina de Supabase registro con referencia rota (objeto R2 ya no existe; no se toca R2) |

**Funciones puras (testeables):** `formatearBytes`, `claveDesdeUrlArchivo`, `clavesDeFila`, `esClaveLegada`, `nombreLogicoDeClave`.

---

## 9. Flujo de afinador vocal en tiempo real

**Archivos:** `modules/afinador.js`, `modules/audio-controller.js` (canal `realtime`), `modules/config.js` (`getSelectedMicId`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Usuario | Clic `recordBtn` → `toggleRecording()` | `afinadorStartInFlight` (guard de reentrada) |
| 2 | `startAfinador()` | Crea `AudioContext`, `getUserMedia` (micrófono), `AnalyserNode` (fftSize 2048) | `stream`, `audioContext`, `analyser` |
| 3 | `runPitchDetectionLoop()` | Bucle throttled ~30 Hz (33 ms); extrae muestras, filtro paso-alto 80 Hz, pool de 4 buffers de 2048 muestras | `pitchFramePool` |
| 4 | `audioController.detectPitch(buffer, sampleRate, 5000 ms)` | Envía al worker canal `realtime` (autocorrelación + interpolación parabólica, rango 55–1100 Hz) | Frecuencia detectada (Hz) o -1 |
| 5 | `PITCH_SUSTAIN` | Puerta de sostenimiento para evitar notas falsas por ruido | — |
| 6 | `AfinadorVisual` | Actualiza UI: nota actual, cents, colores (`state-on`/`state-flat`/`state-sharp`/`state-idle`), animación `note-pop` | Canvas 2D (`agujaCanvas`) |
| 7 | `playGuideTone(freq, seconds)` | Tono guía (seno + octava suave) 4.5 s con envolvente | `sfxCtx`, `activeGuide` |
| 8 | `destroyAfinador()` | Detiene micrófono, cierra `sfxCtx`, resetea UI, incrementa `recordingSession` | — |

---

## 10. Flujo de Cambiar Tono

**Archivo:** `modules/cambiar-tono.js` (+ `worklets.js`, `audio-controller.js`, `karaoke.js`, `biblioteca.js`)

### 10.1 Preview en tiempo real

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Selecciona karaoke (`pitchKaraokeSelect`), ajusta semitonos (-5 a +5), clic "Reproducir" (`pitchPlayBtn`) |
| 2 | `playPitchShifted()` | `pitchStartPending` (anti-arranque doble), `pitchAbortRequested` (aborto por "Detener"), `sesion = pitchRenderSession` con chequeo tras crear contexto y tras `resume()` |
| 3 | `loadPitchShifterProcessor(audioContext)` | Carga AudioWorklet `pitch-shifter-processor.js?v=13` (Phase Vocoder Laroche-Dolson) |
| 4 | `AudioWorkletNode` | Reproducción en tiempo real con `pitchRatio` (0.5–2.0) |
| 5 | Usuario | Clic "Detener" (`pitchStopBtn`) → `stopPitchShifted()` detiene `pitchSourceNode`, desconecta nodos, suspende contexto |

### 10.2 Render offline y guardar

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Clic "Guardar en mi biblioteca" (`pitchSaveBtn`) |
| 2 | `renderPitchShiftOffline(audioBuffer, semitones, onProgress)` | `OfflineAudioContext`, compensa latencia del phase vocoder (2048 + 128 samples), progreso vía `suspend()`/`resume()` programados, `trimAudioBufferFront()` recorta prefijo |
| 3 | `audioBufferToWavBlob(buffer)` | Codificador WAV PCM16 local (máximo 2 canales; fallback si el worker falla) |
| 4 | `trasponerNotasMidi(transcripcion, semitones)` | Copia profunda de segmentos con `midi` desplazados (0–127); **el karaoke original nunca se muta ni se reemplaza** |
| 5 | `savePitchShiftedToLibrary()` | Sube a Cloudflare/Supabase como fila nueva heredando `lyrics`, `tapModeStyle`, `isSincronizada`, `isReadyKaraoke` del original (copia completa, visible en "Convertir a palabra") |
| 6 | `invalidateLibraryCache()` | **Después** del chequeo de sesión (Fase 4 C6); refresca librería y selectores |

### 10.3 Enviar al monitor karaoke

| Paso | Actor | Acción |
|------|-------|--------|
| 1 | Usuario | Clic "Enviar al monitor karaoke" (`pitchSendToKaraokeBtn`) |
| 2 | `sendPitchShiftedToKaraokeMonitor()` | Usa `pitchLastSavedId` → `loadKaraokeSong()` de `karaoke.js`; marca `track.dataset.loadedId` y `karaokeTrackSelect.value`; `sendPending` (anti-reentrada T4) |

**Ciclo de vida cerrado:** `pitchRenderSession++` aborta cargas, renders y subidas si el usuario cambia de pestaña. `destroyCambiarTono()` reseta todo el estado de audio.

---

## 11. Flujo de Karaoke: cargar canción y monitor

**Archivo:** `modules/karaoke.js` (`loadKaraokeSong`, `drawKaraokeMonitor`, `startKaraokePreviewLoop`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Usuario | Selecciona karaoke (`karaokeTrackSelect`, change) |
| 2 | `loadKaraokeSong()` | Carga canción, letra y timings; `computeTextLineTimings(segments, totalDuration)` respeta tiempos reales por palabra |
| 3 | `renderKaraokeLyrics()` | Renderiza letras en el canvas (`karaokeCanvas`, 1800×740) |
| 4 | `startKaraokePreviewLoop()` | Loop de rAF repinta el monitor mientras la pista suena (fuera de grabación) |
| 5 | `drawKaraokeMonitor(currentTime, currentFreq, currentFreq2)` | Dibuja pentagrama (notas C2–C6), barras de palabras, rastro de pitch, punto de voz, línea de disparo, letras activas; salta repintado si `document.hidden` o canvas no visible (P15) |
| 6 | `getPentagramTolerance()` | Tolerancia en cents (default 30) con caché en memoria (P15) |

---

## 12. Flujo de Karaoke: grabación sincronizada (P1/P2)

**Archivo:** `modules/karaoke.js` (`startKaraokeRecording`, `stopKaraokeRecording`, `restartKaraokeRecording`, `mixKaraoke`)

| Paso | Actor | Acción | Máquina de estados (`karaokeRec`) |
|------|-------|--------|-----------------------------------|
| 1 | Usuario | Clic "Iniciar Grabación" (`karaokeStartBtn`, `.btn-danger`) | `IDLE → STARTING → RECORDING` |
| 2 | `requestMicStream(micId)` | `getUserMedia` con constraints agnósticos (sin eco, sin supresión de ruido, sin AGC); fallback sin `deviceId` si falla el exacto | `karaokeStream`, `karaokeStream2` |
| 3 | `buildMicConstraints(micId)` / `buildVoiceCleanupChain(ctx, sourceNode)` | Cadena de limpieza de voz: paso-alto 90 Hz + recorte 280 Hz (-3.5 dB) + presencia 3.5 kHz (+2 dB) | `createVocalGateNode` (AudioWorklet `vocal-gate-processor`) |
| 4 | `MediaRecorder` (P1 y opcional P2) | Graba voz; `karaokeVoiceStartOffset` captura offset entre pista y recorder para alinear en la mezcla | `karaokeChunks`, `karaokeChunks2` |
| 5 | `karaokeRec` | Fases `IDLE`, `STARTING`, `RECORDING`, `STOPPING`; `token` identifica cada toma; watchdog por si un `onstop` no llega (tope `karaokeWatchdogReintentos`) | — |
| 6 | Usuario | Clic "Detener" (`karaokeStopBtn`) → `stopKaraokeRecording()` | `RECORDING → STOPPING → IDLE`; resuelve `karaokeBlobReadyPromise` |
| 7 | `restartKaraokeRecording()` | Reinicia grabación (mismo flujo) | — |

**Prevención de acople (`AGENTS.md` §2):** eliminado monitoreo en vivo de micrófono en Karaoke (sin checkbox "Escucharme mientras canto") para evitar realimentación acústica por altavoces.

---

## 13. Flujo de Karaoke: mezcla final (voz + pista)

**Archivos:** `modules/karaoke.js` (`mixKaraoke`, `combineDuoVoiceBlobs`, `applyVoiceCleanupToBlob`), `modules/audio-controller.js` (`mixAudio`, `encodeWavToBlob`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Usuario | Clic "Mezclar" (`karaokeMixBtn`) |
| 2 | `mixKaraoke()` | Mezcla final: voz + pista; normalización estática; encode WAV | `karaokeRecordedBlob`, `karaokeSelectedTrackBlob` |
| 3 | `computeVoiceNormGain(buffer)` | Ganancia estática por toma para llevar la voz a `VOICE_WORK_RMS` (0.06), tope ×16 | `applyStaticGain(buffer, gain)` |
| 4 | `combineDuoVoiceBlobs(blob1, blob2)` | Mezcla dos voces de dúo con balance automático de niveles y vocal-gate por micrófono | `karaokeDuoP2Active`, `karaokeDuoCombined` |
| 5 | `encodeWavToBlob(audioBuffer)` | Codificación WAV PCM16 vía worker (zero-copy con `transferables`) | `Blob audio/wav` |
| 6 | `saveToLibrary(blob, options)` | Guarda mezcla en Biblioteca (contrato `{ok, item, error}`) | Registro en Supabase + R2 |

---

## 14. Flujo de Karaoke: puntuación de afinación

**Archivos:** `modules/karaoke.js` (`accumulateScore`, `summarizeScore`, `renderScoreboard`), `modules/karaoke-scoring.js` (`evaluatePitchFrame`)

| Paso | Actor | Acción | Datos que viajan |
|------|-------|--------|------------------|
| 1 | Durante grabación | `accumulateScore(quien, time, freq)` compara frecuencia detectada contra MIDI objetivo en **cents** | `freq`, `targetMidi`, `tolCents` |
| 2 | `evaluatePitchFrame()` | `freq <= 0` o objetivo no finito → `null`; retorna `{ ok, centsDiff }` | `{ ok, centsDiff }` |
| 3 | `scoreData` / `wordScoreData` | Frames totales/afinados por índice de segmento y cantante; voto mayoritario por palabra (>50% frames afinados) | `P1`, `P2` |
| 4 | `summarizeScore(quien)` / `renderScoreboard()` | Resumen con estrellas y mejor/peor línea | UI de puntuación |

---

## 15. Flujo de DSP: pitch-shifter (AudioWorklet)

**Archivo:** `modules/pitch-shifter-processor.js` (`PitchShifterProcessor`)

| Paso | Actor | Acción | Constantes |
|------|-------|--------|------------|
| 1 | `worklets.js` (`loadPitchShifterProcessor`) | Registra `pitch-shifter-processor` en el `AudioContext` | `BLOCK_SIZE=2048`, `HOP_SIZE=128` |
| 2 | `process(inputs, outputs, parameters)` | Loop principal: appende entrada al anillo, procesa frames completos (hop 128), salida OLA (Overlap-Add); acota contadores cada 2^31 (P14, B9) | `NB_OVERLAPS=16`, `RING_IN=2176` |
| 3 | Bypass directo | Si `ratio ≈ 1.0`: purga total de anillos y OLA sin procesar | `BOOST=2.0` |
| 4 | `_processFrame(ch, ratio)` | STFT con ventana Hann, `findPeaks`, `shiftPeaks` con corrección de fase `e^{j·dΩ·timeCursor}`, IFFT, OLA acumulada | `SOURCE_LEN=1920` |

**Usado por:** `cambiar-tono.js` (preview y render offline). Probado por `scripts/pitch-harness.cjs`.

---

## 16. Flujo de DSP: vocal-gate (AudioWorklet)

**Archivo:** `modules/vocal-gate-processor.js` (`VocalGateProcessor`)

| Paso | Actor | Acción | Constantes |
|------|-------|--------|------------|
| 1 | `worklets.js` (`loadVocalGateProcessor`, `createVocalGateNode`) | Crea `AudioWorkletNode` del vocal-gate con configuración explícita de canales | `UMBRAL_DB=-32`, `PISO_DB=-18` |
| 2 | `process(inputs, outputs)` | Calcula RMS de todos los canales; envolvente de nivel con attack/hold/release; ganancia objetivo expansor continuo (sin escalón) con piso -18 dB; suavizado de ganancia por muestra; aplica a todos los canales de salida | `RATIO=2.5`, `ATTACK_S=0.01`, `RELEASE_S=0.25`, `HOLD_S=0.12` |

**Usado por:** `karaoke.js` (vista previa de voz y mezcla dúo mediante `createVocalGateNode`).

---

## 17. Flujo del Audio Controller (worker maestro)

**Archivos:** `modules/audio-controller.js` (`AudioProcessorController`, `AudioControllerRouter`), `modules/audio-processor-worker.js` (`AudioProcessor`)

| Paso | Actor | Acción | Canal |
|------|-------|--------|-------|
| 1 | Cualquier módulo | Llama `getAudioController()` → singleton `AudioControllerRouter` | — |
| 2 | `AudioControllerRouter` | Router de canales dedicados: `realtime` para `detectPitch`, `offline` para todo lo demás (`mixAudio`, `encodeWavToBlob`, filtros, normalización) | `realtime` ∥ `offline` |
| 3 | `AudioProcessorController.execute()` | Envía comando al Web Worker clásico con `pendingRequests` (IDs), timeouts por comando (60 s default, 1500 ms para karaoke pitch, 5 s afinador); rechaza pendientes si el worker muere | `postMessage({command, data, id})` |
| 4 | `AudioProcessor` (worker) | Ejecuta comando: `mix` (mezcla con ganancias, normaliza si clipping), `detectPitch` (autocorrelación, filtro sub-octava), `applyGain`, `encodeWav` (WAV PCM16), `lowPassFilter`, `detectSilence`, `normalize`, `processChunks` | Responde `{id, result, success}` o `{id, error, success:false}` |
| 5 | Zero-copy | `transfer: true` desancla ArrayBuffers del hilo principal (zero-copy); default `false` clona y el llamador conserva sus buffers | `[result.buffer]` |
| 6 | `destroyAudioController()` | Termina router y sus canales | — |

**Comandos del worker:** `mix`, `detectPitch`, `applyGain`, `encodeWav`, `lowPassFilter`, `detectSilence`, `normalize`, `processChunks`.

**Utilidades síncronas (hilo principal):** `interleave(inputL, inputR)`, `exportStereoWav(audioBuffer)`.

---

## 18. Tabla resumen: dependencias entre módulos (grafo de flujos)

| Módulo | Importa (dependencias) | Es importado por |
|--------|------------------------|------------------|
| `script.js` | (todos los módulos vía lazy import) | — (punto de entrada) |
| `modules/utils.js` | — | todos los módulos |
| `modules/config.js` | `utils.js` | `afinador.js`, `karaoke.js`, `estudio.js` (indirecto), `script.js` |
| `modules/audio-controller.js` | — | `afinador.js`, `karaoke.js`, `estudio.js`, `cambiar-tono.js` |
| `modules/audio-processor-worker.js` | — | `audio-controller.js` |
| `modules/worklets.js` | — | `cambiar-tono.js`, `karaoke.js` |
| `modules/pitch-shifter-processor.js` | — | `worklets.js` |
| `modules/vocal-gate-processor.js` | — | `worklets.js` |
| `modules/biblioteca.js` | `utils.js`, `mantenimiento-r2.js` (lazy) | `estudio.js`, `karaoke.js`, `cambiar-tono.js`, `script.js`, `cloudflare-storage.js` |
| `modules/cloudflare-storage.js` | `supabase-config.js` | `biblioteca.js`, `cambiar-tono.js` |
| `modules/estudio.js` | `utils.js`, `biblioteca.js`, `afinador.js`, `audio-controller.js`, `karaoke.js` | `script.js` |
| `modules/afinador.js` | `audio-controller.js`, `utils.js`, `config.js` | `estudio.js` (utilidades), `karaoke.js` (utilidades), `script.js` |
| `modules/karaoke.js` | `utils.js`, `biblioteca.js`, `audio-controller.js`, `worklets.js`, `config.js`, `afinador.js`, `karaoke-timings.js`, `karaoke-scoring.js` | `cambiar-tono.js`, `estudio.js`, `script.js` |
| `modules/cambiar-tono.js` | `utils.js`, `biblioteca.js`, `karaoke.js`, `worklets.js`, `audio-controller.js` | `script.js` |
| `modules/mantenimiento-r2.js` | `utils.js`, `biblioteca.js` | `biblioteca.js` (lazy) |
| `modules/karaoke-timings.js` | — | `karaoke.js`, `scripts/test-audio.mjs` |
| `modules/karaoke-scoring.js` | — | `karaoke.js`, `scripts/test-audio.mjs` |

---

## 19. Mapa de versiones de caché (`?v=N`) asociado a cada flujo

| Archivo | Versión | Flujo(s) principales |
|---------|---------|----------------------|
| `style.css` | v=14 | Visual de todos los flujos (temas, componentes) |
| `env-config.js` | v=1 | Arranque (config runtime Supabase/R2) |
| `cloudflare-storage.js` | v=7 | Biblioteca subida/borrado/listado (R2) |
| `supabase-config.js` | v=3 | Arranque y cliente Supabase |
| `script.js` | v=28 | Navegación, limpieza de tabs, arranque |
| `modules/utils.js` | v=2 | `safeAdd`, `toast`, `confirmDialog` (todos los flujos) |
| `modules/audio-controller.js` | v=4 | Worker maestro (todos los flujos de audio) |
| `modules/audio-processor-worker.js` | v=4 | Procesamiento offline en worker |
| `modules/worklets.js` | v=7 | Carga AudioWorklets (Cambiar tono, Karaoke) |
| `modules/pitch-shifter-processor.js` | v=13 | Cambiar tono (DSP) |
| `modules/vocal-gate-processor.js` | v=6 | Karaoke (DSP de voz) |
| `modules/config.js` | v=18 | Micrófonos, tolerancia, temas |
| `modules/biblioteca.js` | v=12 | Subida, listado, borrado (R2 + Supabase) |
| `modules/estudio.js` | v=22 | Tap-sync, conversión, auditoría |
| `modules/afinador.js` | v=3 | Afinador vocal en tiempo real |
| `modules/cambiar-tono.js` | v=13 | Cambio de tono (preview, render, guardar) |
| `modules/karaoke.js` | v=41 | Karaoke (monitor, grabación, mezcla, scoring) |
| `modules/karaoke-timings.js` | v=6 | Timings de letras |
| `modules/karaoke-scoring.js` | v=1 | Puntuación de afinación |
| `modules/mantenimiento-r2.js` | v=4 | Auditoría y limpieza de R2 |

---

## 20. Reglas de oro que rigen todos los flujos

1. **Lazy import con versión:** toda lógica pesada se carga bajo demanda con `?v=N` (`AGENTS.md` §1, §3).
2. **Limpieza al salir (`cleanupTab`):** cada tab implementa `destroyX()` para liberar audios, `MediaStream`, animaciones y listeners (`AGENTS.md` §1).
3. **Idempotencia de eventos (`safeAdd`):** `safeAdd(id, event, handler)` de `modules/utils.js` evita duplicación de listeners (`AGENTS.md` §1).
4. **Sin `alert()`/`confirm()`:** usar `toast(msg, type)` y `confirmDialog(msg, options)` (`AGENTS.md` §1).
5. **Tap-sync centralizado:** todas las variables de tap-sync via `TapSyncManager` (`AGENTS.md` §1).
6. **DSP en workers dedicados:** `AudioWorklet` para pitch-shifter y vocal-gate; Web Worker clásico para mezcla/encode (`AGENTS.md` §2).
7. **No monitoreo en vivo en Karaoke:** prevención de acople/realimentación (`AGENTS.md` §2).
8. **Misma versión `?v=N` por archivo** en todo el proyecto; verificado por `node scripts/check-versions.cjs` (`AGENTS.md` §3).

---

**Estado:** Documento generado a partir de `ARQUITECTURA.md`, `AGENTS.md`, `index.html` y los módulos de `modules/`. Sincronizado con el mapa de versiones de caché de `ARQUITECTURA.md` §4.
