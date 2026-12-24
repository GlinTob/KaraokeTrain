# AUDITORIA-FLUJO — Monitor y mezcla de Karaoke (KaraokeTrain)

**Fecha:** 2026-12-23  
**Alcance:** flujo de karaoke (monitor de pentagrama, detección de pitch, barra de afinación, grabación de voz y mezcla final).  
**Modo:** SOLO LECTURA (análisis y reporte; sin modificar código).  
**Contexto revisado:** `modules/karaoke.js?v=33`, `modules/karaoke-scoring.js?v=1`, `modules/karaoke-timings.js?v=2`, `modules/audio-controller.js?v=1`, `modules/audio-processor-worker.js?v=2`, `modules/config.js?v=14`, `modules/worklets.js?v=6`, `modules/pitch-shifter-processor.js?v=12`, `modules/vocal-gate-processor.js?v=4`, `script.js?v=22`, `modules/utils.js?v=1`, `index.html`, `AGENTS.md`, `ARQUITECTURA.md`.  

---

## Problemas reportados por el usuario (contexto)

1. **Punto y rastro de las voces erráticos:** el punto de voz en el pentagrama y su trazo se mueven de forma brusca/inestable.
2. **Barra no cambia de color aunque el usuario esté afinado:** la barra de la palabra activa se queda azul (pendiente) o naranja (desafinada) en lugar de volverse verde.
3. **Pista y voz no sincronizadas al mezclar:** el usuario canta al compás (lo ve bien en el monitor), pero el archivo resultante de "Mezclar" tiene la voz desfasada respecto a la pista instrumental.

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

---

### Bug 3.1 — ALTA: `MediaRecorder` arranca ANTES de que la pista empiece a reproducirse → voz desfasada en la mezcla

- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` (L2198 `recorder.start(500)`; L2289 `await track.play()`).
- **Causa raíz:** El recorder de voz (`recorder.start`) se inicia en L2198, pero la pista no se reproduce (`track.play()`) hasta L2289, después de configurar el mic 2, crear cadenas de audio, hacer varios checks de token, etc. Entre ambos puede mediar un intervalo δ (decenas/hundos de ms) durante el cual el MediaRecorder graba silencio o ruido de ambiente. En `mixKaraoke()` (L3296) tanto pista como voz arrancan en `t = 0` del `OfflineAudioContext`, por lo que la voz queda desplazada δ segundos respecto a la pista. El usuario ve todo sincronizado en pantalla porque `track.currentTime` se reinicia a 0 al reproducir, pero el archivo mezclado lleva la voz atrasada.
- **Escenario:** Cualquier grabación de karaoke (solo o dúo). Más evidente cuanto mayor sea el gap entre `recorder.start()` y `track.play()` (por ejemplo, si hay que pedir permisos del mic 2 o el track es una URL remota que tarda en bufferizar).
- **Solución exacta:** Invertir el orden: llamar a `track.play()` PRIMERO (pista sonando) y arrancar el `MediaRecorder` inmediatamente después, idealmente en el mismo bloque síncrono. Alternativa robusta: capturar `track.currentTime` en el instante de `recorder.start()` y usar ese offset para recortar el silencio inicial del blob de voz antes de mezclar (equivalente a un `trimAudioBufferFront` por el delta medido).

---

### Bug 2.1 — ALTA: `pVal` se fuerza a -1 por bajo RMS aunque el usuario cante afinado → barra nunca se vuelve verde

- **Ubicación:** `modules/karaoke.js` → `loop()` (L2436-2438) y `drawRegion()` (L531-533).
- **Causa raíz:** En `loop()`, si `rms1 < PITCH_RMS_THRESHOLD` (0.006, importado de `config.js`), se asigna `karaokePitchP1 = -1` sin siquiera consultar al worker de pitch. Luego en `drawRegion()`, `hasVoice = false` cuando `pVal <= 0`, con lo cual `evaluation = null` y la barra queda en color azul pendiente (`#2563eb`) en lugar de verde (`#22c55e`) o naranja (`#f59e0b`). El usuario puede estar cantando la nota correcta pero con volumen bajo (mic alejado, ganancia de entrada baja en Config), y la barra nunca cambia de color.
- **Escenario:** Voces grabadas con baja ganancia de mic, mic 3.5 mm de baja sensibilidad, o usuarios que cantan piano. `PITCH_RMS_THRESHOLD = 0.006` es un umbral absoluto que no considera la ganancia de usuario ya aplicada en `createMicChain()`.
- **Solución exacta:** No forzar `karaokePitchP1 = -1` únicamente por bajo RMS. Seguir intentando la detección con el worker aunque el RMS sea bajo, o al menos permitir que `evaluatePitchFrame()` evalúe con la frecuencia detectada. Ajustar `PITCH_RMS_THRESHOLD` o usar el RMS de la cadena de mic (post-ganancia de usuario) como referencia.

---

### Bug 2.2 — ALTA: `targetMidiAt` exige que `currentTime` caiga exactamente dentro de `[start, end]` de una palabra → nota correcta fuera de ventana no se califica

- **Ubicación:** `modules/karaoke.js` → `targetMidiAt()` (L970-1044) y `accumulateScore()` (L1046-1080).
- **Causa raíz:** La barra de color y el puntaje se evalúan contra la nota objetivo del segmento/palabra que está activa en `currentTime`. Si el usuario canta la nota correcta pero un poco antes o después de la ventana `[start, end]` de la palabra (canta adelantado o retrasado), `targetMidiAt` puede retornar un segmento distinto o `null`, y la barra no se colorea como "afinado". No existe tolerancia temporal ni búsqueda de "vecino más cercano".
- **Escenario:** Cantantes con timing ligeramente diferente al de la letra sincronizada (muy común en karaoke real).
- **Solución exacta:** Buscar el segmento objetivo por proximidad temporal (el segmento más cercano a `currentTime` dentro de una ventana razonable, p. ej. ±0.5 s) en lugar de exigir que `currentTime` esté exactamente dentro de `[start, end]`. Aplicar el mismo criterio en `accumulateScore()`.

---

### Bug 2.3 — MEDIA: Palabras sin `end` válido se descartan completamente (no se dibuja barra ni se evalúa)

- **Ubicación:** `modules/karaoke.js` → `drawRegion()` (L478-480).
- **Causa raíz:** `if (!Number.isFinite(start) || !Number.isFinite(end) || ...) return;`. Si una palabra tiene `start` válido pero `end` nulo o no finito, se salta por completo: no se dibuja barra, no se evalúa afinación. Aunque `normalizeKaraokeSegments()` intenta asignar `end`, los datos de letra que llegan de Supabase (`item.lyrics` / `item.transcription`) pueden contener palabras con `end` faltante en algunos registros.
- **Escenario:** Karaokes importados desde Estudio o Biblioteca con letras sincronizadas parcialmente.
- **Solución exacta:** Si `end` falta, inferirlo como `start + 0.3` o heredar el `end` del segmento padre, en lugar de descartar la palabra. Así la barra siempre tiene un rango finito para pintar y entrar al scoring.

---

### Bug 1.1 — MEDIA: `drawKaraokeMonitor()` muta estado compartido de módulo (`karaokePitchP1/P2`) → punto y rastro parpadean

- **Ubicación:** `modules/karaoke.js` → `drawKaraokeMonitor()` (L197-218: `karaokePitchP1 = currentFreq`; `karaokePitchP2 = currentFreq2`).
- **Causa raíz:** `drawKaraokeMonitor` sobrescribe las variables de módulo `karaokePitchP1`/`karaokePitchP2` con los parámetros que recibe. Estas variables son estado compartido entre: (a) el bucle de grabación `loop()` que pasa valores reales detectados, (b) el loop de preview y los listeners de `timeupdate` en `script.js` (L354-361) que llaman con `-1, -1` cuando no está grabando, y (c) callbacks de carga de avatar (L761-768). Cuando un `timeupdate` (~4 Hz) se dispara entre frames del bucle de grabación, resetea el pitch a -1, haciendo que el punto desaparezca o salte entre valores.
- **Escenario:** Mientras el track se reproduce en preview (sin grabar), cada `timeupdate` reseta `karaokePitchP1/P2 = -1`. Al iniciar la grabación, el primer frame del bucle puede empezar con `-1` hasta que llega la primera detección.
- **Solución exacta:** No mutar estado de módulo dentro de `drawKaraokeMonitor`. Usar parámetros locales y pasar los valores directamente a `drawRegion()` y al rastro sin reescribir `karaokePitchP1/P2`. El estado de pitch detectado debe vivir solo en el bucle de grabación.

---

### Bug 1.2 — MEDIA: Detección de pitch asíncrona cada dos frames (`loopTick`) sin interpolación → punto salta entre valores

- **Ubicación:** `modules/karaoke.js` → `loop()` (L2416-2469).
- **Causa raíz:** `loopTick ^= 1` y `heavyFrame` limitan `detectPitch()` a un frame de cada dos (~30 fps efectivo, ~15 fps por voz en dúo por `duoPitchTurn`). Entre frames de detección, `karaokePitchP1` mantiene el último valor, pero como `detectPitch()` es asíncrono (worker con round-trip por mensaje), el valor nuevo llega con retardo variable. El punto se dibuja en cada rAF con el valor suavizado, pero la detección subyacente es irregular y con retardo, lo que se percibe como movimiento brusco o "tembloroso" del punto.
- **Escenario:** Modo dúo (cada voz detectada a la mitad de tasa) y cualquier grabación donde el worker tarde más de un frame en responder (`karaokeLoopBusy` se activa y se salta frames).
- **Solución exacta:** Mantener el último pitch válido detectado en una variable separada del estado de dibujo, y sincronizar el rAF con la resolución de `detectPitch()`. Considerar interpolar linealmente entre la última detección y la siguiente para suavizar el trayecto visual del punto.

---

### Bug 1.3 — MEDIA: El rastro usa `performance.now()` (tiempo real) pero se posiciona con escala musical (`pxPerMs`) → trazo desalineado con las notas

- **Ubicación:** `modules/karaoke.js` → `drawRegion()`, rastro (L629-657).
- **Causa raíz:** `pushPitch()` marca cada muestra con `t = performance.now()`. Luego la posición X del rastro se calcula como `dynLineX - age * pxPerMs` donde `age = now - entry.t`. Como los frames de detección no son uniformes (uno sí, uno no por `loopTick`), las marcas de tiempo del rastro son irregulares y el trazo entre puntos queda desalineado con las barras de notas, pareciendo errático o "desgarrado".
- **Escenario:** Rastro de pitch visible durante la grabación, especialmente a diferentes tasas de refresco o cuando el hilo principal está cargado.
- **Solución exacta:** Usar `currentTime` del reproductor (tiempo musical, en segundos) en lugar de `performance.now()` para las marcas del rastro, de modo que la posición X del trazo sea coherente con la escala horizontal de las barras.

---

### Bug 1.4 — BAJA/MEDIA: `smoothPitch` resetea a -1 en silencio, cortando el punto y el rastro de golpe

- **Ubicación:** `modules/karaoke.js` → `smoothPitch()` dentro de `drawKaraokeMonitor()` (L206-214).
- **Causa raíz:** Cuando `current <= 0` (silencio o detección fallida), `smoothPitch` retorna -1, borrando el valor suavizado previo. Al volver la voz, el punto "aparece de repente" desde -1 en lugar de transicionar suavemente. Se percibe como comportamiento errático del punto.
- **Escenario:** Pausas entre frases, respiraciones, o momentos donde el worker no detecta pitch por un frame.
- **Solución exacta:** Mantener el valor suavizado durante una ventana de gracia breve (p. ej. 200-300 ms) antes de resetear a -1, de modo que silencios momentáneos no borren el rastro ni hagan saltar el punto.

---

### Bug 2.4 — BAJA: Tolerancia fija de 30 centavos sin control de usuario → voces "casi afinadas" se muestran naranjas

- **Ubicación:** `modules/config.js` → `getPentagramTolerance()` (L356-361; default 30 cents) y `modules/karaoke.js` → `drawRegion()` (L515-516).
- **Causa raíz:** La tolerancia por defecto es 30 centavos (0.3 semitonos), bastante ajustada. No hay control de tolerancia en la UI de karaoke. Una voz que el usuario percibe como "en la nota" pero que está a 35-40 centavos se muestra como naranja (desafinada).
- **Escenario:** Usuarios con buena afinación pero no perfecta, o micrófonos con ligero desfase de frecuencia.
- **Solución exacta:** Exponer un control de tolerancia en la UI de karaoke (o en Config) y usarla en `evaluatePitchFrame()` en lugar de leer siempre el valor por defecto de `localStorage`.

---

### Bug 3.2 — MEDIA: `karaokeSelectedTrackBlob` puede ser URL remota y `mixKaraoke()` la vuelve a fetch → posible desajuste o error CORS

- **Ubicación:** `modules/karaoke.js` → `loadKaraokeSong()` (L2958-2994: `karaokeSelectedTrackBlob = urlAudioCloud`) y `mixKaraoke()` (L3161-3195: `fetch(trackFile, { mode: "cors" })`).
- **Causa raíz:** `urlAudioCloud = item.file_url || ...` puede ser un string URL remota. En `mixKaraoke()`, si es string, se hace un `fetch` nuevo. Esa descarga puede obtener una versión distinta o con cabeceras distintas a la que tiene el `<audio>` en memoria, y si CORS falla, la mezcla se aborta con error genérico.
- **Escenario:** Karaokes cuyo audio está en URL remota (Supabase Storage, R2, etc.) en lugar de Blob local.
- **Solución exacta:** Almacenar el `ArrayBuffer` decodificado de la pista en el momento de cargar el karaoke y reutilizarlo directamente en `mixKaraoke()` sin fetch adicional. Si es URL, asegurar que sea el mismo recurso y manejar errores de CORS con `toast()` informativo.

---

### Bug 3.3 — MEDIA: No hay timestamp compartido entre inicio de track y inicio de recorder → jitter de alineación en la mezcla

- **Ubicación:** `modules/karaoke.js` → `loop()` (L2384: `track.currentTime`) y `startKaraokeRecording()` (L2198 recorder, L2289 track.play).
- **Causa raíz:** El scoring y el monitor usan `track.currentTime`, pero el blob de voz grabado por `MediaRecorder` tiene su propio reloj independiente. No hay un "tiempo cero" compartido entre "cuando empezó el track" y "cuando empezó el recorder". Al mezclar desde `t=0` se asume alineación perfecta que no existe (jitter del navegador, tiempo de arranque del AudioContext, buffering de pista remota).
- **Escenario:** Mezcla final donde la voz suena ligeramente adelantada o atrasada incluso tras corregir Bug 3.1.
- **Solución exacta:** Capturar `track.currentTime` (o `performance.now()`) en el instante exacto de `recorder.start()` y usar ese offset para desplazar/recortar el blob de voz antes de mezclar.

---

### Riesgo adicional — BAJA: `window.syncKaraokeMonitor` referenciado pero no definido

- **Ubicación:** `script.js` (L355, L365) llama a `window.syncKaraokeMonitor(...)`. `ARQUITECTURA.md` (L194) dice que lo expone `karaoke.js`, pero no existe en `modules/karaoke.js`.
- **Causa raíz:** Referencia a una función global que nunca se asigna. El `typeof` check evita que rompa la app, pero es código muerto que indica una integración incompleta entre `script.js` y `karaoke.js`.
- **Solución exacta:** O definir `window.syncKaraokeMonitor` en `karaoke.js` (delegando a `drawKaraokeMonitor` con pitch actual) o eliminar las llamadas en `script.js`.

---

## 2. Mejoras Seguras (compatibles con el flujo actual)

### 5 Mejoras de alto impacto

**Mejora 1 — Reordenar inicio de pista y recorder (fix de Bug 3.1)**  
*Problema resuelve:* La voz queda desfasada respecto a la pista en el archivo mezclado.  
*Archivos que toca:* `modules/karaoke.js` → `startKaraokeRecording()`.  
*Compatibilidad:* No altera `?v=`, ni el phase vocoder, ni `AGENTS.md`. Solo cambia el orden de dos llamadas async dentro de la misma función. El `track.currentTime` sigue reiniciándose a 0 antes de `play()`, por lo que el monitor visual no se ve afectado.

**Mejora 2 — No forzar `pVal = -1` por bajo RMS (fix de Bug 2.1)**  
*Problema resuelve:* Usuarios con baja ganancia de mic ven la barra siempre azul aunque canten afinado.  
*Archivos que toca:* `modules/karaoke.js` → `loop()` (L2436-2438).  
*Compatibilidad:* El worker de `detectPitch` ya devuelve `-1` cuando no hay pitch válido; simplemente no se ataja antes por RMS. No toca DSP ni worklets.

**Mejora 3 — Búsqueda de nota objetivo por proximidad temporal (fix de Bug 2.2)**  
*Problema resuelve:* Notas cantadas adelantadas o retrasadas respecto a la letra se califican como afinadas si están cerca en el tiempo.  
*Archivos que toca:* `modules/karaoke.js` → `targetMidiAt()` (L970-1044) y `accumulateScore()` (L1046-1080).  
*Compatibilidad:* Mantiene la búsqueda binaria existente como primer paso; añade un fallback por proximidad. No rompe `karaoke-timings.js` ni el flujo de Estudio.

**Mejora 4 — No mutar `karaokePitchP1/P2` dentro de `drawKaraokeMonitor` (fix de Bug 1.1)**  
*Problema resuelve:* El punto y el rastro dejan de parpadear por resets accidentales desde `timeupdate` y preview.  
*Archivos que toca:* `modules/karaoke.js` → `drawKaraokeMonitor()` (L197-218).  
*Compatibilidad:* `drawKaraokeMonitor` sigue con la misma firma `(currentTime, currentFreq, currentFreq2)`. Solo deja de reescribir variables de módulo.

**Mejora 5 — Capturar offset de inicio recorder/track para compensar en mezcla (fix de Bug 3.3)**  
*Problema resuelve:* Alineación muestra-voz vs archivo mezclado, incluso tras la Mejora 1.  
*Archivos que toca:* `modules/karaoke.js` → `startKaraokeRecording()` y `mixKaraoke()`.  
*Compatibilidad:* No afecta el render en tiempo real ni el phase vocoder; solo añade un campo de offset al blob de voz antes del `OfflineAudioContext` de mezcla.

---

### 5 Optimizaciones de código

**Optimización A — Usar `currentTime` del reproductor en lugar de `performance.now()` para el rastro (fix de Bug 1.3)**  
*Problema resuelve:* Trazo de pitch desalineado con las barras de notas por marcas de tiempo irregulares.  
*Archivos que toca:* `modules/karaoke.js` → `drawRegion()` rastro (L629-657) y `pushPitch()` (L250-254).  
*Compatibilidad:* Cambio puramente de referencia de tiempo dentro del render; sin impacto en audio ni trabajo.

**Optimización B — Ventana de gracia antes de resetear `smoothPitch` a -1 (fix de Bug 1.4)**  
*Problema resuelve:* El punto no desaparece ni salta en silencios momentáneos entre frases.  
*Archivos que toca:* `modules/karaoke.js` → `smoothPitch()` (L206-214).  
*Compatibilidad:* Solo lógica de suavizado visual; sin tocar worker ni DSP.

**Optimización C — Inferir `end` faltante en palabras en lugar de descartarlas (fix de Bug 2.3)**  
*Problema resuelve:* Barras y scoring para palabras con `end` nulo en letras importadas.  
*Archivos que toca:* `modules/karaoke.js` → `drawRegion()` (L478-480) y `normalizeKaraokeSegments()` (L2673-2762).  
*Compatibilidad:* `normalizeKaraokeSegments` ya asigna `end` por defecto; esto refuerza ese comportamiento en el render.

**Optimización D — Exponer control de tolerancia de pentagrama en UI de karaoke (fix de Bug 2.4)**  
*Problema resuelve:* Usuarios pueden ajustar la exigencia de afinación sin tocar `localStorage` directamente.  
*Archivos que toca:* `modules/karaoke.js` (lectura de tolerancia en `drawRegion`), `modules/config.js` (`getPentagramTolerance` ya existe; solo se necesita un setter expuesto o un input en HTML).  
*Compatibilidad:* `getPentagramTolerance()` ya tiene caché en memoria (P15 de `AGENTS.md`); no hay lecturas síncronas de `localStorage` por frame.

**Optimización E — Eliminar referencia huérfana a `window.syncKaraokeMonitor`**  
*Problema resuelve:* Código muerto y posible confusión de integración entre `script.js` y `karaoke.js`.  
*Archivos que toca:* `script.js` (L355, L365) y opcionalmente `modules/karaoke.js` (definirla si se decide usar).  
*Compatibilidad:* `ARQUITECTURA.md` menciona esta función; al definirla o eliminarla se debe actualizar ese documento para mantener coherencia.

---

## 3. Plan de Acción Sugerido

Orden seguro, del más crítico al más simple, probando uno por uno:

1. **Aplicar Mejora 1 (reordenar `track.play()` antes de `recorder.start()`)** en `startKaraokeRecording()`.  
   *Prueba:* Grabar un karaoke, mezclar, y verificar que voz y pista empiezan al mismo tiempo en el WAV resultante.

2. **Aplicar Mejora 2 (no forzar `pVal = -1` por bajo RMS)** en `loop()`.  
   *Prueba:* Cantar con ganancia de mic baja; verificar que la barra se vuelve verde/naranja cuando se está afinado.

3. **Aplicar Mejora 3 (búsqueda de nota por proximidad temporal)** en `targetMidiAt()` y `accumulateScore()`.  
   *Prueba:* Cantar una nota correcta pero adelantada/retrasada respecto a la palabra activa; verificar que la barra se vuelve verde.

4. **Aplicar Mejora 4 (no mutar estado compartido en `drawKaraokeMonitor`)** y **Optimización A (tiempo musical para el rastro)**.  
   *Prueba:* Verificar que el punto y el rastro no parpadean ni se desalignan al alternar preview/grabación.

5. **Aplicar Mejora 5 (capturar offset recorder/track y compensar en mezcla)**.  
   *Prueba:* Mezclar y verificar alineación muestra-voz vs archivo, incluso con jitter de navegador.

6. **Aplicar Optimización B (ventana de gracia en `smoothPitch`)** y **Optimización C (inferir `end` faltante)**.  
   *Prueba:* Pausas entre frases no cortan el rastro; palabras sin `end` se pintan y califican.

7. **Aplicar Optimización D (control de tolerancia en UI)** y **Optimización E (eliminar `window.syncKaraokeMonitor` huérfano)**.  
   *Prueba:* Usuario puede ajustar tolerancia; sin referencias a funciones indefinidas en consola.

8. **Ejecutar `node scripts/check-versions.cjs` y `npm test`** para confirmar que el mapa de `?v=N` y las pruebas puras (`karaoke-scoring.js`, `karaoke-timings.js`) siguen pasando.  
   *Nota:* Esta auditoría es de solo lectura; ninguno de los cambios propuestos modifica archivos de worklets, ni el phase vocoder, ni las versiones de caché, por lo que `check-versions.cjs` no debería verse afectado.

---

## Cambios Aplicados (registro de implementación)

**Fecha de aplicación:** 2026-12-23  
**Archivos modificados:** `modules/karaoke.js`, `script.js`  
**Ningún archivo de worklet, phase vocoder o mapa `?v=` fue alterado.**

| # | Cambio | Archivo | Estado | Verificación |
|---|--------|---------|--------|--------------|
| 1 | Mejora 1: `track.play()` antes de `recorder.start()` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 2 | Mejora 2: no forzar `pVal = -1` por bajo RMS (P1 y P2) | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 3 | Mejora 3: búsqueda de nota por proximidad temporal en `targetMidiAt()` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 4 | Mejora 4: `drawKaraokeMonitor` no muta `karaokePitchP1/P2` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 5 | Optimización B: ventana de gracia (300 ms) en `smoothPitch` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 6 | Optimización C: inferir `end` faltante en palabras (`start + 0.3`) | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 7 | Mejora 5: capturar `karaokeVoiceStartOffset` y recortar voz en `mixKaraoke()` | `modules/karaoke.js` | ✅ Aplicado | `node --check` OK |
| 8 | Optimización E: eliminar llamadas a `window.syncKaraokeMonitor` huérfano | `script.js` | ✅ Aplicado | `node --check` OK |
| 9 | Revisar nivel de dificultad: tolerancia por defecto 30 → 60 centavos | `modules/config.js` | ✅ Aplicado | `node --check` OK |

**Verificaciones ejecutadas:**
- `node --check modules/karaoke.js` → OK (sin errores de sintaxis)
- `node --check script.js` → OK (sin errores de sintaxis)
- `node --check modules/config.js` → OK (sin errores de sintaxis)
- `node scripts/check-versions.cjs` → ✅ 91 referencias locales, 20 módulos versionados, mapas coherentes
- `node scripts/test-audio.mjs` → ✅ 24 pasados, 0 fallidos

**Pendientes (no aplicados en esta sesión):**
- Optimización A: usar `currentTime` del reproductor en lugar de `performance.now()` para el rastro (requiere cambio en `pushPitch()` y `drawRegion()`).
- Optimización D (complementaria): exponer control de tolerancia de pentagrama en UI de karaoke (requiere agregar un input/control en HTML y lectura en `drawRegion()`). El default ya se pasó de 30 a 60 centavos.

---