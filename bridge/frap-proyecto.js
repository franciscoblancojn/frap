#!/usr/bin/env node
'use strict';
// CLI para agentes (skill frap-proyectos): los proyectos del usuario y a cuál está asignada esta sesión.
// Uso:
//   node frap-proyecto.js contexto              proyecto de la sesión de FRAP donde corre (o el de su carpeta)
//   node frap-proyecto.js list
//   node frap-proyecto.js show <proyecto>
//   node frap-proyecto.js new "<título>" [--desc …] [--icono …] [--carpeta …]… [--repo …]… [--persona …]…
//   node frap-proyecto.js edit <proyecto> [--titulo …] [--desc …] [--icono …]
//   node frap-proyecto.js carpeta <proyecto> <ruta> [--quitar]
//   node frap-proyecto.js servidor <proyecto> <servidor-ssh> --tipo <qa|pruebas|produccion> [--nota …] [--quitar]
//   node frap-proyecto.js asignar <proyecto>    asigna ESTA sesión al proyecto
//   node frap-proyecto.js desasignar            quita ESTA sesión de su proyecto
//   node frap-proyecto.js persona <proyecto> <persona> [--quitar]
//   node frap-proyecto.js repo <proyecto> <url-o-ruta> [--nota …] [--quitar]
//   node frap-proyecto.js conectar <origen> <destino> --titulo … [--desc …]   (destino: proyecto o issue AVE-303)
//   node frap-proyecto.js conexiones [proyecto]
//   node frap-proyecto.js desconectar <n>

const os = require('os');
const path = require('path');
const proyectos = require('./proyectos');
const team = require('./team');
const ssh = require('./ssh');
const conexiones = require('./conexiones');
const { ID_RE } = require('./issues');

const FRAP_HOME = process.env.FRAP_HOME || path.join(os.homedir(), '.config', 'frap');
const sshHosts = () => ssh.loadHosts(path.join(FRAP_HOME, 'ssh.env')).map((c) => ({ id: c.id, name: c.name || c.id }));
const TIPO_LABEL = { qa: 'QA', pruebas: 'Pruebas', produccion: 'Producción' };
const USAGE = `Uso:
  frap-proyecto contexto
  frap-proyecto list
  frap-proyecto show <proyecto>
  frap-proyecto new "<título>" [--desc …] [--icono …] [--carpeta …] [--repo …] [--persona …]
  frap-proyecto edit <proyecto> [--titulo …] [--desc …] [--icono …]
  frap-proyecto carpeta <proyecto> <ruta> [--quitar]
  frap-proyecto servidor <proyecto> <servidor-ssh> --tipo <qa|pruebas|produccion> [--nota …] [--quitar]
  frap-proyecto asignar <proyecto>
  frap-proyecto desasignar
  frap-proyecto persona <proyecto> <persona> [--quitar]
  frap-proyecto repo <proyecto> <url-o-ruta> [--nota …] [--quitar]
  frap-proyecto conectar <origen> <destino> --titulo … [--desc …]
  frap-proyecto conexiones [proyecto]
  frap-proyecto desconectar <n>`;
const FLAGS = new Set(['quitar']); // opciones sin valor

function parse(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (FLAGS.has(k)) { opt[k] = true; continue; }
      const v = argv[++i];
      if (v == null) throw new Error(`Falta el valor de ${a}`);
      (opt[k] = opt[k] || []).push(v);
      continue;
    }
    pos.push(a);
  }
  return { pos, opt };
}
const last = (o, k) => (o[k] ? o[k][o[k].length - 1] : undefined);
const head = (p) => `${p.icon || '📁'} ${p.title} (${p.id})`;

/** Sesión de FRAP donde corre la IA → datos para guardarla en el proyecto. */
function sessionLink() {
  const s = team.currentSession(FRAP_HOME);
  if (!s) return null;
  const m = s.meta || {};
  return { sid: s.sid, cwd: m.cwd || '', title: (m.named && m.title) || m.title || '', kind: m.kind || 'claude', ...(m.icon ? { icon: m.icon } : {}), ...(m.person ? { person: m.person } : {}) };
}
function needProject(q) {
  if (!q) throw new Error(`Falta el proyecto\n${USAGE}`);
  const p = proyectos.find(q);
  if (!p) {
    const all = proyectos.list();
    throw new Error(`No hay un proyecto «${q}» (o hay varios parecidos). Proyectos: ${all.map((x) => x.title).join(', ') || '(ninguno)'}. Para crearlo: frap-proyecto new "${q}"`);
  }
  return p;
}
/** Una conexión en una línea, vista desde el proyecto `me` (→ sale de él, ← llega a él). */
function conLine(c, me) {
  const all = proyectos.list();
  const name = (id) => { const x = all.find((q) => q.id === id); return x ? x.title : id; };
  const to = c.to.type === 'issue' ? `issue ${c.to.id}` : name(c.to.id);
  const text = me && c.to.id === me && c.to.type === 'proyecto' ? `← ${name(c.from)}` : me ? `→ ${to}` : `${name(c.from)} → ${to}`;
  return `#${c.id} ${text} · «${c.title}»${c.descripcion ? ` — ${c.descripcion}` : ''}`;
}
function card(p) {
  const people = (p.people || []).map((id) => team.load().people.find((x) => x.id === id)).filter(Boolean);
  const out = [head(p)];
  if (p.descripcion) out.push(p.descripcion.split('\n').map((l) => `  ${l}`).join('\n'));
  out.push(`Carpetas:${(p.carpetas || []).length ? '' : ' (ninguna)'}`);
  for (const c of p.carpetas || []) out.push(`  - ${c}`);
  out.push(`Repositorios: ${(p.repos || []).length ? '' : '(ninguno)'}`);
  for (const r of p.repos || []) out.push(`  - ${r.url}${r.nota ? ` — ${r.nota}` : ''}`);
  out.push(`Servidores SSH:${(p.servidores || []).length ? '' : ' (ninguno)'}`);
  for (const x of p.servidores || []) out.push(`  - ${x.name} [${TIPO_LABEL[x.tipo] || x.tipo}]${x.nota ? ` — ${x.nota}` : ''}`);
  if ((p.servidores || []).length) out.push('  (para entrar: skill frap-ssh; producción solo con OK del usuario)');
  out.push(`Personas: ${people.length ? '' : '(ninguna)'}`);
  for (const x of people) out.push(`  - ${x.icon || '👤'} ${x.name} — ${x.role}${x.yo ? ' (es el usuario de FRAP)' : ''}`);
  if (people.length) out.push('  (rol y cómo tratarlas: frap-team show <nombre>)');
  const cons = conexiones.ofProject(p.id);
  out.push(`Conexiones:${cons.length ? '' : ' (ninguna)'}`);
  for (const c of cons) out.push(`  - ${conLine(c, p.id)}`);
  out.push(`Sesiones de IA: ${(p.sessions || []).length ? '' : '(ninguna)'}`);
  for (const s of p.sessions || []) out.push(`  - ${s.icon ? `${s.icon} ` : ''}${s.title || s.sid} [${s.kind}]${s.cwd ? ` ${s.cwd}` : ''}`);
  return out.join('\n');
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(USAGE); return; }
  const { pos, opt } = parse(rest);
  if (cmd === 'contexto' || cmd === 'actual' || cmd === 'context') {
    const s = team.currentSession(FRAP_HOME);
    let p = s && proyectos.ofSession(s.sid);
    let via = 'asignado a esta sesión';
    if (!p) {
      const dir = (s && s.meta && s.meta.cwd) || process.cwd();
      p = proyectos.ofFolder(dir);
      via = `por su carpeta (${dir}); no hay una asignación explícita: «frap-proyecto asignar ${p ? p.id : '<proyecto>'}»`;
    }
    if (!p) {
      const all = proyectos.list();
      console.log(`Esta sesión no está asignada a ningún proyecto ni su carpeta es de uno.${all.length ? ` Proyectos: ${all.map((x) => x.title).join(', ')}.` : ' Aún no hay proyectos (el usuario los crea en FRAP → Proyectos).'}`);
      return;
    }
    console.log(`Proyecto ${via}:\n${card(p)}`);
    return;
  }
  if (cmd === 'list') {
    const all = proyectos.list();
    if (!all.length) { console.log(`Sin proyectos todavía (${proyectos.PROY_FILE}). El usuario los crea en FRAP → Proyectos.`); return; }
    for (const p of all) console.log(`${head(p)} — ${(p.repos || []).length} repo(s), ${(p.people || []).length} persona(s), ${(p.sessions || []).length} sesión(es)${(p.carpetas || []).length ? ` · ${p.carpetas.join(", ")}` : ''}`);
    return;
  }
  if (cmd === 'show') { console.log(card(needProject(pos.join(' ').trim()))); return; }
  if (cmd === 'new') {
    const title = pos.join(' ').trim();
    if (!title) throw new Error(`Falta el título\n${USAGE}`);
    const p = proyectos.upsert({
      title, descripcion: last(opt, 'desc'), icon: last(opt, 'icono'), carpetas: opt.carpeta || [], repos: opt.repo || [],
      people: (opt.persona || []).map((n) => { const x = team.find(n); if (!x) throw new Error(`No hay nadie llamado «${n}» en el equipo`); return x.id; }),
    });
    console.log(`Creado:\n${card(p)}`);
    return;
  }
  if (cmd === 'edit') {
    const cur = needProject(pos[0]);
    const f = { id: cur.id };
    if (opt.titulo) f.title = last(opt, 'titulo');
    if (opt.desc) f.descripcion = last(opt, 'desc');
    if (opt.icono) f.icon = last(opt, 'icono');
    console.log(`Actualizado:\n${card(proyectos.upsert(f))}`);
    return;
  }
  if (cmd === 'asignar' || cmd === 'assign') {
    const p = needProject(pos.join(' ').trim());
    const sesion = sessionLink();
    if (!sesion) throw new Error('Esta terminal no es una sesión de FRAP: no se puede asignar');
    const before = proyectos.ofSession(sesion.sid);
    const r = proyectos.link(p.id, { sesion });
    console.log(`Sesión «${sesion.title || sesion.sid}» asignada al proyecto ${head(r)}${before && before.id !== p.id ? ` (ya no está en «${before.title}»)` : ''}.`);
    return;
  }
  if (cmd === 'desasignar' || cmd === 'unassign') {
    const sesion = sessionLink();
    if (!sesion) throw new Error('Esta terminal no es una sesión de FRAP');
    const before = proyectos.ofSession(sesion.sid);
    if (!before) { console.log('Esta sesión no estaba asignada a ningún proyecto.'); return; }
    proyectos.link(before.id, { sesion, quitar: true });
    console.log(`Sesión quitada del proyecto ${head(before)}.`);
    return;
  }
  if (cmd === 'persona') {
    const p = needProject(pos[0]);
    const who = pos.slice(1).join(' ').trim();
    if (!who) throw new Error(`Falta la persona\n${USAGE}`);
    const r = proyectos.link(p.id, { persona: who, quitar: !!opt.quitar });
    const per = team.find(who);
    console.log(`${per.name} ${opt.quitar ? 'quitada de' : 'asignada a'} ${head(r)}.`);
    return;
  }
  if (cmd === 'repo') {
    const p = needProject(pos[0]);
    const url = pos.slice(1).join(' ').trim();
    if (!url) throw new Error(`Falta el repositorio (url o ruta)\n${USAGE}`);
    const r = proyectos.link(p.id, { repo: opt.quitar ? url : { url, ...(last(opt, 'nota') ? { nota: last(opt, 'nota') } : {}) }, quitar: !!opt.quitar });
    console.log(`Repositorio ${opt.quitar ? 'quitado de' : 'agregado a'} ${head(r)} (${r.repos.length} en total).`);
    return;
  }
  if (cmd === 'carpeta' || cmd === 'folder') {
    const p = needProject(pos[0]);
    const dir = pos.slice(1).join(' ').trim();
    if (!dir) throw new Error(`Falta la carpeta\n${USAGE}`);
    const r = proyectos.link(p.id, { carpeta: dir, quitar: !!opt.quitar });
    console.log(`Carpeta ${opt.quitar ? 'quitada de' : 'agregada a'} ${head(r)} (${r.carpetas.length} en total).`);
    return;
  }
  if (cmd === 'servidor' || cmd === 'server') {
    const p = needProject(pos[0]);
    const q = pos.slice(1).join(' ').trim();
    if (!q) throw new Error(`Falta el servidor SSH\n${USAGE}`);
    const hosts = sshHosts();
    const h = hosts.find((x) => x.id === q.toLowerCase()) || hosts.find((x) => x.name.toLowerCase() === q.toLowerCase());
    if (!h) throw new Error(`No hay un servidor SSH «${q}» en FRAP. Servidores: ${hosts.map((x) => x.name).join(', ') || '(ninguno)'}`);
    if (!opt.quitar && !last(opt, 'tipo')) throw new Error('Falta --tipo (qa, pruebas o produccion)');
    const sv = { ssh: h.id, ...(last(opt, 'tipo') ? { tipo: last(opt, 'tipo') } : {}), ...(last(opt, 'nota') ? { nota: last(opt, 'nota') } : {}) };
    const r = proyectos.link(p.id, { servidor: sv, quitar: !!opt.quitar }, hosts);
    console.log(`Servidor ${h.name}${sv.tipo ? ` (${TIPO_LABEL[proyectos.normTipo(sv.tipo)]})` : ''} ${opt.quitar ? 'quitado de' : 'asignado a'} ${head(r)}.`);
    return;
  }
  if (cmd === 'conectar' || cmd === 'connect') {
    const from = needProject(pos[0]);
    const dest = pos.slice(1).join(' ').trim();
    if (!dest) throw new Error(`Falta el destino (otro proyecto o una issue como AVE-303)\n${USAGE}`);
    const dp = proyectos.find(dest);
    const to = dp ? { type: 'proyecto', id: dp.id } : ID_RE.test(dest) ? { type: 'issue', id: dest } : null;
    if (!to) throw new Error(`«${dest}» no es un proyecto ni una issue (AVE-303). Proyectos: ${proyectos.list().map((x) => x.title).join(', ') || '(ninguno)'}`);
    const c = conexiones.upsert({ from: from.id, to, title: last(opt, 'titulo') || 'Relacionado', descripcion: last(opt, 'desc') });
    console.log(`Conexión creada: ${conLine(c)}`);
    return;
  }
  if (cmd === 'conexiones') {
    const p = pos.length ? needProject(pos.join(' ').trim()) : null;
    const l = p ? conexiones.ofProject(p.id) : conexiones.list();
    if (!l.length) { console.log('Sin conexiones.'); return; }
    for (const c of l) console.log(conLine(c, p && p.id));
    return;
  }
  if (cmd === 'desconectar' || cmd === 'disconnect') {
    const n = Number(String(pos[0] || '').replace(/^#/, ''));
    if (!Number.isInteger(n) || n < 1) throw new Error(`Falta el número de la conexión\n${USAGE}`);
    conexiones.remove(n);
    console.log(`Conexión #${n} borrada.`);
    return;
  }
  throw new Error(USAGE);
}

try { main(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
