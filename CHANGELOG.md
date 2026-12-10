# Changelog

Cambios de FRAP por versión. Escribe aquí lo nuevo mientras trabajas; `npm run push-v -- patch|minor|major` convierte «[Sin publicar]» en la versión nueva (si está vacía, usa los commits desde la versión anterior).

## [Sin publicar]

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
