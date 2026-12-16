'use strict';
// Modelo interno "Conexiones" (no es un módulo ni tiene pestaña): relaciones dirigidas entre un proyecto y otra cosa,
// para llevar la trazabilidad. Cada conexión tiene título y descripción: {id, title, descripcion, from, to: {type, id}}.
//   - from: id de un proyecto (origen). to.type 'proyecto': id de otro proyecto (destino); to.type 'issue': AVE-303.
//   Ejemplo: Front --«Integración» «consume /auth»--> API de autenticación; Front --«Origen» --> issue AVE-303.
// Viven en local/proyectos/conexiones.json (junto a proyectos.json). Las ve el visor de Proyectos (grafo e Issues) y la
// IA con frap-proyecto (conectar / conexiones / desconectar). Borrar un proyecto borra sus conexiones. Solo librería estándar.

const fs = require('fs');
const path = require('path');
const { ID_RE } = require('./issues');

const LOCAL_DIR = path.resolve(process.env.FRAP_LOCAL || path.join(__dirname, '..', 'local'));
const CON_DIR = path.join(LOCAL_DIR, 'proyectos');
const CON_FILE = path.join(CON_DIR, 'conexiones.json');
const TIPOS = ['proyecto', 'issue'];
const proyectos = () => require('./proyectos'); // perezoso: proyectos.js también requiere este módulo

function loadRaw() {
  try { const d = JSON.parse(fs.readFileSync(CON_FILE, 'utf8')); return Array.isArray(d.conexiones) ? d.conexiones.filter((c) => c && c.id != null && c.from && c.to && c.to.id) : []; } catch (_) { return []; }
}
function saveRaw(conexiones) {
  fs.mkdirSync(CON_DIR, { recursive: true });
  const tmp = `${CON_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ conexiones }, null, 2)}\n`);
  fs.renameSync(tmp, CON_FILE);
}
const list = () => loadRaw();
/** Conexiones donde el proyecto es origen o destino. */
const ofProject = (id) => loadRaw().filter((c) => c.from === id || (c.to.type === 'proyecto' && c.to.id === id));
/** Conexiones hacia una issue (AVE-303). */
const ofIssue = (issueId) => loadRaw().filter((c) => c.to.type === 'issue' && c.to.id === String(issueId).toUpperCase());

function normTo(to) {
  const t = to && typeof to === 'object' ? to : {};
  const type = String(t.type || '').trim();
  if (!TIPOS.includes(type)) throw new Error(`Tipo de destino inválido: ${t.type} (${TIPOS.join(' o ')})`);
  let id = String(t.id || '').trim();
  if (type === 'issue') {
    if (!ID_RE.test(id)) throw new Error(`Identificador de issue inválido: ${id} (se espera algo como AVE-303)`);
    id = id.toUpperCase();
  } else if (!proyectos().list().some((p) => p.id === id)) throw new Error(`No existe el proyecto destino «${id}»`);
  return { type, id };
}
function normalize(input, prev) {
  const p = input && typeof input === 'object' ? input : {};
  const title = String(p.title != null ? p.title : prev ? prev.title : '').trim().slice(0, 120);
  if (!title) throw new Error('El título de la conexión es obligatorio');
  const from = String(p.from != null ? p.from : prev ? prev.from : '').trim();
  if (!proyectos().list().some((x) => x.id === from)) throw new Error(`No existe el proyecto origen «${from}»`);
  const to = normTo(p.to != null ? p.to : prev ? prev.to : null);
  if (to.type === 'proyecto' && to.id === from) throw new Error('Un proyecto no se conecta consigo mismo');
  return { title, descripcion: String(p.descripcion != null ? p.descripcion : prev ? prev.descripcion || '' : '').slice(0, 4000), from, to };
}
/** Crea (sin id) o edita una conexión. → la conexión */
function upsert(input) {
  const all = loadRaw();
  const now = new Date().toISOString();
  let c;
  if (input && input.id != null) {
    c = all.find((x) => x.id === Number(input.id));
    if (!c) throw new Error(`No existe la conexión #${input.id}`);
    Object.assign(c, normalize(input, c), { updated: now });
  } else {
    c = { id: all.reduce((m, x) => Math.max(m, x.id), 0) + 1, ...normalize(input, null), created: now, updated: now };
    all.push(c);
  }
  const key = (x) => `${x.from}\u0000${x.to.type}\u0000${x.to.id}\u0000${x.title.toLowerCase()}`;
  if (all.some((x) => x !== c && key(x) === key(c))) throw new Error('Ya existe esa conexión (mismo origen, destino y título)');
  saveRaw(all);
  return c;
}
function remove(id) {
  const all = loadRaw();
  const n = Number(id);
  if (!all.some((x) => x.id === n)) throw new Error(`No existe la conexión #${id}`);
  saveRaw(all.filter((x) => x.id !== n));
  return true;
}
/** Borra las conexiones de un proyecto (al borrarlo). → cuántas */
function removeOfProject(projectId) {
  const all = loadRaw();
  const keep = all.filter((c) => c.from !== projectId && !(c.to.type === 'proyecto' && c.to.id === projectId));
  if (keep.length !== all.length) saveRaw(keep);
  return all.length - keep.length;
}

module.exports = { CON_FILE, TIPOS, list, ofProject, ofIssue, upsert, remove, removeOfProject };
