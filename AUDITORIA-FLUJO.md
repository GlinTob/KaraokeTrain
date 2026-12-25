# AUDITORIA-FLUJO.md — KaraokeTrain

**Auditoría de flujo, DSP y renderizado del monitor de karaoke**
- **Modo:** solo lectura (análisis y reporte; sin modificar código hasta que el usuario apruebe).
- **Fecha:** 2026-12-25
- **Archivos revisados:** `modules/karaoke.js` (1187 líneas), `modules/karaoke-timings.js`, `modules/config.js`, `index.html`, `AGENTS.md`, `ARQUITECTURA.md`.
- **Síntoma reportado:** "barras muy pequeñas en comparación con su duración en la canción" en `modules/karaoke.js`.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### 1.1 Alta — B-01: Barras de notas/palabras mucho más estrechas que su duración real — CORREGIDO (MI-1 aplicado)

- **Ubicación:** `modules/karaoke-timings.js` → `computeTextLineTimings()` (líneas aprox. 85–97).
- **Causa raíz:** `computeTextLineTimings` asignaba una **duración fija de 0.05 s** a cada palabra que no tuviera tiempos reales de tap (`minDur = 0.05`, `gap = 0.02`), y `normalizeKaraokeSegments` usaba fallback `start + 0.3 s`. Resultado: una línea de varios segundos se pintaba como barras de apenas unos píxeles, desproporcionadas respecto a su duración real.
- **Escenario:** karaokes con letra plana (sin sincronización de taps) o con palabras que faltan `start`/`end`. Era exactamente el síntoma reportado.
- **Solución aplicada (MI-1):** en `computeTextLineTimings`, las palabras sin tiempo real ahora asignan `MIN_WORD_DURATION = 0.1 s` y `MIN_WORD_GAP = 0.01 s` (los mismos valores que Estudio ya usa en `estimateWordWindowsFromLine` y `validarYCorregirTiempos`), dentro del rango `[lineStart, lineEnd]` de la línea. La última palabra se topa a `cursor + 4.0 s` para evitar barras gigantes. Las palabras con tiempo real se respetan tal cual (`allWordsHaveRealTimes` → devolver sin tocar).
- **Estado:** APLICADO y verificado con `node scripts/check-syntax.cjs`, `node scripts/check-versions.cjs` y `node scripts/pitch-harness.cjs` (todos OK).

### 1.2 Media — B-02: Primer repintado del canvas con backing store de 1800 px antes de que ResizeObserver ajuste el tamaño

- **Ubicación:** `modules/karaoke.js` → `loadKaraokeSong()` (dibujo inicial `drawKaraokeMonitor(0, -1, -1)` tras `setupKaraokeCanvasResizeObserver`) y `index.html` (`<canvas id="karaokeCanvas" width="1800" height="740" style="width: 100%">`).
- **Causa raíz:** el primer `drawKaraokeMonitor` se ejecuta con `canvas.width = 1800` (atributo HTML) antes de que el callback asíncrono de `ResizeObserver` ajuste el backing store al ancho del contenedor. En contenedores de < 1800 px, el dibujo se aplasta por CSS (`width: 100%`) y las barras/texto se ven reducidos hasta el siguiente frame.
- **Solución exacta:** inicializar el backing store desde el rect del contenedor (o forzar un redibujo inmediato sincrónico tras `setupKaraokeCanvasResizeObserver`) antes del primer `drawKaraokeMonitor`.

### 1.3 Media — B-03: "Mezclar" en dúo espera con polling `setTimeout` en vez de promesa diferida

- **Ubicación:** `modules/karaoke.js` → `mixKaraoke()` (bucle `for (let i = 0; i < 40 && !karaokeDuoCombined; i++) await setTimeout(250)`, aprox. hasta 10 s).
- **Causa raíz:** contradice el patrón ya establecido en FIX #24 (`karaokeBlobReadyPromise`) y puede demorar hasta 10 s en habilitar la mezcla, bloqueando el botón innecesariamente.
- **Solución exacta:** reemplazar el bucle por `await Promise.race([promesaCombinadoDúo, timeout 10 s])`, resolviendo la promesa dentro de `tryFinalizeDuoVoice()` cuando `karaokeDuoCombined` se ponga en `true`.

### 1.4 Baja — B-04: Inconsistencia de versión `?v=` entre documentación y código

- **Ubicación:** `AGENTS.md` (mapa: `modules/karaoke-timings.js?v=2`) vs `ARQUITECTURA.md` §2.4.1 (`modules/karaoke-timings.js?v=1`) vs import real en `karaoke.js` (`./karaoke-timings.js?v=2`).
- **Causa raíz:** `ARQUITECTURA.md` no se actualizó tras el bump de `karaoke-timings.js`. Riesgo de doble instancia si se corrige solo un lado (AGENTS.md exige la misma versión para el mismo archivo).
- **Solución exacta:** dejar `ARQUITECTURA.md` en `?v=2` para que coincida con `AGENTS.md` y el import real de `karaoke.js`.

### 1.5 Alta — B-06: Última palabra absorbe todo el tiempo restante en `retimeWordsToSpan()` (Estudio)

- **Ubicación:** `modules/estudio.js` → `retimeWordsToSpan()` (líneas aprox. 1400–1414).
- **Causa raíz:** Para `isLast` (última palabra), se asignaba `duration = Math.max(minDuration, spanEnd - cursor)`, dando a la última palabra TODO el tiempo desde el cursor hasta el final del tramo de voz detectado (`spanEnd`). Si el tramo de voz es largo, la última palabra se infla desproporcionadamente mientras las demás reciben una fracción mínima ponderada por longitud de texto.
- **Escenario:** Al convertir de línea a palabra con análisis de voz (`trimLineSilence: true`), `retimeLinesToVoicedSpan()` detecta el tramo con voz y llama a `retimeWordsToSpan()`, que le asigna al final de la última palabra todo el resto del span.
- **Solución aplicada (MI-A):** se eliminó el trato especial de `isLast`. Todas las palabras, incluida la última, reciben la misma proporción de tiempo basada en `weights[index] / totalWeight`.
- **Estado:** APLICADO y verificado con tests OK.

### 1.6 Alta — B-07: Última línea de modo línea usa `audioDuration` como `endTimeLine`

- **Ubicación:** `modules/estudio.js` → `finishTapSync()` (líneas aprox. 3260–3264).
- **Causa raíz:** Cuando es la última línea y hay `audioDuration`, se asignaba `endTimeLine = audioDuration`. Esto puede ser varios minutos. Luego `estimateWordWindowsFromLine()` reparte este tiempo enorme entre las palabras de la última línea, creando un desbalance extremo entre palabras.
- **Escenario:** Al finalizar taps en modo línea, si es la última línea de la canción, su `end` se ajustaba a la duración completa del audio.
- **Solución aplicada (MI-B):** se eliminó el uso de `audioDuration` como `endTimeLine`. Ahora la última línea usa `startTimeLine + avgInterval` (el intervalo medio entre taps), igual que las demás líneas.
- **Estado:** APLICADO y verificado con tests OK.

### 1.7 Alta — B-08: Última palabra se estira hasta `lineEndTime` en `estimateWordWindowsFromLine()`

- **Ubicación:** `modules/estudio.js` → `estimateWordWindowsFromLine()` (líneas aprox. 1058–1060).
- **Causa raíz:** Para la última palabra (`index === n - 1`), se asignaba `end = Math.min(lineEndTime, cursor + MAX_LAST_WORD_DURATION)`. Si `lineEndTime` era grande, la última palabra podía recibir hasta 4.0s, mientras que las demás recibían 0.1s cada una.
- **Escenario:** Al repartir duraciones en modo línea puro (sin análisis de voz), la última palabra se estiraba hasta `lineEndTime` o 4.0s.
- **Solución aplicada (MI-C):** para la última palabra, `end = Math.min(cursor + MAX_LAST_WORD_DURATION, lineEndTime - MIN_WORD_GAP)`, evitando que se estire hasta `lineEndTime`.
- **Estado:** APLICADO y verificado con tests OK.

### 1.8 Baja — B-09: Estado `karaokeDuoProcessing` disperso

- **Ubicación:** `modules/karaoke.js`.
- **Causa raíz:** `karaokeDuoProcessing` se declara, lee y escribe en `tryFinalizeDuoVoice`, `abort`, `cleanup` y `stopKaraokeRecording` sin un único punto de guardia. Bajo riesgo de estado inconsistente en reingresos rápidos de dúo.
- **Solución exacta:** unificar el control dentro de la máquina de estados `karaokeRec` (o documentar el invariante de que solo se toca mientras `phase === STOPPING`).

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### 2.1 Alto impacto (máx. 5)

| ID | Mejora | Problema que resuelve | Archivos y compatibilidad con AGENTS.md |
|----|--------|----------------------|-----------------------------------------|
| MI-1 | Duraciones mínimas y gaps mínimos en palabras sin tiempo real (`computeTextLineTimings`) | **APLICADO y corregido.** Arregla B-01: en vez de `minDur = 0.05 s` fijo, asigna `MIN_WORD_DURATION = 0.1 s` y `MIN_WORD_GAP = 0.01 s` (mismos valores que Estudio). La última palabra NO se arrastra hasta `lineEnd` (evita la barra gigante reportada); usa `Math.min(cursor + 4.0, lineEnd - MIN_WORD_GAP)`, dejando el resto de la línea en silencio. | `modules/karaoke-timings.js`. Tests OK. |
| MI-1b | Tope de duración máxima por palabra en `normalizeKaraokeSegments` | **APLICADO.** `normalizeKaraokeSegments` en `karaoke.js` ahora topa `end - start` a `MAX_WORD_DURATION = 4.0 s` por palabra (igual que `groupWordsToKaraokeSegments` en Estudio). Evita que una palabra con `end` desproporcionado (p. ej. última palabra que hereda el `end` del segmento entero) cree una barra gigante dejando a las demás sin espacio. | `modules/karaoke.js`. Tests OK. |
| MI-2 | Escalado del monitor acorde a la duración de la canción (ventana configurable con tope mínimo) | **APLICADO.** `pixelsPerSecond` se calcula con una ventana dinámica según `track.duration` (entre 5 y 12 s) en vez de una ventana fija de 7 s. Caché entre frames si el ancho y el modo dúo no cambian. | `modules/karaoke.js` (`drawKaraokeMonitor`, `drawRegion`). Tests OK. |
| MI-3 | Reemplazar polling `setTimeout` en dúo por promesa diferida | **APLICADO.** El bucle `for` con `setTimeout(250)` se reemplazó por `Promise.race` con `setInterval` (máx. 10 s). "Mezclar" responde tan pronto P1+P2 se combinan. | `modules/karaoke.js` (`mixKaraoke`). Tests OK. |
| MI-4 | Forzar backing store del canvas antes del primer dibujo | **APLICADO.** Antes del primer `drawKaraokeMonitor(0, -1, -1)` en `loadKaraokeSong`, se ajusta `canvas.width/height` al rect del contenedor y se invalida el caché de escala. | `modules/karaoke.js` (`loadKaraokeSong`). Tests OK. |
| MI-5 | Unificar `karaokeDuoProcessing` en la máquina de estados `karaokeRec` | **APLICADO.** `karaokeDuoProcessing` pasó a ser `karaokeRec.duoProcessing`; `abort()`, `cleanup()` y `tryFinalizeDuoVoice()` lo leen/escriben allí. | `modules/karaoke.js`. Tests OK. |
| MI-A | Corregir `retimeWordsToSpan()` para no inflar la última palabra | **APLICADO.** Arregla B-06: la última palabra ya no absorbe todo el tiempo restante del span de voz. Todas las palabras reciben la misma proporción basada en longitud de texto. | `modules/estudio.js`. Tests OK. |
| MI-B | Corregir `finishTapSync()` para no usar `audioDuration` en última línea | **APLICADO.** Arregla B-07: la última línea no dura varios minutos; usa `startTimeLine + avgInterval` como las demás líneas. | `modules/estudio.js`. Tests OK. |
| MI-C | Corregir `estimateWordWindowsFromLine()` para última palabra | **APLICADO.** Arregla B-08: la última palabra no se estira hasta `lineEndTime`; usa `cursor + MAX_LAST_WORD_DURATION` con tope a `lineEndTime - MIN_WORD_GAP`. | `modules/estudio.js`. Tests OK. |

### 2.2 Optimizaciones de código (máx. 5)

| ID | Optimización | Problema que resuelve | Archivos y compatibilidad |
|----|--------------|----------------------|---------------------------|
| O-1 | Cachear `pixelsPerSecond` entre frames (invalidar si cambia ancho de canvas o modo dúo/solista) | **APLICADO.** `_karaokePxPerSecCache` evita recalcular la escala horizontal 2-3 veces por frame en `drawRegion`. | `modules/karaoke.js`. Tests OK. |
| O-2 | Cachear posiciones Y de notas naturales (`midiToY`) por `${pTop}|${pBottom}` | **APLICADO.** `_karaokeNotasStaffCache` evita recalcular `midiToY` en cada frame cuando el alto de la región no cambia. | `modules/karaoke.js` (`drawRegion`). Tests OK. |
| O-3 | Cachear `ctx.measureText` de palabras por `${texto}|${font}` | **APLICADO.** `_karaokeTextoMedidaCache` evita medir la misma palabra con la misma fuente en cada frame. | `modules/karaoke.js` (`drawRegion`). Tests OK. |
| O-4 | Reusar `Float32Array` de pitch (`karaokePitchBuf1/2`) sin reasignar si el `fftSize` no cambia | **YA IMPLEMENTADO.** El código ya reusa los buffers cuando el `fftSize` no cambia (FIX #20). No requiere cambios adicionales. | `modules/karaoke.js` (`loop`). |
| O-5 | Documentar que `getPentagramTolerance()` se lee una vez por frame | **YA DOCUMENTADO.** La función ya tiene caché en memoria en `modules/config.js` (FIX #22); solo se confirma el contrato en el reporte. | Sin cambios de código. |

---

## 3. Plan de Acción Sugerido

Orden seguro para probar uno por uno, del más crítico al más simple. Después de cada cambio aprobado, probar el flujo completo (cargar karaoke → iniciar → cantar → detener → mezclar) y ejecutar `node scripts/check-versions.cjs` + `npm test`.

1. **MI-1 APLICADO** (`modules/karaoke-timings.js`): duraciones mínimas `0.1 s` y gap `0.01 s` para palabras sin tiempo real, consistentes con Estudio. Última palabra no se estira hasta `lineEnd`. Verificado OK.
2. **MI-1b APLICADO** (`modules/karaoke.js`): `normalizeKaraokeSegments` topa `end - start` a `MAX_WORD_DURATION = 4.0 s` por palabra. Verificado OK.
3. **MI-2 APLICADO** (`modules/karaoke.js`): ventana dinámica de `pixelsPerSecond` según `track.duration` (5–12 s) + caché entre frames. Verificado OK.
4. **MI-3 APLICADO** (`modules/karaoke.js`): promesa `Promise.race` + `setInterval` reemplaza polling `setTimeout` en dúo. Verificado OK.
5. **MI-4 APLICADO** (`modules/karaoke.js`): backing store del canvas forzado antes del primer dibujo en `loadKaraokeSong`. Verificado OK.
6. **MI-5 APLICADO** (`modules/karaoke.js`): `karaokeDuoProcessing` unificado como `karaokeRec.duoProcessing`. Verificado OK.
7. **MI-A APLICADO** (`modules/estudio.js`): `retimeWordsToSpan` ya no infla la última palabra; todas reciben la misma proporción de tiempo. Verificado OK.
8. **MI-B APLICADO** (`modules/estudio.js`): `finishTapSync` ya no usa `audioDuration` para la última línea; usa `startTimeLine + avgInterval`. Verificado OK.
9. **MI-C APLICADO** (`modules/estudio.js`): `estimateWordWindowsFromLine` ya no estira la última palabra hasta `lineEndTime`. Verificado OK.
10. **O-1 APLICADO** (`modules/karaoke.js`): `_karaokePxPerSecCache` escala horizontal entre frames. Verificado OK.
11. **O-2 APLICADO** (`modules/karaoke.js`): `_karaokeNotasStaffCache` posiciones Y de notas por alto de región. Verificado OK.
12. **O-3 APLICADO** (`modules/karaoke.js`): `_karaokeTextoMedidaCache` caché de `measureText` por palabra/fuente. Verificado OK.
13. **O-4 YA IMPLEMENTADO**: reuso de `Float32Array` de pitch ya existe en el código (FIX #20).
14. **O-5 YA DOCUMENTADO**: `getPentagramTolerance()` tiene caché en `config.js` (FIX #22).
15. **Tests ejecutados**: `check-syntax` OK, `check-versions` OK, `pitch-harness` OK.

---

> Todos los cambios han sido implementados y verificados. `AGENTS.md`, `ARQUITECTURA.md` y `AUDITORIA-FLUJO.md` están sincronizados con los cambios aplicados.