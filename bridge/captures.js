'use strict';
// Módulo «Captura»: fotos (.png) y videos (.webm) de la pantalla en local/capturas/.
// La captura la hace el navegador (ventana src/capture.html, getDisplayMedia: en Wayland es la única vía) y la UI la
// sube aquí por partes en base64 (capture.write con append). Solo nombres simples, sin rutas.
const fs = require('fs');
const path = require('path');
const { LOCAL_DIR } = require('./issues');

const CAP_DIR = path.join(LOCAL_DIR, 'capturas');
const NAME_RE = /^[\p{L}\p{N}_ .,()+-]{1,120}\.(png|webm)$/u;
const MAX_FILE = 4 * 1024 * 1024 * 1024; // 4 GB por video
const MAX_CHUNK = 8 * 1024 * 1024; // por llamada (en binario)
const MAX_READ = 30 * 1024 * 1024; // capture.read: solo imágenes, para copiarlas

function ensureDir() { fs.mkdirSync(CAP_DIR, { recursive: true }); }
/** Ruta del archivo de captura `name` (solo el nombre: sin «/», «..» ni otras extensiones). */
function filePath(name) {
  const n = String(name || '');
  if (!NAME_RE.test(n) || n.startsWith('.') || n.includes('..')) throw new Error('Nombre de captura inválido');
  return path.join(CAP_DIR, n);
}
const kindOf = (name) => (/\.webm$/i.test(name) ? 'video' : 'foto');

function list() {
  ensureDir();
  const items = [];
  for (const e of fs.readdirSync(CAP_DIR, { withFileTypes: true })) {
    if (!e.isFile() || !NAME_RE.test(e.name) || e.name.startsWith('.')) continue;
    try {
      const st = fs.statSync(path.join(CAP_DIR, e.name));
      items.push({ name: e.name, kind: kindOf(e.name), size: st.size, mtime: st.mtimeMs, path: path.join(CAP_DIR, e.name) });
    } catch (_) { /* se borró mientras tanto */ }
  }
  items.sort((a, b) => b.mtime - a.mtime);
  return { dir: CAP_DIR, items };
}

/** Escribe (o agrega, con append) un trozo en base64. Sin append, no pisa un archivo que ya exista. → {name, path, size} */
function write({ name, data, append }) {
  const f = filePath(name);
  if (typeof data !== 'string') throw new Error('Falta el contenido');
  const buf = Buffer.from(data, 'base64');
  if (buf.length > MAX_CHUNK) throw new Error('Trozo demasiado grande');
  ensureDir();
  if (append) {
    const st = fs.statSync(f); // tiene que existir: se creó con el primer trozo
    if (st.size + buf.length > MAX_FILE) throw new Error('La captura pasa del tamaño máximo (4 GB)');
    fs.appendFileSync(f, buf);
  } else {
    fs.writeFileSync(f, buf, { flag: 'wx' }); // EEXIST si ya está
  }
  return { name: path.basename(f), path: f, size: fs.statSync(f).size };
}

/** Un nombre libre a partir de `base` (captura-2026-11-30-16-05-19.png → … (2).png). */
function freeName(base) {
  const f = filePath(base);
  if (!fs.existsSync(f)) return base;
  const m = base.match(/^(.*?)(\.[^.]+)$/);
  for (let i = 2; i < 1000; i++) {
    const n = `${m[1]} (${i})${m[2]}`;
    if (!fs.existsSync(filePath(n))) return n;
  }
  throw new Error('No hay nombre libre');
}

function remove(name) {
  const f = filePath(name);
  fs.unlinkSync(f);
  return { removed: name };
}

function rename(name, to) {
  const f = filePath(name);
  const t = filePath(to);
  if (path.extname(f).toLowerCase() !== path.extname(t).toLowerCase()) throw new Error('No se puede cambiar la extensión');
  if (fs.existsSync(t)) throw new Error('Ya hay una captura con ese nombre');
  fs.renameSync(f, t);
  return { name: path.basename(t), path: t };
}

/** El contenido en base64 de una foto (para copiarla al portapapeles). */
function read(name) {
  const f = filePath(name);
  if (kindOf(f) !== 'foto') throw new Error('Solo se leen fotos');
  const st = fs.statSync(f);
  if (st.size > MAX_READ) throw new Error('Imagen demasiado grande');
  return { name: path.basename(f), mime: 'image/png', data: fs.readFileSync(f).toString('base64') };
}

module.exports = { CAP_DIR, list, write, freeName, remove, rename, read, filePath };
