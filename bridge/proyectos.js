'use strict';
// Módulo "Proyectos": el contexto de cada proyecto del usuario para que la IA lo conozca. Cada proyecto tiene título,
// ícono, descripción, carpetas, repositorios de git, servidores SSH (QA, pruebas o producción), personas del equipo y
// sesiones de IA asociadas. Vive en
// local/proyectos/proyectos.json (fuera de git, viaja en el zip de local/).
// No confundir con los «proyectos» del panel izquierdo (carpetas de trabajo): estos son de negocio/trabajo y los puede
// leer y editar la IA con frap-proyecto.js (skill frap-proyectos): «asigna esta sesión al proyecto X», «asigna a Juan
// a este proyecto», y al empezar lee su contexto (descripción, repos, personas) con `frap-proyecto contexto`.
// Una sesión pertenece a un solo proyecto; una persona o un repositorio pueden estar en varios. Solo librería estándar.

const fs = require('fs');
const os = require('os');
const path = require('path');
const team = require('./team');
const conexiones = require('./conexiones');

const LOCAL_DIR = path.resolve(process.env.FRAP_LOCAL || path.join(__dirname, '..', 'local'));
const PROY_DIR = path.join(LOCAL_DIR, 'proyectos');
const PROY_FILE = path.join(PROY_DIR, 'proyectos.json');
const CLI = path.join(__dirname, 'frap-proyecto.js');

const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'proyecto';
const norm = (s) => slug(s);

function loadRaw() {
  let all = [];
  try { const d = JSON.parse(fs.readFileSync(PROY_FILE, 'utf8')); all = Array.isArray(d.proyectos) ? d.proyectos.filter((p) => p && p.id && p.title) : []; } catch (_) { return []; }
  for (const p of all) { // antes había una sola `carpeta`: ahora es una lista
    if (!Array.isArray(p.carpetas)) p.carpetas = p.carpeta ? [String(p.carpeta)] : [];
    delete p.carpeta;
    if (!Array.isArray(p.servidores)) p.servidores = [];
  }
  return all;
}
function saveRaw(proyectos) {
  fs.mkdirSync(PROY_DIR, { recursive: true });
  const tmp = `${PROY_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ proyectos }, null, 2)}\n`);
  fs.renameSync(tmp, PROY_FILE);
}
const list = () => loadRaw();

/** Carpetas: texto o lista; se guardan tal cual (con ~ expandido, sin / final) y no se comprueba que existan (pueden estar en otro equipo). */
function normCarpetas(v) {
  const out = [];
  for (const c of Array.isArray(v) ? v : [v]) {
    let t = String(c == null ? '' : c).trim().slice(0, 500);
    if (t === '~' || t.startsWith('~/')) t = path.join(os.homedir(), t.slice(1));
    t = t.replace(/(.)\/+$/, '$1');
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
/** Repositorios: textos (url o ruta) u objetos {url, nota}; sin repetidos. */
function normRepos(arr) {
  const out = [];
  for (const r of Array.isArray(arr) ? arr : []) {
    const o = typeof r === 'string' ? { url: r } : r || {};
    const url = String(o.url || '').trim().slice(0, 300);
    if (!url || out.some((x) => x.url === url)) continue;
    out.push({ url, ...(o.nota ? { nota: String(o.nota).trim().slice(0, 200) } : {}) });
  }
  return out;
}
/** Sesión de IA: lo necesario para reconocerla y volver a ella (como en Pendientes). */
function normSession(s) {
  if (!s || typeof s !== 'object' || !s.sid) return null;
  return {
    sid: String(s.sid).slice(0, 80), title: String(s.title || '').slice(0, 120), kind: String(s.kind || 'claude').slice(0, 20),
    cwd: String(s.cwd || '').slice(0, 500), ...(s.icon ? { icon: String(s.icon).slice(0, 16) } : {}), ...(s.person ? { person: String(s.person).slice(0, 60) } : {}),
  };
}
/** Personas: ids del equipo que existen (un id desconocido es un error: así la IA no inventa gente). */
function normPeople(arr, strict) {
  const known = new Set(team.load().people.map((p) => p.id));
  const out = [];
  for (const id of Array.isArray(arr) ? arr : []) {
    const k = String(id);
    if (!known.has(k)) { if (strict) throw new Error(`No existe la persona «${k}» en el equipo`); continue; }
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

function normalize(input, prev, hosts) {
  const p = input && typeof input === 'object' ? input : {};
  const pick = (k, dflt) => (p[k] !== undefined ? p[k] : prev ? prev[k] : dflt);
  const title = String(pick('title', '')).trim().slice(0, 120);
  if (!title) throw new Error('El título del proyecto es obligatorio');
  return {
    title,
    icon: String(pick('icon', '📁') || '📁').trim().slice(0, 8) || '📁',
    descripcion: String(pick('descripcion', '')).slice(0, 8000),
    carpetas: normCarpetas(p.carpetas !== undefined ? p.carpetas : p.carpeta !== undefined ? p.carpeta : prev ? prev.carpetas : []),
    repos: normRepos(pick('repos', [])),
    servidores: normServidores(pick('servidores', []), p.servidores !== undefined ? hosts : null),
    people: normPeople(pick('people', []), p.people !== undefined),
    sessions: (Array.isArray(pick('sessions', [])) ? pick('sessions', []) : []).map(normSession).filter(Boolean),
  };
}
/** Tipos de entorno de un servidor ligado a un proyecto. */
const TIPOS_SERVIDOR = ['qa', 'pruebas', 'produccion'];
function normTipo(t) {
  const x = String(t || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (/^(qa|calidad)$/.test(x)) return 'qa';
  if (/^(pruebas?|test|testing|staging|stage|dev|desarrollo)$/.test(x)) return 'pruebas';
  if (/^(prod|produccion|production|prd|live)$/.test(x)) return 'produccion';
  throw new Error(`Tipo de servidor inválido: ${t} (qa, pruebas o producción)`);
}
/**
 * Servidores SSH del proyecto: [{ssh: id del servidor en FRAP, name, tipo, nota?}], sin repetir (ssh + tipo). Con `hosts`
 * (los de ssh.env: [{id, name}]) se comprueba que el servidor exista y se guarda su nombre actual.
 */
function normServidores(arr, hosts) {
  const out = [];
  for (const r of Array.isArray(arr) ? arr : []) {
    const o = r && typeof r === 'object' ? r : {};
    const id = String(o.ssh || '').trim().slice(0, 80);
    if (!id) continue;
    const h = hosts ? hosts.find((x) => x.id === id) : null;
    if (hosts && !h) throw new Error(`No existe el servidor SSH «${id}» en FRAP`);
    const tipo = normTipo(o.tipo);
    if (out.some((x) => x.ssh === id && x.tipo === tipo)) continue;
    out.push({ ssh: id, name: String((h && h.name) || o.name || id).slice(0, 80), tipo, ...(o.nota ? { nota: String(o.nota).trim().slice(0, 200) } : {}) });
  }
  return out;
}
/** Una sesión pertenece a un solo proyecto: al ponerla en uno se la quita de los demás. */
function dedupeSessions(all, keep) {
  const sids = new Set(keep.sessions.map((s) => s.sid));
  for (const x of all) if (x !== keep) x.sessions = (x.sessions || []).filter((s) => !sids.has(s.sid));
}
/** Crea (sin id) o edita un proyecto. → el proyecto */
function upsert(input, hosts) {
  const all = loadRaw();
  const now = new Date().toISOString();
  let p;
  if (input && input.id) {
    p = all.find((x) => x.id === input.id);
    if (!p) throw new Error(`No existe el proyecto ${input.id}`);
    Object.assign(p, normalize(input, p, hosts), { updated: now });
  } else {
    const n = normalize(input, null, hosts);
    const taken = new Set(all.map((x) => x.id));
    let id = slug(n.title);
    for (let i = 2; taken.has(id); i++) id = `${slug(n.title)}-${i}`;
    p = { id, ...n, created: now, updated: now };
    all.push(p);
  }
  dedupeSessions(all, p);
  saveRaw(all);
  return p;
}
function remove(id) {
  const all = loadRaw();
  if (!all.some((x) => x.id === id)) throw new Error(`No existe el proyecto ${id}`);
  saveRaw(all.filter((x) => x.id !== id));
  conexiones.removeOfProject(id); // sus conexiones no quedan colgando
  return true;
}
/** Proyecto por id, o por título (sin tildes ni mayúsculas; también si el texto está contenido en un solo título). */
function find(q) {
  const all = loadRaw();
  const s = norm(q);
  if (!s) return null;
  const exact = all.find((p) => p.id === q) || all.find((p) => norm(p.title) === s);
  if (exact) return exact;
  const part = all.filter((p) => norm(p.title).includes(s));
  return part.length === 1 ? part[0] : null;
}
/** Proyecto al que está asignada una sesión (por sid), o null. */
const ofSession = (sid) => (sid ? loadRaw().find((p) => (p.sessions || []).some((s) => s.sid === sid)) || null : null);
/** Proyectos de una persona. */
const ofPerson = (personId) => loadRaw().filter((p) => (p.people || []).includes(personId));
/** Proyecto cuya carpeta contiene (o es) la ruta dada; el de carpeta más específica. */
function ofFolder(dir) {
  const d = String(dir || '').replace(/\/+$/, '');
  if (!d) return null;
  let best = null;
  let bestLen = -1;
  for (const p of loadRaw()) for (const c of p.carpetas || []) if ((d === c || d.startsWith(`${c}/`)) && c.length > bestLen) { best = p; bestLen = c.length; }
  return best;
}

/** Edita relaciones de un proyecto sin reenviarlo entero. {persona?, repo?, sesion?, quitar?} → el proyecto */
function link(id, { persona, repo, sesion, carpeta, servidor, quitar } = {}, hosts) {
  const p = loadRaw().find((x) => x.id === id);
  if (!p) throw new Error(`No existe el proyecto ${id}`);
  const patch = { id };
  if (persona != null) {
    const per = team.find(String(persona));
    if (!per) throw new Error(`No hay nadie llamado «${persona}» en el equipo`);
    patch.people = quitar ? p.people.filter((x) => x !== per.id) : [...p.people, per.id];
  }
  if (repo != null) {
    const url = String(repo.url != null ? repo.url : repo).trim();
    patch.repos = quitar ? p.repos.filter((r) => r.url !== url) : [...p.repos, typeof repo === 'object' ? repo : { url }];
  }
  if (carpeta != null) {
    const c = normCarpetas(carpeta)[0];
    if (!c) throw new Error('Falta la carpeta');
    patch.carpetas = quitar ? p.carpetas.filter((x) => x !== c) : [...p.carpetas, c];
  }
  if (servidor != null) {
    const sv = typeof servidor === 'object' ? servidor : { ssh: servidor };
    patch.servidores = quitar ? p.servidores.filter((x) => !(x.ssh === sv.ssh && (!sv.tipo || x.tipo === normTipo(sv.tipo)))) : [...p.servidores, sv];
  }
  if (sesion) patch.sessions = quitar ? p.sessions.filter((s) => s.sid !== sesion.sid) : [...p.sessions.filter((s) => s.sid !== sesion.sid), sesion];
  return upsert(patch, hosts);
}
/** Quita a una persona de todos los proyectos (al borrarla del equipo). → cuántos proyectos cambiaron */
function dropPerson(personId) {
  const all = loadRaw();
  let n = 0;
  for (const p of all) if ((p.people || []).includes(personId)) { p.people = p.people.filter((x) => x !== personId); n++; }
  if (n) saveRaw(all);
  return n;
}
/** Importa proyectos (de un export .json) conservando su id: el mismo id se reemplaza. → {added, replaced} */
function importMany(items) {
  const all = loadRaw();
  let added = 0;
  let replaced = 0;
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || !String(raw.title || '').trim()) continue;
    const base = { ...normalize({ ...raw, people: undefined, servidores: undefined }, null), people: normPeople(raw.people, false), servidores: normServidores(raw.servidores, null) };
    const id = slug(raw.id || raw.title);
    const prev = all.findIndex((x) => x.id === id);
    const p = { id, ...base, created: raw.created || new Date().toISOString(), updated: new Date().toISOString() };
    if (prev >= 0) { all[prev] = p; replaced++; } else { all.push(p); added++; }
  }
  saveRaw(all);
  return { added, replaced };
}

// ---------- skill frap-proyectos ----------
const SKILL_MARK = 'frap-proyectos (FRAP)';
function skillText() {
  const cli = `node ${CLI}`;
  return `---
name: frap-proyectos
description: Proyectos del usuario en FRAP (título, descripción, carpetas, repositorios de git, servidores SSH por entorno —qa, pruebas, producción—, personas del equipo y sesiones de IA de cada uno). Úsala al empezar a trabajar en una sesión y cuando necesites saber de qué proyecto es algo, qué repositorios o personas lo tocan; y cuando el usuario diga "asigna esta sesión al proyecto X", "asigna a Juan a este proyecto", "agrega este repo al proyecto", "crea el proyecto…".
---

<!-- ${SKILL_MARK}: la instala y la quita FRAP con el módulo Proyectos -->

# Proyectos de FRAP

El usuario registra en FRAP sus proyectos con lo que hay que saber de cada uno: descripción, carpeta, repositorios de
git, personas del equipo y sesiones de IA. Con eso tienes el contexto antes de preguntar.

\`\`\`bash
${cli} contexto               # proyecto de ESTA sesión (o, si no tiene, el de su carpeta) con repos, personas y sesiones
${cli} list                   # todos los proyectos, en una línea cada uno
${cli} show <proyecto>        # un proyecto completo (por título o id)
${cli} new "<título>" [--desc "…"] [--icono 🚀] [--carpeta <ruta>]… [--repo <url>]… [--persona <nombre>]…
${cli} edit <proyecto> [--titulo …] [--desc "…"] [--icono …]
${cli} asignar <proyecto>                     # asigna ESTA sesión al proyecto (la quita del que tenía)
${cli} desasignar                             # quita ESTA sesión de su proyecto
${cli} persona <proyecto> <persona> [--quitar]   # agrega (o quita) a una persona del equipo
${cli} repo <proyecto> <url-o-ruta> [--nota "…"] [--quitar]
${cli} carpeta <proyecto> <ruta> [--quitar]   # un proyecto puede tener varias carpetas
${cli} servidor <proyecto> <servidor-ssh> --tipo <qa|pruebas|produccion> [--nota "…"] [--quitar]
${cli} conectar <origen> <destino> --titulo "Integración" [--desc "…"]   # destino: otro proyecto o una issue (AVE-303)
${cli} conexiones [proyecto]                  # conexiones (con su número), de todos o de un proyecto
${cli} desconectar <n>                        # borra la conexión número n
\`\`\`

## Reglas
- Al empezar en un proyecto (o si no sabes qué es), corre \`contexto\` y úsalo antes de preguntarle al usuario.
- «Asigna esta sesión al proyecto X» → \`asignar X\`. «Asigna a Juan a este proyecto» → \`persona <el proyecto de esta sesión> Juan\`
  (míralo con \`contexto\`). Si el proyecto no existe, **dilo y ofrece crearlo**: no lo crees sin que el usuario lo pida.
- Las personas salen del módulo Equipo (skill frap-equipo): si el nombre no existe, el comando falla; no inventes gente.
  Para el rol y cómo tratar a alguien usa \`frap-team show <nombre>\`.
- Las **conexiones** dan trazabilidad: relacionan un proyecto con otro proyecto o con una issue, con un título (el tipo de
  relación: «Integración», «Depende de», «Origen»…) y una descripción de qué las une. Ej.: el proyecto Front se conecta a «API de
  autenticación» con «Integración» («consume /auth»), y a la issue AVE-303 con «Origen». La dirección importa (origen → destino).
  \`contexto\` las lista; úsalas para saber qué otros proyectos e issues se afectan al cambiar algo. Crea una conexión solo si el
  usuario lo pide o lo deja claro; no inventes relaciones.
- Los **servidores** enlazan el proyecto con los SSH de FRAP (módulo SSH) y dicen de qué entorno es cada uno: \`qa\`, \`pruebas\`
  o \`produccion\`. \`contexto\` los lista; para entrar a uno usa la skill frap-ssh (solo ve los que el usuario habilitó para IA). Que un servidor
  aparezca aquí no te da permiso de tocarlo: sigue valiendo la regla de cada entorno (producción solo con OK del usuario).
- Los repositorios son texto (url o ruta): sin credenciales ni tokens en la URL. No guardes secretos en la descripción.
- Tras cambiar algo, dile al usuario qué quedó (el comando imprime el resultado).
`;
}
const skill = require('./wordpress').skillManager('frap-proyectos', SKILL_MARK, skillText);

module.exports = {
  PROY_FILE, TIPOS_SERVIDOR, normTipo, CLI, list, upsert, remove, find, ofSession, ofPerson, ofFolder, link, dropPerson, importMany,
  skillText, skillStatus: () => skill.status(), setSkill: (on) => skill.set(on),
};
