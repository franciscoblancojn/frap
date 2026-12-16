# FRAP — instrucciones para agentes

FRAP es una alternativa ligera a Warp que corre en el navegador: 3 paneles (proyectos · terminal · procesos/config/prompts) para trabajar con `claude`, `codex` y `opencode` sobre una o varias carpetas.

## Reglas duras (no romper)

1. **`src/index.html` debe funcionar abriéndolo como `file://`.** Nada de build, bundlers, servidores web ni CDNs.
   - Solo scripts clásicos: nada de `<script type="module">`, `import` ni `export` (Chrome bloquea módulos en `file://`).
   - Las librerías y recursos de terceros van en `src/vendor/`: xterm.js 5.5.0, addon-fit 0.10.0, `codemirror/` (CodeMirror 5.65.18 concatenado, editor de la vista Código; ver su README) y `icons/` (logos de claude, codex y opencode, con su origen en `icons/README.md`).
2. **Cero dependencias npm** en runtime y en tests. El bridge usa solo la librería estándar de Node 18+ y Python 3.
3. **Nunca `innerHTML`** en `src/index.js`: se muestra contenido de archivos del usuario. Usa `h()` (crea nodos con `textContent`).
4. **Seguridad del bridge**: escucha solo en `127.0.0.1`, exige token y rechaza Origins `http(s)` (salvo los de `FRAP_ALLOW_ORIGINS`). `fs.*` queda limitado a `FRAP_FS_ROOT` (por defecto `$HOME`) más las carpetas extra que el usuario permite (`FRAP_FS_EXTRA` o `FRAP_HOME/fs-roots`, p. ej. `/var/www`; `checkExtraRoot` rechaza `/`, carpetas del sistema y genéricas como `/var` o `/usr`); la carpeta temporal de las IA `$TMPDIR/claude-<uid>` se permite sola si es del usuario y nadie más la puede escribir; fuera de las raíces la UI **pregunta** antes de permitir una carpeta, nunca la abre sin más, y `proc.kill` solo a descendientes de sesiones FRAP. No relajes esto: cualquier cambio en las raíces necesita test.
   - **Excepción: módulo Remoto** (`bridge/remote.js`). Es una puerta aparte, apagada por defecto, que solo existe mientras el usuario la enciende: escucha en la IP de la Wi-Fi (modo local) o en 127.0.0.1 detrás de un túnel (modo remoto). Exige la clave del QR (nueva en cada encendido), acepta solo su propio Origin, **cada dispositivo espera a que el usuario lo apruebe en la laptop** (la aprobación se guarda en `FRAP_HOME/remote.json` hasta quitarla o bloquearlo), se apaga sola sin uso y respeta los bloqueos. El celular solo puede lo de la lista blanca de `handle` (usar la IA, Mensajes, subir imágenes, crear sesiones de IA y cerrar **solo las que creó desde el celular** (`meta.origin: 'remote'`)): nada de crear/cerrar/editar carpetas, secciones o módulos, ni cerrar sesiones de la laptop, ni shell, BD, SSH o archivos. No amplíes esa lista ni relajes la clave, el Origin o el apagado sin un test en `tests/bridge.test.js`.
5. **Git**: `git.run` solo ejecuta el binario `git` con la lista blanca `GIT_ALLOWED`. No agregues subcomandos ni opciones que ejecuten código (`config`, `-c`, `--upload-pack`, `--exec`) sin un test que lo cubra.
6. **Bases de datos**:
   - Las contraseñas solo viven en `FRAP_HOME/databases.env` (0600): nunca en el estado de la UI, en localStorage ni en las respuestas del bridge (usa `publicConn`).
   - `frap-db.js` (agentes) es siempre solo lectura, sin flags para escribir.
   - `frap-db-crear.js` (agentes) es una puerta aparte que **solo crea** una conexión nueva, **sin contraseña** (no tiene opción de clave ni de edición): agrega un bloque al final de `databases.env` sin tocar lo existente, rechaza nombres o ids repetidos y la deja con «Uso por IA» apagado y «Solo lectura» activado salvo `--ia` / `--escritura-ui`. La contraseña la escribe la persona en la UI. Cualquier cambio necesita un test en `tests/db.test.js`.
   - No debilites `assertReadOnly` ni las capas del motor: cualquier cambio necesita un test en `tests/db.test.js`.
7. **SSH**: contraseñas solo en `FRAP_HOME/ssh.env` (0600) y se entregan a `ssh` por askpass, nunca en argv ni en el entorno de la terminal. Host y usuario se validan (nada que empiece por `-`) y van tras `--`. `frap-ssh.js` solo ve servidores con `ENABLED=1` y `AI=1`. Cambios aquí necesitan test en `tests/ssh.test.js`.
8. **WordPress**: los tokens solo viven en `FRAP_HOME/wordpress.env` (0600): nunca en la UI (usa `publicSite`) ni en la salida de `frap-wp.js`, que solo ve sitios con `ENABLED=1` y `AI=1`. Los permisos los decide el token en el sitio (plugin `frap-wordpress`, por defecto solo lectura). El plugin y el cliente (`bridge/wordpress.js`) cambian juntos; el plugin tiene su propio `AGENTS.md` y `npm run check`.
9. **Aveonline**: los tokens de la revisión por token solo viven en `FRAP_HOME/aveonline.env` (0600): nunca en la UI (usa `publicSite`; `ave.paste` no los devuelve) ni en la salida de `frap-ave.js`, que es de solo lectura y solo ve tiendas con `ENABLED=1` y `AI=1`. El plugin Aveonline y la app de Shopify (Aveonline Connect, tipo `shopify`) son otros repos: no se tocan sin pedirlo.
10. La UI está en español.

## Espejo FRAP ↔ FRAP-Rust (regla dura)

<!-- ESPEJO:INICIO -->
FRAP (`~/Work/frap`: UI web + bridge Node) y FRAP-Rust (`~/Work/frap-rust`: núcleo y app nativa) son **dos implementaciones del mismo producto** y se mantienen iguales. Esta sección es idéntica en los dos `CLAUDE.md`.

1. **Todo cambio, adición o eliminación en un proyecto se hace también en el otro, en el mismo trabajo.** Vale para la funcionalidad (operaciones del protocolo, módulos, ajustes, reglas de seguridad), la documentación (`README.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `CHANGELOG.md`) y el harness (`CLAUDE.md`, `scripts/check.js`, `scripts/deploy.js`, `scripts/espejo.js`, `tests/deploy.test.js`, `.github/workflows/release.yml`, `.gitignore` y los scripts de `package.json`).
2. **Si el otro lado no se puede hacer ahora** (p. ej. una operación que Node tiene y Rust aún no), se deja como pendiente explícito en `frap-rust/docs/PARITY.md` o en el `docs/ROADMAP.md` que corresponda. Nunca en silencio.
3. **Las operaciones del protocolo son el contrato.** La lista de Node es `frap-rust/docs/ops-node.json` (se regenera con `node scripts/node-ops.js > docs/ops-node.json` desde frap-rust). Una operación nueva o eliminada en el bridge de Node se refleja ahí en el mismo trabajo. Una operación que solo exista en Rust no se permite: se agrega también a Node.
4. **Lo propio de cada lenguaje** (comandos, dependencias, build, formato) se adapta; la regla, el flujo y la estructura no.
5. **`npm run check` lo comprueba** si encuentra el otro repo (`../frap` / `../frap-rust`, o `FRAP_DIR` / `FRAP_RUST_DIR`): mismos archivos de harness, mismos scripts de `package.json`, esta sección idéntica, `scripts/espejo.js` y `tests/deploy.test.js` idénticos, y operaciones de Node = `ops-node.json`. Si falla, arregla el espejo: no relajes el chequeo. Sin el otro repo (CI) se omite con un aviso; `FRAP_ESPEJO_ESTRICTO=1` lo vuelve error.
6. **Al terminar, di qué se espejó y qué quedó pendiente.**
<!-- ESPEJO:FIN -->

## Glosario (cómo habla el usuario)

- **ED** o **EC**: el editor de código (vista «Código» del panel central, módulo `center.code`, Alt+Shift+E; código en `index.js` con prefijo `code…`).
- **El otro**: FRAP-Rust (`~/Work/frap-rust`), si estás en FRAP; o FRAP, si estás en frap-rust.

## Estructura

```
src/index.html   layout de 3 paneles + modal
src/index.css    tema oscuro (variables CSS en :root)
src/index.js     toda la UI (IIFE): Bridge RPC, terminales xterm, paneles, modales, atajos
src/vendor/      xterm.js + addon-fit + codemirror/ + icons/ (no editar)
src/favicon.svg  favicon de FRAP
src/qr.js        generador de QR propio (script clásico: window.FrapQR) para el módulo Remoto
src/capture.html/.js  ventana de Captura (módulo «Captura»): pantallas por getDisplayMedia, foto con editor (región, recorte, zoom, lápiz) y video WebM; habla con FRAP por postMessage
bridge/frap-bridge.js  servidor WS: sesiones PTY, fs, ps, escaneo de config, estado
bridge/ws.js           WebSocket RFC 6455 mínimo (servidor + cliente para tests)
bridge/frap_pty.py     sesión PTY persistente (Python stdlib, desligada del bridge, socket Unix). NO renombrar a pty.py: tapa el módulo stdlib
bridge/db.js           conexiones de BD (.env), clasificador de solo lectura, ejecución vía mysql/psql/sqlite3
bridge/frap-db.js      CLI de SOLO LECTURA para agentes (lo usa la skill frap-db)
bridge/frap-db-crear.js CLI para agentes que SOLO CREA una conexión de BD sin contraseña (no edita ni borra)
bridge/ssh.js          servidores SSH (.env), argumentos de ssh, askpass, ejecución remota
bridge/frap-ssh.js     CLI para agentes: comandos en servidores con "Uso por IA" (skill frap-ssh)
bridge/frap-askpass.js SSH_ASKPASS: entrega la contraseña del .env a ssh
bridge/sftp.js         SFTP (pestaña Archivos): argumentos de sftp, escape de rutas, parseo de ls, ejecución batch
bridge/tunnels.js      túneles: puerta local (contraseña, Host, estáticos, WebSocket) + cloudflared / localhost.run (ssh) / ngrok
bridge/issues.js       módulo interno "Gestión de issues": local/issues/<ID>/, plantillas, skill frap-issues, zip de local/
bridge/frap-issues.js  CLI para agentes (skill frap-issues): new / list / path de las issues locales
bridge/scripts.js      módulo interno "Scripts": local/scripts/<carpeta>/, interruptores Usuario/IA, skill frap-scripts
bridge/frap-scripts.js CLI para agentes (skill frap-scripts): new / run (respeta «IA») / list
bridge/wordpress.js    integración WordPress: conexiones (URL + token) en wordpress.env, cliente de la API del plugin, skill frap-wordpress
bridge/frap-wp.js      CLI para agentes (skill frap-wordpress): info / get / create / update / delete en sitios con ENABLED=1 y AI=1
bridge/aveonline.js    integración Aveonline: tiendas (URL + token de la revisión por token) en aveonline.env, pegar token, cliente, skill frap-aveonline
bridge/frap-ave.js     CLI para agentes (skill frap-aveonline, solo lectura): info / pedidos / pedido / log en tiendas con ENABLED=1 y AI=1
bridge/api.js          módulo "API" (como Postman): peticiones en local/api/<carpeta>/<nombre>.req.json, variables por carpeta (_carpeta.json) y globales (_globales.json), envío HTTP, skill frap-api
bridge/frap-api.js     CLI para agentes (skill frap-api): list / new / run / show / vars / set-var
bridge/team.js         módulo "Equipo": personas en local/equipo/equipo.json, sesión de IA asignada (meta.person), sockDirFor (carpeta de sesiones, común a bridge y CLI), skill frap-equipo
bridge/frap-team.js    CLI para agentes (skill frap-equipo): quien (sube por sus procesos hasta su sesión de FRAP) / sesion (ícono y nombre de la sesión, p. ej. para las notas) / list / show
bridge/todos.js        módulo "Pendientes": local/pendientes/pendientes.json (prioridad, estado, dependencias, sesión de IA), orden topológico, skill frap-pendientes
bridge/frap-todo.js    CLI para agentes (skill frap-pendientes): add (queda vinculado a su sesión) / list / show / estado / edit
bridge/proyectos.js    módulo "Proyectos" (pestaña del panel derecho): local/proyectos/proyectos.json (título, ícono, descripción, carpeta, repos, personas, sesiones; una sesión = un proyecto), skill frap-proyectos
bridge/conexiones.js    modelo interno de Proyectos (sin pestaña): local/proyectos/conexiones.json, relaciones proyecto → proyecto o issue con título y descripción
bridge/frap-proyecto.js  CLI para agentes (skill frap-proyectos): contexto / list / show / new / edit / asignar / desasignar / persona / repo / conectar / conexiones / desconectar
bridge/messages.js     módulo "Mensajes" (pestaña del panel derecho): local/mensajes/mensajes.json, para personas y de PR (url + acción), estado pendiente/enviado, sesión de IA, skill frap-mensajes
bridge/frap-msg.js     CLI para agentes (skill frap-mensajes): add / pr / list / show / edit / enviado
bridge/remote.js       módulo «Remoto» (celular por QR): puerta aparte (Wi-Fi local o túnel), clave por encendido, dispositivos (sacar/bloquear), apagado sin uso, lista blanca de acciones
bridge/remote-page.html  la página móvil que sirve esa puerta (sesiones, chat de la IA con permisos y segundo plano, Mensajes); sin innerHTML
bridge/gitaccounts.js  cuentas de git de las sesiones de claude: Host de ~/.ssh/config, nombre/email en FRAP_HOME/git-accounts.json, carpeta → sección → Ajustes → personal, entorno (llave, https→ssh, autor)
bridge/aiconfig.js     Ajustes → 🤖 IA: lee y escribe SOLO las opciones de su lista (OPTIONS) en ~/.claude/settings.json, ~/.codex/config.toml y ~/.config/opencode/opencode.json(c), sin tocar el resto
bridge/sessfile.js     sessions.json de cada carpeta: conversación de IA de cada terminal (claude/codex/opencode: id + nombre) para reabrirla; fuera de git con .git/info/exclude
bridge/drops.js        archivos arrastrados a una terminal: buscar su ruta (nombre + tamaño + fecha) en las raíces o guardar una copia en FRAP_HOME/arrastrados
bridge/captures.js     módulo «Captura»: fotos (.png) y videos (.webm) en local/capturas/ (solo nombres simples), escritura por trozos
bridge/alerts.js       alertas que pide la IA (pestaña Alertas, interruptor «IA» en FRAP_HOME/alerts/ai.json): bandeja FRAP_HOME/alerts/inbox → evento `alert` a la UI, skill frap-alertas
bridge/frap-alert.js   CLI para agentes (skill frap-alertas): ya / en / a-las / diaria / list
integrations/wordpress/frap-wordpress/  plugin de WordPress (PHP) del lado del sitio: se publica en su propio repo con git subtree (ver su README)
local/                 datos locales de FRAP (issues…): ignorada en git, nunca se sube
tests/bridge.test.js   tests de integración del bridge (node:test)
tests/db.test.js       clasificador, parsers, .env, motores y CLI
tests/deploy.test.js   versión, notas y CHANGELOG de npm run push-v (idéntico al de frap-rust)
tests/ssh.test.js      .env, argumentos, askpass, CLI frap-ssh y sftp (con un ssh falso; sftp contra el sftp-server local si existe)
scripts/check.js       chequeos estáticos + reglas de arriba
scripts/deploy.js      npm run push-v: versión, CHANGELOG.md, commit, tag vX.Y.Z y push (release: .github/workflows/release.yml)
scripts/espejo.js      chequeo del espejo con ~/Work/frap-rust (idéntico en los dos repos; lo corre `npm run check`)
scripts/install-cloudflared.sh  instala cloudflared en FRAP_HOME/bin (proveedor recomendado de los túneles)
scripts/install-whisper.sh  instala whisper.cpp + modelo en FRAP_HOME/whisper (módulo de voz, transcripción local)
scripts/install-piper.sh    instala Piper + una voz en español en FRAP_HOME/piper (lectura en voz de los mensajes de la IA)
docs/                  arquitectura, protocolo y roadmap
```

## Comandos

- `npm run check`: chequeos estáticos, espejo con frap-rust y tests. **Córrelo antes de dar algo por terminado.**
- `npm test`: solo los tests del bridge.
- `npm run push-v -- patch|minor|major`: publica una versión (check, versión en `package.json`, CHANGELOG, commit con todo lo pendiente, tag `vX.Y.Z`, push; la release la crea `.github/workflows/release.yml`). La versión vive solo en `package.json`. **No lo corras tú**: lo corre el usuario. Anota lo nuevo en `CHANGELOG.md` bajo «[Sin publicar]».
- `npm start`: lanza el bridge y abre la UI (`npm run bridge` la lanza sin abrir).

## Cómo trabajar

- **No se agregan módulos nuevos al panel izquierdo.** Los módulos nuevos van como pestaña del panel derecho. Si el usuario pide un módulo «en el panel izquierdo», **pregúntale antes de empezar** si de verdad es el izquierdo: suele confundir izquierdo y derecho (ya pasó con Pendientes, Mensajes y Remoto).
- **El bridge en uso lo inicia y lo reinicia siempre el usuario.** No lo detengas, no lo reinicies ni lances otro (tampoco con `setsid`/`nohup`). Cuando un cambio necesite reiniciarlo, díselo al final de tu respuesta («reinicia el bridge y recarga la página»). Los bridges de prueba aislados (tests, harness en un tmpdir con su propio `FRAP_HOME` y puerto) sí puedes lanzarlos y cerrarlos.
- Si la UI empieza a usar una operación nueva del bridge, agrégala a `REQUIRED_OPS` en `index.js`: así un bridge viejo en ejecución muestra el aviso de reiniciar.
- Una operación nueva del bridge se agrega en `ops` de `frap-bridge.js`, se documenta en `docs/ARCHITECTURE.md` (tabla del protocolo) y se cubre con un test en `tests/bridge.test.js`.
- Los tests aíslan `HOME`, `FRAP_HOME` y `FRAP_FS_ROOT` en un tmpdir. Nunca dependas del `~/.claude` real.
- Las sesiones **sobreviven al bridge**: un test que crea terminales debe cerrarlas con `session.kill`, porque matar el bridge no basta y quedarían procesos vivos.
- Los tests de SQLite corren siempre. Los de MySQL y PostgreSQL solo si defines `FRAP_TEST_MYSQL` / `FRAP_TEST_PG` con el JSON de la conexión (ver la cabecera de `tests/db.test.js`).
- El estado de la UI vive en `state` (index.js). Se persiste en localStorage y en `~/.config/frap/state.json` vía `state.set`, y gana el `savedAt` más reciente. Las terminales **no** se persisten en el estado: se derivan de `sessions.list` del bridge (`meta.projectId`). Solo se guarda una foto (`state.lastTerms`) para ofrecer reabrirlas si al conectar faltan (equipo apagado o reiniciado).
- Para cambios visuales, verifica en un navegador real: abre `src/index.html` con el bridge corriendo y revisa la consola.
- Actualiza `docs/ROADMAP.md` cuando completes o agregues ítems.
