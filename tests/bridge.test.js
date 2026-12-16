'use strict';
// Tests de integración del bridge: levanta un bridge real en un puerto aleatorio,
// con FRAP_HOME/FRAP_FS_ROOT aislados en un directorio temporal.
//   node --test tests/

const test = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ws = require('../bridge/ws');
const issuesMod = require('../bridge/issues');
const messagesMod = require('../bridge/messages');

const TOKEN = 'test-token-123';
let bridge;
let port;
let root;
let client;
let aiTmp; // carpeta temporal de las IA (FRAP_AI_TMP): permitida sola

const FAKE_SSH = `#!/bin/sh
for last; do :; done
# sftp: conecta con el sftp-server local (si lo hay) y deja constancia de argumentos y contraseña
if [ "$last" = sftp ] && [ -n "$FRAP_TEST_SFTP_SERVER" ]; then
  echo "$*" > "$FRAP_TEST_SFTP_LOG"
  [ -n "$SSH_ASKPASS" ] && "$SSH_ASKPASS" "password:" >> "$FRAP_TEST_SFTP_LOG"
  exec "$FRAP_TEST_SFTP_SERVER"
fi
echo "ARGS:$*"
if [ -n "$SSH_ASKPASS" ]; then
  echo "PASS:$("$SSH_ASKPASS" "lector@host's password: ")"
  "$SSH_ASKPASS" "Are you sure you want to continue connecting (yes/no)?" >/dev/null; echo "HOSTKEY:$?"
fi
for last; do :; done
case "$last" in *FRAP_OK*) echo FRAP_OK; echo "Linux falso 6.0";; esac
exit 0
`;

/** sftp-server real del sistema (los tests de sftp.* se saltan si no hay). */
const SFTP_SERVER = (() => {
  const c = ['/usr/lib/openssh/sftp-server', '/usr/libexec/openssh/sftp-server', '/usr/libexec/sftp-server', '/usr/lib/ssh/sftp-server'];
  try {
    for (const d of fs.readdirSync('/snap')) {
      if (!/^core\d*$/.test(d)) continue;
      for (const v of fs.readdirSync(path.join('/snap', d))) c.push(path.join('/snap', d, v, 'usr/lib/openssh/sftp-server'));
    }
  } catch (_) { /* sin snap */ }
  return c.find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return !require('child_process').spawnSync(f, ['-h']).error; } catch (_) { return false; } }) || null;
})();
const HAS_SFTP = !require('child_process').spawnSync('sftp', ['-h']).error;

function rpcClient(conn) {
  let seq = 0;
  const pending = new Map();
  const events = [];
  const waiters = [];
  conn.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.re != null) {
      const p = pending.get(msg.re);
      pending.delete(msg.re);
      msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error));
    } else {
      events.push(msg);
      for (const w of [...waiters]) if (w.test(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
    }
  });
  return {
    call(op, args) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        conn.send(JSON.stringify({ id, op, args }));
      });
    },
    send(op, args) { conn.send(JSON.stringify({ op, args })); },
    /** Espera un evento que cumpla `test` (incluye los ya recibidos). */
    waitFor(test, ms = 5000) {
      const hit = events.find(test);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { test, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('timeout esperando evento')), ms);
      });
    },
    /** Espera hasta que la salida acumulada de `sid` cumpla `re`. */
    async waitOutput(sid, re, ms = 5000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const out = events.filter((e) => e.ev === 'out' && e.sid === sid).map((e) => e.d).join('');
        if (re.test(out)) return out;
        await new Promise((r) => setTimeout(r, 30));
      }
      throw new Error(`timeout esperando ${re}`);
    },
    events,
  };
}

test.before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'frap-test-'));
  aiTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'frap-aitmp-'));
  // ssh falso: muestra los argumentos y lo que responde SSH_ASKPASS (no se usa ningún servidor real)
  const fakeBin = path.join(root, 'fakebin');
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(path.join(fakeBin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(fakeBin, 'cloudflared'), '#!/bin/sh\necho "INF Requesting new quick Tunnel on trycloudflare.com..." >&2\necho "INF |  https://falso-tunel-123.trycloudflare.com  |" >&2\necho "args: $*" >&2\nexec sleep 60\n', { mode: 0o755 });
  bridge = fork(path.join(__dirname, '..', 'bridge', 'frap-bridge.js'), [], {
    env: {
      // sin la cuenta de git de la sesión de claude desde la que se corran los tests (gitaccounts.envFor)
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FRAP_GIT_ACCOUNT|GIT_SSH_COMMAND|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+))$/.test(k))),
      FRAP_PORT: '0', FRAP_TOKEN: TOKEN, HOME: root, XDG_CONFIG_HOME: path.join(root, '.config'), CODEX_HOME: path.join(root, '.codex'), CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', FRAP_HOME: path.join(root, 'cfg'),
      FRAP_TEST_SFTP_SERVER: SFTP_SERVER || '', FRAP_TEST_SFTP_LOG: path.join(root, 'sftp.log'),
      FRAP_FS_ROOT: root, FRAP_AI_TMP: aiTmp, FRAP_LOCAL: path.join(root, 'local'), FRAP_QUIET: '1', FRAP_APP_BROWSER: 'chromium', FRAP_KILL_GRACE_MS: '800', FRAP_AGENT_SCAN_MS: '300', FRAP_REMOTE_HOST: '127.0.0.1', FRAP_REMOTE_PORT: '0', FRAP_REMOTE_TICK_MS: '200', SHELL: '/bin/sh', PATH: `${path.join(root, 'fakebin')}${path.delimiter}${process.env.PATH}`,
      GIT_AUTHOR_NAME: 'FRAP Test', GIT_AUTHOR_EMAIL: 'test@frap.local', GIT_COMMITTER_NAME: 'FRAP Test', GIT_COMMITTER_EMAIL: 'test@frap.local',
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  port = await new Promise((resolve, reject) => {
    bridge.on('message', (m) => m.ready && resolve(m.port));
    bridge.on('exit', (c) => reject(new Error(`bridge salió con ${c}`)));
  });
  client = rpcClient(await ws.connect(port, `/?token=${TOKEN}`, { Origin: 'null' }));
});

test.after(async () => {
  // las sesiones sobreviven al bridge: se cierran explícitamente
  try {
    for (const s of await client.call('sessions.list')) if (s.alive) await client.call('session.kill', { sid: s.sid });
    await new Promise((r) => setTimeout(r, 300));
  } catch (_) { /* nada */ }
  if (bridge) bridge.kill('SIGTERM');
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(aiTmp, { recursive: true, force: true });
});

test('rechaza token inválido', async () => {
  await assert.rejects(ws.connect(port, '/?token=malo', { Origin: 'null' }), { status: 401 });
});

test('rechaza origins web', async () => {
  await assert.rejects(ws.connect(port, `/?token=${TOKEN}`, { Origin: 'https://evil.example' }), { status: 403 });
});

test('hello', async () => {
  const info = await client.call('hello');
  assert.equal(info.version, require('../package.json').version);
  for (const op of ['db.list', 'db.save', 'db.toggle', 'db.check', 'ssh.list', 'ssh.connect', 'session.seen', 'export.creds', 'import.creds', 'git.run', 'music.ytInfo']) assert.ok(info.ops.includes(op), op);
  assert.equal(info.fsRoot, root);
});

test('operación desconocida devuelve error', async () => {
  await assert.rejects(client.call('nope'), /desconocida/);
});

test('sesión: comando, salida y exit', async () => {
  const s = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', 'echo hola-frap'], meta: { kind: 'shell' } });
  await client.waitOutput(s.sid, /hola-frap/);
  const ex = await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid);
  assert.equal(ex.code, 0);
});

test('sesión interactiva: input, resize y attach', async () => {
  const s = await client.call('session.create', { cwd: root, cols: 80, rows: 24, meta: { title: 't' } });
  client.send('session.input', { sid: s.sid, data: 'echo $((40+2))\r' });
  await client.waitOutput(s.sid, /\b42\b/);

  client.send('session.resize', { sid: s.sid, cols: 120, rows: 40 });
  await new Promise((r) => setTimeout(r, 100));
  client.send('session.input', { sid: s.sid, data: 'stty size\r' });
  await client.waitOutput(s.sid, /40 120/);

  const att = await client.call('session.attach', { sid: s.sid });
  assert.match(att.buffer, /42/);
  assert.equal(att.meta.title, 't');

  const ps = await client.call('ps');
  assert.ok(Array.isArray(ps[s.sid]) && ps[s.sid].length >= 1, 'ps debe listar la shell');

  const list = await client.call('sessions.list');
  assert.ok(list.some((x) => x.sid === s.sid));

  await client.call('session.kill', { sid: s.sid });
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid);
});

test('session.kill cierra aunque el programa capture SIGHUP (como claude): deja de listarse y termina', async () => {
  const { execFileSync } = require('child_process');
  const mark = `frap-hup-${process.pid}-${Date.now()}`;
  // bash interactiva (como las terminales reales) con un programa que ignora SIGHUP y queda huérfano al morir la shell
  const s = await client.call('session.create', { cwd: root, cmd: ['bash', '-i'], meta: { kind: 'claude' }, init: `node -e "process.title='${mark}'; process.on('SIGHUP',()=>console.log('HUP')); setInterval(()=>{},1000)"` });
  const running = () => execFileSync('ps', ['-eo', 'args=']).toString().split('\n').some((l) => l.includes(mark));
  for (let i = 0; i < 50 && !running(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(running(), 'el programa de prueba arrancó');
  await client.call('session.kill', { sid: s.sid });
  assert.equal((await client.call('sessions.list')).some((x) => x.sid === s.sid), false, 'ya no se lista (no vuelve al recargar)');
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000);
  for (let i = 0; i < 20 && running(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(running(), false, 'no queda el programa huérfano');
});

test('cada terminal recuerda SU conversación de claude (~/.claude/sessions/<pid>.json) para retomarla con --resume', async () => {
  // claude falso: escribe su archivo de sesión como Claude Code y se queda vivo
  const fake = path.join(root, 'fake-claude.js');
  fs.writeFileSync(fake, `const fs=require('fs'),p=require('path');const d=p.join(process.env.HOME,'.claude','sessions');fs.mkdirSync(d,{recursive:true});
fs.writeFileSync(p.join(d,process.pid+'.json'),JSON.stringify({pid:process.pid,sessionId:process.argv[2],cwd:process.cwd(),kind:'interactive'}));
setInterval(()=>{},1000);`);
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const made = [];
  for (const id of ids) made.push(await client.call('session.create', { cwd: root, cmd: [process.execPath, fake, id], meta: { kind: 'claude', projectId: 'p1' } }));
  const agentOf = async (sid) => { const x = (await client.call('sessions.list')).find((y) => y.sid === sid); return x && x.meta.agent; };
  for (let i = 0; i < 40; i++) { if ((await agentOf(made[0].sid)) && (await agentOf(made[1].sid))) break; await new Promise((r) => setTimeout(r, 150)); }
  assert.deepEqual(await agentOf(made[0].sid), { tool: 'claude', session: ids[0] });
  assert.deepEqual(await agentOf(made[1].sid), { tool: 'claude', session: ids[1] }, 'misma carpeta, conversación distinta');
  for (const m of made) await client.call('session.kill', { sid: m.sid });
  for (const m of made) await client.waitFor((e) => e.ev === 'exit' && e.sid === m.sid, 8000);
});

test('sessions.json: cada carpeta guarda sus conversaciones de IA (codex aquí) con el nombre de la terminal, fuera de git', async () => {
  const cwd = path.join(root, 'repo-sess');
  fs.mkdirSync(path.join(cwd, '.git', 'info'), { recursive: true });
  // codex falso: escribe su rollout como Codex (session_meta con el cwd) y lo deja abierto
  const bin = path.join(root, 'fakecodex');
  fs.mkdirSync(bin, { recursive: true });
  const fake = path.join(bin, 'codex');
  fs.writeFileSync(fake, `#!${process.execPath}
const fs=require('fs'),p=require('path');const d=new Date();const dir=p.join(process.env.HOME,'.codex','sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));
fs.mkdirSync(dir,{recursive:true});const fd=fs.openSync(p.join(dir,'rollout-2026-01-01T00-00-00-'+process.argv[2]+'.jsonl'),'a');
fs.writeSync(fd,JSON.stringify({type:'session_meta',payload:{id:process.argv[2],cwd:process.cwd()}})+'\\n');setInterval(()=>{},1000);`, { mode: 0o755 });
  const id = '01a1eeda-6eca-7e42-89d9-3e59cda2418d';
  const s = await client.call('session.create', { cwd, cmd: [fake, id], meta: { kind: 'codex', projectId: 'p1', title: 'pagos' } });
  const file = path.join(cwd, 'sessions.json');
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
  for (let i = 0; i < 40 && !read(); i++) await new Promise((r) => setTimeout(r, 150));
  const list = read();
  assert.ok(Array.isArray(list), 'sessions.json es un array');
  assert.equal(list.length, 1);
  assert.equal(list[0].tool, 'codex');
  assert.equal(list[0].id, id);
  assert.equal(list[0].name, 'pagos');
  assert.equal(list[0].sid, s.sid);
  assert.match(fs.readFileSync(path.join(cwd, '.git', 'info', 'exclude'), 'utf8'), /^\/sessions\.json$/m, 'queda fuera de git');
  // renombrar la terminal cambia el nombre guardado
  await client.call('session.meta', { sid: s.sid, meta: { title: 'pagos v2', named: true } });
  assert.equal(read()[0].name, 'pagos v2');
  assert.equal(read()[0].named, true);
  // 🗼 torre e issue de la sesión también quedan en sessions.json; al quitarlos, se borran
  await client.call('session.meta', { sid: s.sid, meta: { torre: true, issue: 'AVE-1916' } });
  assert.equal(read()[0].torre, true);
  assert.equal(read()[0].issue, 'AVE-1916');
  await client.call('session.meta', { sid: s.sid, meta: { torre: false, issue: null } });
  assert.equal(read()[0].torre, undefined);
  assert.equal(read()[0].issue, undefined);
  // sessfile.list lo devuelve por carpeta; fuera de las raíces no
  const got = await client.call('sessfile.list', { dirs: [cwd, '/etc'] });
  assert.equal(got.length, 1);
  assert.equal(got[0].entries[0].id, id);
  // 🔒 con candado no se cierra; al quitarlo, sí
  await client.call('session.meta', { sid: s.sid, meta: { locked: true } });
  await assert.rejects(client.call('session.kill', { sid: s.sid }), /candado/);
  assert.equal(read().length, 1, 'sigue en sessions.json');
  await client.call('session.meta', { sid: s.sid, meta: { locked: false } });
  // cerrarla desde FRAP la quita (si el equipo se apaga, se queda para reabrirla)
  await client.call('session.kill', { sid: s.sid });
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000);
  assert.deepEqual(read(), []);
  // sessfile.forget quita conversaciones por id
  fs.writeFileSync(file, JSON.stringify([{ tool: 'claude', id: '11111111-1111-4111-8111-111111111111', name: 'a' }, { tool: 'opencode', id: 'ses_abcdefghij12', name: 'b' }]));
  assert.equal((await client.call('sessfile.forget', { dir: cwd, ids: ['ses_abcdefghij12'] })).removed, 1);
  assert.deepEqual(read().map((e) => e.name), ['a']);
  // un sessions.json que no es de FRAP no se toca
  fs.writeFileSync(file, JSON.stringify({ otra: 'cosa' }));
  assert.deepEqual((await client.call('sessfile.list', { dirs: [cwd] }))[0].entries, []);
  assert.equal((await client.call('sessfile.forget', { dir: cwd, ids: ['x'] })).removed, 0);
  assert.deepEqual(read(), { otra: 'cosa' });
});

test('session.save y al escribir: la sesión de IA queda en sessions.json; sessions.list dice si está guardada', async () => {
  const cwd = path.join(root, 'repo-save');
  fs.mkdirSync(cwd, { recursive: true });
  const fake = path.join(root, 'fake-claude-save.js');
  fs.writeFileSync(fake, `const fs=require('fs'),p=require('path');const d=p.join(process.env.HOME,'.claude','sessions');fs.mkdirSync(d,{recursive:true});
fs.writeFileSync(p.join(d,process.pid+'.json'),JSON.stringify({pid:process.pid,sessionId:process.argv[2],cwd:process.cwd(),kind:'interactive'}));
process.stdin.resume();setInterval(()=>{},1000);`);
  const id = '33333333-3333-4333-8333-333333333333';
  const s = await client.call('session.create', { cwd, cmd: [process.execPath, fake, id], meta: { kind: 'claude', projectId: 'p1', title: 'guardar' } });
  const info = async () => (await client.call('sessions.list')).find((x) => x.sid === s.sid);
  const until = async (fn) => { for (let i = 0; i < 50; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 120)); } return false; };
  const file = path.join(cwd, 'sessions.json');
  assert.ok(await until(async () => (await info()).saved), 'se guarda al detectar la conversación');
  // se borra el archivo: el bridge lo nota y la marca sin guardar
  fs.rmSync(file);
  assert.ok(await until(async () => !(await info()).saved), 'sin sessions.json: saved = false');
  // al escribirle se vuelve a guardar sola
  await client.call('session.input', { sid: s.sid, data: 'hola' });
  assert.ok(await until(async () => (await info()).saved && fs.existsSync(file)), 'al interactuar se guarda');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].id, id);
  // y con el botón (session.save)
  fs.rmSync(file);
  assert.ok(await until(async () => !(await info()).saved));
  const r = await client.call('session.save', { sid: s.sid });
  assert.equal(r.saved, true);
  assert.deepEqual(r.agent, { tool: 'claude', session: id });
  assert.ok(fs.existsSync(file));
  // una terminal sin IA no se puede guardar: dice por qué
  const sh = await client.call('session.create', { cwd, cmd: ['/bin/sh'], meta: { kind: 'shell', projectId: 'p1' } });
  const r2 = await client.call('session.save', { sid: sh.sid });
  assert.equal(r2.saved, false);
  assert.match(r2.reason, /Aún no hay conversación/);
  for (const x of [s, sh]) await client.call('session.kill', { sid: x.sid });
  for (const x of [s, sh]) await client.waitFor((e) => e.ev === 'exit' && e.sid === x.sid, 8000);
});

test('drop.*: archivo arrastrado a una terminal: se busca por nombre, tamaño y fecha en las raíces; si no está, copia en FRAP_HOME/arrastrados', async () => {
  const deep = path.join(root, 'Descargas', 'a', 'b');
  fs.mkdirSync(deep, { recursive: true });
  const f = path.join(deep, 'factura final.pdf');
  fs.writeFileSync(f, 'contenido de prueba');
  const st = fs.statSync(f);
  // un homónimo con otro tamaño no confunde
  fs.mkdirSync(path.join(root, 'otra'), { recursive: true });
  fs.writeFileSync(path.join(root, 'otra', 'factura final.pdf'), 'x');
  const r = await client.call('drop.locate', { files: [
    { name: 'factura final.pdf', size: st.size, mtime: st.mtimeMs },
    { name: 'factura final.pdf', size: st.size, mtime: st.mtimeMs - 3600000 }, // otra fecha: no es el mismo
    { name: 'no-existe.txt', size: 3, mtime: Date.now() },
    { name: '../etc/passwd', size: 1 }, // con ruta: se ignora
  ], dirs: [path.join(root, 'otra'), '/etc'] });
  assert.deepEqual(r.paths, [f, null, null]);
  // copia por trozos: queda con su nombre en FRAP_HOME/arrastrados/AAAA-MM-DD/<hora>/
  const a = await client.call('drop.save', { name: 'captura 1.png', data: Buffer.from('hola ').toString('base64') });
  const b = await client.call('drop.save', { name: 'captura 1.png', data: Buffer.from('mundo').toString('base64'), file: a.file });
  assert.equal(b.file, a.file);
  assert.equal(path.basename(a.file), 'captura 1.png');
  assert.ok(a.file.startsWith(path.join(root, 'cfg', 'arrastrados') + path.sep));
  assert.equal(fs.readFileSync(a.file, 'utf8'), 'hola mundo');
  assert.equal(fs.statSync(a.file).mode & 0o777, 0o600);
  // el nombre no puede sacar la copia de su carpeta, ni se puede agregar a archivos de fuera
  const c = await client.call('drop.save', { name: '../../x.sh', data: '' });
  assert.equal(path.basename(c.file), 'x.sh');
  assert.ok(c.file.startsWith(path.join(root, 'cfg', 'arrastrados') + path.sep));
  await assert.rejects(client.call('drop.save', { name: 'x', data: 'YQ==', file: path.join(root, 'otra', 'factura final.pdf') }), /no encontrada/);
});

test('team.*: equipo en local/equipo, sesión asignada (meta.person) y frap-team quien desde dentro de la sesión', async () => {
  const { execFile } = require('child_process');
  const juan = await client.call('team.save', { person: { name: 'Juan Pérez', role: 'Jefe', icon: '👨‍💼', descripcion: 'No le gusta que le pidan cosas por ssh.' } });
  assert.equal(juan.id, 'juan-perez');
  const otro = await client.call('team.save', { person: { name: 'Juan Pérez', role: 'Desarrollador' } });
  assert.equal(otro.id, 'juan-perez-2', 'mismo nombre: id distinto');
  await assert.rejects(client.call('team.save', { person: { name: '  ' } }), /obligatorio/);
  await client.call('team.save', { person: { id: otro.id, name: 'Ana', role: 'QA', icon: '🧪' } });
  const list = await client.call('team.list');
  assert.deepEqual(list.people.map((p) => [p.name, p.role]), [['Juan Pérez', 'Jefe'], ['Ana', 'QA']]);
  assert.ok(list.roles.includes('Project manager'));
  assert.ok(fs.existsSync(path.join(root, 'local', 'equipo', 'equipo.json')));

  // la IA corre dentro de una sesión asignada: frap-team quien sube por sus procesos hasta esa sesión
  const cli = path.join(__dirname, '..', 'bridge', 'frap-team.js');
  const s = await client.call('session.create', { cwd: root, cmd: [process.execPath, cli, 'quien'], meta: { kind: 'claude', person: juan.id } });
  const out = await client.waitOutput(s.sid, /asignada a/);
  assert.ok(out.includes('Juan Pérez — Jefe'), out);
  assert.ok(out.includes('No le gusta que le pidan cosas por ssh.'), out);
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000).catch(() => {});
  // fuera de FRAP no hay sesión
  const outside = await new Promise((resolve) => execFile(process.execPath, [cli, 'quien'], { env: { ...process.env, FRAP_HOME: path.join(root, 'cfg'), FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout) => resolve(stdout)));
  assert.match(outside, /no es una sesión de FRAP/);
  const show = await new Promise((resolve) => execFile(process.execPath, [cli, 'show', 'juan'], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout) => resolve(stdout)));
  assert.match(show, /Juan Pérez — Jefe/);

  // importar (de un export .json): conserva el id, el mismo id se reemplaza
  const imp = await client.call('team.import', { people: [{ id: 'juan-perez', name: 'Juan Pérez', role: 'Gerente', icon: '🧔', color: '#F7768E', descripcion: 'x' }, { id: 'nuevo', name: 'Nuevo', role: 'QA' }, { name: '' }] });
  assert.deepEqual(imp, { added: 1, replaced: 1 });
  const after = (await client.call('team.list')).people;
  const j = after.find((p) => p.id === 'juan-perez');
  assert.equal(j.role, 'Gerente');
  assert.equal(j.color, '#f7768e');
  assert.ok(after.some((p) => p.id === 'nuevo'));
  // «Yo»: solo una persona; marcar a otra se lo quita a la anterior. frap-team yo la dice
  await client.call('team.save', { person: { ...j, yo: true } });
  await client.call('team.save', { person: { id: 'nuevo', name: 'Nuevo', role: 'QA', yo: true } });
  const yos = (await client.call('team.list')).people.filter((p) => p.yo).map((p) => p.id);
  assert.deepEqual(yos, ['nuevo']);
  const yoOut = await new Promise((resolve) => execFile(process.execPath, [cli, 'yo'], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout) => resolve(stdout)));
  assert.match(yoOut, /usuario de FRAP es:\n.*Nuevo — QA · es el usuario/);
  // roles con ícono: se guardan la primera vez (los de siempre + los usados), se crean, renombran (cambia el de sus personas) y se quitan si nadie los usa
  const tl = await client.call('team.list');
  assert.equal(tl.roleDefs.find((r) => r.name === 'Jefe').icon, '👔');
  assert.ok(tl.roleDefs.some((r) => r.name === 'Gerente'), 'el rol que usa alguien está en la lista');
  assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(root, 'local', 'equipo', 'equipo.json'), 'utf8')).roles), 'quedan guardados');
  assert.deepEqual(await client.call('team.saveRole', { role: { name: 'Contador', icon: '🧮' } }), { name: 'Contador', icon: '🧮' });
  await assert.rejects(client.call('team.saveRole', { role: { name: 'contador' } }), /Ya existe/);
  await client.call('team.saveRole', { role: { old: 'Gerente', name: 'Director', icon: '🎩' } });
  assert.equal((await client.call('team.list')).people.find((p) => p.id === 'juan-perez').role, 'Director');
  await assert.rejects(client.call('team.deleteRole', { name: 'Director' }), /cámbiales el rol/);
  await client.call('team.deleteRole', { name: 'Contador' });
  assert.ok(!(await client.call('team.list')).roles.includes('Contador'));
  const listOut = await new Promise((resolve) => execFile(process.execPath, [cli, 'list'], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout) => resolve(stdout)));
  assert.match(listOut, /## 🎩 Director/);
  // borrar una persona la quita de las sesiones asignadas
  const s2 = await client.call('session.create', { cwd: root, meta: { kind: 'claude', person: otro.id } });
  await client.call('team.delete', { id: otro.id });
  const again = (await client.call('sessions.list')).find((x) => x.sid === s2.sid);
  assert.equal(again.meta.person, undefined);
  await client.call('session.kill', { sid: s2.sid });
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s2.sid, 8000);

  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-equipo', 'SKILL.md');
  assert.equal((await client.call('team.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-team\.js quien/);
  assert.match(fs.readFileSync(skill, 'utf8'), /responde empezando con «↪ #12»/, 'explica el Chat de FRAP');
  await client.call('team.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
});

test('ai.config / ai.setConfig: solo las opciones permitidas, sin tocar el resto de cada archivo', async () => {
  const claudeFile = path.join(root, '.claude', 'settings.json');
  const codexFile = path.join(root, '.codex', 'config.toml');
  const ocFile = path.join(root, '.config', 'opencode', 'opencode.json');
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
  const before = fs.existsSync(claudeFile) ? JSON.parse(fs.readFileSync(claudeFile, 'utf8')) : {};
  fs.writeFileSync(claudeFile, JSON.stringify({ ...before, theme: 'dark' }));
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  fs.writeFileSync(codexFile, '# mi config\nmodel = "gpt"\n\n[projects."/x"]\ntrust_level = "trusted"\n');
  const l = await client.call('ai.config');
  assert.deepEqual(l.tools.map((t) => t.tool), ['claude', 'codex', 'opencode']);
  assert.equal(l.tools[0].options[0].key, 'idleCompaction');
  assert.equal(l.tools[0].options[0].value, null, 'sin la clave: valor por defecto');
  // claude: escribe la clave y conserva las demás; null la quita
  await client.call('ai.setConfig', { tool: 'claude', key: 'idleCompaction', value: false });
  assert.equal(JSON.parse(fs.readFileSync(claudeFile, 'utf8')).idleCompaction, false);
  assert.equal(JSON.parse(fs.readFileSync(claudeFile, 'utf8')).theme, 'dark');
  await client.call('ai.setConfig', { tool: 'claude', key: 'idleCompaction', value: null });
  assert.ok(!('idleCompaction' in JSON.parse(fs.readFileSync(claudeFile, 'utf8'))));
  // codex: clave de primer nivel antes de la primera [tabla]; se reemplaza y se quita
  await client.call('ai.setConfig', { tool: 'codex', key: 'model_post_turn_compact_threshold_percent', value: 95 });
  let toml = fs.readFileSync(codexFile, 'utf8');
  assert.ok(toml.indexOf('model_post_turn_compact_threshold_percent = 95') < toml.indexOf('[projects'), toml);
  assert.match(toml, /^# mi config\nmodel = "gpt"/);
  await client.call('ai.setConfig', { tool: 'codex', key: 'model_post_turn_compact_threshold_percent', value: 90 });
  toml = fs.readFileSync(codexFile, 'utf8');
  assert.equal(toml.match(/model_post_turn_compact_threshold_percent/g).length, 1);
  assert.equal((await client.call('ai.config')).tools[1].options[0].value, 90);
  await assert.rejects(client.call('ai.setConfig', { tool: 'codex', key: 'model_post_turn_compact_threshold_percent', value: 150 }), /entre 0 y 100/);
  await client.call('ai.setConfig', { tool: 'codex', key: 'model_post_turn_compact_threshold_percent', value: '' });
  assert.ok(!fs.readFileSync(codexFile, 'utf8').includes('model_post_turn'));
  assert.match(fs.readFileSync(codexFile, 'utf8'), /trust_level = "trusted"/);
  // opencode: clave anidada; se crea el archivo; con comentarios no se reescribe
  await client.call('ai.setConfig', { tool: 'opencode', key: 'compaction.auto', value: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(ocFile, 'utf8')), { compaction: { auto: false } });
  await client.call('ai.setConfig', { tool: 'opencode', key: 'compaction.auto', value: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(ocFile, 'utf8')), {}, 'el objeto vacío también se quita');
  const jsonc = path.join(root, '.config', 'opencode', 'opencode.jsonc');
  fs.writeFileSync(jsonc, '{\n  // mío\n  "theme": "x",\n}\n');
  const oc = (await client.call('ai.config')).tools[2];
  assert.equal(oc.file, jsonc);
  assert.equal(oc.readOnly, true);
  await assert.rejects(client.call('ai.setConfig', { tool: 'opencode', key: 'compaction.auto', value: false }), /comentarios/);
  assert.match(fs.readFileSync(jsonc, 'utf8'), /\/\/ mío/);
  fs.rmSync(jsonc);
  // fuera de la lista: no
  await assert.rejects(client.call('ai.setConfig', { tool: 'claude', key: 'permissions', value: true }), /no permitida/);
  await assert.rejects(client.call('ai.setConfig', { tool: 'claude', key: 'idleCompaction', value: 'no' }), /true o false/);
  fs.writeFileSync(claudeFile, JSON.stringify(before));
});

test('gitacc.*: cuentas de git de claude desde ~/.ssh/config; carpeta → sección → Ajustes → personal; solo en sesiones de claude', async () => {
  const ga = require('../bridge/gitaccounts');
  // parseo: solo alias simples; Match corta el bloque
  const parsed = ga.parseSshConfig('Host a b*\n  HostName github.com\n  IdentityFile ~/.ssh/k\nMatch all\n  IdentityFile /x\n', '/h');
  assert.deepEqual(parsed, [{ alias: 'a', hostname: 'github.com', identityFile: '/h/.ssh/k' }]);
  // resolve
  const st = { projects: [{ id: 'p1' }, { id: 'p2', gitAccount: 'cuenta-carpeta' }, { id: 'p3' }], sections: [{ id: 'all' }, { id: 's1', projects: ['p1', 'p2'], gitAccount: 'cuenta-sec' }, { id: 's2', projects: ['p1'], gitAccount: 'cuenta-sec2' }], ui: { section: 's2' }, settings: { claude: { gitAccount: 'cuenta-ajustes' } } };
  assert.deepEqual(ga.resolve(st, 'p2'), { account: 'cuenta-carpeta', from: 'carpeta' });
  assert.deepEqual(ga.resolve(st, 'p1'), { account: 'cuenta-sec2', from: 'seccion', section: 's2' }, 'la sección activa primero');
  assert.deepEqual(ga.resolve(st, 'p3'), { account: 'cuenta-ajustes', from: 'ajustes' });
  assert.deepEqual(ga.resolve({ ...st, modules: { off: ['left.sections'] } }, 'p1'), { account: 'cuenta-ajustes', from: 'ajustes' }, 'secciones apagadas');
  assert.deepEqual(ga.resolve({}, 'p3'), { account: 'personal', from: 'personal' });

  const sshDir = path.join(root, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true });
  fs.writeFileSync(path.join(sshDir, 'id_agente'), 'llave-falsa', { mode: 0o600 });
  fs.writeFileSync(path.join(sshDir, 'config'), "Host github-agente\n  HostName github.com\n  IdentityFile ~/.ssh/id_agente\nHost servidor\n  HostName 10.0.0.1\n  IdentityFile ~/.ssh/otra\nHost sin-llave\n  HostName gitlab.com\n");
  let l = await client.call('gitacc.list');
  assert.deepEqual(l.accounts.map((a) => a.id), ['personal', 'github-agente'], 'solo hosts de git con llave');
  assert.equal(l.accounts[1].key, '~/.ssh/id_agente');
  assert.equal(l.accounts[1].keyExists, true);
  await client.call('gitacc.save', { id: 'github-agente', name: 'Agente', email: 'agente@ejemplo.com' });
  await assert.rejects(client.call('gitacc.save', { id: 'github-agente', email: 'no es email' }), /Email inválido/);
  await assert.rejects(client.call('gitacc.save', { id: 'servidor', name: 'x' }), /No hay una cuenta/);
  await assert.rejects(client.call('gitacc.save', { id: 'personal', name: 'x' }), /global/);
  l = await client.call('gitacc.list');
  assert.equal(l.accounts[1].email, 'agente@ejemplo.com');
  assert.equal((await client.call('gitacc.check', { id: 'github-agente' })).ok, false, 'el ssh falso no responde «Hi …!»');

  // sesión de claude con la cuenta: entorno con su llave, https → ssh y autor; meta.git dice cuál y de dónde
  const s = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', 'echo "A=$FRAP_GIT_ACCOUNT|$GIT_AUTHOR_EMAIL|$GIT_SSH_COMMAND|$GIT_CONFIG_KEY_0=$GIT_CONFIG_VALUE_0|N=$GIT_CONFIG_COUNT"'], meta: { kind: 'claude' }, git: { account: 'github-agente', from: 'carpeta' } });
  const out = await client.waitOutput(s.sid, /N=2/);
  assert.match(out, /A=github-agente\|agente@ejemplo\.com\|ssh -o IdentitiesOnly=yes -o IdentityFile='[^']*id_agente'\|url\.git@github\.com:\.insteadOf=https:\/\/github\.com\/\|N=2/);
  assert.deepEqual(s.meta.git, { account: 'github-agente', from: 'carpeta' });
  // otras sesiones: nada; claude sin `git` y sin estado: personal
  const sh = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', 'echo "B=[$FRAP_GIT_ACCOUNT]"'], meta: { kind: 'shell' }, git: { account: 'github-agente' } });
  assert.match(await client.waitOutput(sh.sid, /B=\[/), /B=\[\]/);
  assert.equal(sh.meta.git, undefined);
  const cl = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', 'echo "C=[$FRAP_GIT_ACCOUNT]"'], meta: { kind: 'claude' } });
  assert.match(await client.waitOutput(cl.sid, /C=\[/), /C=\[\]/);
  assert.deepEqual(cl.meta.git, { account: 'personal', from: 'personal' });
  // cuenta que ya no existe: no abre (no usa la personal sin avisar)
  await assert.rejects(client.call('session.create', { cwd: root, cmd: ['true'], meta: { kind: 'claude' }, git: { account: 'borrada' } }), /No hay una cuenta/);
  for (const x of [s, sh, cl]) await client.call('session.kill', { sid: x.sid }).catch(() => {});
  fs.rmSync(sshDir, { recursive: true, force: true });
});

test('todos.*: pendientes en local/pendientes, orden por dependencias y prioridad, vinculados a la sesión (frap-todo add)', async () => {
  const { execFile } = require('child_process');
  const a = await client.call('todos.save', { todo: { title: 'Revisar logs', priority: 'media' } });
  const b = await client.call('todos.save', { todo: { title: 'Corregir cálculo', priority: 'alta', icon: '🔧' } });
  const c = await client.call('todos.save', { todo: { title: 'Desplegar fix', priority: 'urgente', depends: [b.id] } });
  const d = await client.call('todos.save', { todo: { title: 'Avisar al jefe', priority: 'baja', depends: [c.id] } });
  await assert.rejects(client.call('todos.save', { todo: { title: '  ' } }), /obligatorio/);
  await assert.rejects(client.call('todos.save', { todo: { title: 'x', priority: 'rarísima' } }), /Prioridad inválida/);
  await assert.rejects(client.call('todos.save', { todo: { title: 'x', depends: [999] } }), /No existe el pendiente #999/);
  await assert.rejects(client.call('todos.save', { todo: { id: b.id, depends: [d.id] } }), /ciclo/);
  let l = (await client.call('todos.list')).todos;
  assert.deepEqual(l.map((t) => t.title), ['Corregir cálculo', 'Desplegar fix', 'Revisar logs', 'Avisar al jefe'], 'lo que espera va después de aquello de lo que depende; si no, por prioridad');
  assert.deepEqual(l.find((t) => t.id === c.id).blockedBy, [b.id]);
  await client.call('todos.save', { todo: { id: b.id, estado: 'hecho' } });
  l = (await client.call('todos.list')).todos;
  assert.deepEqual(l.map((t) => t.title), ['Desplegar fix', 'Revisar logs', 'Avisar al jefe', 'Corregir cálculo'], 'hecho: al final y ya no bloquea');
  assert.deepEqual(l[0].blockedBy, []);
  await assert.rejects(client.call('todos.save', { todo: { id: a.id, estado: 'volando' } }), /Estado inválido/);
  // borrar quita la dependencia de los demás
  await client.call('todos.delete', { id: c.id });
  assert.deepEqual((await client.call('todos.list')).todos.find((t) => t.id === d.id).depends, []);
  assert.ok(fs.existsSync(path.join(root, 'local', 'pendientes', 'pendientes.json')));

  // la IA crea pendientes desde su sesión: quedan vinculados (sid, proyecto, carpeta, conversación)
  const cli = path.join(__dirname, '..', 'bridge', 'frap-todo.js');
  const s = await client.call('session.create', { cwd: root, cmd: [process.execPath, cli, 'add', 'Probar en QA', '--prioridad', 'alta', '--depende', String(d.id), '--desc', 'con el pedido 547'], meta: { kind: 'claude', projectId: 'p1', title: 'sesión jefe', icon: '@shopify', person: 'juan', agent: { tool: 'claude', session: '11111111-1111-4111-8111-111111111111' } } });
  await client.waitOutput(s.sid, /Creado #\d+/);
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000).catch(() => {});
  const made = (await client.call('todos.list')).todos.find((t) => t.title === 'Probar en QA');
  assert.equal(made.priority, 'high');
  assert.deepEqual(made.depends, [d.id]);
  assert.equal(made.session.sid, s.sid);
  assert.equal(made.session.projectId, 'p1');
  assert.equal(made.session.title, 'sesión jefe');
  assert.equal(made.session.agent.session, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual([made.session.icon, made.session.person], ['@shopify', 'juan'], 'guarda el ícono y la persona de la sesión');
  const out = await new Promise((resolve) => execFile(process.execPath, [cli, 'list'], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout) => resolve(stdout)));
  assert.match(out, /#\d+\s+🔵 Avisar al jefe/);
  assert.match(out, /Probar en QA\s+\[pendiente · espera a #\d+\]/);

  // importar (Exportar/Importar): no duplica (mismo nombre y descripción) y traduce las dependencias
  let ti = await client.call('todos.import', { todos: [
    { id: 7, title: 'revisar  logs', priority: 'medium' },
    { id: 8, title: 'Migrar BD', descripcion: 'de otro equipo', priority: 'high', estado: 'en curso' },
    { id: 9, title: 'Probar migración', depends: [8, 7] },
  ] });
  assert.deepEqual(ti, { added: 2, same: 1 });
  ti = await client.call('todos.import', { todos: [{ id: 8, title: 'Migrar BD', descripcion: 'de otro equipo' }] });
  assert.deepEqual(ti, { added: 0, same: 1 }, 'importar dos veces no duplica');
  const tl = (await client.call('todos.list')).todos;
  const mig = tl.find((t) => t.title === 'Migrar BD');
  assert.equal(mig.estado, 'en curso');
  assert.deepEqual(tl.find((t) => t.title === 'Probar migración').depends.sort(), [mig.id, a.id].sort(), 'dependencias con los ids de aquí');
  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-pendientes', 'SKILL.md');
  assert.equal((await client.call('todos.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-todo\.js add/);
  await client.call('todos.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
});

test('proyectos.*: título, ícono, carpeta, repos, personas y sesiones; la IA asigna su sesión y personas con frap-proyecto', async () => {
  const ana = await client.call('team.save', { person: { name: 'Ana Proyecto', role: 'Desarrollador', descripcion: 'privada' } });
  const p1 = await client.call('proyectos.save', { proyecto: { title: 'Tienda Norte', icon: '🛍️', descripcion: 'E-commerce del cliente norte', carpetas: ['~/Work/norte/', '~/Work/norte/', '/srv/norte'], repos: ['git@github.com:x/norte.git', { url: 'git@github.com:x/norte.git', nota: 'repetido' }, { url: 'git@github.com:x/api.git', nota: 'API' }] } });
  assert.equal(p1.id, 'tienda-norte');
  assert.equal(p1.carpetas.length, 2, 'sin carpetas repetidas');
  assert.ok(p1.carpetas[0].startsWith('/') && p1.carpetas[0].endsWith('/Work/norte') && !p1.carpetas[0].includes('~'), '~ se expande y se quita la / final');
  assert.equal(p1.carpetas[1], '/srv/norte');
  assert.equal(p1.carpeta, undefined, 'ya no hay una sola carpeta');
  // compatibilidad: `carpeta` (texto) sigue entrando como lista de una
  assert.deepEqual((await client.call('proyectos.save', { proyecto: { title: 'Viejo', carpeta: '/srv/viejo/' } })).carpetas, ['/srv/viejo']);
  await client.call('proyectos.delete', { id: 'viejo' });
  // servidores SSH por entorno: deben existir en FRAP; el tipo se normaliza; sin repetir (servidor + tipo)
  const srv = await client.call('ssh.save', { host: { name: 'Servidor QA Norte', host: '10.0.0.5', user: 'dev' } });
  const conSrv = await client.call('proyectos.save', { proyecto: { id: p1.id, servidores: [{ ssh: srv.id, tipo: 'QA', nota: 'rama qa' }, { ssh: srv.id, tipo: 'qa' }, { ssh: srv.id, tipo: 'Producción' }] } });
  assert.deepEqual(conSrv.servidores.map((x) => [x.ssh, x.tipo, x.name]), [[srv.id, 'qa', 'Servidor QA Norte'], [srv.id, 'produccion', 'Servidor QA Norte']]);
  await assert.rejects(client.call('proyectos.save', { proyecto: { id: p1.id, servidores: [{ ssh: 'fantasma', tipo: 'qa' }] } }), /No existe el servidor SSH/);
  await assert.rejects(client.call('proyectos.save', { proyecto: { id: p1.id, servidores: [{ ssh: srv.id, tipo: 'cielo' }] } }), /Tipo de servidor inválido/);
  assert.equal((await client.call('proyectos.save', { proyecto: { id: p1.id, descripcion: 'otra' } })).servidores.length, 2, 'editar otra cosa no toca los servidores');
  assert.deepEqual(p1.repos.map((r) => r.url), ['git@github.com:x/norte.git', 'git@github.com:x/api.git'], 'sin repositorios repetidos');
  const p2 = await client.call('proyectos.save', { proyecto: { title: 'Tienda Sur' } });
  await assert.rejects(client.call('proyectos.save', { proyecto: { title: '  ' } }), /obligatorio/);
  await assert.rejects(client.call('proyectos.save', { proyecto: { title: 'Fantasma', people: ['nadie'] } }), /No existe la persona/);
  await assert.rejects(client.call('proyectos.save', { proyecto: { id: 'no-existe', title: 'x' } }), /No existe el proyecto/);

  // la IA, desde su sesión: asigna la sesión y a una persona, agrega un repo y lee su contexto
  const cli = path.join(__dirname, '..', 'bridge', 'frap-proyecto.js');
  const env = { ...process.env, FRAP_LOCAL: path.join(root, 'local'), FRAP_HOME: path.join(root, 'cfg') };
  const run = (...args) => new Promise((resolve) => require('child_process').execFile(process.execPath, [cli, ...args], { env }, (err, so, se) => resolve({ code: err ? 1 : 0, out: so, err: se })));
  assert.match((await run('show', 'tienda')).err, /No hay un proyecto «tienda»/, 'un texto parcial que cabe en dos títulos no se adivina');
  const script = '"$0" "$1" asignar "Tienda Sur" && "$0" "$1" asignar "Tienda Norte" ; "$0" "$1" persona "Tienda Norte" Ana && "$0" "$1" repo "Tienda Norte" git@github.com:x/web.git --nota Web && "$0" "$1" persona "Tienda Norte" Nadie ; "$0" "$1" contexto';
  let r = await run('carpeta', 'Tienda Norte', '/srv/norte-api');
  assert.match(r.out, /Carpeta agregada .*\(3 en total\)/);
  r = await run('carpeta', 'Tienda Norte', '/srv/norte-api', '--quitar');
  assert.match(r.out, /quitada .*\(2 en total\)/);
  r = await run('servidor', 'Tienda Norte', 'Servidor QA Norte', '--tipo', 'pruebas', '--nota', 'rama develop');
  assert.match(r.out, /Servidor QA Norte \(Pruebas\) asignado a/);
  assert.match((await run('servidor', 'Tienda Norte', 'Servidor QA Norte')).err, /Falta --tipo/);
  assert.match((await run('servidor', 'Tienda Norte', 'No Existe', '--tipo', 'qa')).err, /No hay un servidor SSH «No Existe»/);
  r = await run('show', 'Tienda Norte');
  assert.match(r.out, /Carpetas:\n  - .*\/Work\/norte\n  - \/srv\/norte/);
  assert.match(r.out, /Servidores SSH:\n  - Servidor QA Norte \[QA\] — rama qa\n  - Servidor QA Norte \[Producción\]\n  - Servidor QA Norte \[Pruebas\] — rama develop/);
  r = await run('servidor', 'Tienda Norte', 'Servidor QA Norte', '--tipo', 'pruebas', '--quitar');
  assert.match(r.out, /quitado de/);
  const s = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', script, process.execPath, cli], meta: { kind: 'claude', title: 'sesión norte', icon: '🛍️' } });
  const out = await client.waitOutput(s.sid, /Sesiones de IA:\s*\n\s*- /);
  assert.match(out, /asignada al proyecto 🛍️ Tienda Norte/);
  assert.match(out, /ya no está en «Tienda Sur»/, 'una sesión pertenece a un solo proyecto');
  assert.match(out, /Ana Proyecto asignada a/);
  assert.match(out, /agregado a .*\(3 en total\)/);
  assert.match(out, /No hay nadie llamado «Nadie»/);
  assert.match(out, /Proyecto asignado a esta sesión:/);
  assert.match(out, /Ana Proyecto — Desarrollador/, 'el contexto trae las personas con su rol');
  assert.ok(!out.includes('privada'), 'la descripción privada de la persona no sale en el contexto');
  const l = (await client.call('proyectos.list')).proyectos;
  const norte = l.find((x) => x.id === 'tienda-norte');
  assert.deepEqual(norte.people, [ana.id]);
  assert.equal(norte.sessions[0].sid, s.sid);
  assert.equal(norte.sessions[0].title, 'sesión norte');
  assert.deepEqual(l.find((x) => x.id === p2.id).sessions, []);
  // borrar a la persona del equipo la quita de los proyectos
  await client.call('team.delete', { id: ana.id });
  assert.deepEqual((await client.call('proyectos.list')).proyectos.find((x) => x.id === 'tienda-norte').people, []);
  // importar: mismo id se reemplaza; personas desconocidas se descartan
  const im = await client.call('proyectos.import', { proyectos: [{ id: 'tienda-sur', title: 'Tienda Sur v2', people: ['nadie'], repos: ['a'] }, { title: 'Otro' }] });
  assert.deepEqual(im, { added: 1, replaced: 1 });
  assert.equal((await client.call('proyectos.list')).proyectos.find((x) => x.id === 'tienda-sur').title, 'Tienda Sur v2');
  assert.ok(fs.existsSync(path.join(root, 'local', 'proyectos', 'proyectos.json')));
  await client.call('ssh.delete', { id: srv.id }); // el test de SSH espera empezar sin servidores
  await client.call('proyectos.delete', { id: 'tienda-norte' });
  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-proyectos', 'SKILL.md');
  assert.equal((await client.call('proyectos.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-proyecto\.js contexto/);
  await client.call('proyectos.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
  await client.call('session.kill', { sid: s.sid }).catch(() => {});
});

test('conexiones.*: modelo interno de Proyectos: proyecto → proyecto o issue, con título y descripción; frap-proyecto conectar', async () => {
  const front = await client.call('proyectos.save', { proyecto: { title: 'Front Web' } });
  const api = await client.call('proyectos.save', { proyecto: { title: 'API Auth' } });
  const c1 = await client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'proyecto', id: api.id }, title: 'Integración', descripcion: 'el front consume /auth' } });
  assert.equal(c1.id, 1 + Math.max(0, ...(await client.call('conexiones.list')).conexiones.filter((c) => c !== c1 && c.id !== c1.id).map((c) => c.id)));
  const c2 = await client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'issue', id: 'ave-303' }, title: 'Origen' } });
  assert.deepEqual(c2.to, { type: 'issue', id: 'AVE-303' }, 'el id de la issue se normaliza');
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'proyecto', id: front.id }, title: 'x' } }), /consigo mismo/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'proyecto', id: 'nadie' }, title: 'x' } }), /No existe el proyecto destino/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: 'nadie', to: { type: 'issue', id: 'AVE-1' }, title: 'x' } }), /No existe el proyecto origen/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'issue', id: 'rara' }, title: 'x' } }), /Identificador de issue inválido/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'cosa', id: 'x' }, title: 'x' } }), /Tipo de destino inválido/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'proyecto', id: api.id }, title: ' ' } }), /obligatorio/);
  await assert.rejects(client.call('conexiones.save', { conexion: { from: front.id, to: { type: 'proyecto', id: api.id }, title: 'integración' } }), /Ya existe esa conexión/);
  const edited = await client.call('conexiones.save', { conexion: { id: c1.id, descripcion: 'consume /auth y /refresh' } });
  assert.equal(edited.descripcion, 'consume /auth y /refresh');
  assert.equal(edited.title, 'Integración', 'editar solo cambia lo que se envía');

  // la IA: conectar / conexiones / contexto / desconectar
  const cli = path.join(__dirname, '..', 'bridge', 'frap-proyecto.js');
  const env = { ...process.env, FRAP_LOCAL: path.join(root, 'local') };
  const run = (...args) => new Promise((resolve) => require('child_process').execFile(process.execPath, [cli, ...args], { env }, (err, so, se) => resolve({ code: err ? 1 : 0, out: so, err: se })));
  let r = await run('conectar', 'Front Web', 'API Auth', '--titulo', 'Depende de', '--desc', 'login');
  assert.match(r.out, /Conexión creada: #\d+ Front Web → API Auth · «Depende de» — login/);
  r = await run('conectar', 'Front Web', 'ave-777', '--titulo', 'Seguimiento');
  assert.match(r.out, /→ issue AVE-777/);
  r = await run('conectar', 'API Auth', 'rara cosa');
  assert.match(r.err, /no es un proyecto ni una issue/);
  r = await run('conexiones', 'API Auth');
  assert.match(r.out, /← Front Web · «Integración»/, 'desde el destino se ve con flecha de entrada');
  r = await run('show', 'Front Web');
  assert.match(r.out, /Conexiones:\n.*→ API Auth · «Integración»/);
  assert.match(r.out, /→ issue AVE-303/);
  const made = (await client.call('conexiones.list')).conexiones.find((c) => c.title === 'Seguimiento');
  r = await run('desconectar', String(made.id));
  assert.match(r.out, /borrada/);
  assert.ok(!(await client.call('conexiones.list')).conexiones.some((c) => c.id === made.id));
  await assert.rejects(client.call('conexiones.delete', { id: 9999 }), /No existe la conexión/);

  // borrar un proyecto borra sus conexiones (como origen y como destino)
  await client.call('proyectos.delete', { id: api.id });
  const left = (await client.call('conexiones.list')).conexiones;
  assert.ok(!left.some((c) => c.to.id === api.id || c.from === api.id));
  assert.ok(left.some((c) => c.to.id === 'AVE-303'), 'las demás siguen');
  assert.ok(fs.existsSync(path.join(root, 'local', 'proyectos', 'conexiones.json')));
});

test('remote.*: puerta para el celular (QR): clave por encendido, Origin, dispositivos, bloqueos, lista blanca y apagado automático', async () => {
  const http = require('http');
  let st = await client.call('remote.status');
  assert.equal(st.on, false);
  st = await client.call('remote.start', { mode: 'local', autoOff: { on: false, minutes: 5 } });
  assert.equal(st.on, true);
  const m = st.url.match(/^http:\/\/127\.0\.0\.1:(\d+)\/m#k=([\w-]{20,})$/);
  assert.ok(m, st.url);
  const [, rport, key] = m;
  const get = (p) => new Promise((resolve) => http.get({ host: '127.0.0.1', port: rport, path: p }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => resolve({ status: r.statusCode, body: b, headers: r.headers })); }));
  let r = await get('/m');
  assert.equal(r.status, 200);
  assert.match(r.body, /<html/i);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal((await get('/vendor/xterm.js')).status, 200);
  const mf = await get('/manifest.webmanifest');
  assert.deepEqual([mf.status, JSON.parse(mf.body).display, JSON.parse(mf.body).start_url], [200, 'fullscreen', '/m']);
  assert.equal((await get('/icon.svg')).status, 200);
  assert.equal((await get('/../bridge/frap-bridge.js')).status, 404);
  // WebSocket: solo desde la propia página (mismo Origin) y con la clave
  await assert.rejects(ws.connect(Number(rport), '/ws', {}), /403/);
  await assert.rejects(ws.connect(Number(rport), '/ws', { Origin: 'http://evil.com' }), /403/);
  const phone = async (dev, k = key) => {
    const c = await ws.connect(Number(rport), '/ws', { Origin: `http://127.0.0.1:${rport}` });
    const evs = [];
    let seq = 0; const pend = new Map();
    c.on('message', (raw) => { const x = JSON.parse(raw); if (x.re != null && pend.has(x.re)) { const p = pend.get(x.re); pend.delete(x.re); x.ok ? p.resolve(x.data) : p.reject(new Error(x.error)); } else evs.push(x); });
    c.send(JSON.stringify({ op: 'hello', key: k, device: { id: dev, label: 'Android · Chrome' } }));
    const wait = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const e = evs.find(fn); if (e) return e; await new Promise((res) => setTimeout(res, 30)); } throw new Error('timeout'); };
    return { c, evs, wait, call: (op, args) => new Promise((resolve, reject) => { const id = ++seq; pend.set(id, { resolve, reject }); c.send(JSON.stringify({ id, op, args })); }) };
  };
  const bad = await phone('dispositivo-0001', 'clave-incorrecta-0000000000');
  assert.match((await bad.wait((e) => e.ev === 'bye')).reason, /QR ya no sirve/);
  // no entra directo: espera a que el administrador lo apruebe
  const askEv = client.waitFor((e) => e.ev === 'remote' && e.request && e.request.id === 'dispositivo-0001', 4000);
  const p1 = await phone('dispositivo-0001');
  assert.match((await p1.wait((e) => e.ev === 'pending')).reason, /administrador tiene que aprobar/);
  const ask = (await askEv).request;
  assert.deepEqual([ask.label, ask.ip], ['Android · Chrome', '127.0.0.1']);
  await assert.rejects(p1.call('state', {}), /apruebe tu conexión/);
  await assert.rejects(p1.call('upload', { data: 'iVBORw0KGgo=' }), /apruebe tu conexión/);
  st = await client.call('remote.status');
  assert.deepEqual([st.connected.length, st.pending.map((x) => x.id)], [0, ['dispositivo-0001']]);
  st = await client.call('remote.approve', { id: 'dispositivo-0001' });
  await p1.wait((e) => e.ev === 'hello');
  assert.deepEqual(st.connected.map((x) => [x.id, x.label]), [['dispositivo-0001', 'Android · Chrome']]);
  await assert.rejects(client.call('remote.approve', { id: 'dispositivo-0001' }), /ya no está esperando/);
  // aprobado en este encendido: si se reconecta (recarga, red) entra sin preguntar
  const p1b = await phone('dispositivo-0001');
  await p1b.wait((e) => e.ev === 'hello');
  // lista blanca: solo sesiones de IA; nada de fs, ni crear/cerrar
  const shell = await client.call('session.create', { cwd: root, meta: { kind: 'shell', projectId: 'p1', title: 'shell' } });
  const ai = await client.call('session.create', { cwd: root, cmd: ['/bin/sh'], meta: { kind: 'claude', projectId: 'p1', title: 'IA remota', agent: { tool: 'claude', session: '11111111-1111-4111-8111-111111111111' } } });
  try {
    const state = await p1b.call('state', {});
    assert.ok(state.sessions.some((x) => x.sid === ai.sid && x.agent && x.title === 'IA remota'));
    await assert.rejects(p1b.call('input', { sid: shell.sid, data: 'ls\r' }), /solo se usan las sesiones de IA/);
    for (const op of ['fs.read', 'session.create', 'session.kill', 'remote.stop', 'git.run']) await assert.rejects(p1b.call(op, {}), /no permitida/);
    // mira la sesión: recibe su salida en vivo; lo que escribe llega a la terminal
    const w = await p1b.call('watch', { sid: ai.sid });
    assert.equal(typeof w.buffer, 'string');
    // si la terminal cambia de tamaño, el celular lo sabe (lee los menús con el mismo tamaño)
    await client.call('session.resize', { sid: ai.sid, cols: 111, rows: 33 });
    assert.deepEqual(await p1b.wait((e) => e.ev === 'size' && e.sid === ai.sid).then((e) => [e.cols, e.rows]), [111, 33]);
    assert.deepEqual(await p1b.call('watch', { sid: ai.sid }).then((x) => [x.cols, x.rows]), [111, 33]);
    await p1b.call('input', { sid: ai.sid, data: 'echo DESDE-EL-CEL\r' });
    await p1b.wait((e) => e.ev === 'out' && e.sid === ai.sid && /DESDE-EL-CEL/.test(e.d));
    await client.waitOutput(ai.sid, /DESDE-EL-CEL/);
    assert.equal((await p1b.call('transcript', { sid: ai.sid })).file, null);
    // la sesión termina (hook → FRAP_NOTIFY): el celular recibe el aviso con su nombre; al abrirla queda visto
    await p1b.call('input', { sid: ai.sid, data: 'echo done >> "$FRAP_NOTIFY"\r' });
    const nt = await p1b.wait((e) => e.ev === 'notice' && e.sid === ai.sid && e.notice && e.notice.kind === 'done');
    assert.equal(nt.title, 'IA remota');
    assert.equal((await p1b.call('state', {})).sessions.find((x) => x.sid === ai.sid).notice.kind, 'done');
    await p1b.call('seen', { sid: ai.sid });
    await p1b.wait((e) => e.ev === 'notice' && e.sid === ai.sid && e.notice === null);
    await assert.rejects(p1b.call('seen', { sid: shell.sid }), /solo se usan las sesiones de IA/);
    // imágenes desde el celular: solo imágenes de verdad, hasta 8 MB, guardadas en FRAP_HOME/remote-uploads (0600)
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const up = await p1b.call('upload', { name: 'captura error.png', data: png });
    assert.match(up.path, /remote-uploads\/\d{4}-\d{2}-\d{2}\/\d{6}-[0-9a-f]{6}-captura-error\.png$/);
    assert.equal(fs.statSync(up.path).mode & 0o777, 0o600);
    assert.deepEqual(fs.readFileSync(up.path), Buffer.from(png, 'base64'));
    await assert.rejects(p1b.call('upload', { name: 'x.sh', data: Buffer.from('#!/bin/sh\nrm -rf /').toString('base64') }), /Solo se pueden enviar imágenes/);
    await assert.rejects(p1b.call('upload', { name: 'x', data: '' }), /vacía/);
    await assert.rejects(p1b.call('upload', { name: 'x', data: 'A'.repeat(Math.floor(11.5 * 1024 * 1024)) }), /8 MB/);
    // ajustes del móvil: por defecto mantener la pantalla encendida; la laptop y el celular los cambian (solo esos)
    assert.deepEqual((await client.call('remote.status')).mobile, { keepAwake: true, sound: true, alerts: true, fullscreen: false });
    assert.deepEqual(await p1b.call('mobileGet', {}), { keepAwake: true, sound: true, alerts: true, fullscreen: false });
    await client.call('remote.mobile', { keepAwake: false });
    assert.deepEqual((await p1b.wait((e) => e.ev === 'mobile' && e.mobile.keepAwake === false)).mobile, { keepAwake: false, sound: true, alerts: true, fullscreen: false });
    assert.deepEqual(await p1b.call('mobileSet', { keepAwake: true, sound: false, autoOff: { on: false }, mode: 'remote' }), { keepAwake: true, sound: false, alerts: true, fullscreen: false });
    st = await client.call('remote.status');
    assert.deepEqual([st.mobile, st.autoOff.on, st.mode], [{ keepAwake: true, sound: false, alerts: true, fullscreen: false }, false, 'local'], 'el celular solo cambia los ajustes de Móvil');
    // crear sesiones de IA desde el celular: solo agentes encendidos, en una carpeta que exista, con el lanzador de la laptop
    const stFile = path.join(root, 'cfg', 'state.json');
    const stPrev = fs.existsSync(stFile) ? fs.readFileSync(stFile) : null;
    fs.writeFileSync(stFile, JSON.stringify({ savedAt: Date.now(), projects: [{ id: 'pdocs', name: 'documentos', folders: [root] }], modules: { off: ['center.opencode'] }, settings: { launchers: { claude: { cmd: 'echo LANZADO-$((40+2))', addDir: '' } } } }));
    let made = null;
    try {
      const stp = await p1b.call('state', {});
      assert.deepEqual(stp.agents, ['claude', 'codex'], 'solo los agentes con su módulo encendido');
      assert.ok(stp.projects.some((x) => x.id === 'pdocs'), 'la carpeta sale aunque no tenga sesiones');
      await assert.rejects(p1b.call('create', { projectId: 'pdocs', kind: 'opencode' }), /No se puede crear/);
      await assert.rejects(p1b.call('create', { projectId: 'pdocs', kind: 'shell' }), /No se puede crear/);
      await assert.rejects(p1b.call('create', { projectId: 'no-existe', kind: 'claude' }), /ya no existe/);
      made = await p1b.call('create', { projectId: 'pdocs', kind: 'claude' });
      await client.waitOutput(made.sid, /LANZADO-42/);
      const mi = (await client.call('sessions.list')).find((x) => x.sid === made.sid);
      assert.deepEqual([mi.meta.origin, mi.meta.icon, mi.meta.kind, mi.meta.projectId, mi.meta.device], ['remote', '📱', 'claude', 'pdocs', 'dispositivo-0001']);
      assert.equal((await p1b.call('state', {})).sessions.find((x) => x.sid === made.sid).fromPhone, true);
      // cerrar: solo las creadas desde el celular
      await assert.rejects(p1b.call('close', { sid: ai.sid }), /solo se cierran las sesiones creadas desde el celular/);
      await p1b.call('close', { sid: made.sid });
      await client.waitFor((e) => e.ev === 'exit' && e.sid === made.sid, 8000);
      made = null;
    } finally {
      if (made) await client.call('session.kill', { sid: made.sid }).catch(() => {});
      if (stPrev) fs.writeFileSync(stFile, stPrev); else fs.rmSync(stFile, { force: true });
    }
    // alertas del módulo Alertas: la laptop las dispara, el celular las ve; lo que hace el celular vuelve a la laptop
    assert.deepEqual(await client.call('remote.alert', { alert: { id: 'agua', icon: '💧', title: 'Toma agua', mode: 'modal', when: 'cada 1 h' } }), { sent: 1 });
    const al = (await p1b.wait((e) => e.ev === 'alert' && e.alert.id === 'agua')).alert;
    assert.deepEqual([al.title, al.mode, al.snooze, al.when], ['Toma agua', 'modal', true, 'cada 1 h']);
    const back = client.waitFor((e) => e.ev === 'remote-alert' && e.id === 'agua', 3000);
    await p1b.call('alertAct', { id: 'agua', action: 'snooze', minutes: 5 });
    assert.deepEqual(await back.then((e) => [e.action, e.minutes]), ['snooze', 5]);
    await client.call('remote.alertDone', { id: 'agua' });
    await p1b.wait((e) => e.ev === 'alertDone' && e.id === 'agua');
    await client.call('remote.mobile', { alerts: false });
    assert.deepEqual(await client.call('remote.alert', { alert: { id: 'x', title: 'No llega' } }), { sent: 0 }, 'con «Mostrar las alertas» apagado no se envían');
    await client.call('remote.mobile', { alerts: true, fullscreen: false });
    // sacar: sale ahora, pero puede volver con el mismo QR
    await client.call('remote.kick', { id: 'dispositivo-0001' });
    assert.match((await p1b.wait((e) => e.ev === 'bye')).reason, /te desconectó/);
    const p2 = await phone('dispositivo-0001');
    await p2.wait((e) => e.ev === 'hello'); // sacarlo no le quita la aprobación: entra directo
    assert.deepEqual((await client.call('remote.status')).approved.map((b) => [b.id, b.online]), [['dispositivo-0001', true]]);
    // quitarle la aprobación: sale y la próxima vez tiene que pedirla
    await client.call('remote.revoke', { id: 'dispositivo-0001' });
    assert.match((await p2.wait((e) => e.ev === 'bye')).reason, /quitó la aprobación/);
    const p2b = await phone('dispositivo-0001');
    await p2b.wait((e) => e.ev === 'pending');
    await client.call('remote.approve', { id: 'dispositivo-0001' });
    await p2b.wait((e) => e.ev === 'hello');
    // bloquear: para siempre (también con un QR nuevo) hasta desbloquearlo
    await client.call('remote.rename', { id: 'dispositivo-0001', name: 'Mi celular' });
    st = await client.call('remote.block', { id: 'dispositivo-0001' });
    assert.match((await p2b.wait((e) => e.ev === 'bye')).reason, /bloqueado/);
    assert.equal(st.approved.length, 0, 'bloquear le quita la aprobación');
    assert.deepEqual(st.blocked.map((b) => [b.id, b.name]), [['dispositivo-0001', 'Mi celular']]);
    const p3 = await phone('dispositivo-0001');
    assert.match((await p3.wait((e) => e.ev === 'bye')).reason, /bloqueado/);
    await client.call('remote.unblock', { id: 'dispositivo-0001' });
    const p4 = await phone('dispositivo-0001');
    await p4.wait((e) => e.ev === 'pending');
    await client.call('remote.approve', { id: 'dispositivo-0001' });
    await p4.wait((e) => e.ev === 'hello');
    // un mensaje gigante (más de 12 MB) corta la conexión sin llenar la memoria
    const big = await phone('dispositivo-0009');
    await big.wait((e) => e.ev === 'pending');
    const closed = new Promise((res) => big.c.on('close', res));
    big.c.send('x'.repeat(13 * 1024 * 1024));
    await closed;
    // bloquear a uno que espera aprobación
    const p5 = await phone('dispositivo-0005');
    await p5.wait((e) => e.ev === 'pending');
    await client.call('remote.block', { id: 'dispositivo-0005' });
    assert.match((await p5.wait((e) => e.ev === 'bye')).reason, /bloqueado/);
    await client.call('remote.unblock', { id: 'dispositivo-0005' });
    // apagar: todos fuera; al volver a encender la clave cambia y la vieja no sirve
    await client.call('remote.stop', {});
    assert.match((await p4.wait((e) => e.ev === 'bye')).reason, /se apagó/);
    st = await client.call('remote.start', { mode: 'local', autoOff: { on: true, minutes: 0.01 } });
    const [, port2, key2] = st.url.match(/:(\d+)\/m#k=([\w-]+)$/);
    assert.notEqual(key2, key);
    const old = await (async () => { const c = await ws.connect(Number(port2), '/ws', { Origin: `http://127.0.0.1:${port2}` }); const evs = []; c.on('message', (raw) => evs.push(JSON.parse(raw))); c.send(JSON.stringify({ op: 'hello', key, device: { id: 'dispositivo-0002' } })); await new Promise((res) => setTimeout(res, 300)); return evs; })();
    assert.ok(old.some((e) => e.ev === 'bye'), 'la clave vieja no entra');
    // la aprobación sobrevive a apagar y encender: con el QR nuevo entra directo
    const again = await (async () => { const c = await ws.connect(Number(port2), '/ws', { Origin: `http://127.0.0.1:${port2}` }); const evs = []; c.on('message', (raw) => evs.push(JSON.parse(raw))); c.send(JSON.stringify({ op: 'hello', key: key2, device: { id: 'dispositivo-0001' } })); await new Promise((res) => setTimeout(res, 300)); c.close(); return evs; })();
    assert.ok(again.some((e) => e.ev === 'hello'), 'aprobado: entra sin volver a pedir permiso');
    // apagado automático: 0,01 min sin uso
    await client.waitFor((e) => e.ev === 'remote' && e.status && !e.status.on && e.status.reason === 'inactividad', 5000);
    assert.equal((await client.call('remote.status')).on, false);
  } finally {
    await client.call('remote.stop', {}).catch(() => {});
    await client.call('session.kill', { sid: shell.sid }).catch(() => {});
    await client.call('session.kill', { sid: ai.sid }).catch(() => {});
  }
});

test('remote: al reiniciar el bridge con Remoto encendido se retoma con la misma clave y puerto (mismo QR) y el aprobado entra directo', async () => {
  const home = path.join(root, 'remote-persist-cfg');
  const env = { ...process.env, FRAP_PORT: '0', FRAP_TOKEN: TOKEN, FRAP_HOME: home, FRAP_FS_ROOT: root, FRAP_LOCAL: path.join(root, 'local'), FRAP_QUIET: '1', SHELL: '/bin/sh', HOME: root, FRAP_REMOTE_HOST: '127.0.0.1', FRAP_REMOTE_PORT: '0' };
  const start = () => new Promise((resolve, reject) => {
    const b = fork(path.join(__dirname, '..', 'bridge', 'frap-bridge.js'), [], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    b.on('message', async (m) => { if (!m.ready) return; try { resolve({ b, c: rpcClient(await ws.connect(m.port, `/?token=${TOKEN}`, { Origin: 'null' })) }); } catch (e) { reject(e); } });
    b.on('error', reject);
  });
  const stop = (b) => new Promise((r) => { b.once('exit', r); b.kill('SIGTERM'); });
  const phone = async (url, dev) => {
    const [, port, key] = url.match(/:(\d+)\/m#k=([\w-]+)$/);
    const c = await ws.connect(Number(port), '/ws', { Origin: `http://127.0.0.1:${port}` });
    const evs = []; c.on('message', (raw) => evs.push(JSON.parse(raw)));
    c.send(JSON.stringify({ op: 'hello', key, device: { id: dev, label: 'Android · Chrome' } }));
    const wait = async (fn) => { const end = Date.now() + 4000; while (Date.now() < end) { const e = evs.find(fn); if (e) return e; await new Promise((r) => setTimeout(r, 30)); } throw new Error('timeout'); };
    return { c, wait };
  };
  let { b, c } = await start();
  let st = await c.call('remote.start', { mode: 'local', autoOff: { on: false, minutes: 5 } });
  const url = st.url;
  // una sesión de IA con su tamaño: tras reiniciar, el bridge lo recuerda (lo usa el celular para leer los menús)
  const sz = await c.call('session.create', { cwd: root, cmd: ['/bin/sh'], meta: { kind: 'claude', projectId: 'p1', title: 'tamaño' } });
  await c.call('session.resize', { sid: sz.sid, cols: 150, rows: 45 });
  const p = await phone(url, 'telefono-persist-01');
  await p.wait((e) => e.ev === 'pending');
  await c.call('remote.approve', { id: 'telefono-persist-01' });
  await p.wait((e) => e.ev === 'hello');
  assert.equal(fs.statSync(path.join(home, 'remote.json')).mode & 0o777, 0o600);
  await stop(b); // reiniciar el bridge
  ({ b, c } = await start());
  try {
    for (let i = 0; i < 50 && !(st = await c.call('remote.status')).on; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(st.on, true, 'Remoto se retoma solo');
    assert.equal(st.url, url, 'misma URL y clave: el QR no cambia');
    const p2 = await phone(url, 'telefono-persist-01');
    await p2.wait((e) => e.ev === 'hello'); // aprobado: entra directo
    const w2 = await new Promise((resolve) => { p2.c.on('message', (raw) => { const x = JSON.parse(raw); if (x.re === 77) resolve(x.data); }); p2.c.send(JSON.stringify({ id: 77, op: 'watch', args: { sid: sz.sid } })); });
    assert.deepEqual([w2.cols, w2.rows], [150, 45], 'el tamaño de la terminal sobrevive al reinicio');
    await c.call('session.kill', { sid: sz.sid });
    p2.c.close();
    // apagarlo a mano sí cambia el QR la próxima vez (y ya no se retoma)
    await c.call('remote.stop', {});
  } finally { await stop(b); }
  ({ b, c } = await start());
  try {
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await c.call('remote.status')).on, false, 'apagado a mano: no se retoma');
    st = await c.call('remote.start', { mode: 'local' });
    assert.notEqual(st.url, url, 'al encenderlo a mano, QR nuevo');
    await c.call('remote.stop', {});
  } finally { await stop(b); }
});

test('alerts.*: la IA pide alertas (frap-alert) solo con el interruptor «IA»; el bridge las entrega a la UI', async () => {
  const { execFile } = require('child_process');
  const cli = path.join(__dirname, '..', 'bridge', 'frap-alert.js');
  const env = { ...process.env, FRAP_HOME: path.join(root, 'cfg') };
  const run = (...args) => new Promise((resolve) => execFile(process.execPath, [cli, ...args], { env }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  let st = await client.call('alerts.status');
  assert.equal(st.allowed, false, 'apagado por defecto');
  let r = await run('ya', 'Terminé el deploy');
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /no permite alertas de la IA/);
  const skill = path.join(root, '.claude', 'skills', 'frap-alertas', 'SKILL.md');
  st = await client.call('alerts.set', { ai: true, module: true });
  assert.deepEqual([st.ai, st.allowed], [true, true]);
  assert.ok(fs.existsSync(skill), 'con el interruptor se instala la skill');
  // mostrar ya: llega a la UI como evento
  const got = client.waitFor((e) => e.ev === 'alert' && e.alert.title === 'Terminé el deploy', 6000);
  r = await run('ya', 'Terminé', 'el', 'deploy', '--desc', 'Todo verde', '--bloquear', '--icono', '✅');
  assert.equal(r.code, 0, r.stderr);
  const ev = await got;
  assert.deepEqual([ev.alert.action, ev.alert.mode, ev.alert.icon, ev.alert.desc], ['show', 'modal', '✅', 'Todo verde']);
  // programadas
  const got2 = client.waitFor((e) => e.ev === 'alert' && e.alert.title === 'Revisar QA', 6000);
  r = await run('en', '1h30m', 'Revisar QA');
  assert.match(r.stdout, /programada.*en 5400 s/);
  assert.deepEqual((await got2).alert.when, { kind: 'in', secs: 5400 });
  const got3 = client.waitFor((e) => e.ev === 'alert' && e.alert.title === 'Daily', 6000);
  r = await run('diaria', '9:05', 'Daily', '--dias', 'lun,mar,mie,jue,vie');
  assert.deepEqual((await got3).alert.when, { kind: 'daily', time: '09:05', days: [1, 2, 3, 4, 5] });
  const got4 = client.waitFor((e) => e.ev === 'alert' && e.alert.title === 'Llamar', 6000);
  r = await run('a-las', '3pm', 'Llamar', '--fecha', '2030-01-02');
  assert.deepEqual((await got4).alert.when, { kind: 'at', time: '15:00', date: '2030-01-02' });
  for (const bad of [['en', 'nunca', 'x'], ['a-las', '25:00', 'x'], ['diaria', '9:00', 'x', '--dias', 'funday'], ['ya']]) {
    r = await run(...bad);
    assert.notEqual(r.code, 0, bad.join(' '));
  }
  // la pestaña apagada también la bloquea y quita la skill
  st = await client.call('alerts.set', { module: false });
  assert.deepEqual([st.ai, st.allowed], [true, false]);
  assert.ok(!fs.existsSync(skill));
  r = await run('ya', 'x');
  assert.match(r.stderr, /no permite/);
  st = await client.call('alerts.set', { ai: false, module: true });
  assert.equal(st.allowed, false);
  assert.ok(!fs.existsSync(skill));
});

test('msgs.*: mensajes para personas y de PR en local/mensajes, estados, vinculados a la sesión (frap-msg add / pr)', async () => {
  const { execFile } = require('child_process');
  const marta = await client.call('team.save', { person: { name: 'Marta Gómez', role: 'QA' } });
  const a = await client.call('msgs.save', { msg: { para: 'marta', texto: 'Hola Marta, **QA** listo.\n\nGracias' } });
  assert.deepEqual([a.tipo, a.para, a.person, a.titulo, a.estado], ['persona', 'Marta Gómez', marta.id, 'Hola Marta, QA listo.', 'pendiente'], 'persona del equipo por nombre; tema = primera línea; pendiente por defecto');
  const b = await client.call('msgs.save', { msg: { tipo: 'pr', para: 'Andrés', titulo: 'Review envío gratis', texto: 'Andrés, ¿me revisas el PR?', pr: { url: 'https://github.com/org/repo/pull/42', accion: 'revisar' } } });
  assert.deepEqual([b.para, b.person, b.pr.accion, b.pr.numero], ['Andrés', '', 'review', 42], 'alguien fuera del equipo queda con su nombre; acción y número del PR');
  await assert.rejects(client.call('msgs.save', { msg: { texto: '   ' } }), /obligatorio/);
  await assert.rejects(client.call('msgs.save', { msg: { tipo: 'pr', texto: 'x' } }), /URL del PR/);
  await assert.rejects(client.call('msgs.save', { msg: { tipo: 'pr', texto: 'x', pr: { url: 'javascript:alert(1)' } } }), /http o https|inválida/);
  await assert.rejects(client.call('msgs.save', { msg: { tipo: 'pr', texto: 'x', pr: { url: 'https://x/pull/1', accion: 'bailar' } } }), /Acción de PR inválida/);
  await assert.rejects(client.call('msgs.save', { msg: { id: a.id, estado: 'volando' } }), /Estado inválido/);
  // enviado: va al final con su fecha; volver a pendiente la quita
  const sent = await client.call('msgs.save', { msg: { id: a.id, estado: 'enviado' } });
  assert.ok(sent.sentAt);
  let l = (await client.call('msgs.list')).mensajes;
  assert.deepEqual(l.map((m) => m.id), [b.id, a.id], 'los enviados van después');
  const back = await client.call('msgs.save', { msg: { id: a.id, estado: 'pendiente' } });
  assert.equal(back.sentAt, undefined);
  assert.ok(fs.existsSync(path.join(root, 'local', 'mensajes', 'mensajes.json')));

  // la IA los guarda desde su sesión: quedan vinculados (sid, proyecto, ícono, persona de la sesión)
  const cli = path.join(__dirname, '..', 'bridge', 'frap-msg.js');
  const s = await client.call('session.create', { cwd: root, cmd: [process.execPath, cli, 'pr', '--url', 'https://github.com/org/repo/pull/7', '--accion', 'aprobado', '--para', 'Marta', '--texto', 'Aprobé el PR #7'], meta: { kind: 'claude', projectId: 'p1', title: 'sesión PRs', icon: '🔀', person: marta.id } });
  await client.waitOutput(s.sid, /Guardado el mensaje #\d+/);
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000).catch(() => {});
  await client.call('session.kill', { sid: s.sid }).catch(() => {});
  const made = (await client.call('msgs.list')).mensajes.find((m) => m.texto === 'Aprobé el PR #7');
  assert.deepEqual([made.tipo, made.pr.accion, made.pr.numero, made.person], ['pr', 'aprobado', 7, marta.id]);
  assert.deepEqual([made.session.sid, made.session.projectId, made.session.title, made.session.icon, made.session.person], [s.sid, 'p1', 'sesión PRs', '🔀', marta.id]);
  // stdin y edit desde el CLI
  const run = (args, input) => new Promise((resolve) => { const ch = execFile(process.execPath, [cli, ...args], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })); if (input != null) ch.stdin.end(input); });
  let r = await run(['add', '--para', 'Andrés', '--titulo', 'Largo', '--texto', '-'], 'Línea "uno"\nLínea dos\n');
  assert.equal(r.code, 0, r.stderr);
  const id = Number(r.stdout.match(/#(\d+)/)[1]);
  r = await run(['edit', String(id), '--texto', 'Corregido']);
  assert.equal((await client.call('msgs.list')).mensajes.find((m) => m.id === id).texto, 'Corregido');
  r = await run(['enviado', `#${id}`]);
  assert.match(r.stdout, /enviado/);
  r = await run(['list']);
  assert.ok(!r.stdout.includes(`#${id} `), 'list sin --todos oculta los enviados');
  assert.match(r.stdout, /✅ Aprobado PR #7 Aprobé el PR #7 {2}→ Marta Gómez/);
  r = await run(['pr', '--texto', 'x']);
  assert.match(r.stderr, /Falta --url/);

  // respaldo: un mensaje que la IA dejó en un archivo …/mensajes/*.md se importa una vez, con PR, acción y persona
  const mdir = path.join(root, 'proj-msgs', 'mensajes');
  fs.mkdirSync(mdir, { recursive: true });
  const prFile = path.join(mdir, '2026-11-26-pr-2297-approve.md');
  fs.writeFileSync(prFile, '<!-- Destino: GitHub → https://github.com/org/app/pull/2297/files -->\nRe-revisado: **se puede aprobar**.\n');
  let imp = await client.call('msgs.importFile', { path: prFile, session: { sid: 'x1', cwd: root, title: 'sesión PRs', icon: '🔀' } });
  assert.equal(imp.created, true);
  assert.deepEqual([imp.msg.tipo, imp.msg.pr.accion, imp.msg.pr.numero, imp.msg.texto, imp.msg.session.title], ['pr', 'aprobado', 2297, 'Re-revisado: **se puede aprobar**.', 'sesión PRs'], 'sin el comentario HTML; PR y acción del nombre');
  imp = await client.call('msgs.importFile', { path: prFile, session: null });
  assert.equal(imp.created, false, 'no se importa dos veces');
  const pFile = path.join(mdir, '2026-11-26-marta-qa.md');
  fs.writeFileSync(pFile, 'Hola Marta, QA listo.\n');
  imp = await client.call('msgs.importFile', { path: pFile });
  assert.deepEqual([imp.msg.tipo, imp.msg.person], ['persona', marta.id], 'la persona sale del nombre del archivo');
  fs.writeFileSync(pFile, 'Hola Marta, QA listo (corregido).\n');
  imp = await client.call('msgs.importFile', { path: pFile });
  assert.equal(imp.msg.texto, 'Hola Marta, QA listo (corregido).', 'si cambió, actualiza el texto');
  // la IA guarda el mismo mensaje con frap-msg Y en un archivo: queda uno solo (en cualquier orden)
  r = await run(['add', '--para', 'Marta', '--titulo', 'Estado 1-dic', '--texto', 'Marta, este es el estado:\n\n- todo bien']);
  const dupId = Number(r.stdout.match(/#(\d+)/)[1]);
  const dupFile = path.join(mdir, '2026-12-01-marta-estado.md');
  fs.writeFileSync(dupFile, '<!-- Destino: WhatsApp -->\nMarta, este es el estado:\n\n- todo   bien\n');
  imp = await client.call('msgs.importFile', { path: dupFile });
  assert.deepEqual([imp.created, imp.msg.id, imp.msg.titulo], [false, dupId, 'Estado 1-dic'], 'archivo después de frap-msg: no duplica');
  const dupFile2 = path.join(mdir, '2026-12-01-marta-cierre.md');
  fs.writeFileSync(dupFile2, 'Marta, cierro el día.\n');
  imp = await client.call('msgs.importFile', { path: dupFile2 });
  assert.equal(imp.created, true);
  r = await run(['add', '--para', 'Marta', '--titulo', 'Cierre', '--texto', 'Marta, cierro el día.']);
  assert.match(r.stdout, new RegExp(`#${imp.msg.id} `), 'frap-msg después del archivo: completa el mismo');
  const afterDup = (await client.call('msgs.list')).mensajes.filter((m) => /Marta, (este es el estado|cierro el día)/.test(m.texto));
  assert.equal(afterDup.length, 2);
  assert.equal(afterDup.find((m) => m.id === imp.msg.id).titulo, 'Cierre');
  // una ruta vieja que la IA vuelve a imprimir (p. ej. al retomar la conversación tras reiniciar) no se importa
  const oldFile = path.join(mdir, '2026-11-25-marta-viejo.md');
  fs.writeFileSync(oldFile, 'Mensaje de ayer');
  fs.utimesSync(oldFile, new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
  imp = await client.call('msgs.importFile', { path: oldFile });
  assert.deepEqual([imp.created, imp.skipped], [false, 'viejo']);
  // «copiado» se guarda en el mensaje (sobrevive a recargas) y se puede quitar
  let cp = await client.call('msgs.save', { msg: { id: imp.msg ? imp.msg.id : a.id, copiedAt: '2026-11-27T10:00:00.000Z' } });
  assert.equal(cp.copiedAt, '2026-11-27T10:00:00.000Z');
  cp = await client.call('msgs.save', { msg: { id: cp.id, texto: 'Hola Marta, **QA** listo.\n\nGracias' } });
  assert.equal(cp.copiedAt, '2026-11-27T10:00:00.000Z', 'editar no borra el «copiado»');
  cp = await client.call('msgs.save', { msg: { id: cp.id, copiedAt: null } });
  assert.equal(cp.copiedAt, null);
  fs.writeFileSync(path.join(root, 'proj-msgs', 'notas.md'), 'x');
  await assert.rejects(client.call('msgs.importFile', { path: path.join(root, 'proj-msgs', 'notas.md') }), /carpeta mensajes/);
  await assert.rejects(client.call('msgs.importFile', { path: '/etc/mensajes/x.md' }), /fuera de/);
  r = await run(['import', prFile]);
  assert.match(r.stdout, /Ya estaba: mensaje #\d+ \(PR #2297\)/);
  // respaldo: enlace de PR que muestra la IA → mensaje de PR (crear PR con la descripción pr-*.md, o uno existente)
  const desc = path.join(root, 'proj-msgs', 'pr-api-stock-bodega.md');
  fs.writeFileSync(desc, '## Control de stock por bodega\n\n- valida unidades\n');
  const cmp = 'https://github.com/org/api-shopify/compare/main...feat/ofertas-stock-bodega?expand=1';
  imp = await client.call('msgs.importPr', { url: cmp, session: { sid: 'x2', cwd: root, title: 'api' }, desc });
  assert.deepEqual([imp.created, imp.msg.pr.accion, imp.msg.titulo, imp.msg.texto], [true, 'nuevo', 'Crear PR feat/ofertas-stock-bodega → main (api-shopify)', '## Control de stock por bodega\n\n- valida unidades']);
  assert.equal((await client.call('msgs.importPr', { url: cmp })).created, false, 'una vez por enlace');
  imp = await client.call('msgs.importPr', { url: 'https://github.com/org/app/pull/2297/files#diff' });
  assert.equal(imp.created, false, 'el PR #2297 ya estaba (importado del archivo): no se duplica');
  imp = await client.call('msgs.importPr', { url: 'https://github.com/org/app/pull/31' });
  assert.deepEqual([imp.created, imp.msg.pr.accion, imp.msg.pr.numero, imp.msg.titulo], [true, 'review', 31, 'PR #31 (app)']);
  // sin archivo: el texto que la IA sugirió en pantalla
  imp = await client.call('msgs.importPr', { url: 'https://github.com/org/app/pull/new/fix/oferta', text: 'Fix: la oferta\n\n- guarda la oferta' });
  assert.deepEqual([imp.created, imp.msg.pr.accion, imp.msg.texto], [true, 'nuevo', 'Fix: la oferta\n\n- guarda la oferta']);
  // «Crear PR» + la descripción que la IA dejó en mensajes/*.md: UN solo mensaje (en cualquier orden), con título y descripción
  const prBody = '**Título:** QA: integración AVE-1 — frontend\n\n**Base:** `qa` · **Rama:** `x`\n\n## Qué incluye\n- el merge\n';
  const sA = { sid: 'x3', cwd: root, title: 'integración' };
  const fA = path.join(mdir, '2026-12-03-github-pr-integracion-qa.md');
  fs.writeFileSync(fA, prBody);
  imp = await client.call('msgs.importFile', { path: fA, session: sA });
  const idA = imp.msg.id;
  const cmpA = 'https://github.com/org/app-product/compare/qa...LINEAR-AVE-1-integracion-qa?expand=1';
  imp = await client.call('msgs.importPr', { url: cmpA, session: sA });
  assert.deepEqual([imp.created, imp.merged, imp.msg.id, imp.msg.tipo, imp.msg.pr.accion, imp.msg.titulo], [false, true, idA, 'pr', 'nuevo', 'Crear PR LINEAR-AVE-1-integracion-qa → qa (app-product)'], 'archivo y luego enlace: el mismo mensaje');
  const sB = { sid: 'x4', cwd: root, title: 'otra' };
  const cmpB = 'https://github.com/org/app-product/compare/qa...LINEAR-AVE-2?expand=1';
  imp = await client.call('msgs.importPr', { url: cmpB, session: sB });
  const idB = imp.msg.id;
  assert.match(imp.msg.texto, /^Crear el pull request/);
  const fB = path.join(mdir, '2026-12-03-integracion-qa.md');
  fs.writeFileSync(fB, prBody);
  imp = await client.call('msgs.importFile', { path: fB, session: sB });
  assert.deepEqual([imp.created, imp.merged, imp.msg.id, imp.msg.texto], [false, true, idB, prBody.trim()], 'enlace y luego archivo: el mismo mensaje');
  imp = await client.call('msgs.importPr', { url: cmpB, session: sB });
  assert.equal(imp.msg.id, idB);
  const fC = path.join(mdir, '2026-12-03-otro.md');
  fs.writeFileSync(fC, `Título: Fix C\n\nAbrir: ${cmpB.replace('AVE-2', 'AVE-3')}\n`);
  imp = await client.call('msgs.importFile', { path: fC, session: null });
  assert.deepEqual([imp.created, imp.msg.tipo, imp.msg.pr.accion], [true, 'pr', 'nuevo'], 'archivo con enlace compare: es un «Crear PR»');
  const allPr = (await client.call('msgs.list')).mensajes.filter((m) => /LINEAR-AVE-[12]/.test((m.pr && m.pr.url) || '') || m.texto === prBody.trim());
  assert.equal(allPr.length, 2, 'sin duplicados');
  assert.deepEqual(messagesMod.splitPr(prBody), { title: 'QA: integración AVE-1 — frontend', body: '## Qué incluye\n- el merge' });
  assert.deepEqual(messagesMod.splitPr('# Fix oferta\n\n- algo'), { title: 'Fix oferta', body: '- algo' });
  assert.deepEqual(messagesMod.splitPr('Hola\n\n- algo'), { title: '', body: 'Hola\n\n- algo' });
  await assert.rejects(client.call('msgs.importPr', { url: 'https://github.com/org/app/issues/3' }), /pull request/);
  await assert.rejects(client.call('msgs.importPr', { url: cmp + '&x', desc: '/etc/passwd' }), /fuera de|\.md/);

  // importar (Exportar/Importar): lo que ya existe (mismo tipo y texto) no se duplica
  const beforeImp = (await client.call('msgs.list')).mensajes.length;
  let mi = await client.call('msgs.import', { mensajes: [
    { tipo: 'persona', texto: 'Marta, cierro el día.', estado: 'enviado' },
    { tipo: 'persona', titulo: 'Nuevo', texto: 'Mensaje que viene de otro equipo', para: 'Marta', estado: 'enviado', copiedAt: '2026-12-01T10:00:00.000Z' },
    { tipo: 'pr', texto: 'PR sin url' },
  ] });
  assert.deepEqual(mi, { added: 1, same: 1 });
  mi = await client.call('msgs.import', { mensajes: [{ tipo: 'persona', texto: 'Mensaje   que viene de otro equipo\n' }] });
  assert.deepEqual(mi, { added: 0, same: 1 }, 'importar dos veces no duplica');
  const impd = (await client.call('msgs.list')).mensajes;
  assert.equal(impd.length, beforeImp + 1);
  assert.deepEqual(['estado', 'person', 'copiedAt'].map((k) => impd.find((m) => m.titulo === 'Nuevo')[k]), ['enviado', marta.id, '2026-12-01T10:00:00.000Z']);
  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-mensajes', 'SKILL.md');
  assert.equal((await client.call('msgs.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-msg\.js add --para/);
  await client.call('msgs.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
  for (const m of (await client.call('msgs.list')).mensajes) await client.call('msgs.delete', { id: m.id });
  await client.call('team.delete', { id: marta.id });
});

test('claude.transcript: vista de lectura (mensajes, herramientas y resultados), incremental y solo el final si es grande', async () => {
  const cwd = path.join(root, 'proj-read');
  fs.mkdirSync(cwd, { recursive: true });
  const dir = path.join(root, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const conv = '22222222-2222-4222-8222-222222222222';
  const file = path.join(dir, `${conv}.jsonl`);
  const L = (o) => `${JSON.stringify(o)}\n`;
  fs.writeFileSync(file, [
    L({ type: 'mode', mode: 'normal' }),
    L({ type: 'user', uuid: 'u1', timestamp: '2026-11-27T10:00:00Z', message: { role: 'user', content: 'Revisa el pedido 547' } }),
    L({ type: 'user', uuid: 'u0', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }] } }),
    L({ type: 'assistant', uuid: 'a1', message: { content: [{ type: 'thinking', thinking: 'secreto' }, { type: 'text', text: 'Voy a **mirar** la BD.' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'node frap-db.js x "SELECT 1"', description: 'Consultar la BD' } }] } }),
    L({ type: 'user', uuid: 'r1', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '1 fila' }] } }),
    L({ type: 'assistant', uuid: 's1', isSidechain: true, message: { content: [{ type: 'text', text: 'de un subagente' }] } }),
    L({ type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 'tu2', name: 'Read', input: { file_path: '/x/y.js' } }] } }),
  ].join(''));
  // modelo actual (menú ⋮): sin modelo en los mensajes → el de los ajustes; luego el del último mensaje; luego el de /model
  const setF = path.join(root, '.claude', 'settings.json');
  const setPrev = fs.existsSync(setF) ? fs.readFileSync(setF) : null;
  fs.writeFileSync(setF, JSON.stringify({ model: 'haiku' }));
  let md = await client.call('claude.model', { conv, cwd });
  assert.deepEqual([md.family, md.source], ['haiku', 'ajustes']);
  fs.appendFileSync(file, L({ type: 'assistant', uuid: 'a9', message: { model: 'claude-opus-5-5', content: [] } }));
  md = await client.call('claude.model', { conv, cwd });
  assert.deepEqual([md.model, md.family, md.source], ['claude-opus-5-5', 'opus', 'conversacion']);
  fs.appendFileSync(file, L({ type: 'user', uuid: 'm9', message: { content: '<local-command-stdout>Set model to \u001b[1mSonnet 5.5\u001b[22m</local-command-stdout>' } }));
  md = await client.call('claude.model', { conv, cwd });
  assert.deepEqual([md.model, md.family, md.source], ['Sonnet 5.5', 'sonnet', 'model'], 'un /model posterior manda');
  assert.equal((await client.call('claude.model', {})).family, 'haiku', 'sin conversación: los ajustes');
  await assert.rejects(client.call('claude.model', { conv: '../x' }), /inválida/);
  if (setPrev) fs.writeFileSync(setF, setPrev); else fs.rmSync(setF);
  let d = await client.call('claude.transcript', { conv, cwd });
  assert.deepEqual(d.items.map((i) => `${i.k}:${i.title || i.text || ''}`), ['user:Revisa el pedido 547', 'ai:Voy a **mirar** la BD.', 'tool:Consultar la BD', 'res:1 fila', 'tool:/x/y.js'], 'sin metadatos, pensamiento ni subagentes');
  assert.equal(d.items[2].input, 'node frap-db.js x "SELECT 1"');
  assert.equal(d.truncated, false);
  // incremental: solo lo nuevo; una línea a medias espera
  fs.appendFileSync(file, L({ type: 'user', uuid: 'r2', message: { content: [{ type: 'tool_result', tool_use_id: 'tu2', is_error: true, content: [{ type: 'text', text: 'no existe' }] }] } }) + '{"type":"assistant","uuid":"a3","mess');
  d = await client.call('claude.transcript', { conv, cwd, since: d.next });
  assert.deepEqual(d.items.map((i) => [i.k, i.id, i.err]), [['res', 'tu2', true]]);
  const next = d.next;
  fs.appendFileSync(file, 'age":{"content":[{"type":"text","text":"Listo"}]}}\n');
  d = await client.call('claude.transcript', { conv, cwd, since: next });
  assert.deepEqual(d.items.map((i) => i.text), ['Listo']);
  // sin cwd la encuentra igual; una conversación inválida se rechaza
  assert.equal((await client.call('claude.transcript', { conv })).items.length, 7);
  await assert.rejects(client.call('claude.transcript', { conv: '../../etc/passwd' }), /inválida/);
  assert.equal((await client.call('claude.transcript', { conv: '33333333-3333-4333-8333-333333333333' })).file, null);
  // en segundo plano: el Bash lleva bg y el aviso <task-notification> llega como bgdone
  const bgConv = '99999999-9999-4999-8999-999999999999';
  const taskFile = path.join(os.tmpdir(), `claude-${process.getuid()}`, 'proj-read', bgConv, 'tasks', 'b7m9xk.output');
  fs.writeFileSync(path.join(dir, `${bgConv}.jsonl`), [
    L({ type: 'assistant', uuid: 'b1', message: { content: [{ type: 'tool_use', id: 'tb1', name: 'Bash', input: { command: 'npm test', run_in_background: true, description: 'Tests largos' } }] } }),
    L({ type: 'user', uuid: 'b2', message: { content: [{ type: 'tool_result', tool_use_id: 'tb1', content: `Command running in background with ID: b7m9xk. Output is being written to: ${taskFile}. You will be notified when it completes` }] } }),
    L({ type: 'user', uuid: 'b3', message: { role: 'user', content: `<task-notification>\n<task-id>b7m9xk</task-id>\n<tool-use-id>tb1</tool-use-id>\n<output-file>${taskFile}</output-file>\n<status>completed</status>\n<summary>Tests: 69 en verde</summary>\n</task-notification>` } }),
  ].join(''));
  d = await client.call('claude.transcript', { conv: bgConv, cwd });
  assert.deepEqual(d.items.map((i) => [i.k, i.bg || i.status || '']), [['tool', true], ['res', ''], ['bgdone', 'completed']]);
  assert.deepEqual([d.items[2].id, d.items[2].summary, d.items[2].file], ['tb1', 'Tests: 69 en verde', taskFile]);
  // su salida: solo los .output de claude en /tmp/claude-<uid>/…/tasks/
  fs.mkdirSync(path.dirname(taskFile), { recursive: true });
  fs.writeFileSync(taskFile, 'linea 1\nlinea 2\n');
  try {
    assert.equal((await client.call('claude.taskOutput', { file: taskFile })).text, 'linea 1\nlinea 2\n');
    assert.equal((await client.call('claude.taskOutput', { file: taskFile.replace('b7m9xk', 'otro') })).missing, true);
    await assert.rejects(client.call('claude.taskOutput', { file: '/etc/passwd' }), /Solo se leen/);
    await assert.rejects(client.call('claude.taskOutput', { file: path.join(path.dirname(taskFile), '..', '..', '..', '..', 'x.output') }), /Solo se leen/);
    const link = path.join(path.dirname(taskFile), 'link.output');
    fs.symlinkSync('/etc/hostname', link);
    await assert.rejects(client.call('claude.taskOutput', { file: link }), /inválida/);
  } finally { fs.rmSync(path.join(os.tmpdir(), `claude-${process.getuid()}`, 'proj-read'), { recursive: true, force: true }); }
  // grande: la primera vez solo el final, empezando en una línea completa
  const big = path.join(dir, '44444444-4444-4444-8444-444444444444.jsonl');
  const filler = L({ type: 'assistant', uuid: 'f', message: { content: [{ type: 'text', text: 'x'.repeat(1000) }] } });
  fs.writeFileSync(big, filler.repeat(2500) + L({ type: 'user', uuid: 'last', message: { content: 'Último' } }));
  d = await client.call('claude.transcript', { conv: '44444444-4444-4444-8444-444444444444', cwd });
  assert.equal(d.truncated, true);
  assert.ok(d.items.length < 2500 && d.items.length > 1000);
  assert.equal(d.items.at(-1).text, 'Último');
  assert.equal(d.next, d.size);
});

test('claude.conversations: conversaciones de una carpeta (tema, último mensaje, issues) y si ya están abiertas', async () => {
  const cwd = path.join(root, 'proj-conv');
  fs.mkdirSync(cwd, { recursive: true });
  const dir = path.join(root, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const line = (o) => JSON.stringify(o);
  const user = (text) => line({ type: 'user', message: { role: 'user', content: text } });
  const A = '11111111-1111-4111-8111-1111111111aa';
  const B = '22222222-2222-4222-8222-2222222222bb';
  fs.writeFileSync(path.join(dir, `${A}.jsonl`), [line({ type: 'user', message: { content: [{ type: 'text', text: 'Base directory for this skill: /x/.claude/skills/frap-issues' }] } }), user('toma la issue AVE-2566 y revisa el PR'), line({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }), user('dame el mensaje para andres'), ''].join('\n'));
  fs.writeFileSync(path.join(dir, `${B}.jsonl`), [line({ type: 'summary', summary: 'Referidos en c1appave' }), user('puedes mirar las tablas de referidos'), ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'no-uuid.jsonl'), user('ignorar') + '\n');
  fs.writeFileSync(path.join(dir, '33333333-3333-4333-8333-333333333333.jsonl'), line({ type: 'assistant', message: { content: 'solo interna' } }) + '\n');
  const now = Date.now() / 1000;
  fs.utimesSync(path.join(dir, `${A}.jsonl`), now, now);
  fs.utimesSync(path.join(dir, `${B}.jsonl`), now - 3600, now - 3600);
  // A ya está abierta en una sesión de FRAP
  const s = await client.call('session.create', { cwd, meta: { kind: 'claude', title: 'AVE-2566', agent: { tool: 'claude', session: A } } });
  const list = await client.call('claude.conversations', { cwd });
  assert.deepEqual(list.map((c) => c.id), [A, B], 'las más recientes primero; sin las vacías ni las que no son uuid');
  assert.equal(list[0].title, 'toma la issue AVE-2566 y revisa el PR');
  assert.equal(list[0].last, 'dame el mensaje para andres');
  assert.deepEqual(list[0].issues, ['AVE-2566']);
  assert.equal(list[0].skill, 'frap-issues');
  assert.equal(list[0].open.sid, s.sid);
  assert.equal(list[1].title, 'Referidos en c1appave', 'el resumen manda');
  assert.equal(list[1].open, null);
  assert.deepEqual(await client.call('claude.conversations', { cwd: path.join(root, 'sin-conv') }), []);
  await assert.rejects(client.call('claude.conversations', { cwd: '/etc' }), /fuera/);
  await client.call('session.kill', { sid: s.sid });
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000);
});

test('init escribe el comando inicial en la shell', async () => {
  const s = await client.call('session.create', { cwd: root, init: 'echo init-$((1+1))' });
  await client.waitOutput(s.sid, /init-2/);
  await client.call('session.kill', { sid: s.sid });
});

test('open.app: abre http(s) como ventana de app con el navegador; rechaza otros esquemas', async () => {
  const fake = path.join(root, 'fakebin');
  const log = path.join(root, 'openapp.log');
  fs.writeFileSync(path.join(fake, 'chromium'), `#!/bin/sh\necho "$*" >> "${log}"\n`, { mode: 0o755 });
  const r = await client.call('open.app', { url: 'https://claude.ai/artifact/abc?sk=k#por-torre' });
  assert.deepEqual(r, { opened: 'https://claude.ai/artifact/abc?sk=k#por-torre', how: 'chromium' });
  for (let i = 0; i < 50 && !fs.existsSync(log); i++) await new Promise((x) => setTimeout(x, 40));
  assert.equal(fs.readFileSync(log, 'utf8').trim(), '--app=https://claude.ai/artifact/abc?sk=k#por-torre');
  await assert.rejects(client.call('open.app', { url: 'file:///etc/passwd' }), /http/);
  await assert.rejects(client.call('open.app', { url: '--remote-debugging-port=1' }), /inv/);
  fs.rmSync(path.join(fake, 'chromium'));
});

test('open.folder: carpeta con xdg-open; archivo seleccionado por D-Bus o, si falla, su carpeta', async () => {
  const fake = path.join(root, 'fakebin');
  const log = path.join(root, 'open.log');
  const logger = `#!/bin/sh\necho "$(basename "$0") $*" >> "${log}"\n`;
  fs.writeFileSync(path.join(fake, 'xdg-open'), logger, { mode: 0o755 });
  fs.writeFileSync(path.join(fake, 'gdbus'), logger, { mode: 0o755 });
  const dir = path.join(root, 'explorar', "it's mío");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a b.txt'), 'x');
  const waitLog = async (re) => { for (let i = 0; i < 50; i++) { const t = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''; if (re.test(t)) return t; await new Promise((r) => setTimeout(r, 40)); } throw new Error(`sin ${re}`); };
  assert.deepEqual(await client.call('open.folder', { path: dir }), { opened: dir, how: 'xdg-open' });
  await waitLog(new RegExp(`xdg-open ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  const r = await client.call('open.folder', { path: path.join(dir, 'a b.txt') });
  assert.equal(r.how, 'select');
  const t = await waitLog(/gdbus call/);
  assert.match(t, /org\.freedesktop\.FileManager1\.ShowItems \['file:\/\/[^ ]*it%27s%20m%C3%ADo\/a%20b\.txt'\]/);
  // sin gestor de archivos por D-Bus: abre la carpeta del archivo
  fs.writeFileSync(path.join(fake, 'gdbus'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.deepEqual(await client.call('open.folder', { path: path.join(dir, 'a b.txt') }), { opened: dir, how: 'xdg-open' });
  await assert.rejects(client.call('open.folder', { path: '/etc' }), /fuera/);
  await assert.rejects(client.call('open.folder', { path: path.join(dir, 'no-existe') }), /No existe/);
  fs.rmSync(path.join(fake, 'gdbus'));
  fs.rmSync(path.join(fake, 'xdg-open'));
});

test('fs.addRoot / removeRoot: carpetas extra permitidas (p. ej. /var/www), nunca del sistema', async (t) => {
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'frap-extra-'));
  t.after(() => fs.rmSync(extra, { recursive: true, force: true }));
  fs.mkdirSync(path.join(extra, 'sitio'));
  fs.writeFileSync(path.join(extra, 'sitio', 'index.php'), '<?php echo 1;');
  const f = path.join(extra, 'sitio', 'index.php');
  await assert.rejects(client.call('fs.read', { path: f }), /fuera/);
  // carpetas del sistema o genéricas: no
  for (const bad of ['/', '/etc', '/etc/nginx', '/var', '/usr/share', '/proc/1', 'relativa/x', '/tmp']) {
    await assert.rejects(client.call('fs.addRoot', { path: bad }), /No se permite|absoluta/, bad);
  }
  await assert.rejects(client.call('fs.addRoot', { path: path.join(extra, 'no-existe') }), /No existe/);
  // paths.check: una ruta absoluta fuera se marca `outside` (sin mirar el disco) para ofrecer permitirla; del sistema, nada
  const pc = await client.call('paths.check', { cwd: root, paths: [f, '/etc/nginx/nginx.conf', path.join(extra, 'sitio')] });
  assert.deepEqual(pc, [{ input: f, path: f, dir: false, outside: true }]);
  // permitir: ya se puede leer, escribir y listar; la carpeta extra es una raíz (sin parent, no se mueve ni se borra)
  const r = await client.call('fs.addRoot', { path: `${extra}/` });
  assert.equal(r.path, extra);
  assert.ok(r.roots.includes(extra));
  assert.equal((await client.call('fs.read', { path: f })).content, '<?php echo 1;');
  assert.deepEqual(await client.call('paths.check', { cwd: root, paths: [f] }), [{ input: f, path: f, dir: false }]);
  await client.call('fs.write', { path: path.join(extra, 'sitio', 'nuevo.txt'), content: 'x' });
  const ls = await client.call('fs.list', { path: extra });
  assert.equal(ls.parent, null);
  assert.ok(ls.entries.some((e) => e.name === 'sitio'));
  assert.equal((await client.call('fs.list', { path: path.join(extra, 'sitio') })).parent, extra);
  await assert.rejects(client.call('fs.trash', { path: extra }), /raíz/);
  await assert.rejects(client.call('fs.rename', { from: extra, to: path.join(root, 'movida') }), /raíz/);
  // fuera de la carpeta extra sigue prohibido (también subiendo con ..)
  await assert.rejects(client.call('fs.read', { path: `${extra}/../../etc/hostname` }), /fuera/);
  const roots = await client.call('fs.roots');
  assert.deepEqual(roots.extra.map((x) => [x.path, x.source, x.exists]), [[extra, 'file', true], [aiTmp, 'auto', true]]);
  assert.match(fs.readFileSync(roots.file, 'utf8'), new RegExp(extra.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(fs.statSync(roots.file).mode & 0o777, 0o600);
  // dentro de $HOME ya está permitida
  assert.equal((await client.call('fs.addRoot', { path: root })).already, true);
  // quitar: vuelve a estar prohibida
  await client.call('fs.removeRoot', { path: extra });
  await assert.rejects(client.call('fs.read', { path: f }), /fuera/);
  await assert.rejects(client.call('fs.removeRoot', { path: extra }), /No es una carpeta extra/);
});

test('carpeta temporal de las IA ($TMPDIR/claude-<uid>): se abre sin permitirla, no se quita y no se acepta si otros pueden escribirla', async () => {
  const f = path.join(aiTmp, 'scratchpad', 'pr-body.md');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '# PR');
  assert.equal((await client.call('fs.read', { path: f })).content, '# PR');
  await assert.rejects(client.call('fs.removeRoot', { path: aiTmp }), /temporal de las IA/);
  // fuera de ella (subiendo con ..) sigue prohibido
  await assert.rejects(client.call('fs.read', { path: `${aiTmp}/../../etc/hostname` }), /fuera/);
  // un bridge con FRAP_AI_TMP escribible por otros, o un enlace: no la permite
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'frap-aitmp-bad-'));
  fs.chmodSync(bad, 0o777);
  const link = `${bad}-link`;
  fs.symlinkSync(root, link);
  try {
    // control: la misma comprobación con una carpeta buena sí la permite
    const good = JSON.parse(require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-bridge.js')], {
      env: { ...process.env, HOME: root, FRAP_HOME: path.join(root, 'cfg-aitmp'), FRAP_FS_ROOT: root, FRAP_AI_TMP: aiTmp, FRAP_PRINT_ROOTS: '1' }, encoding: 'utf8', timeout: 10000,
    }));
    assert.deepEqual(good, [{ path: aiTmp, source: 'auto' }]);
    for (const dir of [bad, link]) {
      const out = require('child_process').execFileSync(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-bridge.js')], {
        env: { ...process.env, FRAP_PORT: '0', FRAP_TOKEN: 'x', HOME: root, FRAP_HOME: path.join(root, 'cfg-aitmp'), FRAP_FS_ROOT: root, FRAP_AI_TMP: dir, FRAP_PRINT_ROOTS: '1' },
        encoding: 'utf8', timeout: 10000,
      });
      assert.deepEqual(JSON.parse(out), [], `${dir} no debe quedar permitida`);
    }
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(bad, { recursive: true, force: true });
  }
});

test('git.findRepos: repos en subcarpetas (la carpeta del proyecto puede no tener git), sin entrar en dependencias', async () => {
  const base = path.join(root, 'multi');
  for (const d of ['api/.git', 'web/app/.git', 'web/app/node_modules/dep/.git', 'node_modules/x/.git', 'a/b/c/d/e/.git', 'docs']) fs.mkdirSync(path.join(base, d), { recursive: true });
  const found = await client.call('git.findRepos', { paths: [base] });
  assert.deepEqual(found.sort(), [path.join(base, 'api'), path.join(base, 'web', 'app')].sort());
  assert.deepEqual(await client.call('git.findRepos', { paths: [base], depth: 1 }), [path.join(base, 'api')]);
  // la propia carpeta con git también cuenta
  fs.mkdirSync(path.join(base, 'api', 'sub', '.git'), { recursive: true });
  assert.ok((await client.call('git.findRepos', { paths: [path.join(base, 'api')] })).includes(path.join(base, 'api')));
  await assert.rejects(client.call('git.findRepos', { paths: ['/etc'] }), /fuera/);
});

test('git.release: npm run push-v|deploy -- major|minor|patch con la salida en vivo (sin terminal)', async () => {
  const repo = path.join(root, 'rel-repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', scripts: { 'push-v': 'bash scripts/bump.sh', test: 'rm -rf /' } }));
  fs.mkdirSync(path.join(root, 'fakebin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'fakebin', 'npm'), '#!/bin/sh\necho "npm $*"\necho "en $(pwd)"\necho "prompt=$GIT_TERMINAL_PROMPT" >&2\n[ "$4" = "major" ] && exit 3\nexit 0\n', { mode: 0o755 });
  const r = await client.call('git.release', { cwd: repo, script: 'push-v', kind: 'patch', rid: 'r1' });
  assert.equal(r.code, 0);
  const out = client.events.filter((e) => e.ev === 'release' && e.rid === 'r1').map((e) => e.d).join('');
  assert.match(out, /npm run push-v -- patch/);
  assert.match(out, new RegExp(`en ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(out, /prompt=0/, 'nunca se queda esperando credenciales');
  assert.equal((await client.call('git.release', { cwd: repo, script: 'push-v', kind: 'major', rid: 'r2' })).code, 3);
  await assert.rejects(client.call('git.release', { cwd: repo, script: 'test', kind: 'patch' }), /no permitido/);
  await assert.rejects(client.call('git.release', { cwd: repo, script: 'push-v', kind: '1.2.3; rm -rf /' }), /Tipo inválido/);
  await assert.rejects(client.call('git.release', { cwd: repo, script: 'deploy', kind: 'patch' }), /no tiene el script "deploy"/);
  await assert.rejects(client.call('git.release', { cwd: '/etc', script: 'push-v', kind: 'patch' }), /fuera/);
});

test('fs: escribir/leer dentro de la raíz, rechazar fuera', async () => {
  const f = path.join(root, 'proj', 'nota.md');
  await client.call('fs.write', { path: f, content: 'hola' });
  assert.equal((await client.call('fs.read', { path: f })).content, 'hola');
  const bin = path.join(root, 'proj', 'bin.dat');
  fs.writeFileSync(bin, Buffer.from([0, 255, 137, 80, 78, 71]));
  const b64 = await client.call('fs.read', { path: bin, encoding: 'base64' });
  assert.equal(b64.encoding, 'base64');
  assert.deepEqual([...Buffer.from(b64.content, 'base64')], [0, 255, 137, 80, 78, 71]);
  await assert.rejects(client.call('fs.read', { path: '/etc/hostname', encoding: 'base64' }), /fuera/);
  assert.equal(await client.call('fs.exists', { path: f }), true);
  const ls = await client.call('fs.list', { path: root });
  assert.ok(ls.entries.some((e) => e.name === 'proj' && e.dir));
  await assert.rejects(client.call('fs.read', { path: '/etc/passwd' }), /fuera/);
  await assert.rejects(client.call('fs.write', { path: path.join(root, '..', 'x') }), /fuera/);
});

test('editor (fs.stat/mkdir/rename/trash, code.files, code.search): con y sin git, dentro de la raíz', async () => {
  const { execFileSync } = require('child_process');
  const plain = path.join(root, 'code-plain');
  fs.mkdirSync(path.join(plain, 'src', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(plain, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(plain, 'src', 'app.js'), 'const a = 1;\nfunction Buscame() {}\n');
  fs.writeFileSync(path.join(plain, 'src', 'lib', 'util.js'), 'export const buscame = 2;\n');
  fs.writeFileSync(path.join(plain, 'node_modules', 'x', 'i.js'), 'buscame');
  fs.writeFileSync(path.join(plain, 'img.bin'), Buffer.from([0, 1, 2, 98, 117, 115, 99, 97, 109, 101]));

  // sin git: recorre carpetas, salta node_modules
  const fl = await client.call('code.files', { root: plain });
  assert.equal(fl.git, false);
  assert.deepEqual(fl.files.sort(), ['img.bin', 'src/app.js', 'src/lib/util.js']);
  const s1 = await client.call('code.search', { root: plain, query: 'buscame' });
  assert.deepEqual(s1.results.map((r) => `${r.file}:${r.line}:${r.col}`).sort(), ['src/app.js:2:10', 'src/lib/util.js:1:14']);
  const s2 = await client.call('code.search', { root: plain, query: 'Buscame', caseSensitive: true });
  assert.deepEqual(s2.results.map((r) => r.file), ['src/app.js']);
  const s3 = await client.call('code.search', { root: plain, query: 'busc[a]me\\b', regex: true });
  assert.equal(s3.results.length, 2);
  await assert.rejects(client.call('code.search', { root: plain, query: '(', regex: true }), /regular/);
  await assert.rejects(client.call('code.search', { root: plain, query: '' }), /inválida/);
  await assert.rejects(client.call('code.files', { root: '/etc' }), /fuera/);

  // con git: respeta .gitignore e incluye archivos sin seguimiento
  const repo = path.join(root, 'code-repo');
  fs.mkdirSync(path.join(repo, 'dist'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'uno\nOpción con: dos puntos\n');
  fs.writeFileSync(path.join(repo, 'dist', 'b.txt'), 'Opción');
  execFileSync('git', ['-C', repo, 'add', '.gitignore']);
  const fg = await client.call('code.files', { root: repo });
  assert.equal(fg.git, true);
  assert.deepEqual(fg.files.sort(), ['.gitignore', 'a.txt']);
  const sg = await client.call('code.search', { root: repo, query: 'opción con:' });
  assert.deepEqual(sg.results, [{ file: 'a.txt', line: 2, col: 1, text: 'Opción con: dos puntos' }]);
  // una búsqueda que empieza con "-" no se toma como opción de git
  assert.deepEqual((await client.call('code.search', { root: repo, query: '--version' })).results, []);

  // stat / mkdir / rename / trash
  const st = await client.call('fs.stat', { paths: [path.join(plain, 'src', 'app.js'), path.join(plain, 'no')] });
  assert.equal(st[0].exists, true);
  assert.ok(st[0].mtime > 0);
  assert.equal(st[1].exists, false);
  await assert.rejects(client.call('fs.stat', { paths: ['/etc/passwd'] }), /fuera/);
  await client.call('fs.mkdir', { path: path.join(plain, 'nueva', 'sub') });
  assert.ok(fs.statSync(path.join(plain, 'nueva', 'sub')).isDirectory());
  await assert.rejects(client.call('fs.mkdir', { path: path.join(plain, 'nueva') }), /Ya existe/);
  await client.call('fs.rename', { from: path.join(plain, 'src', 'app.js'), to: path.join(plain, 'src', 'main.js') });
  assert.ok(fs.existsSync(path.join(plain, 'src', 'main.js')));
  await assert.rejects(client.call('fs.rename', { from: path.join(plain, 'src', 'main.js'), to: path.join(plain, 'src', 'lib', 'util.js') }), /Ya existe/);
  await assert.rejects(client.call('fs.rename', { from: path.join(plain, 'src', 'main.js'), to: '/tmp/fuera.js' }), /fuera/);
  const tr = await client.call('fs.trash', { path: path.join(plain, 'src', 'main.js') });
  assert.equal(fs.existsSync(path.join(plain, 'src', 'main.js')), false);
  assert.equal(tr.trashed, path.join(root, '.local', 'share', 'Trash', 'files', 'main.js'));
  assert.equal(fs.readFileSync(tr.trashed, 'utf8'), 'const a = 1;\nfunction Buscame() {}\n');
  assert.match(fs.readFileSync(path.join(root, '.local', 'share', 'Trash', 'info', 'main.js.trashinfo'), 'utf8'), /^\[Trash Info\]\nPath=.*code-plain\/src\/main\.js\nDeletionDate=\d{4}-/);
  fs.writeFileSync(path.join(plain, 'main.js'), 'otro');
  assert.equal((await client.call('fs.trash', { path: path.join(plain, 'main.js') })).trashed, path.join(root, '.local', 'share', 'Trash', 'files', 'main.js.2'));
  await assert.rejects(client.call('fs.trash', { path: root }), /raíz/);
});

test('config.scan encuentra agentes, comandos, skills, hooks y memoria del proyecto', async () => {
  const p = path.join(root, 'proj');
  fs.mkdirSync(path.join(p, '.claude', 'agents'), { recursive: true });
  fs.mkdirSync(path.join(p, '.claude', 'commands', 'git'), { recursive: true });
  fs.mkdirSync(path.join(p, '.claude', 'skills', 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude', 'agents', 'rev.md'), '---\nname: reviewer\ndescription: Revisa código\n---\nx');
  fs.writeFileSync(path.join(p, '.claude', 'commands', 'git', 'pr.md'), 'abre un PR');
  fs.writeFileSync(path.join(p, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\n---\n');
  fs.writeFileSync(path.join(p, '.claude', 'settings.json'), JSON.stringify({
    hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'prettier -w' }] }] },
  }));
  fs.writeFileSync(path.join(p, 'CLAUDE.md'), '# reglas');

  const cfg = await client.call('config.scan', { folders: [p] });
  const agent = cfg.agents.find((a) => a.name === 'reviewer');
  assert.ok(agent);
  assert.equal(agent.description, 'Revisa código');
  assert.equal(agent.scope, 'project');
  assert.ok(cfg.commands.some((c) => c.name === 'git:pr'));
  assert.ok(cfg.skills.some((s) => s.name === 'deploy'));
  assert.deepEqual(
    cfg.hooks.map(({ event, matcher, command }) => ({ event, matcher, command })),
    [{ event: 'PostToolUse', matcher: 'Edit', command: 'prettier -w' }]
  );
  assert.ok(cfg.memory.some((m) => m.name === 'CLAUDE.md' && m.exists && m.scope === 'project'));
});

test('state.get / state.set', async () => {
  assert.equal(await client.call('state.get'), null);
  await client.call('state.set', { state: { v: 1, projects: [{ id: 'a' }] } });
  assert.deepEqual(await client.call('state.get'), { v: 1, projects: [{ id: 'a' }] });
});

test('ws: frames grandes (>64KB) se transmiten completos', async () => {
  const big = 'x'.repeat(200_000);
  const f = path.join(root, 'big.txt');
  await client.call('fs.write', { path: f, content: big });
  assert.equal((await client.call('fs.read', { path: f })).content.length, big.length);
});

test('skills anidadas (~/.claude/skills/synced/<id>/<skill>/SKILL.md)', async () => {
  const d = path.join(root, '.claude', 'skills', 'synced', 'abc', 'pdf');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), '---\nname: pdf\ndescription: PDFs\n---\n');
  const cfg = await client.call('config.scan', { folders: [] });
  assert.ok(cfg.skills.some((s) => s.name === 'pdf' && s.scope === 'user'));
});

test('las terminales no heredan marcadores de sesión de Claude Code', async () => {
  const s = await client.call('session.create', { cwd: root, cmd: ['sh', '-c', 'echo "cc=[${CLAUDECODE}${CLAUDE_CODE_CHILD_SESSION}] path=[${PATH:+ok}]"'] });
  const out = await client.waitOutput(s.sid, /path=\[ok\]/);
  assert.match(out, /cc=\[\]/);
});

test('acciones: Ctrl+C por el PTY detiene el comando en primer plano (bash -ic)', async () => {
  const s = await client.call('session.create', {
    cwd: root, cmd: ['bash', '-ic', 'echo listo-ok; sleep 30'], meta: { kind: 'action', actionId: 'a1', title: 'VPN' },
  });
  await client.waitOutput(s.sid, /listo-ok/);
  client.send('session.input', { sid: s.sid, data: '\x03' });
  const ex = await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 4000);
  assert.notEqual(ex.code, null);
  const info = (await client.call('sessions.list')).find((x) => x.sid === s.sid);
  assert.equal(info.meta.actionId, 'a1');
});

test('db.*: guardar (sin exponer contraseña), probar, consultar, tablas, skill y borrar', async () => {
  const file = path.join(root, 'proj', 'app.sqlite');
  require('child_process').execFileSync('sqlite3', [file, 'CREATE TABLE t (x INT); INSERT INTO t VALUES (7);']);

  const saved = await client.call('db.save', { conn: { name: 'App Local', engine: 'sqlite', database: file } });
  assert.equal(saved.id, 'app_local');
  assert.equal(saved.password, undefined);
  const list = await client.call('db.list');
  assert.equal(list.conns.length, 1);
  assert.equal(fs.statSync(list.envFile).mode & 0o777, 0o600);

  // editar sin enviar contraseña la conserva (sqlite no guarda contraseña: se prueba con mysql)
  const my = await client.call('db.save', { conn: { name: 'Remota', engine: 'mysql', host: 'db.ejemplo', user: 'lector', password: 'p4ss-secreta' } });
  await client.call('db.save', { conn: { id: my.id, name: 'Remota 2', engine: 'mysql', host: 'db.ejemplo', user: 'lector', password: null } });
  assert.match(fs.readFileSync(list.envFile, 'utf8'), /FRAP_DB_REMOTA_PASSWORD="p4ss-secreta"/);
  assert.equal(JSON.stringify(await client.call('db.list')).includes('p4ss-secreta'), false);
  await client.call('db.delete', { id: my.id });

  assert.ok((await client.call('db.test', { id: 'app_local' })).version);
  const r = await client.call('db.query', { id: 'app_local', sql: 'SELECT x FROM t' });
  assert.deepEqual(r.rows, [['7']]);
  await assert.rejects(client.call('db.query', { id: 'app_local', sql: 'DELETE FROM t' }), /Solo lectura/);
  await assert.rejects(client.call('db.query', { id: 'app_local', sql: 'DELETE FROM t', write: true }), /no permite escritura/);
  assert.deepEqual(await client.call('db.tables', { id: 'app_local' }), [{ name: 't', view: false }]);

  // interruptores: por defecto activa y con uso por IA; desactivada no consulta (pero sí se puede probar)
  assert.equal(saved.enabled, true);
  assert.equal(saved.ai, true);
  const off = await client.call('db.toggle', { id: 'app_local', enabled: false });
  assert.equal(off.enabled, false);
  assert.equal(off.ai, true);
  assert.match(fs.readFileSync(list.envFile, 'utf8'), /FRAP_DB_APP_LOCAL_ENABLED=0/);
  await assert.rejects(client.call('db.query', { id: 'app_local', sql: 'SELECT x FROM t' }), /desactivada/);
  await assert.rejects(client.call('db.tables', { id: 'app_local' }), /desactivada/);
  assert.ok((await client.call('db.test', { id: 'app_local' })).version);
  const noAi = await client.call('db.toggle', { id: 'app_local', enabled: true, ai: false });
  assert.deepEqual([noAi.enabled, noAi.ai], [true, false]);
  // editar sin mandar los interruptores los conserva
  await client.call('db.save', { conn: { id: 'app_local', name: 'App Local', engine: 'sqlite', database: file } });
  assert.equal((await client.call('db.list')).conns[0].ai, false);
  await client.call('db.toggle', { id: 'app_local', ai: true });
  await assert.rejects(client.call('db.toggle', { id: 'nope', ai: true }), /no encontrada/);

  // "Solo lectura": activado por defecto; desactivado permite INSERT/UPDATE/CREATE/ALTER pero nunca eliminaciones
  assert.equal(saved.uiWrite, false);
  assert.deepEqual(await client.call('db.check', { id: 'app_local', sql: 'SELECT x FROM t' }), { write: false });
  await assert.rejects(client.call('db.check', { id: 'app_local', sql: 'UPDATE t SET x = 8' }), /Solo lectura/);
  const rw = await client.call('db.toggle', { id: 'app_local', uiWrite: true });
  assert.equal(rw.uiWrite, true);
  assert.match(fs.readFileSync(list.envFile, 'utf8'), /FRAP_DB_APP_LOCAL_UI_WRITE=1/);
  assert.deepEqual(await client.call('db.check', { id: 'app_local', sql: 'UPDATE t SET x = 8' }), { write: true });
  await assert.rejects(client.call('db.check', { id: 'app_local', sql: 'DELETE FROM t' }), /DELETE/);
  await client.call('db.query', { id: 'app_local', sql: 'UPDATE t SET x = 8; ALTER TABLE t ADD COLUMN y TEXT; CREATE TABLE u (z INT); INSERT INTO u VALUES (1)', write: true });
  assert.deepEqual((await client.call('db.query', { id: 'app_local', sql: 'SELECT x, (SELECT count(*) FROM u) FROM t' })).rows, [['8', '1']]);
  for (const sql of ['DELETE FROM t', 'DROP TABLE u', 'ALTER TABLE t DROP COLUMN y']) {
    await assert.rejects(client.call('db.query', { id: 'app_local', sql, write: true }), /DELETE|DROP|no está permitido/, sql);
  }
  assert.equal((await client.call('db.query', { id: 'app_local', sql: 'SELECT count(*) FROM t' })).rows[0][0], '1');
  // editar sin mandar uiWrite lo conserva
  await client.call('db.save', { conn: { id: 'app_local', name: 'App Local', engine: 'sqlite', database: file } });
  assert.equal((await client.call('db.list')).conns[0].uiWrite, true);
  await client.call('db.toggle', { id: 'app_local', uiWrite: false });
  await assert.rejects(client.call('db.query', { id: 'app_local', sql: 'UPDATE t SET x = 9', write: true }), /no permite escritura/);

  // sqlite fuera de FRAP_FS_ROOT se rechaza
  await assert.rejects(client.call('db.save', { conn: { name: 'x', engine: 'sqlite', database: '/etc/x.db' } }), /fuera/);

  const skills = await client.call('db.installSkill', { tools: ['claude'] });
  assert.equal(skills.length, 1);
  assert.match(fs.readFileSync(skills[0], 'utf8'), /frap-db\.js/);
  assert.equal((await client.call('db.list')).skills.claude, true);

  await client.call('db.delete', { id: 'app_local' });
  assert.equal((await client.call('db.list')).conns.length, 0);
});

test('música: /yt-player sirve el relé de YouTube y music.ytInfo valida el ID', async () => {
  const body = await new Promise((resolve, reject) => {
    require('http').get(`http://127.0.0.1:${port}/yt-player`, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], d }));
    }).on('error', reject);
  });
  assert.equal(body.status, 200);
  assert.match(body.type, /text\/html/);
  assert.match(body.d, /youtube\.com\/iframe_api/);
  assert.match(body.d, /e\.source !== parent/, 'el relé solo debe aceptar mensajes de la ventana padre');
  await assert.rejects(client.call('music.ytInfo', { id: 'no-valido!' }), /inválido/);
  // el Origin http del relé no puede abrir el WebSocket del bridge
  await assert.rejects(ws.connect(port, `/?token=${TOKEN}`, { Origin: `http://127.0.0.1:${port}` }), { status: 403 });
});

test('git.run: flujo status → add → commit → checkout -b, errores y lista blanca', async () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => client.call('git.run', { cwd: repo, args });
  assert.equal((await git('init', '-b', 'main')).code, 0);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hola\n');
  assert.match((await git('status', '--porcelain=v1', '-b')).stdout, /\?\? a\.txt/);
  assert.equal((await git('add', '--', 'a.txt')).code, 0);
  assert.match((await git('status', '--porcelain=v1')).stdout, /^A {2}a\.txt/m);
  const c = await git('commit', '-m', 'primero');
  assert.equal(c.code, 0, c.stderr);
  assert.equal((await git('checkout', '-b', 'feature/x')).code, 0);
  assert.equal((await git('rev-parse', '--abbrev-ref', 'HEAD')).stdout.trim(), 'feature/x');
  assert.match((await git('log', '-n', '1', '--pretty=format:%s')).stdout, /primero/);
  // errores de git vuelven como code != 0 con stderr, no como excepción
  const bad = await git('checkout', 'no-existe');
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /no-existe/);
  // lista blanca y opciones peligrosas
  await assert.rejects(git('config', 'user.name', 'x'), /no permitido/);
  await assert.rejects(git('-c', 'core.sshCommand=touch /tmp/pwn', 'fetch'), /no permitida/);
  await assert.rejects(git('push', '--receive-pack=touch /tmp/pwn'), /no permitida/);
  await assert.rejects(client.call('git.run', { cwd: '/etc', args: ['status'] }), /fuera/);
});

test('persistencia: las terminales sobreviven a reiniciar el bridge (historial, entrada y meta)', async () => {
  const home = path.join(root, 'persist-cfg');
  const start = () => new Promise((resolve, reject) => {
    const b = fork(path.join(__dirname, '..', 'bridge', 'frap-bridge.js'), [], {
      env: { ...process.env, FRAP_PORT: '0', FRAP_TOKEN: TOKEN, FRAP_HOME: home, FRAP_FS_ROOT: root, FRAP_LOCAL: path.join(root, 'local'), FRAP_QUIET: '1', SHELL: '/bin/sh', HOME: root },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    b.on('message', async (m) => {
      if (!m.ready) return;
      try { resolve({ b, c: rpcClient(await ws.connect(m.port, `/?token=${TOKEN}`, { Origin: 'null' })) }); } catch (e) { reject(e); }
    });
    b.on('error', reject);
  });
  const stop = (b) => new Promise((r) => { b.once('exit', r); b.kill('SIGTERM'); });

  let { b, c } = await start();
  const s = await c.call('session.create', { cwd: root, meta: { projectId: 'p1', title: 'larga', kind: 'claude' } });
  c.send('session.input', { sid: s.sid, data: 'echo antes-$((20+1))\r' });
  await c.waitOutput(s.sid, /antes-21/);
  await c.call('session.meta', { sid: s.sid, meta: { title: 'renombrada' } });
  await stop(b); // reiniciar el bridge

  ({ b, c } = await start());
  try {
    const list = await c.call('sessions.list');
    const again = list.find((x) => x.sid === s.sid);
    assert.ok(again, 'la sesión debe seguir viva tras reiniciar el bridge');
    assert.equal(again.alive, true);
    assert.equal(again.meta.title, 'renombrada');
    assert.equal(again.meta.projectId, 'p1');
    const att = await c.call('session.attach', { sid: s.sid });
    assert.match(att.buffer, /antes-21/, 'el historial se conserva');
    c.send('session.input', { sid: s.sid, data: 'echo despues-$((40+2))\r' });
    await c.waitOutput(s.sid, /despues-42/);
    // botón limpiar: el historial se vacía en el bridge y en la sesión (no vuelve al reiniciar el bridge)
    assert.equal(await c.call('session.clear', { sid: s.sid }), true);
    assert.doesNotMatch((await c.call('session.attach', { sid: s.sid })).buffer, /antes-21|despues-42/);
    c.send('session.input', { sid: s.sid, data: 'echo tras-$((1+2))-limpiar\r' });
    await c.waitOutput(s.sid, /tras-3-limpiar/);
    await assert.rejects(c.call('session.clear', { sid: 'no-existe' }));
  } finally {
    await stop(b);
  }
  ({ b, c } = await start());
  try {
    const att = await c.call('session.attach', { sid: s.sid });
    assert.match(att.buffer, /tras-3-limpiar/, 'lo nuevo sí se conserva');
    assert.doesNotMatch(att.buffer, /antes-21|despues-42/, 'lo limpiado no vuelve tras reiniciar el bridge');
    await c.call('session.kill', { sid: s.sid });
    const ex = await c.waitFor((e) => e.ev === 'exit' && e.sid === s.sid);
    assert.equal(typeof ex.code, 'number');
  } finally {
    await stop(b);
  }
  // con la sesión terminada, un bridge nuevo ya no la ve
  ({ b, c } = await start());
  try {
    assert.equal((await c.call('sessions.list')).some((x) => x.sid === s.sid), false);
  } finally { await stop(b); }
});

test('paths.check y open.editor: rutas detectadas en la terminal', async () => {
  const dir = path.join(root, 'proj', 'salida');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'backfill.sql');
  fs.writeFileSync(file, 'select 1;\n');
  const found = await client.call('paths.check', {
    cwd: path.join(root, 'proj'),
    paths: [file, 'salida/backfill.sql', '~/proj/salida', 'no/existe.txt', '/etc/passwd'],
  });
  assert.deepEqual(found.map((f) => [f.input, f.path, f.dir]), [
    [file, file, false],
    ['salida/backfill.sql', file, false],
    ['~/proj/salida', dir, true],
  ]);
  // "editor" de prueba: un comando que existe y termina enseguida
  const r = await client.call('open.editor', { path: file, line: 12, col: 3, editor: 'true' });
  assert.equal(r.opened, file);
  await assert.rejects(client.call('open.editor', { path: file, editor: 'no-existe-este-editor' }), /No se encontró/);
  await assert.rejects(client.call('open.editor', { path: file, editor: 'code; rm -rf ~' }), /inválido/);
  await assert.rejects(client.call('open.editor', { path: '/etc/passwd' }), /fuera/);
  await assert.rejects(client.call('open.editor', { path: path.join(root, 'nada.txt'), editor: 'true' }), /No existe/);
});

test('ssh.*: guardar sin exponer contraseña, validar, probar, conectar con askpass, interruptores y skill', async () => {
  const saved = await client.call('ssh.save', { host: { name: 'Servidor App', host: '10.0.0.9', port: '2222', user: 'lector', password: 'cl4ve "ssh"' } });
  assert.equal(saved.id, 'servidor_app');
  assert.equal(saved.password, undefined);
  assert.equal(saved.hasPassword, true);
  assert.deepEqual([saved.enabled, saved.ai], [true, false]); // uso por IA apagado por defecto
  const list = await client.call('ssh.list');
  assert.equal(fs.statSync(list.envFile).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(list).includes('cl4ve'), false);
  assert.ok(list.client.endsWith(path.join('fakebin', 'ssh')));

  // inyección de opciones en host/usuario
  await assert.rejects(client.call('ssh.save', { host: { name: 'x', host: '-oProxyCommand=touch /tmp/pwn', user: 'a' } }), /Host inválido/);
  await assert.rejects(client.call('ssh.save', { host: { name: 'x', host: 'h', user: '-oX' } }), /Usuario inválido/);
  await assert.rejects(client.call('ssh.save', { host: { name: 'x', host: 'h', user: 'a b' } }), /Usuario inválido/);
  await assert.rejects(client.call('ssh.save', { host: { name: 'x', host: 'h', user: 'a', dir: 'relativa' } }), /Ruta inicial inválida/);

  // editar sin contraseña la conserva
  await client.call('ssh.save', { host: { id: 'servidor_app', name: 'Servidor App', host: '10.0.0.9', port: '2222', user: 'lector', password: null } });
  assert.match(fs.readFileSync(list.envFile, 'utf8'), /FRAP_SSH_SERVIDOR_APP_PASSWORD="cl4ve \\"ssh\\""/);

  const t = await client.call('ssh.test', { id: 'servidor_app' });
  assert.equal(t.system, 'Linux falso 6.0');
  // formulario sin guardar con contraseña escrita
  assert.ok((await client.call('ssh.test', { host: { name: 'Nuevo', host: 'otro', user: 'u', password: 'x' } })).ms >= 0);

  const s = await client.call('ssh.connect', { id: 'servidor_app', cols: 80, rows: 24 });
  assert.equal(s.meta.kind, 'ssh');
  assert.equal(s.meta.sshId, 'servidor_app');
  const out = await client.waitOutput(s.sid, /HOSTKEY:\d/);
  assert.match(out, /-p 2222/);
  assert.match(out, /-- lector@10\.0\.0\.9/);
  assert.match(out, /PASS:cl4ve "ssh"/); // askpass la lee del .env por id
  assert.match(out, /HOSTKEY:1/); // otras preguntas no se responden
  await client.call('session.kill', { sid: s.sid }).catch(() => {});

  // ruta inicial: se guarda, se conserva al editar sin enviarla y ssh entra con cd antes de la shell
  const withDir = await client.call('ssh.save', { host: { id: 'servidor_app', name: 'Servidor App', host: '10.0.0.9', port: '2222', user: 'lector', password: null, dir: '/var/www/mi app/' } });
  assert.equal(withDir.dir, '/var/www/mi app');
  assert.equal((await client.call('ssh.save', { host: { id: 'servidor_app', name: 'Servidor App', host: '10.0.0.9', port: '2222', user: 'lector', password: null } })).dir, '/var/www/mi app');
  assert.match(fs.readFileSync(list.envFile, 'utf8'), /FRAP_SSH_SERVIDOR_APP_DIR="\/var\/www\/mi app"/);
  const sd = await client.call('ssh.connect', { id: 'servidor_app', cols: 80, rows: 24 });
  const outd = await client.waitOutput(sd.sid, /HOSTKEY:\d/);
  assert.match(outd, /-t -- lector@10\.0\.0\.9 cd '\/var\/www\/mi app' \|\|/);
  await client.call('session.kill', { sid: sd.sid }).catch(() => {});

  const off = await client.call('ssh.toggle', { id: 'servidor_app', enabled: false });
  assert.equal(off.enabled, false);
  await assert.rejects(client.call('ssh.connect', { id: 'servidor_app' }), /desactivado/);
  const ai = await client.call('ssh.toggle', { id: 'servidor_app', enabled: true, ai: true });
  assert.deepEqual([ai.enabled, ai.ai], [true, true]);

  const skills = await client.call('ssh.installSkill', { tools: ['claude'] });
  assert.match(fs.readFileSync(skills[0], 'utf8'), /frap-ssh\.js/);
  assert.equal((await client.call('ssh.list')).skills.claude, true);
  await client.call('ssh.delete', { id: 'servidor_app' });
  assert.equal((await client.call('ssh.list')).hosts.length, 0);
});

test('sftp.*: listar, subir, descargar, carpetas, renombrar, borrar y límites locales', { skip: !SFTP_SERVER || !HAS_SFTP }, async () => {
  await client.call('ssh.save', { host: { name: 'Archivos', host: '10.0.0.7', port: '2200', user: 'ops', password: 'pw "sftp"' } });
  const rem = path.join(root, 'remoto');
  const loc = path.join(root, 'proj', 'sftp-local');
  fs.mkdirSync(path.join(rem, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(loc, 'carpeta'), { recursive: true });
  fs.writeFileSync(path.join(rem, 'hola mundo.txt'), 'hola');
  fs.writeFileSync(path.join(loc, 'subir *.txt'), 'arriba');
  fs.writeFileSync(path.join(loc, 'carpeta', 'x.txt'), 'x');

  const l = await client.call('sftp.list', { id: 'archivos', path: rem });
  assert.equal(l.path, rem);
  assert.equal(l.parent, path.dirname(rem));
  assert.deepEqual(l.entries.map((e) => [e.name, e.dir]), [['sub', true], ['hola mundo.txt', false]]);
  const log = fs.readFileSync(path.join(root, 'sftp.log'), 'utf8');
  assert.match(log, /-oPort 2200/);
  assert.match(log, /-l ops/);
  assert.match(log, /pw "sftp"/); // la contraseña llega por askpass, no por argv
  assert.equal((await client.call('sftp.list', { id: 'archivos' })).path.length > 0, true); // sin ruta: carpeta de inicio
  // ruta inicial: sin path, abre ahí; si no existe, vuelve al home con startError
  await client.call('ssh.save', { host: { id: 'archivos', name: 'Archivos', host: '10.0.0.7', port: '2200', user: 'ops', password: null, dir: `${rem}/sub` } });
  const sl = await client.call('sftp.list', { id: 'archivos' });
  assert.equal(sl.path, path.join(rem, 'sub'));
  assert.equal(sl.startError, '');
  assert.equal((await client.call('sftp.list', { id: 'archivos', path: rem })).path, rem); // con path explícito manda el path
  await client.call('ssh.save', { host: { id: 'archivos', name: 'Archivos', host: '10.0.0.7', port: '2200', user: 'ops', password: null, dir: `${rem}/no existe` } });
  const nf = await client.call('sftp.list', { id: 'archivos' });
  assert.match(nf.startError, /no existe/);
  assert.notEqual(nf.path, `${rem}/no existe`);
  await client.call('ssh.save', { host: { id: 'archivos', name: 'Archivos', host: '10.0.0.7', port: '2200', user: 'ops', password: null, dir: '' } });

  await client.call('sftp.get', { id: 'archivos', remote: `${rem}/hola mundo.txt`, local: path.join(loc, 'bajado.txt') });
  assert.equal(fs.readFileSync(path.join(loc, 'bajado.txt'), 'utf8'), 'hola');
  await client.call('sftp.put', { id: 'archivos', local: path.join(loc, 'subir *.txt'), remote: `${rem}/sub/subir *.txt` });
  assert.equal(fs.readFileSync(path.join(rem, 'sub', 'subir *.txt'), 'utf8'), 'arriba');
  await client.call('sftp.put', { id: 'archivos', local: path.join(loc, 'carpeta'), remote: `${rem}/carpeta` });
  assert.equal(fs.readFileSync(path.join(rem, 'carpeta', 'x.txt'), 'utf8'), 'x');
  await client.call('sftp.get', { id: 'archivos', remote: `${rem}/sub`, local: path.join(loc, 'sub-bajada'), dir: true });
  assert.equal(fs.readFileSync(path.join(loc, 'sub-bajada', 'subir *.txt'), 'utf8'), 'arriba');

  await client.call('sftp.mkdir', { id: 'archivos', path: `${rem}/nueva` });
  await client.call('sftp.rename', { id: 'archivos', from: `${rem}/nueva`, to: `${rem}/renombrada` });
  assert.ok(fs.statSync(path.join(rem, 'renombrada')).isDirectory());
  await client.call('sftp.remove', { id: 'archivos', path: `${rem}/renombrada`, dir: true });
  await client.call('sftp.remove', { id: 'archivos', path: `${rem}/hola mundo.txt` });
  assert.deepEqual(fs.readdirSync(rem).sort(), ['carpeta', 'sub']);
  // nunca borra carpetas con contenido
  await assert.rejects(client.call('sftp.remove', { id: 'archivos', path: `${rem}/carpeta`, dir: true }), /./);
  assert.ok(fs.existsSync(path.join(rem, 'carpeta', 'x.txt')));

  // límites: local fuera de FRAP_FS_ROOT (también vía enlace simbólico), rutas remotas relativas o con saltos de línea
  await assert.rejects(client.call('sftp.get', { id: 'archivos', remote: `${rem}/sub/subir *.txt`, local: '/etc/frap-x' }), /fuera/);
  await assert.rejects(client.call('sftp.put', { id: 'archivos', local: '/etc/hostname', remote: `${rem}/h` }), /fuera/);
  fs.symlinkSync('/etc', path.join(loc, 'enlace'));
  await assert.rejects(client.call('sftp.put', { id: 'archivos', local: path.join(loc, 'enlace', 'hostname'), remote: `${rem}/h` }), /fuera/);
  await assert.rejects(client.call('sftp.get', { id: 'archivos', remote: `${rem}/sub/subir *.txt`, local: path.join(loc, 'enlace', 'x') }), /fuera/);
  await assert.rejects(client.call('sftp.list', { id: 'archivos', path: 'relativa' }), /inválida/);
  await assert.rejects(client.call('sftp.mkdir', { id: 'archivos', path: `${rem}/a\nput /etc/passwd /tmp/x` }), /inválida/);
  await assert.rejects(client.call('sftp.remove', { id: 'archivos', path: '/' }), /raíz/);
  assert.equal(await client.call('sftp.cancel', { tid: 'no-existe' }), false);

  await client.call('ssh.toggle', { id: 'archivos', enabled: false });
  await assert.rejects(client.call('sftp.list', { id: 'archivos', path: rem }), /desactivado/);
  await client.call('ssh.delete', { id: 'archivos' });
});

test('notes.*: skill frap-notes (estado e instalación) y NOTES.md con fs.write/fs.read', async () => {
  assert.deepEqual(await client.call('notes.skill'), { claude: false, codex: false });
  const files = await client.call('notes.installSkill', {});
  assert.deepEqual(files, [path.join(root, '.claude', 'skills', 'frap-notes', 'SKILL.md'), path.join(root, '.codex', 'skills', 'frap-notes', 'SKILL.md')]);
  const text = fs.readFileSync(files[0], 'utf8');
  assert.match(text, /^---\nname: frap-notes\ndescription: .*guarda esto en notas.*lee las notas/m);
  assert.match(text, /NOTES\.md/);
  assert.match(text, /\/NOTES\.md/); // indica el .gitignore
  assert.match(text, /## AAAA-MM-DD — <tema corto> · <ícono> <sesión>/);
  assert.match(text, /frap-team\.js sesion/);
  // la IA obtiene el ícono y el nombre de su sesión de FRAP
  const cli = path.join(__dirname, '..', 'bridge', 'frap-team.js');
  const s = await client.call('session.create', { cwd: root, cmd: [process.execPath, cli, 'sesion'], meta: { kind: 'claude', title: 'AVE-1601 transportadoras QA', named: true, icon: '@shopify' } });
  await client.waitOutput(s.sid, /🛍️ AVE-1601 transportadoras QA/);
  await client.waitFor((e) => e.ev === 'exit' && e.sid === s.sid, 8000).catch(() => {});
  await client.call('session.kill', { sid: s.sid }).catch(() => {});
  assert.deepEqual(await client.call('notes.skill'), { claude: true, codex: true });
  assert.deepEqual(await client.call('notes.installSkill', { tools: ['nada'] }), []);
  // la vista edita NOTES.md con fs.*: dentro de FRAP_FS_ROOT sí, fuera no
  const notes = path.join(root, 'proj', 'NOTES.md');
  await client.call('fs.write', { path: notes, content: '# Notas\n' });
  assert.equal((await client.call('fs.read', { path: notes })).content, '# Notas\n');
  await assert.rejects(client.call('fs.write', { path: '/etc/NOTES.md', content: 'x' }), /fuera/);
});

test('voice.*: estado, transcripción con whisper.cpp (falso), limpieza del audio y validaciones', async () => {
  // sin binario ni modelo: no está listo y explica cómo instalarlo
  const st0 = await client.call('voice.status');
  assert.equal(st0.ready, false);
  assert.match(st0.install, /install-whisper\.sh/);
  assert.equal(st0.dir, path.join(root, 'cfg', 'whisper'));
  // WAV mínimo: cabecera de 44 bytes + 0,1 s de silencio a 16 kHz mono 16 bits
  const wav = Buffer.alloc(44 + 3200);
  wav.write('RIFF', 0, 'latin1'); wav.writeUInt32LE(36 + 3200, 4); wav.write('WAVE', 8, 'latin1');
  wav.write('fmt ', 12, 'latin1'); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'latin1'); wav.writeUInt32LE(3200, 40);
  const audio = wav.toString('base64');
  await assert.rejects(client.call('voice.transcribe', { audio }), /Falta whisper/);

  // whisper-cli falso: deja sus argumentos y si el archivo era un WAV, y responde como whisper.cpp con -nt
  const log = path.join(root, 'whisper.log');
  fs.writeFileSync(path.join(root, 'fakebin', 'whisper-cli'), `#!/bin/sh
echo "$*" > "${log}"
while [ $# -gt 0 ]; do [ "$1" = -f ] && head -c 4 "$2" >> "${log}"; shift; done
printf ' Hola mundo.\\n [BLANK_AUDIO]\\n Segunda línea.\\n'
`, { mode: 0o755 });
  fs.mkdirSync(path.join(root, 'cfg', 'whisper'), { recursive: true });
  fs.writeFileSync(path.join(root, 'cfg', 'whisper', 'ggml-tiny.bin'), 'x');
  fs.writeFileSync(path.join(root, 'cfg', 'whisper', 'ggml-base.bin'), 'x');
  const st = await client.call('voice.status');
  assert.equal(st.ready, true);
  assert.equal(st.model, path.join(root, 'cfg', 'whisper', 'ggml-base.bin')); // base antes que tiny

  const r = await client.call('voice.transcribe', { audio, lang: 'es' });
  assert.equal(r.text, 'Hola mundo. Segunda línea.');
  const args = fs.readFileSync(log, 'utf8');
  assert.match(args, /-m \S+ggml-base\.bin -f (\S+voz\.wav) -l es -nt -np -t \d/);
  assert.match(args, /RIFF/); // recibió el WAV
  const tmpWav = args.match(/-f (\S+voz\.wav)/)[1];
  assert.equal(fs.existsSync(path.dirname(tmpWav)), false); // el audio se borra al terminar
  assert.equal((await client.call('voice.transcribe', { audio, lang: 'auto' })).text, 'Hola mundo. Segunda línea.');

  await assert.rejects(client.call('voice.transcribe', { audio, lang: 'es; rm -rf /' }), /Idioma inválido/);
  await assert.rejects(client.call('voice.transcribe', { audio: Buffer.from('no es audio').toString('base64') }), /WAV/);
  await assert.rejects(client.call('voice.transcribe', {}), /Sin audio/);
});

test('tts.*: lee con spd-say (falso), una lectura a la vez, stop y validaciones', async () => {
  const fake = path.join(root, 'fakebin', 'spd-say');
  const log = path.join(root, 'spd.log');
  const st0 = await client.call('tts.status');
  if (!st0.ready) await assert.rejects(client.call('tts.speak', { text: 'hola' }), /speech-dispatcher/);
  // spd-say falso: anota sus argumentos (uno por línea); con -w "habla" 5 s
  fs.writeFileSync(fake, `#!/bin/sh
for a in "$@"; do printf '%s\\n' "$a"; done >> "${log}"
echo --- >> "${log}"
[ "$1" = -w ] && sleep 5
exit 0
`, { mode: 0o755 });
  try {
    assert.equal((await client.call('tts.status')).ready, true);
    await assert.rejects(client.call('tts.speak', { text: '   ' }), /Sin texto/);
    await assert.rejects(client.call('tts.speak', { text: 'hola', lang: 'es; rm -rf /' }), /Idioma inválido/);
    // el texto va tras "--": aunque empiece por "-" no es una opción
    const first = client.call('tts.speak', { text: '-x hola\u0007 mundo', lang: 'es', rate: 500 });
    await new Promise((r) => setTimeout(r, 300));
    // una segunda lectura corta la primera
    const second = client.call('tts.speak', { text: 'segunda', lang: 'es' });
    assert.deepEqual(await first, { done: true, stopped: true });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await client.call('tts.stop'), true);
    assert.deepEqual(await second, { done: true, stopped: true });
    assert.equal(await client.call('tts.stop'), false); // nada que detener
    await new Promise((r) => setTimeout(r, 200));
    const calls = fs.readFileSync(log, 'utf8').split('---\n').filter(Boolean).map((c) => c.split('\n').filter(Boolean));
    assert.deepEqual(calls[0], ['-w', '-l', 'es', '-r', '100', '--', '-x hola  mundo']);
    assert.ok(calls.some((c) => c.join(' ') === '-S'), 'stop calla la voz con -S');
    assert.ok(calls.some((c) => c[c.length - 1] === 'segunda'));
  } finally {
    fs.rmSync(fake, { force: true });
  }
});

test('tts.synth: voz de Piper (falso) → WAV en base64, voz elegida, validaciones y limpieza', async () => {
  const st0 = await client.call('tts.status');
  assert.equal(st0.piper, false);
  assert.match(st0.piperInstall, /install-piper\.sh/);
  await assert.rejects(client.call('tts.synth', { text: 'hola' }), /Falta Piper/);
  const dir = path.join(root, 'cfg', 'piper');
  fs.mkdirSync(path.join(dir, 'piper'), { recursive: true });
  const log = path.join(root, 'piper.log');
  // piper falso: anota argumentos, carpeta y el texto de stdin; escribe un "WAV" en --output_file
  fs.writeFileSync(path.join(dir, 'piper', 'piper'), `#!/bin/sh
out=""; prev=""
for a in "$@"; do [ "$prev" = --output_file ] && out="$a"; prev="$a"; done
{ echo "$*"; pwd; cat; } > "${log}"
printf 'RIFF....WAVEfmt ' > "$out"; head -c 64 /dev/zero >> "$out"
`, { mode: 0o755 });
  for (const v of ['es_AR-daniela-high', 'es_MX-claude-high']) {
    fs.writeFileSync(path.join(dir, `${v}.onnx`), 'x');
    fs.writeFileSync(path.join(dir, `${v}.onnx.json`), '{}');
  }
  fs.writeFileSync(path.join(dir, 'es_ES-roto.onnx'), 'x'); // sin .json: no cuenta
  assert.equal((await client.call('tts.status')).voice, 'es_AR-daniela-high'); // la primera
  fs.writeFileSync(path.join(dir, 'voz'), 'es_MX-claude-high\n');
  const st = await client.call('tts.status');
  assert.equal(st.piper, true);
  assert.equal(st.voice, 'es_MX-claude-high');

  const r = await client.call('tts.synth', { text: 'Hola\n  mundo\u0007', speed: 9 });
  assert.equal(Buffer.from(r.audio, 'base64').toString('latin1', 0, 4), 'RIFF');
  const [args, cwd, input] = fs.readFileSync(log, 'utf8').split('\n');
  assert.match(args, /^--model \S+es_MX-claude-high\.onnx --output_file (\S+voz\.wav) --length_scale 0\.500$/);
  assert.equal(cwd, path.join(dir, 'piper'));
  assert.equal(input, 'Hola mundo');
  assert.equal(fs.existsSync(path.dirname(args.match(/--output_file (\S+)/)[1])), false); // se borra el tmp
  await assert.rejects(client.call('tts.synth', { text: ' ' }), /Sin texto/);
  await assert.rejects(client.call('tts.synth', { text: 'a'.repeat(2001) }), /demasiado largo/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('avisos de agentes: $FRAP_NOTIFY → evento notice, sessions.list lo incluye y session.seen lo borra', async () => {
  const s = await client.call('session.create', {
    cwd: root, cmd: ['/bin/sh', '-c', 'echo "waiting Claude espera tu respuesta" >> "$FRAP_NOTIFY"; sleep 0.3; echo done >> "$FRAP_NOTIFY"; sleep 5'],
  });
  const w = await client.waitFor((e) => e.ev === 'notice' && e.sid === s.sid && e.notice && e.notice.kind === 'waiting');
  assert.equal(w.notice.msg, 'Claude espera tu respuesta');
  await client.waitFor((e) => e.ev === 'notice' && e.sid === s.sid && e.notice && e.notice.kind === 'done');
  assert.equal((await client.call('sessions.list')).find((x) => x.sid === s.sid).notice.kind, 'done');
  await client.call('session.seen', { sid: s.sid });
  assert.equal((await client.call('sessions.list')).find((x) => x.sid === s.sid).notice, null);
  await client.call('session.kill', { sid: s.sid });
});

test('export.creds / import.creds: sin clave no salen contraseñas; con clave van cifradas y se restauran', async () => {
  await client.call('db.save', { conn: { name: 'Exp BD', engine: 'mysql', host: 'db.local', user: 'lector', password: 'pw-bd-1', ai: false } });
  await client.call('ssh.save', { host: { name: 'Exp SSH', host: '10.1.1.1', user: 'ops', password: 'pw-ssh-2', ai: true } });

  const plain = await client.call('export.creds', { db: ['exp_bd'], ssh: ['exp_ssh'] });
  assert.equal(plain.secrets, undefined);
  assert.equal(JSON.stringify(plain).includes('pw-'), false);
  assert.equal(plain.db[0].ai, false);

  await assert.rejects(client.call('export.creds', { db: ['exp_bd'], passphrase: '123' }), /al menos 6/);
  const sealed = await client.call('export.creds', { db: ['exp_bd'], ssh: ['exp_ssh'], passphrase: 'clave-larga' });
  assert.equal(JSON.stringify(sealed).includes('pw-'), false);
  assert.equal(sealed.secrets.alg, 'aes-256-gcm');

  // se borran y se importan de nuevo
  await client.call('db.delete', { id: 'exp_bd' });
  await client.call('ssh.delete', { id: 'exp_ssh' });
  await assert.rejects(client.call('import.creds', { ...sealed, passphrase: 'otra-clave' }), /Clave incorrecta/);
  const r = await client.call('import.creds', { ...sealed, passphrase: 'clave-larga' });
  assert.deepEqual([r.db, r.ssh, r.errors], [1, 1, []]);
  const cfg = path.join(root, 'cfg');
  assert.match(fs.readFileSync(path.join(cfg, 'databases.env'), 'utf8'), /FRAP_DB_EXP_BD_PASSWORD="pw-bd-1"/);
  assert.match(fs.readFileSync(path.join(cfg, 'ssh.env'), 'utf8'), /FRAP_SSH_EXP_SSH_PASSWORD="pw-ssh-2"/);
  assert.equal((await client.call('db.list')).conns.find((c) => c.id === 'exp_bd').ai, false);

  // sin clave: se importa y conserva la contraseña que ya había
  const again = await client.call('import.creds', { db: [{ ...sealed.db[0], host: 'db2.local' }], secrets: sealed.secrets });
  assert.equal(again.db, 1);
  const env = fs.readFileSync(path.join(cfg, 'databases.env'), 'utf8');
  assert.match(env, /FRAP_DB_EXP_BD_HOST="db2.local"/);
  assert.match(env, /FRAP_DB_EXP_BD_PASSWORD="pw-bd-1"/);
  // inválidos se reportan sin romper el resto
  const bad = await client.call('import.creds', { ssh: [{ id: 'malo', name: 'Malo', host: '-oProxyCommand=x', user: 'u' }] });
  assert.equal(bad.ssh, 0);
  assert.match(bad.errors[0], /Host inválido/);
  await client.call('db.delete', { id: 'exp_bd' });
  await client.call('ssh.delete', { id: 'exp_ssh' });
});

test('issues.* y local.*: carpeta local/issues, skill frap-issues, importar carpeta y zip de local/', async () => {
  const local = path.join(root, 'local');
  // crear: plantillas, id en mayúsculas, idempotente, id inválido
  const c = await client.call('issues.create', { id: 'ave-303', title: 'Visor | seguro\nde logs' });
  assert.equal(c.id, 'AVE-303');
  assert.equal(c.created, true);
  assert.equal(c.dir, path.join(local, 'issues', 'AVE-303'));
  assert.match(fs.readFileSync(path.join(c.dir, 'issue.md'), 'utf8'), /^# AVE-303 — Visor \| seguro de logs$/m);
  assert.ok(fs.existsSync(path.join(c.dir, 'changelog.md')) && fs.existsSync(path.join(c.dir, 'status.md')) && !fs.existsSync(path.join(c.dir, 'final.md')));
  assert.equal((await client.call('issues.create', { id: 'AVE-303' })).created, false);
  await assert.rejects(client.call('issues.create', { id: '../x-1' }), /inválido/);
  await assert.rejects(client.call('issues.create', { id: 'AVE-1/../../x' }), /inválido/);
  assert.match(fs.readFileSync(path.join(local, '.gitignore'), 'utf8'), /^\*$/m);
  // listar: estado, pendientes por enviar y cerrada
  fs.appendFileSync(path.join(c.dir, 'status.md'), '- Comentario de avance\n- [x] ya enviado\n- Pasar a In Review\n');
  await client.call('issues.create', { id: 'AVE-1', title: 'Otra' });
  fs.writeFileSync(path.join(local, 'issues', 'AVE-1', 'final.md'), '# Cierre');
  const l = await client.call('issues.list');
  const a = l.issues.find((i) => i.id === 'AVE-303');
  assert.equal(a.title, 'Visor | seguro de logs');
  assert.equal(a.estado, 'En curso');
  assert.equal(a.pending, 2);
  assert.equal(a.closed, false);
  assert.equal(l.issues.find((i) => i.id === 'AVE-1').closed, true);
  // prioridad: formato de Linear en issue.md, venga o no de Linear
  assert.equal(a.priority, 'none'); // plantilla de Linear sin llenar
  const md303 = path.join(c.dir, 'issue.md');
  fs.writeFileSync(md303, fs.readFileSync(md303, 'utf8').replace(/^- \*\*Prioridad:\*\*.*$/m, '- **Prioridad:** High'));
  assert.equal((await client.call('issues.list')).issues.find((i) => i.id === 'AVE-303').priority, 'high');
  assert.deepEqual(await client.call('issues.setPriority', { id: 'ave-303', priority: 'urgente' }), { id: 'AVE-303', priority: 'urgent', label: 'Urgent' });
  assert.match(fs.readFileSync(md303, 'utf8'), /^- \*\*Prioridad:\*\* Urgent$/m);
  assert.equal(fs.readFileSync(md303, 'utf8').match(/Prioridad/g).length, 1);
  await assert.rejects(client.call('issues.setPriority', { id: 'AVE-303', priority: 'altísima' }), /Prioridad inválida/);
  await assert.rejects(client.call('issues.setPriority', { id: 'AVE-999', priority: 'low' }), /No existe/);
  // issue local (sin tracker): prefijo → número siguiente, con prioridad
  const loc = await client.call('issues.create', { id: 'LOCAL', title: 'Tarea interna', priority: 'media', local: true });
  assert.equal(loc.id, 'LOCAL-1');
  const locMd = fs.readFileSync(path.join(loc.dir, 'issue.md'), 'utf8');
  assert.match(locMd, /^- \*\*Prioridad:\*\* Medium$/m);
  assert.match(locMd, /Issue local \(sin tracker\)/);
  assert.equal((await client.call('issues.create', { id: 'local', title: 'Otra' })).id, 'LOCAL-2');
  assert.equal((await client.call('issues.list')).issues.find((i) => i.id === 'LOCAL-2').priority, 'none');
  await assert.rejects(client.call('issues.create', { id: 'LOCAL', priority: 'x' }), /Prioridad inválida/);
  // CLI para agentes
  const { execFileSync } = require('child_process');
  const cli = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-issues.js'), ...args], { env: { ...process.env, FRAP_LOCAL: local }, encoding: 'utf8' });
  assert.match(cli('new', 'ENG-7', 'Desde', 'la', 'CLI'), /Creada/);
  assert.match(cli('new', 'ENG-7'), /ya existe/);
  const lst = cli('list');
  assert.match(lst, /AVE-303\tUrgent\tactiva\tEn curso\t📤 2 por enviar\tVisor/);
  assert.ok(lst.indexOf('AVE-303') < lst.indexOf('LOCAL-1') && lst.indexOf('LOCAL-1') < lst.indexOf('LOCAL-2'), 'ordenada por prioridad');
  assert.doesNotMatch(lst, /AVE-1\t/);
  assert.match(cli('list', '--all'), /AVE-1\tNo priority\tcerrada/);
  // In Review en Linear: cuenta como cerrada en local (estado «en revisión»); «pendiente de revisión» no
  const rev = await client.call('issues.create', { id: 'AVE-77', title: 'En revisión' });
  fs.writeFileSync(path.join(rev.dir, 'status.md'), '- **Estado general:** 👀 In Review en Linear — falta la aprobación\n');
  const pend = await client.call('issues.create', { id: 'AVE-78', title: 'Sigue activa' });
  fs.writeFileSync(path.join(pend.dir, 'status.md'), '- **Estado general:** En curso — pendiente de revisión del código\n');
  const li = (await client.call('issues.list')).issues;
  const i77 = li.find((x) => x.id === 'AVE-77');
  assert.equal(i77.review, true);
  assert.equal(i77.closed, true);
  assert.equal(li.find((x) => x.id === 'AVE-78').closed, false);
  assert.doesNotMatch(cli('list'), /AVE-77\t/);
  assert.match(cli('list', '--all'), /AVE-77\t[^\t]+\ten revisión\t/);
  assert.match(cli('new', 'INT', 'Interna', '--prioridad', 'baja'), /Creada INT-1 .*Prioridad: Low/);
  assert.match(cli('priority', 'INT-1', 'high'), /INT-1: prioridad High/);
  // importar carpeta (acepta la que contiene "issues"), sin pisar existentes
  const old = path.join(root, 'harness');
  fs.mkdirSync(path.join(old, 'issues', 'AVE-9'), { recursive: true });
  fs.writeFileSync(path.join(old, 'issues', 'AVE-9', 'status.md'), '- **Estado general:** ✅ Terminada\n');
  fs.mkdirSync(path.join(old, 'issues', 'AVE-303'), { recursive: true });
  fs.mkdirSync(path.join(old, 'issues', '_plantillas'), { recursive: true });
  const imp = await client.call('issues.importDir', { path: old });
  assert.deepEqual(imp.copied, ['AVE-9']);
  assert.deepEqual(imp.skipped, ['AVE-303']);
  assert.match(fs.readFileSync(path.join(c.dir, 'issue.md'), 'utf8'), /Visor/); // no se pisó
  await assert.rejects(client.call('issues.importDir', { path: '/etc' }), /fuera/);
  // skill: se instala en claude y codex, se actualiza solo si cambió y se quita
  const on = await client.call('issues.setSkill', { on: true });
  assert.equal(on.changed.length, 2);
  const sk = await client.call('issues.skill');
  assert.ok(sk.claude.installed && sk.claude.current && sk.codex.current);
  const txt = fs.readFileSync(sk.claude.file, 'utf8');
  assert.match(txt, /^name: frap-issues$/m);
  assert.ok(txt.includes(path.join(local, 'issues')));
  assert.equal((await client.call('issues.setSkill', { on: true })).changed.length, 0);
  assert.equal((await client.call('issues.setSkill', { on: false })).changed.length, 2);
  assert.ok(!fs.existsSync(sk.claude.file) && !fs.existsSync(path.dirname(sk.claude.file)));
  // zip: exportar, restaurar sin pisar / pisando, rechazar rutas que salen de local/
  fs.writeFileSync(path.join(local, 'otra.txt'), Buffer.from([0, 1, 2, 255]));
  const ex = await client.call('local.export');
  assert.ok(ex.files >= 7 && ex.bytes > 0);
  const zbuf = Buffer.from(ex.data, 'base64');
  assert.equal(zbuf.readUInt32LE(0), 0x04034b50);
  const ents = issuesMod.unzip(zbuf);
  assert.ok(ents.some((e) => e.name === 'local/issues/AVE-303/issue.md'));
  assert.deepEqual([...ents.find((e) => e.name === 'local/otra.txt').data], [0, 1, 2, 255]);
  if (process.platform !== 'win32') {
    try { assert.match(require('child_process').execFileSync('unzip', ['-l', '-'], { input: zbuf }).toString(), /AVE-303/); } catch (e) { if (e.code !== 'ENOENT' && !/unzip/.test(String(e.message))) throw e; }
  }
  fs.writeFileSync(path.join(c.dir, 'status.md'), 'cambiado');
  fs.rmSync(path.join(local, 'issues', 'ENG-7'), { recursive: true });
  const r1 = await client.call('local.import', { data: ex.data });
  assert.ok(r1.written >= 3 && r1.skipped >= 3);
  assert.equal(fs.readFileSync(path.join(c.dir, 'status.md'), 'utf8'), 'cambiado');
  assert.ok(fs.existsSync(path.join(local, 'issues', 'ENG-7', 'issue.md')));
  await client.call('local.import', { data: ex.data, overwrite: true });
  assert.match(fs.readFileSync(path.join(c.dir, 'status.md'), 'utf8'), /Por enviar a Linear/);
  const evil = issuesMod.zip([{ name: '../escape.txt', data: Buffer.from('x') }, { name: '/abs.txt', data: Buffer.from('x') }, { name: 'local/ok.txt', data: Buffer.from('ok') }]);
  const r2 = await client.call('local.import', { data: evil.toString('base64') });
  assert.equal(r2.written, 2); // /abs.txt queda como local/abs.txt (sin "/" inicial)
  assert.deepEqual(r2.rejected, ['../escape.txt']);
  assert.ok(!fs.existsSync(path.join(root, 'escape.txt')));
  assert.equal(fs.readFileSync(path.join(local, 'ok.txt'), 'utf8'), 'ok');
  await assert.rejects(client.call('local.import', { data: Buffer.from('no es zip').toString('base64') }), /zip/);
});

test('tunnel.*: proveedor, puerta local (contraseña, Host, redirecciones, URLs, estáticos, WebSocket) y parar', async (t) => {
  const http = require('http');
  const net = require('net');
  // servidor "local" a compartir
  let port;
  const srv = http.createServer((req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { location: `http://localhost:${port}/destino` }); res.end(); return; }
    if (req.url === '/wp') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<a href="http://localhost:${port}/a">a</a> {"u":"http:\\/\\/localhost:${port}\\/b"}`); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ host: req.headers.host, url: req.url, auth: req.headers.authorization || null, xfh: req.headers['x-forwarded-host'] }));
  });
  srv.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(`eco:${d}`));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
  t.after(async () => { // aunque falle: nada de servidores ni túneles colgados
    srv.close();
    if (srv.closeAllConnections) srv.closeAllConnections();
    for (const id of ['t1', 't2', 't3']) await client.call('tunnel.stop', { id }).catch(() => {});
  });
  const get = (url, headers = {}) => new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on('error', reject);
  });

  const st = await client.call('tunnel.status');
  assert.ok(st.providers.cloudflared.path.endsWith('cloudflared'));
  assert.match(st.install, /install-cloudflared\.sh/);
  await assert.rejects(client.call('tunnel.start', { target: { type: 'url', url: String(port) }, provider: 'nada' }), /desconocido/);
  await assert.rejects(client.call('tunnel.start', { target: { type: 'path', path: '/etc' } }), /fuera/);

  // puerto local con contraseña y reescritura de URLs
  const t1 = await client.call('tunnel.start', { id: 't1', name: 'Mi app', target: { type: 'url', url: String(port) }, provider: 'cloudflared', password: 'clave', rewriteUrls: true });
  assert.equal(t1.status, 'starting');
  assert.equal(t1.target, `http://localhost:${port}`);
  const on = await client.waitFor((e) => e.ev === 'tunnel' && e.tunnel.id === 't1' && e.tunnel.status === 'online');
  assert.equal(on.tunnel.url, 'https://falso-tunel-123.trycloudflare.com');
  assert.ok(on.tunnel.log.some((l) => l.includes(`--url ${on.tunnel.localUrl}`)));
  const gw = on.tunnel.localUrl;
  const pub = { host: 'falso-tunel-123.trycloudflare.com' };
  assert.equal((await get(`${gw}/x`, pub)).status, 401);
  const basic = { ...pub, authorization: `Basic ${Buffer.from('cualquiera:clave').toString('base64')}` };
  const ok = JSON.parse((await get(`${gw}/x?y=1`, basic)).body);
  assert.equal(ok.host, `localhost:${port}`); // Host reescrito (Vite y similares)
  assert.equal(ok.url, '/x?y=1');
  assert.equal(ok.auth, null); // la contraseña del túnel no llega al servidor
  assert.equal(ok.xfh, 'falso-tunel-123.trycloudflare.com');
  assert.equal((await get(`${gw}/x`, { ...pub, authorization: `Basic ${Buffer.from('u:mala').toString('base64')}` })).status, 401);
  // enlace con clave: cookie y redirección sin la clave
  const k = await get(`${gw}/panel?frap_key=clave&a=1`, pub);
  assert.equal(k.status, 302);
  assert.equal(k.headers.location, '/panel?a=1');
  const cookie = k.headers['set-cookie'][0].split(';')[0];
  assert.equal((await get(`${gw}/x`, { ...pub, cookie })).status, 200);
  // redirecciones y contenido con localhost → URL pública
  assert.equal((await get(`${gw}/redir`, basic)).headers.location, 'https://falso-tunel-123.trycloudflare.com/destino');
  const wp = (await get(`${gw}/wp`, basic)).body;
  assert.ok(wp.includes('href="https://falso-tunel-123.trycloudflare.com/a"') && wp.includes('https:\\/\\/falso-tunel-123.trycloudflare.com\\/b'), wp);
  // WebSocket (HMR) pasa por la puerta
  const echo = await new Promise((resolve, reject) => {
    const u = new URL(gw);
    const so = net.connect(Number(u.port), '127.0.0.1', () => so.write(`GET /hmr HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nAuthorization: ${basic.authorization}\r\n\r\n`));
    let b = '';
    so.on('data', (d) => { b += d; if (b.includes('101') && !b.includes('eco:')) so.write('hola'); if (b.includes('eco:hola')) { so.destroy(); resolve(b); } });
    so.on('error', reject);
    setTimeout(() => reject(new Error('sin eco ws')), 3000);
  });
  assert.match(echo, /101 Switching/);
  const list = (await client.call('tunnel.status')).tunnels;
  assert.ok(list.find((x) => x.id === 't1').hits === 4);
  // servidor caído: 502 legible
  srv.close();
  const down = await get(`${gw}/x`, basic);
  assert.equal(down.status, 502);
  assert.match(down.body, /no contesta/);
  // parar: la puerta se cierra
  const stopped = await client.call('tunnel.stop', { id: 't1' });
  assert.equal(stopped.status, 'stopped');
  await assert.rejects(get(`${gw}/x`, basic));
  assert.ok(!(await client.call('tunnel.status')).tunnels.some((x) => x.id === 't1'));

  // archivo suelto: redirige a él, sirve su carpeta, nada de dotfiles ni salir de la raíz
  const site = path.join(root, 'sitio');
  fs.mkdirSync(path.join(site, 'img'), { recursive: true });
  fs.writeFileSync(path.join(site, 'demo.html'), '<h1>demo</h1>');
  fs.writeFileSync(path.join(site, 'img', 'a.svg'), '<svg/>');
  fs.writeFileSync(path.join(site, '.env'), 'SECRETO=1');
  await client.call('tunnel.start', { id: 't2', target: { type: 'path', path: path.join(site, 'demo.html') }, provider: 'cloudflared' });
  const on2 = await client.waitFor((e) => e.ev === 'tunnel' && e.tunnel.id === 't2' && e.tunnel.status === 'online');
  const g2 = on2.tunnel.localUrl;
  assert.equal((await get(`${g2}/`)).headers.location, '/demo.html');
  const page = await get(`${g2}/demo.html`);
  assert.equal(page.body, '<h1>demo</h1>');
  assert.match(page.headers['content-type'], /text\/html/);
  assert.equal((await get(`${g2}/img/a.svg`)).headers['content-type'], 'image/svg+xml');
  assert.equal((await get(`${g2}/.env`)).status, 404);
  assert.notEqual((await get(`${g2}/../../etc/passwd`)).body.includes('root:'), true);
  for (const evil of ['/%2e%2e/%2e%2e/etc/passwd', '/img/..%2f..%2f..%2fetc%2fpasswd', '/..%5c..%5cetc/passwd']) {
    const r = await get(`${g2}${evil}`);
    assert.ok([403, 404].includes(r.status) && !r.body.includes('root:'), `${evil} → ${r.status}`);
  }
  const listing = await get(`${g2}/img/`);
  assert.match(listing.body, /a\.svg/);
  await client.call('tunnel.stop', { id: 't2' });

  // localhost.run: la URL sale del JSON, no del banner (que menciona admin.localhost.run)
  const tun = require('../bridge/tunnels');
  assert.equal(tun.findUrl('localhostrun', 'To set up go to https://admin.localhost.run/\n'), null);
  assert.equal(tun.findUrl('localhostrun', 'banner https://admin.localhost.run/\n{"type":"run.localhost.tunnel.registered","data":{"address":"abc123.app.lhr.life"}}\n'), 'https://abc123.app.lhr.life');
  const thr = tun.providerEvent('{"type":"run.localhost.tunnel.throttled","data":{"message":"\\u001b[1mthrottled\\u001b[0m: bandwidth limit\\r\\nmore"}}');
  assert.equal(thr.text, '[throttled] throttled: bandwidth limit');
  assert.match(thr.warning, /limitando/);
  assert.equal(tun.providerEvent('{"type":"run.localhost.tunnel.notice","data":{"message":"hola"}}').warning, undefined);
  assert.equal(tun.providerEvent('texto normal'), null);
  assert.equal(tun.findUrl('cloudflared', 'INF |  https://a-b-c.trycloudflare.com  |'), 'https://a-b-c.trycloudflare.com');
  assert.equal(tun.findUrl('ngrok', '{"msg":"started tunnel","url":"https://x.ngrok-free.app"}'), 'https://x.ngrok-free.app');
  // el proveedor muere: estado error con su salida
  fs.writeFileSync(path.join(root, 'fakebin', 'ngrok'), '#!/bin/sh\necho "ERR_NGROK_4018 authentication failed" >&2\nexit 1\n', { mode: 0o755 });
  await client.call('tunnel.start', { id: 't3', target: { type: 'url', url: 'http://192.168.1.50:8080' }, provider: 'ngrok' });
  const err = await client.waitFor((e) => e.ev === 'tunnel' && e.tunnel.id === 't3' && e.tunnel.status === 'error');
  assert.match(err.tunnel.error, /ERR_NGROK_4018/);
  assert.equal(err.tunnel.target, 'http://192.168.1.50:8080');
  await client.call('tunnel.stop', { id: 't3' });
});

test('scripts.*: crear, listar, interruptores Usuario/IA, comando, CLI frap-scripts (run respeta IA y módulo) y skill', async () => {
  const { execFileSync, spawnSync } = require('child_process');
  const sdir = path.join(root, 'local', 'scripts');
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-scripts.js'), ...args], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') }, encoding: 'utf8' });
  // crear con cabecera; nombre y ruta validados
  const c = await client.call('scripts.create', { path: 'AVE-7/1-contar.sh', desc: 'Cuenta los argumentos' });
  assert.equal(c.path, 'AVE-7/1-contar.sh');
  assert.ok(c.user && c.ai);
  assert.match(fs.readFileSync(c.abs, 'utf8'), /^#!\/usr\/bin\/env bash\n# Cuenta los argumentos\n/);
  fs.appendFileSync(c.abs, 'echo "args=$# cwd=$(pwd) primero=$1"\n');
  await assert.rejects(client.call('scripts.create', { path: 'AVE-7/1-contar.sh' }), /Ya existe/);
  await assert.rejects(client.call('scripts.create', { path: '../fuera.sh' }), /inválida/);
  await assert.rejects(client.call('scripts.create', { path: 'node_modules/x.js' }), /inválida/);
  await assert.rejects(client.call('scripts.create', { path: 'AVE-7/sin-extension' }), /Nombre inválido/);
  // listar: descripción, carpetas, salida/ y node_modules fuera, .sql no ejecutable
  fs.mkdirSync(path.join(sdir, 'AVE-7', 'salida'), { recursive: true });
  fs.writeFileSync(path.join(sdir, 'AVE-7', 'salida', 'r.csv'), 'a');
  fs.writeFileSync(path.join(sdir, 'AVE-7', 'salida', 'gen.ts'), '// generado');
  fs.mkdirSync(path.join(sdir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(sdir, 'node_modules', 'pkg', 'index.js'), '//');
  fs.writeFileSync(path.join(sdir, 'AVE-7', '2-fix.sql'), '-- Corrige algo\nUPDATE x SET y=1;');
  fs.writeFileSync(path.join(sdir, 'comun.ts'), '/**\n * Utilidades compartidas\n */\nexport {}');
  const l = await client.call('scripts.list');
  assert.deepEqual(l.scripts.map((x) => x.path), ['comun.ts', 'AVE-7/1-contar.sh', 'AVE-7/2-fix.sql']);
  assert.equal(l.scripts[0].desc, 'Utilidades compartidas');
  assert.equal(l.scripts[1].desc, 'Cuenta los argumentos');
  assert.equal(l.scripts[2].runnable, false);
  assert.deepEqual(l.folders.find((f) => f.name === 'AVE-7'), { name: 'AVE-7', salida: 2, mtime: l.folders.find((f) => f.name === 'AVE-7').mtime });
  assert.ok(!l.folders.some((f) => f.name === 'node_modules'));
  // comando para la terminal de FRAP (con comillas si hace falta)
  const cmd = await client.call('scripts.command', { path: 'AVE-7/1-contar.sh' });
  assert.equal(cmd.cwd, sdir);
  assert.equal(cmd.line, 'bash AVE-7/1-contar.sh');
  await assert.rejects(client.call('scripts.command', { path: 'AVE-7/2-fix.sql' }), /no se ejecuta/);
  // CLI: run con argumentos desde local/scripts
  const r1 = cli('run', 'AVE-7/1-contar.sh', 'hola mundo', 'b');
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, new RegExp(`args=2 cwd=${sdir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} primero=hola mundo`));
  assert.match(cli('list').stdout, /AVE-7\/1-contar\.sh\tusuario:sí\tIA:sí\tCuenta/);
  // interruptor IA apagado: la CLI se niega; Usuario apagado: FRAP no lo ejecuta
  assert.deepEqual(await client.call('scripts.set', { path: 'AVE-7/1-contar.sh', ai: false }), { path: 'AVE-7/1-contar.sh', user: true, ai: false });
  const r2 = cli('run', 'AVE-7/1-contar.sh');
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /no está habilitado para la IA/);
  assert.equal(r2.stdout, '');
  await client.call('scripts.set', { path: 'AVE-7/1-contar.sh', user: false, ai: true });
  await assert.rejects(client.call('scripts.command', { path: 'AVE-7/1-contar.sh' }), /Usuario/);
  assert.equal(cli('run', 'AVE-7/1-contar.sh', 'x').status, 0);
  // CLI new: registra el script
  const n = cli('new', 'tema-x/1-algo.py', 'Hace', 'algo');
  assert.equal(n.status, 0, n.stderr);
  assert.match(fs.readFileSync(path.join(sdir, 'tema-x', '1-algo.py'), 'utf8'), /^# Hace algo\n/);
  assert.equal(cli('run', '../../etc/passwd').status, 1);
  // módulo: skill y bloqueo de run
  const on = await client.call('scripts.setModule', { on: true });
  assert.equal(on.changed.length, 2);
  const sk = await client.call('scripts.skill');
  assert.ok(sk.claude.current && sk.codex.current);
  assert.ok(fs.readFileSync(sk.claude.file, 'utf8').includes(sdir));
  await client.call('scripts.setModule', { on: false });
  assert.ok(!fs.existsSync(sk.claude.file));
  const r3 = cli('run', 'AVE-7/1-contar.sh');
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /módulo Scripts está apagado/);
  assert.equal((await client.call('scripts.list')).enabled, false);
  await client.call('scripts.setModule', { on: true });
  assert.equal(cli('run', 'AVE-7/1-contar.sh', 'x').status, 0);
  // los interruptores viajan en el zip de local/ (y node_modules no)
  const ents = issuesMod.unzip(Buffer.from((await client.call('local.export')).data, 'base64')).map((e) => e.name);
  assert.ok(ents.includes('local/scripts/.frap-scripts.json'));
  assert.ok(ents.includes('local/scripts/AVE-7/1-contar.sh'));
  assert.ok(!ents.some((e) => e.includes('node_modules')));
  // borrar un script limpia su interruptor al listar
  fs.rmSync(path.join(sdir, 'tema-x', '1-algo.py'));
  await client.call('scripts.list');
  assert.ok(!('tema-x/1-algo.py' in JSON.parse(fs.readFileSync(path.join(sdir, '.frap-scripts.json'), 'utf8')).scripts));
  void execFileSync;
});

test('api.*: peticiones guardadas en local/api, variables por carpeta y globales, envío, respuesta, CLI frap-api y skill', async (t) => {
  const http = require('http');
  const { execFile } = require('child_process');
  const zlib = require('zlib');
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/redir') { res.writeHead(302, { Location: '/eco?r=1' }); res.end(); return; }
      if (u.pathname === '/gz') { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }); res.end(zlib.gzipSync(JSON.stringify({ comprimido: true }))); return; }
      if (u.pathname === '/img') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2])); return; }
      res.writeHead(u.pathname.startsWith('/404') ? 404 : 200, { 'Content-Type': 'application/json', 'X-Prueba': 'si' });
      res.end(JSON.stringify({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), auth: req.headers.authorization || null, ctype: req.headers['content-type'] || null, body }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = (await client.call('api.tree')).dir;
  assert.equal(dir, path.join(root, 'local', 'api'));

  // variables: globales < carpeta padre < subcarpeta
  await client.call('api.setVars', { folder: '', variables: { base, saludo: 'global' } });
  await client.call('api.setVars', { folder: 'AVE-1', variables: { token: 'secreto', saludo: 'carpeta' } });
  await client.call('api.mkdir', { path: 'AVE-1/sub' });
  await client.call('api.setVars', { folder: 'AVE-1/sub', variables: { saludo: 'sub' } });
  await assert.rejects(client.call('api.setVars', { folder: 'AVE-1', variables: { 'mal nombre': 1 } }), /inválido/);

  // crear y enviar: query, cabeceras y JSON con variables
  await client.call('api.save', { path: 'AVE-1/sub/crear', create: true, request: { method: 'post', url: '{{base}}/eco', query: [{ key: 'q', value: '{{saludo}}' }, { key: 'apagado', value: 'x', off: true }], headers: { Authorization: 'Bearer {{token}}' }, body: { mode: 'json', text: '{"s":"{{saludo}}","id":"{{$uuid}}"}' } } });
  await assert.rejects(client.call('api.save', { path: 'AVE-1/sub/crear', create: true, request: {} }), /Ya existe/);
  const r = await client.call('api.send', { path: 'AVE-1/sub/crear' });
  assert.equal(r.response.status, 200);
  const echo = JSON.parse(r.response.body);
  assert.equal(echo.method, 'POST');
  assert.deepEqual(echo.query, { q: 'sub' }, 'la variable de la subcarpeta tapa a la de la carpeta y a la global');
  assert.equal(echo.auth, 'Bearer secreto', 'hereda la variable de la carpeta padre');
  assert.equal(echo.ctype, 'application/json');
  assert.equal(JSON.parse(echo.body).s, 'sub');
  assert.match(JSON.parse(echo.body).id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(r.missing, []);
  // la respuesta queda guardada y se lee con la petición
  const read = await client.call('api.read', { path: 'AVE-1/sub/crear' });
  assert.equal(read.request.method, 'POST');
  assert.equal(read.response.status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'AVE-1', 'sub', 'crear.res.json')));
  // formularios, redirecciones, gzip, binario, errores y variables sin definir
  await client.call('api.save', { path: 'AVE-1/form', request: { method: 'POST', url: '{{base}}/eco', body: { mode: 'urlencoded', form: [{ key: 'a', value: '1' }, { key: 'b', value: '{{saludo}}' }] } } });
  assert.equal(JSON.parse((await client.call('api.send', { path: 'AVE-1/form' })).response.body).body, 'a=1&b=carpeta');
  await client.call('api.save', { path: 'AVE-1/redir', request: { url: '{{base}}/redir' } });
  const rd = (await client.call('api.send', { path: 'AVE-1/redir' })).response;
  assert.equal(JSON.parse(rd.body).query.r, '1');
  assert.equal(rd.redirects.length, 1);
  await client.call('api.save', { path: 'AVE-1/gz', request: { url: '{{base}}/gz' } });
  assert.deepEqual(JSON.parse((await client.call('api.send', { path: 'AVE-1/gz' })).response.body), { comprimido: true });
  await client.call('api.save', { path: 'AVE-1/img', request: { url: '{{base}}/img' } });
  const img = (await client.call('api.send', { path: 'AVE-1/img' })).response;
  assert.equal(img.encoding, 'base64');
  assert.deepEqual([...Buffer.from(img.body, 'base64')].slice(0, 4), [0x89, 0x50, 0x4e, 0x47]);
  await client.call('api.save', { path: 'otra/falta', request: { url: '{{base}}/404/{{nadie}}' } });
  const miss = await client.call('api.send', { path: 'otra/falta' });
  assert.equal(miss.response.status, 404);
  assert.deepEqual(miss.missing, ['nadie']);
  await client.call('api.save', { path: 'otra/caida', request: { url: 'http://127.0.0.1:1/x' } });
  assert.match((await client.call('api.send', { path: 'otra/caida' })).response.error, /rechazada/);
  await assert.rejects(client.call('api.save', { path: 'otra/ftp', request: { method: 'GET', url: 'x', body: 1 } }).then(() => client.call('api.send', { path: 'otra/ftp', request: { url: 'ftp://x/y' } })), /http y https/);

  // rutas fuera de local/api: no
  for (const bad of ['../fuera', 'a/../../b', '.oculta/x', 'x/_privada']) await assert.rejects(client.call('api.save', { path: bad, request: { url: base } }), /inválida|_/, bad);

  // árbol, renombrar (con su respuesta), duplicar y papelera
  const tree = (await client.call('api.tree')).tree;
  const ave = tree.find((n) => n.path === 'AVE-1');
  assert.equal(ave.type, 'folder');
  assert.equal(ave.vars, 2);
  assert.ok(ave.children.some((n) => n.path === 'AVE-1/form' && n.method === 'POST' && n.hasRes));
  await client.call('api.rename', { from: 'AVE-1/form', to: 'AVE-1/formulario', type: 'request' });
  assert.ok(fs.existsSync(path.join(dir, 'AVE-1', 'formulario.res.json')));
  await client.call('api.rename', { from: 'otra', to: 'AVE-1/otra', type: 'folder' });
  await assert.rejects(client.call('api.rename', { from: 'AVE-1', to: 'AVE-1/dentro', type: 'folder' }), /dentro de sí misma/);
  assert.deepEqual(await client.call('api.delete', { path: 'AVE-1/gz', type: 'request' }), { trashed: 2 });
  assert.ok(!fs.existsSync(path.join(dir, 'AVE-1', 'gz.req.json')));

  // CLI para la IA
  const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-api.js'), ...args], { env: { ...process.env, FRAP_LOCAL: path.join(root, 'local') } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  let c = await cli('new', 'AVE-2/listar', '--method', 'GET', '--url', '{{base}}/eco', '--query', 'page=2', '--header', 'X-Uno: 1');
  assert.equal(c.code, 0, c.stderr);
  c = await cli('run', 'AVE-2/listar');
  assert.equal(c.code, 0, c.stderr);
  assert.match(c.stderr, /→ 200 OK/);
  assert.deepEqual(JSON.parse(c.stdout).query, { page: '2' });
  c = await cli('set-var', 'AVE-2', 'api_token=abcdef123', 'base=' + base);
  c = await cli('vars', 'AVE-2');
  assert.match(c.stdout, /api_token=•••123/);
  assert.ok(!c.stdout.includes('abcdef123'), 'las variables sensibles salen ocultas');
  c = await cli('list');
  assert.match(c.stdout, /GET\s+AVE-2\/listar/);
  c = await cli('run', 'AVE-1/otra/falta');
  assert.equal(c.code, 2);
  assert.match(c.stderr, /Variables sin definir: nadie/);
  c = await cli('new', 'AVE-2/mal', '--url', 'x', '--json', '{no es json');
  assert.match(c.stderr, /no es JSON válido/);

  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-api', 'SKILL.md');
  assert.equal((await client.call('api.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-api\.js run <carpeta>\/<nombre>/);
  await client.call('api.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
});

test('ave.*: tiendas Aveonline (revisión por token), pegar token, interruptores, CLI frap-ave, skill y export', async (t) => {
  const http = require('http');
  const { execFile } = require('child_process');
  const TOKEN_A = 'a1'.repeat(24);
  const TOKEN_B = 'b2'.repeat(24);
  let current = TOKEN_A;
  const TOKEN_S = 'Sx9'.repeat(12);
  const seen = [];
  const orders = [{ id: 547, number: '547', status: 'processing', created: '2026-11-23 17:42:23', city: 'Marinilla', shipping: { method_id: 'wc_aveonline_shipping', name: 'COORDINADORA', total: '16550' }, aveonline: true, tramas: { cotizacion: true, guia: true }, guia: { numguia: '86732804177', mensaje: 'Guia generada' } }];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const route = u.searchParams.get('rest_route');
    seen.push({ path: u.pathname, route, query: Object.fromEntries(u.searchParams), token: req.headers['x-avshme-token'] });
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (u.pathname.startsWith('/html')) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>otra cosa</html>'); return; }
    if (u.pathname === '/meta.json') return json(200, { name: 'Mi Tienda', domain: 'mitienda.com', myshopify_domain: 'mi-tienda.myshopify.com' }); // dominio propio de una tienda Shopify
    if (u.pathname.startsWith('/shop-app/api/revision/')) { // app de Shopify (Aveonline Connect)
      if (req.headers['x-avshme-token'] !== TOKEN_S || u.searchParams.get('shop') !== 'mi-tienda.myshopify.com') return json(401, { code: 'revision_denied', message: 'Token inválido o vencido.' });
      const sb = { shop: 'mi-tienda.myshopify.com', version: '2.3.0', now: 1000000000000, expires: 1000000000000 + 9 * 60000 };
      if (u.pathname.endsWith('/log')) return json(200, { ...sb, types: { COTIZAR: 3 }, log: { COTIZAR: [{ ok: 1 }] } });
      if (u.pathname.endsWith('/pedido')) return u.searchParams.get('pedido') === '1021' ? json(200, { ...sb, pedido: { name: '#1021' }, estado: null, tramas: { cotizacion: { a: 1 }, crm: null } }) : json(404, { code: 'pedido_no_encontrado' });
    }
    if (req.headers['x-avshme-token'] !== current) return json(401, { code: 'avshme_review_denied', message: 'Token inválido o vencido.' });
    const legacy = u.pathname.startsWith('/legacy');
    const base = { site: 'http://x', version: legacy ? '4.11.2' : '4.11.5', now: 1000, expires: 1000 + 7 * 60 + 5 };
    if (route === '/aveonline/v1/review/info' && !legacy) return json(200, { ...base, name: 'Tienda Ave', wordpress: '7.1', woocommerce: '10.4.3', types: { GENERARGUIA2: 5 } });
    if (route === '/aveonline/v1/review/log') return json(200, { ...base, types: { GENERARGUIA2: 1 }, log: { GENERARGUIA2: [{ token: '***', ok: 1 }] } });
    if (route === '/aveonline/v1/review/orders' && !legacy) return json(200, { ...base, page: 1, per_page: 20, orders });
    if (route === '/aveonline/v1/review/order/547' && !legacy) return json(200, { ...base, order_id: 547, tramas: { cotizacion: [{ send: { token: '***' }, response: { status: 'ok' } }], guia: [] } });
    return json(404, { code: 'rest_no_route', message: 'No se ha encontrado ninguna ruta que coincida con la URL y el método de la solicitud.' });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const envFile = path.join(root, 'cfg', 'aveonline.env');

  // pegar el texto tal como se comparte: crea la tienda, con el pedido aparte; el token no vuelve a la UI
  await assert.rejects(client.call('ave.paste', { text: `pedido 1 tienda ${base}` }), /No encontré el token/);
  await assert.rejects(client.call('ave.paste', { text: `token ${TOKEN_A}` }), /No encontré la URL/);
  let p = await client.call('ave.paste', { text: `pedido 547 token  ${TOKEN_A} tienda ${base}/` });
  assert.equal(p.created, true);
  assert.equal(p.order, '547');
  assert.equal(p.site.id, 'tienda');
  assert.equal(p.site.url, base);
  assert.equal(p.site.hasToken, true);
  assert.ok(!JSON.stringify(p).includes(TOKEN_A), 'ave.paste no devuelve el token');
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(`FRAP_AVE_TIENDA_TOKEN="?${TOKEN_A}"?`));
  // renombrar y luego pegar un token nuevo: misma tienda (por URL), token cambiado
  await client.call('ave.save', { site: { id: 'tienda', name: 'Tienda Ave', url: base, token: '' } });
  current = TOKEN_B;
  await assert.rejects(client.call('ave.check', { id: 'tienda' }), /vencido.*Revisión por token/);
  p = await client.call('ave.paste', { text: `revisa con esto pedido 548 token ${TOKEN_B} tienda ${base}` });
  assert.equal(p.created, false);
  assert.equal(p.site.name, 'Tienda Ave');
  assert.equal((await client.call('ave.list')).sites.length, 1);
  assert.ok(!JSON.stringify(await client.call('ave.list')).includes(TOKEN_B), 'ave.list no expone el token');
  // con id: el token va a esa tienda aunque el texto no traiga URL
  current = TOKEN_A;
  await client.call('ave.paste', { id: 'tienda', text: `token ${TOKEN_A}` });

  const info = await client.call('ave.check', { id: 'tienda' });
  assert.equal(info.version, '4.11.5');
  assert.equal(info.legacy, false);
  assert.equal(seen.at(-1).route, '/aveonline/v1/review/info');
  assert.equal(seen.at(-1).token, TOKEN_A);
  // plugin viejo (sin /review/info): cae a /review/log
  const old = await client.call('ave.check', { site: { name: 'Vieja', url: `${base}/legacy`, token: TOKEN_A } });
  assert.equal(old.legacy, true);
  assert.equal(old.version, '4.11.2');
  await assert.rejects(client.call('ave.check', { site: { name: 'Html', url: `${base}/html`, token: TOKEN_A } }), /revisión por token de Aveonline/);
  const od = await client.call('ave.orders', { id: 'tienda', query: { per_page: 5, status: 'processing', evil: 'x' } });
  assert.equal(od.orders[0].number, '547');
  assert.equal(seen.at(-1).query.per_page, '5');
  assert.equal(seen.at(-1).query.evil, undefined);

  // CLI: solo tiendas Activas, con IA y token; nunca imprime el token
  const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-ave.js'), ...args], { env: { ...process.env, FRAP_HOME: path.join(root, 'cfg') } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  let r = await cli('list');
  assert.match(r.stdout, /^tienda\twordpress\tTienda Ave\thttp:\/\/127\.0\.0\.1:\d+$/m);
  r = await cli('tienda', 'info');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Plugin Aveonline 4\.11\.5/);
  assert.match(r.stdout, /vence en 7 min 5 s/);
  assert.match(r.stdout, /GENERARGUIA2 \(5\)/);
  r = await cli('tienda', 'pedidos', 'per_page=5');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^547\t.*COORDINADORA\tguía 86732804177\tcotización\+guía/m);
  r = await cli('tienda', 'pedido', '547');
  assert.equal(JSON.parse(r.stdout).order_id, 547);
  r = await cli('tienda', 'log', 'GENERARGUIA2');
  assert.equal(seen.at(-1).query.type, 'GENERARGUIA2');
  assert.deepEqual(JSON.parse(r.stdout), { GENERARGUIA2: [{ token: '***', ok: 1 }] });
  r = await cli('tienda', 'pedido', '../x');
  assert.match(r.stderr, /necesita el número/);
  r = await cli('tienda', 'pedidos', 'rest_route=/wp/v2/users');
  assert.match(r.stderr, /Parámetro inválido/);
  for (const out of [r.stdout, r.stderr]) assert.ok(!out.includes(TOKEN_A));
  await client.call('ave.toggle', { id: 'tienda', ai: false });
  r = await cli('tienda', 'info');
  assert.match(r.stderr, /Uso por IA/);
  await client.call('ave.toggle', { id: 'tienda', ai: true });

  // export/import: el token solo cifrado
  const plain = await client.call('export.creds', { ave: ['tienda'] });
  assert.equal(plain.integrations.aveonline[0].url, base);
  assert.ok(!JSON.stringify(plain).includes(TOKEN_A));
  const sealed = await client.call('export.creds', { ave: ['tienda'], passphrase: 'clave-larga' });
  assert.ok(!JSON.stringify(sealed).includes(TOKEN_A));
  await client.call('ave.delete', { id: 'tienda' });
  const imp = await client.call('import.creds', { ave: sealed.integrations.aveonline, secrets: sealed.secrets, passphrase: 'clave-larga' });
  assert.equal(imp.ave, 1);
  assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(TOKEN_A));

  // skill
  const skill = path.join(root, '.claude', 'skills', 'frap-aveonline', 'SKILL.md');
  assert.equal((await client.call('ave.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-ave\.js <id> pedido <número>/);
  await client.call('ave.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));
  await client.call('ave.delete', { id: 'tienda' });

  // Shopify (app Aveonline Connect): la URL es la de la app y la tienda va aparte; pegar el endpoint de la app la crea
  await assert.rejects(client.call('ave.save', { site: { name: 'X', type: 'shopify', url: '', shop: 'no valida!', token: TOKEN_S } }), /Tienda de Shopify inválida/);
  await assert.rejects(client.call('ave.save', { site: { name: 'X', type: 'magento', url: base, token: TOKEN_S } }), /Tipo inválido/);
  const def = await client.call('ave.save', { site: { name: 'Def', type: 'shopify', url: '', shop: 'otra', token: TOKEN_S } });
  assert.equal(def.url, 'https://connect-crm-s.aveonline.co');
  assert.equal(def.shop, 'otra.myshopify.com');
  await client.call('ave.delete', { id: def.id });
  p = await client.call('ave.paste', { text: `pedido #1021 token ${TOKEN_S} ${base}/shop-app/api/revision/log?shop=mi-tienda.myshopify.com` });
  assert.equal(p.created, true);
  assert.equal(p.order, '1021');
  assert.deepEqual([p.site.id, p.site.type, p.site.url, p.site.shop], ['mi_tienda', 'shopify', `${base}/shop-app`, 'mi-tienda.myshopify.com']);
  assert.match(fs.readFileSync(envFile, 'utf8'), /FRAP_AVE_MI_TIENDA_TYPE="?shopify"?\n.*FRAP_AVE_MI_TIENDA_SHOP="?mi-tienda\.myshopify\.com/s);
  // otro token para la misma tienda (por su dominio): no la duplica
  p = await client.call('ave.paste', { text: `token ${TOKEN_S} tienda mi-tienda.myshopify.com` });
  assert.equal(p.created, false);
  const si = await client.call('ave.check', { id: 'mi_tienda' });
  assert.equal(si.platform, 'shopify');
  assert.equal(si.expires - si.now, 9 * 60, 'now/expires en segundos');
  assert.ok(!('log' in si));
  await assert.rejects(client.call('ave.orders', { id: 'mi_tienda' }), /no tiene lista de pedidos/);
  r = await cli('list');
  assert.match(r.stdout, /^mi_tienda\tshopify\tmi-tienda\tmi-tienda\.myshopify\.com$/m);
  r = await cli('mi_tienda', 'info');
  assert.match(r.stdout, /App Aveonline Connect 2\.3\.0/);
  assert.match(r.stdout, /vence en 9 min/);
  assert.match(r.stdout, /COTIZAR \(3\)/);
  r = await cli('mi_tienda', 'pedido', '#1021');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).pedido.name, '#1021');
  assert.equal(seen.at(-1).query.pedido, '1021');
  r = await cli('mi_tienda', 'pedido', '999');
  assert.match(r.stderr, /No existe el pedido 999/);
  r = await cli('mi_tienda', 'log', 'COTIZAR');
  assert.equal(seen.at(-1).query.type, 'COTIZAR');
  assert.deepEqual(JSON.parse(r.stdout), { COTIZAR: [{ ok: 1 }] });
  r = await cli('mi_tienda', 'pedidos');
  assert.match(r.stderr, /no tiene lista de pedidos/);
  for (const out of [r.stdout, r.stderr]) assert.ok(!out.includes(TOKEN_S));
  // dominio propio en vez de .myshopify.com: se averigua con /meta.json de la tienda
  const own = await client.call('ave.check', { site: { name: 'Propia', type: 'shopify', url: `${base}/shop-app`, shop: `${base}/productos`, token: TOKEN_S } });
  assert.equal(own.shop, 'mi-tienda.myshopify.com');
  await assert.rejects(client.call('ave.check', { site: { name: 'No', type: 'shopify', url: `${base}/shop-app`, shop: 'http://127.0.0.1:1', token: TOKEN_S } }), /No pude averiguar el dominio \.myshopify\.com/);
  const saved = await client.call('ave.save', { site: { id: 'mi_tienda', name: 'mi-tienda', type: 'shopify', url: `${base}/shop-app`, shop: base, token: '' } });
  assert.deepEqual([saved.shop, saved.domain, saved.hasToken], ['mi-tienda.myshopify.com', new URL(base).host, true]);
  // export/import conserva el tipo y la tienda
  const sx = await client.call('export.creds', { ave: ['mi_tienda'] });
  assert.equal(sx.integrations.aveonline[0].type, 'shopify');
  await client.call('ave.delete', { id: 'mi_tienda' });
  await client.call('import.creds', { ave: sx.integrations.aveonline });
  const back = (await client.call('ave.list')).sites.find((x) => x.id === 'mi_tienda');
  assert.deepEqual([back.type, back.shop, back.hasToken], ['shopify', 'mi-tienda.myshopify.com', false]);
  await client.call('ave.delete', { id: 'mi_tienda' });
});

test('wp.*: conexiones WordPress (plugin frap-wordpress), interruptores Activa/IA, CLI frap-wp y skill', async (t) => {
  const http = require('http');
  const { execFile } = require('child_process');
  const SITE_TOKEN = 'frapwp_' + 'a'.repeat(48);
  const seen = [];
  const posts = [{ id: 1, title: { rendered: 'Hola mundo' } }];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const route = u.searchParams.get('rest_route');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, route, query: Object.fromEntries(u.searchParams), token: req.headers['x-frap-token'], body });
      const json = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
      if (u.pathname.startsWith('/html')) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>no es WordPress</html>'); return; }
      if (req.headers['x-frap-token'] !== SITE_TOKEN) return json(401, { code: 'frapwp_bad_token', message: 'Token inválido.' });
      if (route === '/frap/v1/info') {
        return json(200, {
          site: 'http://x', name: 'Tienda de prueba', plugin: '1.0.0', wordpress: '6.9', woocommerce: '10.4.3', now: 1000,
          token: { name: 'FRAP', expires: 1000 + 23 * 3600, hours: 24 },
          resources: {
            posts: { label: 'Entradas', allowed: ['read'], available: ['read', 'create', 'update', 'delete'] },
            products: { label: 'Productos', allowed: ['read', 'update'], available: ['read', 'create', 'update', 'delete'], fields: { prices: { label: 'Precios y ofertas', fields: ['regular_price', 'sale_price'], allowed: true }, name: { label: 'Nombre y slug', fields: ['name', 'slug'], allowed: false } } },
          },
        });
      }
      if (route === '/frap/v1/posts' && req.method === 'GET') return json(200, posts, { 'X-WP-Total': '1', 'X-WP-TotalPages': '1' });
      if (route === '/frap/v1/posts' && req.method === 'POST') return json(403, { code: 'frapwp_forbidden', message: 'El token no tiene permiso para Crear en Entradas.' });
      return json(404, { code: 'frapwp_resource', message: 'Recurso desconocido' });
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const envFile = path.join(root, 'cfg', 'wordpress.env');

  // guardar: URL normalizada, token obligatorio, nunca vuelve a la UI
  await assert.rejects(client.call('wp.save', { site: { name: 'Tienda', url: base } }), /token es obligatorio/);
  await assert.rejects(client.call('wp.save', { site: { name: 'X', url: 'ftp://x', token: SITE_TOKEN } }), /http o https/);
  const saved = await client.call('wp.save', { site: { name: 'Tienda', url: `${base}/wp-admin/`, token: SITE_TOKEN } });
  assert.equal(saved.id, 'tienda');
  assert.equal(saved.url, base);
  assert.equal(saved.hasToken, true);
  assert.equal(saved.tokenHint, 'aaaa');
  assert.equal(saved.enabled, true);
  assert.equal(saved.ai, true);
  const list = await client.call('wp.list');
  assert.ok(!JSON.stringify(list).includes(SITE_TOKEN), 'wp.list no expone el token');
  assert.equal(list.sites.length, 1);
  assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(envFile, 'utf8'), /FRAP_WP_TIENDA_TOKEN="frapwp_a+"/);
  // editar sin token conserva el guardado
  await client.call('wp.save', { site: { id: 'tienda', name: 'Tienda 2', url: base, token: '' } });
  assert.match(fs.readFileSync(envFile, 'utf8'), /FRAP_WP_TIENDA_TOKEN="frapwp_a+"/);

  // probar
  const info = await client.call('wp.check', { id: 'tienda' });
  assert.equal(info.name, 'Tienda de prueba');
  assert.equal(seen.at(-1).token, SITE_TOKEN);
  assert.equal(seen.at(-1).route, '/frap/v1/info');
  await assert.rejects(client.call('wp.check', { site: { name: 'Mal', url: base, token: 'frapwp_malo' } }), /Token inválido/);
  await assert.rejects(client.call('wp.check', { site: { name: 'Html', url: `${base}/html`, token: SITE_TOKEN } }), /plugin frap-wordpress/);

  // CLI: solo ve conexiones Activas y con IA
  const cli = (...args) => new Promise((resolve) => execFile(process.execPath, [path.join(__dirname, '..', 'bridge', 'frap-wp.js'), ...args], { env: { ...process.env, FRAP_HOME: path.join(root, 'cfg') } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
  let r = await cli('list');
  assert.match(r.stdout, /^tienda\tTienda 2\thttp:\/\/127\.0\.0\.1:\d+$/m);
  assert.ok(!r.stdout.includes(SITE_TOKEN));
  r = await cli('tienda', 'info');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Tienda de prueba/);
  assert.match(r.stdout, /vence en 23 h 0 min/);
  assert.match(r.stdout, /posts\s+read\s+\(no permitido: create, update, delete\)/);
  assert.match(r.stdout, /al editar solo puede cambiar: Precios y ofertas \[regular_price, sale_price\]/);
  assert.match(r.stdout, /no puede: Nombre y slug/);
  r = await cli('tienda', 'get', 'posts', 'search=hola', '_fields=id,title');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), posts);
  assert.match(r.stderr, /1 en total/);
  assert.equal(seen.at(-1).query.search, 'hola');
  assert.equal(seen.at(-1).query._fields, 'id,title');
  r = await cli('tienda', 'create', 'posts', '{"title":"Nueva","status":"draft"}');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Error 403: El token no tiene permiso/);
  assert.deepEqual(JSON.parse(seen.at(-1).body), { title: 'Nueva', status: 'draft' });
  r = await cli('tienda', 'update', 'posts', '{}');
  assert.match(r.stderr, /update necesita <recurso>\/<id>/);
  r = await cli('tienda', 'get', '../wp/v2/users');
  assert.match(r.stderr, /Ruta inválida/);

  await client.call('wp.toggle', { id: 'tienda', ai: false });
  r = await cli('list');
  assert.match(r.stdout, /Sin sitios disponibles/);
  r = await cli('tienda', 'info');
  assert.match(r.stderr, /Uso por IA/);
  await client.call('wp.toggle', { id: 'tienda', ai: true, enabled: false });
  r = await cli('tienda', 'info');
  assert.match(r.stderr, /está apagada/);

  // skill: se instala y se quita con el módulo (solo la de FRAP)
  const skill = path.join(root, '.claude', 'skills', 'frap-wordpress', 'SKILL.md');
  assert.equal((await client.call('wp.setSkill', { on: true })).changed.length, 2);
  assert.match(fs.readFileSync(skill, 'utf8'), /frap-wp\.js <id> info/);
  assert.equal((await client.call('wp.skill')).claude.current, true);
  await client.call('wp.setSkill', { on: false });
  assert.ok(!fs.existsSync(skill));

  await client.call('wp.delete', { id: 'tienda' });
  assert.equal((await client.call('wp.list')).sites.length, 0);
});

test('isPrivateHost: locales y redes privadas sí; dominios que empiezan por fc/fd no (se verifica su TLS)', () => {
  const { isPrivateHost } = require('../bridge/tunnels');
  for (const h of ['localhost', 'wordpress.local', 'app.test', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '::1', 'fd00::1', '[fd00::1]', 'fe80::1']) assert.equal(isPrivateHost(h), true, h);
  for (const h of ['example.com', 'fcbarcelona.com', 'fdsite.co', 'fe80.example.com', '8.8.8.8', '172.32.0.1']) assert.equal(isPrivateHost(h), false, h);
});

test('export.creds / import.creds: integraciones WordPress con el token cifrado (o sin token)', async () => {
  const TOK = 'frapwp_' + 'c'.repeat(48);
  const envFile = path.join(root, 'cfg', 'wordpress.env');
  await client.call('wp.save', { site: { name: 'Exportable', url: 'https://tienda.example.com', token: TOK, ai: false } });
  // sin clave: sin token
  const plain = await client.call('export.creds', { wp: ['exportable'] });
  assert.deepEqual(plain.integrations.wordpress, [{ id: 'exportable', name: 'Exportable', url: 'https://tienda.example.com', enabled: true, ai: false }]);
  assert.ok(!JSON.stringify(plain).includes(TOK));
  assert.equal(plain.secrets, undefined);
  // con clave: token cifrado
  const sealed = await client.call('export.creds', { wp: ['exportable'], passphrase: 'clave-segura' });
  assert.ok(sealed.secrets && !JSON.stringify(sealed).includes(TOK), 'el token va cifrado');
  await client.call('wp.delete', { id: 'exportable' });
  await assert.rejects(client.call('import.creds', { wp: sealed.integrations.wordpress, secrets: sealed.secrets, passphrase: 'otra' }), /Clave incorrecta/);
  const r = await client.call('import.creds', { wp: sealed.integrations.wordpress, secrets: sealed.secrets, passphrase: 'clave-segura' });
  assert.equal(r.wp, 1);
  assert.deepEqual(r.errors, []);
  assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(`FRAP_WP_EXPORTABLE_TOKEN="${TOK}"`));
  const site = (await client.call('wp.list')).sites.find((s) => s.id === 'exportable');
  assert.equal(site.ai, false);
  assert.equal(site.hasToken, true);
  // reimportar sin clave conserva el token que ya había
  await client.call('import.creds', { wp: [{ ...plain.integrations.wordpress[0], name: 'Renombrada' }] });
  assert.match(fs.readFileSync(envFile, 'utf8'), new RegExp(`FRAP_WP_EXPORTABLE_TOKEN="${TOK}"`));
  assert.equal((await client.call('wp.list')).sites.find((s) => s.id === 'exportable').name, 'Renombrada');
  // sitio nuevo sin clave: queda sin token (se agrega en Editar)
  await client.call('wp.delete', { id: 'exportable' });
  await client.call('import.creds', { wp: plain.integrations.wordpress });
  assert.equal((await client.call('wp.list')).sites.find((s) => s.id === 'exportable').hasToken, false);
  await assert.rejects(client.call('wp.check', { id: 'exportable' }), /no tiene token/);
  await client.call('wp.delete', { id: 'exportable' });
});

test('capture.*: fotos y videos en local/capturas (por trozos, nombres libres, solo nombres simples) y fuera del zip', async () => {
  const dir = path.join(root, 'local', 'capturas');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  let r = await client.call('capture.write', { name: 'captura-1.png', data: png.toString('base64'), unique: true, last: true });
  assert.equal(r.name, 'captura-1.png');
  await client.waitFor((e) => e.ev === 'captures');
  r = await client.call('capture.write', { name: 'captura-1.png', data: png.toString('base64'), unique: true });
  assert.equal(r.name, 'captura-1 (2).png', 'no pisa: busca un nombre libre');
  await assert.rejects(client.call('capture.write', { name: 'captura-1.png', data: 'AA==' }), /EEXIST|existe/);
  // video por trozos: crear vacío, agregar, cerrar
  r = await client.call('capture.write', { name: 'video.webm', data: '', unique: true });
  await client.call('capture.write', { name: r.name, data: Buffer.from('abc').toString('base64'), append: true });
  await client.call('capture.write', { name: r.name, data: Buffer.from('def').toString('base64'), append: true, last: true });
  assert.equal(fs.readFileSync(path.join(dir, 'video.webm'), 'utf8'), 'abcdef');
  const list = await client.call('capture.list', {});
  assert.equal(list.dir, dir);
  assert.deepEqual(list.items.map((i) => [i.name, i.kind]).sort(), [['captura-1 (2).png', 'foto'], ['captura-1.png', 'foto'], ['video.webm', 'video']]);
  assert.equal((await client.call('capture.read', { name: 'captura-1.png' })).data, png.toString('base64'));
  await assert.rejects(client.call('capture.read', { name: 'video.webm' }), /Solo se leen fotos/);
  // solo nombres simples con extensión png/webm: nada de rutas
  for (const bad of ['../x.png', '/etc/passwd', 'a/b.png', 'x.sh', '.oculto.png', 'x.png/..', '']) {
    await assert.rejects(client.call('capture.write', { name: bad, data: 'AA==' }), /inválido/, bad);
    await assert.rejects(client.call('capture.delete', { name: bad }), /inválido/, bad);
  }
  await assert.rejects(client.call('capture.rename', { name: 'video.webm', to: 'video.png' }), /extensión/);
  r = await client.call('capture.rename', { name: 'captura-1 (2).png', to: 'pantalla login.png' });
  assert.equal(r.name, 'pantalla login.png');
  // el zip de local/ no lleva los videos (pesan demasiado), sí las fotos
  const zipList = (await client.call('local.export', {}));
  const buf = Buffer.from(zipList.data, 'base64').toString('latin1');
  assert.ok(buf.includes('local/capturas/captura-1.png'));
  assert.ok(!buf.includes('local/capturas/video.webm'));
  await client.call('capture.delete', { name: 'pantalla login.png' });
  assert.ok(!fs.existsSync(path.join(dir, 'pantalla login.png')));
});
