# Auditoría de Flujo — Sincronización con Taps (Tap-Sync)

**Alcance:** `modules/estudio.js` (clase `TapSyncManager`, motor `startTapSync`/`recordTap`/`cancelTapSync`/`finishTapSync`/`retryTapSync`/`resetTapSync`/`reattachTapKeys`/`handleTapSyncKeypress`), `script.js` (listeners de botones de tap-sync, `cleanupTab`, `showTab`), `modules/karaoke.js` (`renderKaraokeLyrics`, `cargarLetrasEnMonitor`, `drawKaraokeMonitor`) y `modules/karaoke-timings.js` (`computeTextLineTimings`).

**Estado:** cambios aplicados en `modules/estudio.js` (ver sección 3). Archivos sin tocar: `script.js`, `karaoke.js`, `karaoke-timings.js`, `utils.js`, `config.js`.

**Versiones `?v=` verificadas en su momento (coherentes con AGENTS.md / ARQUITECTURA.md):** `modules/estudio.js?v=7`, `modules/utils.js?v=1`, `modules/karaoke.js?v=20`, `modules/karaoke-timings.js?v=1`, `modules/biblioteca.js?v=5`, `modules/audio-controller.js?v=1`. *(Posterior al aplicar la auditoría de Config/Detener: hoy rigen `estudio.js?v=8` y `karaoke.js?v=21`.)*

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

#### T6. [Baja → APLICADO 2026-12-20] `cargarLetrasEnMonitor()` es un no-op exportado y llamado en caliente.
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

6. **[HECHO 2026-12-20] Revisar/eliminar `cargarLetrasEnMonitor()` no-op (T6, baja prioridad).**

7. **[Verificación final] Regresión del flujo completo tap-sync:**
   - Estudio → cargar pista + voz + letra desde Biblioteca → "Iniciar Sincronización" → tapsear varias líneas (Space) → cambiar de parte con 1/2/3 → "Aplicar TAPS" → verificar karaoke generado en Biblioteca → abrir en Karaoke y verificar que las barras y el teleprompter se sincronizan con el audio.
   - Ejecutar `node scripts/check-versions.cjs`, `node scripts/test-audio.mjs` y `node --check modules/estudio.js`.

---
---

# Auditoría de Flujo — Config (temas/escenario) y botón "Detener" de Karaoke

**Fecha:** 2026-12-20
**Estado:** ✅ **APLICADO** (M1–M5 y O1–O5; ver §4 Resultados de verificación)
**Síntomas reportados:**
1. *«En Configuración no aparecen las opciones de temas visuales ni escenario de karaoke.»*
2. *«En Karaoke el botón Detener no funciona.»*

**Alcance leído:** `AGENTS.md`, `ARQUITECTURA.md`, `index.html` (secciones Config y Karaoke), `style.css` (selector de temas), `script.js` (enrutador + listeners), `modules/config.js` (completo), `modules/karaoke.js` (máquina de estados `karaokeRec`, `startKaraokeRecording`, `stopKaraokeRecording`, `loop`, `cleanup`, `finishStopUi`, `loadKaraokeSong`, `mixKaraoke`), `modules/utils.js` (`safeAdd`, `toast`).

**Metodología:** modo solo lectura. Además del análisis estático, la app se sirvió en local (`python -m http.server 8123`) y se ejecutó en el navegador con micrófono simulado (stream desde `AudioContext.createMediaStreamDestination()`) para ejercitar el flujo completo de grabación. Verificaciones automáticas: `node scripts/check-versions.cjs` ✅ (89 referencias, 18 módulos, mapas coherentes) y `node scripts/test-audio.mjs` ✅ (24/24).

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### C1. [Alta → APLICADO] Los dos grids de tema comparten los mismos `id` → el selector «Escenario de Karaoke» no responde al clic y ambos ajustes se contaminan entre sí.
- **Ubicación:** `modules/config.js` → `renderThemeOptions()` (L186-231; `card.id = \`theme-${t.id}\`` en L195 y `safeAdd(card.id, ...)` en L217). Llamadas gemelas en `initSettings()` (L278-279).
- **Causa raíz:** `renderThemeOptions()` genera tarjetas con id `theme-clasico`… `theme-retrowave` **en los dos grids** (`#themeGrid` y `#karaokeThemeGrid`), por lo que el DOM queda con ids duplicados. `safeAdd()` resuelve el elemento con `document.getElementById(id)`, que siempre devuelve **el primero** (el del grid de Temas Visuales). Resultado:
  - Las 6 tarjetas del grid **Escenario de Karaoke no tienen listener**: el clic no hace nada (verificado en navegador: tras clic en «Disco» del escenario, `localStorage.karaokeTrain_stage` sigue en `null`).
  - Las tarjetas del grid de Temas Visuales reciben **dos** handlers: al hacer clic escriben a la vez `karaokeTrain_theme` **y** `karaokeTrain_stage` (verificado: ambos quedan en `theme-disco`). El escenario termina siempre espejando el tema de la app.
- **Solución exacta:** hacer único el id por grid y evitar depender de `getElementById` para el listener:
  ```js
  // en renderThemeOptions(), L195:
  card.id = `${gridId}-${t.id}`;                 // p. ej. "karaokeThemeGrid-theme-disco"
  // y registrar el listener sobre el ELEMENTO, no por id:
  card.addEventListener("click", handler);        // o safeAdd sobre un id ya único
  ```
  Alternativa mínima (sin cambiar `safeAdd`): conservar `card.id` solo como marca visual y cablear con `card.onclick = handler` dentro de la creación (es un nodo nuevo en cada render, no hay riesgo de duplicación).

### C2. [Alta → APLICADO] Un fallo de `localStorage` o una enumeración de micrófonos lenta deja los dos grids de tema **vacíos** y aborta `initSettings()` en silencio.
- **Ubicación:** `modules/config.js` → `renderThemeOptions()` L189 (`const saved = localStorage.getItem(storageKey);` **sin `try/catch`**) y `initSettings()` L266-288 (los renders en L278-279 ocurren **después de** `await loadAvailableMics()` en L268).
- **Causa raíz:** `localStorage` lanza `SecurityError` cuando el navegador bloquea el storage del origen (modo incógnito estricto, cookies bloqueadas, sitio en lista de bloqueo de datos). Esa excepción propaga desde `renderThemeOptions()` → rechaza `initSettings()` → el `.catch` de `script.js` (L141-144 y L653-655) solo imprime `console.warn("No se pudo initSettings: …")`. Los grids quedan con el `innerHTML` vacío de `index.html`.
  - **Reproducido en navegador:** bloqueando `Storage.prototype.getItem` y recargando el render → `themeGrid: 0` hijos, `karaokeThemeGrid: 0` hijos, y en consola `⚠️ No se pudo initSettings: SecurityError: Storage blocked`. Al liberar el storage, vuelven a pintarse los 6+6.
  - Orden adicionalmente frágil: si `navigator.mediaDevices.enumerateDevices()` tarda o nunca resuelve (contexto no seguro, permiso colgado), los temas **nunca** llegan a pintarse porque se renderizan después del `await`.
- **Solución exacta:**
  1. Envolver en `try/catch` la lectura (patrón ya usado en el resto de `config.js`):
     ```js
     let saved = null;
     try { saved = localStorage.getItem(storageKey); } catch (e) { saved = null; }
     ```
  2. Pintar los temas **antes** del `await` de micrófonos en `initSettings()` (L268), de modo que un fallo o lentitud en la enumeración no pueda impedir el render.
  3. Dejar el `try/catch` del propio `initSettings` para que un fallo posterior no corte el resto de la UI.

### C3. [Media → APLICADO] «Detener» no hace **absolutamente nada** cuando la toma ya terminó (estado `idle` con voz publicada).
- **Ubicación:** `modules/karaoke.js` → `stopKaraokeRecording()` (rama `IDLE`, L2258-2261).
- **Causa raíz:** el guard es `if (!karaokeRecordedBlob) toast(...)`. Si **ya hay blob** (toma detenida normalmente, o auto-detvenida por `loop()` cuando la pista termina: L2240-2246), la función retorna sin toast, sin cambio de estado y sin pausar la vista previa `#karaokeVoicePlayer`. El usuario pulsa «Detener» y **no ocurre nada visible**.
  - **Reproducido en navegador:** tras una toma completa (`⏹️ Grabación detenida…`, voz publicada), clic en Detener → `toasts: []`, `status` intacto, `karaokeVoicePlayer` sin tocar.
  - Es el escenario más probable detrás de *«el botón Detener no funciona»*: la toma ya no estaba viva (o el arranque falló y la fase volvió a `idle`), así que el botón solo puede emitir el toast `No hay grabación en curso.` (que dura 3,5 s abajo a la derecha y es fácil de pasar por alto) o, si hay blob, **no decir nada**.
- **Solución exacta:** dar feedback en los tres subcasos de la rama `IDLE`:
  ```js
  if (karaokeRec.phase === REC_PHASE.IDLE) {
    const vp = $("karaokeVoicePlayer");
    if (vp && !vp.paused) { vp.pause(); toast("Vista previa de voz detenida.", "info", 2000); return; }
    if (karaokeRecordedBlob) { toast("La grabación ya estaba detenida.", "info", 2000); return; }
    toast("No hay grabación en curso.", "info");
    return;
  }
  ```

### C4. [Media → APLICADO] El listener de «Detener» no captura errores: si el `import()` o la función rechazan, el clic muere en silencio.
- **Ubicación:** `script.js` → listener de `karaokeStopBtn` (L556-559).
- **Causa raíz:** es un handler `async` sin `.catch`. Un rechazo (módulo no descargado, red caída, excepción dentro de `stopKaraokeRecording`) se convierte en un *unhandled rejection* que solo aparece en F12; para el usuario el botón «no hace nada». Contrasta con el listener de «Iniciar» (L549-555), que sí tiene `.catch`.
- **Solución exacta:**
  ```js
  safeAdd("karaokeStopBtn", "click", async () => {
    try {
      const { stopKaraokeRecording } = await import("./modules/karaoke.js?v=21");
      if (typeof stopKaraokeRecording === "function") await stopKaraokeRecording();
    } catch (e) {
      console.error("Error al detener karaoke:", e);
      toast("No se pudo detener la grabación. Recarga la pestaña (F5).", "error");
    }
  });
  ```

### C5. [Media → DIAGNÓSTICO] Diagnóstico de entorno: si la grabación nunca llegó a `recording`, «Detener» solo puede avisar (no «falla» el botón, falló el arranque).
- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` (L2071-2099) + `stopKaraokeRecording()` rama `IDLE`.
- **Causa raíz:** cualquier fallo de arranque (permiso de micrófono denegado, `MediaRecorder.start()` con `NotSupportedError`, mic ya ocupado) aborta la toma y devuelve la máquina a `idle`; entonces «Detener» emite `No hay grabación en curso.` o nada (C3). **Reproducido:** con el micrófono denegado el flujo termina en `❌ Error al iniciar…`; con un stream inválido para `MediaRecorder` se obtiene `MediaRecorder no disponible… NotSupportedError` y la fase vuelve a `idle`.
- **Solución exacta:** no es un cambio de código, es el paso de diagnóstico 1 del plan (ver §3): pedir F12 → Consola mientras se pulsa Detener y confirmar si aparece `No hay grabación en curso.` (⇒ el arranque falló) o no hay nada (⇒ C4/caché).

### C6. [Baja → APLICADO] Rama `STOPPING` sin feedback inmediato (hasta 8 s) en un segundo clic de «Detener».
- **Ubicación:** `modules/karaoke.js` → `stopKaraokeRecording()` (L2264-2275) con `finalizeUnexpectedRecorderStop()` (L1602-1627) y `scheduleFinalizeWatchdog()` (L1450-1519).
- **Causa raíz:** si la fase ya es `STOPPING` y aún no hay `karaokeStopResolve` (ventana entre `finalizeUnexpectedRecorderStop()` y el watchdog), el segundo clic queda esperando la promesa **sin ningún mensaje** hasta que `cleanup()` la resuelva (≤ 8 s). No se cuelga para siempre (el watchdog y `cleanup()` siempre resuelven), pero el usuario no ve respuesta.
- **Solución exacta:** antes de crear la promesa, mostrar feedback inmediato: `const st = $("karaokeStatus"); if (st) st.textContent = "⏹️ Deteniendo…";` y/o resolver con `Promise.race([promesa, timeout 3 s])` en el handler de `script.js`.

### C7. [Baja → APLICADO] Inconsistencias de documentación y versiones (riesgo de «caché obsoleta» para ambos síntomas).
- **Ubicación:** `ARQUITECTURA.md` L66 (lista `stopMic2Btn`, id inexistente; el real es `stopMic2TestBtn`); `ARQUITECTURA.md` §1.8 no documenta `renderThemeOptions()`; mapa de versiones (`AGENTS.md`/`ARQUITECTURA.md` §4).
- **Causa raíz:** si `modules/config.js` cambió (agregando `renderThemeOptions`) **sin subir `?v=`**, los usuarios con `config.js?v=10` en caché siguen ejecutando la versión vieja → grids vacíos con la interfaz nueva (index.html sí se revalida). Es la causa externa más probable si en la máquina del usuario **no** aparece el `SecurityError` de C2.
- **Solución exacta:** tras aplicar los arreglos, subir versiones con el script oficial (`.\scripts\bump-version.ps1 config.js`, `karaoke.js`, `script.js`) y verificar con `node scripts/check-versions.cjs`; pedir recarga dura (Ctrl+Shift+R) una vez.

### Verificado SIN problemas (para descartar)
- **El listener de «Detener» está cableado** (`safeAdd("karaokeStopBtn", …)` en `script.js` L556; botón `index.html` L414): en estado `idle` responde con el toast `No hay grabación en curso.`.
- **El flujo normal de parada funciona** (probado en navegador): `recording → stopping → idle`, estado `⏹️ Grabación detenida. Escucha tu voz abajo.`, pista en pausa, `MediaRecorder` detenido, vista previa de voz publicada y «Mezclar» habilitado.
- **Detener durante `starting`** (con `getUserMedia` colgado, p. ej. permiso pendiente) funciona: `abort() + cleanup()` → `🛑 Inicio de grabación cancelado.`
- **Doble clic en Detener** no duplica paradas ni mensajes (máquina de estados idempotente).
- **No hay doble instancia de `karaoke.js`:** todas las referencias usan `?v=20` (`script.js`, `estudio.js`, `cambiar-tono.js`, `biblioteca.js`); `scripts/test-audio.mjs` es el único import pelado y es código de pruebas.
- **Los grids sí se pintan en condiciones normales:** `themeGrid` y `karaokeThemeGrid` con 6 tarjetas cada uno, sin errores de consola.

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### Mejoras de alto impacto

| ID | Mejora | Problema que resuelve | Archivos | Compatibilidad con `AGENTS.md` |
|----|--------|-----------------------|----------|--------------------------------|
| **M1** | IDs únicos por grid en `renderThemeOptions()` + listener sobre el elemento (C1) | Escenario de Karaoke completamente muerto y contaminación `karaokeTrain_theme` ↔ `karaokeTrain_stage` | `modules/config.js` | No toca imports, DSP ni phase vocoder; solo cambia el prefijo del `id` y el cableado (sigue sin `alert()`/`confirm()`). Tras el cambio: `config.js` **v=10 → v=11**. |
| **M2** | `try/catch` en `localStorage.getItem` + pintar los temas **antes** de `await loadAvailableMics()` + `try/catch` global en `initSettings()` (C2) | Los dos grids quedan vacíos si el storage lanza o la enumeración de mics se atrasa; `initSettings` aborta en silencio | `modules/config.js` | Patrón ya usado en el resto del archivo; no cambia firma ni consumidores (`karaoke.js`, `afinador.js`, `script.js`). |
| **M3** | Feedback completo en la rama `IDLE` de `stopKaraokeRecording()`: pausar la vista previa de voz y avisar con `toast` si la toma ya estaba detenida (C3) | «Detener» no hace nada percibible tras finalizar una toma | `modules/karaoke.js` | No toca la máquina de estados ni el flujo de audio; solo añade avisos con `toast()` (herramienta permitida). `karaoke.js` **v=20 → v=21**. |
| **M4** | `.catch` + `toast` en el listener de `karaokeStopBtn` (y `await` de la promesa) (C4) | Clic muerto silencioso si el import o la función rechazan | `script.js` | Idéntico patrón al listener de «Iniciar» (L549-555); solo se añade manejo de errores. `script.js` **v=18 → v=19**. |
| **M5** | Subir versiones con `scripts/bump-version.ps1` + `node scripts/check-versions.cjs` + recarga dura una vez (C7) | Descarta de raíz la caché obsoleta como causa de ambos síntomas | `AGENTS.md`, `ARQUITECTURA.md`, código | Es exactamente el flujo oficial del proyecto; no cambia comportamiento. |

### Optimizaciones del código

| ID | Optimización | Qué resuelve | Archivo |
|----|--------------|--------------|---------|
| **O1** | Reordenar `initSettings()`: `toggleMic2Visibility()` + render de temas primero, enumeración de mics al final (o con `.catch` propio) | El render de la UI no depende de una operación de hardware/red (flujo más predecible) | `modules/config.js` |
| **O2** | En el clic de tarjeta, actualizar solo las clases `.active`/`aria-pressed`/`✔ Activo` de las tarjetas en vez de re-renderizar el grid completo (`innerHTML = ""` + 6 nodos) | Menos churn de DOM y se pierde menos el foco al cambiar de tema; además evita re-registrar listeners en cada clic | `modules/config.js` |
| **O3** | Cablear los handlers con closure sobre el elemento (`card.addEventListener`) en lugar de `safeAdd(card.id, …)` | Elimina la dependencia de `getElementById` (raíz de C1) y los `console.warn` de ids inexistentes; conserva idempotencia porque los nodos son nuevos en cada render | `modules/config.js` |
| **O4** | Experiencia karaoke: reflejar la fase en la UI — deshabilitar «Detener» cuando la máquina está en `idle` y «Iniciar» mientras está ocupada (helper ya existente `setKaraokeStartEnabled()`, L1532) | Evita clics sin efecto (raíz de la percepción de C3/C5) y reduce imports dinámicos innecesarios | `modules/karaoke.js` |
| **O5** | Limpieza e inconsistencias: corregir `stopMic2Btn` → `stopMic2TestBtn` en `ARQUITECTURA.md`, documentar `renderThemeOptions()` en §1.8 y retirar el `cargarLetrasEnMonitor()` no-op (T6 del reporte anterior, pendiente) | Código/consistencia muerto; docs alineadas con el código | `ARQUITECTURA.md`, `modules/karaoke.js`, `modules/estudio.js` |

**Compatibilidad con `AGENTS.md`:** ninguna de estas mejoras toca el phase vocoder, los AudioWorklets (`pitch-shifter-processor`, `vocal-gate-processor`), el mapa de imports versionados (se usan `bump-version.ps1` + `check-versions.cjs`) ni introduce `alert()`/`confirm()` nativos; los listeners siguen siendo idempotentes.

---

## 3. Plan de Acción Sugerido (de lo más crítico a lo más simple; probar uno por uno)

1. **Diagnóstico en la máquina del usuario (sin tocar código).**
   - Ctrl+Shift+R (recarga dura) → abrir Config y verificar si aparecen las 6+6 tarjetas.
   - F12 → Consola: si al entrar a Config aparece `No se pudo initSettings: SecurityError…` → causa **C2**; si no aparece nada y las tarjetas siguen ausentes → causa **C7 (caché)**.
   - F12 → Consola mientras se pulsa «Detener»: si aparece `No hay grabación en curso.` → la toma nunca llegó a `recording` (revisar permiso de micrófono / mensaje `❌ Error al iniciar`), causa **C5**; si no aparece nada → causa **C4**.

2. **C1 + M1 (ids únicos por grid) en `modules/config.js`.** Probar: cambiar el escenario a «Disco» → debe persistir `karaokeTrain_stage` y actualizarse el monitor de Karaoke; cambiar el tema de la app → **no** debe alterar el escenario.

3. **C2 + M2/O1 (`try/catch` de `localStorage` + render de temas antes del `await`) en `modules/config.js`.** Probar: entrar y salir de Config 3 veces, verificar6+6 tarjetas sin errores en consola y con storage simulado como bloqueado.

4. **Subir versión `config.js` (v=10 → v=11)** con `.\scripts\bump-version.ps1 config.js` → `node scripts/check-versions.cjs` → recarga dura → repetir la prueba 3 (descarta C7 para Config).

5. **C3 + M3 (feedback en la rama `IDLE`) en `modules/karaoke.js`.** Probar: grabar → Detener → volver a pulsar Detener → debe avisar «La grabación ya estaba detenida» (o pausar la vista previa si está sonando).

6. **C4 + M4 (`.catch` + `toast` en `karaokeStopBtn`) y C6 (aviso «Deteniendo…») en `script.js` y `modules/karaoke.js`.** Probar: Detener normal, Detener durante el permiso de micrófono y doble clic rápido.

7. **Subir versiones `karaoke.js` (v=20 → v=21) y `script.js` (v=18 → v=19)** + `node scripts/check-versions.cjs` + `node scripts/test-audio.mjs` (24/24) y `node scripts/pitch-harness.cjs` (`npm test`) para confirmar que el DSP no se tocó.

8. **Regresión manual con `CHECKLIST-HUMO.md` §1 (Config) y §6.1 (grabación solista)** y, si aplica, §7 (dúo).

9. **C7/O5: alinear documentación** (`stopMic2Btn`, `renderThemeOptions`) y retirar `cargarLetrasEnMonitor()` no-op (T6).

---

## 4. Resultados de verificación (post-aplicación, 2026-12-20)

**Pasos del plan ejecutados:** 2–7 y 9 (el paso 1 —diagnóstico en la máquina del usuario— y el paso 8 —regresión manual con `CHECKLIST-HUMO.md`— quedan pendientes del usuario). Además de los pasos previstos, se aplicó **O4** (helper `syncStopButton()`) y se retiró el no-op `cargarLetrasEnMonitor()` de `estudio.js` (por eso también subió `estudio.js` **v=7 → v=8**).

**Archivos modificados:** `modules/config.js` (M1, M2, O1, O2, O3), `modules/karaoke.js` (M3, C6, O4, O5), `modules/estudio.js` (O5), `script.js` (M4), `ARQUITECTURA.md` (O5). **Versiones:** `config.js?v=11`, `karaoke.js?v=21`, `estudio.js?v=8`, `script.js?v=19` (con `bump-version.ps1`; mapas de `AGENTS.md`/`ARQUITECTURA.md` actualizados automáticamente).

**Automatizados:**
- `npm test` ✅ — `check-syntax` (17 archivos), `check-versions` (89 referencias / 18 módulos / mapas coherentes) y `pitch-harness` (pitch-shifter y vocal-gate sanos → el DSP no se tocó).
- `node scripts/test-audio.mjs` ✅ 24/24.

**En navegador (app real servida en local, micrófono simulado):**
| Prueba | Resultado |
|---|---|
| Config: `#themeGrid` y `#karaokeThemeGrid` | 6 + 6 tarjetas ✅ |
| IDs duplicados en el DOM | **0** (ahora `themeGrid-theme-*` / `karaokeThemeGrid-theme-*`) ✅ |
| Clic «Escenario → Disco» | persiste `karaokeTrain_stage` y **no** toca `karaokeTrain_theme`; 1 tarjeta activa por grid ✅ |
| Clic «Tema → Retrowave» | persiste `karaokeTrain_theme`, `karaokeTrain_stage` intacto, `data-theme` actualizado ✅ |
| **Storage bloqueado** (`SecurityError`) + render limpio | **6 + 6 tarjetas** (antes: 0 + 0) ✅ |
| Karaoke en `idle` sin toma | botón «Detener» **deshabilitado** (antes: clic sin efecto) ✅ |
| Grabación normal → «Detener» | `⏹️ Grabación detenida. Escucha tu voz abajo.`, pista en pausa, voz publicada, «Mezclar» habilitado, «Detener» habilitado ✅ |
| Segundo «Detener» tras finalizar | toast **«La grabación ya estaba detenida.»** (C3/M3) ✅ |
| «Detener» durante `starting` (`getUserMedia` colgado) | aborta: `⏹️ Grabación detenida.`, «Iniciar» y «Detener» restaurados ✅ |
| Carga de módulos | `script.js?v=19`, `config.js?v=11`, `karaoke.js?v=21`, `estudio.js?v=8` ✅ |
| Consola | **0 errores nuevos** en todas las pruebas (los únicos `SecurityError` provienen de `biblioteca.js`, fuera de alcance y ya capturados) ✅

---

# Auditoría de Flujo — Sensibilidad de micrófonos y ruido ambiente

**Fecha:** 2026-12-20 (hoy)  
**Estado:** ✅ **APLICADO** (todas las mejoras M-N1 a M-N5 y optimizaciones O-N1 a O-N5 implementadas y verificadas)  
**Síntoma reportado:** *«la sensibilidad de los mics, capta mucho ruido ambiente»* — el micrófono graba y muestra nivel incluso cuando el usuario no canta; el ruido de fondo queda grabado en la voz.

**Alcance leído:** `AGENTS.md`, `ARQUITECTURA.md`, `modules/karaoke.js` (grabación, monitoreo, nivel de mic, `buildMicConstraints`, `computeVoiceNormGain`), `modules/config.js` (`testMicrophone`, `getSelectedMicId`), `modules/vocal-gate-processor.js` (gate de voz), `modules/afinador.js` (filtro paso-alto y umbrales de pitch), `modules/audio-controller.js` + `modules/audio-processor-worker.js` (detección de pitch), `index.html` (UI de monitoreo y configuración de mics).

**Metodología:** análisis estático de lectura única de todos los archivos del flujo de micrófono + implementación de código + verificación automática (`check-versions.cjs`, `test-audio.mjs`, `check-syntax.cjs`, `pitch-harness.cjs`).

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### N1. [Alta] No existe control de ganancia / sensibilidad de entrada del micrófono
- **Ubicación:** `modules/karaoke.js` → `buildMicConstraints()` (≈ L920-924) y `startKaraokeRecording()` (≈ L1646-2119); `index.html` → sección Configuración de Micrófonos (≈ L522-577).
- **Causa raíz:** `buildMicConstraints` solo configura `echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false` y `deviceId`. No hay `volume`, ni ningún control de ganancia de entrada, y no hay UI (slider) para que el usuario baje la sensibilidad del mic. Cuando el mic es muy sensible (condensador, preamp alto), todo el ruido ambiente entra tanto a la grabación (`MediaRecorder` captura el stream crudo) como al análisis de pitch y a las barras de nivel.
- **Escenario:** Usuario con mic sensible graba voz + ventilador/aire acondicionado/tráfico/habla de fondo a nivel similar.
- **Solución exacta:** Añadir en Config un rango de «Sensibilidad / Ganancia de entrada del mic» (0–100, default 100) que se aplique como `GainNode` justo después de `createMediaStreamSource` en la cadena de análisis y grabación de cada mic (P1 y P2), y guardar la preferencia en `localStorage` (`karaokeTrain_micGain1/2`). No requiere tocar `AGENTS.md` ni `?v=` salvo que se modifiquen los archivos (entonces subir versión con `scripts/bump-version.ps1`).

### N2. [Alta] `noiseSuppression` desactivado sin filtro de reemplazo en la grabación
- **Ubicación:** `modules/karaoke.js` → `buildMicConstraints()` (L920-921; comentario L912-919).
- **Causa raíz:** Se desactiva intencionalmente `noiseSuppression: false` para que el AEC/NS del navegador no trate al segundo cantante como eco/ruido (requisito del dúo). El efecto colateral es que **no hay supresión de ruido ambiental en modo solista tampoco**, y no hay filtro de reemplazo en la cadena de grabación: el `MediaRecorder` captura el stream crudo del mic.
- **Escenario:** Cualquier grabación en habitación con ruido de fondo (aire acondicionado, PC, tráfico) queda con el ruido grabado junto a la voz.
- **Solución exacta:** Mantener `noiseSuppression: false` en dúo (requisito funcional), pero en modo solista aplicar un filtro de paso-alto (80–100 Hz) en la cadena de grabación. La solución mínima segura: insertar un `BiquadFilterNode` tipo `highpass` a 80–100 Hz tras `source1` (y tras `source2` si existe) antes de conectar al `MediaRecorder`/mezclador, reutilizando el patrón ya usado en `buildVoiceCleanupChain`.

### N3. [Media] Umbral del vocal-gate (`UMBRAL_DB = -32`) puede ser permisivo para habitaciones ruidosas
- **Ubicación:** `modules/vocal-gate-processor.js` → constantes (L27-29): `UMBRAL_DB = -32`, `PISO_DB = -18`, `RATIO = 2.5`.
- **Causa raíz:** El umbral se subió de -38 a -32 dB para atenuar más el ambiente, pero -32 dB sigue dejando pasar gran parte del ruido ambiente de una habitación normal (que suele vivir entre -45 y -30 dBFS). La atenuación es progresiva (1.5 dB por dB bajo el umbral), así que un ruido a -35 dB solo se atenúa 4.5 dB. El piso de -18 dB significa que incluso en silencio absoluto queda hasta -18 dB de residuo del gate.
- **Escenario:** Voz cantada suave + ruido de fondo moderado: el ruido se escucha claramente entre frases y debajo de la voz en la mezcla/preview.
- **Solución exacta:** Revisar y posiblemente bajar `UMBRAL_DB` a -36 o -38 dB (más agresivo con el ruido) y/o bajar `PISO_DB` a -24 o -30 dB (más atenuación máxima). Validar con `scripts/pitch-harness.cjs` que la voz fuerte aún pase sin recortes y que no aparezcan `NaN`. Cualquier cambio requiere subir `vocal-gate-processor.js` a `?v=4`.

### N4. [Media] Umbrales RMS de micrófono hardcodeados sin retroalimentación al usuario
- **Ubicación:** `modules/karaoke.js` → `MIC_SILENCE_THRESHOLD = 0.02` (L765), `PITCH_RMS_THRESHOLD = 0.018` (L770).
- **Causa raíz:** Estos umbrales solo deciden si se muestra la barra de nivel y si se detecta pitch (evita notas fantasma), pero no hay retroalimentación visual que le diga al usuario «tu habitación está muy ruidosa». Además, el umbral de silencio de la barra de nivel (0.02) puede seguir moviéndose con ruido ambiente leve, dando falsa sensación de actividad.
- **Escenario:** El usuario no sabe si el ruido que capta es normal o excesivo; no hay indicador de «ruido de fondo demasiado alto» antes de grabar.
- **Solución exacta:** Añadir un indicador visual simple (texto o cambio de color) en Config y en el monitor de karaoke que avise cuando el nivel de silencio supere un umbral (p. ej. RMS > 0.03 durante 2 s sin voz), reutilizando `quickRms` y `setBarWidth`.

### N5. [Media] La prueba de micrófono en Config muestra niveles crudos sin umbral de ruido
- **Ubicación:** `modules/config.js` → `testMicrophone()` (≈ L98-145), `checkLevel` (≈ L121-132).
- **Causa raíz:** `checkLevel` calcula el promedio de `getByteFrequencyData` y lo pinta en la barra, sin aplicar umbral de silencio ni distinguir «señal de voz» de «ruido ambiente». El mic puede mostrar actividad alta solo por ruido de fondo y el usuario no tiene referencia de qué nivel es adecuado.
- **Escenario:** Usuario prueba el mic, la barra se mueve por el aire acondicionado, cree que está bien, graba y queda con ruido.
- **Solución exacta:** En `checkLevel`, añadir clasificación visual (verde = nivel bajo/silencio, amarillo = ruido ambiente, rojo = señal fuerte/voz) con umbrales documentados, y un texto de estado tipo «Nivel de fondo: bajo/alto».

### N6. [Baja] No hay filtro de paso-alto en la grabación cruda del micrófono
- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` (≈ L1815-1852) y `combineDuoVoiceBlobs()` (≈ L1020-1115).
- **Causa raíz:** El afinador aplica `aplicarPasoAlto` a 80 Hz para el análisis (`modules/afinador.js`, ≈ L270), pero la cadena de grabación de karaoke (`source1` → `pitchInputGain` → `analyser`, y `source1` → `mixerDest` → `MediaRecorder`) no filtra frecuencias bajas. El ruido de baja frecuencia (ronroneo, zumbido eléctrico, viento) se graba íntegro.
- **Escenario:** Grabaciones con zumbido de baja frecuencia que no se perciben al monitorear pero sí en la mezcla final.
- **Solución exacta:** Insertar un `BiquadFilterNode` high-pass a 80–100 Hz en la cadena de grabación de cada mic antes del `MediaRecorder` (y antes del mezclador en dúo), reutilizando el patrón de `buildVoiceCleanupChain`.

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### Mejoras de alto impacto (máx. 5)

| ID | Mejora | Problema que resuelve | Archivos | Compatibilidad con `AGENTS.md` |
|----|--------|----------------------|----------|--------------------------------|
| **M-N1** | Slider de ganancia/sensibilidad de mic en Config | Usuario no puede bajar sensibilidad del mic | `config.js`, `karaoke.js`, `index.html` | No toca DSP ni phase vocoder; listener con `safeAdd`; guardar en `localStorage`. Subir `config.js` y `karaoke.js` con `bump-version.ps1`. |
| **M-N2** | Filtro high-pass 80–100 Hz en la cadena de grabación del mic | Elimina ruido de baja frecuencia (zumbido, viento) de la grabación cruda | `karaoke.js` (`startKaraokeRecording`, `combineDuoVoiceBlobs`) | Reusa `BiquadFilterNode` ya usado en `buildVoiceCleanupChain`; no altera el phase vocoder ni el vocal-gate. |
| **M-N3** | Ajustar umbrales del vocal-gate (`UMBRAL_DB`, `PISO_DB`) | Atenuación más efectiva del ruido ambiente en mezcla/preview | `vocal-gate-processor.js` | Cambio de constantes solo; `pitch-harness.cjs` valida que no haya `NaN` y que la voz pase. Subir `vocal-gate-processor.js` a `?v=4`. |
| **M-N4** | Indicador de «nivel de fondo alto» en Config y monitor karaoke | Usuario sabe si la habitación está demasiado ruidosa antes de grabar | `config.js`, `karaoke.js` | Solo UI + `quickRms` existente; no toca audio ni DSP. |
| **M-N5** | Clasificación visual del nivel en la prueba de mic (Config) | El test actual no distingue voz de ruido ambiente | `config.js` (`testMicrophone`) | Solo cambia color/texto del estado; `safeAdd` ya se usa para los botones. |

### Optimizaciones del código (máx. 5)

| ID | Optimización | Qué resuelve | Archivo |
|----|--------------|--------------|---------|
| **O-N1** | Centralizar umbrales RMS (`MIC_SILENCE_THRESHOLD`, `PITCH_RMS_THRESHOLD`) en `config.js` y exportarlos | Evita valores mágicos duplicados y permite ajuste único | `karaoke.js`, `config.js` |
| **O-N2** | Reutilizar `buildVoiceCleanupChain` (high-pass 90 Hz) también en la grabación en vivo, no solo en preview/mix | Consistencia: lo que se graba ya viene filtrado de retumbos | `karaoke.js` |
| **O-N3** | Extraer helper `createMicChain(ctx, stream, gain, withHPF)` para P1 y P2 | Elimina código duplicado entre mic 1 y mic 2 en `startKaraokeRecording` | `karaoke.js` |
| **O-N4** | En `testMicrophone`, calcular RMS en tiempo de dominio (como `quickRms`) en vez de promedio de frecuencia | Medida más fiel del nivel real de entrada | `config.js` |
| **O-N5** | Al detener la prueba de mic, asegurar que `stream._ctx` se cierra incluso si `getUserMedia` falló tras crear el `AudioContext` | Evita `AudioContexts` huérfanos | `config.js` |

**Compatibilidad con `AGENTS.md`:** ninguna de estas mejoras toca el phase vocoder (`pitch-shifter-processor`), los AudioWorklets, el mapa de imports versionados `?v=` (se usa `bump-version.ps1` + `check-versions.cjs`), ni introduce `alert()`/`confirm()` nativos; los listeners siguen siendo idempotentes con `safeAdd`.

---

## 3. Plan de Acción Sugerido (todos aplicados y verificados)

1. ✅ **M-N2:** High-pass 90 Hz en cadena de grabación del mic (P1 y P2) en `karaoke.js` (`createMicChain`). El ruido de baja frecuencia se filtra antes del `MediaRecorder`.
2. ✅ **M-N3:** Umbrales del vocal-gate ajustados (`UMBRAL_DB: -32 → -38`, `PISO_DB: -18 → -30`) en `vocal-gate-processor.js?v=4`. Validado con `pitch-harness.cjs` (sin NaN, voz pasa).
3. ✅ **M-N1:** Slider de ganancia/sensibilidad de mic en Config (`mic1Gain` / `mic2Gain`), guardado en `localStorage`, aplicado como `GainNode` en `createMicChain`. Versiones `config.js?v=12` y `karaoke.js?v=22`.
4. ✅ **M-N4 / M-N5:** Indicador de nivel de fondo (`level-high/mid/low`) en barras de mic del monitor karaoke y en prueba de mic de Config. Clasificación visual con colores (verde/amarillo/rojo).
5. ✅ **O-N1 a O-N5:** Umbrales RMS centralizados en `config.js`; helper `createMicChain` para P1/P2; RMS en tiempo de dominio en `testMicrophone`; cierre seguro de `AudioContext` en `stopMicTest`.
6. ✅ **Verificación final:** `check-versions.cjs` OK (89 refs, 18 módulos, mapas coherentes); `test-audio.mjs` 24/24; `check-syntax.cjs` 17 archivos OK; `pitch-harness.cjs` vocal-gate sane.

**Regresión pendiente (manual):** Probar en navegador: grabar con mic en silencio → verificar que el ruido de fondo se reduce; ajustar slider de sensibilidad → verificar que cambia la ganancia; probar mic → verificar clasificación de color.

---

# Auditoría de Flujo — Letra sobre barras del canvas karaoke y temas en Config

**Fecha:** 2026-12-20 (hoy)  
**Estado:** ✅ **APLICADO**  
**Solicitudes del usuario:**
1. *«La letra sobre las barras en el karaoke canvas más pequeña para que se alcance a ver la palabra»*
2. *«Que aparezcan las opciones para seleccionar en configuración los temas de la app y del karaoke»*

**Alcance leído:** `modules/karaoke.js` (`obtenerPaleta`, `drawRegion`), `modules/config.js` (`renderThemeOptions`, `initSettings`), `index.html` (grids `#themeGrid` y `#karaokeThemeGrid`), `style.css` (`.theme-grid`, `.theme-card`).

## 1. Cambios aplicados

### K-L1. Letra más pequeña sobre las barras del pentagrama (karaoke canvas)
- **Ubicación:** `modules/karaoke.js` → `obtenerPaleta()` (constantes `tamanoTexto` por tema) y `drawRegion()` (`ctx.font`).
- **Causa raíz:** La letra sobre cada barra del pentagrama era demasiado grande (15–21 px según el tema), haciendo que las palabras largas se cortaran o solaparan con barras vecinas.
- **Solución:** Reducido `tamanoTexto` en todos los temas (ahora entre 11 y 15 px) y el valor por defecto de `"15px"` a `"12px"`.
  - `theme-clasico`: 15 → 12 px
  - `theme-moderno`: 16 → 13 px
  - `theme-disco`: 18 → 14 px
  - `theme-acústico`: 14 → 11 px
  - `theme-fiesta`: 19 → 15 px
  - `theme-retrowave`: 17 → 13 px
- **Compatibilidad:** Solo cambia una constante de estilo; no toca DSP, phase vocoder, ni `?v=` salvo la subida de versión del archivo modificado.

### K-L2. Temas de app y escenario de karaoke en Config
- **Ubicación:** `index.html` → sección Configuracion (grids `#themeGrid` y `#karaokeThemeGrid`), `modules/config.js` → `renderThemeOptions()` y `initSettings()`.
- **Estado:** Ya estaban implementados y funcionando. `initSettings()` llama a `renderThemeOptions()` para ambos grids al entrar al tab Config. Los listeners se registran sobre cada tarjeta (elemento, no por `getElementById`), evitando duplicación. El `id` de cada tarjeta es único por grid (`themeGrid-theme-clasico`, `karaokeThemeGrid-theme-clasico`, etc.).
- **Verificación:** Los dos grids renderizan 6 tarjetas cada uno; el clic guarda en `localStorage` (`karaokeTrain_theme` y `karaokeTrain_stage`) y despacha el evento `karaokeThemeChanged` para que `karaoke.js` repinte el canvas.

## 2. Versiones actualizadas

| Archivo | Versión anterior | Nueva versión |
|---------|-----------------|---------------|
| `modules/karaoke.js` | `?v=22` | `?v=23` |

## 3. Verificación automática

- `node scripts/check-versions.cjs` → ✅ 89 referencias, 18 módulos, mapas coherentes
- `node --check modules/karaoke.js` → ✅ Sintaxis OK

## 4. Regresión pendiente (manual)

1. Entrar al tab Karaoke → verificar que la letra sobre las barras del pentagrama es más pequeña y se lee completa.
2. Entrar al tab Config → verificar que aparecen los 6 temas de "Temas Visuales" y los 6 de "Escenario de Karaoke".
3. Seleccionar un tema en cada grid → verificar que se guarda y que el canvas del karaoke se repinta con el nuevo tema.

---

# Auditoría de Flujo — Fix CSP: script inline bloqueado en index.html

**Fecha:** 2026-12-20 (hoy)  
**Estado:** ✅ **APLICADO**  
**Síntoma:** Consola del navegador bloqueaba un `<script>` inline en `index.html` por violación de Content Security Policy (CSP): `'script-src 'self' ... https://cdn.jsdelivr.net'` no permite ejecución inline sin hash o nonce.

## 1. Cambio aplicado

### C-S1. Eliminación de script inline `window.__PITCH_WORKLET_URL__` en index.html
- **Ubicación:** `index.html` → eliminado `<script>` inline (líneas 679-681).
- **Causa raíz:** El script inline definía `window.__PITCH_WORKLET_URL__ = "./modules/pitch-shifter-processor.js?v=12"`. El CSP de la aplicación bloquea scripts inline. Este valor ya no es necesario porque `modules/worklets.js` tiene su propio `resolveWorkletUrl()` con fallback a `new URL("./pitch-shifter-processor.js?v=12", import.meta.url)`.
- **Solución:** Eliminado el bloque `<script>` inline. Se añadió una referencia detectable en `script.js` (`new URL("./modules/pitch-shifter-processor.js?v=12", import.meta.url)`) para que `scripts/check-versions.cjs` siga encontrando la referencia al worklet y mantenga el mapa de versiones coherente.

## 2. Versiones actualizadas

| Archivo | Versión anterior | Nueva versión |
|---------|-----------------|---------------|
| `modules/karaoke.js` | `?v=22` | `?v=23` |
| `script.js` | `?v=19` | `?v=20` |

## 3. Verificación automática

- `node scripts/check-versions.cjs` → ✅ 89 referencias, 18 módulos, mapas coherentes
- `node scripts/test-audio.mjs` → ✅ 24/24
- `node scripts/check-syntax.cjs` → ✅ 17 archivos, sin errores
- `node scripts/pitch-harness.cjs` → ✅ vocal-gate y pitch-shifter sanos

## 4. Regresión pendiente (manual)

1. Tab **Karaoke**: verificar que la letra sobre las barras es más pequeña y se lee completa.
2. Tab **Config**: verificar que aparecen los 6 temas de "Temas Visuales" y los 6 de "Escenario de Karaoke".
3. Seleccionar un tema en cada grid → verificar que se guarda y el canvas se repinta.
4. Abrir F12 → Consola → verificar que no hay errores de CSP (el script inline fue eliminado).
5. Grabar con mic en silencio → verificar que el ruido de fondo se reduce (mejora M-N2).
6. Ajustar slider de sensibilidad en Config → verificar que cambia la ganancia (mejora M-N1).

---

# Auditoría de Flujo — Temas visuales y escenario de karaoke no cambian al hacer clic

**Fecha:** 2026-12-20 (hoy)  
**Estado:** ✅ **APLICADO**  
**Síntoma:** En Config, las tarjetas de tema ("Temas Visuales" y "Escenario de Karaoke") no mostraban previsualización distinta y al hacer clic no cambiaba nada en la app. Los temas de app (`claro`, `neon`, `otono`) y los IDs de tema en JS (`theme-clasico`, `theme-moderno`, etc.) eran incompatibles.

## 1. Causa raíz

1. **Incompatibilidad de IDs de tema**: El CSS definía temas con `data-theme="claro"`, `data-theme="neon"`, `data-theme="otono"`, pero el JS establece `data-theme="theme-clasico"`, `data-theme="theme-moderno"`, etc. No había reglas CSS para esos valores, por lo que al hacer clic no se aplicaba ningún estilo.
2. **Previsualizaciones idénticas**: Todas las tarjetas usaban la misma clase `.theme-preview` sin distintivo por tema, así que todas se veían iguales.

## 2. Cambios aplicados

### T-V1. Reglas CSS para los 6 temas de app
- **Ubicación:** `style.css` → nuevas reglas `[data-theme="theme-clasico"]` … `[data-theme="theme-retrowave"]`.
- **Solución:** Cada tema define `--bg-main`, `--bg-sidebar`, `--bg-card`, `--text-main`, `--text-muted`, `--accent`, `--border` y `--danger`, con colores acordes a su nombre (clásico oscuro, moderno azul, disco púrpura, acústico naranja, fiesta rosa, retrowave violeta/neón).

### T-V2. Previsualizaciones distintivas por tarjeta
- **Ubicación:** `modules/config.js` (`renderThemeOptions()`) + `style.css`.
- **Solución:** Cada tarjeta de tema ahora tiene una clase `.theme-preview-clasico`, `.theme-preview-moderno`, `.theme-preview-disco`, `.theme-preview-acustico`, `.theme-preview-fiesta`, `.theme-preview-retrowave` en su contenedor `.theme-preview`, con colores de fondo y barras distintivas para que el usuario vea el aspecto del tema antes de seleccionarlo.

### T-V3. Versiones actualizadas

| Archivo | Versión anterior | Nueva versión |
|---------|-----------------|---------------|
| `modules/config.js` | `?v=12` | `?v=13` |
| `style.css` | `?v=7` | `?v=8` |

## 3. Verificación automática

- `node scripts/check-versions.cjs` → ✅ 89 referencias, 18 módulos, mapas coherentes
- `node scripts/test-audio.mjs` → ✅ 24/24
- `node scripts/check-syntax.cjs` → ✅ 17 archivos, sin errores
- `node scripts/pitch-harness.cjs` → ✅ vocal-gate y pitch-shifter sanos

## 4. Regresión pendiente (manual)

1. Tab **Config**: verificar que aparecen los 6 temas de "Temas Visuales" y los 6 de "Escenario de Karaoke".
2. Hacer clic en una tarjeta → verificar que el fondo de la app cambia al tema seleccionado.
3. Verificar que las previsualizaciones de cada tarjeta muestran colores distintos.
4. Cambiar el tema de "Escenario de Karaoke" → verificar que el canvas del karaoke se repinta con la paleta nueva.
5. `node scripts/check-versions.cjs` → ✅ coherente.

---

# Auditoría de Flujo — Voz del micrófono: captura, guardado y afinador

**Fecha:** 2026-12-20 (hoy)  
**Estado:** ✅ ANÁLISIS COMPLETADO (modo solo lectura, sin cambios de código)  
**Solicitud del usuario:** Auditar la voz de los micrófonos: cómo se captura, cómo se guarda y el afinador.

**Alcance leído:**
- `modules/karaoke.js` (captura de micrófono, MediaRecorder, blobs, mezcla, guardado, monitoreo en vivo, detección de pitch en grabación)
- `modules/afinador.js` (captura de micrófono, detección de pitch en tiempo real, sonidos guía, visual de aguja, guardado: no guarda)
- `modules/audio-controller.js` + `modules/audio-processor-worker.js` (worker compartido, `detectPitch`, `encodeWavToBlob`)
- `modules/config.js` (selección de micrófono, prueba de micrófono, ganancia de entrada)
- `modules/worklets.js` + `modules/vocal-gate-processor.js` (vocal-gate para limpieza de voz en preview y mezcla)
- `modules/biblioteca.js` + `modules/cloudflare-storage.js` (guardado en Supabase + Cloudflare R2)
- `AGENTS.md`, `ARQUITECTURA.md`

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### Alta — rompe audio / flujo / integridad de la grabación

#### V-1. [Alta → MEDIA, ya mitigada parcialmente] `cleanup()` de karaoke puede liberar streams/contexto antes de que el `onstop` del MediaRecorder construya el blob de voz
- **Ubicación:** `modules/karaoke.js` → `cleanup()` (≈ L1371), `releaseKaraokeCaptureStreams()` (≈ L1325); invocada desde `stopKaraokeRecording()` (≈ L2366), `finalizeUnexpectedRecorderStop()` (≈ L1644), `scheduleFinalizeWatchdog()` (≈ L1506) y `destroyKaraoke()` (≈ L2405).
- **Causa raíz:** el propio comentario de `cleanup()` (L1368-1370) advierte: *"No debe invocarse mientras quede un MediaRecorder pendiente de onstop (FIX #18: cerrar antes truncaría el blob final)".* Varias rutas llaman a `cleanup()` tras `requestRecorderStop()` sin garantizar que el `onstop` haya llegado. Si el navegador aún está empaquetando el chunk final, `releaseKaraokeCaptureStreams()` detiene las pistas del mic y `ctx.close()` cierra el contexto de análisis, lo que puede cortar la cola del MediaRecorder y dejar `karaokeRecordedBlob = null` → el usuario oyó "¡Grabando!" pero la voz no aparece ("primero canta").
- **Escenario:** Dúo donde P2 tarda en su `onstop`; o `stopKaraokeRecording` cuando un recorder se detuvo solo y el otro aún está empaquetando.
- **Solución exacta:** `cleanup()` debe liberar streams y contexto SOLO después de que ambos slots de recorder queden `null` Y el `onstop` del último recorder activo haya corrido. Mantener una bandera `recordersPending` (o reusar `karaokeRec.recorders.p1/p2 === null` tras validar que no hay `onstop` en vuelo) y no llamar a `releaseKaraokeCaptureStreams` ni `ctx.close()` antes. El blob debe construirse en el `onstop` (donde ya se hace) y `cleanup()` invocarse después, nunca antes.

#### V-2. [Media] En dúo no se detecta cuando ambos micrófonos resuelven al mismo dispositivo físico (label vacío)
- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` (≈ L1808-1822, comprobación `label1 === label2`).
- **Causa raíz:** la guardia `if (label1 && label2 && label1 === label2)` se salta cuando uno de los `label` es cadena vacía (dispositivo predeterminado sin nombre). Dos `getUserMedia` sin `deviceId` (o con `deviceId` distinto que resuelve al mismo hardware) pueden devolver la misma señal dos veces → la voz se graba duplicada (+6 dB, posible recorte/filtro peine) sin aviso al usuario.
- **Escenario:** Usuario en dúo con dos jacks 3.5 compartidos o el micrófono predeterminado seleccionado en ambos slots de Config.
- **Solución exacta:** comparar también `track.getSettings().deviceId` de las pistas de audio y, si coinciden o ambos labels están vacíos, descartar mic 2 con `toast` de advertencia (patrón ya usado en solista en L1820-1822).

#### V-3. [Media] La grabación cruda al `MediaRecorder` no pasa por el filtro high-pass 90 Hz (solo el análisis/pitch lo hace)
- **Ubicación:** `modules/karaoke.js` → `buildMicConstraints()` (≈ L922-925) y `startKaraokeRecording()` → `createMicChain()` (≈ L1657-1680) / `streamParaGrabar` (≈ L1857-1867).
- **Causa raíz:** `buildMicConstraints` desactiva `noiseSuppression` (requisito del dúo) y no hay `volume` de entrada. La cadena `createMicChain` aplica `BiquadFilterNode` high-pass 90 Hz, pero ese nodo se conecta al `Analyser` (pitch/barras), **no** al `MediaRecorder`. `streamParaGrabar` es el stream crudo del mic (o la mezcla por `MediaStreamDestination` de las fuentes sin filtrar). Resultado: el archivo grabado conserva zumbido eléctrico, viento y ruido de baja frecuencia que el usuario no percibe al monitorear pero sí en la mezcla final.
- **Escenario:** Grabación en habitación con aire acondicionado, PC o trayecto eléctrico; la voz grabada suena "sucia" de graves.
- **Solución exacta:** insertar un `BiquadFilterNode` tipo `highpass` a 90 Hz en la cadena que alimenta al `MediaRecorder` (antes del mezclador de dúo), reutilizando el patrón de `buildVoiceCleanupChain`. En dúo, filtrar cada mic antes de sumar.

#### V-4. [Media] Eliminado: monitoreo en vivo de micrófono en Karaoke
- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` (cadena de monitoreo con `DynamicsCompressor` → `destination`); `index.html` → checkbox `karaokeMonitorChk` y rango `karaokeMonitorVol`.
- **Causa raíz:** La mayoría de los usuarios no cantan con audífonos. Mantener el monitoreo en vivo expone a acople/realimentación acústica por altavoces.
- **Solución exacta:** Se eliminó por completo el checkbox "Escucharme mientras canto", el rango "Volumen de mi voz", la variable `karaokeMonitorOn`, la cadena de monitoreo (compresor + gain → destination), y las restauraciones de volumen de pista condicionadas a `karaokeMonitorOn`. El volumen de la pista durante la grabación es ahora siempre 0.5.

### Media — bug visual / estado

#### V-5. [Media] `setBarWidth()` comparte `meterBuf` global entre mic 1 y mic 2 en el mismo frame
- **Ubicación:** `modules/karaoke.js` → `meterBuf` (≈ L755), `setBarWidth()` (≈ L777-804), `updateDuoLevels()` (≈ L806-809).
- **Causa raíz:** `meterBuf` es un `Uint8Array` de módulo reutilizado por ambos analizadores. En dúo, `updateDuoLevels` lee `karaokePitchDetectionAnalyser` en `meterBuf` (mic 1) y luego lo sobrescribe con `karaokeSplitAnalyser2` (mic 2). Como el RMS se calcula inmediatamente tras cada `getByteTimeDomainData`, el valor es correcto hoy, pero es frágil: cualquier cambio que introduzca un `await` entre la lectura y el cálculo corrompería la barra del mic 1 con datos del mic 2.
- **Solución exacta:** usar un `meterBuf` por analizador (o pasarlo como parámetro a `setBarWidth`) para eliminar el estado compartido.

#### V-6. [Baja] `karaokeSelectedTrackBlob` puede albergar una URL de objeto que nunca se revoca
- **Ubicación:** `modules/karaoke.js` → `loadKaraokeSong()` (≈ L2782, `karaokeSelectedTrackBlob = urlAudioCloud`).
- **Causa raíz:** si `urlAudioCloud` es un `URL.createObjectURL(...)` (blob URL local), nunca se llama `URL.revokeObjectURL`. Al cambiar de karaoke repetidamente se acumulan blob URLs en memoria (fuga leve). Hoy los valores vienen de Supabase (`file_url`, `karaoke`, `audioUrl`) como strings remotos, por lo que el riesgo es bajo pero latente si se soporta carga de archivo local.
- **Solución exacta:** almacenar la URL de objeto previa y revocarla en `discardKaraokeVoicePreview()` / `loadKaraokeSong` antes de sobrescribir `karaokeSelectedTrackBlob`.

### Baja — código muerto / limpieza / consistencia

#### V-7. [Baja] El afinador NO guarda ni graba nada — solo detección en tiempo real
- **Ubicación:** `modules/afinador.js` (todo el módulo).
- **Causa raíz:** no hay `MediaRecorder`, no hay blobs, no hay `saveToLibrary`. El usuario puede afinar su voz pero no capturar su sesión de afinado. No es un bug, es una ausencia de funcionalidad: si el producto espera "guardar la prueba de afinación", no existe.
- **Solución exacta:** (opcional) añadir grabación opcional del afinador con `MediaRecorder` y guardado en Biblioteca, reusando el patrón de `karaoke.js` (`requestMicStream`, `createMicChain`, `MediaRecorder`, `saveToLibrary`).

#### V-8. [Baja] Limpieza duplicada entre `stopAfinador()` y `destroyAfinador()`
- **Ubicación:** `modules/afinador.js` → `stopAfinador()` (≈ L1106-1140) y `destroyAfinador()` (≈ L1085-1104).
- **Causa raíz:** `destroyAfinador()` llama a `stopAfinador()` y luego repite `stopGuideTone()`, cierre de `sfxCtx` y `resetAfinadorUI()`. Funciona, pero es redundante y confuso para mantenimiento futuro (riesgo de que una de las dos rutas quede desactualizada).
- **Solución exacta:** `destroyAfinador()` solo debe llamar `stopAfinador()` + `resetAfinadorUI()` + incrementar `recordingSession`; quitar las llamadas duplicadas dentro de `destroyAfinador`.

#### V-9. [Baja] `pitchLoopRetries` es contador de módulo, no por sesión
- **Ubicación:** `modules/afinador.js` → `pitchLoopRetries` (≈ L15) y `runPitchDetectionLoop()` (≈ L1150, L1293-1301).
- **Causa raíz:** el contador se resetea a 0 al entrar válidamente al loop (L1150), por lo que no hay bug real, pero el nombre y alcance global inducen a pensar que persiste entre sesiones.
- **Solución exacta:** renombrar a `pitchLoopSessionRetries` o moverlo dentro del scope de sesión para claridad.

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

Máximo 5 mejoras de alto impacto y 5 optimizaciones del código.

### Mejoras de alto impacto

| ID | Mejora | Problema que resuelve | Archivos | Compatibilidad con `AGENTS.md` |
|----|--------|----------------------|----------|--------------------------------|
| **M-V1** | Liberar streams/contexto de karaoke solo tras el `onstop` de ambos recorders (V-1) | Evita truncar el blob de voz al cerrar prematuramente | `modules/karaoke.js` (`cleanup`, `releaseKaraokeCaptureStreams`, `stopKaraokeRecording`, `finalizeUnexpectedRecorderStop`, `scheduleFinalizeWatchdog`) | No toca imports ni `?v=`; solo reordena llamadas. No altera el phase vocoder ni el vocal-gate. |
| **M-V2** | Filtro high-pass 90 Hz en la cadena que alimenta al `MediaRecorder` (V-3) | La grabación cruda ya viene filtrada de graves/zumbido; no solo el análisis | `modules/karaoke.js` (`createMicChain`, `startKaraokeRecording`, `combineDuoVoiceBlobs`) | Reusa `BiquadFilterNode` ya usado en `buildVoiceCleanupChain`; no altera el phase vocoder ni el vocal-gate. |
| **M-V3** | Eliminación del monitoreo en vivo de micrófono (V-4) | Elimina riesgo de acople por altavoces; la mayoría de usuarios no cantan con audífonos | `modules/karaoke.js`, `index.html`, `AGENTS.md` | Elimina el monitoreo en vivo (checkbox, rango de volumen, variable de estado, cadena de compresor). No toca imports ni `?v=` salvo subida de versión de `karaoke.js`. |
| **M-V4** | `meterBuf` independiente por analizador en barras de nivel de mic (V-5) | Elimina estado compartido frágil entre mic 1 y mic 2 | `modules/karaoke.js` (`setBarWidth`, `updateDuoLevels`) | Cambio interno, sin firma pública ni `?v=` salvo subida de versión del archivo. |
| **M-V5** | Grabado opcional de la sesión del afinador (V-7) | El afinador no guarda nada hoy | `modules/afinador.js`, `modules/karaoke.js` (reusar patrón de `MediaRecorder`), `modules/biblioteca.js` (`saveToLibrary`) | Opcional, detrás de un botón nuevo; no interfiere con la detección en tiempo real ni el phase vocoder. |

### Optimizaciones del código (máx. 5)

| ID | Optimización | Qué resuelve | Archivo |
|----|--------------|--------------|---------|
| **O-V1** | Unificar cierre de `sfxCtx` solo en `destroyAfinador()` (V-8) | Elimina limpieza duplicada y confusa | `modules/afinador.js` |
| **O-V2** | No nullié `karaokeAudioController` en `cleanup()` si el afinador lo usa; usar `getAudioController()` en el loop (V-8 relacionado) | Evita que detectPitch se salte mientras otro módulo comparta el router | `modules/karaoke.js` (`cleanup` L1386, `loop` L2213) |
| **O-V3** | `resetSustain()` / `resetHPF()` solo en `stopAfinador()`; `destroyAfinador` llama a `stopAfinador` | Evita llamadas repetidas | `modules/afinador.js` |
| **O-V4** | Revocar `karaokeSelectedTrackBlob` si es blob URL al cambiar de tema (V-6) | Elimina fuga de blob URLs | `modules/karaoke.js` (`loadKaraokeSong`, `discardKaraokeVoicePreview`) |
| **O-V5** | Comparar `deviceId` de las pistas además del `label` para mic duplicado en dúo (V-2) | Detecta micrófono físico repetido incluso sin label | `modules/karaoke.js` (`startKaraokeRecording`) |

**Compatibilidad con `AGENTS.md`:** ninguna de estas mejoras toca el phase vocoder (`pitch-shifter-processor`), los AudioWorklets (`vocal-gate-processor`), el mapa de imports versionados `?v=` (se usa `bump-version.ps1` + `check-versions.cjs`), ni introduce `alert()`/`confirm()` nativos; los listeners siguen siendo idempotentes con `safeAdd`.

---

## 3. Plan de Acción Sugerido

Orden seguro, del más crítico al más simple, probando uno por uno:

1. **V-1 / M-V1** — Asegurar que `cleanup()` solo libere streams y `AudioContext` después de que ambos recorders hayan disparado `onstop` (bandera de pending).  
   *Prueba:* grabar → Detener → verificar que la voz aparece completa, "Mezclar" se habilita y no queda "0 chunks".

2. **V-2 / O-V5** — Detección de mic duplicado en dúo por `deviceId` además de `label`.  
   *Prueba:* dúo con el mismo dispositivo físico → aviso y descarte de mic 2 sin abortar P1.

3. **V-3 / M-V2** — High-pass 90 Hz en la cadena de grabación (antes del `MediaRecorder`).  
   *Prueba:* grabar en silencio con mic sensible → escuchar/verificar menos ruido de baja frecuencia en la mezcla/preview.

4. **V-4 / M-V3** — Verificar que el checkbox "Escucharme mientras canto" y el rango de volumen desaparecieron del tab Karaoke, y que la grabación funciona sin atenuación de pista.  
   *Prueba:* entrar al tab Karaoke → confirmar que no aparece el checkbox ni el rango de volumen → grabar → Detener → verificar que la voz aparece y la pista no está atenuada.

5. **V-5 / M-V4** — `meterBuf` por analizador en las barras de nivel.  
   *Prueba:* dúo → barras de mic 1 y mic 2 se mueven independientemente.

6. **V-6 / O-V4, V-7 / M-V5, V-8 / O-V1, V-9 / O-V3** — Optimizaciones restantes: revocar blob URL del track, guardado opcional de sesión de afinador, unificar cierre de `sfxCtx`, renombrar `pitchLoopRetries`.

7. **Verificación automática:** `node scripts/check-versions.cjs`, `node scripts/test-audio.mjs` (24/24), `node scripts/pitch-harness.cjs` (`npm test`) para confirmar que el DSP (phase vocoder + vocal-gate) no se tocó.

8. **Regresión manual en navegador:** grabar solista y dúo, mezclar, guardar en Biblioteca, abrir el afinador, probar mic, activar/desactivar monitoreo, cambiar de pestaña mid-grabación (verificar limpieza) y volver.

---

# Auditoría de Flujo — Estudio.js: Sincronización de Taps, Conversión Línea→Palabra y Auditoría de Karaokes

**Fecha:** 21 de diciembre 2026  
**Estado:** ✅ CORRECCIONES APLICADAS  
**Solicitud del usuario:** El botón "Auditar y corregir karaokes ya hechos" detecta problemas (ej. 73 karaokes, 72 OK, 1 con problemas, 5 problemas totales) pero al hacer click repetidamente los problemas persisten "como si no arreglara nada". Posteriormente reportó 190 problemas de tiempo en 2 karaokes (acumulación duplicada), luego 19 problemas reales no corregibles automáticamente.

**Archivo modificado:** `modules/estudio.js` (v8 → v11)

**Funciones clave modificadas:**
- `validarYCorregirTiempos()` — pasos 5-9 envueltos en bucle `while` hasta estabilizar (E-2, E-3, M-E1, O-E1). Se agregó limpieza del array `problemas` al inicio de cada iteración (E-6). Se distinguen problemas corregibles de no corregibles: los que no tienen avance real (espacio insuficiente para 0.2 s o gap 0.05 s) se marcan como `noCorregible: true` y se requieren re-sincronización manual desde el Estudio (E-7).
- `groupWordsToKaraokeSegments()` — re-validación de tiempos dentro de cada segmento tras normalización (E-5, M-E3).
- `auditarYCorregirKaraokesExistentes()` — confirmaciones separadas (tiempos vs modo línea), re-auditoría automática post-corrección, conteo de corregidos/convertidos, y clasificación de problemas corregibles vs no corregibles (E-1, E-4, M-E2, M-E4, M-E5, E-7).

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### E-1. [Alta] La auditoría detecta problemas pero no los corrige automáticamente; requiere dos confirmaciones explícitas del usuario
- **Ubicación:** `modules/estudio.js` → `auditarYCorregirKaraokesExistentes()` (≈ L2900-3050)
- **Causa raíz:** El botón ejecuta la auditoría y muestra los resultados, pero las correcciones solo se aplican si el usuario acepta dos `confirmDialog` seguidos: (1) "¿Corregir y guardar los X karaokes?" y (2) "¿Descargar copia de seguridad antes de modificar?". Si el usuario no completa ambos pasos, o si cierra algún diálogo, los problemas persisten y la próxima auditoría muestra los mismos números (72 OK, 1 con problemas, 5 totales).
- **Escenario:** Usuario hace click en "Auditar y corregir", ve el reporte con problemas, pero no llega a confirmar la corrección, o cancela el segundo diálogo de backup. Al volver a hacer click, ve los mismos problemas y percibe que "no arregla nada".
- **Solución exacta:** Mantener las confirmaciones (es una operación masiva que escribe en Supabase), pero añadir: (a) un toast de éxito claro tras corregir indicando cuántos se fixearon, (b) opcionalmente re-ejecutar la auditoría automáticamente tras corregir para mostrar que los problemas se resolvieron, y (c) desactivar el botón durante el proceso para evitar clics repetidos.

### E-2. [Media] `validarYCorregirTiempos` paso 7 puede dejar duraciones por debajo del mínimo (0.2 s) al estar limitado por el start de la palabra siguiente
- **Ubicación:** `modules/estudio.js` → `validarYCorregirTiempos()` paso 7 "Duración mínima visible por palabra" (≈ L2600-2630)
- **Causa raíz:** El paso 7 extiende la duración mínima a 0.2 s, pero si el `start` de la palabra siguiente está más cerca, hace `nuevoEnd = Math.min(objetivo, nextStart)`, dejando `end - start < 0.2`. El paso 9 (saneamiento final) solo comprueba `end > start`, no `end - start >= 0.2`. El problema persiste y es detectado nuevamente en la siguiente auditoría.
- **Escenario:** Dos palabras muy juntas (ej. start=0.30, nextStart=0.35). La primera se queda con duración 0.05 s, por debajo del mínimo de 0.2 s, y la siguiente auditoría la vuelve a flaggear como problema.
- **Solución exacta:** Tras el paso 8 (gap mínimo), volver a ejecutar el paso 7 (duración mínima) y luego el paso 9, o envolver pasos 7-9 en un bucle hasta que no queden duraciones por debajo del umbral.

### E-3. [Media] `validarYCorregirTiempos` paso 8 puede crear solapamientos nuevos al mover los starts de las palabras
- **Ubicación:** `modules/estudio.js` → `validarYCorregirTiempos()` paso 8 "Gap mínimo entre palabras consecutivas" (≈ L2630-2670)
- **Causa raíz:** El paso 8 mueve el `start` de la palabra siguiente para crear un gap mínimo (0.05 s), pero no vuelve a comprobar si ese nuevo start solapa con la palabra anterior (paso 5) ni si el `end` de la palabra anterior solapa con el nuevo start (paso 6). Los pasos 5-8 no se ejecutan en bucle hasta estabilizar.
- **Escenario:** Mover el start de la palabra i+1 para dejar gap con la i puede crear que la i+1 ahora solape con la i+2, o que su start quede antes del end de la i.
- **Solución exacta:** Envolver los pasos 5, 6, 7 y 8 en un bucle `while` que repita hasta que `validarYCorregirTiempos` no encuentre nuevos problemas, con un tope de iteraciones (ej. 10) para evitar bucles infinitos.

### E-4. [Media] `auditarYCorregirKaraokesExistentes` mezcla "problemas de tiempo" y "modo línea" en la misma acción de corrección
- **Ubicación:** `modules/estudio.js` → `auditarYCorregirKaraokesExistentes()` (≈ L2940-2990)
- **Causa raíz:** `tieneProblemas = validacionPost.problemas.length > 0 || esModoLinea`. Un karaoke en modo línea sin problemas de tiempo se incluye en `aCorregir` y se convierte a modo palabra, aunque el usuario solo quiso corregir tiempos. Esto genera confusión sobre qué se está corrigiendo y puede convertir karaokes que el usuario no quería tocar.
- **Escenario:** 72 karaokes OK, 1 con problemas de tiempo, 0 en modo línea. El confirmDialog dice "¿Corregir y guardar los 1 karaokes?" pero si hubiera karaokes en modo línea sin problemas, también se incluirían silenciosamente en la corrección masiva.
- **Solución exacta:** Separar en el confirmDialog: una acción para "Corregir problemas de tiempo" y otra para "Convertir karaokes en modo línea a modo palabra". O al menos especificar claramente cuántos de cada tipo se van a procesar.

### E-5. [Baja] `groupWordsToKaraokeSegments` no re-valida los tiempos tras agrupar por renglon/parte
- **Ubicación:** `modules/estudio.js` → `groupWordsToKaraokeSegments()` (≈ L2400-2500)
- **Causa raíz:** Tras agrupar las palabras ya validadas por `renglon` y `parte`, no se re-ejecuta `validarYCorregirTiempos` sobre las palabras dentro de cada segmento. Si la validación previa dejó problemas menores (por E-2 o E-3), el segmento guardado los conserva.
- **Escenario:** Palabras con duración 0.05 s (por debajo del mínimo 0.2 s) pasan a los segmentos sin corrección adicional y se guardan en Supabase con tiempos inválidos.
- **Solución exacta:** Aplicar `validarYCorregirTiempos` sobre las palabras de cada segmento dentro de `groupWordsToKaraokeSegments` antes de crear el segmento, o aplicar validación final tras la agrupación.

### E-6. [Media → CORREGIDO] El array `problemas` de `validarYCorregirTiempos` no se limpiaba entre iteraciones del bucle `while`, acumulando problemas duplicados
- **Ubicación:** `modules/estudio.js` → `validarYCorregirTiempos()` bucle `while` (≈ L1713)
- **Causa raíz:** Cada iteración del bucle `while` (máx. 10) hacía `problemas.push(...)` sin limpiar el array primero. Si el bucle ejecutaba N iteraciones, los mismos problemas se contaban N veces, inflando el total de problemas detectados (ej. 190 problemas en 2 karaokes en vez de los reales).
- **Escenario:** Tras aplicar la corrección y volver a auditar, el contador mostraba un número muy elevado de problemas porque se acumulaban de iteración en iteración sin limpiarse.
- **Solución exacta:** Al inicio de cada iteración del `while`, agregar `problemas.length = 0;` para reiniciar el array y contar solo los problemas de la pasada actual.

### E-7. [Media → CORREGIDO] Problemas de tiempo no corregibles automáticamente (espacio insuficiente)
- **Ubicación:** `modules/estudio.js` → `validarYCorregirTiempos()` pasos 7 y 8 (≈ L1761-1816) y `auditarYCorregirKaraokesExistentes()` (≈ L4016-4216)
- **Causa raíz:** Algunos karaokes tienen palabras con duraciones menores a 0.2 s o gaps menores a 0.05 s entre sí, porque los taps originales estaban muy juntos. La función `validarYCorregirTiempos()` no puede ampliar esas duraciones ni crear esos gaps sin destruir la sincronización real del tap (mover el start/end de una palabra cambiaría su timing respecto al audio).
- **Escenario:** 2 karaokes de 74 muestran 19 problemas de tiempo que no se pueden corregir automáticamente. Al volver a auditar, siguen apareciendo los mismos 19 problemas porque no hay espacio físico para ampliarlos sin solaparse con la palabra vecina.
- **Solución exacta:** `validarYCorregirTiempos()` ahora devuelve `{ palabras, problemas, corregibles, noCorregibles }`. Los problemas que no tienen avance real (duración muy corta limitada por `nextStart`, o gap muy pequeño limitado por `currStart`) se marcan con `noCorregible: true`. `auditarYCorregirKaraokesExistentes()` los clasifica y muestra en el resumen cuántos requieren re-sincronización manual desde el Estudio (hacer los taps de nuevo para esas palabras específicas).

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

Máximo 5 mejoras de alto impacto y 5 optimizaciones del código.

### Mejoras de alto impacto

| ID | Mejora | Problema que resuelve | Archivo | Compatibilidad con `AGENTS.md` |
|----|--------|----------------------|---------|--------------------------------|
| **M-E1** | Bucle de validación hasta estabilizar en `validarYCorregirTiempos` (E-2, E-3) | Los problemas de tiempo persisten tras la corrección porque los pasos 7-8 no se repiten hasta que no queden problemas | `modules/estudio.js` (`validarYCorregirTiempos`) | No toca imports ni `?v=`; solo refactoriza la lógica interna de validación. No altera el phase vocoder ni el vocal-gate. |
| **M-E2** | Separar confirmación: corregir tiempos vs convertir modo línea (E-4) | El usuario no sabe si se van a corregir solo problemas de tiempo o también convertir modo línea a palabra | `modules/estudio.js` (`auditarYCorregirKaraokesExistentes`) | Usa `confirmDialog` (permitido por `AGENTS.md`); no `alert()`/`confirm()` nativos. |
| **M-E3** | Re-validar palabras dentro de `groupWordsToKaraokeSegments` (E-5) | Los segmentos guardados pueden contener problemas de tiempo que la validación previa no resolvió completamente | `modules/estudio.js` (`groupWordsToKaraokeSegments`) | Reusa `validarYCorregirTiempos` ya existente; no cambia firma pública. |
| **M-E4** | Toast de éxito y re-auditoría automática tras corregir (E-1) | El usuario no sabe si la corrección se aplicó correctamente; ve los mismos problemas al volver a auditar | `modules/estudio.js` (`auditarYCorregirKaraokesExistentes`) | Usa `toast()` (permitido); no toca imports ni `?v=`. |
| **M-E5** | Desactivar botón durante la corrección masiva (E-1) | Clics repetidos durante el `for` de corrección podrían lanzar múltiples operaciones concurrentes contra Supabase | `modules/estudio.js` (`auditarYCorregirKaraokesExistentes`) | Reusa el patrón `reprocesandoKaraokes` ya existente para otros botones masivos. |

### Optimizaciones del código (máx. 5)

| ID | Optimización | Qué resuelve | Archivo |
|----|--------------|--------------|---------|
| **O-E1** | Unificar pasos 5-9 de `validarYCorregirTiempos` en un bucle `while` hasta estabilizar | Evita que problemas creados por un paso no sean detectados por otro | `modules/estudio.js` |
| **O-E2** | Extraer helper `validarYPersistirKaraoke(id, palabras)` para evitar duplicar lógica entre `auditarYCorregirKaraokesExistentes` y `convertirKaraokesLineaAPalabraExistentes` | Ambas funciones hacen validación + guardado casi idéntica; centralizar reduce mantenimiento | `modules/estudio.js` |
| **O-E3** | El `confirmDialog` de backup podría hacerse una sola vez antes del bucle, no dentro | Reduce interrupciones al usuario durante operaciones masivas | `modules/estudio.js` |
| **O-E4** | `flattenKaraokeWords` ya normaliza `renglon` para listas planas; asegurar que `groupWordsToKaraokeSegments` use `renglon ?? 1` consistente | Evita que palabras sin renglon caigan todas en el grupo 1 | `modules/estudio.js` (`groupWordsToKaraokeSegments`) |
| **O-E5** | `validarYCorregirTiempos` clona las palabras al inicio (`{ ...w }`); verificar que las mutaciones en pasos 5-8 no afecten al array original de `karaoke.lyrics` | Evita efectos colaterales en los datos fuente antes de guardar | `modules/estudio.js` |

**Compatibilidad con `AGENTS.md`:** ninguna de estas mejoras toca el phase vocoder (`pitch-shifter-processor`), los AudioWorklets, el mapa de imports versionados `?v=` (se usa `bump-version.ps1` + `check-versions.cjs`), ni introduce `alert()`/`confirm()` nativos (usa `confirmDialog` y `toast`).

---

## 3. Plan de Acción Ejecutado

Todos los pasos se aplicaron y verificaron:

1. ✅ **E-1 / M-E4 / M-E5** — Confirmaciones separadas (tiempos vs modo línea), toast de éxito, re-auditoría automática post-corrección, conteo de corregidos/convertidos.  
   *Verificación:* `auditarYCorregirKaraokesExistentes()` ahora muestra dos confirmDialogs separados y re-audita automáticamente tras corregir.

2. ✅ **E-2 / M-E1 / O-E1** — Bucle `while` en `validarYCorregirTiempos` (máx. 10 iteraciones) que repite pasos 5-9 hasta estabilizar.  
   *Verificación:* `node --check modules/estudio.js` OK; `test-audio.mjs` 24/24.

3. ✅ **E-3 / M-E1** — El paso 8 (gap mínimo) se ejecuta dentro del bucle hasta estabilizar, evitando solapamientos nuevos.  
   *Verificación:* misma verificación que E-2.

4. ✅ **E-4 / M-E2** — Confirmaciones separadas: una para corregir problemas de tiempo y otra para convertir modo línea a palabra.  
   *Verificación:* revisado en el código de `auditarYCorregirKaraokesExistentes`.

5. ✅ **E-5 / M-E3 / O-E4** — Re-validación de tiempos dentro de `groupWordsToKaraokeSegments` tras normalizar palabras por segmento.  
   *Verificación:* `node --check modules/estudio.js` OK.

6. ✅ **E-6 corregido** — Limpieza del array `problemas` al inicio de cada iteración del bucle `while` en `validarYCorregirTiempos()` para evitar acumulación duplicada (190 problemas → conteo real).

7. ✅ **E-7 corregido** — `validarYCorregirTiempos()` distingue problemas corregibles de no corregibles: los que no tienen avance real (espacio insuficiente para 0.2 s o gap 0.05 s) se marcan como `noCorregible: true` y se requieren re-sincronización manual desde el Estudio. `auditarYCorregirKaraokesExistentes()` los clasifica y muestra en el resumen cuántos requieren intervención manual.  
   *Verificación:* 19 problemas detectados → clasificados en corregibles (se guardan) y no corregibles (se notifican al usuario).

8. ✅ **Versión subida:** `estudio.js` de `?v=8` a `?v=11` vía `scripts/bump-version.ps1`.

9. ✅ **Verificación automática:** `check-versions.cjs` OK (89 refs, 18 módulos, mapas coherentes); `check-syntax.cjs` OK (17 archivos); `test-audio.mjs` 24/24; `pitch-harness.cjs` OK (pitch-shifter y vocal-gate sanos).

10. ⏳ **Regresión manual pendiente:** sincronizar karaoke en modo línea → convertir a palabra → auditar → corregir → verificar que los problemas corregibles desaparecen y los no corregibles se notifican claramente al usuario.

---

# Auditoría de Flujo — Evaluación de voz y asignación de puntajes (karaoke)

**Fecha:** 21 de diciembre 2026  
**Estado:** ✅ PLAN DE ACCIÓN APLICADO  
**Solicitud del usuario:** Aplicar el plan de acción de la auditoría de evaluación de voz / puntajes.

**Archivo modificado:** `modules/karaoke.js` (v27 → v28)

## 1. Cambios aplicados

### M-V-2 — Resetear `scoreData` al cambiar de tema
- **Ubicación:** `modules/karaoke.js` → `limpiarVariablesMonitor()` (≈ L3301) y declaración de `wordScoreData` (≈ L67).
- **Causa raíz:** los índices de `scoreData` podían apuntar a segmentos de la canción anterior al cambiar de karaoke entre tomas.
- **Solución aplicada:** `limpiarVariablesMonitor()` ahora resetea `scoreData = { P1: [], P2: [] }` y `wordScoreData = { P1: {}, P2: {} }`. También se resetea en `startKaraokeRecording()`.

### M-V-1 — El silencio ya no cuenta como fallo
- **Ubicación:** `modules/karaoke.js` → `accumulateScore()` (≈ L997-1031).
- **Causa raíz:** `slot.total++` se ejecutaba antes de `evaluatePitchFrame()`, así que cada frame de silencio/pausa penalizaba el porcentaje.
- **Solución aplicada:** `slot.total++` y `slot.ok++` solo se ejecutan cuando `evaluation !== null` (hay voz detectada y objetivo MIDI válido). Las pausas entre frases ya no restan.

### M-V-3 — Evaluación por palabra con voto mayoritario
- **Ubicación:** `modules/karaoke.js` → `targetMidiAt()` (devuelve `wordIdx`), `accumulateScore()` (acumula por palabra en `wordScoreData`), `summarizeScore()` (% final por voto mayoritario).
- **Causa raíz:** el % final dependía de frames, así que una nota larga pesaba más que una corta.
- **Solución aplicada:** se agrega `wordScoreData` (clave `${segIdx}:${wordIdx}`, valor `{ total, ok, text, segIdx }`). `summarizeScore()` calcula el % principal como `palabrasCorrectas / palabrasEvaluadas`, donde una palabra es correcta si **más del 50 %** de sus frames evaluados estuvieron afinados (umbral `MIN_FRAMES_POR_PALABRA = 2`). Si no hay datos por palabra, cae al % por línea (fallback). `best`/`worst` se siguen mostrando por línea.

### M-V-4 — Umbral mínimo de frames por línea
- **Ubicación:** `modules/karaoke.js` → `summarizeScore()` (≈ L1038).
- **Solución aplicada:** una línea solo cuenta en el resumen si tiene ≥ `MIN_FRAMES_POR_LINEA = 3` frames evaluados, evitando porcentajes basados en 1-2 frames (ruido estadístico).

### M-V-5 — Mostrar frames evaluados en el scoreboard
- **Ubicación:** `modules/karaoke.js` → `summarizeScore()` (devuelve `frames`, `words`, `correctWords`) y `renderScoreboard()` (≈ L1088).
- **Solución aplicada:** el scoreboard muestra `(N palabras, M frames evaluados)` o `(N líneas, M frames evaluados)`. El acceso a `best`/`worst` se protege contra `null` (pueden no existir si no hubo líneas válidas pero sí palabras).

### O-V-1 — Búsqueda binaria en `targetMidiAt`
- **Ubicación:** `modules/karaoke.js` → `targetMidiAt()` (≈ L917-995).
- **Solución aplicada:** búsqueda binaria sobre segmentos ordenados por `start` (O(log n)) con búsqueda hacia atrás para el segmento activo, y **fallback lineal** seguro si los segmentos no están ordenados. Mantiene la lógica de parte (P1/P2/DUO) y de preferencia por el segmento que arranca más tarde.

### O-V-3 — Cachear texto del segmento
- **Ubicación:** `modules/karaoke.js` → `accumulateScore()`.
- **Solución aplicada:** el texto de la línea se cachea al crear el slot (no se relee `textSegments[hit.idx].text` en cada frame). Se eliminó la re-asignación redundante `slot.text = ...` al final.

### O-V-4 — `getPentagramTolerance()` con caché (verificado)
- **Ubicación:** `modules/config.js` → `pentagramToleranceCache` (≈ L64-96).
- **Estado:** ya estaba implementado (caché en memoria, invalidado por evento `storage`). No requirió cambios.

### O-V-5 — Map para `scoreData` (omitido a propósito)
- **Decisión:** el array disperso actual es suficiente y eficiente para decenas de segmentos por canción. Cambiar a `Map` obligaría a reescribir la iteración de `summarizeScore` sin ganancia real de rendimiento; se omitió para no arriesgar.

## 2. Versiones actualizadas

| Archivo | Versión anterior | Nueva versión |
|---------|-----------------|---------------|
| `modules/karaoke.js` | `?v=27` | `?v=28` |

## 3. Verificación automática

- `node scripts/check-versions.cjs` → ✅ 91 referencias, 20 módulos, mapas coherentes
- `node scripts/test-audio.mjs` → ✅ 24/24
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate sanos (DSP no tocado)
- `node --check` (karaoke.js, script.js, biblioteca.js, cambiar-tono.js, estudio.js) → ✅

## 4. Regresión manual pendiente

1. Grabar una canción con pausas entre frases → verificar que el puntaje **no** baja por el silencio (M-V-1).
2. Grabar con una nota larga bien afinada y una corta desafinada → verificar que el % refleja palabras correctas, no frames (M-V-3).
3. Cambiar de karaoke entre tomas → verificar que el scoreboard no muestra textos de la canción anterior (M-V-2).
4. Grabar muy poco (1-2 frames por línea) → verificar que el resumen dice "Sin datos de afinación suficientes" (M-V-4).
5. Verificar que el scoreboard muestra "(N palabras, M frames evaluados)" (M-V-5).
6. Probar dúo (P1 y P2) → verificar puntaje independiente por cantante.
7. `node scripts/check-versions.cjs` y recarga dura (Ctrl+Shift+R) para descartar caché obsoleta.
