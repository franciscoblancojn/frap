#!/usr/bin/env node
'use strict';
// CLI para agentes (skill frap-equipo): el equipo del usuario y a quién está asignada esta sesión.
// Uso:
//   node frap-team.js quien          persona asignada a la sesión de FRAP donde corre (rol y descripción)
//   node frap-team.js sesion         ícono y nombre de la sesión de FRAP donde corre, en una línea (p. ej. para notas)
//   node frap-team.js yo             quién del equipo es el usuario de FRAP (switch «Yo»)
//   node frap-team.js list           el equipo, por rol
//   node frap-team.js show <nombre>  una persona (por nombre o id)

const os = require('os');
const path = require('path');
const team = require('./team');

const FRAP_HOME = process.env.FRAP_HOME || path.join(os.homedir(), '.config', 'frap');
const USAGE = 'Uso:\n  frap-team quien\n  frap-team sesion\n  frap-team yo\n  frap-team list\n  frap-team show <nombre>';

const card = (p) => `${p.icon || '👤'} ${p.name} — ${p.role}${p.yo ? ' · es el usuario de FRAP (yo)' : ''}${p.descripcion ? `\n${p.descripcion.split('\n').map((l) => `   ${l}`).join('\n')}` : ''}`;

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(USAGE); return; }
  const { people, roles, roleDefs } = team.load();
  if (cmd === 'sesion' || cmd === 'sesión' || cmd === 'session') {
    const s = team.currentSession(FRAP_HOME);
    if (!s) { console.log('(esta terminal no es una sesión de FRAP)'); return; }
    console.log(team.sessionLabel(s.meta || {}) || s.sid);
    return;
  }
  if (cmd === 'yo' || cmd === 'me') {
    const p = people.find((x) => x.yo);
    console.log(p ? `El usuario de FRAP es:\n${card(p)}` : 'Nadie del equipo está marcado como «Yo» (el usuario lo marca en FRAP → Equipo).');
    return;
  }
  if (cmd === 'quien' || cmd === 'who') {
    const s = team.currentSession(FRAP_HOME);
    if (!s) { console.log('Esta terminal no es una sesión de FRAP (no se puede saber a quién está asignada).'); return; }
    const id = s.meta && s.meta.person;
    const p = id && people.find((x) => x.id === id);
    if (!p) { console.log(`La sesión «${(s.meta && s.meta.title) || s.sid}» no está asignada a nadie del equipo.${people.length ? ' Equipo: frap-team list' : ''}`); return; }
    console.log(`Esta sesión está asignada a:\n${card(p)}`);
    const yo = people.find((x) => x.yo);
    if (yo && yo !== p) console.log(`\nEl usuario de FRAP (yo) es: ${yo.name} — ${yo.role}`);
    return;
  }
  if (cmd === 'list') {
    if (!people.length) { console.log(`Sin equipo todavía (${team.TEAM_FILE}). El usuario lo crea en FRAP.`); return; }
    for (const r of roles) {
      const of = people.filter((p) => p.role === r);
      if (!of.length) continue;
      console.log(`## ${(roleDefs.find((d) => d.name === r) || {}).icon || ''} ${r}`.replace('##  ', '## '));
      for (const p of of) console.log(card(p));
      console.log('');
    }
    return;
  }
  if (cmd === 'show') {
    const q = rest.join(' ').trim();
    if (!q) throw new Error('Falta el nombre');
    const p = team.find(q);
    if (!p) throw new Error(`No hay nadie llamado «${q}» en el equipo. Equipo: ${people.map((x) => x.name).join(', ') || '(vacío)'}`);
    console.log(card(p));
    return;
  }
  throw new Error(USAGE);
}

try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
