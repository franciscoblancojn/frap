Codex: quiero que instales una skill para trabajar con mi sitio WordPress. Mi sitio tiene el plugin «FRAP WordPress», que da una API con un token temporal y permisos por recurso. La URL del sitio y el token van en el archivo `.env` de la carpeta actual (la carpeta donde me abriste), nunca en el chat.

Haz los pasos 1 a 5 en orden. Crea los archivos **exactamente** con el contenido de los bloques: no los resumas ni los reescribas. Al terminar, dime qué creaste y qué me falta.

Notas:
- Necesitas Node 18 o superior (`node -v`). Si no está, avísame y no sigas.
- La carpeta de Codex es `$CODEX_HOME` si está definida; si no, `~/.codex` (en Windows, `%USERPROFILE%\.codex`). Abajo la llamo `CODEX_DIR`.

## Paso 1: carpeta de la skill

Crea `CODEX_DIR/skills/frap-wordpress-env/scripts/`. En Linux o macOS:

```bash
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills/frap-wordpress-env/scripts"
```

## Paso 2: `CODEX_DIR/skills/frap-wordpress-env/SKILL.md`

Crea el archivo con este contenido exacto:

`````markdown
---
name: frap-wordpress-env
description: Trabajar con el sitio WordPress del proyecto actual a través del plugin FRAP WordPress, con la URL y el token del .env de la carpeta: ver, crear o editar páginas, entradas, productos de WooCommerce, medios, categorías, cupones, pedidos y más, con los permisos del token. Úsala cuando el usuario pida algo sobre el contenido del sitio WordPress de este proyecto.
---

# Sitio WordPress del proyecto (plugin FRAP WordPress)

La URL y el token están en el `.env` de la carpeta actual (o de la carpeta padre más cercana que lo tenga):
`FRAPWP_URL` (o `FRAPWP_API`) y `FRAPWP_TOKEN`. El token es temporal (24 h por defecto) y sus permisos por recurso
se configuran en WordPress → FRAP → Tokens (por defecto, solo lectura). Accede **solo** con este CLI, que nunca
muestra el token:

```bash
WP="node ${CODEX_HOME:-$HOME/.codex}/skills/frap-wordpress-env/scripts/wp.js"
$WP where                                      # qué .env usa y a qué sitio apunta
$WP info                                       # sitio, versiones, vencimiento y qué permite el token
$WP get <recurso>[/<id>] [clave=valor …]       # ver o listar (parámetros de la API de WordPress)
$WP create <recurso> '<json>'                  # crear (o el JSON por stdin con "-")
$WP update <recurso>/<id> '<json>'             # editar
$WP delete <recurso>/<id> [force=true]         # a la papelera (force=true borra del todo)
```

Recursos: posts, pages, media, categories, tags, comments, users, plugins y, con WooCommerce, products
(y products/<id>/variations), product_categories, product_brands (marcas), coupons, orders, customers. `info` dice cuáles existen y qué
acciones permite el token en cada uno.

Al listar: `search=…`, `per_page=20`, `page=2`, `status=draft`, `_fields=id,title,link` (pide solo los campos que
necesites: las respuestas de WordPress son grandes). Los campos para crear o editar son los de la API REST de
WordPress (`/wp/v2`) o WooCommerce (`/wc/v3`): p. ej. una entrada `{"title": "…", "content": "…", "status": "draft"}`,
un producto `{"regular_price": "19900"}`.

## Reglas
- **Este CLI necesita internet.** El sandbox de Codex suele no tenerlo: si sale «No se encuentra el sitio»,
  `ENOTFOUND`, `EAI_AGAIN` o «Sin conexión», no es el sitio: vuelve a ejecutar el mismo comando pidiendo permiso
  para salir del sandbox (escalated permissions). Si no puedes pedirlo, dile al usuario que active la red del
  sandbox (ver «Si no hay internet» en las instrucciones de instalación) o que te abra con acceso a la red.
- Empieza con `info` para saber qué permite el token. Si una acción da 403, el token no tiene ese permiso: díselo al
  usuario (se cambia en WordPress → FRAP → Tokens). Si da 401, el token venció o es inválido: pídele que lo renueve.
- En productos (y variaciones), editar puede estar limitado a algunos campos: `info` dice cuáles («al editar solo puede
  cambiar…»). Manda solo esos campos: si incluyes otro, la edición entera da 403 y no cambia nada.
- **Antes de crear, editar o eliminar**, muestra al usuario qué vas a cambiar (recurso, id y campos) y espera su visto
  bueno, salvo que él mismo haya pedido ese cambio concreto. Lo nuevo, mejor como borrador (`"status": "draft"`).
- Eliminar va a la papelera; `force=true` solo si el usuario lo pide explícitamente.
- **El token es secreto**: no hagas `cat .env`, no lo muestres, no lo copies a otros archivos ni a otras herramientas,
  no lo subas a git. No edites `.env` salvo que el usuario te pida pegar un token nuevo.
- No copies datos personales (clientes, pedidos, usuarios) a archivos ni a otras herramientas sin que el usuario lo pida.
- Si falta el `.env` o el token, pídele al usuario que lo cree (ver abajo); nunca le pidas el token por el chat.
- Cada carpeta puede tener su propio `.env` con otro sitio: usa siempre el de la carpeta donde estás trabajando
  (`$WP where` lo confirma).

## .env esperado
```dotenv
FRAPWP_URL=https://misitio.com
FRAPWP_TOKEN=
```
(El «Descargar kit» del plugin trae `FRAPWP_API=https://misitio.com/wp-json/frap/v1`: también sirve.)
`````

## Paso 3: `CODEX_DIR/skills/frap-wordpress-env/scripts/wp.js`

Crea el archivo con este contenido exacto. En Linux o macOS, hazlo ejecutable con `chmod +x`.

````js
#!/usr/bin/env node
'use strict';
// CLI de la skill frap-wordpress-env: usa la API del plugin FRAP WordPress con la URL y el token del .env
// de la carpeta actual (o de la carpeta padre más cercana que lo tenga). Node 18+, sin dependencias.
// Nunca imprime el token.
//
//   node wp.js where                                  # qué .env usa y a qué sitio apunta (sin el token)
//   node wp.js info                                   # sitio, versiones, vencimiento y permisos del token
//   node wp.js get <recurso>[/<id>] [clave=valor …]   # ver o listar
//   node wp.js create <recurso> '<json>' | -          # crear (- = JSON por stdin)
//   node wp.js update <recurso>/<id> '<json>' | -     # editar
//   node wp.js delete <recurso>/<id> [force=true]     # papelera (force=true borra del todo)
//
// Variables del .env (las mismas del «kit para IA» del plugin):
//   FRAPWP_URL=https://misitio.com                    # URL del sitio (o en su lugar:)
//   FRAPWP_API=https://misitio.com/wp-json/frap/v1    # base de la API (la trae el kit)
//   FRAPWP_TOKEN=…                                    # token de WordPress → FRAP → Tokens
//   FRAPWP_ENV=/ruta/a/otro.env                       # (variable de entorno, opcional) usar ese .env

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const USAGE = `Uso:
  wp.js where
  wp.js info
  wp.js get <recurso>[/<id>] [clave=valor …]     (p. ej. search=hola per_page=5 _fields=id,title)
  wp.js create <recurso> '<json>'                 ("-" lee el JSON de stdin)
  wp.js update <recurso>/<id> '<json>'
  wp.js delete <recurso>/<id> [force=true]`;

/** .env de FRAPWP_ENV, o el de la carpeta actual o la padre más cercana que tenga FRAPWP_TOKEN. */
function findEnv() {
  if (process.env.FRAPWP_ENV) return path.resolve(process.env.FRAPWP_ENV);
  let d = process.cwd();
  for (;;) {
    const f = path.join(d, '.env');
    try { if (/^\s*(export\s+)?FRAPWP_TOKEN\s*=/m.test(fs.readFileSync(f, 'utf8'))) return f; } catch (_) { /* sigue */ }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^"(.*)"$/.test(v)) v = v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\(["\\])/g, '$1');
    else if (/^'(.*)'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

/** {file, site, token}: site = URL del sitio, sin /wp-json ni barra final. */
function config() {
  const file = findEnv();
  if (!file) throw new Error('No encuentro un .env con FRAPWP_TOKEN en esta carpeta ni en sus padres. Crea .env con FRAPWP_URL y FRAPWP_TOKEN.');
  let env;
  try { env = parseEnv(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`No pude leer ${file}: ${e.message}`); }
  const token = (env.FRAPWP_TOKEN || '').trim();
  let raw = (env.FRAPWP_URL || env.FRAPWP_API || '').trim();
  if (!raw) throw new Error(`Falta FRAPWP_URL (o FRAPWP_API) en ${file}`);
  if (!token) throw new Error(`FRAPWP_TOKEN está vacío en ${file}: pídele al usuario que lo pegue (WordPress → FRAP → Tokens).`);
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try { u = new URL(raw); } catch (_) { throw new Error(`URL inválida en ${file}: ${raw}`); }
  if (u.username || u.password) throw new Error('La URL no puede llevar usuario ni contraseña');
  const p = u.pathname.replace(/\/+(wp-json|wp-admin|wp-login\.php)(\/.*)?$/i, '').replace(/\/+$/, '');
  return { file, site: `${u.protocol}//${u.host}${p}`, token };
}

/** info, posts, posts/12, products/3/variations, products/3/variations/7 */
function checkPath(p) {
  const s = String(p || '').replace(/^\/+|\/+$/g, '');
  if (!/^[a-z_]+(\/\d+(\/[a-z_]+(\/\d+)?)?)?$/.test(s)) throw new Error(`Ruta inválida: ${p} (ej.: posts, posts/12, products/3/variations)`);
  return s;
}

// sitios locales o de red privada: se aceptan certificados propios
const isLocal = (h) => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(h) || /\.(local|test|localhost|lan)$/.test(h);

function request(cfg, method, apiPath, query, body) {
  const url = new URL(`${cfg.site}/`);
  url.searchParams.set('rest_route', `/frap/v1/${checkPath(apiPath)}`); // funciona también sin enlaces permanentes
  for (const [k, v] of Object.entries(query || {})) if (k !== 'rest_route') url.searchParams.set(k, v);
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const lib = url.protocol === 'https:' ? https : http;
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const req = lib.request(url, {
      method,
      headers: {
        'X-Frap-Token': cfg.token, Accept: 'application/json', 'User-Agent': 'frap-wordpress-env',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
      rejectUnauthorized: !isLocal(url.hostname),
      timeout: 30000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = text ? JSON.parse(text) : null; } catch (_) {
          reject(new Error(`La respuesta no es de la API de FRAP (HTTP ${res.statusCode}): ¿la URL es la del sitio y el plugin FRAP WordPress está activo?`));
          return;
        }
        resolve({ status: res.statusCode, data, total: res.headers['x-wp-total'], pages: res.headers['x-wp-totalpages'], ms: Date.now() - t0 });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Sin respuesta en 30 s')));
    // ENOTFOUND / EAI_AGAIN con un dominio que sí existe = el sandbox de Codex no tiene internet
    const NET = ' Si el sitio abre en el navegador, el sandbox de Codex no tiene internet: vuelve a ejecutar este comando pidiendo permiso para salir del sandbox (o activa network_access en ~/.codex/config.toml).';
    req.on('error', (e) => reject(new Error(['ENOTFOUND', 'EAI_AGAIN'].includes(e.code) ? `No se encuentra el sitio (${url.hostname}).${NET}` : ['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EPERM', 'EACCES'].includes(e.code) ? `Sin conexión con ${url.host} (${e.code}).${NET}` : e.message)));
    if (payload) req.write(payload);
    req.end();
  });
}

function fail(r) {
  const msg = r.data && r.data.message ? r.data.message : `HTTP ${r.status}`;
  const hint = r.status === 401 ? ' (token vencido o inválido: renuévalo en WordPress → FRAP → Tokens)'
    : r.status === 403 ? ' (el token no tiene ese permiso: se cambia en WordPress → FRAP → Tokens)' : '';
  throw new Error(`Error ${r.status}: ${msg}${hint}`);
}

function parseQuery(args) {
  const q = {};
  for (const a of args) {
    const m = a.match(/^-{0,2}([A-Za-z_]\w*)=(.*)$/);
    if (!m) throw new Error(`Parámetro inválido: ${a} (se espera clave=valor)`);
    q[m[1]] = m[2];
  }
  return q;
}

function readJson(arg) {
  const text = arg === '-' ? fs.readFileSync(0, 'utf8') : arg;
  if (!text) throw new Error('Falta el JSON con los campos');
  try { return JSON.parse(text); } catch (e) { throw new Error(`JSON inválido: ${e.message}`); }
}

async function main([cmd, target, ...rest]) {
  if (!cmd || cmd === 'help' || cmd === '--help') { console.log(USAGE); return; }
  const cfg = config();
  if (cmd === 'where') { console.log(`.env: ${cfg.file}\nSitio: ${cfg.site}\nToken: …${cfg.token.slice(-4)}`); return; }
  if (cmd === 'info') {
    const r = await request(cfg, 'GET', 'info');
    if (r.status !== 200) fail(r);
    const i = r.data;
    const left = Math.max(0, (i.token && i.token.expires ? i.token.expires : 0) - (i.now || 0));
    console.log(`${i.name} — ${i.site}`);
    console.log(`WordPress ${i.wordpress}${i.woocommerce ? ` · WooCommerce ${i.woocommerce}` : ''} · plugin ${i.plugin}`);
    if (i.token) console.log(`Token «${i.token.name}»: vence en ${Math.floor(left / 3600)} h ${Math.floor((left % 3600) / 60)} min`);
    console.log('Permisos (recurso: acciones):');
    for (const [k, res] of Object.entries(i.resources || {})) {
      const allowed = res.allowed || [];
      const no = (res.available || []).filter((a) => !allowed.includes(a));
      console.log(`  ${k.padEnd(20)} ${allowed.length ? allowed.join(', ') : '—'}${no.length ? `   (no permitido: ${no.join(', ')})` : ''}`);
      if (res.fields && typeof res.fields === 'object') {
        const groups = Object.values(res.fields);
        const yes = groups.filter((g) => g.allowed);
        if (yes.length < groups.length) console.log(`${' '.repeat(23)}al editar solo puede cambiar: ${yes.map((g) => `${g.label} [${g.fields.join(', ')}]`).join(' · ') || 'ningún campo'}`);
      }
    }
    return;
  }
  const methods = { get: 'GET', create: 'POST', update: 'PUT', delete: 'DELETE' };
  if (!methods[cmd]) throw new Error(USAGE);
  if (!target) throw new Error(`Falta el recurso.\n${USAGE}`);
  const p = checkPath(target);
  const hasId = /\/\d+$/.test(p);
  if ((cmd === 'update' || cmd === 'delete') && !hasId) throw new Error(`${cmd} necesita <recurso>/<id>`);
  if (cmd === 'create' && hasId) throw new Error('create va sin id: <recurso>');
  const withBody = cmd === 'create' || cmd === 'update';
  const body = withBody ? readJson(rest[0]) : undefined;
  const query = parseQuery(withBody ? rest.slice(1) : rest);
  const r = await request(cfg, methods[cmd], p, query, body);
  if (r.status >= 400) fail(r);
  if (r.total != null) console.error(`# ${r.total} en total${Number(r.pages) > 1 ? `, ${r.pages} páginas` : ''} · ${r.ms} ms`);
  console.log(JSON.stringify(r.data, null, 2));
}

main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
````

## Paso 4: el `.env` de la carpeta actual

1. Si en la carpeta actual **no** hay `.env`, créalo con:
   ```dotenv
   FRAPWP_URL=https://misitio.com
   FRAPWP_TOKEN=
   ```
   Si ya existe, **agrega** esas dos líneas al final solo si no las tiene. No borres ni cambies lo demás, y no leas ni muestres los otros valores del archivo.
2. Si la carpeta es un repo git, asegúrate de que `.env` esté ignorado: `git check-ignore -q .env || echo ".env" >> .gitignore`.
3. **No pongas tú el token.** Pídeme que pegue la URL de mi sitio en `FRAPWP_URL` y el token en `FRAPWP_TOKEN`. El token lo creo en mi WordPress → **FRAP → Tokens** → «＋ Nuevo token». Si te doy la URL por el chat, puedes escribirla tú. El token, nunca por el chat.
4. Si el `.env` ya trae `FRAPWP_API` (del «Descargar kit» del plugin) en vez de `FRAPWP_URL`, también sirve: no lo cambies.

## Paso 5: comprobar

Cuando te diga que ya pegué la URL y el token, ejecuta:

```bash
node "${CODEX_HOME:-$HOME/.codex}/skills/frap-wordpress-env/scripts/wp.js" where   # el .env y el sitio que usa (del token, solo los 4 últimos)
node "${CODEX_HOME:-$HOME/.codex}/skills/frap-wordpress-env/scripts/wp.js" info    # conecta: sitio, versiones, vencimiento y permisos
```

Si sale un error:
- «No se encuentra el sitio», `ENOTFOUND`, `EAI_AGAIN` o «Sin conexión»: casi siempre es **tu sandbox sin internet**, no el sitio. Vuelve a ejecutar el comando pidiéndome permiso para salir del sandbox. Si no puedes, ayúdame a activar la red (ver «Si no hay internet» abajo).
- «No encuentro un .env…»: falta el paso 4.
- «FRAPWP_TOKEN está vacío»: aún no pegué el token.
- «La respuesta no es de la API de FRAP»: la URL no es la del sitio o el plugin no está activo.
- `Error 401`: el token venció o está mal copiado. Se renueva en WordPress → FRAP → Tokens.

Si `info` responde, dime el sitio, cuándo vence el token y qué permisos tiene. Recuérdame abrir una sesión nueva de Codex para que cargue la skill `frap-wordpress-env`. Desde entonces, en cualquier carpeta con ese `.env` puedo pedirte cosas como «lista las últimas 5 entradas del sitio» o «sube el precio del producto 123 a 19900». Para otro sitio, basta con otro `.env` en otra carpeta.

## Si no hay internet

Codex ejecuta los comandos en un sandbox que, por defecto, no tiene red. El script necesita llegar a mi sitio. Hay tres formas de darle red, de la más puntual a la más amplia:

1. **Aprobar el comando:** ejecuta `wp.js` pidiendo permiso para salir del sandbox, y yo lo apruebo cuando me lo preguntes.
2. **Red en el sandbox:** agrega esto a `CODEX_DIR/config.toml` (créalo si no existe; no borres lo que tenga) y abre una sesión nueva:
   ```toml
   [sandbox_workspace_write]
   network_access = true
   ```
3. **Codex en la nube (chatgpt.com/codex):** en la configuración del entorno, activa el acceso a internet y permite el dominio de mi sitio.

