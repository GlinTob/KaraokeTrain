# AGENTS.md

## Stack (sin build, sin tests)
- Sitio **estático en Vercel**, ES modules puros (`package.json` es stub, `"type": "module"`). **No hay** lint/test/compilador: no inventar comandos. Única verificación local útil: `node --check <archivo>.js`.
- `index.html` (raíz) → `script.js` → `modules/*.js`. App de karaoke a 2 micrófonos. **Todo en español**: UI, comentarios y console messages.

## Cache-busting automático vía `vercel.json` (desde oct-2026)
- `vercel.json` envía `Cache-Control: no-cache, must-revalidate` para `*.js`, `*.css`, `*.html` y `/`. El navegador revalida cada carga (304 si no cambió); **ya NO hay que subir `?v=` al editar**.
- Los `?v=` antiguos se dejan como están (inofensivos). No agregar `?v=` a imports nuevos: usar rutas peladas consistentes.
- Cadena vigente (sep-2026): `index.html` → `style.css?v=6`, `cloudflare-storage.js?v=3`, `supabase-config.js?v=3`, `worklets.js?v=5`, `script.js?v=17`, `pitch-shifter-processor.js?v=11` (URL vía `window.__PITCH_WORKLET_URL__`). `script.js` → `config.js?v=9`, `biblioteca.js?v=4`, `afinador.js?v=1`, `cambiar-tono.js?v=6`, `karaoke.js?v=18`, `estudio.js` (pelado). `karaoke.js` → `config.js?v=9`, `afinador.js?v=1`, `biblioteca.js?v=4`, `worklets.js?v=5`. `biblioteca.js` → `karaoke.js?v=18` (dinámico, línea ~1291). `cambiar-tono.js` → `karaoke.js?v=18`, `biblioteca.js?v=4`, `worklets.js?v=5`. `estudio.js` → `afinador.js?v=1`, `biblioteca.js?v=4`, **`karaoke.js?v=18` (estático, línea 24 — añadido 2026-12-14)**. Worker de audio: `audio-controller.js` → `audio-processor-worker.js?v=2` (clásico, sin importers con `?v=`). `worklets.js` carga `vocal-gate-processor.js?v=3` y `pitch-shifter-processor.js?v=11` (vía `index.html`).
- **Regla anti doble-instancia**: cada archivo debe importarse con el MISMO `?v=` en todos los importadores; mezclar ruta pelada (`./x.js`) con `./x.js?v=N` hace que el navegador ejecute el módulo DOS veces (dos estados propios), además de dejar la ruta pelada cacheada para siempre. Gaps preexistentes (uniformes en todas partes, sin doble instancia pero sin cache-busting): `utils.js`, `estudio.js` y `audio-controller.js` se importan sin `?v=`.
- Ejemplo real: "añadir 23 emojis a `config.js"` tocó `config.js`, `karaoke.js`, `biblioteca.js`, `cambiar-tono.js`, `script.js` e `index.html` (efecto dominó).

## Deploy
- Repo público GitHub `GlinTob/KaraokeTrain` → Vercel. **El usuario sube los cambios él mismo** (no hay git/gh local ni credenciales en esta máquina). No commitear/pushear salvo que lo pida; entregar archivos + instrucciones claras (o zip listo para subir por web).

## Módulos clave
- `index.html` define `window.__PITCH_WORKLET_URL__`; `modules/worklets.js` carga los worklets (`registerProcessor`): pitch-shifter y **vocal-gate**. El procesador vocal (vocal-processor.js / vocal-settings.js / liveAudioService.js) se ELIMINÓ (sep-2026): no reintroducir; el mix karaoke **limpia la voz automáticamente** en el render offline (`karaoke.js` `mixKaraoke`; cadena verificada 2026-12-14): voz = normalización estática `computeVoiceNormGain` (objetivo RMS 0.06, tope ×16) → BiquadFilter highpass 90 Hz (Q 0.707) + peaking 280 Hz −3.5 dB (Q 0.7) + peaking 3500 Hz +2 dB (`buildVoiceCleanupChain`) → `vocal-gate-processor.js` (expansor por RMS: umbral −38 dB, piso −18 dB, ratio 2.5:1, attack 10 ms / release 250 ms / hold 120 ms, ganancia suavizada por muestra; con fallback sin gate si el worklet no carga) → DynamicsCompressor (−16, knee 12, ratio 2.5, attack 5 ms, release 300 ms) → gain 0.55. Cadena pista = **sin compresor** (comprimir causaba bombeo): `trackGain` adaptativo 0.3–1.2 según el RMS de pista/voz. Máster: normalización estática a −1 dBFS (0.89, tope ×0.25–4). Todo interno, sin controles de usuario.
- `pitch-shifter-processor.js`: port fiel de olvb/**phaze** (Unlicense) — phase vocoder Laroche-Dolson *region-shift*: hop 128, ventana 2048, 16 solapes OLA, desplazamiento de picos con corrección de fase `e^{+j·Δω·timeCursor}`. La FFT forward usa signo **+1** (convención de fft.js; sus fases están conjugadas respecto a signo −1). Param: `pitchRatio`; passthrough si `|ratio−1| < 0.0001`. **NO reintroducir** el diseño antiguo (anillo + resample + acumulador de fase): se probó y fallaba; este diseño es el validado.
- `modules/cambiar-tono.js`: pitch shift en vivo y render offline para karaoke.
- `modules/config.js`: `AVATAR_CATEGORIES` (imágenes `assets/avatares/*.png` — al añadir un avatar, el `.png` debe existir), temas de app/escenario, test de micrófonos. **Nota (2026-12-14): NO existe `EMOJI_OPTIONS`** (antes se documentaba aquí con 96 emojis; grep = 0 en el repo). **Emojis del monitor karaoke: fijos por decisión (2026-12-14)** — P1 `⚛️/🤖`, P2 `🐱/🤔`, hardcodeados en `drawAvatarBlock()` de `karaoke.js`; `window.getAvatarForUser` no devuelve `emoji1/emoji2` y no hay selector de UI (gap cerrado, ver `AUDITORIA-FLUJO.md` §4).
- `supabase-config.js` + `@supabase/supabase-js@2` (CDN): **pendiente** warning CORS (`Authorization`) desde el browser → opción elegida: proxy `/api/db/*` en Vercel (NO implementado aún; no insistir con otras vías).
- `cloudflare-worker.js` / `wrangler.toml` / `cloudflare-storage.js`: storage R2 legacy, infra aparte — ignorar salvo tareas de archivos.

## Verificar worklets sin browser
- Harness en el repo: `scripts/pitch-harness.cjs` (`npm.cmd test`) stubea `AudioWorkletProcessor`/`registerProcessor`, evalúa el worklet y le alimenta bloques de 128 muestras → mide pitch (autocorr), ripple/ganancia, NaN, latencia y cola de impulso. Los tests auditivos (micrófono en browser) los hace el usuario.
- Criterios sane: pitch ≈ `f0·ratio` (± ~4 Hz por cuantización de bin es normal), ripple < ~2 %, sin NaN.

## Gotchas
- `npm` desde PowerShell falla con `npm.ps1` (policy de ejecución): usar **`npm.cmd`**.
- `separador/` contiene un `.venv` Python (torch/einops) de una herramienta previa: no escanear, no commitear; ignorarlo.
- `.env` guarda secretos (Supabase URL/key): nunca loguearlos ni incluirlos; `.gitignore` ya los cubre.

## Cambios aplicados (2026-12-14)
- `modules/karaoke.js`: guard de reentrada `karaokeStartInFlight` en `startKaraokeRecording()` (H3); re-check de sesión tras `await track.play()` (H2); `mixKaraoke()` con guard de reentrada + `btn.disabled` inmediato + `try/finally` + `voiceBlob` local (H5, H16, B2); `loadKaraokeSong()` para toma activa antes de cargar tema (H6); watchdog dúo extendido a no-dúo y no degrada a P1 si `karaokeDuoP2Active` (H8/H9); `onstop` de P1 cierra `karaokePitchDetectionAudioCtx` (H19); borrado `smoothedPitchSolo` (B4); reset `smoothedPitchP1/P2` en toggle Dúo Split y rastro del pentagrama usa el mismo `smoothPitch()` que el punto (B3 + recomendación de smooth); `alert()` → `toast()` (B5); borrada llamada muerta `tryFinalizeDuoVoice()` en onstop P1 (B1); clonar buffer de pitch antes de `detectPitch` (M1); re-check de sesión en `loop()` + `finally` con guard (H10); indentación corregida bloque mic 2 (M2).
- `modules/worklets.js`: `loadVocalGateProcessor(ctx, timeoutMs = 15000)` y `addModuleOnce(..., timeoutMs)` parametrizables (H7).
- `modules/afinador.js`: eliminado nullear de `onchange` en `AfinadorVisual.destroy()` (H11).
- `modules/config.js`: `micTestSession` token por micrófono en `testMicrophone()` con validación tras cada `await` (H12).
- Verificación: `node --check` pasa en los 4 archivos modificados.
