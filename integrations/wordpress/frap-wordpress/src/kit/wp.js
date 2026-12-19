#!/usr/bin/env node
/*
 * Cliente de la API del plugin FRAP WordPress (kit descargado desde WordPress → FRAP → Tokens).
 * Node 18 o superior, sin dependencias. Lee la URL y el token del archivo .env de esta carpeta
 * (o de las variables de entorno FRAPWP_API / FRAPWP_TOKEN). Nunca imprime el token.
 *
 *   node wp.js info                                   sitio, vencimiento y qué permite el token
 *   node wp.js get <recurso>[/<id>] [clave=valor …]    ver o listar (search=, per_page=, page=, status=, _fields=…)
 *   node wp.js create <recurso> '<json>' | -          crear (JSON por argumento o por stdin con «-»)
 *   node wp.js update <recurso>/<id> '<json>' | -     editar
 *   node wp.js delete <recurso>/<id> [force=true]     a la papelera (force=true borra del todo)
 *
 * Variaciones de productos: products/<id>/variations[/<id>].
 * Términos de un atributo: product_attributes/<id>/terms[/<id>] (crear: create product_attributes/<id>/terms '{"name":"Valor"}').
 */
'use strict';
const fs = require('fs');
const path = require('path');

const USAGE = `Uso:
  node wp.js info
  node wp.js get <recurso>[/<id>] [clave=valor …]
  node wp.js create <recurso> '<json>'        (o «-» para leer el JSON de stdin)
  node wp.js update <recurso>/<id> '<json>'
  node wp.js delete <recurso>/<id> [force=true]`;

/** .env sencillo: CLAVE=valor, # comentarios, comillas opcionales. */
function readEnv(file) {
  const out = {};
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch (_) { return out; }
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const env = { ...readEnv(path.join(__dirname, '.env')), ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('FRAPWP_'))) };
const API = String(env.FRAPWP_API || '').replace(/\/+$/, '');
const TOKEN = String(env.FRAPWP_TOKEN || '');

function fail(msg, code = 1) { process.stderr.write(`${msg}\n`); process.exit(code); }

/** URL de una ruta de la API (con o sin enlaces permanentes: …/wp-json/frap/v1 o …?rest_route=/frap/v1). */
function url(route, query) {
  const r = `/${String(route).replace(/^\/+/, '')}`;
  let u;
  if (/[?&]rest_route=/.test(API)) {
    const base = new URL(API);
    base.searchParams.set('rest_route', `${base.searchParams.get('rest_route').replace(/\/+$/, '')}${r === '/' ? '' : r}`);
    u = base;
  } else u = new URL(API + (r === '/' ? '' : r));
  for (const [k, v] of Object.entries(query || {})) u.searchParams.set(k, v);
  return u.toString();
}

async function call(method, route, query, body) {
  if (!API) fail('Falta FRAPWP_API en .env (la URL de la API, p. ej. https://sitio.com/wp-json/frap/v1).');
  if (!TOKEN) fail('Falta FRAPWP_TOKEN en .env: pega el token (WordPress → FRAP → Tokens). Si no lo tienes, descarga el kit «con token nuevo».');
  let res;
  try {
    res = await fetch(url(route, query), {
      method,
      headers: { 'X-Frap-Token': TOKEN, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) { fail(`No se pudo conectar con ${API}: ${e.cause ? e.cause.message || e.cause.code : e.message}`); }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  if (!res.ok) {
    const m = data && typeof data === 'object' && data.message ? data.message : String(text).slice(0, 300);
    const hint = res.status === 401 ? ' (token inválido, revocado o vencido: renuévalo en WordPress → FRAP → Tokens)' : res.status === 403 ? ' (el token no tiene ese permiso)' : '';
    fail(`HTTP ${res.status}: ${m}${hint}`);
  }
  return { data, total: res.headers.get('x-wp-total'), pages: res.headers.get('x-wp-totalpages') };
}

async function readJson(arg) {
  let txt = arg;
  if (arg === '-' || arg === undefined) {
    if (arg === undefined && process.stdin.isTTY) fail(`Falta el JSON.\n${USAGE}`);
    txt = await new Promise((resolve) => { let b = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => (b += d)); process.stdin.on('end', () => resolve(b)); });
  }
  try { return JSON.parse(txt); } catch (e) { fail(`JSON inválido: ${e.message}`); }
  return null;
}

function kv(args) {
  const q = {};
  for (const a of args) {
    const i = a.indexOf('=');
    if (i <= 0) fail(`Parámetro inválido «${a}» (usa clave=valor).`);
    q[a.slice(0, i)] = a.slice(i + 1);
  }
  return q;
}

const print = (x) => process.stdout.write(`${typeof x === 'string' ? x : JSON.stringify(x, null, 2)}\n`);

async function main(argv) {
  const [cmd, target, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { print(USAGE); return; }
  if (cmd === 'info') {
    const { data: i } = await call('GET', 'info');
    const left = Math.max(0, (i.token.expires || 0) - (i.now || 0));
    const lines = [
      `${i.name} — ${i.site}`,
      `WordPress ${i.wordpress}${i.woocommerce ? ` · WooCommerce ${i.woocommerce}` : ''} · plugin frap-wordpress ${i.plugin}`,
      `Token «${i.token.name}»: vence en ${Math.floor(left / 86400) ? `${Math.floor(left / 86400)} d ` : ''}${Math.floor((left % 86400) / 3600)} h ${Math.floor((left % 3600) / 60)} min`,
      'Permisos (recurso: acciones):',
    ];
    for (const [k, r] of Object.entries(i.resources || {})) {
      lines.push(`  ${k.padEnd(20)} ${r.allowed.length ? r.allowed.join(', ') : '—'}${r.available.length > r.allowed.length ? `   (no permitido: ${r.available.filter((a) => !r.allowed.includes(a)).join(', ')})` : ''}`);
      if (r.fields && typeof r.fields === 'object') {
        const groups = Object.values(r.fields);
        const no = groups.filter((g) => !g.allowed);
        if (no.length) {
          const yes = groups.filter((g) => g.allowed);
          lines.push(`${' '.repeat(23)}al editar solo puede cambiar: ${yes.length ? yes.map((g) => `${g.label} [${g.fields.join(', ')}]`).join(' · ') : 'ningún campo'}`);
          lines.push(`${' '.repeat(23)}no puede: ${no.map((g) => g.label).join(' · ')}`);
        }
      }
    }
    print(lines.join('\n'));
    return;
  }
  const methods = { get: 'GET', create: 'POST', update: 'PUT', delete: 'DELETE' };
  if (!methods[cmd]) fail(USAGE);
  if (!target) fail(`Falta el recurso.\n${USAGE}`);
  if (!/^[a-z_]+(\/\d+(\/[a-z_]+(\/\d+)?)?)?$/.test(target)) fail(`Ruta inválida «${target}» (p. ej. products, products/12, products/12/variations/30).`);
  const hasId = /\/\d+$/.test(target);
  if ((cmd === 'update' || cmd === 'delete') && !hasId) fail(`${cmd} necesita <recurso>/<id>.`);
  if (cmd === 'create' && hasId) fail('create va sin id: <recurso>.');
  let body;
  let query = {};
  if (cmd === 'create' || cmd === 'update') body = await readJson(rest[0]);
  else query = kv(rest);
  const r = await call(methods[cmd], target, query, body);
  if (r.total != null) process.stderr.write(`Total: ${r.total}${r.pages ? ` (${r.pages} páginas)` : ''}\n`);
  print(r.data);
}

main(process.argv.slice(2)).catch((e) => fail(e && e.message ? e.message : String(e)));
