'use strict';
// Ajustes → 🤖 IA: opciones de claude, codex y opencode que FRAP deja cambiar en el archivo de configuración de cada
// herramienta (en el HOME del usuario). Solo las de la lista OPTIONS, con su tipo validado: nada más del archivo se toca.
//   claude   ~/.claude/settings.json                 (JSON)
//   codex    $CODEX_HOME/config.toml o ~/.codex/...  (TOML: solo claves de primer nivel, antes de la primera [tabla])
//   opencode ~/.config/opencode/opencode.json(c)     (JSON; si el archivo tiene comentarios no se escribe)
// value null = quitar la clave (vuelve al valor por defecto de la herramienta).
// Solo librería estándar de Node.

const fs = require('fs');
const os = require('os');
const path = require('path');

const home = () => process.env.HOME || os.homedir();
const FILES = {
  claude: () => path.join(home(), '.claude', 'settings.json'),
  codex: () => path.join(process.env.CODEX_HOME || path.join(home(), '.codex'), 'config.toml'),
  opencode: () => {
    const dir = path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'opencode');
    for (const f of ['opencode.jsonc', 'opencode.json']) if (fs.existsSync(path.join(dir, f))) return path.join(dir, f);
    return path.join(dir, 'opencode.json');
  },
};

/**
 * Opciones permitidas. key: ruta en el archivo (con puntos = objetos anidados en JSON). type: bool | int.
 * def: valor por defecto de la herramienta (lo que rige si la clave no está). La UI muestra label y desc.
 */
const OPTIONS = {
  claude: [{
    key: 'idleCompaction', type: 'bool', def: true,
    label: 'Compactar la conversación mientras está inactiva',
    desc: 'Si la sesión se queda quieta (p. ej. de un día para otro), Claude Code resume la conversación por su cuenta antes de que venza su caché, y al volver la IA solo ve ese resumen. Apágalo para conservar la conversación completa; si se llena del todo, igual se resume.',
  }],
  codex: [{
    key: 'model_post_turn_compact_threshold_percent', type: 'int', min: 0, max: 100, def: null,
    label: 'Compactar al terminar el turno desde este % del contexto',
    desc: 'Codex no compacta por inactividad: lo más parecido es que, al terminar cada turno (mientras espera tu respuesta), resume la conversación si el contexto pasa de este porcentaje. Súbelo (p. ej. 95) para que la conserve completa más tiempo. Vacío = el valor de codex.',
  }],
  opencode: [{
    key: 'compaction.auto', type: 'bool', def: true,
    label: 'Compactar automáticamente',
    desc: 'opencode no tiene compactación por inactividad; esta es su compactación automática, que resume la conversación cuando el contexto se llena. Apagarla la desactiva del todo: cuando no quepa más, tendrás que compactar a mano (/compact) o abrir otra sesión.',
  }],
};

// ---------- JSON (y JSONC solo para leer) ----------
/** Quita comentarios // y /* *\/ y comas finales, respetando las cadenas. → {text, hadComments} */
function stripJsonc(src) {
  let out = '';
  let had = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j;
    } else if (c === '/' && src[i + 1] === '/') {
      had = true;
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      had = true;
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
    } else out += c;
  }
  return { text: out.replace(/,(\s*[}\]])/g, '$1'), hadComments: had };
}
function readJson(file) {
  if (!fs.existsSync(file)) return { data: {}, hadComments: false, exists: false };
  const raw = fs.readFileSync(file, 'utf8');
  const { text, hadComments } = stripJsonc(raw);
  let data;
  try { data = text.trim() ? JSON.parse(text) : {}; } catch (e) { throw new Error(`${file} no es JSON válido: ${e.message}`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${file} no es un objeto JSON`);
  return { data, hadComments, exists: true };
}
const getPath = (obj, key) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (const k of parts.slice(0, -1)) {
    if (!o[k] || typeof o[k] !== 'object' || Array.isArray(o[k])) o[k] = {};
    o = o[k];
  }
  const last = parts[parts.length - 1];
  if (value === null) delete o[last]; else o[last] = value;
  // objetos que quedan vacíos al quitar (p. ej. compaction: {}) se quitan también
  if (value === null && parts.length > 1) {
    const parent = getPath(obj, parts.slice(0, -1).join('.'));
    if (parent && !Object.keys(parent).length) setPath(obj, parts.slice(0, -1).join('.'), null);
  }
}
function writeFileKeepMode(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let mode = 0o644;
  try { mode = fs.statSync(file).mode & 0o777; } catch (_) { /* nuevo */ }
  const tmp = `${file}.frap-${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  fs.renameSync(tmp, file);
}

// ---------- TOML (codex): claves de primer nivel ----------
const tomlKeyRe = (key) => new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(.*?)\\s*(#.*)?$`);
/** Índice de la primera [tabla] (las claves de primer nivel van antes). */
const firstTable = (lines) => { const i = lines.findIndex((l) => /^\s*\[/.test(l)); return i < 0 ? lines.length : i; };
function tomlGet(text, key) {
  const lines = text.split('\n');
  const re = tomlKeyRe(key);
  for (const l of lines.slice(0, firstTable(lines))) {
    const m = l.match(re);
    if (m) { const v = m[1]; if (/^(true|false)$/.test(v)) return v === 'true'; if (/^-?\d+$/.test(v)) return Number(v); return v; }
  }
  return undefined;
}
function tomlSet(text, key, value) {
  const lines = text.split('\n');
  const re = tomlKeyRe(key);
  const top = firstTable(lines);
  const at = lines.slice(0, top).findIndex((l) => re.test(l));
  if (value === null) { if (at >= 0) lines.splice(at, 1); return lines.join('\n'); }
  const line = `${key} = ${value}`;
  if (at >= 0) lines[at] = line;
  else if (top < lines.length) lines.splice(top, 0, line, ''); // antes de la primera tabla, con una línea en blanco
  else { if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, line); else lines.push(line); }
  return lines.join('\n');
}

// ---------- API ----------
function spec(tool, key) {
  const o = (OPTIONS[tool] || []).find((x) => x.key === key);
  if (!o) throw new Error(`Opción no permitida: ${tool} ${key}`);
  return o;
}
function validate(o, value) {
  if (value === null || value === undefined || value === '') return null;
  if (o.type === 'bool') { if (typeof value !== 'boolean') throw new Error(`${o.key}: debe ser true o false`); return value; }
  const n = Number(value);
  if (!Number.isInteger(n) || n < o.min || n > o.max) throw new Error(`${o.key}: debe ser un entero entre ${o.min} y ${o.max}`);
  return n;
}
function readTool(tool) {
  const file = FILES[tool]();
  if (tool === 'codex') {
    const exists = fs.existsSync(file);
    const text = exists ? fs.readFileSync(file, 'utf8') : '';
    return { file, exists, get: (k) => tomlGet(text, k) };
  }
  const { data, exists, hadComments } = readJson(file);
  return { file, exists, hadComments, get: (k) => getPath(data, k) };
}
/** Estado de las opciones de cada herramienta: {tools: [{tool, file, exists, error?, options: [{key, type, label, desc, def, min?, max?, value}]}]} */
function list() {
  return {
    tools: Object.keys(OPTIONS).map((tool) => {
      const base = { tool, file: FILES[tool](), options: OPTIONS[tool].map((o) => ({ ...o, value: undefined })) };
      try {
        const r = readTool(tool);
        return { ...base, exists: r.exists, readOnly: !!r.hadComments, options: OPTIONS[tool].map((o) => { const v = r.get(o.key); return { ...o, value: v === undefined ? null : v }; }) };
      } catch (e) { return { ...base, exists: true, error: e.message }; }
    }),
  };
}
/** Cambia una opción. value null/'' = quitarla (valor por defecto de la herramienta). → la herramienta actualizada (como en list). */
function set(tool, key, rawValue) {
  if (!OPTIONS[tool]) throw new Error(`Herramienta desconocida: ${tool}`);
  const o = spec(tool, key);
  const value = validate(o, rawValue);
  const file = FILES[tool]();
  if (tool === 'codex') {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    writeFileKeepMode(file, tomlSet(text, key, value));
  } else {
    const { data, hadComments } = readJson(file);
    if (hadComments) throw new Error(`${file} tiene comentarios: FRAP no lo reescribe para no borrarlos. Cambia «${key}» a mano.`);
    setPath(data, key, value);
    writeFileKeepMode(file, `${JSON.stringify(data, null, 2)}\n`);
  }
  return list().tools.find((t) => t.tool === tool);
}

module.exports = { OPTIONS, FILES, list, set, stripJsonc, tomlGet, tomlSet };
