# Changelog

Cambios de FRAP por versión. Escribe aquí lo nuevo mientras trabajas; `npm run push-v -- patch|minor|major` convierte «[Sin publicar]» en la versión nueva (si está vacía, usa los commits desde la versión anterior).

## [Sin publicar]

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
