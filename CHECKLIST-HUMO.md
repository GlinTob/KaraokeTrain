# Checklist manual de humo — Fase 3 (P16–P18)

Objetivo: verificar que ningún regresión apareció tras la reestructuración de
la máquina de estados de grabación (P16), el único-fuente-de-verdad de
TapSyncManager (P17) y la red de pruebas (P18). Ejecutar en este orden, en una
pestaña limpia del navegador (recargar antes de empezar).

Cada paso debe terminar con el resultado esperado marcado; si falla, anotar y
detener.

---

## 0. Antes de empezar (una vez)

- [ ] Abrir `index.html` en Chrome/Edge (servido con `http-server`/`live-server` o similar, no `file://`).
- [ ] Abrir F12 → Consola. Debe estar limpia de errores al cargar.
- [ ] `npm test` pasa (check-syntax + check-versions + pitch-harness).
- [ ] Conceder permisos de micrófono cuando el navegador lo pida.

---

## 1. Config (hardware y tema)

- [ ] Entrar a la pestaña **Config**.
- [ ] Se cargan los micrófonos disponibles (Mic 1 y Mic 2 se listan).
- [ ] Seleccionar Mic 1 y Mic 2 (dos dispositivos distintos si se dispone de ellos).
- [ ] Probar "Test micrófono 1": se ven barras de nivel al hablar.
- [ ] Probar "Test micrófono 2": se ven barras de nivel al hablar.
- [ ] Detener ambas pruebas (los indicadores de nivel se apagan).
- [ ] Cambiar el tema/escenario del karaoke (p. ej. "Clásico" → "Disco") y
  volver a "Clásico".
- [ ] Salir de Config y volver: la selección de micrófonos persiste.

**Resultado esperado:** sin errores en consola; los mics se enumeran y responden.

---

## 2. Biblioteca

- [ ] Entrar a la pestaña **Biblioteca**.
- [ ] Se lista al menos un ítem de tipo `karaoke` y uno de tipo `instrumental`/`voz`/`texto`.
- [ ] Usar el buscador y los filtros de carpeta: la lista se filtra.
- [ ] Reproducir la preview de un ítem (botón de play en la tarjeta): suena audio.
- [ ] Detener la preview.
- [ ] Salir y volver a Biblioteca: la lista vuelve a renderizarse sin duplicados.

**Resultado esperado:** la biblioteca se lee de Supabase y las previews funcionan.

---

## 3. Estudio (Tap-Sync)

- [ ] Entrar a la pestaña **Estudio**.
- [ ] Cargar una pista (audio), una voz y un texto desde la biblioteca.
- [ ] Pulsar **"Empezar TAP-Sync"**: aparece el panel de taps y la línea actual.
- [ ] Grabar al menos 2-3 taps pulsando la tecla de tap (o el botón) mientras suena la pista.
- [ ] Pulsar **"Deshacer último tap"**: el último tap se retira y el índice retrocede.
- [ ] Pulsar **"Reanudar"**: la sesión continúa desde el tap siguiente.
- [ ] Completar todos los taps hasta finalizar la sesión (aparece "tap-sync completo").
- [ ] Pulsar **"Aplicar TAPS"**: se guardan los tiempos (se persisten en localStorage).
- [ ] Recargar la pestaña Estudio: la sesión guardada se recupera (timestamps > 0).
- [ ] Cambiar a otra pestaña y volver: los taps siguen intactos (única fuente de verdad = TapSyncManager).

**Resultado esperado:** no aparece ningún `persistirTapSync()`; todo el estado se lee/escribe por
`TapSyncManager` y se persiste en cada mutación. Los taps sobreviven a recargas y cambios de pestaña.

---

## 4. Afinador

- [ ] Entrar a la pestaña **Afinador**.
- [ ] Pulsar "Grabar" (toggleRecording): se activa el análisis de pitch.
- [ ] Cantar o silbar una nota estable: el medidor muestra la nota y el cents.
- [ ] Pulsar "Detener": el análisis cesa y el mic se libera.
- [ ] Cambiar a otra pestaña y volver: el afinador no deja hilos de pitch huérfanos (consola limpia).

**Resultado esperado:** detección de tono en tiempo real y limpieza al salir del tab.

---

## 5. Cambiar tono

- [ ] Entrar a la pestaña **Cambiar tono**.
- [ ] Cargar un karaoke desde el select.
- [ ] Aplicar un desplazamiento de semitonos (p. ej. +2).
- [ ] Pulsar "Play": suena la pista con el tono cambiado.
- [ ] Pulsar "Stop": se detiene el audio.
- [ ] "Guardar en Biblioteca": se crea una entrada nueva con el tono cambiado.
- [ ] Cambiar de tema (select) y volver: la selección de tono se mantiene.

**Resultado esperado:** el cambio de tono se aplica y guarda sin cortes de audio residuales.

---

## 6. Karaoke (grabación — máquina de estados P16)

### 6.1 Grabación solista simple
- [ ] Entrar a la pestaña **Karaoke**.
- [ ] Seleccionar un karaoke en el `<select>` (se carga la pista y la letra).
- [ ] Pulsar **"Iniciar"**: el botón se deshabilita, aparece "¡Grabando!" y el monitor se activa.
- [ ] Cantar unos segundos.
- [ ] Pulsar **"Detener"**: la fase pasa a `stopping`, aparece "Grabación detenida" y la voz queda disponible.
- [ ] La vista previa de voz se reproduce ("Escucha tu voz abajo").
- [ ] Pulsar **"Mezclar"**: se genera la mezcla pista + voz y se habilita la descarga.
- [ ] Pulsar **"Iniciar" de nuevo** (nueva toma): la toma anterior se descarta y se empieza limpia (sin mezclar voz vieja con pista nueva).

**Resultado esperado:** transiciones `idle → starting → recording → stopping → idle` sin carreras. Un segundo clic en "Iniciar" durante una toma no hace nada (idempotente).

### 6.2 Cambio de tema con grabación en curso
- [ ] Iniciar una grabación y cantar unos segundos.
- [ ] Sin detener, seleccionar **otro karaoke** del `<select>` (cambio de tema).
- [ ] La toma en curso se detiene y se descarta (`discardKaraokeVoicePreview` → `abort` + `cleanup`).
- [ ] Se carga el nuevo tema; se puede iniciar una grabación nueva sobre él.

**Resultado esperado:** ninguna voz vieja se mezcla con la pista nueva; consola sin errores.

### 6.3 Salida del tab a mitad de grabación
- [ ] Iniciar una grabación y cantar.
- [ ] Cambiar a otra pestaña (p. ej. Config) y volver a Karaoke.
- [ ] La grabación se detuvo al salir; la voz grabada (vista previa) se conserva al volver.

**Resultado esperado:** `destroyKaraoke()` finaliza/limpia los recursos; no hay mic ni AudioContext huérfanos en segundo plano.

---

## 7. Karaoke dúo (P16 + micrófonos dobles)

Requerir dos micrófonos distintos en Config.

- [ ] En Config, asignar Mic 1 ≠ Mic 2.
- [ ] Entrar a **Karaoke** y activar **"Modo Dúo Split"**.
- [ ] Seleccionar un karaoke y pulsar **"Iniciar"**: aparecen los indicadores P1 y P2.
- [ ] Cantar con ambos micrófonos: se ven dos niveles independientes y dos puntos de pitch.
- [ ] Pulsar **"Detener"**: ambas voces se capturan.
- [ ] Se publica la vista previa combinada (P1+P2 con balance automático) y se habilita "Mezclar".
- [ ] Pulsar **"Mezclar"**: se genera la mezcla con ambas voces.
- [ ] (Caso de degradación) Apagar el mic 2 y repetir: se graba solo P1 con aviso, sin silencio total.

**Resultado esperado:** en dúo, P1 y P2 se graban con sus propios recorders y se combinan al final; no hay carrera entre los dos onstop.

---

## 8. Consola y limpieza general

- [ ] Tras completar todo el flujo, la consola (F12) no muestra errores ni warnings no controlados relacionados con karaoke/estudio.
- [ ] No hay `ReferenceError` de `persistirTapSync` ni de variables legacy `tapSyncMode`/`tapSyncLines`/`tapSyncTimestamps` fuera de `TapSyncManager`.
- [ ] No quedan `MediaRecorder` ni `AudioContext` abiertos al cambiar de pestaña.

---

## Criterios de aprobación

Todos los pasos de **1 a 8** pasan. Cualquier fallo en grabación (P16) o persistencia de taps (P17) debe corregirse antes de considerar la fase completa.
