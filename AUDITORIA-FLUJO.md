# AUDITORIA-FLUJO (KaraokeTrain)

**Fecha:** 2026-12-22  
**Alcance solicitado:** tres flujos reportados por el usuario:
1. Karaoke: no se ven ni el punto ni el rastro de la voz a menos que se grite.
2. Notificaciones (toasts) muestran símbolos raros (mojibake).
3. Configuración: tarjetas selectores de temas de la app no muestran diseño/colores (esbozo); igual para temas de karaoke.
**Modo:** Solo lectura (no se modificó código). El usuario decide qué aprobar antes de aplicar cambios.
**Contexto revisado:** AGENTS.md, ARQUITECTURA.md, modules/karaoke.js, modules/config.js, modules/utils.js, modules/estudio.js, modules/karaoke-scoring.js, style.css, index.html, script.js.

---

## 1. Bugs y Riesgos Detectados (Ordenados por gravedad)

### Bug 1 — Alta: Karaoke, punto y rastro de voz solo visibles al gritar
- **Ubicación:** `modules/config.js` → `PITCH_RMS_THRESHOLD` (L33, = 0.018), `MIC_SILENCE_THRESHOLD` (L33, = 0.02), `MIC_NOISE_HIGH_THRESHOLD` (L35, = 0.03); `modules/karaoke.js` → `loop()` (L2449-2469), `smoothPitch()` (L206-214), `drawRegion()` punto (L661) y rastro (L639).
- **Causa raíz:** El umbral RMS para considerar que hay voz es `0.018`. Con un volumen de canto/voz normal (sin gritar), el RMS del micrófono queda por debajo de ese umbral. En consecuencia:
  - `loop()` asigna `karaokePitchP1 = -1` (y P2) cuando `rms < PITCH_RMS_THRESHOLD`.
  - `smoothPitch()` devuelve `-1` para `current <= 0`, lo que vacía `pitchHistory` (`f: null`) y no deja rastro.
  - `drawRegion()` solo dibuja el punto si `pVal > 0` (L661) y solo dibuja rastro para entradas con `f > 0` (L639).
  - Resultado: el punto y el rastro desaparecen salvo que el usuario cante fuerte / grite, que es lo único que supera el umbral.
- **Escenario:** Usuario canta con volumen normal en Karaoke → monitor sin punto ni rastro → sensación de "el mic no funciona" o "no se ve nada a menos que grite".
- **Impacto:** rompe la experiencia principal de Karaoke (feedback visual de afinación).
- **Solución exacta (sin romper flujo):**
  - Bajar `PITCH_RMS_THRESHOLD` a un valor que capture voz normal (propuesta: `0.008`–`0.010`) y ajustar `MIC_SILENCE_THRESHOLD` en consonancia, manteniendo un piso razonable para evitar falsos positivos por ruido ambiente.
  - Opcional: separar el umbral de "dibujar punto/rastro" (más permisivo) del umbral de "evaluar puntaje" (más estricto), así el feedback visual aparece con voz normal pero el scoring no se contamina con ruido.
  - Archivos: `modules/config.js` (constantes) y `modules/karaoke.js` (uso en `loop()`). Sin cambios de `?v=`, sin tocar worklets ni DSP.

### Bug 2 — Alta: Notificaciones/toasts muestran símbolos raros (mojibake)
- **Ubicación:** `modules/karaoke.js`, `modules/estudio.js`, `modules/config.js`, `modules/biblioteca.js` y `modules/utils.js` (`toast()`, L111-131) — decenas de llamadas a `toast()` y strings de UI (`textContent`/`innerHTML` de botones y estados).
- **Causa raíz:** Los archivos fuente contienen secuencias **mojibake literal** (UTF-8 doble codificado) guardadas como texto. Ejemplos encontrados:
  - `ðŸŽ¤` en lugar de `🎤` (karaoke.js L154, L155, L171; estudio.js L1174; etc.)
  - `âš ï¸` en lugar de `⚠️` (estudio.js L527, L540, etc.)
  - `âŒ` en lugar de `❌` (estudio.js L618, L739, etc.)
  - `âœ…` en lugar de `✅` (estudio.js L948, L2249, etc.)
  - `â³` en lugar de `⏳` (estudio.js L2263, L2288, etc.)
  - `Ãº` / `Ã±` / `Ã­` en lugar de `ú` / `ñ` / `í` (acentos doblemente codificados por todo el código).
  Cuando `toast()` o el DOM muestran estas cadenas, el usuario ve símbolos raros (`ðŸŽ¤`, `âŒ`, `âš ï¸`, `Ãº`) en lugar de emoji y letras con tilde.
- **Escenario:** Cualquier acción que dispare un `toast()` (error al cargar pista, grabación detenida, guardar cambios, etc.) muestra notificaciones con símbolos ilegibles.
- **Impacto:** bug visual/estado en toda la app; degrada la percepción de calidad y dificulta leer mensajes de error.
- **Solución exacta (sin romper flujo):**
  - Reemplazar todas las secuencias mojibake por sus caracteres UTF-8 reales (emoji `🎤`, `⚠️`, `❌`, `✅`, `⏳`, etc. y acentos `ú`, `ñ`, `í`) o por texto plano sin emoji si se prefiere evitar problemas de encoding.
  - Afecta a `toast(msg, ...)` y a asignaciones de `textContent`/`innerHTML` en botones y estados (`karaoke.js`, `estudio.js`, `config.js`, `biblioteca.js`).
  - No tocar lógica, ni `?v=`, ni worklets/DSP.

### Bug 3 — Media: Tarjetas de tema de la app sin diseño ni colores (esbozo)
- **Ubicación:** `modules/config.js` → `APP_THEMES` (L147-152, ids `oscuro`, `claro`, `neon`, `otono`), `renderAppThemeGrid()` (L196-242, genera `<div class="theme-preview ${theme.id}">` en L218); `style.css` → previews `.theme-preview.*` (L1550-1596).
- **Causa raíz:** Los IDs de los temas de app son `oscuro`, `claro`, `neon`, `otono`, y el render usa clases `.theme-preview.oscuro`, `.theme-preview.claro`, `.theme-preview.neon`, `.theme-preview.otono`. Pero `style.css` solo define reglas de preview para `.theme-preview.clasico`, `.theme-preview.moderno`, `.theme-preview.disco`, `.theme-preview.acustico`, `.theme-preview.fiesta`, `.theme-preview.retrowave` — que son los temas de **escenario/karaoke**, no los de app. No existe CSS para los 4 IDs de tema de app, por lo que las tarjetas quedan solo con el esbozo de `.theme-card` (fondo de card y borde) sin fondo de preview ni colores internos.
- **Escenario:** El usuario abre Config → Temas Visuales y las 4 tarjetas se ven vacías/sin color; no puede anticipar cómo quedará la app al aplicar cada tema.
- **Impacto:** bug visual/estado en Configuración; el tema se aplica (funciona) pero la tarjeta no muestra el diseño.
- **Solución exacta (sin romper flujo):**
  - Opción A (recomendada): agregar reglas CSS `.theme-preview.oscuro`, `.theme-preview.claro`, `.theme-preview.neon`, `.theme-preview.otono` en `style.css` con los colores de cada tema (sidebar, barras, líneas, bloque), coherentes con las variables `--bg-*`, `--accent`, etc. ya definidas por `[data-theme="..."]`.
  - Opción B: hacer que `renderAppThemeGrid()` use estilos inline (como ya hace `renderKaraokeThemeGrid()` para los temas de karaoke) en vez de depender de clases CSS.
  - No cambiar `?v=`, ni la lógica de `applyAppTheme()`/`data-theme`.

### Bug 4 — Media: Temas de karaoke — asegurar preview visual completo ("debe ser igual")
- **Ubicación:** `modules/config.js` → `renderKaraokeThemeGrid()` (L262-297) y `KARAOKE_STAGES` (L155-162); `style.css` → `.theme-preview` base (L1645-1691).
- **Causa raíz:** Las tarjetas de karaoke usan estilos inline (`style="background: ${stage.pv.fondo};"`, `pv-lyric` con `color`/`background`, `pv-line-row` con `background`), por lo que el fondo de color sí aplica. Sin embargo, la clase `.theme-preview.stage` no tiene reglas CSS dedicadas (se eliminaron las previews legacy en el comentario O-T1, L1688-1691), y la estructura interna (`.pv-lyric`, `.pv-line-row`) depende exclusivamente de estilos inline. El usuario pide que los temas de karaoke se vean con el mismo nivel de diseño/preview que las tarjetas de la app ("debe ser igual").
- **Escenario:** Al elegir un escenario de karaoke, la tarjeta preview no muestra claramente el diseño (fondo + letra + línea) de ese escenario.
- **Impacto:** bug visual en Configuración → Escenario de Karaoke.
- **Solución exacta:** Reforzar `renderKaraokeThemeGrid()` para que cada preview muestre fondo + texto de ejemplo + línea con los colores del escenario (estilos inline ya existentes, validar que rendericen completo y consistente con las tarjetas de app una vez fixado Bug 3). Sin tocar `?v=`.

---

## 2. Mejoras Seguras (Compatibles con el flujo actual)

### Mejoras de alto impacto (máx. 5)

1. **Umbral RMS diferenciado para monitor visual vs. scoring (Karaoke)**
   - Qué resuelve: el punto y el rastro aparecen con voz normal sin exigir gritar; el scoring sigue usando umbral más estricto para no puntuar ruido.
   - Archivos: `modules/config.js`, `modules/karaoke.js`. Compatible con AGENTS.md (sin `?v=`, sin worklets/DSP).

2. **Sustitución masiva de mojibake por UTF-8 real en strings de UI**
   - Qué resuelve: toasts y botones dejan de mostrar símbolos raros (`ðŸŽ¤`, `âŒ`, `Ãº`, etc.).
   - Archivos: `modules/karaoke.js`, `modules/estudio.js`, `modules/config.js`, `modules/biblioteca.js`, `modules/utils.js`. Compatible con `toast()` y `safeAdd` de AGENTS.md.

3. **Previews CSS para los 4 temas de app (Configuración)**
   - Qué resuelve: las tarjetas de tema muestran fondo y colores reales en lugar de esbozo vacío.
   - Archivos: `style.css` (agregar `.theme-preview.oscuro/claro/neon/otono`) o `modules/config.js` (`renderAppThemeGrid` con estilos inline). Compatible con `data-theme` y sin tocar `?v=`.

4. **Previews consistentes para temas de karaoke**
   - Qué resuelve: las tarjetas de escenario muestran diseño completo (fondo, letra, línea) igual que las de app.
   - Archivos: `modules/config.js` (`renderKaraokeThemeGrid`). Compatible con `karaokeStageThemeCache` y evento `karaokeThemeChanged` (AGENTS.md).

5. **Validación de encoding en archivos JS (prevención de mojibake futuro)**
   - Qué resuelve: evita que se guarden de nuevo secuencias doblemente codificadas en el repositorio.
   - Archivos: scripts de control de versiones / pre-commit. Sin impacto en runtime.

### Optimizaciones del código (máx. 5)

1. Centralizar y documentar los umbrales de micrófono (`PITCH_RMS_THRESHOLD`, `MIC_SILENCE_THRESHOLD`, `MIC_NOISE_HIGH_THRESHOLD`) ya que se usan en `config.js`, `karaoke.js` y `estudio.js` (verificar uso único, sin duplicar valores).
2. Usar estilos inline para los previews de tema de app (como ya se hace en karaoke) eliminando la dependencia de clases CSS que no coinciden con los IDs de tema.
3. Reducir `console.log`/`console.warn` de depuración en el flujo normal de `karaoke.js` (p. ej. L171) para no ensuciar la consola en producción.
4. Reutilizar la evaluación de afinación (`evaluatePitchFrame`) una sola vez por palabra activa para barra, punto y marcador de objetivo (evita recálculos por frame).
5. Centralizar los colores de estado del monitor de karaoke en un mapa constante (futuro/activa-pendiente/afinada/desafinada/pasada) para facilitar mantenibilidad.

---

## 3. Plan de Acción Sugerido

Orden seguro, de más crítico a más simple, probando uno por uno:

1. **Corregir umbral RMS (Karaoke punto/rastro):** bajar `PITCH_RMS_THRESHOLD` / `MIC_SILENCE_THRESHOLD` en `modules/config.js` y verificar en `modules/karaoke.js` que el punto y rastro aparezcan con voz normal. Probar cantando suave y fuerte.
2. **Corregir mojibake en notificaciones:** reemplazar secuencias codificadas (`ðŸŽ¤`, `âš ï¸`, `âŒ`, `âœ…`, `Ãº`, etc.) por UTF-8 real en todas las llamadas a `toast()` y strings de UI. Verificar que los toasts selean bien.
3. **Agregar previews CSS de temas de app:** añadir reglas `.theme-preview.oscuro/claro/neon/otono` en `style.css` (o estilos inline en `renderAppThemeGrid`). Verificar que cada tarjeta muestre colores.
4. **Reforzar previews de temas de karaoke:** validar/mejorar `renderKaraokeThemeGrid()` para que muestre fondo + letra + línea con los colores del escenario.
5. **Pruebas manuales de regresión:** entrar a Config (temas app y karaoke), disparar varios toasts, y grabar en Karaoke con voz normal para confirmar punto/rastro y que nada se rompió.
6. **(Opcional) Limpieza menor:** reducir logs de depuración en `karaoke.js` y centralizar colores de estado del monitor.

---

## Evidencia (referencias)

- `modules/config.js` L33: `PITCH_RMS_THRESHOLD = 0.018`, `MIC_SILENCE_THRESHOLD = 0.02`, `MIC_NOISE_HIGH_THRESHOLD = 0.03`.
- `modules/karaoke.js` L2457: `if (rms1 < PITCH_RMS_THRESHOLD) { karaokePitchP1 = -1; }`; L206-214 `smoothPitch` devuelve -1 para `current <= 0`; L661 punto condicionado a `pVal > 0`; L639 rastro condicionado a `f > 0`.
- `modules/karaoke-scoring.js` L20-28: `evaluatePitchFrame()` compara en **cents** (misma unidad que `getPentagramTolerance()`), usado correctamente por `accumulateScore()` (karaoke.js L1074-1077).
- `modules/config.js` L147-152: `APP_THEMES` ids `oscuro`, `claro`, `neon`, `otono`; L218: `<div class="theme-preview ${theme.id}">`.
- `style.css` L1550-1596: previews CSS solo para `.theme-preview.clasico`, `.theme-preview.moderno`, `.theme-preview.disco`, `.theme-preview.acustico`, `.theme-preview.fiesta`, `.theme-preview.retrowave` — ninguno coincide con los 4 IDs de app.
- Mojibake confirmado en `modules/karaoke.js` L154 (`ðŸŽ¤ðŸŽ¤`), L155, L171; `modules/estudio.js` L527 (`âš ï¸`), L618 (`âŒ`), L948 (`âœ…`), etc.
