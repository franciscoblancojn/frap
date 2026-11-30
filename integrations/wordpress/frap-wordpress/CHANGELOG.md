# Changelog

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
