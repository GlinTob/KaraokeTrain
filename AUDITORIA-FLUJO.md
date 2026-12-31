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
- `node scripts/check-versions.cjs`: ✅ 96 referencias locales, 20 módulos versionados, mapas de AGENTS.md/ARQUITECTURA.md coherentes.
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
