#!/usr/bin/env node
// scripts/check-syntax.cjs
// Valida la sintaxis de todos los módulos JS del proyecto con `node --check`
// (input-type=module vía STDIN) antes de ejecutar la app. Detecta errores de
// sintaxis como el histórico de micManager.js sin necesidad de arrancar el
// navegador.
// Uso: node scripts/check-syntax.cjs  (también corre dentro de `npm test`)

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

// Archivos JS locales que se deben validar (coinciden con los de check-versions).
const FILES = [
  'script.js',
  'cloudflare-storage.js',
  'supabase-config.js',
  'env-config.js',
  // modules/*.js (orden alfabético)
];

const modulesDir = path.join(ROOT, 'modules');
if (fs.existsSync(modulesDir)) {
  for (const name of fs.readdirSync(modulesDir).sort()) {
    if (name.endsWith('.js')) FILES.push(`modules/${name}`);
  }
}

function checkSyntax(rel) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) {
    return { ok: false, rel, error: `archivo no encontrado: ${rel}` };
  }
  const source = fs.readFileSync(full, 'utf8');
  try {
    // --input-type=module solo acepta STDIN (no --eval/-e con archivo), así que
    // pasamos el fuente por stdin. Esto valida la sintaxis ESM (import/export)
    // exactamente como la interpretaría Node al cargar el módulo.
    execFileSync('node', ['--check', '--input-type=module'], {
      input: source,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    return { ok: true, rel };
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr) : String(err);
    // Node imprime "[stdin]:N" — lo reescribimos con el nombre real del archivo.
    const cleaned = stderr.replace(/\[stdin\]/g, rel);
    return { ok: false, rel, error: cleaned.trim() };
  }
}

function main() {
  const errors = [];
  let checked = 0;

  for (const rel of FILES) {
    const result = checkSyntax(rel);
    checked++;
    if (!result.ok) {
      errors.push(`${result.rel}:\n${result.error}`);
    }
  }

  if (errors.length) {
    console.error(`❌ check-syntax: ${errors.length} archivo(s) con error(es) de sintaxis de ${checked} revisado(s):`);
    for (const e of errors) console.error(`\n  - ${e}`);
    process.exitCode = 1;
    return;
  }

  console.log(`✅ check-syntax: ${checked} archivo(s) JS revisado(s), sin errores de sintaxis.`);
}

main();
