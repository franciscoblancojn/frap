#!/usr/bin/env node
'use strict';
// Publica una versión de FRAP (como `npm run push-v` del plugin frap-wordpress):
//   1. Comprueba que estás en master y al día con origin. Los cambios sin commit (respetando .gitignore) entran en el
//      commit de la versión: se listan antes.
//   2. Corre `npm run check` (no se publica si falla).
//   3. Sube la versión de package.json (major | minor | patch). El bridge la lee de ahí y la UI la muestra.
//   4. CHANGELOG.md: «## [Sin publicar]» pasa a «## [X.Y.Z] - AAAA-MM-DD». Si esa sección no existe o está vacía,
//      se arma con los commits desde la versión anterior.
//   5. Commit «frap X.Y.Z» (con esos cambios), tag vX.Y.Z y push de master y del tag. El workflow .github/workflows/release.yml
//      crea la release en GitHub con las notas de esa versión del CHANGELOG.
// Uso: npm run push-v -- patch|minor|major [--dry-run]
//      --dry-run: muestra la versión y las notas sin tocar nada.
// Solo librería estándar de Node.

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = path.join(ROOT, 'package.json');
const CHANGELOG = path.join(ROOT, 'CHANGELOG.md');
const BRANCH = process.env.FRAP_DEPLOY_BRANCH || 'master';
const PENDING = '## [Sin publicar]';
const NAME = 'FRAP'; // nombre en mensajes, CHANGELOG y release
const SLUG = 'frap'; // asunto del commit de versión: «frap X.Y.Z»

/** '1.3.0' + 'minor' → '1.4.0' */
function bump(version, kind) {
  const m = String(version).match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`Versión inválida en package.json: ${version}`);
  let [maj, min, pat] = m.slice(1).map(Number);
  if (kind === 'major') { maj++; min = 0; pat = 0; } else if (kind === 'minor') { min++; pat = 0; } else if (kind === 'patch') pat++;
  else throw new Error('Uso: npm run push-v -- patch|minor|major [--dry-run]');
  return `${maj}.${min}.${pat}`;
}

/** Texto de la sección «[Sin publicar]» (sin su título), o '' si no está o está vacía. */
function pendingNotes(md) {
  const lines = String(md || '').split('\n');
  const i = lines.findIndex((l) => l.trim().startsWith(PENDING));
  if (i < 0) return '';
  const out = [];
  for (let j = i + 1; j < lines.length && !/^## /.test(lines[j]); j++) out.push(lines[j]);
  return out.join('\n').trim();
}

/** Notas a partir de los asuntos de los commits (sin merges ni los commits de versión). */
function notesFromCommits(subjects) {
  const list = subjects.map((s) => s.trim()).filter((s) => s && !/^frap(-rust)? \d+\.\d+\.\d+$/.test(s) && !/^Merge /.test(s));
  return list.length ? list.map((s) => `- ${s}`).join('\n') : '- Mantenimiento';
}

/**
 * CHANGELOG nuevo: la sección «[Sin publicar]» (o una nueva, arriba) queda como «[X.Y.Z] - fecha» con `notes`, y se deja
 * una «[Sin publicar]» vacía arriba para lo siguiente.
 */
function closeChangelog(md, version, date, notes) {
  const head = `# Changelog\n\nCambios de ${NAME} por versión (\`npm run push-v -- patch|minor|major\`).\n`;
  const section = `## [${version}] - ${date}\n\n${notes.trim()}\n`;
  let body = String(md || '').trim() ? String(md) : head;
  const lines = body.split('\n');
  const i = lines.findIndex((l) => l.trim().startsWith(PENDING));
  if (i >= 0) {
    let j = i + 1;
    while (j < lines.length && !/^## /.test(lines[j])) j++;
    lines.splice(i, j - i, `${PENDING}\n`, section);
    body = lines.join('\n');
  } else {
    const k = lines.findIndex((l) => /^## /.test(l));
    if (k < 0) body = `${body.trimEnd()}\n\n${PENDING}\n\n${section}`;
    else { lines.splice(k, 0, `${PENDING}\n`, section); body = lines.join('\n'); }
  }
  return `${body.replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitLoud = (...args) => { const r = spawnSync('git', args, { cwd: ROOT, stdio: 'inherit' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')} falló`); };
function fail(msg) { console.error(`✗ ${msg}`); process.exit(1); }

function main(argv) {
  const kind = argv.find((a) => !a.startsWith('-'));
  const dry = argv.includes('--dry-run');
  const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8'));
  const version = bump(pkg.version, kind);
  const tag = `v${version}`;

  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== BRANCH && !dry) fail(`Estás en «${branch}»: las versiones se publican desde ${BRANCH}.`);
  const pending = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: ROOT, encoding: 'utf8' }).replace(/\s+$/, ''); // sin trim al inicio: « M» es parte del formato
  if (git('tag', '--list', tag)) fail(`El tag ${tag} ya existe.`);
  if (!dry) {
    try { git('fetch', '--quiet', 'origin', BRANCH); } catch (_) { fail(`No se pudo traer origin/${BRANCH}.`); }
    if (git('rev-list', '--count', `HEAD..origin/${BRANCH}`) !== '0') fail(`origin/${BRANCH} tiene commits que no tienes: haz pull antes.`);
  }

  // notas: las de «[Sin publicar]» o los commits desde la versión anterior
  const md = fs.existsSync(CHANGELOG) ? fs.readFileSync(CHANGELOG, 'utf8') : '';
  let notes = pendingNotes(md);
  if (!notes) {
    let since = '';
    try { since = git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'); } catch (_) { since = ''; }
    const subjects = git('log', '--no-merges', '--format=%s', ...(since ? [`${since}..HEAD`] : ['-n', '30'])).split('\n');
    notes = notesFromCommits(subjects);
  }
  const date = new Date().toISOString().slice(0, 10);

  console.log(`→ ${NAME} ${pkg.version} → ${version} (${tag})\n\n${notes}\n`);
  if (pending) console.log(`→ Cambios sin commit que entran en el commit «${SLUG} ${version}»:\n${pending.split('\n').map((l) => `   ${l}`).join('\n')}\n`);
  if (dry) { console.log('(--dry-run: no se tocó nada)'); return; }

  console.log('→ npm run check…');
  const chk = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'check'], { cwd: ROOT, stdio: 'inherit' });
  if (chk.status !== 0) fail('npm run check falló: no se publica.');

  pkg.version = version;
  fs.writeFileSync(PKG, `${JSON.stringify(pkg, null, 2)}\n`);
  fs.writeFileSync(CHANGELOG, closeChangelog(md, version, date, notes));
  console.log(`✓ package.json: ${version}\n✓ CHANGELOG.md: [${version}] - ${date}`);

  gitLoud('add', '-A');
  gitLoud('commit', '-m', `${SLUG} ${version}`);
  gitLoud('tag', '-a', tag, '-m', `${NAME} ${version}`);
  // sin «|| true»: si el push falla, se ve el error
  gitLoud('push', 'origin', BRANCH);
  gitLoud('push', 'origin', tag);
  console.log(`\n✓ ${NAME} ${version} publicado. El workflow «release» crea la release ${tag} en GitHub.`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (e) { fail(e.message); }
}
module.exports = { bump, pendingNotes, notesFromCommits, closeChangelog };
