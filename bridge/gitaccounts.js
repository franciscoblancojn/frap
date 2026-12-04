'use strict';
/**
 * Cuentas de git para las sesiones de claude (Ajustes → ✳ Claude → Git, ⋮ de la sesión → Git).
 *
 * - «Personal»: lo que ya usa el equipo (git config --global, llaves y credenciales por defecto). Es la que usa siempre
 *   el módulo Git de FRAP; este archivo no lo toca.
 * - Las demás salen de ~/.ssh/config: cada `Host <alias>` sin comodines con `HostName` de GitHub, GitLab o Bitbucket
 *   y un `IdentityFile`. FRAP no crea ni edita llaves ni ~/.ssh/config: solo los lee.
 * - Nombre y email para los commits (y el usuario que respondió el servidor) se guardan en FRAP_HOME/git-accounts.json.
 *
 * Elegir la cuenta (resolve): la de la carpeta → la de su sección (la activa primero, luego en orden) → la de Ajustes →
 * Personal. Una sesión de claude con otra cuenta se abre con un entorno que fuerza esa llave para ssh, pasa las URL https
 * del host a ssh (así no se usa el token guardado de la personal) y firma los commits con su nombre y email.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const GIT_HOSTS = /^(github\.com|gitlab\.com|bitbucket\.org)$/i;
const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const FROM = ['carpeta', 'seccion', 'ajustes', 'personal', 'manual'];

/** Bloques `Host` de un ~/.ssh/config: [{ alias, hostname, identityFile }] (solo alias simples, sin comodines). */
function parseSshConfig(text, home = os.homedir()) {
  const out = [];
  let cur = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^(\S+?)\s*(?:=\s*|\s+)(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim().replace(/^"(.*)"$/, '$1');
    if (key === 'host') {
      cur = val.split(/\s+/).filter((a) => ALIAS_RE.test(a)).map((alias) => ({ alias, hostname: '', identityFile: '' }));
      out.push(...cur);
    } else if (key === 'match') cur = [];
    else if (key === 'hostname') for (const c of cur) { if (!c.hostname) c.hostname = val; }
    else if (key === 'identityfile') for (const c of cur) { if (!c.identityFile) c.identityFile = val.replace(/^~(?=\/)/, home); }
  }
  return out;
}

function sshConfigPath(home) { return path.join(home, '.ssh', 'config'); }
function storePath(frapHome) { return path.join(frapHome, 'git-accounts.json'); }
function loadStore(frapHome) {
  try { const j = JSON.parse(fs.readFileSync(storePath(frapHome), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (_) { return {}; }
}
function saveStore(frapHome, data) {
  fs.mkdirSync(frapHome, { recursive: true });
  const f = storePath(frapHome);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(`${f}.tmp`, f);
}

/** Cuentas que salen de ~/.ssh/config (sin la personal). */
function sshAccounts(home) {
  let text = '';
  try { text = fs.readFileSync(sshConfigPath(home), 'utf8'); } catch (_) { return []; }
  const seen = new Set();
  return parseSshConfig(text, home).filter((h) => {
    if (!GIT_HOSTS.test(h.hostname) || !h.identityFile || seen.has(h.alias)) return false;
    seen.add(h.alias);
    return true;
  });
}

function gitGlobal(key) {
  return new Promise((resolve) => {
    execFile('git', ['config', '--global', '--get', key], { timeout: 3000 }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}

/** Lista para la UI: [{ id, label, personal, host, key, keyExists, login, name, email }]. */
async function list({ home, frapHome }) {
  const store = loadStore(frapHome);
  const [gname, gemail] = await Promise.all([gitGlobal('user.name'), gitGlobal('user.email')]);
  const tilde = (p) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
  const accounts = [{ id: 'personal', label: 'Personal', personal: true, host: '', key: '', keyExists: true, login: '', name: gname, email: gemail }];
  for (const a of sshAccounts(home)) {
    const s = store[a.alias] || {};
    let keyExists = false;
    try { keyExists = fs.statSync(a.identityFile).isFile(); } catch (_) { /* no existe */ }
    accounts.push({ id: a.alias, label: s.login || a.alias, personal: false, host: a.hostname.toLowerCase(), key: tilde(a.identityFile), keyExists, login: s.login || '', name: s.name || '', email: s.email || '' });
  }
  return { accounts, sshConfig: tilde(sshConfigPath(home)) };
}

function account(home, id) {
  const a = sshAccounts(home).find((x) => x.alias === id);
  if (!a) throw new Error(`No hay una cuenta de git «${id}» en ~/.ssh/config`);
  return a;
}

/** Guarda nombre y email de los commits de una cuenta (no la personal: esa es la de git config --global). */
function save({ home, frapHome }, { id, name = '', email = '' }) {
  id = String(id || '');
  if (id === 'personal') throw new Error('La cuenta personal usa git config --global: cámbiala desde la terminal');
  account(home, id);
  name = String(name).trim();
  email = String(email).trim();
  if (name.length > 100 || /[\r\n<>]/.test(name)) throw new Error('Nombre inválido');
  if (email && (email.length > 200 || !/^[^\s@<>]+@[^\s@<>]+$/.test(email))) throw new Error('Email inválido');
  const store = loadStore(frapHome);
  store[id] = { ...(store[id] || {}), name, email };
  saveStore(frapHome, store);
  return { ok: true };
}

/** Prueba la llave contra el servidor (ssh -T) y guarda el usuario que responde. */
function check({ home, frapHome }, { id }) {
  const a = account(home, String(id || ''));
  return new Promise((resolve) => {
    execFile('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new', '--', a.alias],
      { timeout: 15000 }, (err, stdout, stderr) => {
        const out = `${stdout || ''}\n${stderr || ''}`;
        const m = out.match(/Hi ([A-Za-z0-9-]+)!/) || out.match(/Welcome to GitLab, @([A-Za-z0-9._-]+)!/) || out.match(/logged in as ([A-Za-z0-9._-]+)/);
        if (!m) {
          const last = out.trim().split('\n').filter(Boolean).pop() || (err ? err.message : 'sin respuesta');
          resolve({ ok: false, error: last.slice(0, 300) });
          return;
        }
        const store = loadStore(frapHome);
        store[a.alias] = { ...(store[a.alias] || {}), login: m[1] };
        saveStore(frapHome, store);
        resolve({ ok: true, login: m[1] });
      });
  });
}

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Entorno de una sesión de claude con la cuenta `id`. Personal: {} (todo como está).
 * GIT_SSH_COMMAND con la llave de la cuenta (IdentitiesOnly), las URL https://<host>/ pasan a ssh y se vacía el
 * credential helper de ese host; autor y committer con su nombre y email si están puestos.
 */
function envFor({ home, frapHome }, id) {
  if (!id || id === 'personal') return {};
  const a = account(home, String(id));
  const host = a.hostname.toLowerCase();
  const s = loadStore(frapHome)[a.alias] || {};
  const env = {
    FRAP_GIT_ACCOUNT: a.alias,
    GIT_SSH_COMMAND: `ssh -o IdentitiesOnly=yes -o IdentityFile=${sq(a.identityFile)}`,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `url.git@${host}:.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://${host}/`,
    GIT_CONFIG_KEY_1: `credential.https://${host}.helper`,
    GIT_CONFIG_VALUE_1: '',
  };
  if (s.name) { env.GIT_AUTHOR_NAME = s.name; env.GIT_COMMITTER_NAME = s.name; }
  if (s.email) { env.GIT_AUTHOR_EMAIL = s.email; env.GIT_COMMITTER_EMAIL = s.email; }
  return env;
}

/**
 * Qué cuenta usa claude en un proyecto, según el estado de la UI:
 * carpeta → sección (la activa primero, luego en orden) → Ajustes → Personal. Devuelve { account, from, section? }.
 */
function resolve(st, projectId) {
  st = st || {};
  const p = (Array.isArray(st.projects) ? st.projects : []).find((x) => x && x.id === projectId);
  if (p && p.gitAccount) return { account: p.gitAccount, from: 'carpeta' };
  const offSections = (((st.modules || {}).off) || []).includes('left.sections');
  if (p && !offSections) {
    const secs = (Array.isArray(st.sections) ? st.sections : []).filter((s) => s && s.id !== 'all' && Array.isArray(s.projects) && s.projects.includes(p.id) && s.gitAccount);
    const active = (st.ui || {}).section;
    const sec = secs.find((s) => s.id === active) || secs[0];
    if (sec) return { account: sec.gitAccount, from: 'seccion', section: sec.id };
  }
  const def = ((st.settings || {}).claude || {}).gitAccount;
  if (def) return { account: def, from: 'ajustes' };
  return { account: 'personal', from: 'personal' };
}

module.exports = { parseSshConfig, list, save, check, envFor, resolve, FROM };
