'use strict';
// Módulo "Equipo": las personas con las que trabaja el usuario (nombre, ícono, rol, descripción) y a quién está
// asignada cada sesión de IA. El equipo vive en local/equipo/equipo.json (fuera de git, viaja en el zip de local/).
// La asignación va en la meta de la sesión (meta.person = id de la persona), que el bridge guarda en
// <SOCK_DIR>/<sid>.json. La IA la lee con frap-team.js: sube por su árbol de procesos hasta la terminal de FRAP que
// la contiene. Así, "genera un mensaje para Juan" respeta lo que Juan prefiere (su descripción).
// Solo librería estándar de Node.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const LOCAL_DIR = path.resolve(process.env.FRAP_LOCAL || path.join(__dirname, '..', 'local'));
const TEAM_DIR = path.join(LOCAL_DIR, 'equipo');
const TEAM_FILE = path.join(TEAM_DIR, 'equipo.json');
const CLI = path.join(__dirname, 'frap-team.js');
const ROLES = ['Jefe', 'Project manager', 'Desarrollador', 'QA', 'Diseño', 'Soporte', 'Cliente', 'Otro'];
// íconos de los roles de siempre (los que se crean la primera vez); un rol nuevo sin ícono lleva 🏷️
const ROLE_ICONS = { Jefe: '👔', 'Project manager': '📋', Desarrollador: '💻', QA: '🧪', 'Diseño': '🎨', Soporte: '🎧', Cliente: '🤝', Otro: '👤' };
const roleIcon = (name, icon) => String(icon || ROLE_ICONS[name] || '🏷️').trim().slice(0, 8) || '🏷️';

/** Carpeta de las sesiones de FRAP (sockets y meta). La misma fórmula en el bridge y en los CLI. */
function sockDirFor(frapHome) {
  const base = process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : os.tmpdir();
  return path.join(base, `frap-${process.getuid ? process.getuid() : 'u'}-${crypto.createHash('sha1').update(path.resolve(frapHome)).digest('hex').slice(0, 8)}`);
}

const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'persona';

function readFile() {
  try { return JSON.parse(fs.readFileSync(TEAM_FILE, 'utf8')) || {}; } catch (_) { return {}; } // sin equipo todavía
}
/**
 * → {people, roles: [nombres], roleDefs: [{name, icon}], rolesSaved}. Los roles viven en equipo.json (roles: [{name, icon}]);
 * si el archivo aún no los tiene, salen de los de siempre + los que usan las personas (rolesSaved = false).
 */
function load() {
  const d = readFile();
  const people = (Array.isArray(d.people) ? d.people : []).filter((p) => p && p.id && p.name);
  const saved = Array.isArray(d.roles);
  const defs = [];
  const seen = new Set();
  const add = (name, icon) => {
    const n = String(name || '').trim().slice(0, 40);
    if (!n || seen.has(n.toLowerCase())) return;
    seen.add(n.toLowerCase());
    defs.push({ name: n, icon: roleIcon(n, icon) });
  };
  if (saved) { for (const r of d.roles) if (r) add(typeof r === 'string' ? r : r.name, r.icon); } else { for (const r of ROLES) add(r); }
  for (const p of people) add(p.role); // un rol que usa alguien siempre está en la lista
  return { people, roles: defs.map((r) => r.name), roleDefs: defs, rolesSaved: saved };
}
function save(people, roleDefs) {
  fs.mkdirSync(TEAM_DIR, { recursive: true });
  const roles = roleDefs || load().roleDefs;
  const tmp = `${TEAM_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ roles, people }, null, 2)}\n`);
  fs.renameSync(tmp, TEAM_FILE);
}
/** La primera vez: guarda en equipo.json los roles que ya se usan (con sus íconos), para poder editarlos. */
function ensureRoles() {
  const t = load();
  if (!t.rolesSaved && fs.existsSync(TEAM_FILE)) save(t.people, t.roleDefs);
}
/**
 * Crea o edita un rol. {name, icon, old?}: con old (el nombre actual) lo renombra y cambia el rol de sus personas.
 * → {name, icon}
 */
function saveRole(input) {
  const r = input && typeof input === 'object' ? input : {};
  const name = String(r.name || '').trim().slice(0, 40);
  if (!name) throw new Error('El nombre del rol es obligatorio');
  const icon = roleIcon(name, r.icon);
  const { people, roleDefs } = load();
  const old = r.old ? String(r.old) : '';
  const clash = roleDefs.find((x) => x.name.toLowerCase() === name.toLowerCase() && x.name !== old);
  if (clash) throw new Error(`Ya existe el rol «${clash.name}»`);
  if (old) {
    const cur = roleDefs.find((x) => x.name === old);
    if (!cur) throw new Error(`No existe el rol «${old}»`);
    Object.assign(cur, { name, icon });
    for (const p of people) if (p.role === old) p.role = name;
  } else roleDefs.push({ name, icon });
  save(people, roleDefs);
  return { name, icon };
}
/** Quita un rol que nadie usa. */
function deleteRole(name) {
  const { people, roleDefs } = load();
  if (!roleDefs.some((x) => x.name === name)) throw new Error(`No existe el rol «${name}»`);
  const using = people.filter((p) => p.role === name);
  if (using.length) throw new Error(`El rol «${name}» lo tiene(n) ${using.map((p) => p.name).join(', ')}: cámbiales el rol antes de quitarlo`);
  save(people, roleDefs.filter((x) => x.name !== name));
  return true;
}
/** «Yo»: solo una persona puede ser el usuario de FRAP; marcar a una se lo quita a las demás. */
function onlyOneMe(people, person) {
  if (person.yo) { for (const x of people) if (x !== person) delete x.yo; } else delete person.yo;
}
/** La persona que es el usuario de FRAP (switch «Yo»), o null. */
const me = () => load().people.find((p) => p.yo) || null;
/** Crea o edita una persona. {id?, name, icon, role, descripcion, color, yo} → la persona guardada. */
function upsert(input) {
  const p = input && typeof input === 'object' ? input : {};
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) throw new Error('El nombre es obligatorio');
  const role = String(p.role || 'Otro').trim().slice(0, 40) || 'Otro';
  const icon = String(p.icon || '👤').trim().slice(0, 8) || '👤';
  const descripcion = String(p.descripcion || '').slice(0, 4000);
  const color = /^#[0-9a-f]{6}$/i.test(String(p.color || '')) ? String(p.color).toLowerCase() : ''; // '' = el de su nombre
  const { people } = load();
  let person;
  if (p.id) {
    person = people.find((x) => x.id === p.id);
    if (!person) throw new Error(`No existe la persona ${p.id}`);
    Object.assign(person, { name, role, icon, descripcion, color, yo: !!p.yo });
  } else {
    const taken = new Set(people.map((x) => x.id));
    let id = slug(name);
    for (let i = 2; taken.has(id); i++) id = `${slug(name)}-${i}`;
    person = { id, name, role, icon, descripcion, color, yo: !!p.yo, created: new Date().toISOString() };
    people.push(person);
  }
  onlyOneMe(people, person);
  save(people);
  return person;
}
/** Importa personas (de un export .json) conservando su id: el mismo id se reemplaza. → {added, replaced} */
function importPeople(list) {
  const { people } = load();
  let added = 0;
  let replaced = 0;
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || !raw.name) continue;
    const id = slug(raw.id || raw.name);
    const person = {
      id,
      name: String(raw.name).trim().slice(0, 80),
      role: String(raw.role || 'Otro').trim().slice(0, 40) || 'Otro',
      icon: String(raw.icon || '👤').trim().slice(0, 8) || '👤',
      descripcion: String(raw.descripcion || '').slice(0, 4000),
      color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? String(raw.color).toLowerCase() : '',
      created: raw.created || new Date().toISOString(),
      yo: raw.yo === true,
    };
    const i = people.findIndex((x) => x.id === id);
    if (i >= 0) { people[i] = person; replaced++; } else { people.push(person); added++; }
    onlyOneMe(people, person);
  }
  save(people);
  return { added, replaced };
}
function remove(id) {
  const { people } = load();
  if (!people.some((x) => x.id === id)) throw new Error(`No existe la persona ${id}`);
  save(people.filter((x) => x.id !== id));
  return true;
}
/** Persona por id, o por nombre (sin tildes ni mayúsculas, también el primer nombre). */
function find(q) {
  const { people } = load();
  const s = slug(q);
  return people.find((p) => p.id === q) || people.find((p) => slug(p.name) === s) || people.find((p) => slug(p.name).split('-')[0] === s) || null;
}

// ---------- sesión de la IA que pregunta ----------
/** ppid de un proceso (Linux: /proc/<pid>/stat). */
function ppidOf(pid) {
  try {
    const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]) || 0;
  } catch (_) { return 0; }
}
/**
 * Sesión de FRAP en la que corre este proceso: sube por los padres hasta un pid que sea el de una sesión
 * (el helper frap_pty.py). FRAP_SID manda si está definida. → {sid, pid, meta} o null.
 */
function currentSession(frapHome, startPid = process.pid) {
  const dir = sockDirFor(frapHome);
  let metas = [];
  try { metas = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { return null; } }).filter(Boolean); } catch (_) { return null; }
  if (process.env.FRAP_SID) { const m = metas.find((x) => x.sid === process.env.FRAP_SID); if (m) return m; }
  const byPid = new Map(metas.map((m) => [Number(m.pid), m]));
  let pid = startPid;
  for (let i = 0; i < 40 && pid > 1; i++) {
    if (byPid.has(pid)) return byPid.get(pid);
    pid = ppidOf(pid);
  }
  return null;
}

/** «<ícono> <nombre>» de una sesión (meta): el nombre que le puso el usuario o su título, sin el ✳ de claude. */
const LOGO_EMOJI = { '@shopify': '🛍️', '@wp': '🌐' };
function sessionLabel(meta) {
  const m = meta || {};
  const name = String((m.named && m.title) || m.title || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const icon = LOGO_EMOJI[m.icon] || String(m.icon || '').trim();
  return [icon, name].filter(Boolean).join(' ');
}

// ---------- skill frap-equipo ----------
const SKILL_MARK = 'frap-equipo (FRAP)';
function skillText() {
  const cli = `node ${CLI}`;
  return `---
name: frap-equipo
description: El equipo del usuario en FRAP (jefe, project manager, desarrolladores, clientes…) y a quién está asignada esta sesión. Úsala SIEMPRE antes de redactar un mensaje, correo, comentario o respuesta para otra persona ("genera un mensaje para Juan", "respóndele a mi jefe", "qué le digo al cliente"), y cuando el usuario mencione a alguien del equipo por su nombre o su rol.
---

<!-- ${SKILL_MARK}: la instala y la quita FRAP con el módulo Equipo -->

# Equipo de FRAP

El usuario registra en FRAP a las personas con las que trabaja (nombre, rol y una descripción con lo que hay que
saber de cada una: cómo le gusta que le pidan las cosas, qué no hace, en qué idioma escribe…) y puede asignar cada
sesión de IA a una persona (p. ej. una sesión para todo lo que pide su jefe).

\`\`\`bash
${cli} quien            # persona asignada a ESTA sesión (rol y descripción), si hay
${cli} yo               # quién del equipo es el usuario de FRAP (switch «Yo»)
${cli} list             # todo el equipo, por rol
${cli} show <nombre>    # una persona (por nombre o id)
\`\`\`

## Reglas
- Antes de redactar algo para alguien, mira \`quien\` (si la sesión está asignada, lo normal es que el mensaje sea para
  esa persona) y \`show <nombre>\` si nombra a otra. Escribe para su rol y respeta **su descripción**.
- Si la descripción dice que no le gusta o no hace algo (p. ej. "no le gusta que le pidan cosas por ssh"), **no se lo
  pidas en el mensaje**: dile al usuario qué tendría que hacer él (o a quién pedírselo) y deja eso fuera del mensaje.
- El tono, el idioma y el nivel técnico dependen del rol: a un jefe o cliente, claro y sin jerga; a un desarrollador,
  con el detalle técnico necesario.
- No inventes personas ni datos: si la persona no está en el equipo, dilo y redacta neutro.
- La descripción es información privada del usuario: no la copies tal cual en el mensaje.
- La persona marcada como **«Yo»** es el usuario de FRAP (con quien hablas). Si te pide un mensaje para sí mismo o
  habla de «yo», es esa persona; no le redactes mensajes como si fuera otra.

## Chat de FRAP (varias personas en la misma sesión)
El usuario puede escribirte desde el módulo Chat de FRAP en nombre de una persona del equipo. Esos mensajes empiezan así:

\`\`\`
[💬 #12 · de Juan Pérez (Jefe) · responde empezando con «↪ #12»]
texto del mensaje
\`\`\`

- El texto es **de esa persona**, no del usuario (salvo que diga «(yo)»: entonces es el usuario). Si no la conoces,
  mira \`show <nombre>\` para saber su rol y cómo tratarla, y escribe tu respuesta pensando en ella.
- **Empieza cada respuesta con \`↪ #N\`** (el número de su mensaje) en su propia línea: así FRAP muestra a qué mensaje
  y a qué persona respondes. Si te llegan varios juntos, responde a cada uno por separado, cada parte con su \`↪ #N\`.
- Ten en cuenta quién pidió qué: si dos personas piden cosas distintas o que chocan, dilo y pregunta al usuario.
- **Guarda el mensaje en FRAP** con la skill frap-mensajes (\`node ${path.join(__dirname, 'frap-msg.js')} add --para "<persona>" --texto -\`,
  solo el texto del mensaje, sin notas para el usuario): el usuario lo ve en FRAP (pestaña Mensajes del panel derecho), lo copia y
  lo marca como enviado. Muéstralo también en tu respuesta.
`;
}
const skill = require('./wordpress').skillManager('frap-equipo', SKILL_MARK, skillText);

module.exports = {
  TEAM_FILE, CLI, ROLES, ROLE_ICONS, sockDirFor, load, me, upsert, ensureRoles, saveRole, deleteRole, importPeople, remove, find, currentSession, ppidOf, sessionLabel,
  skillText, skillStatus: () => skill.status(), setSkill: (on) => skill.set(on),
};
