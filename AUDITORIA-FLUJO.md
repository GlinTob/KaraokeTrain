# Auditoría de Flujo — Sincronización con Taps (Tap-Sync)

**Alcance:** `modules/estudio.js` (clase `TapSyncManager`, motor `startTapSync`/`recordTap`/`cancelTapSync`/`finishTapSync`/`retryTapSync`/`resetTapSync`/`reattachTapKeys`/`handleTapSyncKeypress`), `script.js` (listeners de botones de tap-sync, `cleanupTab`, `showTab`), `modules/karaoke.js` (`renderKaraokeLyrics`, `cargarLetrasEnMonitor`, `drawKaraokeMonitor`) y `modules/karaoke-timings.js` (`computeTextLineTimings`).

**Estado:** cambios aplicados en `modules/estudio.js` (ver sección 3). Archivos sin tocar: `script.js`, `karaoke.js`, `karaoke-timings.js`, `utils.js`, `config.js`.

**Versiones `?v=` verificadas (coherentes con AGENTS.md / ARQUITECTURA.md):** `modules/estudio.js?v=7`, `modules/utils.js?v=1`, `modules/karaoke.js?v=20`, `modules/karaoke-timings.js?v=1`, `modules/biblioteca.js?v=5`, `modules/audio-controller.js?v=1`.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### Alta — rompe audio / flujo / integridad de datos

#### T1. [Alta → APLICADO] `finishTapSync()` seguía ejecutándose tras cambiar de pestaña y podía pisar una sesión nueva o escribir en Supabase con estado obsoleto.
- **Ubicación:** `modules/estudio.js` → `finishTapSync()` (≈ L2953) y `destroyEstudio()` (≈ L464).
- **Causa raíz:** trabajo largo asíncrono sin token de cancelación; `destroyEstudio()` no invalidaba el aplicado en vuelo.
- **Solución aplicada:** variable módulo `finishTapSeq`; `finishTapSync` captura `myFinishSeq = ++finishTapSeq` al inicio y valida `myFinishSeq !== finishTapSeq` tras cada `await` que toque Supabase/DOM (`getLibraryItemsByIdFromSupabase`, `updateLibraryItemsFromSupabase`/`insertLibraryItemInSupabase`, `renderLibrary("todos")`). `destroyEstudio()` resetea `finishTapEnCurso = false` e incrementa `finishTapSeq`, invalidando cualquier aplicado tardío.
- **Verificación:** `node --check modules/estudio.js` OK; `node scripts/check-versions.cjs` OK.

#### T2. [Media → APLICADO] `handleTapSyncKeypress` no verificaba que la pestaña Estudio estuviera activa al registrar un tap.
- **Ubicación:** `modules/estudio.js` → `handleTapSyncKeypress()` (≈ L2767).
- **Causa raíz:** solo chequeaba `tapSyncManager.tapSyncMode`. Taps desde otra pestaña contaminaban los timestamps.
- **Solución aplicada:** al inicio, tras `if (!tapSyncManager.tapSyncMode) return;`, se añade `if (!document.getElementById("estudio")?.classList.contains("active")) return;`.

#### T3. [Media → APLICADO] `finishTapSync()` sobrescribía `textSegments` con segmentos de karaoke generados, corrompiendo el texto base al reiniciar tap-sync.
- **Ubicación:** `modules/estudio.js` → `finishTapSync()` (≈ L3257) y `startTapSync()` (≈ L2509).
- **Causa raíz:** `textSegments = karaokeSegments` reemplazaba las líneas de edición por segmentos ya generados (posiblemente partidos por parte P1/P2).
- **Solución aplicada:** los segmentos generados se guardan en `karaokeSegmentsGenerados` (variable aparte) sin tocar `textSegments`. En `startTapSync`, el fallback reconstruye el texto desde `tapSyncManager.tapSyncLines.join("\n")` en vez de iterar `textSegments`.

#### T4. [Media → APLICADO] `recordTap()` grababa `player.currentTime` aunque el audio estuviera pausado; taps sucesivos quedaban con el mismo tiempo y eran rechazados por el guardia de 50 ms.
- **Ubicación:** `modules/estudio.js` → `TapSyncManager.recordTap()` (≈ L210).
- **Causa raíz:** sin comprobación de `player.paused`, el tiempo se congelaba y el segundo tap tenía `now === last`.
- **Solución aplicada:** `recordTap` usa el helper `getTapPlayer()` y, tras `if (!player || !player.src) return;`, añade `if (player.paused) return;`.

#### T5. [Media → APLICADO] No había `AbortController` ni validación de pestaña activa en las escrituras de Supabase de `finishTapSync()`.
- **Ubicación:** `modules/estudio.js` → `finishTapSync()` (L3041 `getLibraryItemsByIdFromSupabase`, L3299-3305 `updateLibraryItemsFromSupabase` / `insertLibraryItemInSupabase`).
- **Causa raíz:** peticiones no cancelables que podían sobrescribir un registro tras cerrar/cambiar de tab.
- **Solución aplicada:** el mismo token `myFinishSeq` de T1 valida antes de cada escritura; al detectar pestaña distinta o sesión reemplazada, retorna sin escribir.

### Baja — código muerto / limpieza / consistencia

#### T6. [Baja → PENDIENTE] `cargarLetrasEnMonitor()` es un no-op exportado y llamado en caliente.
- **Ubicación:** `modules/karaoke.js` → `cargarLetrasEnMonitor()` (≈ L2672); llamadas en `estudio.js` y `karaoke.js`.
- **Solución propuesta:** eliminar las llamadas innecesarias en `estudio.js` tras verificar que `renderKaraokeLyrics` ya pinta el monitor.

#### T7. [Baja → APLICADO] `updateTapSyncEditPanel()` leía `tapSyncTimestamps` directamente en vez del getter `timestamps`.
- **Solución aplicada:** usa `tapSyncManager.timestamps` (getter) para encapsulamiento consistente.

#### T8. [Baja → PENDIENTE] `attachTapSyncStorageListener`/`detachTapSyncStorageListener` con flag módulo-local.
- **Nota:** bajo riesgo, ya protegido por el flag. No requiere cambio inmediato.

---

## 2. Mejoras Seguras aplicadas (compatibles con el flujo actual)

| ID | Mejora | Archivo | Estado |
|----|--------|---------|--------|
| M-T1 | Token de cancelación `finishTapSeq` en `finishTapSync()` | `modules/estudio.js` | ✅ APLICADO |
| M-T2 | Guardia `#estudio.active` en `handleTapSyncKeypress` | `modules/estudio.js` | ✅ APLICADO |
| M-T3 | No sobrescribir `textSegments`; texto base desde `tapSyncLines` | `modules/estudio.js` | ✅ APLICADO |
| M-T4 | `recordTap` rechaza taps con audio pausado | `modules/estudio.js` | ✅ APLICADO |
| M-T5 | `destroyEstudio` invalida `finishTapSync` en vuelo | `modules/estudio.js` | ✅ APLICADO |

### Optimizaciones de código aplicadas

| ID | Optimización | Archivo | Estado |
|----|--------------|---------|--------|
| O-T1 | `updateTapSyncEditPanel` usa getter `timestamps` | `modules/estudio.js` | ✅ APLICADO |
| O-T2 | Helper `getTapPlayer()` centraliza resolución del player | `modules/estudio.js` | ✅ APLICADO |
| O-T3 | `resume()`/`reattach()` verifican pestaña activa antes de `play()` | `modules/estudio.js` | ✅ APLICADO |
| O-T4 | `destroyEstudio` reseta botones de aplicar taps si quedó en vuelo | `modules/estudio.js` | ✅ APLICADO |
| O-T5 | `startTapSync` reconstruye texto desde `tapSyncLines` (ver M-T3) | `modules/estudio.js` | ✅ APLICADO |

**Compatibilidad con AGENTS.md:** no se modificaron imports ni versiones `?v=`; no se tocó el phase vocoder ni el DSP; se usó `safeAdd`-compatible (los listeners de teclado siguen gestionados por `TapSyncManager`); no se introdujo `alert()`/`confirm()` nativo.

---

## 3. Plan de Acción (estado post-aplicación)

1. **[HECHO] Token de cancelación + guardia de pestaña en `finishTapSync()` y reset en `destroyEstudio()` (T1, M-T1, M-T5).**
   - Prueba: iniciar "Aplicar TAPS" → cambiar de tab antes de que termine → volver → verificar que no se duplica, no se borran taps y el botón no queda bloqueado.

2. **[HECHO] Guardia `#estudio.active` en `handleTapSyncKeypress()` (T2, M-T2).**
   - Prueba: iniciar taps → cambiar a Karaoke → pulsar Space → verificar que no se registra ningún tap (consola).

3. **[HECHO] Validar `!player.paused` en `recordTap()` con retorno silencioso (T4, M-T4).**
   - Prueba: pausar el audio de prueba → intentar tap → verificar que no se registra tap fantasma.

4. **[HECHO] No sobrescribir `textSegments` con segmentos generados; texto base desde `tapSyncLines` (T3, M-T3, O-T5).**
   - Prueba: finalizar taps (genera karaoke) → iniciar sincronización de nuevo → verificar que las líneas coinciden con la letra original.

5. **[HECHO] Limpieza: getter `timestamps` en `updateTapSyncEditPanel` (T7, O-T1); helper `getTapPlayer()` (O-T2); guardia de pestaña en `resume`/`reattach` (O-T3); reset de botones en `destroyEstudio` (O-T4).**

6. **[PENDIENTE] Revisar/eliminar `cargarLetrasEnMonitor()` no-op (T6, baja prioridad).**

7. **[Verificación final] Regresión del flujo completo tap-sync:**
   - Estudio → cargar pista + voz + letra desde Biblioteca → "Iniciar Sincronización" → tapsear varias líneas (Space) → cambiar de parte con 1/2/3 → "Aplicar TAPS" → verificar karaoke generado en Biblioteca → abrir en Karaoke y verificar que las barras y el teleprompter se sincronizan con el audio.
   - Ejecutar `node scripts/check-versions.cjs`, `node scripts/test-audio.mjs` y `node --check modules/estudio.js`.
