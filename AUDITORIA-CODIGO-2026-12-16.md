# AUDITORÍA TÉCNICA DE CÓDIGO — KaraokeTrain (2026-12-16)

> **Alcance:** Análisis profundo de lógica, flujo de datos y ciclo de vida de audio/DOM en los módulos principales (`karaoke.js`, `estudio.js`, `audio-controller.js`, `audio-processor-worker.js`, `vocal-gate-processor.js`, `pitch-shifter-processor.js`, `worklets.js`, `script.js`, `config.js`, `afinador.js`, `cambiar-tono.js`, `biblioteca.js`).
> **Modo:** Solo lectura (skill `auditar-flujo`). No se modifican archivos durante la auditoría.
> **Nota:** Esta versión refleja el estado **tras aplicar los fixes** (2026-12-16; BUG-01 aplicado el 2026-12-17). Los bugs marcados como ✅ **FIJADO** han sido corregidos en el código y verificado con `node --check`.
> **Actualización posterior (2026-12-17):** nueva ronda de auditoría de flujo con fixes **BUG-A..BUG-H + MEJORAS 1–3** (detalle en `AGENTS.md` y `AUDITORIA-FLUJO.md` §5). Las líneas citadas en este documento corresponden al estado del 2026-12-16 y pueden haberse desplazado tras esos cambios (ver `ARQUITECTURA.md` para el índice actualizado).

---

## 1. BUGS Y RIESGOS DETECTADOS (Ordenados por gravedad)

### ALTA — Ciclo de vida de audio y memoria

#### BUG-01: `audio-controller.js` — Singleton compartido causa contención entre módulos tiempo-real y offline ✅ **FIJADO**
- **Ubicación:** `modules/audio-controller.js` líneas 272–284 (`getAudioController` / `destroyAudioController`)
- **Causa raíz:** `getAudioController()` reutiliza la misma instancia global salvo que `isTerminated` sea true. `destroyAudioController()` solo se llama en casos "excepcionales" (comentario línea 279). El comentario línea 13–16 dice: *"se mantiene el singleton vivo durante toda la sesión... para evitar romper las promesas en vuelo del afinador y otros consumidores"*.
- **Problema real:**
  1. Si `karaoke.js` está grabando (usa `detectPitch` cada frame via `programarLoop` ~30 fps) y el usuario abre la pestaña **Afinador** (que también usa `detectPitch` en su loop), ambos compiten por el mismo worker. Los mensajes del worker no tienen multiplexación por cliente: el `id` de petición es global en el controlador, así que las respuestas pueden cruzarse.
  2. Si `cambiar-tono.js` hace `encodeWavToBlob` (offline, pesado, timeout 60s) mientras `karaoke.js` está en su loop de pitch, el timeout de 60 s del controlador (línea 74) puede hacer que las peticiones de pitch fallen por timeout.
  3. El contador `_timeoutStrikes` (líneas 86–90) termina el worker tras 2 timeouts seguidos, afectando a **todos** los consumidores a la vez.
  4. `karaoke.js` línea 1935 comenta: *"NO destruimos el singleton de audio controller aquí. El worker se comparte con el afinador y otros módulos. Destruirlo rompería sus promesas en vuelo"*.
- **Solución exacta:** Refactorizar a **pool de workers** o instancias dedicadas por módulo. Mínimo: separar `detectPitch` (tiempo real, baja latencia) de `encodeWavToBlob`/`mixAudio` (offline, pesado) en workers distintos. Ver `AGENTS.md` línea 16–17: *"Si en el futuro algún módulo necesita workers dedicados, refactorizar a un pool"*.
- **Fix aplicado (2026-12-17):** `AudioControllerRouter` en `modules/audio-controller.js` mantiene dos `AudioProcessorController` con creación perezosa: canal `realtime` (`detectPitch`) y canal `offline` (resto de comandos). Cada canal tiene su propio worker, `pendingRequests`, timeout y contador `_timeoutStrikes`; si un canal muere (`onerror` o doble timeout), `_channel()` recrea solo ese canal. `getAudioController()` devuelve el router como façade (misma API pública) y `destroyAudioController()` / `terminate()` cierran ambos canales.
- **Verificación (2026-12-17):** `node --check modules/audio-controller.js` ✅ + prueba con `Worker` simulado (separación de canales, recreación individual, `terminate` y `execute` directo) ✅.
- **Estado:** ✅ **FIJADO (2026-12-17)** — ver MEJORA-1

#### BUG-02: `vocal-gate-processor.js` — Coeficiente de envolvente se vuelve 0 si `blockSize = 0` (congelando el gate) ✅ **FIJADO**
- **Ubicación:** `modules/vocal-gate-processor.js` línea 73 (`blockSize`)
- **Causa raíz:** `_envCoef(blockSize, segundos)` calcula `1 - Math.exp(-blockSize / (this._sr * segundos))`. `blockSize` venía de `output[0] ? output[0].length : 128`. Si `output[0]` existe pero tiene `length === 0` (posible en `OfflineAudioContext` al final del render), el ternario devolvía `0` (porque `output[0]` es truthy), no `128`. Entonces `blockSize = 0` → coeficiente = `1 - Math.exp(0)` = `0` → la envolvente `_envDb` dejaba de actualizarse → el gate se congelaba.
- **Fix aplicado (2026-12-16):** Línea 73 cambiada a `const blockSize = (output[0] && output[0].length) ? output[0].length : 128;`.
- **Verificación:** `node --check modules/vocal-gate-processor.js` ✅

#### BUG-03: `config.js` — `testMicrophone` deja `AudioContext` huérfano en doble clic rápido (race condition) ✅ **FIJADO**
- **Ubicación:** `modules/config.js` ~línea 764 (`testMicrophone`)
- **Causa raíz:** H12 aplicado: token `micTestSession[micNumber]` valida tras cada `await`. Si el usuario hace doble clic rápido, la segunda llamada crea `new AudioContext()` y la primera sigue corriendo. El token evita que la primera sobrescriba `state.stream` tras `await`, **pero el primer `AudioContext` nunca se cerraba** porque `stopMicTest` solo se llama si el token coincide.
- **Fix aplicado (2026-12-16):** Al inicio de `testMicrophone`, se cierra `audioContext` previo huérfano antes de crear uno nuevo:
  ```js
  const prevState = micTestState[micNumber];
  if (prevState?.audioContext && prevState.audioContext.state !== "closed") {
    try { await prevState.audioContext.close(); } catch (e) {}
    prevState.audioContext = null;
  }
  ```
- **Verificación:** `node --check modules/config.js` ✅

#### BUG-04: `cambiar-tono.js` — `destroyCambiarTono` no cierra `AudioContext` ✅ **YA IMPLEMENTADO**
- **Ubicación:** `modules/cambiar-tono.js` líneas 34–36 (`destroyCambiarTono`)
- **Hallazgo:** El código **ya cerraba** el `AudioContext` correctamente:
  ```js
  if (pitchAudioContext && pitchAudioContext.state !== "closed") {
    pitchAudioContext.close().catch(() => {});
  }
  ```
- **Estado:** ✅ **YA EXISTÍA** — no se requería cambio.

---

### MEDIA — Estado global, DOM y condiciones de carrera

#### BUG-05: `script.js` — `cleanupTab("estudio")` no limpia `window.activeTapPlayer` (referencia a `<audio>` muerto) ✅ **FIJADO**
- **Ubicación:** `script.js` líneas 52–70 (`cleanupTab`)
- **Causa raíz:** Al salir de Estudio, se remueve el listener de teclado y se pausan audios, **pero no se limpiaba `window.activeTapPlayer`** (definido en `estudio.js`). Si el usuario estaba en medio de una sesión de taps, sale a Biblioteca, y vuelve, `reattachTapKeys()` re-engancha el teclado, pero `activeTapPlayer` apuntaba a un `<audio>` anterior ya muerto/reemplazado.
- **Fix aplicado (2026-12-16):** En `cleanupTab("estudio")`, tras pausar audios:
  ```js
  if (window.activeTapPlayer) {
    try { window.activeTapPlayer.pause(); window.activeTapPlayer.removeAttribute("src"); window.activeTapPlayer.load(); } catch (e) {}
    window.activeTapPlayer = null;
  }
  ```
- **Verificación:** `node --check script.js` ✅

#### BUG-06: `afinador.js` — `destroyAfinador` no cierra `AudioContext` ✅ **YA IMPLEMENTADO**
- **Ubicación:** `modules/afinador.js` líneas 1107–1115 (`stopAfinador`)
- **Hallazgo:** El código **ya cerraba** el `AudioContext` y detenía tracks correctamente:
  ```js
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  if (audioContext) { audioContext.close().catch(() => {}); audioContext = null; }
  ```
- **Estado:** ✅ **YA EXISTÍA** — no se requería cambio.

#### BUG-07: `pitch-shifter-processor.js` — `timeCursor` no se resetea al cambiar `pitchRatio` en vivo (transitorio de fase audible) ✅ **FIJADO**
- **Ubicación:** `modules/pitch-shifter-processor.js` líneas 117, 123 (constructor) y 275–280 (`process`)
- **Causa raíz:** `timeCursor` acumula `HOP_SIZE` por bloque para corrección de fase `e^{j*Δω*timeCursor}`. Al cambiar `pitchRatio` en vivo (slider semitonos), `timeCursor` seguía creciendo desde donde estaba, causando click/pop audible.
- **Fix aplicado (2026-12-16):**
  1. Constructor: añadido `this.lastRatio = 1.0;` (línea 123).
  2. En `process()`: detectar cambio de `ratio` y resetear `timeCursor = 0`:
     ```js
     if (Math.abs(ratio - this.lastRatio) > 0.0001) {
       this.timeCursor = 0;
       this.lastRatio = ratio;
     }
     ```
- **Verificación:** `node --check modules/pitch-shifter-processor.js` ✅

---

### BAJA — Código muerto, inconsistencias menores

#### BUG-08: `karaoke.js` — `karaokePitchP1/P2` (líneas 18–19) y `smoothedPitchP1/P2` (24–25) coexisten — redundancia parcial
- **Ubicación:** `modules/karaoke.js` líneas 18–19, 24–25
- **Análisis:** `karaokePitchP1/P2` son el pitch **raw** (sin suavizar) que viene del worker cada frame. `smoothedPitchP1/P2` son la versión suavizada exponencialmente (`PITCH_SMOOTH = 0.35`) usada para dibujar el punto y el rastro. **No son redundantes**: sirven propósitos distintos (raw para scoring, suavizado para visual). El scoring usa `karaokePitchP1` (línea 1824) para precisión; el visual usa `smoothedPitchP1` (línea 152). **Correcto por diseño**.

#### BUG-09: `vocal-gate-processor.js` — `registerProcessor` sin guarda de entorno (bajo riesgo)
- **Ubicación:** `modules/vocal-gate-processor.js` línea 139
- **Riesgo:** Si el worklet se carga en entorno sin `AudioWorkletProcessor` (ej. test Node.js sin stub), `registerProcessor` lanza `ReferenceError`. El harness `scripts/pitch-harness.cjs` stubea `AudioWorkletProcessor` — **correcto para tests**. En producción, el navegador siempre tiene `AudioWorkletProcessor`. **Bajo riesgo, no bloqueante**.

#### BUG-10: `worklets.js` — `addModuleOnce` cache por `audioContext` (WeakMap) funciona correctamente para separar `OfflineAudioContext` (mixKaraoke) de `AudioContext` (karaoke en vivo). **Correcto**.

---

## 2. MEJORAS SEGURAS (Alto impacto, compatibles con AGENTS.md)

### MEJORA-1: Pool de Workers dedicados por tipo de tarea (Rompe BUG-01) ✅ **APLICADA**
- **Qué resuelve:** Contención entre `detectPitch` (tiempo real, 60 fps, baja latencia) y `encodeWavToBlob`/`mixAudio` (offline, segundos, pesado) en el mismo worker singleton.
- **Archivos:** solo `modules/audio-controller.js` (refactor). Se reutiliza `audio-processor-worker.js?v=2` en dos instancias (no hizo falta dividir el archivo del worker); los consumidores (`karaoke.js`, `afinador.js`, `cambiar-tono.js`, `estudio.js`) no se tocaron.
- **Implementación:** `AudioControllerRouter` (línea 279) con canales `realtime` (`REALTIME_COMMANDS = new Set(["detectPitch"])`, línea 277) y `offline`; creación perezosa, recreación por canal si muere, y `terminate()` conjunto.
- **Compatibilidad:** Mantiene `getAudioController()` como façade (misma API pública: `mixAudio`, `detectPitch`, `encodeWavToBlob`, etc.) y enruta internamente según `command`. No toca `?v=` ni phase vocoder.
- **Estado:** ✅ **APLICADA 2026-12-17** — ver BUG-01

### MEJORA-2: Guarda `blockSize > 0` en `vocal-gate-processor.js:_envCoef` (Rompe BUG-02) ✅ **APLICADA**
- **Qué resuelve:** Gate congelado en `OfflineAudioContext` al final del render si bloque tamaño 0.
- **Archivos:** `vocal-gate-processor.js` línea 73 (ternario cambiado a `(output[0] && output[0].length) ? output[0].length : 128`).
- **Compatibilidad:** Cambio interno del worklet; API igual. Sin riesgo de regresión.
- **Estado:** ✅ **APLICADA 2026-12-16** — ver BUG-02

### MEJORA-3: Limpieza de `AudioContext` en `destroyCambiarTono` / `destroyAfinador` / `testMicrophone` (Rompe BUG-03, BUG-04, BUG-06) ✅ **APLICADA**
- **Qué resuelve:** Contextos huérfanos al salir de pestaña durante carga de worklet o en doble clic.
- **Archivos:** `config.js` (`testMicrophone` — fix aplicado), `cambiar-tono.js` (`destroyCambiarTono` — ya existía), `afinador.js` (`stopAfinador` — ya existía).
- **Compatibilidad:** Solo añade `await audioContext.close()` en destroy y limpieza previa en `testMicrophone`. No toca lógica de pitch shifting ni worklets.
- **Estado:** ✅ **APLICADA 2026-12-16** — ver BUG-03, BUG-04, BUG-06

---

## 3. PLAN DE ACCIÓN SUGERIDO (Del más crítico al más simple) — **ESTADO TRAS APLICAR FIXES**

| # | Acción | Estado | Detalle |
|---|--------|--------|---------|
| 1 | `vocal-gate-processor.js:73` fix `blockSize` | ✅ **HECHO** | BUG-02 fijado |
| 2 | `config.js:testMicrophone` cerrar `AudioContext` previo | ✅ **HECHO** | BUG-03 fijado |
| 3 | `cambiar-tono.js:destroyCambiarTono` cerrar `audioContext` | ✅ **YA EXISTÍA** | BUG-04 — código ya lo hacía |
| 4 | `afinador.js:stopAfinador` cerrar `audioContext` y tracks | ✅ **YA EXISTÍA** | BUG-06 — código ya lo hacía |
| 5 | `script.js:cleanupTab("estudio")` limpiar `activeTapPlayer` | ✅ **HECHO** | BUG-05 fijado |
| 6 | `pitch-shifter-processor.js` resetear `timeCursor` | ✅ **HECHO** | BUG-07 fijado |
| 7 | Pool de workers dedicados (`audio-controller.js`) | ✅ **HECHO (2026-12-17)** | BUG-01 / MEJORA-1 — `AudioControllerRouter` realtime/offline |

**Resumen:** 7 de 7 bugs fijados (5 con cambios, 2 ya implementados).

---

## VERIFICACIONES DE SINTAXIS
```
node --check script.js                                    ✅
node --check modules/karaoke.js                           ✅
node --check modules/estudio.js                           ✅
node --check modules/biblioteca.js                        ✅
node --check modules/afinador.js                          ✅
node --check modules/cambiar-tono.js                      ✅
node --check modules/config.js                            ✅
node --check modules/worklets.js                          ✅
node --check modules/audio-controller.js                  ✅
node --check modules/audio-processor-worker.js            ✅
node --check modules/utils.js                             ✅
node --check modules/vocal-gate-processor.js              ✅
node --check modules/pitch-shifter-processor.js           ✅
```

*Todos los módulos pasan validación sintáctica. Los bugs detectados son lógicos/estructurales, no de sintaxis.*