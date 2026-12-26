# AUDITORIA-FLUJO

## 1. Bugs y Riesgos Detectados

| Gravedad | Ubicación (archivo→función, líneas) | Causa raíz | Solución exacta |
|----------|-----------------------------------|------------|-----------------|
| Alta | `modules/mantenimiento-r2.js` → `initR2Maintenance` (línea 654) | Uso de `addEventListener` directo sin `safeAdd` | Reemplazar listeners por `safeAdd` o envolver en función idempotente |
| Media | `modules/biblioteca.js` → `handleFileSelection` (línea 137) | Listener añadido directamente, posible duplicación | Usar `safeAdd` para registro de listeners |
| Media | `modules/karaoke.js` → `destroyKaraoke` (línea 2681) | `try/catch` alrededor de `track.pause()` pero `cleanup()` se llama fuera del bloque | Mover `cleanup()` a `finally` para garantizar ejecución |
| Media | `modules/cambiar-tono.js` → `destroyCambiarTono` (línea 26) | `pitchWorkletNode` se establece a `null` sin desconexión previa si `stopPitchShifted` no se llama | Asegurar que `stopPitchShifted` se llame antes de establecer a `null` |
| Baja | `modules/estudio.js` → `destroyEstudio` (línea 463) | No se cierra `sharedDecodeAudioCtx` en todos los caminos | Añadir cierre en `finally` o en cada ruta de salida |

## 2. Mejoras Seguras (máx. 5 + 5 optimizaciones)

### Mejoras Seguras
1. **Unificar registro de eventos**: Reemplazar `addEventListener` directo por `safeAdd` en módulos `mantenimiento-r2.js`, `biblioteca.js`, y cualquier módulo que pueda reiniciarse.
2. **Garantizar cleanup con try/finally**: Envolver código crítico de limpieza (pausar audio, desconectar nodos) en bloques `try { ... } finally { cleanup(); }`.
3. **Desconectar nodos AudioWorklet antes de cerrar contexto**: Añadir `workletNode.disconnect()` antes de `audioContext.close()` en `destroyCambiarTono` y demás funciones.
4. **Crear helper para liberación de streams**: Extraer `releaseAllStreams(stream)` para evitar código repetido y errores de omisión.
5. **Auditar duplicados de listeners con script**: Desarrollar script que busque `addEventListener` sin `safeAdd` y reporte módulos afectados.

### Optimizaciones
1. **Lazy loading de worklets**: Cargar worklets solo cuando se necesiten (p. ej., al iniciar karaoke) en vez de al iniciar la app.
2. **Reutilizar AudioWorkletNode**: Mantener nodos en caché en vez de crear y destruir en cada uso.
3. **Optimizar render offline**: Reutilizar `OfflineAudioContext` en vez de crear uno nuevo para cada render.
4. **Compartir `TapSyncManager` instancia**: Evitar crear múltiples instancias si el estado es global.
5. **Comprimir buffers de audio**: Usar `AudioWorklet` para procesamiento de buffers en vez de loops JS costosos.

## 3. Plan de Acción Sugerido

1. **Verificar versión de módulos** con `node scripts/check-versions.cjs`.
2. **Ejecutar pruebas unitarias** con `npm test` para asegurar que no se rompan funcionalidades.
3. **Implementar `safeAdd` en todos los listeners directos** (prioridad alta).
4. **Refactorizar `destroyKaraoke` y `destroyEstudio`** para usar `try/finally` y garantizar `cleanup()`.
5. **Añadir desconexión explícita de `AudioWorkletNode`** en `destroyCambiarTono` y `destroyEstudio`.
6. **Crear helper `releaseStreams(stream)`** y reemplazar llamadas dispersas.
7. **Actualizar documentación** (`AGENTS.md`, `ARQUITECTURA.md`) y generar `AUDITORIA-FLUJO.md`.
8. **Re‑ejecutar auditoría** con `node scripts/check-syntax.cjs` y `node scripts/pitch-harness.cjs` para validar DSP.