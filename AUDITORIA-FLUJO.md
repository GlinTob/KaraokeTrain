# AUDITORIA-FLUJO.md — Auditoría profunda de flujo y ciclo de vida

> Fecha: 2026-12-05 · Modo **solo lectura** original (skill `auditar-flujo`).
> **Actualización 2026-12-14** (auditoría cruzada con `AGENTS.md`/`ARQUITECTURA.md`): correcciones documentales H7, H23 y nuevo hallazgo H25. **Aplicado:** fix H1 (botón `convertirALineaAPalabraBtn` listener), H25 (opción b) en `script.js`, `config.js`, `karaoke.js`, `style.css` + alineación de `ARQUITECTURA.md` y `AGENTS.md`. **H2, H3, H5, H6, H7, H8, H9, H10, H11, H12, H19, B1–B9, M1–M6, A1–A7 aplicados** en `karaoke.js`, `estudio.js` y `vocal-gate-processor.js` (2026-12-14). **H26 (tapSyncParts no se guardan) aplicado** en `estudio.js` (3 cambios en `TapSyncManager`).
> **Actualización 2026-12-15 (plan de acción completo):** ✅ **APLICADOS H4, H13, H20, H21, H22, H23** y los hallazgos de la nueva auditoría: **A1** (`audioCtx` en `mixKaraoke`), **N1** (`setCurrentTapPart` sincroniza el Manager), **K1–K6** (watchdog, reentrada, cierre de contexto de captura, reset de suavizado, revokes/`loadedmetadata`), **E1–E6** (Tap-Sync: resume/sync, storage solo en éxito, restauración real, catch, teclado fuera de pestaña), **T1–T5** (afinador/cambiar-tono: reentrada, tokens de sesión, abort de arranque, guards de opciones), **V1–V3** (tokens de navegación, commit de stream en test de mic, previews de biblioteca), **M4–M10** y **A7** (checkbox "Repetir proceso a todos" + paso del flag). **Docs:** `UMBRAL_DB` −38→−32 en `AGENTS.md`/`ARQUITECTURA.md`. Verificado con `node --check` en todos los archivos tocados.
> **Actualización 2026-12-17 (2.ª ronda de auditoría de flujo, solo lectura → fixes aplicados):** ✅ **H17 cerrado de raíz** (`smoothPitch()` devuelve `-1` sin pitch; ver §1 H17) y aplicados **BUG-A..BUG-H + MEJORAS 1–3** (detalle en §5, `AGENTS.md` y `ARQUITECTURA.md` §9): revalidación de sesión en `tryFinalizeDuoVoice()` tras `combineDuoVoiceBlobs()`, contrato de error en `saveLibraryItemToSupabase`/`saveToLibrary`, corte del tono guía activo al iniciar el afinador, `startTapSync` conserva líneas/modo/fuente/sesión tras `clearStorage()`, tope por `nextStart` en `validarYCorregirTiempos`, regex `/\[?\s*KARAOKE\]?$/i`, guarda de subida manual (doble clic/limpiar) y candado compartido `reprocesandoKaraokes` en las 4 operaciones masivas. Verificado con `node --check` + `npm.cmd test` (2026-12-17).
> Contexto: `AGENTS.md` + `ARQUITECTURA.md` (índice completo). Verificación local: `node --check` (pasa en los 15 `.js`; valida sintaxis, no estructura).
> Alcance: dos auditorías en paralelo — **(A)** ciclo de vida de audio (`karaoke.js`, `audio-controller.js`, `audio-processor-worker.js`, worklets) y **(B)** vistas/estado/datos (`estudio.js`, `biblioteca.js`, `cambiar-tono.js`, `afinador.js`, `config.js`, `script.js`, `utils.js`), más cheques de reglas por grep.
>
> **Estado H1 (2026-12-14):** ✅ **APLICADO** en `script.js` — se restauró el `safeAdd("convertirALineaAPalabraBtn", "click", …)` y el `convertirLineaAPalabra()` ya no se ejecuta automáticamente en cada carga; solo se lanza al hacer clic en el botón. Verificado con `node --check script.js` (exit code 0).

---

## 1. Bugs y Riesgos Detectados (ordenados por gravedad)

### GRAVEDAD ALTA

**H1 — Botón muerto + toast fantasma en cada carga (estructura rota en `script.js`)** ✅ **APLICADO**
- **Ubicación:** `script.js` → handler `DOMContentLoaded` (línea 278) y bloque de safeAdds (líneas 534–631).
- **Estado actual (2026-12-14):** el `safeAdd("convertirALineaAPalabraBtn", "click", …)` fue restaurado; `convertirLineaAPalabra()` ya solo se ejecuta al hacer clic en el botón, no en cada carga. El bloque 550–631 (safeAdds restantes e `iniciarAplicacion()`) corre a nivel de módulo de forma intencional: `<script type="module">` es defer, `safeAdd` es idempotente y `initSettings` tiene guarda. Verificado con `node --check script.js` (exit code 0).
- **Nota histórica (estado previo, corregido):** antes faltaba la apertura `safeAdd(...)`, `convertirLineaAPalabra()` se ejecutaba en cada carga (toast fantasma) y el botón `convertirALineaAPalabraBtn` estaba sin listener.

**H2 — Falta re-validación de sesión tras el último `await` de arranque de grabación** ✅ **APLICADO**
- **Ubicación:** `modules/karaoke.js` → `startKaraokeRecording()` — líneas **1484–1523**.
- **Causa raíz:** el último chequeo `sesionInicio !== karaokeStartSession` está en la línea 1484, **antes** de `await track.play()` (1492, verificado). Si `destroyKaraoke()` o un segundo arranque llegan durante ese await (ventana real: salir del tab justo al iniciar), la función continúa: pone estado "🎤 ¡Grabando!" (1514), `karaokeRecordingActive = true` (1520) sin grabadora viva y re-armea `programarLoop()` (1523).
- **Solución exacta:** tras la línea 1496 (cierre del `try` de play), añadir `if (sesionInicio !== karaokeStartSession) throw abortKaraokeStartError();`.
- **Estado actual (2026-12-14):** aplicado — re-check de sesión tras `await track.play()`. Verificado con `node --check modules/karaoke.js`.

**H3 — Doble arranque por `restartKaraokeRecording()` sin guard → fuga de stream de micrófono** *(posible, alta probabilidad en uso normal)*
- **Ubicación:** `modules/karaoke.js` → `restartKaraokeRecording()` (1824–1846, verificado: sin ningún guard) y `startKaraokeRecording()` (1130–1237).
- **Causa raíz:** "Iniciar" se deshabilita síncrono (1151) pero "Reiniciar" no se deshabilita ni tiene reentrada. Dos arranques concurrentes comparten `karaokeStream`/`karaokeStream2`: si el arranque S1 resuelve su `getUserMedia` después de que S2 asignó el stream (1235), S1 pisa la referencia de S2, su `catch` (1531) detiene el stream equivocado y el stream de S2 queda **huérfano (LED de mic encendido)**; el catch de S1 además cierra el AudioContext que S2 está usando (1536).
- **Solución exacta:** flag `let karaokeStartInFlight = false;` — al inicio de `startKaraokeRecording()`: `if (karaokeStartInFlight) return; karaokeStartInFlight = true;` y envolver el cuerpo en `try { … } finally { karaokeStartInFlight = false; }`. Cubre Iniciar, Reiniciar y cualquier llamador externo.

**H4 — XSS almacenado en "Convertir karaokes existentes" (nombres sin escapar)**
- **Ubicación:** `modules/estudio.js` → bloque de estadísticas — líneas **3457–3466** (sink `sinVozListEl.innerHTML`; verificado línea 3466: `sinVozNombres.map((n) => "• " + n)`).
- **Causa raíz:** los nombres de karaoke (`p.karaoke.name` desde Supabase) se interpolan crudos. La BD `library` es compartida entre usuarios: un nombre malicioso subido por cualquiera se inyecta en el navegador de otro. El nombre **no se sanitiza al subir** (`biblioteca.js:556` guarda `name: baseName` originales); `biblioteca.js` sí usa `escapeHTML` al pintar tarjetas, pero este sink no.
- **Solución exacta:** cambiar a `sinVozNombres.map((n) => "• " + escapeHTML(n))` — `escapeHTML` ya está importado en `estudio.js:10` (verificado).

### GRAVEDAD MEDIA

**H5 — `mixKaraoke()` deshabilita el botón tarde: mezclas concurrentes**
- **Ubicación:** `modules/karaoke.js` → `mixKaraoke()` — líneas **2319–2371**.
- **Causa raíz:** las esperas de 2 s (`karaokeBlobReadyPromise`, 2324) y hasta 10 s del dúo (2333) ocurren **antes** de `btn.disabled = true` (2368). Dos ejecuciones simultáneas: la segunda revoca la objectURL de la primera (`karaokeMixUrl`, 2545) dejando roto el `<audio>`/link ya renderizados, y se renderiza dos veces.
- **Solución exacta:** al inicio de `mixKaraoke()`, guard `if (btn?.disabled) return;` + `btn.disabled = true` de inmediato; envolver el cuerpo en `try/finally` (el `finally` existente en 2594 ya re-habilita), moviendo los `return` tempranos (2342–2362) dentro de ese try.

**H6 — `loadKaraokeSong()` no comprueba grabación en curso** ✅ **APLICADO**
- **Ubicación:** `modules/karaoke.js` → `loadKaraokeSong()` — 2174–2183.
- **Causa raíz:** cambiar de tema con la toma grabando pausa la pista y llama `discardKaraokeVoicePreview()` mientras el MediaRecorder sigue vivo; el `onstop` posterior construye el blob con chunks de la sesión vieja y "Mezclar" combina **voz vieja + pista nueva** (el bug que el comentario de 999–1002 dice prevenir). Tampoco aborta arranques en vuelo (no incrementa `karaokeStartSession`).
- **Solución exacta:** al inicio de `loadKaraokeSong(id)`, antes de `limpiarVariablesMonitor()`:
  `if (karaokeRecordingActive || (karaokeMediaRecorder && karaokeMediaRecorder.state !== "inactive")) { stopKaraokeRecording(); await Promise.race([karaokeBlobReadyPromise, new Promise(r => setTimeout(r, 2000))]); } karaokeStartSession++;`
- **Estado actual (2026-12-14):** aplicado — parada de toma activa + `karaokeStartSession++` al inicio. Verificado con `node --check modules/karaoke.js`.

**H7 — `loadVocalGateProcessor(ctx, 4000)` ignora el timeout**
- **Ubicación:** `modules/karaoke.js:948` vs `modules/worklets.js:142` (`loadVocalGateProcessor(audioContext)` solo toma 1 parámetro; `addModuleOnce` hardcodea 15 s en línea 99; verificado).
- **Causa raíz:** la intención documentada (karaoke.js 946–947: "4 s: la vista previa es interactiva") no se aplica: si `addModule` cuelga, la vista previa de voz tarda 15 s en publicarse.
- **Solución exacta:** en `worklets.js`: `export async function loadVocalGateProcessor(audioContext, timeoutMs = 15000)` y `return addModuleOnce(audioContext, url, PROCESSOR_NAMES.vocalGate, timeoutMs);`; en `addModuleOnce(audioContext, url, processorName, timeoutMs = 15000)` usar el parámetro en el `setTimeout` de la línea 99. `?v=3` intacto; los llamadores sin 2.º argumento (`karaoke.js:816` y `:2512`) no se ven afectados. Nota: `cambiar-tono.js` **no** llama esta función (solo usa `loadPitchShifterProcessor`).

**H8 — Watchdog del dúo degrada a P1 aunque P2 esté activo y pueda llegar** ✅ **APLICADO**
- **Ubicación:** `modules/karaoke.js` → `scheduleFinalizeWatchdog()` — 1083–1106.
- **Causa raíz:** si tras 8 s llega solo P1 pero `karaokeDuoP2Active` es true (P2 tardío), la primera rama (1090) publica P1 como final y pone `karaokeDuoCombined = true`; cuando llegue el `onstop` de P2, `tryFinalizeDuoVoice()` (1043) sale por `karaokeDuoCombined` → **la voz P2 se pierde**. Además, si ambos blobs existen pero sin combinar, ninguna rama coincide y el watchdog expira sin hacer nada.
- **Solución exacta:** en 1090 cambiar la condición a `if (karaokeRecordedBlob && !karaokeRecordedBlob2 && !karaokeDuoP2Active)`; añadir rama final `else if (karaokeRecordedBlob && karaokeRecordedBlob2 && !karaokeDuoCombined) { tryFinalizeDuoVoice(); }`; si `karaokeDuoP2Active && !karaokeRecordedBlob2`, reprogramar el watchdog 8 s más antes de degradar.
- **Nota:** En AGENTS.md 2026-12-15 se refiere a este fix como **K6** (K6≡H8). `karaokeWatchdogReintentos` reseteado al iniciar grabación.

**H9 — Sin watchdog en modo NO dúo** ✅ **APLICADO**
- **Ubicación:** `modules/karaoke.js` → `stopKaraokeRecording()` — 1733–1738.
- **Causa raíz:** `scheduleFinalizeWatchdog()` solo se llama si `karaokeDuoSplitMode`. Si el `onstop` de un MediaRecorder solo no llega, `releaseKaraokeCaptureStreams()` nunca se ejecuta → tracks del mic abiertos (LED encendido) hasta cerrar la pestaña, y el blob nunca se publica.
- **Solución exacta:** quitar el `else if (karaokeDuoSplitMode)` de la línea 1735 y extender el watchdog al modo no-dúo (misma lógica: sin blob a los 8 s y sin recorders → liberar streams y avisar).
- **Nota:** En AGENTS.md 2026-12-15 se refiere a este fix como **K1** (K1≡H9).

**H10 — `loop()` no revalida la sesión tras los `await detectPitch`**
- **Ubicación:** `modules/karaoke.js` → `loop()` — 1574–1668 (awaits en 1625/1637).
- **Causa raíz:** tras "Detener → Iniciar" rápido, la cadena vieja puede reanudarse tras su await sin comprobar `sesion`: pone `karaokePitchLoopRafId = null` (1659) sobre el id de la cadena nueva y su `finally` (1666) pone `karaokeLoopBusy = false` mientras el loop nuevo está en vuelo → puede entrar un segundo `loop()` concurrente (detección de pitch duplicada, el bug FIX #9 quería evitar).
- **Solución exacta:** tras cada `await` de detectPitch añadir `if (sesion !== karaokeLoopSession) return;`, y cambiar el finally a `finally { if (sesion === karaokeLoopSession) karaokeLoopBusy = false; }`.

**H11 — Afinador: al pulsar "Detener" mueren los handlers de nota objetivo/dificultad**
- **Ubicación:** `modules/afinador.js` → `AfinadorVisual.destroy()` — **853–856** (verificado), invocado por `stopAfinador()` (1097–1100) → `toggleRecording()` rama stop (905).
- **Causa raíz:** el FIX #15 nulifica `targetNote.onchange` y `afinadorDifficulty.onchange` en `destroy()` pensando en handlers "apilados", pero `bindAfinadorSelectors()` (1030–1039) usa **asignación** (`onchange =`), que nunca apila. Como `destroy()` también corre en el stop normal, tras "Detener" cambiar la nota objetivo ya no dispara `onTargetNoteChanged()` (mensaje + tono guía) hasta re-entrar al tab o volver a pulsar Iniciar. `repeatGuideBtn` sí sobrevive.
- **Solución exacta:** eliminar las líneas 853–856 de `destroy()` (los closures ya no apilan y todos guardan con `if (afinadorVisual)` / `?.`), o llamar `bindAfinadorSelectors()` tras el `destroy()` en `stopAfinador()`.

**H12 — Carrera en `testMicrophone` por doble clic (sin token de sesión)**
- **Ubicación:** `modules/config.js` → `testMicrophone()` — 764–841.
- **Causa raíz:** no hay token tipo `recordingSession` (el patrón que sí usa `afinador.js:932-1009`). Doble clic en "Probar": la 2ª llamada ejecuta `stopMicTest` (aún sin `state.stream` → no limpia nada) y **ambas resoluciones sobrescriben** `state.stream/audioContext/analyser/animationId/timeoutId` (783–823) → posible rAF huérfano, stream/contexto sin cerrar, auto-stop de 5 s apuntando al estado cruzado.
- **Solución exacta:** `const sesion = ++micTestSession[micNumber];` al inicio y verificar `sesion === micTestSession[micNumber]` tras cada `await` (mismo molde que afinador).

**H13 — `editarTiempoPalabraTap` falla en silencio (comentario falso)**
- **Ubicación:** `modules/estudio.js` → `editarTiempoPalabraTap()` — 427–429.
- **Causa raíz:** `if (… !tapSyncManager.validateState()) return; // "Ya mostró el error"` — `validateState()` (181–183) solo retorna boolean **sin mostrar nada**, y el `toast` real de la 431–433 queda inalcanzable. Sin sesión activa, clic en "Aplicar" → nada ocurre.
- **Solución exacta:** eliminar el guard 427–429 (la validación posterior ya cubre el caso) o agregar el `toast` ahí.

### GRAVEDAD BAJA

**H14 — Llamada muerta a `tryFinalizeDuoVoice()` en el onstop de P1**
- **Ubicación:** `modules/karaoke.js:1420` (verificado).
- **Causa raíz:** se ejecuta ANTES de `karaokeMediaRecorder = null` (1425), y `tryFinalizeDuoVoice` (1042) hace `if (karaokeMediaRecorder || karaokeMediaRecorder2) return;` → **siempre sale sin hacer nada**; el trabajo real lo hace la línea 1428.
- **Solución exacta:** eliminar la llamada de la línea 1420 (y su comentario); dejar solo la de 1428.

**H15 — `return` de "voz en silencio" deja mensaje de progreso huérfano en `mixKaraoke`**
- **Ubicación:** `modules/karaoke.js:2411` (dentro del try de 2378).
- **Causa raíz:** sale tras escribir en `resultDiv` "Esto puede tardar unos segundos..." (2374) sin limpiarlo → mensaje de espera permanente.
- **Solución exacta:** antes de ese `return`, `if (resultDiv) resultDiv.innerHTML = "";`.

**H16 — `karaokeRecordedBlob` puede anularse a mitad de `mixKaraoke`** *(posible)*
- **Ubicación:** `modules/karaoke.js:2364` (trackFile se copia a local) vs **2402** (`karaokeRecordedBlob.arrayBuffer()` lee la variable de módulo).
- **Causa raíz:** si en el intervalo (fetch/decode) otro flujo llama `discardKaraokeVoicePreview()` (p. ej. `loadKaraokeSong` de otro tema), 2402 lanza `TypeError` → error genérico "Hubo un error al mezclar".
- **Solución exacta:** capturar `const voiceBlob = karaokeRecordedBlob;` junto a `trackFile` (2364) y usarlo en 2357/2402.

**H17 — Punto del pentagrama congelado / `smoothedPitch*` no se limpian en el toggle** ✅ **APLICADO (2026-12-17, causa raíz)**
- **Ubicación:** `modules/karaoke.js` → `drawKaraokeMonitor()` 147–155 y `toggleKaraokeDuoSplitMode()` 108–111.
- **Causa raíz:** `smoothPitch()` devolvía `stored` cuando `current <= 0` → en silencio el punto se quedaba pegado en la última nota y el rastro seguía plano (el toggle ya limpiaba `smoothedPitchP1/P2` desde el 2026-12-15).
- **Solución exacta:** en `toggleKaraokeDuoSplitMode`, añadir `smoothedPitchP1 = -1; smoothedPitchP2 = -1;` junto a los resets (aplicado 2026-12-15, líneas 110–111). **Causa raíz (BUG-E, 2026-12-17):** `smoothPitch()` devuelve `-1` cuando `typeof current !== "number" || current <= 0` (línea 149), de modo que el punto se oculta (`pVal > 0` en `drawRegion`) y `pushPitch` inserta `null` cortando el rastro.

**H18 — `smoothedPitchSolo` es código muerto**
- **Ubicación:** `modules/karaoke.js:26` y `2617`.
- **Solución exacta:** eliminar ambas líneas (se declara y resetea pero nunca se lee).

**H19 — Cierre síncrono del AudioContext con recorder aún finalizando** *(posible, solo no-dúo con mic 2)* ✅ **APLICADO**
- **Ubicación:** `modules/karaoke.js` → `stopKaraokeRecording()` 1740–1743.
- **Causa raíz:** en no-dúo con mic2, `streamParaGrabar` nace de `createMediaStreamDestination` de `karaokePitchDetectionAudioCtx` (1309); cerrar el contexto con `pendingA = true` puede terminar el track antes de vaciar el buffer del MediaRecorder (depende del navegador).
- **Solución exacta:** cerrar el contexto dentro del `onstop` del recorder P1 (junto a `releaseKaraokeCaptureStreams()`), o `if (!pendingA) close()` en `stopKaraokeRecording()`.
- **Estado actual (2026-12-14):** aplicado — el cierre del contexto se movió al `onstop` del recorder P1. Verificado con `node --check modules/karaoke.js`.

**H20 — `loadAvailableMics` triplicado en el arranque** ✅ **APLICADO**
- **Ubicación:** `script.js` (arranque vía `initSettings` → `config.js:344`, y llamada redundante en `script.js` nivel de módulo).
- **Estado actual (2026-12-15):** se eliminó la llamada redundante a `loadAvailableMics()` del bloque inicial de `script.js` (ahora solo la hace `initSettings()` al final, y `showTab` al entrar al tab Config). Quedan las dos llamadas intencionales. Verificado con `node --check script.js`.

**H21 — Bandera `libraryStoppingIntencionalmente` puede tragar un error real** ✅ **APLICADO**
- **Ubicación:** `modules/biblioteca.js`.
- **Estado actual (2026-12-15):** la bandera se eliminó; los handlers `ended`/`error` de `playLibraryItem` ahora usan identidad (`if (libraryAudioPlayer !== audio) return;`). `stopLibraryAudio` ya no pone la bandera en true. Verificado con `node --check modules/biblioteca.js`.

**H22 — Código muerto menor en Tap-Sync** ✅ **APLICADO**
- **Ubicación:** `modules/estudio.js`.
- **Estado actual (2026-12-15):** se eliminó `restaurarTapSyncDesdeSession()` (código muerto, sin llamadores). Verificado con `node --check modules/estudio.js`.

**H23 — `alert()` en vez de `toast()`** ✅ **APLICADO**
- **Ubicación:** todos los archivos del plan.
- **Estado actual (2026-12-15):** 0 `alert()` restantes en el código. Se migraron por lotes: `cambiar-tono.js` (14), `afinador.js` (1), `config.js` (1), `estudio.js` (1); los de `karaoke.js` ya se habían migrado el 2026-12-14. Verificado con `grep alert\(` (0 coincidencias activas).

**H25 — `karaokeLiveLyrics`: DOM faltante (feature muerta)** *(detectado en la auditoría cruzada; **opción b aplicada**)*
- **Ubicación:** referencias en `script.js` (`applyKaraokeTheme`, antes 323–335), `config.js` → `inicializarEscenarioDesdeMemoria()` (antes 284–286 y 293–296), `karaoke.js:2169` (comentario falso) y listener `karaokeThemeChanged` de `karaoke.js` (antes 2682–2686); listado como ID existente del tab Karaoke en `ARQUITECTURA.md` §4.2.
- **Causa raíz:** el contenedor teleprompter **no existe en `index.html`** (grep 0 en HTML; el fallback `.karaoke-lyrics` solo existía en `style.css`). Las referencias estaban guardadas con `if (…)` → nunca crasheaban, pero `applyKaraokeTheme()` era un no-op silencioso, el tema del escenario no se aplicaba a ningún contenedor DOM y el comentario de `karaoke.js:2169` («el contenedor está oculto (display: none)») era falso: no estaba oculto, **no existía**.
- **Solución exacta (opción b, aplicada 2026-12-14):** borrar `allKaraokeThemes` + `applyKaraokeTheme()` (`script.js`), el lookup del contenedor y el bloque `if (contenedorKaraoke)` (`config.js`), el comentario falso (`karaoke.js:2169`) y el bloque `live` del listener (`karaoke.js`); quitar `karaokeLiveLyrics` de `ARQUITECTURA.md` §4.2; borrar el CSS muerto `.karaoke-lyrics` / `.karaoke-live-line` / `.karaoke-palabra-*` (`style.css`, antiguo bloque 1663–1728). Se **conserva** la función no-op `cargarLetrasEnMonitor()` (5 call sites + import en `estudio.js`). Verificado con `node --check` tras los cambios.

**H26 — `tapSyncParts` no se guardan correctamente (P1/P2/DUO se pierden al aplicar TAPS)**
- **Ubicación:** `modules/estudio.js` → clase `TapSyncManager` — métodos `recordTap()` (~227), `saveToStorage()` (~108), `finish()` (~288).
- **Causa raíz:** tres desincronizaciones entre el estado del Manager (`this.tapSyncParts`) y las variables legacy (`tapSyncParts`):
  1. `recordTap()` actualiza `this.tapSyncParts` pero **no llama a `syncToLegacy()`** → legacy queda vacío.
  2. `saveToStorage()` llama a `syncFromLegacy()` **antes de guardar** → sobrescribe el estado correcto del Manager con el legacy incorrecto.
  3. `finish()` no sincroniza legacy al terminar → `finishTapSync()` lee `tapSyncParts` (legacy) y encuentra valores por defecto "P1".
- **Consecuencia:** al pulsar "Aplicar TAPS", `finishTapSync()` (líneas 2986, 3009, 3031) lee `tapSyncParts[lineIndex] || "P1"` → **todos los taps se guardan como P1**, ignorando los cambios a P2/DUO hechos con teclas 1/2/3.
- **Solución exacta (3 cambios quirúrgicos):**
  1. `recordTap()`: añadir `this.syncToLegacy();` tras actualizar `this.tapSyncParts` y antes de `saveToStorage()`.
  2. `saveToStorage()`: **eliminar** la llamada a `this.syncFromLegacy();` (usar estado del Manager directamente).
  3. `finish()`: añadir `this.syncToLegacy();` al final, antes de `return true;`.
- **✅ APLICADO (2026-12-14):** los 3 cambios en `modules/estudio.js`. Verificado con `node --check modules/estudio.js` (exit code 0).

---

**B1 — `ensureTextLineTimings` destruye tiempos reales cuando `track.duration` no está listo**
- **Ubicación:** `modules/karaoke.js` → `ensureTextLineTimings()` (~línea 2161) y llamadas en `loadKaraokeSong()` (~2295/2332) y `renderKaraokeLyrics()` (~2712).
- **Causa raíz:** `ensureTextLineTimings()` revisa `span >= 0.8` para decidir si conserva los tiempos originales. Si el track aún no tiene `duration` válida (`NaN` o `0`), entra en la rama de **repartición uniforme** y sobreescribe todos los tiempos reales calculados por el analizador. En `loadKaraokeSong()` se llama **antes** de que `track.load()` dispare `loadedmetadata`.
- **Consecuencia:** karaokes cargados muestran barras todas del mismo ancho/distribución, ignorando los tiempos reales guardados.
- **Solución:** (1) Añadir guarda temprana en `ensureTextLineTimings`: si `totalDuration` no es finito o <= 1, devolver `segments` tal cual. (2) Eliminar la llamada prematura en `loadKaraokeSong()` antes de `loadedmetadata` (el listener `{once: true}` ya lo hace correctamente cuando la duración está disponible).
- **✅ APLICADO (2026-12-14):** guarda temprana + eliminación de llamada prematura. `node --check modules/karaoke.js` pasa.

**B2 — Los 3 flujos (taps, conversión lote, auditoría) no refrescan el monitor tras guardar**
- **Ubicación:** `modules/estudio.js` → `finishTapSync()` (~3125), `convertirKaraokesLineaAPalabraExistentes()` (~3738), `auditarYCorregirKaraokesExistentes()` (~4172).
- **Causa raíz:** tras `updateLibraryItemsFromSupabase()` no se llama `renderKaraokeLyrics(karaokeSegments)`. Solo `convertirLineaAPalabra()` lo hace (línea ~3999).
- **Consecuencia:** tras aplicar TAPS o convertir/auditar en lote, el monitor del pentagrama sigue mostrando el karaoke anterior (o en blanco). El usuario debe recargar manualmente el tema.
- **Solución:** tras cada `updateLibraryItemsFromSupabase()` exitoso, llamar `renderKaraokeLyrics(karaokeSegments)`.
- **✅ APLICADO (2026-12-14):** 3 llamadas añadidas en `modules/estudio.js`. `node --check modules/estudio.js` pasa.

**B3 — `ensureTextLineTimings` puede destruir los ajustes de `retimeLinesToVoicedSpan`**
- **Ubicación:** `modules/karaoke.js` → `ensureTextLineTimings()` y `modules/estudio.js` → `convertirLineaAPalabra()` (~3999).
- **Causa raíz:** `analyzePitchForTimedWords()` llama a `retimeLinesToVoicedSpan()` que ajusta `start`/`end` al tramo realmente cantado. Luego `renderKaraokeLyrics()` → `ensureTextLineTimings()` puede destruir ese ajuste fino si el span total es < 0.8s.
- **Solución:** La guarda temprana de B1 (si no hay duración válida, no repartir) mitiga este caso. Además, `convertirLineaAPalabra()` pasa segmentos con `trimLineSilence: false` (ya recortado), por lo que el span suele ser >= 0.8.
- **✅ APLICADO (2026-12-14):** vía guarda de B1.

**B4 — `drawRegion`: baseline del texto de palabra inconsistente**
- **Ubicación:** `modules/karaoke.js` → `drawRegion()` (~línea 314).
- **Causa raíz:** `ctx.fillText(..., x + width / 2, y + 5)` usa un offset fijo de 5px. Para notas muy altas (cerca del borde superior del staff) el texto puede recortarse; para notas bajas, solaparse con la línea inferior.
- **Solución:** Offset dinámico `y + Math.min(h / 2 + 2, pHeight / 2 - 2)` que centra el texto dentro de la barra y limita el desplazamiento según la altura de la región.
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B5 — `getActiveSegmentIndex`: límites inclusivos ambiguos**
- **Ubicación:** `modules/karaoke.js` → `getActiveSegmentIndex()` (~línea 1846).
- **Causa raíz:** `currentTime <= en` hace que si dos segmentos comparten el límite (`end` de uno = `start` del siguiente), `findIndex` devuelve siempre el primero.
- **Solución:** Cambiar a `currentTime < en` (end excluyente). El último segmento sigue manejado por el paso 3 (quedarse en el último si no hay activo).
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B6 — `groupFlatWordsIntoSegments`: `hasRealStart` frágil**
- **Ubicación:** `modules/karaoke.js` → `groupFlatWordsIntoSegments()` (~línea 2062).
- **Causa raíz:** `(w.start || 0) !== 0` considera que una palabra que empieza exactamente en `t=0` (inicio de canción) no tiene tiempo real, disparando la repartición uniforme con `step=0.5` y destruyendo el tiempo real 0.
- **Solución:** Cambiar a `Number.isFinite(w.start) && w.start > 0` para considerar solo tiempos positivos como "reales".
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B7 — Palabras no centradas verticalmente en las barras del pentagrama**
- **Ubicación:** `modules/karaoke.js` → `drawRegion()` (~línea 314).
- **Causa raíz:** `ctx.textBaseline = "alphabetic"` sitúa Y en la línea base del texto (parte inferior de las letras mayúsculas), no en el centro de la barra. El texto queda desalineado verticalmente respecto al rectángulo de la barra.
- **Consecuencia:** las palabras no quedan centradas dentro de sus barras en el pentagrama.
- **Solución:** Cambiar a `ctx.textBaseline = "middle"` y usar `y` directamente (centro de la barra) como coordenada Y del texto.
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B8 — Karaokes ya hechos no aparecen palabra por palabra en el pentagrama**
- **Ubicación:** `modules/karaoke.js` → `ensureTextLineTimings()` y `normalizeKaraokeSegments()`.
- **Causa raíz (B8a):** `ensureTextLineTimings` solo verificaba `span >= 0.8` de los segmentos para decidir si conservar tiempos reales. Si los segmentos tenían `start: 0` pero las palabras individuales tenían tiempos distintos, el span era 0 y entraba en repartición uniforme, destruyendo los tiempos reales. (B8b) `normalizeKaraokeSegments` no creaba `words[]` para segmentos que no los tenían, dibujando cada segmento como una sola barra en lugar de palabra por palabra.
- **Consecuencia:** karaokes ya hechos muestran barras incorrectas o una sola barra por segmento en lugar de barras individuales por palabra.
- **Solución (B8a):** `ensureTextLineTimings` ahora también verifica si las palabras individuales tienen starts variados (`hasVariedWordTimes`) antes de decidir repartir uniformemente. (B8b) `normalizeKaraokeSegments` ahora divide el texto del segmento en palabras individuales cuando `seg.words` está vacío, asignando tiempos proporcionales dentro del rango del segmento.
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B9 — Punto de voz sin feedback de afinación en karaokes palabra por palabra**
- **Ubicación:** `modules/karaoke.js` → `drawRegion()` (~línea 349).
- **Causa raíz:** El punto de voz siempre se dibujaba con el color del rastro (trail color), sin indicar si el usuario está afinado con la palabra activa. El usuario no tenía feedback visual inmediato de si su nota coincidía con la nota objetivo.
- **Consecuencia:** En karaokes convertidos a modo palabra por palabra, el punto de voz aparecía siempre del mismo color, sin diferenciar entre nota correcta e incorrecta.
- **Solución:** Durante el loop de palabras, se rastrea la palabra activa y su estado `isCorrect`. El punto de voz ahora se colorea: verde (`#22c55e`) si está afinado, naranja (`#f59e0b`) si está desafinado, color del trail si no hay palabra activa de referencia. Además, se dibuja un pequeño indicador debajo del punto mostrando la nota objetivo.
- **✅ APLICADO (2026-12-14):** `node --check modules/karaoke.js` pasa.

**B10 — Los micrófonos captan mucho ruido ambiente** ✅ **APLICADO (2026-12-14)**
- **Ubicación:** `modules/karaoke.js` (MIC_SILENCE_THRESHOLD, pitchInputGain, loop de pitch) y `modules/vocal-gate-processor.js` (UMBRAL_DB).
- **Estado anterior (antes del fix):** cuatro factores hacían que el ruido ambiente se captara como si fuera voz:
  1. `MIC_SILENCE_THRESHOLD = 0.005` era demasiado bajo: las barras de nivel mostraban ruido como sonido.
  2. `pitchInputGain.gain.value = 3` amplificaba 3x el ruido ambiente en el análisis de pitch, provocando notas fantasma en silencio.
  3. No había umbral de RMS antes de llamar a `detectPitch`: se intentaba detectar pitch incluso con solo ruido de fondo.
  4. `UMBRAL_DB = -38` en el vocal-gate era bajo: el ruido ambiente apenas se atenuaba en el mix final.
- **Consecuencia:** el usuario oía y veía ruido ambiente constante, y el analizador de pitch mostraba notas incluso sin cantar.
- **Estado actual (tras fix 2026-12-14):**
  1. `MIC_SILENCE_THRESHOLD` subido de 0.005 a 0.015.
  2. `pitchInputGain` bajado de 3 a 2 (P1 y P2).
  3. Añadido `PITCH_RMS_THRESHOLD = 0.01` y función `quickRms()`: si el RMS del mic está por debajo, no se llama a `detectPitch` (se asigna -1 directamente).
  4. `UMBRAL_DB` del vocal-gate subido de -38 dB a -32 dB: el ruido ambiente se atenúa más en el mix (ver `vocal-gate-processor.js:27`).
- **Verificación:** `node --check modules/karaoke.js` y `node --check modules/vocal-gate-processor.js` pasan.

---

**A1 — `flattenKaraokeWords` deja `renglon: null` en palabras sin renglón declarado**
- **Ubicación:** `modules/estudio.js` → `flattenKaraokeWords()` (~línea 2002-2008).
- **Causa raíz:** Cuando `todasConRenglon` es true (todas las palabras tienen campo renglon), las palabras que tienen `renglon: null` no se reasignan. En `groupWordsToKaraokeSegments`, `w.renglon || 1` convierte `null` en `1`, mezclando palabras de distintas líneas en el segmento 1.
- **Consecuencia:** karaokes con letras planas (sin renglón explícito en todas las palabras) se agrupan incorrectamente, mezclando líneas distintas en un mismo segmento.
- **Solución:** Añadir rama `else` que asigne renglones basados en gaps temporales (>1.5s) para palabras sin renglón, incluso cuando `todasConRenglon` es true.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A2 — `validarYCorregirTiempos` no garantiza `end > start` al final**
- **Ubicación:** `modules/estudio.js` → `validarYCorregirTiempos()` (~línea 1747).
- **Causa raíz:** Los ajustes independientes de `start` (paso 5) y `end` (paso 6) pueden dejar una palabra con `end <= start` tras las correcciones.
- **Consecuencia:** palabras con duración negativa o cero, barras invisibles o invertidas en el pentagrama.
- **Solución:** Añadir paso 9 de saneamiento final que verifique `end > start` para todas las palabras y corrija con `end = start + MIN_DUR` si es necesario.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A3 — `groupWordsToKaraokeSegments` no valida `end > start` en palabras normalizadas**
- **Ubicación:** `modules/estudio.js` → `groupWordsToKaraokeSegments()` (~línea 1546).
- **Causa raíz:** Si `w.end` existe pero es menor o igual que `w.start`, se usa tal cual sin validación.
- **Consecuencia:** segmentos con palabras de duración negativa o cero.
- **Solución:** Añadir saneamiento en el mapeo de palabras normalizadas: si `end <= start`, forzar `end = start + 0.3`.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A4 — `auditarYCorregirKaraokesExistentes` no actualiza `tapModeStyle` tras corregir**
- **Ubicación:** `modules/estudio.js` → `auditarYCorregirKaraokesExistentes()` (~línea 4200).
- **Causa raíz:** Al guardar los tiempos corregidos, no se actualiza `tapModeStyle`. Un karaoke en modo "línea" con tiempos corregidos por palabra sigue marcado como "línea".
- **Consecuencia:** el karaoke sigue siendo tratado como modo línea en flujos futuros, aunque ya tenga tiempos precisos por palabra.
- **Solución:** Al guardar, establecer `tapModeStyle: "palabra"` si el valor anterior era "línea".
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A5 — `descargarBackupKaraokes` omite campos críticos**
- **Ubicación:** `modules/estudio.js` → `descargarBackupKaraokes()` (~línea 2078).
- **Causa raíz:** El payload de backup solo incluye `id, name, lyrics, transcription, isSincronizada, isReadyKaraoke, tapModeStyle`. Omite `type, date, file_url, file_path, metadata`.
- **Consecuencia:** al restaurar desde backup se pierden la URL de archivo, el path, los metadatos (incluyendo `sourceTrackId`, `voiceRef`), etc.
- **Solución:** Añadir `type, date, file_url, file_path, metadata` al payload de backup.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A6 — `auditarYCorregirKaraokesExistentes` no convierte karaokes en modo "línea" a "palabra"**
- **Ubicación:** `modules/estudio.js` → `auditarYCorregirKaraokesExistentes()` (~línea 4108).
- **Causa raíz:** Solo procesaba karaokes con problemas de tiempo detectados por `validarYCorregirTiempos`. Un karaoke en modo "línea" con tiempos "válidos" para línea (start=0 en palabras, orden correcto, etc.) no se detectaba como problema y no se convertía a modo "palabra". El pentagrama seguía dibujando línea por línea en lugar de palabra por palabra.
- **Consecuencia:** tras pulsar "Auditar y corregir", el usuario veía "todos tienen tiempos correctos" pero los karaokes en modo línea seguían apareciendo mal en el pentagrama.
- **Solución:** `auditarYCorregirKaraokesExistentes` ahora detecta karaokes en modo "línea" (`tapModeStyle === "linea"` o sin definir) y los incluye en el flujo de corrección, cambiando su `tapModeStyle` a `"palabra"` al guardar. El diálogo de confirmación muestra cuántos se convertirán a modo Palabra.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` pasa.

**A7 — Checkbox "Repetir proceso a todos los karaokes" en "Convertir karaokes existentes"**
- **Ubicación:** `index.html` (checkbox `convertirKaraokesRepetirTodos`), `modules/estudio.js` → `convertirKaraokesLineaAPalabraExistentes()`, `script.js` (handler del botón).
- **Causa raíz:** El botón "Convertir karaokes existentes" solo procesaba karaokes en modo "línea" o sin modo definido. Los karaokes ya en modo "palabra" (pero con tiempos potencialmente incorrectos) no se reprocesaban.
- **Consecuencia:** no había forma de forzar una reconversión completa de todos los karaokes guardados sin tener que usar "Auditar y corregir" por separado.
- **Solución:** Se agregó un checkbox "Repetir proceso a todos los karaokes" debajo del botón. Cuando está marcado, `convertirKaraokesLineaAPalabraExistentes(true)` procesa todos los karaokes que tengan letras, no solo los de modo línea. El mensaje del confirm dialog se ajusta para mostrar cuántos se reprocesarán.
- **✅ APLICADO (2026-12-14):** `node --check modules/estudio.js` y `node --check script.js` pasan.

---

## 2. Mejoras Seguras (compatibles con `AGENTS.md`)

1. **Guard de reentrada en `startKaraokeRecording` + deshabilitado temprano de `mixKaraoke`** — flag `karaokeStartInFlight` con `try/finally` (H3) y guard + `btn.disabled` al inicio de `mixKaraoke` envolviendo el cuerpo en `try/finally` (H5). Cierra de raíz los races del doble "Reiniciar" y de las mezclas concurrentes **reutilizando el `finally` existente**. Solo toca `karaoke.js`; no cambia streams, worklets ni `?v=`; no toca el phase vocoder.
2. **Timeout real en `loadVocalGateProcessor(ctx, timeoutMs)`** (H7) — cumple la intención de 4 s de `applyVoiceCleanupToBlob` y deja el default de 15 s intacto para el resto. Cambio quirúrgico en `worklets.js` con parámetro por defecto (los llamadores sin argumento no cambian); `?v=3` y `?v=11` intactos; verificar con `node --check modules/worklets.js`.
3. **Escapar nombres en el listado "Sin voz emparejada"** (H4) — `estudio.js:3466`: `sinVozNombres.map((n) => "• " + escapeHTML(n))` (1 línea; `escapeHTML` ya importado en la línea 10). Cierra el XSS almacenado sin tocar el resto del pipeline.

4. **M1 — `renderKaraokeLyrics` tras guardar en los 3 flujos de Estudio** — `finishTapSync()`, `convertirKaraokesLineaAPalabraExistentes()`, `auditarYCorregirKaraokesExistentes()` llaman ahora `renderKaraokeLyrics(karaokeSegments)` después de cada `updateLibraryItemsFromSupabase()` exitoso, así el monitor del pentagrama se actualiza inmediatamente sin recargar el tema.
5. **M2 — `ensureTextLineTimings` guarda temprana contra `duration` no disponible** — si `totalDuration` no es finito o <= 1, devuelve `segments` sin modificar para no destruir tiempos reales ya calculados.
6. **M3 — `loadKaraokeSong` elimina llamada prematura a `ensureTextLineTimings`** — la llamada antes de `loadedmetadata` se removió; el listener `{once: true}` ya lo hace correctamente cuando la duración está disponible.
7. **M4 — `drawRegion` baseline dinámica del texto de palabra** — `y + Math.min(h / 2 + 2, pHeight / 2 - 2)` centra el texto dentro de la barra y evita recorte en bordes del staff.
8. **M5 — `getActiveSegmentIndex` límites excluyentes** — `currentTime < en` evita ambigüedades cuando dos segmentos comparten un límite.
9. **M6 — `groupFlatWordsIntoSegments` `hasRealStart` robusto** — `Number.isFinite(w.start) && w.start > 0` evita que una palabra con start=0 (inicio de canción) se trate como sin tiempo.

*(Alternativas de 3.º nivel si se prefieren: quitar el nullear de `onchange` del afinador — H11, 2 líneas; token anti-carrera en `testMicrophone` — H12.)*

---

## 3. Plan de Acción Sugerido (del más crítico al más simple)

> **Nota:** Todos los ítems abajo están ✅ **APLICADOS**. Para detalle de cada fix, ver §1 (Bugs y Riesgos) por ID.

1. **H1** — `script.js` 545–548: restaurar `safeAdd("convertirALineaAPalabraBtn")` → ver §1 H1
2. **H2** — `karaoke.js:1496`: re-check sesión tras `await track.play()` → ver §1 H2
3. **H3** — `karaoke.js`: flag `karaokeStartInFlight` en `startKaraokeRecording()` → ver §1 H3
4. **H4** — `estudio.js`: `escapeHTML()` en `sinVozListEl.innerHTML` → ver §1 H4
5. **H5** — `karaoke.js:2319`: guard reentrada + `btn.disabled` inmediato en `mixKaraoke()` → ver §1 H5
6. **H6** — `karaoke.js:2174`: `loadKaraokeSong()` parar toma activa + `karaokeStartSession++` → ver §1 H6
7. **H7** — `worklets.js`: `timeoutMs` paramétrico en `addModuleOnce`/`loadVocalGateProcessor` → ver §1 H7
8. **H8/H9** — `karaoke.js:1083/1733`: watchdog dúo (no degradar si P2 activo) + extendido a no-dúo → ver §1 H8, H9
9. **H10** — `karaoke.js:1574`: re-check sesión en `loop()` tras awaits → ver §1 H10
10. **H11** — `afinador.js:853–856`: eliminar nullear `onchange` en `destroy()` → ver §1 H11
11. **H12** — `config.js:764+`: token sesión en `testMicrophone` → ver §1 H12
12. **H14** — `karaoke.js:1420`: borrar llamada muerta `tryFinalizeDuoVoice()` → ver §1 H14
13. **H19** — `karaoke.js:1740`: mover `close()` contexto a `onstop` recorder P1 → ver §1 H19
14. **B3/B4** — `karaoke.js:103/26`: reset `smoothedPitchP1/P2` en toggle Dúo + borrar `smoothedPitchSolo` → ver §1 B3, B4
15. **H26** — `estudio.js`: 3 cambios en `TapSyncManager` (`syncToLegacy` en `recordTap`/`finish`, sin `syncFromLegacy` en `saveToStorage`) → ver §1 H26
16. **Limpieza H20/H13/H22/H23/H21** — `script.js`, `estudio.js`, `biblioteca.js`: `alert→toast`, código muerto, flags → ver §1 H20, H13, H22, H23, H21
17. **Fix adicional 2026-12-15** — `estudio.js`: guarda temprana en `convertirKaraokesLineaAPalabraExistentes()` respeta start-end originales → ver §1 (adicional tras A7)
18. **Verificación final:** `node --check` en cada archivo modificado; smoke test navegador
19. **Deploy:** entregar archivos al usuario para subida GitHub/Vercel

---

## 4. Pendientes por profundizar

- **Emoji1/emoji2 del monitor karaoke — RESUELTO (2026-12-14):** decisión del usuario = **emoticonos fijos** (P1 `⚛️/🤖`, P2 `🐱/🤔`). `drawAvatarBlock()` de `karaoke.js` ahora los tiene hardcodeados (se eliminó la lectura muerta `info.emoji1/emoji2`); `getAvatarForUser` no devuelve esos campos. No hay selector de UI; si en el futuro se quiere personalización, requiere diseño en el tab Config.
- **Proxy `/api/db/*` en Vercel:** opción elegida para el warning CORS de `Authorization`, **no implementada**. Todas las llamadas pasan por `db` de `biblioteca.js`/`cloudflare-storage.js` (mismo cliente), así que el cambio se centraliza, pero toca `vercel.json` + un endpoint nuevo — fuera del alcance de esta auditoría (solo lectura).
- **Tests auditivos de micrófono:** los criterios del harness (`npm.cmd test`) cubren el pitch-shifter sin browser; el comportamiento auditivo real (gate, cadena de limpieza, latencia) solo se puede validar con el usuario en el navegador. Conviene una prueba manual con el checklist del §3 paso 17.
- **Límite de gravedad no auditado a fondo:** `estudio.js` (hoy ~4647 líneas) se leyó completo, pero el pipeline de análisis de pitch (`analyzePitchForTimedWords` y helpers, 1021–1483) solo se revisó a nivel de flujo, no numérico (NaN/ventanas vacías). Si hay intereses en ese flujo concreto, merece una segunda pasada dedicada.

---

## 5. Ronda 2026-12-17 — Hallazgos BUG-A..BUG-H y MEJORAS 1–3 (aplicados)

> Auditoría de flujo en modo solo lectura sobre el código vigente (incluido el router de `audio-controller.js` del 2026-12-17). Todos los fixes fueron aprobados e implementados; verificado con `node --check` en los 4 módulos tocados + `npm.cmd test` (pitch-shifter 463.0 Hz, vocal-gate sane, NaN 0). Detalle por archivo en `AGENTS.md` y `ARQUITECTURA.md` §9 (entradas 23–31).

| ID | Gravedad | Módulo | Hallazgo | Fix aplicado |
|---|---|---|---|---|
| **BUG-A** | Alta | `karaoke.js` | `tryFinalizeDuoVoice()` no revalida la sesión tras `await combineDuoVoiceBlobs()`: una toma vieja podía resucitar sobre un tema nuevo y cerrar recursos de la sesión nueva | Captura `karaokeStartSession` + `blobP1`/`blobP2` locales; re-check tras el `await` y en `catch` antes de mutar/publicar o cerrar recursos |
| **BUG-B** | Media | `biblioteca.js` | La guarda FIX #25 devolvía `{ ok:false }`, pero `saveToLibrary()` lo tomaba como éxito → "✅ ¡Guardado!" falso y botón deshabilitado sin guardar | La guarda lanza `Error`; `saveToLibrary()` valida `result`/`result.ok !== false` |
| **BUG-C** | Media | `afinador.js` | Al pulsar "Iniciar" con el tono guía ya sonando (`activeGuide`, tras 600 ms), `cancelGuideFlow()` no lo detenía | `if (guideStartTimeout \|\| activeGuide) { cancelGuideFlow(); stopGuideTone(); resetAfinadorUI(); }` |
| **BUG-D** | Baja | `estudio.js` | `clearStorage()` → `syncToLegacy()` pisaba `tapSyncLines`/modo/fuente/sesión recién calculados si la sesión guardada no coincidía con la letra → primer "Iniciar" abortaba | Conservar `lineasCalculadas`, modo, fuente y `tapSyncSession` y restaurarlos tras `clearStorage()` |
| **BUG-E** | Baja | `karaoke.js` | H17 pendiente: `smoothPitch()` devolvía `stored` sin pitch → punto y rastro congelados en silencio | `smoothPitch()` devuelve `-1` si `current <= 0` |
| **BUG-F** | Baja | `estudio.js` | Paso 7 de `validarYCorregirTiempos()` reintroducía solapamientos al ampliar palabras rápidas a 0,2 s | Limitar `nuevoEnd` por `nextStart` (`Math.min` si `nextStart > start`) |
| **BUG-G** | Baja | `estudio.js` | Regex `/\[?\s*KARAOKE\]?\$/i` con `\$` escapado (dólar literal) no limpiaba "KARAOKE" final | `/\[?\s*KARAOKE\]?$/i` (línea 2342) |
| **BUG-H** | Baja | `biblioteca.js` | `saveManualFileToLibrary()` esperaba el import de `estudio.js` antes de deshabilitar Guardar; "Limpiar" re-habilitaba el botón durante la subida | Flag `subidaManualEnCurso`, bloqueo antes del primer `await` (import dentro del `try`), "Limpiar" oculto durante la subida y guarda en `clearUploadSelection()` |
| **MEJORA-1** | — | `karaoke.js` | `publishVoicePreview()` habilitaba "Mezclar" antes de validar secuencia y con blob vacío | Salida temprana si `!blob`; `mixBtn.disabled = !enableMix` tras la comprobación de secuencia |
| **MEJORA-2** | — | `karaoke.js` | `closeKaraokeCaptureCtx()` anulaba las referencias de módulo aunque un cierre tardío coincidiera con un contexto nuevo | Capturar `ctx` y solo anular si `karaokePitchDetectionAudioCtx === ctx` tras el `await` |
| **MEJORA-3** | — | `estudio.js` | Solo `reprocesarKaraokesExistentes` tenía candado; las demás operaciones masivas podían pisarse | `reprocesandoKaraokes` compartido en reprocesar, restaurar, convertir y auditar, con liberación en `finally` |

---

## 6. Ronda 2026-12-17 (2.ª) — Flujo de sincronización manual con taps (revisión + fixes aplicados)

> Revisión del flujo completo de taps (Estudio → `TapSyncManager` → análisis de pitch → `validarYCorregirTiempos` → `groupWordsToKaraokeSegments` → Supabase → monitor). Fixes implementados en 3 lotes: estructura y errores (`script.js`, `estudio.js`), coherencia de fuentes (`estudio.js`) y usabilidad (`estudio.js`, `index.html`). Verificado con `node --check` en `script.js`, `modules/estudio.js` y `modules/karaoke.js` (balance de llaves de `script.js` = 0). Detalle en `AGENTS.md` y `ARQUITECTURA.md` §9 entrada 32.

| ID | Gravedad | Módulo | Hallazgo | Fix aplicado |
|---|---|---|---|---|
| **TAP-01** | Alta | `script.js` | `});` huérfano (línea 567) cerraba antes de tiempo el callback de `DOMContentLoaded`: las líneas 569–657 (convertir/auditar, mics, bienvenida, `initSettings`, `iniciarAplicacion()`) corrían fuera del evento y se adelantaban al tema guardado y al init de Supabase | Eliminado el `});` sobrante y añadido el cierre `});` al final del archivo |
| **TAP-02** | Alta | `estudio.js` / `script.js` | Tras un fallo al "Aplicar TAPS", `finish()` guardaba con `tapSyncMode=false` y `loadFromStorage()` no restauraba; "Volver a intentar" llamaba a `cancelTapSync()` → `clearStorage()` → borraba los taps | `loadFromStorage()` restaura si hay timestamps; `finishTapSync()` persiste la sesión en `catch`; botón "🔁 Reintentar con los taps guardados" (`retryTapSync`: completa → reintenta aplicar; parcial → reanuda; sin taps → inicia) y nuevo "🗑️ Empezar de cero" (`resetTapSync`) |
| **TAP-03** | Alta | `estudio.js` | Sin pista cargada, `fileUrlFinal` caía a `item.file_url` (audio de la voz): la fila karaoke apuntaba a la voz y `sourceTrackId` quedaba `null` | Pista resuelta y validada ANTES del análisis (`sourceTrackId`, `file_url`, `file_path` solo de la pista); si falta, aviso y se conservan los taps |
| **TAP-04** | Alta | `estudio.js` | Taps sobre la PISTA pero pitch analizado siempre desde `selectedVoiceBlob`; `retimeLinesToVoicedSpan` recortaba con el timeline de la voz | `confirmDialog` explícito si `tapSource === "pista"` y hay voz; `metadata.tapSource`; `trimLineSilence` desactivado si taps=pista y análisis=voz |
| **TAP-05** | Media | `estudio.js` | Token de sesión no monotónico: `clearStorage()` lo ponía a 0 (`cancel()` lo incrementaba antes) y `persistirTapSync()` lo incrementaba al guardar | `clearStorage()` incrementa siempre el token (nunca 0); `persistirTapSync()` copia `tapSyncSession` sin tocarlo |
| **TAP-06** | Media | `estudio.js` | `validateState()` solo exigía `timestamps > 0`: taps incompletos guardaban líneas sin marcar en `start=0` como karaoke "sincronizado" | Exige cobertura completa (`hechos >= total`); mensaje con contador y botones para continuar o reiniciar |
| **TAP-07** | Media | `estudio.js` / `index.html` | Imposible editar/deshacer el último tap tras finalizar (el input vivía dentro de `#tapSyncActive` y `editarTiempoPalabraTap`/`undo` exigían `tapSyncMode`); siempre editaba `index-1` | Panel movido a `#tapSyncEditPanel` (`updateTapSyncEditPanel`, visible con timestamps); edición y `undo` sin exigir modo activo; `editarIndiceInput` (N.º elemento; vacío = último tap); `persistirTapSync()` guarda con sesión finalizada |
| **TAP-08** | Media | `estudio.js` | Sesión restaurada no se podía rehacer: el playhead volvía a 0 pero `recordTap()` rechaza `now < last + 0.05`; el toast decía "hacer TAP desde el principio" | `resetTapSync()` ("Empezar de cero") y `startTapSync()` reanuda sesiones parciales desde el último tap; sesiones completas restauradas muestran el panel de resultado sin reproducir audio |
| **TAP-09** | Media | `estudio.js` | Modo palabra: `baseWords` salía del textarea ACTUAL mientras los taps eran de la sesión → palabras desalineadas si se editaba la letra durante la sesión | `tapSyncText` capturado al iniciar y persistido; el modo palabra usa ese texto |
| **TAP-10** | Media | `estudio.js` | Tras pulsar P1/P2/Dúo con el ratón, el foco quedaba en el `<button>` y `handleTapSyncKeypress` ignoraba el teclado (`t.tagName === "BUTTON"`) → Space dejaba de marcar taps | `setCurrentTapPart()` hace `blur()` del botón (salvo `tapBeatBtn`) |
| **TAP-11** | Baja | `estudio.js` | `resume()` no persistía el nuevo token/estado | `resume()` llama `saveToStorage()` |
| **TAP-12** | Baja | `script.js` | `cleanupTab("estudio")` pausaba todos los `<audio>` del documento (incluido `#karaokeTrack`) y quitaba `src`/`load()` de `activeTapPlayer` (rompía `reattachTapKeys()`) | Pausa solo `#player`/`#selectedVoicePlayer` y conserva `window.activeTapPlayer` pausado (supersede BUG-05) |
| **TAP-13** | Baja | `estudio.js` | `avgInterval` con dos ramas idénticas y consulta de `timestamps` muerta | Expresión única |
| **TAP-14** | Baja | `estudio.js` / `karaoke.js` | Tope de 2 s por palabra recortaba notas sostenidas legítimas al guardar y al normalizar | `MAX_WORD_DURATION = 4.0` en `groupWordsToKaraokeSegments` y tope 4 s en `normalizeKaraokeSegments` |

**Pendiente de prueba manual en navegador (no verificable en local):** flujo de taps en modo línea y palabra, P1/P2/DÚO con teclado y ratón, fallo de red simulado al aplicar + reintento, recarga con sesión guardada y edición/deshacer tras finalizar.

---

## 7. Fixes de dibujo en pentagrama — fidelidad exacta (2026-12-17, 3.ª parte)

> Correcciones en `modules/karaoke.js` `drawRegion()` y `groupFlatWordsIntoSegments()` para que lo que se vea en el pentagrama coincida 1:1 con los tiempos y notas guardados en Supabase.

| ID | Gravedad | Módulo | Hallazgo | Fix aplicado |
|---|---|---|---|---|
| **DRAW-01** | Alta | `karaoke.js` | `maxBarSecs = 2` hardcoded en `drawRegion()` recortaba visualmente barras > 2 s (notas sostenidas, melismas) aunque los datos tuvieran hasta 4 s. | Eliminado tope por segundos. Ancho = `(w.end - w.start) * pixelsPerSecond` **exacto**, límite solo por borde del canvas (`canvas.width - x - 10`). |
| **DRAW-02** | Media | `karaoke.js` | Ancho mínimo `25 px` (~140 ms) ensanchaba palabras cortas tapando silencios reales entre sílabas. | Nuevo mínimo `2 px` (~11 ms a 180 px/s). |
| **DRAW-03** | Alta | `karaoke.js` | Fallback `w.midi || seg.midi || 60` pintaba palabras SIN pitch detectado a la altura de la nota media de la línea → fila horizontal falsa. | Si `w.midi` no válido → barra **gris neutro** (`#6b7280`), sin banda de tolerancia, sin evaluación de afinación, indicador de target omitido. Punto de voz no se colorea por esa palabra. |
| **DRAW-04** | Media | `karaoke.js` | Umbral `gap > 1.5s` para nuevo segmento fusionaba frases separadas por pausa respiratoria (1.0–1.4 s) en un mismo segmento visual. | `gap > 1.0s` para separar frases naturales. Comentario actualizado. |

**Verificación:** `node --check modules/karaoke.js` ✅ + `npm.cmd test` (pitch-shifter 463.0 Hz, vocal-gate sane, NaN 0) ✅.
