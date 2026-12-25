# AUDITORIA-FLUJO — Auditoría técnica de KaraokeTrain

**Fecha:** 2026-12-23  
**Alcance:** Auditoría completa de flujo (karaoke, estudio, afinador, cambiar-tono, biblioteca, config, DSP/worklets, enrutador).  
**Modo:** SOLO LECTURA (análisis y reporte; sin modificar código).  
**Contexto revisado:** `AGENTS.md`, `ARQUITECTURA.md`, `modules/karaoke.js?v=33`, `modules/estudio.js?v=15`, `modules/afinador.js?v=2`, `modules/cambiar-tono.js?v=8`, `modules/biblioteca.js?v=6`, `modules/config.js?v=14`, `modules/audio-controller.js?v=1`, `modules/audio-processor-worker.js?v=2`, `modules/pitch-shifter-processor.js?v=12`, `modules/vocal-gate-processor.js?v=4`, `modules/worklets.js?v=6`, `modules/karaoke-scoring.js?v=1`, `modules/karaoke-timings.js?v=2`, `modules/utils.js?v=1`, `script.js?v=22`, `index.html`.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

---

### Bug 1 — MEDIA: `destroyAfinador()` termina el `AudioControllerRouter` compartido, rompiendo peticiones pendientes de otros módulos

- **Ubicación:** `modules/afinador.js` → `destroyAfinador()` (L1111).
- **Causa raíz:** `destroyAfinador()` llama a `destroyAudioController()`, que termina el singleton `AudioControllerRouter` compartido por `karaoke.js`, `estudio.js`, `cambiar-tono.js` y el propio `afinador.js`. Si alguno de esos módulos tiene una petición en vuelo al worker (p. ej. `detectPitch`, `encodeWavToBlob`, `mixAudio`) cuando el usuario sale de la pestaña Afinador, la promesa se rechaza con "El audio worker fue terminado". Además, `karaoke.js` → `cleanup()` (L1676) solo pone `karaokeAudioController = null` sin terminar el controlador compartido, creando una asimetría: Afinador sí lo mata, Karaoke no.
- **Escenario:** El usuario prueba el micrófono en Afinador, sale a Karaoke y comienza una grabación; si vuelve a Afinador mientras Karaoke tiene una petición de pitch en vuelo, esa petición falla. O viceversa: sale de Afinador (mata el controlador) y Karaoke intenta usar el worker ya muerto.
- **Solución exacta:** Quitar la llamada a `destroyAudioController()` de `destroyAfinador()` (afinador solo debe cerrar su propio `audioContext`, `stream`, `sfxCtx` y `pitchLoopTimeout`, que ya hace). El controlador compartido debe gestionarse centralizadamente (p. ej. en `script.js` al cerrar la app o en `destroyKaraoke`), no por un módulo concreto. Garantiza compatibilidad con `AGENTS.md` (limpieza centralizada sin doble instancia).

---

### Bug 2 — MENOR: El rastro de pitch usa `performance.now()` (reloj real) pero se posiciona con escala musical (`pxPerMs`) → posible desalineación bajo detección irregular

- **Ubicación:** `modules/karaoke.js` → `pushPitch()` (L266-271) y `drawRegion()` rastro (L648-660).
- **Causa raíz:** `pushPitch()` marca cada muestra con `t = performance.now()` (reloj de pared). Luego `drawRegion()` calcula la X como `dynLineX - age * pxPerMs` donde `age = now - entry.t`. `pxPerMs` deriva de `pixelsPerSecond = (canvas.width - dynLineX - 20) / 7` (escala musical: 7 segundos de letra recorren el canvas). Como la detección de pitch corre un frame sí, uno no (`loopTick`, L2458-2459) y en dúo se alterna P1/P2, las marcas de `performance.now()` son irregulares. Aunque cada punto se posiciona correctamente según su edad en ms, cualquier deriva entre el reloj de audio (`track.currentTime`) y `performance.now()` hace que el rastro se desplace ligeramente respecto a las barras de notas.
- **Escenario:** Rastro visible durante grabación, especialmente en modo dúo (mitad de tasa de detección) o cuando el hilo principal está cargado y `karaokeLoopBusy` salta frames.
- **Solución exacta:** Usar `track.currentTime` (tiempo musical, en segundos) para las marcas del rastro en lugar de `performance.now()`, de modo que la posición X del trazo sea coherente con la escala horizontal de las barras. Equivale a la Optimización A de la ronda previa, aún pendiente.

---

### Bug 3 — MENOR: `drawKaraokeMonitor()` muta estado de módulo (`smoothedPitchP1/P2`) → viola pureza de render

- **Ubicación:** `modules/karaoke.js` → `drawKaraokeMonitor()` (L232-235).
- **Causa raíz:** Se corrigió que ya no muta `karaokePitchP1/P2` (L210-212), pero sigue escribiendo en las variables de módulo `smoothedPitchP1` y `smoothedPitchP2`. Esto hace que la función de render tenga efectos secundarios sobre estado compartido más allá de sus parámetros. No causa un bug visible hoy, pero frágiliza futuros cambios (p. ej. si dos llamadores concurrentes invocan `drawKaraokeMonitor` con pitch distinto, el suavizado se contamina).
- **Escenario:** Cualquier repintado del monitor (grabación, preview, resize, cambio de tema, carga de avatar).
- **Solución exacta:** Devolver los valores suavizados como retorno o recibirlos por parámetro/objeto de estado mutable explícito, sin escribir en globales de módulo dentro de `drawKaraokeMonitor`. Mantener la firma `(currentTime, currentFreq, currentFreq2)`.

---

### Bug 4 — MENOR: Doble fuente de verdad para auto-scroll en `estudio.js` (variable local + `TapSyncManager`)

- **Ubicación:** `modules/estudio.js` → `autoScrollEnabled` (L33), `toggleAutoScrollEstudio()` (L2972-2974), `TapSyncManager.setAutoScroll()` (L280-283).
- **Causa raíz:** Existe una variable de módulo `let autoScrollEnabled = true` y el método `TapSyncManager.setAutoScroll(enabled)` que también escribe en esa misma variable por cierre léxico (sin `this.`). `toggleAutoScrollEstudio()` lee la local, la niega y se la pasa al manager, que la sobrescribe. Funciona, pero dos entidades representan un mismo booleano; es confuso y fácil de romper en refactors.
- **Escenario:** Cambio de auto-scroll desde el botón del Estudio; comportamiento inconsistente si algún código futuro lee `autoScrollEnabled` directamente en lugar de preguntar al manager.
- **Solución exacta:** Eliminar la variable de módulo `autoScrollEnabled` y que `toggleAutoScrollEstudio()` pregunte al manager (`tapSyncManager.getState().activo` o un getter dedicado) y llame a `setAutoScroll(!estadoActual)`. Un único propietario del estado.

---

### Bug 5 — BAJA: Documentación desactualizada en `ARQUITECTURA.md` sobre `window.syncKaraokeMonitor`

- **Ubicación:** `ARQUITECTURA.md` (L194).
- **Causa raíz:** El documento afirma que `karaoke.js` "Expone `window.syncKaraokeMonitor` y `window.updateKaraokeHighlight` para `script.js`". En el código actual `window.syncKaraokeMonitor` no está definido en `modules/karaoke.js` y `script.js` ya no lo referencia (las llamadas se eliminaron en la ronda previa). Solo `window.updateKaraokeHighlight` se expone realmente (L3522).
- **Escenario:** Cualquier desarrollador que consulte `ARQUITECTURA.md` esperando encontrar `window.syncKaraokeMonitor`.
- **Solución exacta:** Actualizar `ARQUITECTURA.md` para eliminar la mención a `window.syncKaraokeMonitor` (o definirla en `karaoke.js` delegando a `drawKaraokeMonitor` si se considera útil). Mantener coherencia con el mapa de `AGENTS.md`.

---

### (Riesgos ya mitigados en rondas previas — se incluyen por trazabilidad)

Los siguientes bugs reportados en la auditoría anterior YA ESTÁN CORREGIDOS en el código actual, por lo que no aparecen como hallazgos nuevos:

| Bug | Estado | Qué cambió |
|-----|--------|------------|
| 3.1: `MediaRecorder` arranca antes que la pista → voz desfasada | ✅ Corregido | `track.play()` se llama antes de `recorder.start()` (L2234-2253) |
| 2.1: `pVal` forzado a -1 por bajo RMS → barra nunca verde | ✅ Corregido | Siempre se consulta al worker aunque el RMS sea bajo (L2476-2485) |
| 2.2: `targetMidiAt` exige ventana exacta → notas adelantadas/retrasadas no califican | ✅ Corregido | Búsqueda por proximidad ±0.5 s (L1039-1058) |
| 2.3: Palabras sin `end` válido se descartan | ✅ Corregido | Se infiere `end = start + 0.3` (L496) |
| 1.1: `drawKaraokeMonitor` muta `karaokePitchP1/P2` → parpadeo | ✅ Corregido | Ya no reescribe esas globales (L210-212) |
| 1.4: `smoothPitch` resetea a -1 en silencio | ✅ Corregido | Ventana de gracia 300 ms (L201-230) |
| 3.3: Sin timestamp compartido recorder/pista | ✅ Corregido | `karaokeVoiceStartOffset` (L65, L2249) y recorte en `mixKaraoke()` (L3242-3256) |
| 3.2: `karaokeSelectedTrackBlob` URL remota re-fetch en mezcla | ✅ Corregido | Manejo Blob vs string en `mixKaraoke()` (L3220-3232) |
| `window.syncKaraokeMonitor` huérfano | ✅ Corregido | Llamadas eliminadas de `script.js` (L354-363) |

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### 2.1 Mejoras de alto impacto (máx. 5)

**Mejora 1 — Corregir Bug 1: no terminar el controlador de audio compartido desde Afinador**  
*Problema resuelve:* Evita rechazos de promesas del worker en Karaoke/Estudio/Cambiar Tono al salir de Afinador.  
*Archivos que toca:* `modules/afinador.js` → `destroyAfinador()`.  
*Compatibilidad:* No altera `?v=`, ni worklets, ni `AGENTS.md`. Solo se elimina una llamada a `destroyAudioController()` que pertenece a otra capa.

**Mejora 2 — Corregir Bug 2: usar `track.currentTime` para las marcas del rastro de pitch**  
*Problema resuelve:* El rastro de voz queda alineado con las barras de notas incluso con detección irregular (un frame sí, uno no).  
*Archivos que toca:* `modules/karaoke.js` → `pushPitch()` (L267-271) y `drawRegion()` rastro (L648-660).  
*Compatibilidad:* Cambio de referencia de tiempo dentro del render; sin impacto en audio, worker ni phase vocoder.

**Mejora 3 — Corregir Bug 3: eliminar mutación de `smoothedPitchP1/P2` dentro de `drawKaraokeMonitor`**  
*Problema resuelve:* Render puro sin efectos secundarios sobre estado de módulo; más fácil de mantener y razonar.  
*Archivos que toca:* `modules/karaoke.js` → `drawKaraokeMonitor()` (L206-235).  
*Compatibilidad:* Firma igual `(currentTime, currentFreq, currentFreq2)`. Solo deja de escribir en globales de módulo.

**Mejora 4 — Corregir Bug 4: unificar estado de auto-scroll bajo `TapSyncManager`**  
*Problema resuelve:* Elimina la variable duplicada `autoScrollEnabled` en `estudio.js`; una sola fuente de verdad (regla P17 de `AGENTS.md`).  
*Archivos que toca:* `modules/estudio.js` → `toggleAutoScrollEstudio()` (L2972-2974), `TapSyncManager.setAutoScroll()` (L280-283), `updateTapSyncDisplay()` (L261-278).  
*Compatibilidad:* `TapSyncManager` ya es la fuente de verdad del tap-sync; esto extiende el mismo principio al auto-scroll.

**Mejora 5 — Corregir Bug 5: actualizar `ARQUITECTURA.md` (eliminar `window.syncKaraokeMonitor`)**  
*Problema resuelve:* Documentación coherente con el código; evita confusión de desarrolladores.  
*Archivos que toca:* `ARQUITECTURA.md` (L194).  
*Compatibilidad:* Solo documentación; sin tocar código.

---

### 2.2 Optimizaciones de código (máx. 5)

**Optimización A — Eliminar `safeAdd` duplicado en los botones de carpeta de Biblioteca (`script.js` L469-474)**  
*Problema:* Los folder-buttons se binding con `addEventListener` directo dentro de `DOMContentLoaded`; aunque solo corre una vez, no usa `safeAdd` como exige `AGENTS.md` y es inconsistente con el resto de bindings del router.  
*Archivos:* `script.js` (L469-474).  
*Compatibilidad:* `DOMContentLoaded` corre una sola vez; cambiar a `safeAdd` no duplica nada y cumple la regla de idempotencia.

**Optimización B — `destroyEstudio()` no reseta `autoScrollEnabled` ni el estado visual del botón**  
*Problema:* Al salir de Estudio, `destroyEstudio()` (L439-471) no restaura `autoScrollEnabled` a su valor por defecto ni reseta el texto/color del botón `toggleAutoScrollBtn`; al volver, el estado visual puede desincronizarse del estado lógico.  
*Archivos:* `modules/estudio.js` → `destroyEstudio()` (L439-471).  
*Compatibilidad:* `script.js` ya pide al manager el estado actual al entrar (L411-423); resetear en `destroyEstudio` es consistente.

**Optimización C — `loop()` de karaoke mantiene `karaokeLoopBusy` y reprograma con `programarLoop` incluso cuando `sesion` ha cambiado**  
*Problema:* `programarLoop` (L2408-2417) chequea `sesion !== karaokeLoopSession` al entrar al callback, pero si el bucle está ocupado (`karaokeLoopBusy`), reprograma sin chequear la sesión hasta el siguiente frame. Menor, pero añade un frame de latencia innecesaria al cambiar de tab durante grabación.  
*Archivos:* `modules/karaoke.js` → `programarLoop()` (L2408-2417).  
*Compatibilidad:* Solo reordena chequeos; sin impacto en el ciclo de vida de grabación.

**Optimización D — `estudio.js` `startTapSync()` añade listener `canplay` con `{ once: true }` pero no lo limpia si la sesión se cancela antes de que el audio cargue**  
*Problema:* Si se cancela la sincronización mientras el audio carga (L2752-2764), el listener `canplay` ya se auto-eliminó (`once: true`), pero el `timeout` de 60 s se limpia; sin embargo, si se inicia una nueva sesión, el listener del `playerTaps` anterior ya no existe (era `once`), así que no hay fuga real. Esta optimización es más bien una confirmación de que no hay fuga; se puede cerrar como "verificado, sin acción".  
*Archivos:* `modules/estudio.js` → `startTapSync()` (L2742-2767).  
*Compatibilidad:* Ningún cambio necesario; se documenta como verificado.

**Optimización E — `mixKaraoke()` usa `Promise.race` con timeout de 2 s para `karaokeBlobReadyPromise`, pero si el onstop llega justo después del timeout, el blob se publica y `mixKaraoke` ya siguió sin él**  
*Problema:* Edge case: el watchdog/onstop tarda >2 s y el usuario pulsa "Mezclar"; el race resuelve por timeout y mezcla sin voz (o con voz incompleta).  
*Archivos:* `modules/karaoke.js` → `mixKaraoke()` (L3158-3161).  
*Compatibilidad:* Aumentar el timeout o añadir un estado "esperando blob" en lugar de fallar silenciosamente. Bajo impacto, bajo riesgo.

---

## 3. Plan de Acción Sugerido

Orden seguro, del más crítico al más simple, probando uno por uno:

1. **Aplicar Mejora 1 (no terminar controlador compartido desde Afinador)** en `modules/afinador.js`.  
   *Prueba:* Grabar en Karaoke, salir a Afinador, volver a Karaoke, iniciar grabación y verificar que `detectPitch` no falla por worker terminado.

2. **Aplicar Mejora 2 (`track.currentTime` para el rastro)** en `modules/karaoke.js`.  
   *Prueba:* Grabar con rastro visible; verificar que el trazo coincide con las barras de notas, sobre todo en modo dúo.

3. **Aplicar Mejora 3 (render puro en `drawKaraokeMonitor`)** en `modules/karaoke.js`.  
   *Prueba:* Repintar el monitor desde resize y carga de avatar; verificar que no hay parpadeo ni valores stale.

4. **Aplicar Mejora 4 (unificar auto-scroll bajo `TapSyncManager`)** en `modules/estudio.js`.  
   *Prueba:* Togglear auto-scroll varias veces, cambiar de tab y volver; verificar que el estado visual y lógico coinciden.

5. **Aplicar Mejora 5 (actualizar `ARQUITECTURA.md`)**.  
   *Prueba:* Revisar que la documentación no mencie `window.syncKaraokeMonitor`.

6. **Aplicar Optimización A (`safeAdd` en folder-buttons de Biblioteca)** en `script.js`.  
   *Prueba:* Cambiar de filtros en Biblioteca varias veces; verificar que no se duplican listeners ni renders.

7. **Aplicar Optimización B (resetear auto-scroll en `destroyEstudio`)** en `modules/estudio.js`.  
   *Prueba:* Entrar al Estudio, togglear auto-scroll, salir, volver; verificar consistencia del botón.

8. **Evaluar Optimización E (timeout del race en `mixKaraoke`)** en `modules/karaoke.js`.  
   *Prueba:* Mezclar inmediatamente tras detener con grabación larga; verificar que no se pierde el blob por timeout prematuro.

9. **Ejecutar `node scripts/check-versions.cjs` y `npm test`** para confirmar que el mapa de `?v=N` y las pruebas puras siguen pasando.  
   *Nota:* Esta auditoría es de solo lectura; ninguno de los cambios propuestos modifica worklets, ni el phase vocoder, ni las versiones de caché, por lo que `check-versions.cjs` no debería verse afectado.

---

**Resumen:** El código ha sido endurecido en rondas previas (los 8 bugs críticos de karaoke ya están corregidos). Se aplicaron los 5 hallazgos pendientes de esta auditoría.

---

## Cambios Aplicados (registro de implementación)

**Fecha de aplicación:** 2026-12-23  
**Archivos modificados:** `modules/afinador.js`, `modules/karaoke.js`, `modules/estudio.js`, `script.js`, `index.html`, `ARQUITECTURA.md`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| 1 | Mejora 1 (Bug 1): quitar `destroyAudioController()` de `destroyAfinador()` | `modules/afinador.js` | ✅ Aplicado | `node --check` OK |
| 2 | Mejora 2 (Bug 2): rastro usa `currentTime` (segundos) en lugar de `performance.now()` (ms) | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 3 | Mejora 3 (Bug 3): `drawKaraokeMonitor` no muta `smoothedPitchP1/P2`; suavizado movido a `loop()` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 4 | Mejora 4 (Bug 4): auto-scroll unificado bajo `TapSyncManager` (elimina variable duplicada) | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| 5 | Mejora 5 (Bug 5): `ARQUITECTURA.md` deja de mencionar `window.syncKaraokeMonitor` | `ARQUITECTURA.md` | ✅ Aplicado | N/A (doc) |
| 6 | Optimización A: folder-buttons de Biblioteca usan `safeAdd` (idempotente) | `script.js`, `index.html` | ✅ Aplicado | `node --check` OK |
| 7 | Optimización B: `destroyEstudio()` resetea `autoScrollEnabled` y botón al salir | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| 8 | Optimización E: timeout de `mixKaraoke` race aumentado de 2s a 5s | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas:**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

**Pendientes (no aplicados en esta sesión):**
- Optimización C: reordenar chequeos de sesión en `programarLoop()` (menor impacto, bajo riesgo)
- Optimización D: confirmado que no hay fuga de listeners en `startTapSync()` (sin acción necesaria)

---

## Cambios Aplicados — Flujo Estudio (TAPS → Línea→Palabra → Karaoke)

**Fecha de aplicación:** 2026-12-23  
**Archivo modificado:** `modules/estudio.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| E1 | Bug crítico: resetear `reprocesandoKaraokes` en `destroyEstudio()` (evita bloqueo permanente de operaciones masivas) | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E2 | Bug medio: `fillMissingMidis()` fallback cambiado de `60` (Do4) a `null` (no inventar notas) | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E3 | Bug medio: `decodeAudioBlobToMono()` reutiliza `AudioContext` compartido (evita agotar límite del navegador en conversión masiva) | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E4 | Bug medio: `finishTapSync()` modo palabra calcula `end` basado en el siguiente tap en lugar de 0.3 s fijo | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E5 | Bug medio: `convertirKaraokesLineaAPalabraExistentes()` añade `confirmDialog` de advertencia por desalignación de timelines | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E6 | Bug medio: `convertirKaraokesLineaAPalabraExistentes()` valida `end > start` en segmentos antes de guardar | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E7 | Bug medio: `auditarYCorregirKaraokesExistentes()` re-analiza pitch por palabra al convertir de línea a palabra | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E8 | Optimización A: `groupWordsToKaraokeSegments()` ordena segmentos globalmente por `start` | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E9 | Optimización B: `validarYCorregirTiempos()` `MAX_ITER` aumentado de 10 a 25 | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| E10 | Optimización C: `findLineVoicedSpan()` offsets reducidos de ±80-120 ms a ±30-50 ms | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas (después de los cambios de Estudio):**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

---

## Cambios Aplicados — Barras largas del canvas (líneas → palabra por palabra)

**Fecha de aplicación:** 2026-12-25  
**Archivos modificados:** `modules/estudio.js`, `modules/karaoke.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| B1 | `retimeLinesToVoicedSpan()`: sin voz detectable (`null`) → duraciones mínimas 0.1 s/palabra en vez de repartir sobre todo el rango de la línea | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| B2 | `estimateWordWindowsFromLine()`: última palabra topeada a `cursor + 4.0 s` (no se arrastra hasta `endTimeLine` ni `audioDuration`) | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| B3 | `normalizeKaraokeSegments()`: palabra sin `end` válido usa `start + 0.3 s` en vez de heredar `segEnd` del segmento padre | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas (después de los cambios de barras largas):**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

---

## Cambios Aplicados — Auditoría y corrección de problemas no corregibles

**Fecha de aplicación:** 2026-12-25  
**Archivos modificados:** `modules/estudio.js`, `modules/utils.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| C1 | `auditarYCorregirKaraokesExistentes()` incluye y guarda karaokes que solo tienen problemas `noCorregible` (gap muy pequeño o duración mínima imposible sin desplazar taps vecinos). No se desplazan vecinos: se guarda tal cual y se señala la palabra. | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| C2 | El resumen final lista cada palabra que requiere revisión manual con **línea (renglón)**, texto y tipo de problema (`requierenRevisionManual`). | `modules/estudio.js` | ✅ Aplicado | `node --check` OK |
| C3 | El diálogo `confirmDialog` ahora tiene contenedor scrollable para el mensaje (máx. 300 px, `overflow-y: auto`, `white-space: pre-wrap`) para que el listado detallado de palabras a revisar se pueda leer completo aunque sea largo. | `modules/utils.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas (después de los cambios de auditoría no corregibles):**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

---

## Cambios Aplicados — Botón "Descargar" para karaokes en Biblioteca

**Fecha de aplicación:** 2026-12-25  
**Archivo modificado:** `modules/biblioteca.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| D1 | `renderLibrary()` muestra el botón "Descargar" (⬇) también para ítems de tipo karaoke (`item.type === "karaoke"` o `item.isSincronizada`), no solo para grabaciones. Usa `downloadLibraryItem()` existente. | `modules/biblioteca.js` | ✅ Aplicado | `node --check` OK |
| D2 | `downloadLibraryItem()` ya funcionaba para cualquier ítem con `file_url` / `file_path`; no requiere cambios de código. | `modules/biblioteca.js` | ✅ Verificado | `node --check` OK |

**Verificaciones ejecutadas (después del cambio de descarga de karaokes):**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

---

## Cambios Aplicados — Descarga de letras sincronizadas en Biblioteca

**Fecha de aplicación:** 2026-12-25  
**Archivo modificado:** `modules/biblioteca.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| L1 | Nueva función `downloadLibraryLyrics(item)`: obtiene el ítem completo de Supabase (`getLibraryItemsByIdFromSupabase`) para leer `lyrics`/`transcription` y las descarga como archivo JSON (`letras_<nombre>.json`). | `modules/biblioteca.js` | ✅ Aplicado | `node --check` OK |
| L2 | `renderLibrary()` muestra el botón "Descargar letras" (📝) en las tarjetas de karaoke (`type === "karaoke"` o `isSincronizada`), junto al botón de descarga de audio. | `modules/biblioteca.js` | ✅ Aplicado | `node --check` OK |
| L3 | Delegación de eventos en el contenedor de Biblioteca maneja el clic en `.download-lyrics-library-btn` llamando a `downloadLibraryLyrics(item)`. | `modules/biblioteca.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas (después del cambio de descarga de letras):**
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/check-versions.cjs` → ✅ 96 referencias, 20 módulos versionados, mapas coherentes
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate DSP OK
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

