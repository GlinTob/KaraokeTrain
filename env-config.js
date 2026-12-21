// env-config.js — Configuración runtime inyectada como script ClÁSICO (se ejecuta
// sincrónicamente en <head>, antes que los módulos, que son diferidos por defecto).
//
// Antes era un <script> inline en index.html. La CSP de vercel.json
// (script-src 'self' + hashes) lo bloqueaba en cuanto su contenido cambiaba
// (el SHA-256 del hash permitido dejaba de coincidir) y la app arrancaba en
// producción SIN Supabase ni token R2. Como archivo externo siempre está
// permitido por 'self' y ya no hay hashes que mantener sincronizados.
//
// NOTA DE SEGURIDAD: este archivo es PÚBLICO (lo descarga cualquier visitante).
// La anon key de Supabase es pública por diseño (la protección real es RLS),
// pero el UPLOAD_TOKEN de R2 concede subida/borrado de objetos: ver la nota
// de rotación en ARQUITECTURA.md. No añadir aquí ningún otro secreto.

(function () {
  window.VITE_SUPABASE_URL = "https://qfvhwbmgeunvgjwmlxjd.supabase.co";
  window.VITE_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFmdmh3Ym1nZXVudmdqd21seGpkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY2MzI5NTksImV4cCI6MjEwMjIwODk1OX0.VHm0pxBrhSg3q5E1KfU8EhBmNKdwBFiRTEmoO4Om3Os";
  window.VITE_CLOUDFLARE_R2_BASE_URL = "https://vocal-app-storage-worker.jodatomx.workers.dev";
  window.CLOUDFLARE_UPLOAD_TOKEN = "52111f09575058c7597e229d8789b5f54865af6f5032048a08a57722eeb998be";
  window.CLOUDFLARE_R2_CONFIG = {
    uploadUrl: window.VITE_CLOUDFLARE_R2_BASE_URL
  };
})();
