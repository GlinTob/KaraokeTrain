# AUDITORIA-FLUJO — Afinador Vocal (KaraokeTrain)

**Fecha:** 2026-12-22  
**Alcance:** flujo del afinador vocal y sus archivos relacionados.  
**Modo:** Cambios aplicados (se modificó `modules/afinador.js`).  
**Contexto revisado:** `modules/afinador.js`, `modules/audio-controller.js`, `modules/audio-processor-worker.js`, `modules/worklets.js`, `modules/config.js` (`getSelectedMicId`, `getMicGain`), `modules/utils.js` (`$`, `safeAdd`, `toast`), `index.html` (sección `#afinador`), `script.js` (enrutado: `destroyAfinador`, `initAfinadorUI`, `toggleRecording`).

---

## Flujo del afinador (resumen)

1. Usuario abre la pestaña Afinador → `script.js` importa `modules/afinador.js?v=2` y llama `initAfinadorUI()` (vincula selectores `targetNote`, `afinadorDifficulty`, `repeatGuideBtn` con `safeAdd`).
2. Usuario pulsa `recordBtn` → `script.js` llama `toggleRecording()`.
3. `toggleRecording()` → `startAfinador()`:
   - Crea `AudioContext` propio (`audioContext`).
   - Pide micrófono (`getUserMedia` con `getSelectedMicId(1)`, sin eco/NS/AGC).
   - Crea `MediaStreamSource` → `AnalyserNode` (fftSize 2048).
   - Arma `pitchBuffer` local y arranca `runPitchDetectionLoop(pitchBuffer, session)` tras 200 ms.
4. `runPitchDetectionLoop` (~30 Hz):
   - Lee `analyser.getFloatTimeDomainData(pitchBuffer)`.
   - Copia al pool de buffers (ahora aislado por sesión).
   - Aplica filtro paso-alto (`aplicarPasoAlto`, 80 Hz, con `hpfState` aislado por sesión).
   - Llama `audioController.detectPitch(frameBuffer, sampleRate)` → worker (`audio-processor-worker.js`, autocorrelación).
   - Puerta de sostenimiento (`PITCH_SUSTAIN`, ahora en función pura `evaluateSustain`) decide qué frecuencia mostrar.
   - Actualiza `AfinadorVisual` (canvas), `currentNoteDisplay`, `centsDisplay`, `guideText` (selectores cacheados).
5. `stopAfinador()` / `destroyAfinador()`: detiene tracks del micrófono, cierra `AudioContext`, cancela `pitchLoopTimeout`, destruye `AfinadorVisual`, cierra `sfxCtx`, y **ahora también cierra el `AudioControllerRouter` compartido** (`destroyAudioController`).

Sonidos guía: `playGuideTone` / `playCheckSound` usan un `AudioContext` separado (`sfxCtx`) con osciladores y nodos de ganancia, y ahora avisan con `toast()` si el contexto no se reanuda.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### Bug 1 — Alta: `getAudioController()` es un singleton compartido con Karaoke y no se limpiaba al salir del tab Afinador — CORREGIDO
- **Ubicación:** `modules/audio-controller.js` → `getAudioController()` (L406), `AudioControllerRouter` (L330); `modules/afinador.js` → `destroyAfinador()`.
- **Causa raíz:** El afinador usaba el router singleton compartido con Karaoke y `destroyAfinador()` no lo cerraba. Al salir del tab, el worker de `detectPitch`, el `AudioContext` y el micrófono quedaban vivos en segundo plano.
- **Qué se hizo:** `destroyAfinador()` ahora importa y llama a `destroyAudioController()` para cerrar el router y sus workers al salir del tab. Cuando Karaoke lo necesite, `getAudioController()` lo recrea.
- **Archivos:** `modules/afinador.js` (import + llamada en `destroyAfinador`).

### Bug 2 — Alta: Race condition en el pool de buffers `pitchFramePool` entre sesiones — CORREGIDO
- **Ubicación:** `modules/afinador.js` → `runPitchDetectionLoop()`, `startAfinador()`.
- **Causa raíz:** `pitchFramePool` era un array global de 4 `Float32Array` compartido por todas las sesiones. Al iniciar/detener rápido, un frame podía sobrescribir el slot que otro frame del worker aún estaba leyendo.
- **Qué se hizo:** El pool de buffers (`sessionPitchPool`), su índice (`sessionPitchPoolIndex`) y el estado del filtro paso-alto (`sessionHpfState`) se crean ahora **dentro de `startAfinador`** (aislados por sesión) y se pasan como parámetros a `runPitchDetectionLoop`.
- **Archivos:** `modules/afinador.js` (eliminación de globales, `aplicarPasoAlto` ahora recibe `hpfState`, `startAfinador` crea estado local, `runPitchDetectionLoop` acepta parámetros).

### Bug 3 — Media: `hpfState` del filtro paso-alto era global, no aislado por sesión — CORREGIDO
- **Ubicación:** `modules/afinador.js` → `aplicarPasoAlto()`, `startAfinador()`.
- **Causa raíz:** `hpfState` vivía a nivel de módulo. `resetHPF()` lo reiniciaba al arrancar, pero si un frame de la sesión anterior aún estaba siendo procesado cuando se reiniciaba, el estado se corrompía y el primer frame de la nueva sesión tenía artefactos.
- **Qué se hizo:** `hpfState` se crea ahora por sesión en `startAfinador` y se pasa como parámetro a `aplicarPasoAlto()`. Se eliminó `resetHPF()` global.
- **Archivos:** `modules/afinador.js`.

### Bug 4 — Media: El afinador no se pausaba al cambiar de pestaña — CORREGIDO
- **Ubicación:** `modules/afinador.js` → `runPitchDetectionLoop()` (condición de programación del siguiente frame).
- **Causa raíz:** A diferencia de Karaoke (P15), el afinador no verificaba `document.hidden`. El micrófono, el `AnalyserNode`, el worker y el canvas seguían activos en segundo plano.
- **Qué se hizo:** El `setTimeout` que reprograma el bucle ahora verifica `!(typeof document !== 'undefined' && document.hidden)` antes de programar el siguiente frame.
- **Archivos:** `modules/afinador.js`.

### Bug 5 — Media: Selectores DOM consultados en cada frame (~30 Hz) — CORREGIDO (optimización)
- **Ubicación:** `modules/afinador.js` → `runPitchDetectionLoop()`.
- **Causa raíz:** `$('currentNoteDisplay')`, `$('centsDisplay')`, `$('guideText')`, `$('targetNote')`, `$('afinadorDifficulty')` se llamaban en cada frame del bucle de pitch.
- **Qué se hizo:** Se añadió una caché de selectores DOM (`_elNoteDisplay`, `_elCentsDisplay`, `_elGuideText`, `_elTargetNote`, `_elDifficulty`) con función `_ensureAfinadorElements()` que se llama una vez al inicio del bucle.
- **Archivos:** `modules/afinador.js`.

### Bug 6 — Media: `AudioContext` de efectos (`sfxCtx`) suspendido por autoplay sin aviso al usuario — CORREGIDO
- **Ubicación:** `modules/afinador.js` → `playGuideTone()`, `playCheckSound()`.
- **Causa raíz:** Cuando el contexto de audio no se reanudaba (bloqueo de autoplay), solo se hacía `console.warn` y el tono no sonaba, sin mensaje al usuario.
- **Qué se hizo:** Ahora se muestra un `toast()` advirtiendo que el navegador bloqueó el audio y pidiendo al usuario hacer clic para habilitarlo.
- **Archivos:** `modules/afinador.js`.

### Bug 7 — Baja: Lógica de sostenimiento (`PITCH_SUSTAIN`) incrustada en el bucle — CORREGIDO (refactor)
- **Ubicación:** `modules/afinador.js` → `runPitchDetectionLoop()`.
- **Causa raíz:** La lógica de decidir qué pitch mostrar (ancla, hits, misses, tolerancia) estaba incrustada en el bucle, dificultando pruebas aisladas.
- **Qué se hizo:** Se extrajo a una función pura `evaluateSustain(sustain, result, PITCH_SUSTAIN)` que devuelve `displayFreq` y muta `sustain`. Puede probarse con Node sin AudioContext ni worker.
- **Archivos:** `modules/afinador.js`.

### Bug 8 — Baja: `resetHPF()` referenciado pero eliminado — CORREGIDO (limpieza)
- **Ubicación:** `modules/afinador.js` → `stopAfinador()`.
- **Causa raíz:** `stopAfinador()` seguía llamando a `resetHPF()` que ya no existía tras aislar `hpfState` por sesión.
- **Qué se hizo:** Se eliminó la llamada a `resetHPF()` de `stopAfinador()`.
- **Archivos:** `modules/afinador.js`.

---

## 2. Mejoras Seguras aplicadas

1. **Cierre del router de audio compartido al salir del tab Afinador** — evita micrófono/worker en segundo plano y competiciones con Karaoke.
2. **Aislamiento de `pitchFramePool` y `hpfState` por sesión** — elimina race conditions y artefactos de filtro.
3. **Pausa automática cuando la pestaña está oculta** — alinea con el comportamiento de Karaoke (P15 de AGENTS.md).
4. **Caché de selectores DOM** — reduce consultas al DOM en el bucle de pitch (~30 Hz).
5. **Extracción de `PITCH_SUSTAIN` a `evaluateSustain()`** — lógica testeable aislada.
6. **Aviso `toast()` cuando `AudioContext` de efectos no se reanuda** — mejor UX bajo bloqueo de autoplay.

---

## 3. Plan de Acción (completado)

Todos los cambios de la auditoría del afinador se han aplicado en `modules/afinador.js`:

1. ✅ Importar y llamar `destroyAudioController()` en `destroyAfinador()`.
2. ✅ Aislar `pitchFramePool` por sesión (pool + índice como parámetros del bucle).
3. ✅ Aislar `hpfState` por sesión (parámetro de `aplicarPasoAlto`).
4. ✅ Pausar el bucle cuando `document.hidden`.
5. ✅ Caché de selectores DOM en `_ensureAfinadorElements()`.
6. ✅ `toast()` en `playGuideTone()` y `playCheckSound()` cuando el contexto no se reanuda.
7. ✅ Extraer `PITCH_SUSTAIN` a `evaluateSustain()`.
8. ✅ Eliminar llamada huérfana a `resetHPF()` en `stopAfinador()`.

**Verificación de sintaxis:** `node --check modules/afinador.js` pasa (exit code 0).

---

## Evidencia (referencias)

- `modules/afinador.js` L1: `import { getAudioController, destroyAudioController } from './audio-controller.js?v=1';`
- `modules/afinador.js` L1096 aprox: `destroyAfinador()` llama a `destroyAudioController()`.
- `modules/afinador.js` L957-965 aprox: `sessionPitchPool`, `sessionPitchPoolIndex`, `sessionHpfState` creados por sesión.
- `modules/afinador.js` L1198 aprox: `runPitchDetectionLoop` acepta `pitchPool`, `pitchPoolIndex`, `hpfState`.
- `modules/afinador.js` L1222: `aplicarPasoAlto(frameBuffer, audioContext.sampleRate, HPF_CUTOFF_HZ, hpfState)`.
- `modules/afinador.js` L1334 aprox: `setTimeout` verifica `document.hidden` antes de reprogramar.
- `modules/afinador.js` L1161-1180 aprox: `_ensureAfinadorElements()` y uso de variables cacheadas.
- `modules/afinador.js` L132-135: `toast()` en `playGuideTone` cuando `ctx.state !== 'running'`.
- `modules/afinador.js` L173-176: `toast()` en `playCheckSound` cuando `ctx.state !== 'running'`.
- `modules/afinador.js` L1148-1184 aprox: `evaluateSustain()` función pura extraída.
- `modules/audio-controller.js` L413: `export function destroyAudioController()` existe.
