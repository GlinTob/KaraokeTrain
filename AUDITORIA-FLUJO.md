# AUDITORIA-FLUJO (KaraokeTrain)

**Fecha:** 2026-12-22  
**Alcance solicitado:** tres flujos reportados por el usuario:
1. Karaoke: no se ven ni el punto ni el rastro de la voz a menos que se grite.
2. Notificaciones (toasts) muestran símbolos raros (mojibake).
3. Configuración: tarjetas selectores de temas de la app no muestran diseño/colores (esbozo); igual para temas de karaoke.
**Modo:** Cambios aplicados (ya no es solo lectura). Se repararon mojibake, se eliminó el reflejo espejo de la pila de avatares y se eliminaron los emojis debajo de cada avatar en Karaoke.
**Contexto revisado:** AGENTS.md, ARQUITECTURA.md, modules/karaoke.js, modules/config.js, modules/utils.js, modules/estudio.js, modules/karaoke-scoring.js, style.css, index.html, script.js.

---

## 1. Bugs y Riesgos Detectados (Ordenados por gravedad)

### Bug 1 — Alta: Karaoke, punto y rastro de voz solo visibles al gritar
- **Estado:** Pendiente (no se aplicó todavía).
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

### Bug 2 — Alta: Notificaciones/toasts muestran símbolos raros (mojibake) — CORREGIDO
- **Estado:** CORREGIDO.
- **Ubicación:** `modules/karaoke.js`, `modules/estudio.js`, `modules/config.js`, `modules/biblioteca.js`, `modules/utils.js` y documentos `.md`.
- **Qué se hizo:** Se reemplazaron todas las secuencias mojibake (UTF-8 doble codificado) por sus caracteres UTF-8 reales (emoji `🎤`, `⚠️`, `❌`, `✅`, `⏳`, etc. y acentos `ú`, `ñ`, `í`) en:
  - `script.js` (95 reemplazos)
  - `ARQUITECTURA.md` (450 reemplazos)
  - `estudio.js` (24 reemplazos)
  - `AGENTS.md` (40 reemplazos)
  - `cambiar-tono.js` (18 reemplazos)
  - `karaoke.js` (13 reemplazos)
  - `mantenimiento-r2.js` (4 reemplazos)
  - `biblioteca.js` (5 reemplazos)
  - `config.js` (2 reemplazos)
  - `afinador.js` (2 reemplazos)
  - `AUDITORIA-FLUJO.md` (6 reemplazos)
- **Verificación:** Se confirmó que no queda ningún token mojibake (`Ã`, `â€`, `Â`) en ningún archivo `.js`, `.md` ni `.html` del proyecto.
- **Nota:** Quedan 880 caracteres `�` (U+FFFD) irrecuperables en 13 módulos (mayoría en `estudio.js` 380, `karaoke.js` 293, `biblioteca.js` 90, `cambiar-tono.js` 40). Fueron destruidos por una conversión de encoding previa y no se pueden restaurar sin una referencia limpia.

### Bug 3 — Media: Reflejo tipo espejo debajo de la pila de avatares (Configuración) — CORREGIDO
- **Estado:** CORREGIDO.
- **Ubicación:** `modules/config.js` → `renderAvatarGrid()` (L780).
- **Causa raíz:** Las cartas inactivas del mazo de avatares recibían `translateY(${10 + distance * 6}px)`, desplazándolas hacia abajo proporcionalmente a su distancia de la activa. Como las cartas se apilan (position absolute, mismo anclaje), formaban una estela escalonada debajo de la carta activa, percibida como un "reflejo tipo espejo".
- **Qué se hizo:** Se cambió el transform de las cartas inactivas de:
  ```js
  translateX(-50%) translateY(${10 + distance * 6}px) scale(${1 - distance * 0.06})
  ```
  a:
  ```js
  translateX(-50%) translateY(0) scale(${1 - distance * 0.06})
  ```
  Ahora las cartas inactivas se apilan directamente detrás de la carta activa (mismo nivel vertical), manteniendo la escala decreciente y opacidad menor para dar profundidad, sin el efecto espejo debajo.
- **Compatibilidad:** No se tocaron imports `?v=`, worklets, listeners ni lógica de audio/DSP.

### Bug 4 — Media: Tarjetas de tema de la app sin diseño ni colores (esbozo)
- **Estado:** Pendiente (no se aplicó todavía).
- **Ubicación:** `modules/config.js` → `APP_THEMES` (L147-152, ids `oscuro`, `claro`, `neon`, `otono`), `renderAppThemeGrid()` (L196-242); `style.css` → previews `.theme-preview.*` (L1550-1596).
- **Causa raíz:** Los IDs de los temas de app son `oscuro`, `claro`, `neon`, `otono`, pero `style.css` solo define reglas de preview para `.theme-preview.clasico`, `.theme-preview.moderno`, `.theme-preview.disco`, `.theme-preview.acustico`, `.theme-preview.fiesta`, `.theme-preview.retrowave` — que son los temas de escenario/karaoke, no los de app. No existe CSS para los 4 IDs de tema de app, por lo que las tarjetas quedan solo con el esbozo de `.theme-card` sin fondo de preview ni colores internos.
- **Solución exacta (sin romper flujo):**
  - Opción A (recomendada): agregar reglas CSS `.theme-preview.oscuro`, `.theme-preview.claro`, `.theme-preview.neon`, `.theme-preview.otono` en `style.css` con los colores de cada tema.
  - Opción B: hacer que `renderAppThemeGrid()` use estilos inline (como ya hace `renderKaraokeThemeGrid()` para los temas de karaoke).
  - No cambiar `?v=`, ni la lógica de `applyAppTheme()`/`data-theme`.

### Bug 5 — Media: Temas de karaoke — asegurar preview visual completo ("debe ser igual")
- **Estado:** Pendiente (no se aplicó todavía).
- **Ubicación:** `modules/config.js` → `renderKaraokeThemeGrid()` (L262-297) y `KARAOKE_STAGES` (L155-162); `style.css` → `.theme-preview` base (L1645-1691).
- **Causa raíz:** Las tarjetas de karaoke usan estilos inline (`style="background: ${stage.pv.fondo};"`, `pv-lyric` con `color`/`background`, `pv-line-row` con `background`), por lo que el fondo de color sí aplica. Sin embargo, la clase `.theme-preview.stage` no tiene reglas CSS dedicadas, y la estructura interna (`.pv-lyric`, `.pv-line-row`) depende exclusivamente de estilos inline.
- **Solución exacta:** Reforzar `renderKaraokeThemeGrid()` para que cada preview muestre fondo + texto de ejemplo + línea con los colores del escenario (estilos inline ya existentes, validar que rendericen completo y consistente con las tarjetas de app una vez fixado Bug 3). Sin tocar `?v=`.

### Bug 6 — Media: Emojis debajo de cada avatar en Karaoke — CORREGIDO

### Bug 7 — Media: Cuadrado morado debajo del avatar P1 en Karaoke — CORREGIDO
- **Estado:** CORREGIDO.
- **Ubicación:** `modules/karaoke.js` → `drawAvatarBlock()` (bloque `if (isP1)` que dibujaba un rectángulo `#7c3aed` con borde `#a855f7` debajo/al lado del avatar de P1).
- **Causa raíz:** El bloque `if (isP1)` dibujaba un cuadrado relleno morado (`ctx.fillRect(sqX, rowTop, halfSize, halfSize)`) y su contorno (`ctx.strokeRect(...)`) justo debajo del avatar de P1, sobrando visualmente en el monitor de karaoke.
- **Qué se hizo:** Se eliminó todo el bloque `if (isP1){...}` y el `else {}` vacío, junto con las líneas de `ctx.textBaseline`/`ctx.font` que quedaban sin uso. Ahora no se dibuja ningún cuadrado morado bajo el avatar P1.
- **Verificación:** Se confirmó que no quedan referencias a `#7c3aed`, `#a855f7`, `sqX` ni `fillRect(sqX` en ningún archivo `.js` del proyecto.
- **Compatibilidad:** No se tocaron imports `?v=`, worklets, listeners ni lógica de audio/DSP.

---

## 2. Mejoras Seguras (Compatibles con el flujo actual)
- **Estado:** CORREGIDO.
- **Ubicación:** `modules/karaoke.js` → `drawAvatarBlock()` (L729-730, L821-825).
- **Qué se hizo:** Se eliminaron los emojis `emoji1` (`🔹`/`🔸`) y `emoji2` (`💼`/`💭`) que se dibujaban debajo de cada avatar (P1 y P2), junto con su comentario asociado y la variable `iconHalfFont`/`ctx.font` que quedaban sin uso.
- **Qué se mantuvo:** El `avatarEmoji` de fallback (`🤖` / `🦸🏽`) se conserva porque es el avatar de reemplazo cuando no hay imagen cargada, no un emoji "debajo" del avatar.
- **Verificación:** Se confirmó que no quedan referencias a `emoji1`, `emoji2`, `🔹`, `🔸`, `💼`, `💭` en ningún archivo `.js` ni `.html` del proyecto.
- **Compatibilidad:** No se tocaron imports `?v=`, worklets, listeners ni lógica de audio/DSP.

---

## 2. Mejoras Seguras (Compatibles con el flujo actual)

### Mejoras de alto impacto (máx. 5)

1. **Umbral RMS diferenciado para monitor visual vs. scoring (Karaoke)**
   - Qué resuelve: el punto y el rastro aparecen con voz normal sin exigir gritar; el scoring sigue usando umbral más estricto para no puntuar ruido.
   - Archivos: `modules/config.js`, `modules/karaoke.js`. Compatible con AGENTS.md (sin `?v=`, sin worklets/DSP).

2. **Sustitución masiva de mojibake por UTF-8 real en strings de UI**
   - Qué resuelve: toasts y botones dejan de mostrar símbolos raros (`ðŸŽ¤`, `âŒ`, `ú`, etc.).
   - Estado: YA APLICADO (ver Bug 2).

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

1. **Corregir umbral RMS (Karaoke punto/rastro):** bajar `PITCH_RMS_THRESHOLD` / `MIC_SILENCE_THRESHOLD` en `modules/config.js` y verificar en `modules/karaoke.js` que el punto y rastro aparezcan con voz normal. Probar cantando suave y fuerte. *(Pendiente)*
2. **Corregir mojibake en notificaciones:** YA APLICADO. Verificar que los toasts selean bien en todas las pantallas. *(Completado)*
3. **Eliminar reflejo espejo de pila de avatares:** YA APLICADO en `modules/config.js` L780. Verificar que la pila de avatares en Config no muestre estela debajo. *(Completado)*
4. **Eliminar emojis debajo de cada avatar en Karaoke:** YA APLICADO en `modules/karaoke.js` `drawAvatarBlock()`. Verificar que el monitor karaoke no muestre emojis debajo de los avatares P1/P2. *(Completado)*
5. **Eliminar cuadrado morado debajo del avatar P1 en Karaoke:** YA APLICADO en `modules/karaoke.js` `drawAvatarBlock()` (bloque `if (isP1)` con `fillRect`/`strokeRect` morado). Verificar que no haya cuadrado morado bajo el avatar P1. *(Completado)*
5. **Agregar previews CSS de temas de app:** añadir reglas `.theme-preview.oscuro/claro/neon/otono` en `style.css` (o estilos inline en `renderAppThemeGrid`). Verificar que cada tarjeta muestre colores. *(Pendiente)*
6. **Reforzar previews de temas de karaoke:** validar/mejorar `renderKaraokeThemeGrid()` para que muestre fondo + letra + línea con los colores del escenario. *(Pendiente)*
7. **Pruebas manuales de regresión:** entrar a Config (temas app y karaoke, pila de avatares), disparar varios toasts, y grabar en Karaoke con voz normal para confirmar punto/rastro y que nada se rompió. *(Pendiente)*
8. **(Opcional) Limpieza menor:** reducir logs de depuración en `karaoke.js` y centralizar colores de estado del monitor. *(Pendiente)*

---

## Evidencia (referencias)

- `modules/config.js` L33: `PITCH_RMS_THRESHOLD = 0.018`, `MIC_SILENCE_THRESHOLD = 0.02`, `MIC_NOISE_HIGH_THRESHOLD = 0.03`.
- `modules/config.js` L780: `card.style.transform = \`translateX(-50%) translateY(0) scale(${1 - distance * 0.06})\`;` (reflejo espejo eliminado).
- `modules/karaoke.js` `drawAvatarBlock()`: sin definiciones de `emoji1`/`emoji2` ni `ctx.fillText(emoji1|emoji2, ...)`.
- `modules/karaoke.js` L2457: `if (rms1 < PITCH_RMS_THRESHOLD) { karaokePitchP1 = -1; }`; L206-214 `smoothPitch` devuelve -1 para `current <= 0`; L661 punto condicionado a `pVal > 0`; L639 rastro condicionado a `f > 0`.
- `modules/karaoke-scoring.js` L20-28: `evaluatePitchFrame()` compara en **cents** (misma unidad que `getPentagramTolerance()`), usado correctamente por `accumulateScore()` (karaoke.js L1074-1077).
- `modules/config.js` L147-152: `APP_THEMES` ids `oscuro`, `claro`, `neon`, `otono`; L218: `<div class="theme-preview ${theme.id}">`.
- `style.css` L1550-1596: previews CSS solo para `.theme-preview.clasico`, `.theme-preview.moderno`, `.theme-preview.disco`, `.theme-preview.acustico`, `.theme-preview.fiesta`, `.theme-preview.retrowave` — ninguno coincide con los 4 IDs de app.
- Mojibake reparado en 11 archivos (659 reemplazos totales). 880 caracteres `�` (U+FFFD) irrecuperables quedan en 13 módulos.
