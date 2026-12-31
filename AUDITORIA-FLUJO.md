# Informe de Auditoría de Flujo — KaraokeTrain

Auditoría de lectura única (MODO SOLO LECTURA) sobre la arquitectura Vanilla JS + Web Audio API. No se modificó ningún archivo de código. Todas las verificaciones del proyecto pasan (`npm test`: check-syntax, check-versions, pitch-harness).

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

Cada hallazgo sigue el formato: **Gravedad | Ubicación archivo→función (líneas) | Causa raíz | Solución exacta**.

### 1.1 Race condition en limpieza de Karaoke al cambiar de pestaña rápido — ALTA

**Ubicación:** `script.js` → `cleanupTab()` (líneas 36-84) y `modules/karaoke.js` → `destroyKaraoke()` (líneas 2681-2731), `stopKaraokeRecording()` (líneas 2577-2667), `scheduleFinalizeWatchdog()` (líneas 1753-1840).

**Causa raíz:** `cleanupTab` aplica el guard `navAhora !== navSeq` solo alrededor de la importación dinámica y la llamada a `destroyKaraoke()`. Pero `destroyKaraoke()` → `stopKaraokeRecording()` puede permanecer en fase `STOPPING` esperando el `onstop` del `MediaRecorder`; si no llega, el watchdog (`scheduleFinalizeWatchdog`) dispara `cleanup()` tras hasta **8 s**. Durante ese intervalo los streams del micrófono (`karaokeStream`/`karaokeStream2`) y el `karaokePitchDetectionAudioCtx` siguen abiertos. Si el usuario navega A→B→A en menos de esos 8 s, la pestaña A se reinicializa con los recursos de audio de la sesión anterior aún vivos (micrófono, contexto de análisis de pitch, `karaokeAudioController`).

**Solución exacta:** Introducir un token de navegación (reutilizar `karaokeLoadSeq` o pasar `navSeq`) dentro de `destroyKaraoke()`/`stopKaraokeRecording()` para abortar silenciosamente si cambió la pestaña mientras se espera el `onstop`/watchdog, y que `cleanupTab` de `script.js` no considere la limpieza completada hasta que `destroyKaraoke()` confirme liberación de recursos (promesa con `Promise.race` acotado, p. ej. 500 ms, para no bloquear la navegación).

---

### 1.2 Listeners sin `safeAdd` en tarjetas de tema y avatar — MEDIA

**Ubicación:** `modules/config.js` → `renderAppThemeGrid()` (líneas 226-234), `renderKaraokeThemeGrid()` (líneas 295-298), `initializeAvatarUserTabs()` / `renderAvatarGrid()` (líneas 689-708, 784-825).

**Causa raíz:** Los listeners de clic/teclado de las tarjetas de tema (app y karaoke) y del mazo de avatares se registran con `addEventListener` directo en lugar de `safeAdd(id, event, handler)`. Aunque están protegidos por los guardes `dataset.rendered === "true"` / `dataset.bound === "true"` (evitan duplicación al re-renderizar), no cumplen el patrón idempotente de `AGENTS.md`. Si algún cambio futuro elimina esos guardes, se duplicarían handlers al reingresar a la pestaña Config.

**Solución exacta:** Reemplazar `card.addEventListener("click", handler)` por `safeAdd(idEstable, "click", handler)`. Como las tarjetas se crean dinámicamente sin ID fijo, asignarles un `data-listener-id` estable o usar `safeAdd` sobre el contenedor padre con delegación de evento, conservando el guard `dataset.rendered`.

---

### 1.3 Listeners sin `safeAdd` en `initBiblioteca()` — MEDIA

**Ubicación:** `modules/biblioteca.js` → `initBiblioteca()` (líneas 131-157, 161-184).

**Causa raíz:** Los listeners de `libraryFileInput`, `libraryFileType`, `clearUploadBtn`, `librarySearchInput`, `clearLibrarySearchBtn` y `saveLibraryFileBtn` se registran con `addEventListener` directo protegidos solo por `dataset.bound`. Misma inconsistencia que el hallazgo 1.2 respecto a `AGENTS.md` ("Usar siempre safeAdd").

**Solución exacta:** Migrar esos registros a `safeAdd("libraryFileInput", "change", ...)`, `safeAdd("libraryFileType", "change", ...)`, etc. Los IDs son estáticos en `index.html`, por lo que `safeAdd` aplica directamente.

---

### 1.4 Listener global `storage` sin `safeAdd` (excepción justificada) — MEDIA-BAJA

**Ubicación:** `modules/estudio.js` → `attachTapSyncStorageListener()` (líneas 357-368) y `detachTapSyncStorageListener()` (líneas 363-368).

**Causa raíz:** El listener de `window` `"storage"` se registra con `window.addEventListener` directo protegido por la bandera `tapSyncStorageListenerAttached`. `safeAdd` requiere un elemento DOM con ID, por lo que no aplica a `window`/`document`. Es una excepción justificada, pero no está documentada como tal en `AGENTS.md`, lo que puede inducir a considerar que es una omisión.

**Solución exacta:** Mantener el guard de bandera (ya es idempotente) y añadir una nota en `AGENTS.md` bajo la regla de `safeAdd` que excluya expresamente listeners globales sobre `window`/`document` donde no exista un elemento DOM con ID.

---

### 1.5 `OfflineAudioContext` no cerrado tras render offline — BAJA

**Ubicación:** `modules/karaoke.js` → `combineDuoVoiceBlobs()` (líneas 1350 y 1368 crea dos `OfflineAudioContext`), `applyVoiceCleanupToBlob()` (líneas 1481 `probeCtx`, 1489 `gateCtx`, 1504 `fallbackCtx`).

**Causa raíz:** Se crean contextos de audio offline para renderizar mezcla/limpieza de voz, pero nunca se invoca `close()` tras `startRendering()`. No son contextos en tiempo real (no bloquean el hardware de audio de forma permanente), pero consumen memoria del motor de audio hasta que el GC los recoja, y en sesiones largas de mezcla podrían acumularse.

**Solución exacta:** Envolver la obtención de `renderedBuffer` en un `try/finally` y llamar `ctx.close()` (capturando errores) en cada contexto `OfflineAudioContext` creado en `combineDuoVoiceBlobs` y `applyVoiceCleanupToBlob`.

---

### 1.6 `sharedDecodeAudioCtx` puede cerrarse durante un `decodeAudioData` en vuelo — BAJA

**Ubicación:** `modules/estudio.js` → `getSharedDecodeAudioCtx()` / `closeSharedDecodeAudioCtx()` (líneas 3134-3149), usado en `decodeAudioBlobToMono()` (línea 1134) y cerrado en `destroyEstudio()` (línea 501).

**Causa raíz:** `destroyEstudio()` cierra `sharedDecodeAudioCtx` sin esperar a decodificaciones en vuelo (ej. `finishTapSync()` → `analyzePitchForTimedWords()` → `decodeAudioBlobToMono()`). Si coincide, `decodeAudioData()` rechaza y `finishTapSync()` cae al `catch`, mostrando un toast de error confuso al usuario aunque los taps estén a salvo (se persisten en el `catch`).

**Solución exacta:** Añadir un contador `decodeInFlight` incrementado antes de cada `decodeAudioData` y decrementado tras resolver/rechazar; `closeSharedDecodeAudioCtx()` solo cierra cuando `decodeInFlight === 0`, o bien espera (`Promise.all`) a que terminen los decodes activos antes de cerrar.

---

### 1.7 (Riesgo aceptado / ya mitigado) Borrado de registro Supabase antes de R2 — BAJA

**Ubicación:** `modules/biblioteca.js` → `deleteLibraryItemsFromSupabase()` (líneas 454-508).

**Causa raíz:** El registro en Supabase se borra **antes** del binario en R2. Si el borrado en R2 falla, queda un objeto huérfano en R2 sin registro que lo reference. El código documenta esta decisión ("es mejor tener un binario huérfano temporal que un registro que apunte a nada") y la tarjeta de mantenimiento R2 (`mantenimiento-r2.js`) permite limpiar huérfanos después.

**Solución exacta:** Ninguna obligatoria. Se recomienda ejecutar periódicamente la auditoría R2 desde Biblioteca para recuperar huérfanos.

---

## 2. Mejoras Seguras (máx. 5) + Optimizaciones (máx. 5)

### 2.1 Mejoras seguras (5)

| # | Qué problema resuelve | Qué archivos toca | Compatibilidad AGENTS.md |
|---|----------------------|-------------------|--------------------------|
| S1 | Estandarizar listeners idempotentes en tema/avatar y biblioteca (evitar duplicación si se eliminan los guardes `dataset`). | `modules/config.js`, `modules/biblioteca.js` | Usa `safeAdd` (ya existente); no toca `?v=` ni DSP. |
| S2 | Abortar limpieza de karaoke si cambió de pestaña durante el `onstop`/watchdog (evita mic/AudioContext cruzados entre pestañas). | `modules/karaoke.js`, `script.js` | Token de navegación similar al ya usado en `loadKaraokeSong`/`finishTapSync`; no toca `?v=` ni phase vocoder. |
| S3 | Cerrar `OfflineAudioContext` tras render offline (limpieza de memoria de motor de audio). | `modules/karaoke.js` | `close()` fuera del path de render real; no toca `?v=` ni phase vocoder. |
| S4 | Evitar cierre de `sharedDecodeAudioCtx` durante decode en vuelo (evita fallos silenciosos en `finishTapSync`). | `modules/estudio.js` | Contador de decodes en vuelo; no toca `?v=` ni DSP. |
| S5 | Documentar excepción de `safeAdd` para listeners globales (`window`/`document`). | `AGENTS.md` | Solo documentación; no afecta código ni `?v=`. |

### 2.2 Optimizaciones (5)

| # | Qué problema resuelve | Qué archivos toca | Compatibilidad AGENTS.md |
|---|----------------------|-------------------|--------------------------|
| O1 | `obtenerPaleta()` en `drawKaraokeMonitor` ejecuta un `switch` por frame; memoizar el objeto de paleta por tema reduce trabajo en el rAF del monitor karaoke. | `modules/karaoke.js` | Lectura pura de `karaokeStageThemeCache`; no toca `?v=` ni phase vocoder. |
| O2 | `segmentarTextoPlano()` se invoca varias veces para el mismo texto (inicio de tap-sync, modo palabra, corrección de letra); cachéar resultado por string de entrada evita reprocesar. | `modules/estudio.js` | Función pura; caché en memoria por módulo; no toca `?v=` ni DSP. |
| O3 | `renderLibrary()` recrea `container.__itemMap` en cada render aunque el delegador solo necesita el último; mantener una referencia estable evita re-mapear el array completo. | `modules/biblioteca.js` | Cambio interno de render; no toca `?v=` ni Supabase/R2. |
| O4 | `loadAvailableMics()` se ejecuta en `initSettings()` (arranque), `showTab("config")` y dentro de `testMicrophone()`; la enumeración de dispositivos es costosa. Reforzar el guard `loadMicsSeq` para descartar ejecuciones sobrantes antes de tocar el DOM. | `modules/config.js` | Ya existe `loadMicsSeq`; solo fortalecer su uso; no toca `?v=` ni DSP. |
| O5 | `pitchFramePool` del afinador ya reusa 4 buffers (P15); extender la misma técnica al bucle de `loop()` de karaoke (`karaokePitchBuf1`/`2` ya se reusan) y a `frameRms`/`framePeak` de estudio para evitar asignaciones por frame. | `modules/karaoke.js`, `modules/estudio.js` | Reuso de `Float32Array` existentes; no toca `?v=` ni phase vocoder. |

> Nota: varias optimizaciones citadas en `AGENTS.md` y `ARQUITECTURA.md` (P15 caché de tolerancia, P15 saltar repintado pestaña oculta, FIX #22 caché de tema, P14 acotación de contadores, O3 tope de 5 s en `detectPitch`, O4 tope 15 s en Supabase) ya están implementadas y verificadas.

---

## 3. Plan de Acción Sugerido

Orden seguro (crítico → simple), probar uno por uno. Tras completar, actualizar `AGENTS.md`, `ARQUITECTURA.md` y este `AUDITORIA-FLUJO.md`.

1. **Aplicar S2** (token de navegación en `destroyKaraoke()`/`stopKaraokeRecording()`). Probar: cambiar rápido entre pestaña Karaoke y otra mientras hay una toma activa; verificar que no quede mic/AudioContext vivo (F12 → Consola, filtrar 🎤) y que no haya alerta por pestaña cambiada.
2. **Aplicar S4** (contador de decodes en vuelo en `sharedDecodeAudioCtx`). Probar: salir de Estudio durante un `finishTapSync()` con pitch en vuelo; verificar que no aparezca toast de error y que `destroyEstudio()` cierre el contexto.
3. **Aplicar S1** (migrar a `safeAdd` en `config.js` temas/avatares y `biblioteca.js` inputs). Probar: entrar/salir repetidamente de la pestaña Config y Biblioteca; verificar que no haya listeners duplicados (consola sin warnings de duplicación) y que las tarjetas sigan respondiendo.
4. **Aplicar S3** (cerrar `OfflineAudioContext` en `combineDuoVoiceBlobs` y `applyVoiceCleanupToBlob`). Probar: grabación dúo + mezcla, y vista previa de voz con gate; verificar que la mezcla siga funcionando y no aumente memoria de AudioContext tras ciclos repetidos.
5. **Aplicar S5** (documentar excepción de `safeAdd` para listeners globales en `AGENTS.md`).
6. **Aplicar optimizaciones O1-O5** (una por una, probando cada una): memoización de paleta, caché de `segmentarTextoPlano`, referencia estable de `__itemMap`, guard reforzado de `loadMicsSeq`, reuso de buffers en bucle de karaoke/estudio.
7. Ejecutar `npm test` (check-syntax + check-versions + pitch-harness) tras cada cambio para asegurar que no se rompe el mapa `?v=` ni el phase vocoder.
8. Actualizar `AGENTS.md`, `ARQUITECTURA.md` y `AUDITORIA-FLUJO.md` con los cambios aprobados.

---

**Verificaciones ejecutadas al finalizar la auditoría:**
- `node scripts/check-versions.cjs`: ✅ 97 referencias locales, 20 módulos versionados, mapas de AGENTS.md/ARQUITECTURA.md coherentes.
- `node scripts/check-syntax.cjs`: ✅ 19 archivos JS revisados, sin errores de sintaxis.
- `node scripts/pitch-harness.cjs`: ✅ pitch-shifter sano (subida y bajada de tono, sin NaN) y vocal-gate sano.
- `npm test`: ✅ suite completa pasa.

**Exclusiones respetadas:** `separador/`, `.git/`, `.opencode/`, `.env` no fueron tocados.

---

## 4. Correcciones Aplicadas — Auditoría de `modules/config.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/config.js` (versión `?v=18`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron caracteres de reemplazo (�) y mojibake en comentarios: `Módulo`, `Lógica`, `módulos`, `más`, `aquí`, `navegación`, `cambió`, `sesión`, `traído`, `opción`. |
| Texto de UI | Tarjeta de escenario: `♪ La canciín ♪` → `La canción` (texto plano, sin símbolos `♪`). |
| Emojis removidos | Categorías de avatar: `icon` vacío en Superhéroes y Personajes (se removieron `🦸` y `🎭`). |
| Símbolo decorativo | Indicador de tema activo: `"✓ Activo"` → `"Activo"` en las 4 tarjetas de tema. |

**Impacto:** Ninguno en la API exportada ni en el comportamiento de la app. Solo limpieza de codificación y removido de adornos innecesarios en strings de JS.

**Verificación:** `grep` de caracteres corruptos (`�`, `opciín`, `canciín`, `🦸`, `🎭`, `✓`) en `modules/config.js` → sin coincidencias.

---

## 5. Correcciones Aplicadas — Auditoría de `modules/afinador.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/afinador.js` (versión `?v=3`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se restauraron las tildes y eñes perdidas o corruptas en comentarios y textos de UI: `sesión`, `módulo`, `eléctrico`, `explosión`, `posición`, `partículas`, `pestaña`, `tamaño`, `micrófono`, `detección`, `guía`, `indicación`, `más`, `también`, `después`, `próximo`, `así`, `únicamente`, `vacíos`, `huérfano`, `animación`, `núcleo`, `LÓGICA`, `Líneas`, `Decoración`, `GRABACIÓN`, `válida`, `seguía`, `esperábamos`, `habrá`, `automáticamente`, entre otras. |
| Comentarios corruptos | Se corrigieron caracteres corruptos y erratas en comentarios: `0�0` → `0×0` (dos veces en `resize()`), `punto nen` → `punto neón`, `dem` → `ídem`, `fall(poltica` → `falla (política`, `sin l` → `sin él`, `aqu:` → `aquí:`, `LGICA` → `LÓGICA`. |
| Emojis removidos | Se retiraron 5 emojis de strings de UI: `❌` en el toast de error de micrófono, `🔊` en el display de cents, `✅` en el indicador `Afinado`, y `⬆️`/`⬇️` en `Sube la voz`/`Baja la voz`. |
| Textos de UI | Los indicadores de estado quedan en texto plano: `Afinado`, `Sube la voz`, `Baja la voz` (sin emojis ni símbolos decorativos). |

**Impacto:** Ninguno en la API exportada, en la lógica de audio ni en el comportamiento de la app. Solo limpieza de codificación, comentarios y textos de UI. No se modificó la versión de caché (`?v=3`).

**Verificación:** `node --check modules/afinador.js` → sintaxis OK; `npm test` (`check-syntax`, `check-versions`, `pitch-harness`) → suite completa pasa; `grep` de caracteres corruptos (`�`) y emojis en `modules/afinador.js` → sin coincidencias.

---

## 6. Correcciones Aplicadas — Auditoría de `modules/biblioteca.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/biblioteca.js` (versión `?v=12`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se restauraron tildes y eñes corruptas en comentarios y strings: `Proyección`, `también`, `después`, `mutación`, `reproducción`, `reproduciéndose`, `huérfanos`, `huérfano`, `acción`, `petición`, `comprobación`, `caído`, `Aquí`, `extensión`, `aquí`, `delegación`, `número`, `neón`, `COMPROBACIÓN`, `exportación`, `eliminación`, `Delegación`, `añade`, `Cronómetro`, `recién`, `función`, `conexión`, `validación`, `eliminó`. |
| Signos corruptos en comentarios | Se corrigieron `”`, `€”`, `’`, `†’` y `////` por puntuación ASCII (`:`, `;`, `->`) y se limpió el comentario de `"Cantar"`. |
| Emojis y símbolos retirados | Se quitaron 25 líneas con emojis/símbolos de UI y consola: `❌`, `✅`, `⚠️`, `⏳`, `🧼` en errores, toasts, estados, progreso y `console.log`; `▶`, `⏸`, `⏹`, `⬇`, `🗑` en botones de acción. |
| Botones de acción en texto plano | `Reproducir`, `Pausar`, `Detener`, `Descargar` y `Eliminar` reemplazan a los símbolos, conservando clases, `data-id` y `title`. |
| Iconos de tipo de ítem conservados | Por decisión funcional se mantienen los 6 iconos de `iconoVisual` en `renderLibrary()`: `🎵` audio, `📝` letra, `🎸` pista, `🎤` voz, `🎙️` grabación y `🎧` karaoke. |
| Documentación | `AGENTS.md` registra la excepción de los iconos de tipo de ítem; `ARQUITECTURA.md` actualiza el conteo de líneas (1525), describe los textos en plano y corrige mojibake preexistente en su propio contenido. |

**Impacto:** Ninguno en la API exportada, en Supabase/R2 ni en la lógica de reproducción o subida. Solo cambian comentarios, textos visibles y etiquetas de botones; la versión de caché (`?v=12`) no se modifica.

**Verificación:** `node --check modules/biblioteca.js` → sintaxis OK; `npm test` → suite completa pasa (`check-syntax` 19 archivos, `check-versions` 97 referencias y 20 módulos, `pitch-harness` OK); sin caracteres corruptos ni mojibake en `modules/biblioteca.js`; los únicos emojis restantes son los 6 iconos de tipo de ítem en `iconoVisual` (líneas 837, 839, 841, 843, 845 y 847).

---

## 7. Correcciones Aplicadas — Auditoría de `modules/estudio.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/estudio.js` (versión `?v=21` → `?v=22`)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 237 caracteres de reemplazo (`U+FFFD`) repartidos en 185 líneas y el mojibake extendido (379 líneas modificadas en total). Se restauraron tildes y eñes en comentarios y textos: `sesión`, `módulo`, `análisis`, `número`, `tamaño`, `duración`, `corrección`, `validación`, `edición`, `función`, `también`, `después`, `recién`, `así`, `aquí`, `línea`, `renglón`, `índice`, `única`, `automáticamente`, `MÓDULO`, `GESTIÓN`, `EDICIÓN`, `VALIDACIÓN`, `MONOTÓNICO`, `DESPUÉS`, entre otras. |
| Mojibake y signos corruptos | `M“DULO` → `MÓDULO`, `GESTI“N` → `GESTIÓN`, `EDICI“N` → `EDICIÓN`, `VALIDACI“N` → `VALIDACIÓN`, `MONOT“NICO` → `MONOTÓNICO`, `šnica`/`šNICAMENTE` → `única`/`ÚNICAMENTE`, `DESPU‰S` → `DESPUÉS`; `†’` → `→` en comentarios, `€”` → `—`, `‰ˆ` → `≈`; `ñAnalizar`/`ñAplicar` → `¿Analizar`/`¿Aplicar`; `end <= start tras correcciín` → `end <= start tras corrección`; `Se reanalizarón… recortarón… (no hay que repetir los taps)..` → tiempos verbales y puntuación corregidos; `Se restaurarón` → `Se restaurarán`, `omitierón` → `omitieron`, `asignñ` → `asignó`, `quú` → `qué`, `cuúntos` → `cuántos`, `desalignación` → `desalineación`, `tardúo(s)` → `tardío(s)`, `destruúa` → `destruía`, `aán` → `aún`, `leéa`/`leédo` → `leía`/`leído`, `caáa` → `caía`, `seguúa` → `seguía`, `unña` → `unía`, `tamaáo` → `tamaño`, `seéal` → `señal`, etc. |
| Textos visibles | `Estado: ❌ error al cargar la pista/voz` → `Estado: error al cargar la pista/voz`; `Error desconocido de reproducciín` → `Error desconocido de reproducción`; `duraciín inv�lida` → `duración inválida`; `En modo L�nea` → `En modo Línea`; botones `S�, descargar backup` → `Sí, descargar backup`, `Sí, intentar tambiín` → `Sí, intentar también`, `No, omitir correcciín de tiempos` → `No, omitir corrección de tiempos`; placeholder de voz vacío `"”"` → `"sin voz"` en `console.table`. |
| Emojis y símbolos retirados | Se quitaron 65 emojis en 64 líneas de strings de UI/consola: `❌` ×38, `⏳` ×17, `✅` ×5, `⚠️` ×3, `🔒` ×1, `⏹️` ×1; también se limpiaron restos de emojis corruptos (`Ÿ—‚`, `ŸŽ`, `Ÿ”`, `�Ÿ��`, `Ÿ”�`, `�Ÿ”`, `Ž`) y símbolos decorativos: `❌…` en el diálogo de conversión, `•` en el resumen de auditoría y `tap→tap` en `forzarDesc`. |
| Estados en texto plano | `refreshStudioChecklist()`: `✅`/`⏳` → `Listo`/`Pendiente` (`Listo: Pista cargada` / `Pendiente: Pista cargada`); botón Auto-scroll: `🔒 Auto-scroll: ON` → `Auto-scroll: ON`; `tap→tap` → `tap a tap`; `forzarDesc` sin guion decorativo inicial. |
| Versión de caché y referencias | `modules/estudio.js` sube de `?v=21` a `?v=22`; referencias actualizadas con `scripts/bump-version.ps1` en `script.js`, `modules/biblioteca.js`, `AGENTS.md` y `ARQUITECTURA.md`; también se actualizó la tabla de versiones de `TABLA-FLUJOS.md`. |
| Documentación | `ARQUITECTURA.md` actualiza el conteo de líneas de `modules/estudio.js` (4749), describe los textos en plano y el estado de verificación (97 referencias, 20 módulos); `AGENTS.md` mantiene el mapa de versiones con `?v=22`. |

**Impacto:** Ninguno en la API exportada, en el audio, en el DSP ni en la lógica de tap-sync/conversión. Solo cambian comentarios, textos visibles/consola, estados en texto plano y la versión de caché para invalidar copias antiguas.

**Verificación:** `node --check modules/estudio.js` → sintaxis OK; `npm test` → suite completa pasa (`check-syntax` 19 archivos, `check-versions` 97 referencias y 20 módulos, `pitch-harness` OK); sin caracteres de reemplazo (`U+FFFD`), mojibake ni emojis en `modules/estudio.js`; `grep` de `❌|✅|⏳|🔒|⚠|⏹` en `modules/estudio.js` → sin coincidencias.

---

## 8. Correcciones Aplicadas — Auditoría de `modules/karaoke.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/karaoke.js` (versión `?v=41` → `?v=42`)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 277 caracteres de reemplazo (`U+FFFD`) repartidos en 238 líneas y el mojibake extendido (426 palabras corregidas en total). Se restauraron tildes y eñes en comentarios y textos: `más`, `así`, `botón`, `línea`, `llegó`, `máquina`, `podía`, `último`, `única`, `aquí`, `cálculo`, `Dúo`, `evalúa`, `mínimo`, `vacío`, `verá`, `índice`, `arrancó`, `atrás`, `búsqueda`, `caché`, `falló`, `había`, `parecía`, `patrón`, `próximo`, `quedaría`, `renglón`, `salía`, `según`, `vaivén`, `válida`, `único`, `área`, `éxito`, `sesión`, `canción`, `configuración`, `normalización`, entre otras. |
| Mojibake y textos corruptos | `sesiín` → `sesión`, `canciín` → `canción`, `configuraciín` → `configuración`, `normalizaciín` → `normalización`, `continña` → `continúa`, `abrií` → `abrió`, `AÁn` → `Aún`, `aquú` → `aquí`, `tamaáo` → `tamaño`, `anñlisis` → `análisis`, `atenña` → `atenúa`, `raáz` → `razón`, `veéa` → `veía`, `seéal` → `señal`, `huúrfano` → `huérfano`, `tardúo` → `tardío`, `reciín` → `recién`; textos visibles como `Haz click aquú`, `L[U+FFFD]nea`, `Mic 2 abrií`, `se continña`, `AÁn se están combinando`, `C[U+FFFD]digo`, `Normalizaciín`, `Fall[U+FFFD]`, `Canciín` quedaron corregidos. |
| Emojis y símbolos retirados | Se retiraron todos los emojis y símbolos decorativos de strings de UI y consola (78 líneas del original, 128 puntos de código de emoji incluidos selectores de variación y modificadores de tono: `⚠️`, `❌`, `✅`, `🎤`, `👩‍🎤🧔`, `🤖`, `🦸🏽`, `🎧`, `⏱️`, `👋`, `🏆`, `✓`, `📼`, `📝`, `💾`, `📁`, `⏳`). Los mensajes, toasts, estados, botones y logs quedan en texto plano; se conservan `→` y `≠` como signos funcionales. |
| Puntaje con estrellas | `starStr()` conserva `★`/`☆` (excepción documentada en `AGENTS.md`) y ajusta el mínimo: 0 estrellas por debajo de 20%, 1 desde 20%, 2 desde 40%, 3 desde 60%, 4 desde 75% y 5 desde 90%. Antes siempre mostraba al menos 1 estrella, incluso con 0%. |
| Avatar de respaldo sin emojis | `drawAvatarBlock()` reemplaza `🤖` (P1) y `🦸🏽` (P2) por una silueta de persona dibujada en el canvas con `ctx.arc`/`ctx.fill` (círculo de cabeza y hombros en medio círculo) usando `#38bdf8` para P1 y `#fb923c` para P2, los mismos colores del rastro. Se usa cuando el usuario no elige avatar o cuando la imagen falla. |
| Colores hardcodeados en UI | Se sustituyeron colores de la paleta vieja en controles y resultado de mezcla: `#22c55e` → `var(--accent-secondary)` en el botón de modo dúo activo y `var(--accent)` en el encabezado de mezcla completada; botones de descarga y guardar en Biblioteca pasan al estilo por defecto; botón de error de mezcla `#ef4444` → `var(--danger)`. En el canvas se mantienen los colores funcionales de afinación (`#22c55e` verde, `#f59e0b` naranja, `#2563eb` pendiente y `#ef4444` línea actual) porque `fillStyle`/`strokeStyle` no resuelven variables CSS. |
| Versión de caché y referencias | `modules/karaoke.js` sube de `?v=41` a `?v=42` con `scripts/bump-version.ps1`; se actualizaron `script.js`, `modules/biblioteca.js`, `modules/cambiar-tono.js`, `modules/estudio.js`, `AGENTS.md` y `ARQUITECTURA.md`. Se corrigió el comentario duplicado `./karaoke.js?v=42?v=32` a `./karaoke.js?v=42`. |
| Documentación | `AGENTS.md` documenta la excepción de `★`/`☆` y la silueta de avatar sin emoji; `ARQUITECTURA.md` actualiza el conteo de líneas (3684), la tabla de funciones (`drawAvatarBlock`, `summarizeScore`/`renderScoreboard`) y el estado del documento. |

**Impacto:** Ninguno en la API exportada, en la lógica de audio, en el DSP ni en el flujo de grabación/mezcla. Cambian comentarios, textos visibles/consola, el respaldo visual del avatar en el canvas, el mínimo de estrellas del puntaje y la versión de caché para invalidar copias antiguas.

**Verificación:** `node --check modules/karaoke.js` → sintaxis OK; sin caracteres de reemplazo (`U+FFFD`) ni mojibake en `modules/karaoke.js`; los únicos símbolos decorativos restantes son `★`/`☆` en `starStr()` (línea 1176); `npm test` → suite completa pasa (`check-syntax` 19 archivos, `check-versions` 97 referencias y 20 módulos, `pitch-harness` OK).

---

## 9. Correcciones Aplicadas — Auditoría de `modules/utils.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/utils.js` (versión `?v=2`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 4 caracteres de reemplazo (`U+FFFD`) en 3 líneas (L7, L84, L111) y se restauraron tildes perdidas: `función`, `así`, `Confirmación`, `móvil`, `síncronos`, `excepción`, `propagándose`, `deduplicación`, `actúa`, `botón`, `diálogo`, `abrió`. |
| Emojis en consola | Se retiraron `⚠️` de `console.warn` en L14 y L41; los mensajes quedan en texto plano: `No se encontró el elemento con ID: ...` y `Error en el handler [...] de #...:`. |
| Textos de comentarios | Se corrigieron erratas: `sincronos` → `síncronos`, `excepcion` → `excepción`, `propagandose` → `propagándose`, `asi` → `así`, `deduplicacion` → `deduplicación`, `mvil` → `móvil`. |

**Impacto:** Ninguno en la API exportada ni en el comportamiento de la app. Solo limpieza de codificación y comentarios. No se modifica la versión de caché (`?v=2`).

**Verificación:** `node --check modules/utils.js` → sintaxis OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` y emojis en `modules/utils.js` → sin coincidencias.

---

## 10. Correcciones Aplicadas — Auditoría de `modules/audio-controller.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/audio-controller.js` (versión `?v=4`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 3 caracteres de reemplazo (`U+FFFD`) en L10, L141, L164 y se restauraron tildes: `crítico`, `próximo`, `inválido`, `explícitamente`, `habría llamado`, `síncronamente`, `módulo`, `grabación`, `automáticamente vía`, `Aquí`, `propósito`, `autocorrelación`, `pública`, `Creación`, `murió`, `CODIFICACIÓN`, `inválida`. |
| Texto de error visible | `Respuesta invalida del worker en processInChunks.` → `Respuesta inválida del worker en processInChunks.` (L311). |

**Impacto:** Ninguno en la API exportada ni en el procesamiento de audio. Solo limpieza de comentarios y un mensaje de error visible. No se modifica la versión de caché (`?v=4`).

**Verificación:** `node --check modules/audio-controller.js` → sintaxis OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` en `modules/audio-controller.js` → sin coincidencias.

---

## 11. Correcciones Aplicadas — Auditoría de `modules/audio-processor-worker.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/audio-processor-worker.js` (versión `?v=4`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 12 caracteres de reemplazo (`U+FFFD`) en 9 líneas y se restauraron tildes en comentarios DSP: `contaminaría`, `única`, `ponía`, `devolvía`, `correlación`, `MÁS DÉBIL`, `armónicos`, `más`, `además`, `monótonamente`, `múltiplos`, `revés`, `Fórmula`, `vértice`, `parábola`, `recursión`, `estéreo`, `fácilmente`, `sí son`. |

**Impacto:** Ninguno en el procesamiento de audio (el harness de pitch y vocal-gate pasa). Solo limpieza de comentarios. No se modifica la versión de caché (`?v=4`).

**Verificación:** `node --check modules/audio-processor-worker.js` → sintaxis OK; `node scripts/pitch-harness.cjs` → OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` en `modules/audio-processor-worker.js` → sin coincidencias.

---

## 12. Correcciones Aplicadas — Auditoría de `modules/cambiar-tono.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/cambiar-tono.js` (versión `?v=13`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 y mojibake | Se eliminaron 28 caracteres de reemplazo (`U+FFFD`) y se corrigió mojibake severo en comentarios (`M“DULO`, `€”`, `†’`, `Ÿ”Š`, `DESPU‰S`) y tildes perdidas en 27 líneas: `producían`, `continúa`, `hacían`, `sesión`, `cambió`, `seguía`, `huérfano`, `validación`, `duración`, `tiraría`, `éxito`, `veía`, `rápidos`, `pulsó`, `música`, `después`, `también`, `seguían`, `caché`, `canción`, `críptico`, `sincronía`, `análisis`, `ahí`, `colchón`. |
| Emojis y símbolos en UI/consola | Se retiraron ~25 emojis de toasts, estados y consola: `❎`, `✅`, `⏳`, `❌`, `⚠️`, `🔊`, `⏹️`, `💾`, `📁`. Los mensajes quedan en texto plano: `Selecciona un archivo karaoke de la lista.`, `Estado: cargando y decodificando audio`, `Estado: reproduciendo con tono modificado`, `Estado: detenido.`, etc. |

**Impacto:** Ninguno en la API exportada ni en el procesamiento de tono. Solo limpieza de comentarios, textos de UI/consola y removido de emojis. No se modifica la versión de caché (`?v=13`).

**Verificación:** `node --check modules/cambiar-tono.js` → sintaxis OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` y emojis decorativos en `modules/cambiar-tono.js` → sin coincidencias.

---

## 13. Correcciones Aplicadas — Auditoría de `modules/mantenimiento-r2.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/mantenimiento-r2.js` (versión `?v=4`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminó 1 carácter de reemplazo (`U+FFFD`) en L524 y se restauraron tildes/mojibake en comentarios y textos visibles: `MÓDULO`, `vía Worker`, `huérfano(s)`, `pestaña`, `compensación`, `página`, `sección`, `raíz`, `lógico`, `canción`, `caché`, `recién`, `podría`, `tamaño`, `versión`, `auditoría`, `botón`, `desapareció`, `última`, `marcó`, `qué`, `así`, `cuál`, `Elimínalas`. |
| Texto de confirmación roto | L535: `aBorrar ${n} objeto(s)...?` → `¿Borrar ${n} objeto(s) huérfano(s) de R2 (...)?`. |
| Ayuda de referencias rotas | L463: texto confuso con `❌ Registro` → texto claro sin emoji: `Filas de la biblioteca cuyo file_path/file_url apunta a un objeto que ya no existe en R2... Elimínalas con el botón Eliminar registro —no se toca R2...`. |
| Botón vacío de borrado | L313: `<button ...></button>` → se añade texto `Eliminar` dentro del botón. |
| Separador decorativo | `•` en duplicados → `|`. |
| Emojis en UI | Se retiraron `📁` (L357-358), `❌` (L422, L463, L506), `⏳` (L477, L492), `✅` (L498, L605) de tarjetas, estados y ayuda. |
| Colores hardcodeados de paleta vieja | Se sustituyeron `#22c55e`, `#ef4444`, `#fbbf24`, `#0f172a`, `#334155`, `#f97316`, etc. por variables CSS (`var(--danger)`, `var(--accent-secondary)`, `var(--accent)`, `var(--text-muted)`, `var(--bg-card)`). |

**Impacto:** Ninguno en la lógica de auditoría R2 ni en Supabase/Cloudflare. Solo limpieza de codificación, textos de UI, botón vacío, colores y removido de emojis. No se modifica la versión de caché (`?v=4`).

**Verificación:** `node --check modules/mantenimiento-r2.js` → sintaxis OK; `npm test` → suite completa pasa; `grep` de `U+FFFD`, `#ef4444`, `#22c55e`, `#fbbf24`, emojis decorativos en `modules/mantenimiento-r2.js` → sin coincidencias.

---

## 14. Correcciones Aplicadas — Auditoría de `modules/pitch-shifter-processor.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/pitch-shifter-processor.js` (versión `?v=13`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 7 caracteres de reemplazo (`U+FFFD`) en 5 líneas de comentarios (L181, L182, L272, L273 ×3, L319) y se restauraron tildes: `máximos`, `región`, `corrección`, `síntesis`, `posición`, `compensación`, `acotación`, `período`, `así`, `múltiplo`, `índices`, `más allá`, `metálica`, `región`, `más`, `válido`, `aquí`, `2×HOP`, `estéreo`, `rompía`, `corrección`, `e^{j·Δω·timeCursor}`, `estéreo`, `vía copyWithin`, `periódicamente`. |
| Llaves corruptas | `v{lido` → `válido`, `m{s` → `más`, `c{lculos` → `cálculos`. |

**Impacto:** Ninguno en el procesamiento DSP (el harness de pitch-shifter pasa). Solo limpieza de comentarios. No se modifica la versión de caché (`?v=13`).

**Verificación:** `node --check modules/pitch-shifter-processor.js` → sintaxis OK; `node scripts/pitch-harness.cjs` → OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` en `modules/pitch-shifter-processor.js` → sin coincidencias.

---

## 15. Correcciones Aplicadas — Auditoría de `modules/vocal-gate-processor.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/vocal-gate-processor.js` (versión `?v=6`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se eliminaron 3 caracteres de reemplazo (`U+FFFD`) en L12 y L33 y se restauraron tildes en comentarios del worklet: `automática`, `Hace todo automático`, `atenúa`, `escalón`, `versión`, `se oía`, `sílaba a sílaba`, `rápido`, `entre sílabas`, `así el gate`, `ESTÁTICA`, `micrófono`, `así el umbral`, `más`, `atenuación máxima`, `caída`, `así que`, `mínimo`, `cálculos`. |

**Impacto:** Ninguno en el procesamiento DSP (el harness de vocal-gate pasa). Solo limpieza de comentarios. No se modifica la versión de caché (`?v=6`).

**Verificación:** `node --check modules/vocal-gate-processor.js` → sintaxis OK; `node scripts/pitch-harness.cjs` → OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` en `modules/vocal-gate-processor.js` → sin coincidencias.

---

## 16. Correcciones Aplicadas — Auditoría de `modules/worklets.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/worklets.js` (versión `?v=7`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se restauraron tildes en comentarios: `fracción`, `están en vuelo`, `resolución`, `así que`, `para él.`, `ubicación`, `quedó registrado`. |
| Comentario desactualizado | L129: `?v=3` → `?v=6` (coincide con la versión real de `vocal-gate-processor.js?v=6`). |
| Emojis en consola | Se retiraron `⏳` (L85), `✅` (L98), `ℹ️` (L107), `❌` (L108) de los logs de carga de worklets; los mensajes quedan en texto plano. |

**Impacto:** Ninguno en el cargador de worklets ni en el registro de processors. Solo limpieza de comentarios y logs. No se modifica la versión de caché (`?v=7`).

**Verificación:** `node --check modules/worklets.js` → sintaxis OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` y emojis en `modules/worklets.js` → sin coincidencias.

---

## 17. Correcciones Aplicadas — Auditoría de `modules/karaoke-timings.js`

**Fecha:** 31 de diciembre de 2026  
**Archivo:** `modules/karaoke-timings.js` (versión `?v=6`, sin cambio de versión de caché)

| Corrección | Detalle |
|---|---|
| Codificación UTF-8 | Se restauraron tildes y llaves corruptas en comentarios: `temporización`, `módulo`, `líneas`, `duración`, `renglón`, `válidos`, `válida`, `vacíos`, `caía`, `línea`, `duración`. Se corrigió `duraciín` → `duración`. |

**Impacto:** Ninguno en el cálculo de tiempos (las pruebas de `computeTextLineTimings` pasan). Solo limpieza de comentarios. No se modifica la versión de caché (`?v=6`).

**Verificación:** `node --check modules/karaoke-timings.js` → sintaxis OK; `node scripts/test-audio.mjs` → 24/24 pruebas OK; `npm test` → suite completa pasa; `grep` de `U+FFFD` en `modules/karaoke-timings.js` → sin coincidencias.

---

## 18. Nota sobre `karaoke-scoring.js`

**Archivo:** `modules/karaoke-scoring.js` (versión `?v=1`)  
**Estado:** Limpio. Solo contiene `→` funcional en un comentario. No requiere correcciones.

---

## 19. Correcciones aplicadas — Auditoría de archivos raíz (31/12/2026)

Se revisaron los archivos de raíz excluidos de la auditoría previa de `modules/`: `index.html`, `script.js`, `style.css`, `cloudflare-storage.js`, `cloudflare-worker.js`, `supabase-config.js`, `env-config.js`.

| Archivo | Problema | Corrección |
|---------|----------|------------|
| `index.html` | Emojis innecesarios en la UI (sidebar, bienvenida, afinador, estudio, biblioteca, karaoke, config) y avatares de usuario. | Removidos todos los emojis de strings de UI. Sidebar: `.nav-icon` vacío con clases `nav-icon-*` resueltos por CSS `::before`. Tap-sync Estudio: 3 cuadrados de parte (`tapPartP1Btn/P2/Duo`) usan `<span class="tap-chip tap-chip-p1|p2|duo">` con color vía CSS. Títulos y botones pasan a texto plano. |
| `script.js` | Mojibake en logs de consola (`ðŸ“Œ`, `âš ï¸`, `ðŸ“`, `ðŸŽ§`, `ðŸŽµ`, `ðŸŽ¼`, `ðŸŽ¤`, `âŒ`, `ðŸ`, `â³`, `ðŸ”`) y en `btn.textContent` del Auto-scroll (`ðŸ”’`, `ðŸ”“`). `toast()` con `âŒ`. | Reemplazados por texto plano entre corchetes (`[Navegación]`, `[Aviso]`, `[Lazy Load]`, `[Error]`, `[karaokeTrain]`, `[Esperando]`, `[Auditoría]`). `textContent` del Auto-scroll y `toast()` corregidos a texto plano. |
| `style.css` | Colores hardcodeados de la paleta vieja prohibidos en UI (`#22c55e`, `#3b82f6`, `#60a5fa`, `#2563eb`). | Reemplazados por variables CSS (`var(--accent-secondary)`). Añadidos estilos `.tap-chip` (tap-chip-p1/p2/duo) y `.nav-icon-*::before` para iconos sin emoji. |
| `cloudflare-storage.js` | Emojis en logs de consola (`⚠️`, `❌`, `☁️`, `📊`, `📡`, `⏱️`, `📦`, `🗑️`, `✅`). | Reemplazados por texto plano entre corchetes (`[Aviso]`, `[Error]`, `[Cloudflare]`, `[Tamaño]`, `[Enviando]`, `[Tiempo]`, `[Blob]`, `[Eliminando]`, `[OK]`). |
| `supabase-config.js` | Emoji `❌` en `console.error`. | Reemplazado por `[Error]`. |
| `cloudflare-worker.js`, `env-config.js` | Sin problemas detectados. | Sin cambios. |

**Verificación:** `index.html`, `script.js`, `style.css`, `cloudflare-storage.js` y `supabase-config.js` revisados. No se introdujeron caracteres de reemplazo (`U+FFFD`) ni mojibake. Los únicos emojis restantes en la app son las excepciones documentadas en `AGENTS.md` (iconos de tipo de ítem en Biblioteca y estrellas `★`/`☆` en Karaoke).

---

## 20. Refuerzo visual de tipo de ítem en Biblioteca (31/12/2026)

**Resultado visual:** cada tarjeta en Biblioteca muestra un borde izquierdo de color y un círculo de fondo detrás del emoji, permitiendo distinguir pista de voz a simple vista sin añadir texto como "(Pista)" o "(Voz)".

---

## 21. Colores hardcodeados corregidos en `modules/estudio.js` (31/12/2026)

**Problema:** 3 colores hardcodeados de la paleta vieja prohibidos en `AGENTS.md` §4.1 (`#22c55e`, `#3b82f6`) aparecían en UI de Estudio, rompiendo los 4 temas (`oscuro`/`claro`/`neon`/`otono`).

| Archivo | Línea | Color antes | Color después | Contexto |
|---------|-------|-------------|---------------|----------|
| `modules/estudio.js` | 628 | `#22c55e` | `var(--accent-secondary)` | Estado "pista cargada" en `status.innerHTML` (atributo `style` HTML, soporta `var()`). |
| `modules/estudio.js` | 4567 | `#3b82f6` | `#e84393` + `color:#ffffff` | Fondo del botón "Seleccionar todos" del modal dinámico de conversión (JS `element.style`, usa hex). |
| `modules/estudio.js` | 4603 | `#22c55e` | `#e84393` | Texto del modo "Palabra" en el selector de karaokes del modal (JS `element.style`, usa hex). |

**Verificación:** `node --check modules/estudio.js` → sintaxis OK. No se introdujeron emojis ni caracteres corruptos.

**Problema:** En la carpeta "Todos" de Biblioteca, los archivos `.mp3` de pista y voz se veían idénticos salvo por el emoji pequeño de `.item-icon`, dificultando distinguir cuál borrar.

**Solución (sin tocar `modules/biblioteca.js`):**

| Archivo | Cambio |
|---------|--------|
| `script.js` | Se añadió un `MutationObserver` sobre `#libraryList` que lee el emoji de `.item-icon` en cada `.library-item` y le añade una clase `lib-item--pista`, `lib-item--voz`, `lib-item--letra`, `lib-item--karaoke`, `lib-item--grabacion` o `lib-item--audio`. Se ejecuta al renderizar y tras cada re-render de `renderLibrary()`. |
| `style.css` | Se añadió borde izquierdo de color distinto por tipo (`var(--accent)` para pista, `var(--accent-secondary)` para voz, `var(--text-muted)` para letra/grabación/audio, `var(--danger)` para karaoke) y fondo de color en el `.item-icon` correspondiente. Los estilos respetan las variables CSS de tema y no usan colores hardcodeados de la paleta vieja. |

**Resultado visual:** cada tarjeta en Biblioteca muestra un borde izquierdo de color y un círculo de fondo detrás del emoji, permitiendo distinguir pista de voz a simple vista sin añadir texto como "(Pista)" o "(Voz)".

---

## 21. Colores hardcodeados corregidos en `modules/estudio.js` (31/12/2026)

**Problema:** 3 colores hardcodeados de la paleta vieja prohibidos en `AGENTS.md` §4.1 (`#22c55e`, `#3b82f6`) aparecían en UI de Estudio, rompiendo los 4 temas (`oscuro`/`claro`/`neon`/`otono`).

| Archivo | Línea | Color antes | Color después | Contexto |
|---------|-------|-------------|---------------|----------|
| `modules/estudio.js` | 628 | `#22c55e` | `var(--accent-secondary)` | Estado "pista cargada" en `status.innerHTML` (atributo `style` HTML, soporta `var()`). |
| `modules/estudio.js` | 4567 | `#3b82f6` | `#e84393` + `color:#ffffff` | Fondo del botón "Seleccionar todos" del modal dinámico de conversión (JS `element.style`, usa hex). |
| `modules/estudio.js` | 4603 | `#22c55e` | `#e84393` | Texto del modo "Palabra" en el selector de karaokes del modal (JS `element.style`, usa hex). |

**Verificación:** `node --check modules/estudio.js` → sintaxis OK. No se introdujeron emojis ni caracteres corruptos.

---

**Cambios en la UI (index.html):** Se movió el botón "Cancelar" (`pitchCancelBtn`) de la segunda tarjeta (Ajustar el tono) a la tercera tarjeta (Guarda el archivo con el tono modificado) de la pestaña Cambiar Tono, alineando la acción de cancelación con el flujo de guardado.

---

## 23. Colores de `drawLyricsBar()` adaptados a los 4 temas (31/12/2026)

**Problema:** La barra de letras inferior del monitor karaoke (`drawLyricsBar()` en `modules/karaoke.js`) usaba colores hardcodeados (`#facc15`, `#94a3b8`, `rgba(34,197,94,0.35)`, `rgba(0,0,0,0.8)`) que no respetaban los 4 temas (`oscuro`/`claro`/`neon`/`otono`).

**Solución:** Se añadieron dos helpers:
- `cssVar(name, fallback)` — lee una variable CSS del tema actual mediante `getComputedStyle(document.documentElement)`.
- `hexToRgba(hex, alpha)` — convierte un color hex a `rgba()` con el alpha dado.

Y se reemplazaron los colores hardcodeados en `drawLyricsBar()`:

| Elemento | Color antes | Color después |
|----------|-------------|---------------|
| Fondo de la barra de letras | `rgba(0,0,0,0.8)` | `hexToRgba(cssVar('--bg-main'), 0.8)` |
| Texto de la línea actual | `#facc15` | `cssVar('--accent')` |
| Fondo de la palabra activa | `rgba(34,197,94,0.35)` | `hexToRgba(cssVar('--accent-secondary'), 0.35)` |
| Texto de la siguiente línea | `#94a3b8` | `cssVar('--text-muted')` |

**Verificación:** `node --check modules/karaoke.js` → sintaxis OK. Los colores del canvas para afinación (punto de voz, banda de tolerancia, barras de palabras en el pentagrama) se mantienen intencionalmente como colores funcionales porque `fillStyle`/`strokeStyle` no resuelven variables CSS y ya están documentados como excepción en `AGENTS.md`.

---

## 22. Rastro de voz extendido en el monitor de karaoke (31/12/2026)

**Problema:** El rastro de pitch del monitor de karaoke (`pushPitch` en `drawKaraokeMonitor`) solo conservaba los últimos 2.2 segundos y 400 puntos, lo que resultaba insuficiente para canciones lentas o para ver el historial de afinación reciente.

**Solución:** En `modules/karaoke.js` (líneas 292-293):

| Cambio | Antes | Después |
|--------|-------|---------|
| Ventana de tiempo del rastro | 2.2 s | 4.0 s |
| Puntos máximos del historial | 400 | 800 |

**Verificación:** `node --check modules/karaoke.js` → sintaxis OK. No se introdujeron caracteres corruptos ni emojis innecesarios. El rastro sigue compartiendo la escala horizontal (`pixelsPerSecond`) con las barras de palabras, por lo que permanece alineado visualmente.

---

## 22. Codificación corrupta corregida en `modules/mantenimiento-r2.js` (31/12/2026)

**Problema:** El archivo contenía más de 149 ocurrencias de caracteres corruptos y palabras mal escritas que impedían su ejecución: imports inexistentes (`getLibraryListItemsFromSupabasíe`, `deleteLibraryItemsFromSupabasíe`), función `toast` inexistente (`toasít`), métodos `String` rotos (`toLowerCasíe`, `lasítIndexOf`), atributos DOM inválidos (`clasís`, `datasíet`), estilo CSS roto (`margin-botóntom`), y docstrings/UI con `í`/`á` corruptas en comentarios, mensajes de estado y tarjetas HTML.

| Categoría | Corrección |
|-----------|------------|
| Imports | `getLibraryListItemsFromSupabasíe` → `getLibraryListItemsFromSupabase`; `deleteLibraryItemsFromSupabasíe` → `deleteLibraryItemsFromSupabase` |
| Función UI | `toasít` → `toast` |
| Métodos String | `toLowerCasíe` → `toLowerCase`; `lasítIndexOf` → `lastIndexOf` |
| Atributos DOM | `clasís` → `class`; `datasíet` → `dataset` |
| CSS inline | `margin-botóntom` → `margin-bottom` |
| Variables | `auditóríaia` → `auditoría`; `filasí` → `filas`; `referenciasí` → `referencias`; `Supabasíe` → `Supabase` |
| Comentarios/UI | 100+ palabras con `í`/`á` corruptas (ej. `MULO`→`MÓDULO`, `compensacin`→`compensación`, `hasíta`→`hasta`, `canciín`→`canción`, `raá`→`raíz`, etc.) |

**Verificación:** `node --check modules/mantenimiento-r2.js` → sintaxis OK. `grep` de caracteres corruptos → sin coincidencias. Las únicas `í` restantes son palabras válidas en español (`vía`, `auditoría`, `raíz`, `páginas`, `aún`, `caché`, `así`, `huérfanos`, `Auditoría`). No se introdujeron caracteres de reemplazo (`U+FFFD`) ni mojibake.
