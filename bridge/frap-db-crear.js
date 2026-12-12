#!/usr/bin/env node
'use strict';
// frap-db-crear: CREA una conexión de base de datos en FRAP, SIN contraseña. No edita ni borra nada.
// Para agentes: la persona pega la contraseña después, en FRAP → panel "Bases de datos".
// No existe ninguna opción para pasar la contraseña (no queda en argv ni en el historial) ni para editar.
//
//   node bridge/frap-db-crear.js --nombre "A-devqa-x" --host 192.168.0.132 --usuario u --base mi_base \
//        [--motor mysql|postgres|sqlite] [--puerto 3306] [--escritura-ui] [--ia]
//
// Por defecto la conexión queda con "Uso por IA" APAGADO y "Solo lectura" ACTIVADO (--ia y --escritura-ui
// las encienden de forma explícita). Si el nombre o el id ya existen, se rechaza.

const path = require('path');
const os = require('os');
const db = require('./db');

const FRAP_HOME = process.env.FRAP_HOME || path.join(os.homedir(), '.config', 'frap');
const ENV_FILE = process.env.FRAP_DB_ENV || path.join(FRAP_HOME, 'databases.env');

const USAGE = `frap-db-crear — crea una conexión de BD en FRAP, sin contraseña (solo crear, nunca editar)

Uso:
  frap-db-crear --nombre <nombre> --host <host> --usuario <usuario> --base <base> [opciones]
  frap-db-crear --nombre <nombre> --motor sqlite --base <archivo.db>

Opciones:
  --motor mysql|postgres|sqlite   (por defecto mysql)
  --puerto <n>                    (por defecto el del motor)
  --escritura-ui                  permite escribir desde la pestaña DB de la UI (sin DELETE/DROP/TRUNCATE)
  --ia                            habilita "Uso por IA" (por defecto queda apagado)

La contraseña NO se pasa aquí: se escribe en FRAP → panel "Bases de datos".
Conexiones: ${ENV_FILE}`;

function fail(msg) { process.stderr.write(`frap-db-crear: ${msg}\n`); process.exit(1); }

const VALUE_FLAGS = { '--nombre': 'name', '--motor': 'engine', '--host': 'host', '--puerto': 'port', '--usuario': 'user', '--base': 'database' };
const BOOL_FLAGS = { '--escritura-ui': 'uiWrite', '--ia': 'ai' };

const args = process.argv.slice(2);
if (!args.length || args.includes('-h') || args.includes('--help')) { console.log(USAGE); process.exit(0); }
const input = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (VALUE_FLAGS[a]) {
    const v = args[++i];
    if (v === undefined || v.startsWith('--')) fail(`falta el valor de ${a}`);
    input[VALUE_FLAGS[a]] = v;
  } else if (BOOL_FLAGS[a]) input[BOOL_FLAGS[a]] = true;
  else if (/^--(clave|contrasena|contraseña|password|pass|editar|actualizar|borrar)/i.test(a)) {
    fail(`"${a}" no existe: este comando solo crea, sin contraseña ni edición. La clave se escribe en FRAP.`);
  } else fail(`opción desconocida: ${a}\n\n${USAGE}`);
}
try {
  const id = db.appendConnection(ENV_FILE, input, 'bridge/frap-db.js');
  const c = db.loadConnections(ENV_FILE).find((x) => x.id === id);
  console.log(`Conexión creada: id "${id}" · ${c.engine} · ${c.engine === 'sqlite' ? c.database : `${c.user}@${c.host}:${c.port}/${c.database}`}`);
  console.log(`Contraseña: vacía. Escríbela en FRAP → panel "Bases de datos" → "${c.name}".`);
  console.log(`Uso por IA: ${c.ai ? 'ENCENDIDO' : 'apagado'} · Solo lectura en la UI: ${c.uiWrite ? 'desactivada (escritura sin DELETE/DROP/TRUNCATE)' : 'activada'}`);
} catch (e) { fail(e.message); }
