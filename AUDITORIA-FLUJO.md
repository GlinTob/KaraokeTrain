# AUDITORIA-FLUJO (Karaoke Canvas / Pentagrama)

**Fecha:** 2026-12-21  
**Alcance solicitado:** Canvas de Karaoke (modules/karaoke.js) — confusión visual: cuando las barras azules tocan la línea roja se vuelven verdes, y cuando el usuario acierta también se ven verdes.  
**Modo:** Solo lectura (no se modificó código).  
**Contexto revisado:** AGENTS.md, ARQUITECTURA.md, modules/karaoke.js, modules/karaoke-scoring.js, modules/config.js, index.html (canvas #karaokeCanvas), script.js, style.css.

## 1. Bugs y Riesgos Detectados (Ordenados por gravedad)

### Alta — Falso positivo visual de afinación (causa raíz del reporte)
- **Ubicación:** modules/karaoke.js -> drawRegion() (L359-L640), especialmente L499-L531 y L604-L627. Tolerancia: drawKaraokeMonitor() L231-L235 y modules/config.js -> getPentagramTolerance() (L344-L355, DEFAULT_PENTAGRAM_TOLERANCE = 30 // cents).
- **Causa raíz:** Desajuste de unidades entre canvas y puntaje.
  - La tolerancia está en **cents** (30).
  - La banda visual sí usa cents: centsToPx = (pHeight / (MAX_MIDI - MIN_MIDI)) / 100; bandOffsetPx = tol * centsToPx; (L502-L507).
  - El color de acierto usa semitonos redondeados y compara contra 	ol como si fueran semitonos:
    - const userMidi = Math.round(12 * Math.log2(pVal / 440) + 69); (L516)
    - const isCorrect = Math.abs(userMidi - targetMidi) <= tol; (L517)
  - Con 	ol=30 (cents) tratado como 30 semitonos, casi cualquier pitch detectado cae como "correcto".
- **Escenario:** la palabra cruza la línea roja (isActive=true), hay pitch válido (pVal > 0) y MIDI válido -> la barra se pinta verde aunque esté desafinada. Esto explica "al tocar la línea roja se vuelven verdes".
- **Impacto:** feedback visual engañoso; el usuario no distingue "palabra activa" de "nota afinada". El punto de voz también se pone verde (ctiveWordCorrect).
- **Solución exacta (sin romper flujo):** evaluar afinación visual en cents igual que score.
  - Reusar evaluatePitchFrame(pVal, targetMidi, tol) (modules/karaoke-scoring.js).
  - Reemplazar L515-L523 por evaluación con evaluation.ok.
  - Mantener ctiveWordTargetMidi = targetMidi; usar Math.round(ev.userMidi) solo para display si hace falta.
  - No cambiar formato de datos, escala ni ?v=.

### Alta — Inconsistencia entre color del canvas y puntaje real
- **Ubicación:** modules/karaoke.js -> drawRegion() L515-L523 vs ccumulateScore() L1006-L1039 + modules/karaoke-scoring.js -> evaluatePitchFrame() L18-L27.
- **Causa raíz:** el score usa cents reales sin redondeo (centsDiff <= tolCents); el canvas usa redondeo a semitono + unidad equivocada.
- **Impacto:** puede verse verde y no puntuar igual (o al revés en bordes).
- **Solución exacta:** una sola fuente de verdad para "afinada/no afinada" (misma función y misma unidad 	olCents).

### Media — Estado "activa pero sin voz" se confunde con "futura"
- **Ubicación:** modules/karaoke.js -> drawRegion() L493-L547.
- **Causa raíz:** ramas actuales: pasada=gris; activa+voz+MIDI=verde/naranja; activa+sin MIDI=gris neutro; **activa+MIDI válido+sin voz (pVal <= 0)** cae al color futuro azul (paleta.barraFutura).
- **Impacto:** ambigüedad visual (azul puede ser "futura" o "activa sin voz").
- **Solución exacta:** agregar estado visual explícito "activa pendiente de voz" (borde/relleno distinto a futuro y a acierto/error).

### Media — El punto/rastro hereda el mismo falso positivo
- **Ubicación:** modules/karaoke.js -> drawRegion() L571-L627.
- **Causa raíz:** dotColor depende de ctiveWordCorrect, calculado con la comparación errónea.
- **Impacto:** refuerza la percepción de acierto falso.
- **Solución exacta:** al corregir ctiveWordCorrect con evaluación en cents, el punto queda corregido.

### Baja — Ruido de logs en flujo normal
- **Ubicación:** modules/karaoke.js (varios console.log/console.error, ej. L171).
- **Causa raíz:** logs de depuración en runtime normal.
- **Impacto:** dificulta diagnóstico; no rompe canvas/audio.
- **Solución exacta:** dejar solo warnings/errores accionables o gatear con flag debug.

## 2. Mejoras Seguras (Compatibles con el flujo actual)

### Mejoras de alto impacto (máx. 5)
1. **Unificar evaluación visual/score con evaluatePitchFrame() (cents)**
   - Resuelve falso verde y discrepancia canvas vs puntaje.
   - Archivos: modules/karaoke.js (y opcional modules/karaoke-scoring.js solo si se extrae helper). 
   - Compatibilidad: sin cambios de ?v=, sin tocar worklets/DSP.

2. **Estados visuales explícitos de barra/palabra**
   - Estados: futura, activa pendiente (sin voz), activa afinada, activa desafinada, pasada.
   - Resuelve confusión "activa = acertada".
   - Archivos: modules/karaoke.js.

3. **Etiqueta breve de estado junto al punto/línea roja**
   - Texto: "Afinado / Desafinado / Sin voz".
   - Resuelve dependencia solo de color.
   - Archivos: modules/karaoke.js.

4. **Leyenda de colores en UI de Karaoke**
   - Resuelve ambigüedad para usuarios nuevos.
   - Archivos: index.html (y opcional style.css).

5. **Alinear semántica de tolerancia en código (	olCents)**
   - Resuelve regresiones por unidad mezclada.
   - Archivos: modules/karaoke.js (renombre local), mantener API getPentagramTolerance().

### Optimizaciones (máx. 5)
1. Renombrar 	ol -> 	olCents en canvas.
2. Calcular evaluación una sola vez por palabra activa y reutilizar para barra/punto/marcador.
3. Evitar Math.round para decidir acierto (solo display).
4. Centralizar colores de estado del monitor en un mapa constante en karaoke.js.
5. Agregar caso de smoke test: "sin cantar, al cruzar línea roja no debe ponerse verde".

## 3. Plan de Acción Sugerido

1. **Corregir criterio de color (crítico):** en drawRegion() L515-L523 usar evaluatePitchFrame(pVal, targetMidi, tol) y evaluation.ok.
2. **Unificar criterio visual-score:** misma tolerancia en cents (getPentagramTolerance()) para canvas y ccumulateScore().
3. **Separar estado activo sin voz de futura:** rama visual para isActive && targetMidi !== null && !(pVal > 0).
4. **Ajustar punto/indicador:** verde solo cuando evaluation.ok === true; neutro cuando no hay voz/palabra activa.
5. **Prueba manual (Karaoke):** sin voz al cruzar línea roja (no verde), voz desafinada (no verde), voz afinada (verde), comparar con porcentaje final.
6. **Limpieza menor:** reducir logs de debug en karaoke.js.

## Evidencia (referencias)
- modules/config.js: DEFAULT_PENTAGRAM_TOLERANCE = 30 // cents; getPentagramTolerance() devuelve esa escala.
- modules/karaoke-scoring.js: evaluatePitchFrame() compara centsDiff <= tolCents.
- modules/karaoke.js: ccumulateScore() usa 	olCents = getPentagramTolerance() + evaluatePitchFrame (correcto).
- modules/karaoke.js: drawRegion() compara Math.abs(userMidi - targetMidi) <= tol tras Math.round a semitono (incorrecto para cents) y eso controla el color verde/naranja.

## 4. Correctivo aplicado (2026-12-22)
- `modules/karaoke.js?v=33`: `drawRegion()` evalúa la barra activa con `evaluatePitchFrame(pVal, targetMidi, tolCents)` (cents, misma fuente que el puntaje), con fallback defensivo en cents y estado activo-pendiente azul `#2563eb` cuando no hay voz válida. Sin voz al cruzar la línea roja ya no se pinta verde.
- Regresión "no aparecen punto ni rastro": se retiraron los parches defensivos de estado del canvas (`ctx.reset()` / `canvas.width = canvas.width` por frame, `restore()/save()` sin equilibrar y `setTransform` antes del rastro) que desbalanceaban la pila de estado y podían filtrar/ocultar el punto y el rastro. El clip de texto de palabras quedó estrictamente balanceado con `save()/clip()/fillText()/restore()` en `try/finally`, y antes del rastro solo se resetean propiedades de dibujo (`globalAlpha`, `globalCompositeOperation`, `lineDash`, `shadow`, etc.) sin tocar transform ni pila.
- Validación automática: `node scripts/check-syntax.cjs`, `node scripts/check-versions.cjs` y `node scripts/pitch-harness.cjs` OK. Pendiente prueba manual en Karaoke (punto/rastro visibles; sin voz no verde; desafinado naranja; afinado verde).