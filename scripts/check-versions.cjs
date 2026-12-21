#!/usr/bin/env node
// scripts/check-versions.cjs
// Verifica que todas las referencias locales a JS/CSS del frontend lleven
// ?v=N, que un mismo archivo use una sola versión y que AGENTS.md y
// ARQUITECTURA.md mantengan actualizado el mapa de versiones.
// Uso: node scripts/check-versions.cjs (también corre dentro de `npm test`).

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DOC_FILES = ['AGENTS.md', 'ARQUITECTURA.md'];

function listRuntimeFiles() {
  const files = [
    'index.html',
    'script.js',
    'cloudflare-storage.js',
    'supabase-config.js',
    'env-config.js'
  ];
  const modulesDir = path.join(ROOT, 'modules');
  if (fs.existsSync(modulesDir)) {
    for (const name of fs.readdirSync(modulesDir).sort()) {
      if (name.endsWith('.js')) files.push(`modules/${name}`);
    }
  }
  return files;
}

// Sustituye comentarios JS por espacios conservando saltos de línea y
// longitudes (para poder calcular el número de línea de cada referencia).
function stripJsComments(text) {
  let out = '';
  let state = 'normal';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (state === 'line') {
      if (ch === '\n' || ch === '\r') {
        state = 'normal';
        out += ch;
      } else {
        out += ' ';
      }
      continue;
    }

    if (state === 'block') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i++;
        state = 'normal';
      } else if (ch === '\n' || ch === '\r') {
        out += ch;
      } else {
        out += ' ';
      }
      continue;
    }

    if (state === 'single' || state === 'double' || state === 'template') {
      out += ch;
      if (ch === '\\') {
        if (i + 1 < text.length) {
          out += text[i + 1];
          i++;
        }
        continue;
      }
      if (
        (state === 'single' && ch === "'") ||
        (state === 'double' && ch === '"') ||
        (state === 'template' && ch === '`')
      ) {
        state = 'normal';
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      out += '  ';
      i++;
      state = 'line';
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i++;
      state = 'block';
      continue;
    }
    if (ch === "'") {
      state = 'single';
      out += ch;
      continue;
    }
    if (ch === '"') {
      state = 'double';
      out += ch;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' '));
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function collectSpecifiers(file, text) {
  const specs = [];
  const addMatches = (regex) => {
    let match;
    while ((match = regex.exec(text)) !== null) {
      specs.push({ spec: match[1], line: lineAt(text, match.index) });
    }
  };

  if (file.endsWith('.html')) {
    const cleaned = stripHtmlComments(text);
    // <script src="..."> y <link href="..."> (el filtro posterior descarta
    // URLs externas y deja solo .js/.css locales).
    const attrRe = /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = attrRe.exec(cleaned)) !== null) {
      specs.push({ spec: m[1], line: lineAt(cleaned, m.index) });
    }
    const globalRe = /\b__PITCH_WORKLET_URL__\s*=\s*["']([^"'\r\n]+)["']/g;
    while ((m = globalRe.exec(cleaned)) !== null) {
      specs.push({ spec: m[1], line: lineAt(cleaned, m.index) });
    }
    return specs;
  }

  const cleaned = stripJsComments(text);
  // import "x" | import ... from "x" | export ... from "x"
  addMatches(/\b(?:import|export)\s+(?:[^;"'`]*?\s+from\s+)?["']([^"'\r\n]+)["']/g);
  // import("x")
  addMatches(/\bimport\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g);
  // new URL("x", import.meta.url)
  addMatches(/\bnew\s+URL\s*\(\s*["']([^"'\r\n]+)["']\s*,\s*import\.meta\.url\s*\)/g);
  // new Worker("x")
  addMatches(/\bnew\s+Worker\s*\(\s*["']([^"'\r\n]+)["']/g);

  return specs.map((s) => {
    // Recalcular la línea sobre el texto limpio (mismas longitudes).
    s.line = s.line || 1;
    return s;
  });
}

function normalizeLocalSpecifier(spec) {
  // Externos / protocolos / data URIs: no son módulos locales versionados.
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(spec)) return { skip: true };

  const q = spec.indexOf('?');
  const h = spec.indexOf('#');
  const basePart = q >= 0 ? spec.slice(0, q) : (h >= 0 ? spec.slice(0, h) : spec);
  if (!/\.(?:js|css)$/i.test(basePart)) return { skip: true };

  if (h >= 0) return { error: `query/hash no permitido (${spec})` };
  if (q < 0) return { missing: true, basePart };
  const query = spec.slice(q);
  const vm = /^\?v=(\d+)$/.exec(query);
  if (!vm) return { error: `versión inválida "${query}" (se espera ?v=N)` };
  const version = Number(vm[1]);
  if (!Number.isInteger(version) || version < 1) {
    return { error: `versión inválida "${query}" (debe ser entero >= 1)` };
  }
  return { basePart, version };
}

function resolveLocalPath(basePart, fromFile) {
  if (basePart.startsWith('/')) {
    return path.posix.normalize(basePart.slice(1));
  }
  const fromDir = path.posix.dirname(fromFile);
  return path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, basePart));
}

function parseDocVersionMap(docFile) {
  const full = path.join(ROOT, docFile);
  const map = new Map();
  if (!fs.existsSync(full)) {
    return { map, missingFile: true };
  }
  const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    const m = /^\s*-\s+`([^`]+?\.(?:js|css))\?v=(\d+)`/.exec(line);
    if (!m) return;
    const key = m[1].replace(/^\.\//, '');
    map.set(key, { version: Number(m[2]), line: index + 1 });
  });
  return { map, missingFile: false };
}

function main() {
  const errors = [];
  const moduleVersions = new Map();
  const runtimeFiles = listRuntimeFiles();
  let refCount = 0;

  for (const rel of runtimeFiles) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      errors.push(`${rel}: archivo listado en runtime pero no existe`);
      continue;
    }
    const text = fs.readFileSync(full, 'utf8');
    const specs = collectSpecifiers(rel, text);
    for (const { spec, line } of specs) {
      const parsed = normalizeLocalSpecifier(spec);
      if (parsed.skip) continue;
      const where = `${rel}:${line}`;
      if (parsed.error) {
        errors.push(`${where}: ${parsed.error} en "${spec}"`);
        continue;
      }
      if (parsed.missing) {
        errors.push(`${where}: referencia sin versión "${spec}" (agrega ?v=N)`);
        continue;
      }

      const resolved = resolveLocalPath(parsed.basePart, rel);
      if (resolved.startsWith('..') || !fs.existsSync(path.join(ROOT, resolved))) {
        errors.push(`${where}: el archivo referenciado no existe: "${spec}" -> ${resolved}`);
        continue;
      }

      refCount++;
      const prev = moduleVersions.get(resolved);
      if (!prev) {
        moduleVersions.set(resolved, {
          version: parsed.version,
          firstRef: where,
          refs: [where]
        });
      } else {
        prev.refs.push(where);
        if (prev.version !== parsed.version) {
          errors.push(
            `${where}: versión divergente para ${resolved} (` +
            `v${parsed.version} aquí, v${prev.version} en ${prev.firstRef})`
          );
        }
      }
    }
  }

  // Verificar que cada módulo referenciado aparezca con la MISMA versión en
  // ambos documentos y que no queden entradas obsoletas en el mapa.
  for (const docFile of DOC_FILES) {
    const { map, missingFile } = parseDocVersionMap(docFile);
    if (missingFile) {
      errors.push(`${docFile}: no existe`);
      continue;
    }
    for (const [mod, info] of moduleVersions) {
      const docEntry = map.get(mod);
      if (!docEntry) {
        errors.push(`${docFile}: falta en el mapa de versiones "${mod}?v=${info.version}"`);
      } else if (docEntry.version !== info.version) {
        errors.push(
          `${docFile}:${docEntry.line}: ${mod} está en v${docEntry.version} ` +
          `pero el código usa v${info.version}`
        );
      }
    }
    for (const [mod, docEntry] of map) {
      if (!moduleVersions.has(mod)) {
        errors.push(`${docFile}:${docEntry.line}: entrada de mapa sin referencia en el código: ${mod}`);
      }
    }
  }

  if (errors.length) {
    console.error(`❌ check-versions: ${errors.length} problema(s):`);
    for (const err of errors) console.error(`  - ${err}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `✅ check-versions: ${refCount} referencias locales, ` +
    `${moduleVersions.size} módulos versionados y mapas de AGENTS.md/ARQUITECTURA.md coherentes.`
  );
}

main();
