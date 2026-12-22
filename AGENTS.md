# Reglas de Arquitectura y Restricciones (AGENTS.md) - KaraokeTrain

## 1. Reglas de Arquitectura y Convenciones de CÃ³digo
- **Enrutamiento DinÃ¡mico y Lazy Import:** Toda la lÃ³gica pesada e inicializaciÃ³n de pestaÃ±as (`config`, `biblioteca`, `estudio`, `afinador`, `cambiar-tono`, `karaoke`) se carga bajo demanda mediante imports dinÃ¡micos con versiones (`?v=N`) en `script.js`.
- **Limpieza al salir (`cleanupTab`):** Cada pestaÃ±a debe implementar una funciÃ³n de limpieza/destrucciÃ³n (`destroyX`) para liberar audios, flujos de micrÃ³fono (`MediaStream`), animaciones y listeners al cambiar de pestaÃ±a, evitando fugas de memoria y uso de hardware en segundo plano.
- **GestiÃ³n centralizada del estado de tapâ€‘sync:** Todas las variables relacionadas con el tapâ€‘sync (modo, lÃ­neas, timestamps, Ã­ndice, partes, modo tipo, fuente, texto y token de sesiÃ³n) se gestionan exclusivamente a travÃ©s de la clase `TapSyncManager`. Esto evita la duplicaciÃ³n de variables globales que podÃ­an generar estados inconsistentes, fugas de memoria y errores difÃ­ciles de reproducir al restaurar sesiones guardadas en `localStorage`.
- **Idempotencia de Eventos (`safeAdd`):** Usar siempre `safeAdd(id, event, handler)` de `modules/utils.js`. `safeAdd` registra listeners de forma idempotente usando un `WeakMap` de `Set` de handlers por evento (comparando la referencia de la funciÃ³n), evitando duplicaciÃ³n de eventos al reingresar a las pestaÃ±as o al hacer recargas en caliente.
- **DiÃ¡logos y Notificaciones No Bloqueantes:** Prohibido usar `alert()` o `confirm()` nativos que congelen el hilo principal. Usar `toast(msg, type)` y `confirmDialog(msg, options)`.

## 2. Restricciones de Procesamiento Digital de SeÃ±al (DSP) y Audio
- **AudioWorklets:** Los procesadores DSP personalizados (cambio de tono `pitch-shifter-processor.js`, puerta de voz `vocal-gate-processor.js`) corren en hilos de trabajo dedicados (AudioWorkletGlobalScope) registrados a travÃ©s de `modules/worklets.js`.
- **Manejo de Buffers y Tasa de Muestreo:** Las operaciones de Web Audio API deben respetar la frecuencia de muestreo del contexto de audio (`audioCtx.sampleRate`) y evitar asignaciones de memoria pesadas dentro de los callbacks de renderizado en tiempo real (`process()` / `onaudioprocess`).
- **Monitoreo y Acople:** Eliminado el monitoreo en vivo de micrÃ³fono en Karaoke (checkbox "Escucharme mientras canto"). La mayorÃ­a de los usuarios no cantan con audÃ­fonos, por lo que el monitoreo en vivo se retirÃ³ para prevenir realimentaciÃ³n acÃºstica (acople) por altavoces.

## 3. Mapa de Versiones de CachÃ© (`?v=`) en Imports DinÃ¡micos e Inclusiones
Todas las referencias locales a mÃ³dulos (imports estÃ¡ticos/dinÃ¡micos, `new URL(..., import.meta.url)`, `new Worker(...)`, `src`/`href` en `index.html` y `__PITCH_WORKLET_URL__`) deben llevar `?v=N` y usar la **misma versiÃ³n** para el mismo archivo. `node scripts/check-versions.cjs` (incluido en `npm test`) verifica cÃ³digo y este mapa; `scripts/bump-version.ps1` actualiza imports versionados, pelados y ambos documentos.

- `style.css?v=10`
- `cloudflare-storage.js?v=6`
- `supabase-config.js?v=3`
- `env-config.js?v=1`
- `script.js?v=22`
- `modules/utils.js?v=1`
- `modules/audio-controller.js?v=1`
- `modules/audio-processor-worker.js?v=2`
- `modules/worklets.js?v=6`
- `modules/pitch-shifter-processor.js?v=12`
- `modules/vocal-gate-processor.js?v=4`
- `modules/config.js?v=14`
- `modules/biblioteca.js?v=6`
- `modules/estudio.js?v=15`
- `modules/afinador.js?v=2`
- `modules/cambiar-tono.js?v=8`
- `modules/karaoke.js?v=33`
- `modules/karaoke-timings.js?v=2`
- `modules/karaoke-scoring.js?v=1`
- `modules/mantenimiento-r2.js?v=3`



