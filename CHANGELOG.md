# Changelog

Cambios de FRAP por versión. Escribe aquí lo nuevo mientras trabajas; `npm run push-v -- patch|minor|major` convierte «[Sin publicar]» en la versión nueva (si está vacía, usa los commits desde la versión anterior).

## [Sin publicar]

- FRAP Visor → Proyectos: botón «⬇ Exportar» que descarga el grafo completo como un .html suelto (sin dependencias), solo para mirar, con zoom con la rueda y mover arrastrando; un clic en un proyecto resalta sus flechas (como en la app) y doble clic abre una modal con su información (descripción, carpetas, repos, servidores, personas y conexiones; Esc o clic fuera la cierra).
- FRAP Visor → Proyectos: las flechas del grafo ya no son diagonales; van en tramos rectos horizontales y verticales con las esquinas curvas (como en Excalidraw), esquivan los proyectos que hay en medio, las de un mismo par van por carriles paralelos y el título se coloca donde no tapa ningún proyecto.
- FRAP Visor → Proyectos: el grafo ocupa todo el alto y el ancho del visor y se navega como en Figma: la rueda mueve, Ctrl+rueda (o el pellizco del trackpad) hace zoom, arrastrar el fondo mueve, y arrastrar un proyecto lo reubica (la posición de cada uno y la vista se guardan; «↺ Ordenar» vuelve al orden automático). Botones −, ＋, ⤢ Ajustar y ＋ Conectar. Con muchos proyectos el orden automático parte las filas largas en líneas de 8, y los títulos de las flechas solo se ven al acercar o al elegir un proyecto. Las conexiones pasan a un panel plegable (cerrado por defecto) debajo del lienzo. Además el visor ya no se repinta cada 2 s en las pestañas Proyectos e Issues (solo en Sesiones), lo que habría cancelado el arrastre.
- Proyectos: **carpetas** y **repositorios** son listas de campos de texto (＋ agregar / ✕ quitar; las carpetas con 📂 para elegirlas), y cada repositorio tiene un botón ↗ que lo abre en otra pestaña del navegador (`git@github.com:org/repo.git` se convierte en `https://github.com/org/repo`; también en el detalle del proyecto). Sección nueva **Servidores**: enlaza el proyecto con los SSH de FRAP y dice de qué entorno es cada uno (QA, Pruebas o Producción, con nota); solo se guarda el id y el nombre del servidor, nunca datos de acceso. Una `carpeta` guardada antes se migra sola a la lista. La IA lo maneja con `frap-proyecto carpeta` y `frap-proyecto servidor … --tipo qa|pruebas|produccion`, y `contexto` los lista. Sin operaciones nuevas en el bridge (cambia la forma de `proyectos.save/list`): nada nuevo que espejar en `ops-node.json`; el modelo se porta con `proyectos.*` (Fase 4, ver `frap-rust/docs/PARITY.md`).
- Proyectos: modelo interno **Conexiones** (sin módulo propio; `bridge/conexiones.js`, `local/proyectos/conexiones.json`): una relación dirigida con título y descripción entre un proyecto y otro proyecto o una issue (p. ej. Front → «Integración» → API de autenticación; Front → «Origen» → AVE-303), para llevar la trazabilidad. Operaciones `conexiones.list/save/delete`; borrar un proyecto borra sus conexiones. La IA las maneja con `frap-proyecto conectar / conexiones / desconectar` y `contexto` las incluye. El **FRAP Visor** (👁) ahora tiene tres pestañas arriba (a pantalla completa; los modales y avisos suben por encima del visor; la pestaña Proyectos del panel derecho queda como una simple lista, sin pestañas ni grafo): **Sesiones** (lo de antes, más las conexiones de cada proyecto), **Proyectos** (grafo con flechas entre proyectos, clic para resaltar y editar) e **Issues** (las issues conectadas, con quién las conecta y por qué). Espejo: pendiente en FRAP-Rust (Fase 4).
- Módulo «Proyectos» (pestaña del panel derecho, `right.proyectos`): cada proyecto tiene título, ícono, descripción, carpeta, repositorios de git (con nota), personas del equipo y sesiones de IA, en `local/proyectos/proyectos.json`. La IA lo lee y lo cambia con el CLI `bridge/frap-proyecto.js` (skill `frap-proyectos`): `contexto` (proyecto de su sesión, o el de su carpeta), `asignar <proyecto>` (esta sesión; una sesión solo está en un proyecto), `persona <proyecto> <nombre>`, `repo`, `new`, `edit`. Así «asigna esta sesión al proyecto X» o «asigna a Juan a este proyecto» funciona, y la IA tiene el contexto antes de preguntar. Desde la UI: ＋ Nuevo, editar (doble clic), «🤖 Asignar sesión…» y «Copiar contexto». Operaciones nuevas `proyectos.list/save/delete/import/skill/setSkill`; borrar a una persona del Equipo la quita de los proyectos. Espejo: pendiente en FRAP-Rust (Fase 4, ver `frap-rust/docs/PARITY.md`).
- WordPress: el recurso `product_brands` (marcas de WooCommerce) aparece en el texto de la skill y en `docs/codex-wordpress.md`; lo da el plugin frap-wordpress 1.3.0. FRAP-Rust no tiene integración de WordPress: nada que espejar.
- Pestaña DB: el editor SQL ahora es CodeMirror con colores (modo MySQL, PostgreSQL o SQLite según la conexión; numeración de líneas, paréntesis y Ctrl+Enter), el botón «Ejecutar» muestra un loader y el resultado, uno al centro mientras corre la consulta, y entre el editor y el resultado hay una barra que se arrastra para repartir el alto (ícono ⇕ al pasar el ratón; doble clic la restablece; se guarda).
- Bases de datos (modo escritura, solo MySQL/MariaDB): ya se acepta `SET` de sesión para variables inofensivas (`FOREIGN_KEY_CHECKS`, `UNIQUE_CHECKS`, `SQL_MODE`, `SQL_NOTES`, `TIME_ZONE`, `NAMES`, `CHARACTER SET`…), de a una por sentencia y con valor simple; antes un script que empezaba con `SET FOREIGN_KEY_CHECKS=0` se rechazaba. Siguen rechazados `SET GLOBAL/PERSIST`, `SET PASSWORD/ROLE/TRANSACTION`, variables de usuario, `sql_log_bin`, `autocommit` y asignaciones múltiples. La conexión de solo lectura no cambia. Pendiente de espejo en FRAP-Rust (Fase 3).
- Bases de datos: nuevo CLI `bridge/frap-db-crear.js` para que un agente **cree** una conexión nueva **sin contraseña** (la persona la pega después en el panel «Bases de datos»). Solo crea: no hay opción de clave ni de edición, agrega un bloque al final de `databases.env` sin reescribir lo existente, rechaza nombres o ids repetidos y valida host, usuario y base. Queda con «Uso por IA» apagado y «Solo lectura» activado salvo `--ia` / `--escritura-ui`. `frap-db.js` sigue siendo solo lectura. Pendiente de espejo en FRAP-Rust (ver `frap-rust/docs/PARITY.md`).
- Terminales: copiar de una sesión de IA ya no deja un portapapeles que no se pega en otras apps. La copia que hace la propia IA con el ratón (escape OSC 52, que xterm ignoraba) ahora llega al portapapeles, y lo copiado (Ctrl+C, Ctrl+Shift+C, «copiar todo») pierde espacios duros, caracteres invisibles y de control y los espacios al final de línea.
- Bases de datos (panel derecho): el nombre de cada conexión usa todo el ancho y se parte en varias líneas si es largo; el motor (mysql…) y «lectura» pasan a su propia línea, y el host/id también se parte en vez de cortarse.
- Módulo «Artefactos» (pestaña del panel derecho): agrega artefactos por URL (p. ej. `claude.ai/artifact/…`), lista, filtra, edita, elimina y los abre como pestaña interna en el panel central; los de claude.ai (que prohíbe los iframes) se abren como ventana de app con la operación nueva `open.app` (Chromium `--app=`).
- Espejo con FRAP-Rust (`~/Work/frap-rust`): regla en `CLAUDE.md` y chequeo `scripts/espejo.js` dentro de `npm run check` (mismo harness, mismos scripts, mismo contrato de operaciones).
- `scripts/deploy.js`: nombre del proyecto parametrizado (`NAME`/`SLUG`), para compartirlo con frap-rust.

## [1.0.0] - 2026-12-08

- TORRE :(
- sistema de cuentas git
- ajustes de Visor
- Modo visor
- ajustes de importacion
- opciones y menu de ia
- Ajustes de exportacion
- ajustes de modulo de mensajes
- ajustes de orden
- Ajustes de roles
- Ajustes visuales del modulo de equipo
- ajustes de mensajes
- modulo chat
- ajuste de mensajes
- fix duplicacodr de mensajes
- mejor narrador
- abrir otros archivos
- modulo de lectura  de audios
- Guardar sesiones
- abir archivos y guardar sessiones
- ajustes de capture
- frap-wordpress 1.2.0
- frap-wordpress: descargar kit para IA (zip con .env, CLI wp.js, instrucciones, skill y api.json)
- frap-wordpress 1.1.0
- ajustes de plugin y modulo de captura
- ajustes de modulo de mensajes
- ajustes de modulo de mensajes
- ajustes de sessiones ia
- funcionalidad atrás en movil
- ajustes de notificaciones
