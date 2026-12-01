'use strict';
/**
 * Archivos arrastrados a una terminal: el navegador no da la ruta de un archivo que viene del gestor de archivos (solo
 * su nombre, tamaño y fecha). Aquí se busca ese archivo en las carpetas que FRAP puede ver (las del proyecto primero,
 * luego Descargas, Escritorio… y después el resto de las raíces) por nombre + tamaño + fecha de modificación.
 * Si no aparece (otro disco, /tmp…), la UI sube una copia a FRAP_HOME/arrastrados/AAAA-MM-DD/<hhmmss-xxxx>/<nombre>
 * y pega esa ruta. Las copias de más de 7 días se borran.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// carpetas que no se recorren en la búsqueda general (dependencias, cachés, papelera…)
const SKIP = new Set(['node_modules', '.git', '.cache', '.npm', '.cargo', '.rustup', '.gradle', '.m2', '.venv', 'venv', '__pycache__', '.Trash', 'Trash', '.local', '.var', 'snap', '.nvm', '.bun', '.pnpm-store', '.yarn']);
const COMMON = ['Descargas', 'Downloads', 'Escritorio', 'Desktop', 'Imágenes', 'Pictures', 'Documentos', 'Documents', 'Vídeos', 'Videos', 'Música', 'Music', 'Imágenes/Capturas de pantalla', 'Pictures/Screenshots'];
const MTIME_TOL = 2000; // ms: el navegador y el disco pueden diferir en el redondeo
const MAX_ENTRIES = Number(process.env.FRAP_DROP_MAX_ENTRIES) || 400000;
const MAX_MS = Number(process.env.FRAP_DROP_MAX_MS) || 5000;
const MAX_SIZE = 200 * 1024 * 1024; // copia: hasta 200 MB por archivo
const MAX_CHUNK = 8 * 1024 * 1024;

/** Nombre de archivo seguro para la copia (se conserva tal cual en lo posible: la IA lo ve). */
function cleanName(n) {
  const s = path.basename(String(n || '')).replace(/[\x00-\x1f\x7f/\\]/g, '').trim().slice(0, 120);
  return !s || s === '.' || s === '..' ? 'archivo' : s.replace(/^\.+/, '') || 'archivo';
}

/**
 * Busca cada archivo {name, size, mtime} → [ruta | null]. `first`: carpetas donde buscar antes (proyecto, terminal);
 * `roots`: raíces permitidas (se recorren completas al final); `allowed(abs)`: la ruta está dentro de las raíces.
 */
async function locate(files, { first = [], roots = [], home, allowed }) {
  const want = files.map((f) => ({ name: String(f.name || ''), size: Number(f.size), mtime: Number(f.mtime) || 0, found: null }));
  const pending = () => want.some((w) => !w.found);
  const seen = new Set();
  const end = Date.now() + MAX_MS;
  let count = 0;
  const check = async (dir, entName) => {
    for (const w of want) {
      if (w.found || w.name !== entName) continue;
      try {
        const st = await fs.promises.stat(path.join(dir, entName));
        if (st.isFile() && st.size === w.size && (!w.mtime || Math.abs(st.mtimeMs - w.mtime) <= MTIME_TOL)) w.found = path.join(dir, entName);
      } catch (_) { /* sin permiso */ }
    }
  };
  // recorre en anchura: lo más cercano a la carpeta primero
  const walk = async (start, deep) => {
    const queue = [start];
    while (queue.length && pending() && count < MAX_ENTRIES && Date.now() < end) {
      const dir = queue.shift();
      if (seen.has(dir) || !allowed(dir)) continue;
      seen.add(dir);
      let ents;
      try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
      count += ents.length;
      for (const e of ents) {
        if (e.isFile() || e.isSymbolicLink()) await check(dir, e.name);
        else if (deep && e.isDirectory() && !SKIP.has(e.name) && !(e.name.startsWith('.') && dir === home)) queue.push(path.join(dir, e.name));
      }
    }
  };
  const norm = (d) => { try { return path.resolve(String(d)); } catch (_) { return null; } };
  for (const d of first.map(norm).filter(Boolean)) { if (!pending()) break; await walk(d, true); }
  if (home) for (const c of COMMON) { if (!pending()) break; await walk(path.join(home, c), true); }
  // al final, las raíces completas (sin volver a entrar en las carpetas ya revisadas)
  for (const r of roots.map(norm).filter(Boolean)) { if (!pending()) break; await walk(r, true); }
  return want.map((w) => w.found);
}

const dropsDir = (frapHome) => path.join(frapHome, 'arrastrados');
/**
 * Copia de un archivo arrastrado, por trozos en base64. El primer trozo (sin `file`) crea la carpeta y devuelve
 * {file}; los siguientes llevan ese `file` y se agregan. → {file, size}
 */
function save(frapHome, { name, data, file }) {
  const buf = Buffer.from(String(data || ''), 'base64');
  if (buf.length > MAX_CHUNK) throw new Error('Trozo demasiado grande');
  const base = dropsDir(frapHome);
  let f;
  if (file) {
    f = path.resolve(String(file));
    if (!f.startsWith(base + path.sep) || !fs.existsSync(f)) throw new Error('Copia no encontrada');
    if (fs.statSync(f).size + buf.length > MAX_SIZE) throw new Error('El archivo supera los 200 MB');
    fs.appendFileSync(f, buf);
  } else {
    const now = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const day = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
    const dir = path.join(base, day, `${p2(now.getHours())}${p2(now.getMinutes())}${p2(now.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    f = path.join(dir, cleanName(name));
    fs.writeFileSync(f, buf, { mode: 0o600, flag: 'wx' });
    clean(frapHome);
  }
  return { file: f, size: fs.statSync(f).size };
}
function clean(frapHome) {
  const limit = Date.now() - 7 * 86400000;
  let days = [];
  try { days = fs.readdirSync(dropsDir(frapHome)); } catch (_) { return; }
  for (const d of days) {
    const dir = path.join(dropsDir(frapHome), d);
    try { if (/^\d{4}-\d{2}-\d{2}$/.test(d) && fs.statSync(dir).mtimeMs < limit) fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* sigue */ }
  }
}

module.exports = { locate, save, cleanName, dropsDir };
