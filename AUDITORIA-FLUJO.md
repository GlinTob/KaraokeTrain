# Informe de Auditoría y Flujo de Datos (KaraokeTrain)

Este documento resume los hallazgos críticos, altos y medios detectados durante la auditoría profunda del sistema, así como la arquitectura del flujo de datos en tiempo real entre el motor de tap-sync y el renderizado en el teleprompter/canvas.

---

## 1. Resumen de Hallazgos y Correcciones Aplicadas

Durante el proceso de auditoría y refactorización guiada (~62 puntos clave cubriendo Críticos, Altos, Medios y Bajos):

1. **Estabilidad en Supabase y Operaciones Masivas (Críticos C1-C3):**
   - Se unificó el manejo de nombres de micrófonos (`micNumber`) y la sanitización de reintentos en Supabase.
   - Se introdujeron candados de reentrada (`finishTapEnCurso`, `applyLyricsEnCurso`) para prevenir condiciones de carrera (race conditions) en la persistencia de taps y corrección de letras.
   - Se blindaron los contextos de audio offline y los loops de sincronización con tokens de sesión (`finishTapSeq`, `karaokeLoadSeq`).

2. **Gestión de Memoria y Ciclo de Vida (Altos y Medios):**
   - **Limpieza de Eventos:** Se estandarizó el uso de `safeAdd` (respaldado por un `WeakMap` de `Set` de handlers en `utils.js`) para garantizar idempotencia y evitar fugas de memoria al reingresar a las pestañas.
   - **Limpieza de Audios y Listeners:** Se corrigieron los listeners acumulativos en elementos `<audio>` (`loadedmetadata` con `{once: true}` y limpieza explícita de referencias) y se aseguró el cierre ordenado de contextos Web Audio al cambiar de pestaña (`cleanupTab`).
   - **Caché y Rendimiento (O1-O5):** Se implementó caché por tipo en la biblioteca (`libraryByTypeCache`) para evitar consultas redundantes a Supabase en cada navegación, optimización de buffers Float32Array en el bucle de pitch para reducir la presión sobre el recolector de basura (GC), y protección contra valores no finitos (`NaN`/`Infinity`) en `normalizeAudio` y en el procesador DSP de cambio de tono al desplazar picos hacia la izquierda.

3. **Robustez DSP (Procesadores de Audio Worklet):**
   - El pitch-shifter y la puerta vocal (`vocal-gate-processor`) fueron verificados mediante test harnesses automatizados (`pitch-harness.cjs`, `test-audio.mjs`), confirmando el procesamiento estable tanto al subir como al bajar tonos (incluyendo la protección contra índices negativos y estados no finitos de ganancia).

---

## 2. Flujo de Datos: De los Taps al Teleprompter (Barras)

El flujo que transforma la marcación rítmica del usuario en una animación fluida en el canvas del teleprompter opera en tres fases principales:

```
[ Marcación Manual (Taps) ] 
       │
       ▼
 [ TapSyncManager ] (Gestión centralizada de timestamps y renglones)
       │
       ▼
 [ computeTextLineTimings ] (Interpolación y anclaje a tiempos reales)
       │
       ▼
 [ drawKaraokeMonitor / drawLyricsBar ] (Renderizado por canvas 60 FPS)
```

### Fase A: Captura de Taps (`TapSyncManager` / `estudio.js`)
- El usuario marca las palabras presionando la barra espaciadora o el botón de tap.
- `TapSyncManager` registra de forma atómica los timestamps (`performance.now()` o tiempo del reproductor de audio) asociados a cada sílaba/palabra activa, manteniendo el índice de avance actual protegido de condiciones de carrera con candados de reentrada.

### Fase B: Cálculo de Tiempos y Anclaje (`karaoke-timings.js`)
- La función central `computeTextLineTimings(segments, duration)` toma los segmentos de texto plano o transcripción y los tiempos capturados por los taps.
- **Anclaje de renglón:** Se recalculan los límites de tiempo de cada línea (`minReal` / `maxReal`) evitando que la interpolación desplace las palabras fuera del rango audible o uniforme del archivo de audio.

### Fase C: Renderizado en el Canvas (`karaoke.js`)
- En cada frame del ciclo de animación (`requestAnimationFrame` dentro de `drawKaraokeMonitor`), se evalúa el `currentTime` actual de la pista de audio.
- `drawLyricsBar()` calcula el progreso exacto de cada palabra (efecto "karaoke roll" de izquierda a derecha) interpolando la posición en función de los tiempos asignados en la Fase B, pintando directamente sobre el canvas con soporte para diferentes temas visuales y modos dúo sin consumir recursos DOM innecesarios.

---
*Informe generado automáticamente tras la aplicación completa del plan de auditoría de KaraokeTrain.*
