'use strict';
/**
 * sessions.json de cada carpeta: las conversaciones de IA (claude, codex, opencode) que se abrieron ahí desde FRAP,
 * con el nombre de su terminal. Es un array (una carpeta puede tener varias sesiones):
 *
 *   [{ "tool": "claude", "id": "<uuid>", "name": "API pagos", "kind": "claude", "sid": "s…", "createdAt": …, "updatedAt": … }]
 *
 * Sirve para reabrir cada terminal con SU conversación aunque se pierda el estado de FRAP (localStorage/state.json).
 * Se queda fuera de git con `.git/info/exclude` (el .gitignore local del repo: no cambia archivos del proyecto).
 * Si en la carpeta ya hay un sessions.json que no es de FRAP, no se toca.
 */
const fs = require('fs');
const path = require('path');

const FILE = 'sessions.json';
const TOOLS = new Set(['claude', 'codex', 'opencode']);
const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
const MAX = 50; // por carpeta: las más recientes

const fileOf = (dir) => path.join(dir, FILE);
const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);

function validEntry(e) {
  return !!e && typeof e === 'object' && TOOLS.has(e.tool) && ID_RE.test(String(e.id || ''));
}
function clean(e) {
  const o = { tool: e.tool, id: String(e.id), name: str(e.name, 120) || e.tool, kind: str(e.kind, 20) || e.tool };
  for (const k of ['sid', 'icon', 'person', 'issue']) { const v = str(e[k], 80); if (v) o[k] = v; }
  if (e.named) o.named = true;
  if (e.torre) o.torre = true; // 🗼 sesión torre («una torre por persona»)
  o.createdAt = Number(e.createdAt) || Date.now();
  o.updatedAt = Number(e.updatedAt) || o.createdAt;
  return o;
}

/** Entradas de la carpeta; null si el archivo existe pero no es de FRAP (no se toca). */
function read(dir) {
  let raw;
  try { raw = fs.readFileSync(fileOf(dir), 'utf8'); } catch (_) { return []; }
  let j;
  try { j = JSON.parse(raw); } catch (_) { return null; }
  if (!Array.isArray(j)) return null;
  if (j.length && !j.some(validEntry)) return null;
  return j.filter(validEntry).map(clean);
}

function write(dir, list) {
  const f = fileOf(dir);
  const tmp = `${f}.frap-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n');
  fs.renameSync(tmp, f);
  ignore(dir);
}

/** Carpeta del repo git que contiene a dir (con .git como carpeta), o null. */
function gitRoot(dir) {
  let d = path.resolve(dir);
  for (;;) {
    try { if (fs.statSync(path.join(d, '.git')).isDirectory()) return d; } catch (_) { /* sigue subiendo */ }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}
/** Agrega /<ruta>/sessions.json a .git/info/exclude (una vez). */
function ignore(dir) {
  const root = gitRoot(dir);
  if (!root) return false;
  const rel = path.relative(root, path.resolve(dir)).split(path.sep).filter(Boolean).join('/');
  const line = `/${rel ? `${rel}/` : ''}${FILE}`;
  const ex = path.join(root, '.git', 'info', 'exclude');
  let cur = '';
  try { cur = fs.readFileSync(ex, 'utf8'); } catch (_) { /* aún no existe */ }
  if (cur.split('\n').some((l) => l.trim() === line)) return true;
  try {
    fs.mkdirSync(path.dirname(ex), { recursive: true });
    fs.appendFileSync(ex, `${cur && !cur.endsWith('\n') ? '\n' : ''}# FRAP: sesiones de IA de esta carpeta\n${line}\n`);
    return true;
  } catch (_) { return false; }
}

/**
 * Guarda (o actualiza) la conversación de una terminal. Si esa terminal (sid) tenía otra conversación (p. ej. /clear
 * en claude), se reemplaza: cada terminal deja una sola entrada.
 */
function upsert(dir, entry) {
  if (!validEntry(entry)) return false;
  const list = read(dir);
  if (!list) return false;
  const now = Date.now();
  const prev = list.find((e) => e.tool === entry.tool && e.id === String(entry.id));
  const rest = list.filter((e) => e !== prev && !(entry.sid && e.sid === entry.sid));
  const next = clean({ ...(prev || {}), ...entry, createdAt: (prev && prev.createdAt) || now, updatedAt: now });
  if (prev && JSON.stringify({ ...prev, updatedAt: 0 }) === JSON.stringify({ ...next, updatedAt: 0 })) return true; // sin cambios
  const out = [...rest, next].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX);
  try { write(dir, out); return true; } catch (_) { return false; }
}

/** Quita entradas: las de una terminal (sid) o las de ciertas conversaciones (ids). */
function remove(dir, { sid, ids } = {}) {
  const list = read(dir);
  if (!list || !list.length) return 0;
  const drop = new Set((ids || []).map(String));
  const out = list.filter((e) => !((sid && e.sid === sid) || drop.has(e.id)));
  if (out.length === list.length) return 0;
  try { write(dir, out); } catch (_) { return 0; }
  return list.length - out.length;
}

module.exports = { FILE, read, upsert, remove, ignore, gitRoot };
