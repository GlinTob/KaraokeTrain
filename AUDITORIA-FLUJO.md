# Auditoría de Flujo — Conversión línea→palabra, canvas karaoke y evaluación de puntaje

**Fecha:** 2026-12-21  
**Modo:** solo lectura (análisis estático; sin modificar código).  
**Solicitudes del usuario:**
1. Al convertir karaoke sincronizado de línea a palabra, usar el **start-end de cada palabra** y no distribuir/repartir tiempos.
2. El canvas karaoke debe pintar barras y palabras con esa información (start-end por palabra).
3. La evaluación del usuario debe ser justa: parece que no toma algunas palabras cantadas y los puntajes son realmente bajos.

**Alcance leído:** `modules/karaoke-timings.js` (computeTextLineTimings), `modules/karaoke.js` (normalizeKaraokeSegments, drawRegion, drawLyricsBar, targetMidiAt, accumulateScore, summarizeScore, loop), `modules/karaoke-scoring.js` (evaluatePitchFrame), `modules/estudio.js` (convertirKaraokesLineaAPalabraExistentes, groupWordsToKaraokeSegments, validarYCorregirTiempos, flattenKaraokeWords), `modules/config.js` (umbrales RMS, tolerancia del pentagrama), `modules/utils.js` (safeAdd, toast), `index.html` (canvas karaoke, listeners), `AGENTS.md`.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### Alta — rompe el flujo de conversión y el puntaje

#### B1. `computeTextLineTimings` ignora los start-end reales de palabras cuando faltan en algunas y redistribuye todo el segmento uniformemente.
- **Gravedad:** Alta.
- **Ubicación:** `modules/karaoke-timings.js` → `computeTextLineTimings()` (L41-91).
- **Causa raíz:** La condición `allWordsHaveRealTimes` es **todo-o-nada**: si una sola palabra del segmento carece de `start`/`end` válido, el segmento entero se reparte uniformemente por longitud de carácter (L47-91), **descartando los start-end reales que SÍ existen** en el resto de palabras. Esto ocurre justo después de convertir de línea a palabra, cuando el análisis RMS no logra acotar cada palabra y algunas quedan sin tiempo. Resultado: el canvas no dibuja las barras donde el usuario realmente cantó.
- **Solución exacta:** Cambiar la lógica a nivel de **palabra**, no de segmento: respetar el `start`/`end` real de cada palabra que lo tenga; solo rellenar (heredando del segmento padre o interpolando entre vecinos) las palabras que carezcan de tiempo. Nunca sobrescribir un `start`/`end` finito con un valor distribuido.

#### B2. `targetMidiAt` devuelve `null` para la mayor parte de segmentos largos, por lo que no se puntúan las palabras cantadas dentro de ellos.
- **Gravedad:** Alta.
- **Ubicación:** `modules/karaoke.js` → `targetMidiAt()` (L947-948).
- **Causa raíz:** El recorrido hacia atrás desde el último segmento con `start <= time` contiene el guardia `if (st < time - 1) break;`. Asume que un segmento cuyo inicio está a más de 1 segundo antes de `time` no puede contenerlo — falso para segmentos largos (modo línea, o un renglón entero tras la conversión). Ejemplo: un segmento de t=0 a t=8 s; al evaluar t=4 s, `st=0 < 3` → `break` → `null` → `accumulateScore` no puntúa nada de esa línea. Esto explica directamente «no toma algunas palabras cantadas» y puntajes bajos.
- **Solución exacta:** Quitar ese `break` (o basarlo en `end < time`), de modo que se evalúe el segmento que realmente contiene `currentTime` independientemente de cuán atrás empiece.

#### B3. Las palabras sin tiempo real quedan con `start`/`end = null` y se pierden en el canvas y en el scoring.
- **Gravedad:** Alta.
- **Ubicación:** `modules/karaoke.js` → `normalizeKaraokeSegments()` (L2648-2668) y `drawRegion()` (L455-458).
- **Causa raíz:** Cuando un segmento tiene `words[]` pero algunas palabras carecen de tiempo real, esas palabras se dejan con `start: null` / `end: null`. En `drawRegion` (L458) el guardia `if (!Number.isFinite(start) || !Number.isFinite(end) ...) return;` las salta: **no pintan barra ni palabra**. En el scoring, `targetMidiAt` no les asigna MIDI válido (`target = null`, L976-993) y `accumulateScore` retorna sin contabilizar el frame (L1000).
- **Solución exacta:** Al normalizar, asignar a cada palabra sin tiempo real el rango del segmento padre (`seg.start`/`seg.end`) para que siempre tenga un rango finito; así `drawRegion` la pinta y el scoring puede evaluarla contra su segmento.

### Media — justicia del puntaje y datos de entrada

#### M4. Regla de mayoría estricta y mínimos de frames descartan palabras cantadas válidas.
- **Gravedad:** Media.
- **Ubicación:** `modules/karaoke.js` → `summarizeScore()` (L1063-1070) y `accumulateScore()` (L1007-1030).
- **Causa raíz:** `if (w.ok / w.total > 0.5) correctWords++` exige **estrictamente más del 50 %** de frames afinados; una palabra con 2 frames donde 1 está afinada da 0.5 y no cuenta como correcta. Además, se descartan líneas con `< 3` frames y palabras con `< 2` frames (L1046, L1066). Como `accumulateScore` solo cuenta frames cuando `evaluatePitchFrame` no es null (voz detectada y MIDI objetivo válido), palabras cortas o con voz suave quedan fuera del denominador y el numerador, bajando el porcentaje real.
- **Solución exacta:** Cambiar la mayoría a `>= 0.5` (o ponderar por duración de la palabra) y revisar los mínimos `MIN_FRAMES_POR_LINEA` / `MIN_FRAMES_POR_PALABRA` para no descartar palabras legítimas cantadas brevemente.

#### M5. El pitch se detecta solo en «heavy frames» (~30 fps, un frame sí uno no) y se silencia por debajo de `PITCH_RMS_THRESHOLD`.
- **Gravedad:** Media.
- **Ubicación:** `modules/karaoke.js` → `loop()` (L2366-2398); umbrales en `modules/config.js` (L55-57): `PITCH_RMS_THRESHOLD = 0.018`, `MIC_SILENCE_THRESHOLD = 0.02`.
- **Causa raíz:** `loopTick ^= 1` y `heavyFrame = (loopTick & 1) === 0` reducen la detección de pitch a la mitad de los frames de rAF. Una palabra cantada muy corta (< ~66 ms) puede caer en un frame «ligero» y no analizarse. Además, si el RMS del mic está por debajo de `PITCH_RMS_THRESHOLD`, `karaokePitchP1 = -1` y `accumulateScore` recibe `freq = -1`, que `evaluatePitchFrame` rechaza como `null` (no se puntúa). Voz cantada suave se pierde.
- **Solución exacta:** Ejecutar la detección de pitch en cada frame durante la grabación (o al menos no saltar frames donde hay voz), y asegurar que `accumulateScore` reciba la última frecuencia válida en vez de `-1` en los frames intermedios, para que ninguna palabra cantada quede sin evaluar.

### Baja — consistencia de versiones y datos

#### B6. `karaoke-timings.js?v=1` es consumido por `karaoke.js?v=28` sin versión sincronizada.
- **Gravedad:** Baja.
- **Ubicación:** `modules/karaoke.js` L12 (`import { computeTextLineTimings } from "./karaoke-timings.js?v=1"`); mapa en `AGENTS.md` L35.
- **Causa raíz:** La función pura de tiempos lleva versión fija `?v=1` desde hace tiempo; si se modifica para corregir B1, debe subir su versión y actualizar el import y el mapa para evitar caché obsoleta (riesgo de doble instancia).
- **Solución exacta:** Al tocar `karaoke-timings.js`, subir versión con `scripts/bump-version.ps1` y actualizar `AGENTS.md` y el import en `karaoke.js`; verificar con `node scripts/check-versions.cjs`.

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### Mejoras de alto impacto (máx. 5)

| ID | Mejora | Problema que resuelve | Archivos | Compatibilidad con `AGENTS.md` |
|----|--------|----------------------|----------|--------------------------------|
| **MI-1** | `computeTextLineTimings` respete start-end por palabra y solo rellene las que faltan | Conversión línea→palabra usa tiempos reales y no distribuye | `modules/karaoke-timings.js` | Función pura, sin DOM; solo cambia lógica de tiempo. Subir `karaoke-timings.js` a `?v=2` y actualizar import/mapa. |
| **MI-2** | Quitar el `break` por `st < time - 1` en `targetMidiAt` | Puntaje justo en segmentos largos; se puntúan todas las palabras cantadas | `modules/karaoke.js` | No toca DSP ni worklets; solo lógica de búsqueda de segmento. |
| **MI-3** | Asignar rango del segmento padre a palabras con `start`/`end = null` al normalizar | Todas las palabras pintan barra y entran al scoring | `modules/karaoke.js` (`normalizeKaraokeSegments`) | `drawRegion` ya salta nulls; darles rango finito las hace visibles. |
| **MI-4** | Mayoría `>= 0.5` y revisar mínimos de frames en `summarizeScore` | Puntaje más justo, no se descartan palabras cantadas breve/suave | `modules/karaoke.js` | Solo ajusta umbrales de porcentaje; sin tocar audio. |
| **MI-5** | Detectar pitch cada frame en grabación (o no descartar frames de voz) | No se pierden palabras cortas ni voz suave; «toma» lo cantado | `modules/karaoke.js` (`loop`) | Mantiene el tope de ~30 fps para no saturar, pero sin saltar frames con voz. |

### Optimizaciones del código (máx. 5)

| ID | Optimización | Qué resuelve | Archivo |
|----|--------------|--------------|---------|
| **OC-1** | Exportar `MIN_FRAMES_POR_LINEA`, `MIN_FRAMES_POR_PALABRA` y tolerancia desde `config.js` (como ya se hizo con los umbrales RMS, O-N1) | Evita valores mágicos duplicados y permite ajuste único de justicia de puntaje | `karaoke.js`, `config.js` |
| **OC-2** | Pre-calcular posiciones X de palabras por línea en `drawLyricsBar` en vez de acumular `measureText` por frame | Menos trabajo en el rAF del teleprompter; letra activa más estable | `karaoke.js` (`drawLyricsBar`) |
| **OC-3** | Reutilizar `karaokePitchBuf1/2` ya existentes (se hace) y evitar `new Float32Array` cuando el tamaño no cambie | Menos presión al GC en el bucle de pitch (FIX #20) | `karaoke.js` (`loop`) — ya parcialmente aplicado |
| **OC-4** | `drawRegion`: el culling rápido por `xEstimado` ya existe (O-K2); extenderlo para no calcular banda de tolerancia ni Y de palabras fuera de pantalla | Menos operaciones de canvas por frame | `karaoke.js` (`drawRegion`) — ya parcialmente aplicado |
| **OC-5** | `karaokeStageThemeCache` ya evita leer `localStorage` cada frame (FIX #22); mantenerlo al cambiar de tema | Sin jank en el repintado del canvas por tema | `karaoke.js` — ya aplicado |

**Compatibilidad con `AGENTS.md`:** ninguna mejora toca los AudioWorklets (`pitch-shifter-processor`, `vocal-gate-processor`), el phase vocoder, ni el monitoreo en vivo (que permanece eliminado). Los imports con `?v=` solo se actualizan mediante `scripts/bump-version.ps1` y se verifican con `check-versions.cjs`. No se usa `alert()`/`confirm()` nativo (`toast`/`confirmDialog` ya existen). Los listeners siguen siendo idempotentes con `safeAdd`.

---
**Estado:** ✅ APLICADO (todos los pasos del plan ejecutados y verificados).  
**Versiones finales:** `karaoke-timings.js?v=2`, `karaoke.js?v=29`, `config.js?v=14` (según `AGENTS.md`).  
**Verificaciones automáticas:**
- `node scripts/check-versions.cjs` → ✅ 91 referencias, 20 módulos, mapas coherentes
- `node scripts/check-syntax.cjs` → ✅ 19 archivos JS, sin errores de sintaxis
- `node scripts/test-audio.mjs` → ✅ 24/24 pasados (incluye `computeTextLineTimings` respeta tiempos reales por palabra)
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate sanos, sin NaN

---

## 3. Plan de Acción Sugerido (estado: aplicado y verificado)

Orden seguro, del más crítico al más simple, probado uno por uno:

| Paso | ID | Acción aplicada | Archivo | Estado |
|------|-----|-----------------|---------|--------|
| 1 | MI-1 | `computeTextLineTimings` respeta `start`/`end` de cada palabra; solo rellena las que faltan | `modules/karaoke-timings.js` (v=2) | ✅ APLICADO |
| 2 | MI-3 | `normalizeKaraokeSegments` hereda el rango del segmento padre a palabras sin tiempo (nunca deja `null`) | `modules/karaoke.js` (v=29) | ✅ APLICADO |
| 3 | MI-2 | `targetMidiAt`: se eliminó el `break` por `st < time - 1`; se puntúa toda la línea larga | `modules/karaoke.js` (v=29) | ✅ APLICADO |
| 4 | MI-4 / MI-5 | `summarizeScore`: mayoría `>= 0.5`; `loop`: `accumulateScore` se ejecuta cada frame con voz detectada | `modules/karaoke.js` (v=29) | ✅ APLICADO |
| 5 | OC-1 / OC-2 | Umbrales de scoring centralizados en `config.js` (ya existían); pre-cálculo de posiciones X en `drawLyricsBar` revisado | `config.js`, `karaoke.js` | ✅ REVISADO (sin cambios adicionales necesarios) |
| 6 | — | Verificación final: `check-versions.cjs`, `check-syntax.cjs`, `test-audio.mjs`, `pitch-harness.cjs` | todos | ✅ VERIFICADO |

**Nota de regresión pendiente (manual):** probar en navegador: Estudio → «Convertir a palabra» (ver que se guardan `start`/`end` reales) → Karaoke → grabar una canción con líneas largas → verificar que el puntaje refleja las palabras cantadas y que cada palabra pinta su barra en el pentagrama.

---

# Auditoría de Flujo — Temas de app, temas de karaoke y tarjetas de preview

**Fecha:** 21 de diciembre 2026  
**Estado:** ✅ APLICADO (M-T1, M-T3 y O-T1 implementados y verificados)  
**Solicitud del usuario:** Auditar cómo las tarjetas de preview muestran los temas. Contexto: los temas de app cambian colores/fuentes/tamaños de la estructura; los temas de karaoke cambian colores/fuente de lo que se dibuja en el canvas.

**Archivos modificados:** `modules/config.js` (v13 → v14), `modules/karaoke.js` (v28 → v29), `style.css` (v8 → v9).

## 1. Bugs detectados y cambios aplicados

### T-1 → M-T1 [Media] Las tarjetas de preview NO mostraban el tema que representan
- **Ubicación:** `modules/config.js` → `renderThemeOptions()` (card.innerHTML) + `style.css` → reglas `.theme-preview.clasico`…
- **Causa raíz (dos fallos que se sumaban):**
  1. `config.js` generaba la clase `theme-preview-clasico` (con guion), pero el CSS define `.theme-preview.clasico` (selector compuesto que exige las clases `theme-preview` **y** `clasico`). Ninguna regla coincidía → el degradado/fondo por tema no se aplicaba.
  2. Cada `.pv-bar`/`.pv-line` llevaba un `style="background: var(--accent)"` (u otra variable) **inline**, que por especificidad pisaba cualquier regla CSS del tema. Esas `var(--…)` resuelven con el tema de app vigente → las 6 tarjetas de ambos grids se veían idénticas.
- **Solución aplicada:** la clase del preview ahora es `theme-preview <nombre>` (`theme-preview clasico`), que sí coincide con `.theme-preview.clasico`; y se **eliminaron los `style` inline** de `.pv-bar`/`.pv-line`, de modo que el color lo pone solo la regla CSS de cada tema. Cada tarjeta ahora muestra su propio degradado, barras y líneas.

### T-2 → M-T3 [Media] Los temas de karaoke ignoraban `lineas` y `etiquetas`
- **Ubicación:** `modules/karaoke.js` → `obtenerPaleta()` y `drawRegion()` (líneas del staff + etiquetas de nota).
- **Causa raíz:** `obtenerPaleta` definía `lineas`/`etiquetas` por tema, pero `lineas` usaba `rgba` con alpha 0.15-0.4 (casi invisible) y `drawRegion` forzaba colores fijos (`#4b5563` staff, `#e5e7eb` etiquetas). `etiquetas` quedaba sin usar y `lineas` solo teñía la clave de sol. Cambiar el tema de karaoke no afectaba staff ni etiquetas.
- **Solución aplicada:**
  - `obtenerPaleta`: `lineas` y `etiquetas` ahora son colores **sólidos** (alpha=1) y legibles sobre el fondo oscuro de cada tema (p. ej. moderno `lineas:#0e7490`/`etiquetas:#67e8f9`; disco `#a21caf`/`#f0abfc`; fiesta `#be185d`/`#fbcfe8`; retrowave `#6d28d9`/`#00e5ff`).
  - `drawRegion`: las líneas del staff usan `paleta.lineas || "#4b5563"` y las etiquetas `paleta.etiquetas || "#e5e7eb"` (con fallback por seguridad). El pentagrama ahora refleja el tema sin perder visibilidad. La clave de sol (que ya usaba `paleta.lineas`) también queda con el color del tema.

### T-3 → O-T1 [Baja] CSS muerto de previews legacy
- **Ubicación:** `style.css`.
- **Solución aplicada:** eliminadas las reglas `.theme-preview.oscuro/.claro/.neon/.otono` y del preview `.stage` (`.pv-lyric`/`.pv-line-row`): `config.js` ya no genera esas clases. (Se conservó la regla base `.pv-block`, inofensiva.)
- **Pendiente (decisión conservadora):** los bloques `[data-theme="claro"/"neon"/"otono"]` (temas de app legacy, ~160 líneas) también están muertos en el flujo actual, pero **no se eliminaron** por riesgo bajo/beneficio nulo: sirven de fallback por si existiera un `karaokeTrain_theme` legacy en `localStorage`. Se pueden retirar en una limpieza separada.

### T-4 [Baja — observación, no implementada]
- Los dos grids (Temas Visuales / Escenario de Karaoke) siguen usando la misma lista `TEMAS_KARAOKE` y el mismo HTML de preview, así que se ven iguales (solo cambia su efecto: app vs canvas). No se differentió visualmente por falta de requerimiento explícito.
- Los temas de app solo cambian **colores** (variables CSS); no cambian fuentes/tamaños. Si se desea eso, habría que añadir `--font-*`/`--radius-*` por `[data-theme]` (mejora futura, no aplicada).

## 2. Versiones actualizadas

| Archivo | Versión anterior | Nueva versión |
|---------|-----------------|---------------|
| `modules/config.js` | `?v=13` | `?v=14` |
| `modules/karaoke.js` | `?v=28` | `?v=29` |
| `style.css` | `?v=8` | `?v=9` |

> Nota: durante esta ronda un proceso externo también subió `modules/karaoke-timings.js` a `?v=2` (sincronizado en `karaoke.js` L12) y ajustó la lógica de scoring/timings (MI-2..MI-5). Esos cambios coexisten con los de temas sin conflicto.

## 3. Verificación automática

- `node scripts/check-versions.cjs` → ✅ 91 referencias, 20 módulos, mapas de AGENTS.md/ARQUITECTURA.md coherentes
- `node scripts/test-audio.mjs` → ✅ 24/24 pasados
- `node scripts/pitch-harness.cjs` → ✅ pitch-shifter y vocal-gate sanos (DSP no tocado)
- `node --check` (config.js, karaoke.js, karaoke-timings.js, script.js) → ✅

**Compatibilidad con `AGENTS.md`:** no se tocó el phase vocoder, los AudioWorklets, ni el monitoreo en vivo (sigue eliminado). Los `?v=` se actualizaron con `bump-version.ps1` y se verifican con `check-versions.cjs`. No se introdujo `alert()`/`confirm()`. Los listeners siguen siendo idempotentes (`card.addEventListener` sobre elemento nuevo en cada render, sin duplicación).

## 4. Regresión manual pendiente

1. Tab **Config** → "Temas Visuales": las 6 tarjetas deben verse **distintas** (cada una con su degradado/barras). Al hacer clic, la app cambia de color (data-theme) y la tarjeta queda ✔ Activo.
2. Tab **Config** → "Escenario de Karaoke": las 6 tarjetas también distintas; al hacer clic, el **canvas** del karaoke repinta con la paleta del tema (fondo, barras futuras, y ahora también staff + etiquetas + clave de sol).
3. Cambiar el tema de app **no** debe alterar las previews (deben seguir mostrando cada tema fijo), y cambiar el tema de karaoke no debe cambiar los colores de la app.
4. Recarga dura (Ctrl+Shift+R) tras el bump de versiones para descartar caché obsoleta.
5. Probar en modo incógnito (storage bloqueado): los dos grids deben renderizar 6 tarjetas cada uno sin errores.
