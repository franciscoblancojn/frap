# FRAP WordPress — Reglas para IAs

## Código
- **PHP 7.4+**, estándares de WordPress. Clases y funciones con prefijo `FRAPWP_`.
- **JavaScript ES5 + jQuery** (sin arrow functions, `let`/`const` ni template literals). Funciones con prefijo `frapwp_`.
- **CSS** con prefijo `frapwp-` (las clases `fwue-` son de `wordpress_utils`).
- Escapar toda salida (`esc_html`, `esc_attr`, `esc_url`, `wp_kses_post`) y sanitizar toda entrada.

## Seguridad
- Toda ruta REST usa `'permission_callback' => [FRAPWP_AUTH::class, 'check']` (`npm run check` lo verifica).
- El token solo se guarda como hash (`FRAPWP_USE_DATA_TOKENS::hash`). Nunca se guarda, registra ni devuelve en claro, salvo una vez al crearlo.
- Todo recurso nuevo pasa por `FRAPWP_RESOURCES`: lista blanca de rutas internas y acciones. Por defecto solo lectura; lo que tiene datos personales empieza apagado.
- Las peticiones internas se hacen con `rest_do_request` como el usuario que creó el token (administrador): WordPress valida y sanea como siempre.
- Formularios del admin: `check_admin_referer(FRAPWP_API_TOKENS::NONCE)` + `current_user_can('manage_options')`.
- El token de GitHub de `FWUUpdate` está en `index.php` (`token_array_split`, solo lectura a repos públicos), como en los demás plugins del autor. No agregar otras claves o secretos al código: `npm run check` falla si encuentra un token escrito de corrido.

## Arquitectura
- `index.php`: cabecera y constantes `FRAPWP_*`. Sin lógica.
- `src/_.php`: cargador maestro. Cada carpeta tiene su `_.php`.
- `src/data`: opciones (`FRAPWP_TOKENS`). `src/services`: recursos, autenticación y proxy a la API. `src/api`: rutas REST y formularios. `src/page`: página del admin.
- `src/services/kit.php` + `src/kit/wp.js`: «Descargar kit» (zip para IA: `.env`, CLI `wp.js`, AGENTS.md/CLAUDE.md, skill, `api.json`, README). `wp.js` es Node 18+ sin dependencias (no es JS del admin: no aplica ES5) y lee el token **solo** de `.env`. El zip se arma en PHP puro (sin `ZipArchive`). El token en claro solo existe al crearlo (kit en sus 10 minutos, una vez) o al generar uno nuevo (`rotate`: el anterior deja de valer).
- Plugin genérico: **no** usar nombres ni textos de un sitio concreto.
- El cliente de este plugin es FRAP (`bridge/wordpress.js` y `bridge/frap-wp.js` del repo de FRAP): si cambia la API, se actualizan juntos.

## Publicar
- El código vive en el repo de FRAP (`integrations/wordpress/frap-wordpress`). El repo del plugin recibe esta carpeta con `git subtree split` (`scripts/publish.sh`): no se edita allá.
- Anotar los cambios en `CHANGELOG.md` bajo `## [Sin publicar]`.
- `npm run push-v -- patch|minor|major`.
