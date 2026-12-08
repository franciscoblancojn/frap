'use strict';
// scripts/deploy.js (npm run push-v): versión, notas y CHANGELOG. No toca git: solo las funciones puras.
const test = require('node:test');
const assert = require('node:assert/strict');
const { bump, pendingNotes, notesFromCommits, closeChangelog } = require('../scripts/deploy');

test('deploy: bump major/minor/patch y rechaza lo inválido', () => {
  assert.equal(bump('1.3.0', 'patch'), '1.3.1');
  assert.equal(bump('1.3.7', 'minor'), '1.4.0');
  assert.equal(bump('1.3.7', 'major'), '2.0.0');
  assert.throws(() => bump('1.3.0', 'grande'), /Uso/);
  assert.throws(() => bump('1.3', 'patch'), /inválida/);
});

test('deploy: notas de [Sin publicar] o de los commits', () => {
  const md = '# Changelog\n\n## [Sin publicar]\n\n- Visor\n- Deploy\n\n## [1.3.0] - 2026-12-01\n\n- Viejo\n';
  assert.equal(pendingNotes(md), '- Visor\n- Deploy');
  assert.equal(pendingNotes('# Changelog\n\n## [Sin publicar]\n\n## [1.3.0] - x\n- a\n'), '');
  assert.equal(pendingNotes(''), '');
  assert.equal(notesFromCommits(['Modo visor', 'frap 1.3.0', 'Merge branch x', '']), '- Modo visor');
  assert.equal(notesFromCommits([]), '- Mantenimiento');
});

test('deploy: closeChangelog cierra la sección y deja una [Sin publicar] vacía', () => {
  const md = '# Changelog\n\n## [Sin publicar]\n\n- Visor\n\n## [1.3.0] - 2026-12-01\n\n- Viejo\n';
  const out = closeChangelog(md, '1.4.0', '2026-12-08', '- Visor');
  assert.equal(out, '# Changelog\n\n## [Sin publicar]\n\n## [1.4.0] - 2026-12-08\n\n- Visor\n\n## [1.3.0] - 2026-12-01\n\n- Viejo\n');
  const fresh = closeChangelog('', '1.3.1', '2026-12-08', '- A');
  assert.match(fresh, /^# Changelog\n/);
  assert.match(fresh, /## \[Sin publicar\]\n\n## \[1\.3\.1\] - 2026-12-08\n\n- A\n$/);
  const noPending = closeChangelog('# Changelog\n\n## [1.3.0] - x\n\n- a\n', '1.3.1', 'd', '- b');
  assert.ok(noPending.indexOf('[Sin publicar]') < noPending.indexOf('[1.3.1]') && noPending.indexOf('[1.3.1]') < noPending.indexOf('[1.3.0]'));
});
