# Changelog

## [1.4.0] - 2026-12-18

### Añadido
- Recurso **Atributos de productos** (`product_attributes` → `/wc/v3/products/attributes`) con sus términos (`product_attributes/<id>/terms[/<id>]`): ver, crear, editar y eliminar atributos globales y sus valores, con los permisos por acción del recurso. Así se pueden crear los términos que necesita un producto antes de asignárselos. Los tokens existentes lo tienen apagado hasta que se marque en Tokens.

## [1.3.0] - 2026-12-11

### Añadido
- Recurso **Marcas de productos** (`product_brands` → `/wc/v3/products/brands`): ver, crear, editar y eliminar marcas (nombre, slug, descripción, imagen) con permisos por acción como los demás. Solo aparece si existe la taxonomía `product_brand` (WooCommerce 9.6+). Los tokens existentes lo tienen apagado hasta que se marque en Tokens.

## [1.2.0] - 2026-11-30

### Añadido
- **Descargar kit** (Tokens): un `.zip` para usar el sitio desde cualquier IA (Claude Code, Codex, opencode, Cursor…) sin FRAP: `.env` (URL de la API y token), CLI `wp.js` (Node 18+, sin dependencias; lee el token de `.env` y nunca lo imprime; funciona con y sin enlaces permanentes), `AGENTS.md` y `CLAUDE.md` (instrucciones y reglas para la IA, con los permisos del token), skill de Claude Code, `api.json` (base, cabecera, permisos y una petición de ejemplo por acción permitida) y `README.md` (uso, seguridad y curl). Con el token: al crearlo (en sus 10 minutos, una vez) o «con token nuevo» (genera otro con los mismos permisos y vencimiento; el anterior deja de funcionar). Sin él: el `.env` va con el token vacío para pegarlo.

## [1.1.0] - 2026-11-30

### Añadido
- Productos (y sus variaciones): al editar, permisos por **grupos de campos** (nombre, descripciones, estado, precios, inventario, SKU, envío, impuestos, categorías, imágenes, atributos, relacionados, tipo/descargas y metadatos). Un campo fuera de los grupos permitidos (o de ninguno) responde 403 sin cambiar nada; se revisan el cuerpo y la query. Los tokens nuevos traen todos menos «Tipo, virtual, descargas» y «Metadatos»; los tokens anteriores siguen pudiendo editar todo hasta que se guarden sus permisos. Filtro `frapwp_field_groups` para agregar o cambiar grupos.
- `/info` incluye por recurso los grupos de campos (`fields`: etiqueta, campos y si están permitidos).

## [1.0.1] - 2026-11-22

### Añadido
- Tokens de integración con vencimiento (24 horas por defecto, de 1 hora a 30 días), renovar sin cambiar el valor, revocar y eliminar. Solo se guarda el hash.
- Permisos por recurso y acción (ver, crear, editar, eliminar); por defecto solo lectura y sin datos personales.
- API `frap/v1` (`/info` y recursos) que traduce a la API REST de WordPress y WooCommerce.
- Pestañas Tokens, Actividad y Cómo conectar.
