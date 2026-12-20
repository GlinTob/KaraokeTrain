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
