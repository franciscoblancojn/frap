#!/usr/bin/env node
'use strict';
// Espejo FRAP ↔ FRAP-Rust. Este archivo es IDÉNTICO en los dos repos (el propio chequeo lo comprueba).
//
// FRAP (web + bridge Node) y FRAP-Rust (nativo) son el mismo producto en dos implementaciones. Una regla escrita no se
// cumple sola: este script falla si el otro repo (en ../frap o ../frap-rust, o FRAP_DIR / FRAP_RUST_DIR) no coincide en:
//   1. los archivos del harness (los mismos en los dos),
//   2. los scripts de package.json (los mismos nombres),
//   3. la sección «Espejo» de CLAUDE.md (texto idéntico),
//   4. los archivos que deben ser byte a byte iguales (este script y tests/deploy.test.js),
//   5. las operaciones del protocolo: las del bridge de Node = docs/ops-node.json de frap-rust, y frap-rust no puede
//      tener operaciones que Node no tenga.
// Sin el otro repo (p. ej. en CI, donde solo se descarga uno) se omite con un aviso; FRAP_ESPEJO_ESTRICTO=1 lo vuelve error.
// Solo librería estándar de Node. Uso: node scripts/espejo.js

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const IS_RUST = fs.existsSync(path.join(ROOT, 'Cargo.toml'));
const OTHER_NAME = IS_RUST ? 'frap' : 'frap-rust';
const OTHER = path.resolve(
  (IS_RUST ? process.env.FRAP_DIR || process.env.FRAP_REF : process.env.FRAP_RUST_DIR) || path.join(ROOT, '..', OTHER_NAME)
);
const WEB = IS_RUST ? OTHER : ROOT;
const RUST = IS_RUST ? ROOT : OTHER;

/** Archivos que los dos repos deben tener. */
const HARNESS_FILES = [
  'CLAUDE.md', 'README.md', 'CHANGELOG.md', '.gitignore', 'package.json',
  'docs/ARCHITECTURE.md', 'docs/ROADMAP.md',
  'scripts/check.js', 'scripts/deploy.js', 'scripts/espejo.js',
  'tests/deploy.test.js', '.github/workflows/release.yml',
];
/** Archivos que deben ser idénticos byte a byte. */
const IDENTICAL = ['scripts/espejo.js', 'tests/deploy.test.js'];
const BLOCK_START = '<!-- ESPEJO:INICIO -->';
const BLOCK_END = '<!-- ESPEJO:FIN -->';

/** Sección «Espejo» de un CLAUDE.md (entre los marcadores, sin ellos), o null. */
function mirrorBlock(md) {
  const a = md.indexOf(BLOCK_START);
  const b = md.indexOf(BLOCK_END);
  return a >= 0 && b > a ? md.slice(a + BLOCK_START.length, b).trim() : null;
}

/** Nombres de las operaciones del objeto `ops` de bridge/frap-bridge.js (lectura estática, sin arrancar nada). */
function nodeOps(src) {
  const start = src.indexOf('const ops = {');
  if (start < 0) return null;
  const keys = [];
  for (const line of src.slice(start).split('\n').slice(1)) {
    if (/^};/.test(line)) break;
    const m = /^ {2}(?:'([^']+)'|([A-Za-z_$][\w$]*))\s*:/.exec(line);
    if (m) keys.push(m[1] || m[2]);
  }
  return keys;
}

/** Operaciones que frap-rust dice implementar (`OPS` en crates/frap-core/src/server.rs). */
function rustOps(src) {
  const m = /pub const OPS: &\[&str\] = &\[([\s\S]*?)\];/.exec(src);
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
}

function run() {
  let failed = 0;
  const fail = (msg) => { failed++; console.error(`✗ espejo: ${msg}`); };
  const ok = (msg) => console.log(`✓ espejo: ${msg}`);
  const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');

  if (!fs.existsSync(OTHER) || !fs.existsSync(path.join(OTHER, 'CLAUDE.md'))) {
    const msg = `no encuentro el otro repo (${OTHER}); defínelo con ${IS_RUST ? 'FRAP_DIR' : 'FRAP_RUST_DIR'}`;
    if (process.env.FRAP_ESPEJO_ESTRICTO === '1') { console.error(`✗ espejo: ${msg}`); return 1; }
    console.log(`· espejo omitido: ${msg}`);
    return 0;
  }

  // 1. archivos del harness
  for (const f of HARNESS_FILES) {
    for (const [name, root] of [['frap', WEB], ['frap-rust', RUST]]) {
      if (!fs.existsSync(path.join(root, f))) fail(`${name} no tiene ${f}: agrégalo (el harness es el mismo en los dos repos)`);
    }
  }
  if (!failed) ok(`los ${HARNESS_FILES.length} archivos del harness existen en los dos repos`);

  // 2. scripts de package.json
  try {
    const sw = Object.keys(JSON.parse(read(WEB, 'package.json')).scripts || {}).sort();
    const sr = Object.keys(JSON.parse(read(RUST, 'package.json')).scripts || {}).sort();
    if (sw.join() !== sr.join()) fail(`scripts de package.json distintos: frap [${sw}] ≠ frap-rust [${sr}]`);
    else ok(`scripts de package.json iguales (${sw.join(', ')})`);
  } catch (e) { fail(`package.json: ${e.message}`); }

  // 3. sección «Espejo» de CLAUDE.md
  try {
    const bw = mirrorBlock(read(WEB, 'CLAUDE.md'));
    const br = mirrorBlock(read(RUST, 'CLAUDE.md'));
    if (bw === null || br === null) fail(`falta la sección «Espejo» (entre ${BLOCK_START} y ${BLOCK_END}) en ${bw === null ? 'frap' : 'frap-rust'}/CLAUDE.md`);
    else if (bw !== br) fail('la sección «Espejo» de CLAUDE.md es distinta en los dos repos (debe ser idéntica)');
    else ok('sección «Espejo» de CLAUDE.md idéntica');
  } catch (e) { fail(`CLAUDE.md: ${e.message}`); }

  // 4. archivos idénticos
  for (const f of IDENTICAL) {
    try {
      if (read(WEB, f) !== read(RUST, f)) fail(`${f} es distinto en los dos repos (debe ser idéntico): copia el cambio al otro`);
      else ok(`${f} idéntico`);
    } catch (e) { fail(`${f}: ${e.message}`); }
  }

  // 5. operaciones del protocolo
  try {
    const node = nodeOps(read(WEB, 'bridge/frap-bridge.js'));
    const snap = JSON.parse(read(RUST, 'docs/ops-node.json'));
    const rust = rustOps(read(RUST, 'crates/frap-core/src/server.rs'));
    if (!node) fail('no pude leer las operaciones de bridge/frap-bridge.js (¿cambió `const ops = {`?)');
    else if (!rust) fail('no pude leer `OPS` de crates/frap-core/src/server.rs');
    else {
      const sn = new Set(node), ss = new Set(snap), sr = new Set(rust);
      const nuevas = node.filter((o) => !ss.has(o)), quitadas = snap.filter((o) => !sn.has(o)), soloRust = rust.filter((o) => !sn.has(o));
      if (nuevas.length) fail(`operaciones nuevas en el bridge de Node que frap-rust no conoce: ${nuevas.join(', ')} → regenera docs/ops-node.json (node scripts/node-ops.js) y pórtalas o déjalas como pendientes en docs/PARITY.md`);
      if (quitadas.length) fail(`operaciones eliminadas del bridge de Node que siguen en frap-rust/docs/ops-node.json: ${quitadas.join(', ')} → elimínalas también en frap-rust`);
      if (soloRust.length) fail(`operaciones solo en frap-rust (Node no las tiene): ${soloRust.join(', ')} → agrégalas al bridge de Node o quítalas de Rust`);
      if (!nuevas.length && !quitadas.length && !soloRust.length) ok(`operaciones: ${node.length} en Node = snapshot de frap-rust; ${rust.length} implementadas en Rust, ninguna fuera de Node`);
    }
  } catch (e) { fail(`operaciones: ${e.message}`); }

  if (failed) console.error(`\n${failed} diferencia(s) entre frap y frap-rust: aplica el cambio en el otro repo (regla «Espejo» de CLAUDE.md)`);
  return failed ? 1 : 0;
}

if (require.main === module) process.exit(run());
module.exports = { mirrorBlock, nodeOps, rustOps };
