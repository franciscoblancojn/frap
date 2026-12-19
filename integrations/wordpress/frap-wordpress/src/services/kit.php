<?php

/**
 * «Descargar kit» (WordPress → FRAP → Tokens): un .zip para que cualquier IA (Claude Code, Codex, opencode, Cursor…)
 * o persona use la API del plugin con un token:
 *
 *   <carpeta>/.env                     FRAPWP_API y FRAPWP_TOKEN (vacío si el kit va sin token)
 *   <carpeta>/.gitignore               ignora .env
 *   <carpeta>/wp.js                    CLI (Node 18+, sin dependencias): lee .env, nunca imprime el token
 *   <carpeta>/README.md                para personas: requisitos, uso y curl
 *   <carpeta>/AGENTS.md, CLAUDE.md     instrucciones para la IA (mismo texto)
 *   <carpeta>/.claude/skills/<skill>/SKILL.md   skill para Claude Code
 *   <carpeta>/api.json                 la API en datos: base, cabecera, recursos, permisos, peticiones de ejemplo
 *
 * El token solo existe en claro al crearlo o al generar uno nuevo (del resto solo se guarda el hash): sin él, el
 * .env va con FRAPWP_TOKEN vacío para pegarlo. Los permisos van como foto del momento: `node wp.js info` da los actuales.
 */
class FRAPWP_KIT
{
    /** Ejemplos de cuerpo por recurso (crear / editar). */
    const EXAMPLES = [
        'posts' => ['create' => ['title' => 'Título', 'content' => '<p>Texto</p>', 'status' => 'draft'], 'update' => ['title' => 'Nuevo título']],
        'pages' => ['create' => ['title' => 'Título', 'content' => '<p>Texto</p>', 'status' => 'draft'], 'update' => ['content' => '<p>Nuevo texto</p>']],
        'media' => ['update' => ['alt_text' => 'Descripción de la imagen', 'title' => 'Título']],
        'categories' => ['create' => ['name' => 'Nombre', 'description' => ''], 'update' => ['name' => 'Otro nombre']],
        'tags' => ['create' => ['name' => 'Nombre'], 'update' => ['name' => 'Otro nombre']],
        'comments' => ['create' => ['post' => 123, 'content' => 'Comentario'], 'update' => ['status' => 'approved']],
        'products' => ['create' => ['name' => 'Producto', 'type' => 'simple', 'regular_price' => '19900', 'description' => 'Descripción', 'status' => 'draft'], 'update' => ['regular_price' => '19900']],
        'product_categories' => ['create' => ['name' => 'Categoría'], 'update' => ['name' => 'Otro nombre']],
        'product_brands' => ['create' => ['name' => 'Marca'], 'update' => ['description' => '<p>Descripción de la marca</p>']],
        'product_attributes' => ['create' => ['name' => 'Material', 'slug' => 'material'], 'update' => ['name' => 'Otro nombre']],
        'coupons' => ['create' => ['code' => 'DESCUENTO10', 'discount_type' => 'percent', 'amount' => '10'], 'update' => ['amount' => '15']],
        'orders' => ['update' => ['status' => 'completed']],
    ];

    public static function slug($text)
    {
        $s = sanitize_title($text);
        return '' !== $s ? $s : 'sitio';
    }

    /** Nombre de la carpeta y del zip: wp-<sitio>-<token>. */
    public static function folder($row)
    {
        $host = wp_parse_url(home_url(), PHP_URL_HOST) ?: 'sitio';
        return 'wp-' . self::slug($host) . '-' . self::slug($row['name'] ?? 'token');
    }

    /** Ejemplo de edición con un campo que el token SÍ puede cambiar (si los campos están limitados). */
    private static function update_example($row, $key)
    {
        $ex = self::EXAMPLES[$key]['update'] ?? ['campo' => 'valor'];
        $groups = FRAPWP_RESOURCES::field_groups($key);
        $allowed = FRAPWP_RESOURCES::allowed_groups($row, $key);
        if (!$groups || null === $allowed) {
            return $ex;
        }
        foreach (array_keys($ex) as $f) {
            foreach ($allowed as $g) {
                if (in_array($f, $groups[$g]['fields'], true)) {
                    return $ex;
                }
            }
        }
        $samples = ['regular_price' => '19900', 'stock_quantity' => 10, 'name' => 'Nuevo nombre', 'description' => 'Texto', 'status' => 'draft', 'sku' => 'SKU-1', 'weight' => '1.5', 'tax_status' => 'taxable', 'categories' => [['id' => 9]], 'images' => [['id' => 42]], 'attributes' => [], 'upsell_ids' => [], 'type' => 'simple', 'meta_data' => [['key' => 'clave', 'value' => 'valor']]];
        foreach ($allowed as $g) {
            foreach ($groups[$g]['fields'] as $f) {
                if (isset($samples[$f])) {
                    return [$f => $samples[$f]];
                }
            }
        }
        return [];
    }

    /** api.json: todo lo que hace falta para hacer peticiones, en datos. */
    public static function api($row, $has_token)
    {
        global $wp_version;
        $base = rest_url(FRAPWP_NAMESPACE);
        $summary = FRAPWP_RESOURCES::summary($row);
        $requests = [['nombre' => 'Info del sitio y permisos del token', 'metodo' => 'GET', 'ruta' => '/info', 'cli' => 'node wp.js info']];
        foreach (FRAPWP_RESOURCES::all() as $key => $r) {
            $acts = $summary[$key]['allowed'];
            if (in_array('read', $acts, true)) {
                $requests[] = ['nombre' => 'Listar ' . $r['label'], 'metodo' => 'GET', 'ruta' => '/' . $key, 'parametros' => ['search' => '…', 'per_page' => 20, 'page' => 1, '_fields' => 'id,name,title'], 'cli' => 'node wp.js get ' . $key . ' per_page=20 _fields=id,name,title'];
                if (empty($r['list_only'])) {
                    $requests[] = ['nombre' => 'Ver uno (' . $r['label'] . ')', 'metodo' => 'GET', 'ruta' => '/' . $key . '/{id}', 'cli' => 'node wp.js get ' . $key . '/123'];
                }
            }
            if (in_array('create', $acts, true)) {
                $body = self::EXAMPLES[$key]['create'] ?? ['campo' => 'valor'];
                $requests[] = ['nombre' => 'Crear (' . $r['label'] . ')', 'metodo' => 'POST', 'ruta' => '/' . $key, 'cuerpo' => $body, 'cli' => 'node wp.js create ' . $key . " '" . wp_json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "'"];
            }
            if (in_array('update', $acts, true)) {
                $body = self::update_example($row, $key);
                $requests[] = ['nombre' => 'Editar (' . $r['label'] . ')', 'metodo' => 'PUT', 'ruta' => '/' . $key . '/{id}', 'cuerpo' => $body, 'cli' => 'node wp.js update ' . $key . "/123 '" . wp_json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "'"];
            }
            if (in_array('delete', $acts, true)) {
                $requests[] = ['nombre' => 'Eliminar (' . $r['label'] . ')', 'metodo' => 'DELETE', 'ruta' => '/' . $key . '/{id}', 'parametros' => ['force' => 'true (opcional: sin él va a la papelera)'], 'cli' => 'node wp.js delete ' . $key . '/123'];
            }
            if (!empty($r['sub']) && in_array('read', $acts, true)) {
                foreach ($r['sub'] as $sub) {
                    $requests[] = ['nombre' => 'Listar ' . $sub . ' de un ' . strtolower($r['label']), 'metodo' => 'GET', 'ruta' => '/' . $key . '/{id}/' . $sub, 'cli' => 'node wp.js get ' . $key . '/123/' . $sub];
                    if ('terms' === $sub && in_array('create', $acts, true)) {
                        $requests[] = ['nombre' => 'Crear un término de un atributo', 'metodo' => 'POST', 'ruta' => '/' . $key . '/{id}/' . $sub, 'cuerpo' => ['name' => 'Valor'], 'cli' => 'node wp.js create ' . $key . '/123/' . $sub . " '{\"name\":\"Valor\"}'"];
                    }
                    if (in_array('update', $acts, true)) {
                        $requests[] = ['nombre' => 'Editar una de ' . $sub, 'metodo' => 'PUT', 'ruta' => '/' . $key . '/{id}/' . $sub . '/{id}', 'cuerpo' => self::update_example($row, $key), 'cli' => 'node wp.js update ' . $key . '/123/' . $sub . "/456 '" . wp_json_encode(self::update_example($row, $key), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "'"];
                    }
                }
            }
        }
        return [
            'formato' => 'frap-wordpress-kit/1',
            'generado' => wp_date('c'),
            'sitio' => ['nombre' => get_bloginfo('name'), 'url' => home_url(), 'wordpress' => $wp_version, 'woocommerce' => defined('WC_VERSION') ? WC_VERSION : null, 'plugin' => function_exists('FRAPWP_get_version') ? FRAPWP_get_version() : null],
            'api' => [
                'base' => $base,
                'cabecera' => FRAPWP_HEADER,
                'token' => $has_token ? 'en .env (FRAPWP_TOKEN)' : 'falta: pégalo en .env (FRAPWP_TOKEN)',
                'vence' => wp_date('c', (int) $row['expires']),
                'formato' => 'JSON. Los campos son los de la API REST de WordPress (/wp/v2) y WooCommerce (/wc/v3).',
                'errores' => ['401' => 'token inválido, revocado o vencido (se renueva en WordPress → FRAP → Tokens)', '403' => 'el token no tiene ese permiso o el campo no se puede editar', '404' => 'recurso o id inexistente'],
            ],
            'permisos' => $summary,
            'peticiones' => $requests,
        ];
    }

    /** Resumen de permisos en texto para los .md. */
    private static function perms_md($row)
    {
        $lines = [];
        $none = [];
        foreach (FRAPWP_RESOURCES::summary($row) as $key => $r) {
            $acts = array_map(function ($a) {
                return FRAPWP_RESOURCES::ACTION_LABELS[$a];
            }, $r['allowed']);
            if (!$acts) {
                $none[] = '`' . $key . '`';
                continue;
            }
            $line = '- `' . $key . '` (' . $r['label'] . '): ' . implode(', ', $acts);
            if (!empty($r['fields'])) {
                $yes = [];
                $no = [];
                foreach ($r['fields'] as $g) {
                    if ($g['allowed']) {
                        $yes[] = $g['label'] . ' (' . implode(', ', $g['fields']) . ')';
                    } else {
                        $no[] = $g['label'];
                    }
                }
                if ($no) {
                    $line .= "\n  - Al editar solo puede cambiar: " . ($yes ? implode('; ', $yes) : 'ningún campo') . "\n  - No puede cambiar: " . implode(', ', $no);
                }
            }
            $lines[] = $line;
        }
        if ($none) {
            $lines[] = '- Sin acceso: ' . implode(', ', $none);
        }
        return implode("\n", $lines);
    }

    /** Instrucciones para la IA (AGENTS.md, CLAUDE.md y la skill). */
    public static function agents_md($row, $has_token)
    {
        $site = get_bloginfo('name');
        $url = home_url();
        $perms = self::perms_md($row);
        $vence = wp_date('Y-m-d H:i', (int) $row['expires']);
        $no_token = $has_token ? '' : "\n> ⚠ El archivo `.env` no trae el token (`FRAPWP_TOKEN` vacío). Pídele al usuario que lo pegue ahí; nunca lo pidas por el chat ni lo escribas en otro archivo.\n";
        return <<<MD
# Sitio WordPress «{$site}» ({$url})

Esta carpeta es un kit para trabajar con la API del sitio a través del plugin **FRAP WordPress**, con un token
temporal (vence el {$vence}) y permisos por recurso que se configuran en el propio WordPress (FRAP → Tokens).
{$no_token}
## Cómo hacer peticiones

Usa **solo** el CLI de esta carpeta (Node 18+, sin dependencias). Lee la URL y el token de `.env` y nunca muestra el token:

```bash
node wp.js info                                   # sitio, versiones, vencimiento y qué permite el token (empieza por aquí)
node wp.js get <recurso>[/<id>] [clave=valor …]    # ver o listar
node wp.js create <recurso> '<json>'              # crear (o el JSON por stdin con "-")
node wp.js update <recurso>/<id> '<json>'         # editar
node wp.js delete <recurso>/<id> [force=true]     # a la papelera (force=true borra del todo)
```

- Recursos: posts, pages, media, categories, tags, comments, users, plugins y, con WooCommerce, products
  (y `products/<id>/variations[/<id>]`), product_categories, product_brands (marcas, si WooCommerce las tiene),
  product_attributes (y `product_attributes/<id>/terms[/<id>]`: valores del atributo), coupons, orders, customers.
- Al listar: `search=…`, `per_page=20`, `page=2`, `status=draft`, `orderby=date`, `order=desc` y
  `_fields=id,name,title` (pide solo los campos que necesites: las respuestas son grandes). El total sale en stderr.
- Los campos para crear o editar son los de la API REST de WordPress (`/wp/v2`) y WooCommerce (`/wc/v3`):
  p. ej. una página `{"title": "…", "content": "…", "status": "draft"}`, un producto `{"regular_price": "19900"}`.
- `api.json` tiene la API en datos: base, cabecera, permisos y una petición de ejemplo por cada acción permitida.

## Permisos del token (cuando se descargó el kit; `node wp.js info` da los actuales)

{$perms}

## Reglas

- Empieza con `node wp.js info`. Si algo da **403**, el token no tiene ese permiso (o ese campo no se puede editar):
  díselo al usuario; se cambia en WordPress → FRAP → Tokens. Si da **401**, el token venció o se revocó: que lo renueve allá.
- **Antes de crear, editar o eliminar**, muestra qué vas a cambiar (recurso, id y campos) y espera el visto bueno del usuario,
  salvo que él mismo haya pedido ese cambio concreto. Lo nuevo, mejor como borrador (`"status": "draft"`) salvo que pida publicarlo.
- Al editar productos, manda solo los campos que el token permite: si incluyes otro, la edición entera da 403 y no cambia nada.
- Eliminar va a la papelera; `force=true` solo si el usuario lo pide explícitamente.
- **El token es secreto**: no lo leas en voz alta, no lo copies a otros archivos, no lo subas a git (`.env` está en `.gitignore`)
  y no lo mandes a otras herramientas. No edites `.env` salvo que el usuario te pida pegar un token nuevo.
- No copies datos personales (clientes, pedidos, usuarios) a archivos ni a otras herramientas sin que el usuario lo pida.
- Para cambios grandes (muchos productos o páginas), primero lista y propón el plan; luego cambia de a uno, revisando la respuesta.

MD;
    }

    public static function skill_md($row, $has_token)
    {
        $name = 'wordpress-' . self::slug(wp_parse_url(home_url(), PHP_URL_HOST) ?: 'sitio');
        $site = get_bloginfo('name');
        $desc = 'Trabajar con el sitio WordPress «' . $site . '» (' . home_url() . ') por la API del plugin FRAP WordPress: ver, crear o editar páginas, entradas, productos de WooCommerce, medios y más, según los permisos del token. Úsala cuando el usuario pida algo sobre el contenido de ese sitio.';
        $body = self::agents_md($row, $has_token);
        $body = str_replace(['node wp.js'], ['node "$KIT/wp.js"'], $body);
        return "---\nname: {$name}\ndescription: " . wp_json_encode($desc, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n---\n\n"
            . "> `\$KIT` es la carpeta de este kit (la que tiene `wp.js` y `.env`): la raíz del proyecto si abriste la IA ahí.\n\n"
            . $body;
    }

    public static function readme_md($row, $has_token)
    {
        $site = get_bloginfo('name');
        $base = rest_url(FRAPWP_NAMESPACE);
        $header = FRAPWP_HEADER;
        $vence = wp_date('Y-m-d H:i', (int) $row['expires']);
        $token_line = $has_token ? 'El token ya está en `.env`.' : '**Falta el token:** pégalo en `.env` (`FRAPWP_TOKEN=…`). Si no lo tienes, en WordPress → FRAP → Tokens usa «Descargar kit con token nuevo».';
        return <<<MD
# Kit de la API de «{$site}»

Para trabajar con el sitio desde una IA (Claude Code, Codex, opencode, Cursor…) o a mano, con el token «{$row['name']}»
(vence el {$vence}; se renueva en WordPress → FRAP → Tokens sin cambiar el token).

{$token_line}

## Uso

1. Descomprime el zip y abre tu IA en esta carpeta (lee `AGENTS.md` / `CLAUDE.md` y, en Claude Code, la skill de `.claude/skills/`).
   Para usarlo desde otro proyecto, copia la carpeta `.claude/skills/…` a ese proyecto (o a `~/.claude/skills/`) y cambia `\$KIT` por la ruta de esta carpeta.
2. Pídele lo que necesites: «sube 10 % el precio de los productos de la categoría X», «crea una página de contacto en borrador»…

Requisitos del CLI: Node 18 o superior. `node wp.js help` muestra los comandos.

## Seguridad

- `.env` tiene el token: no lo compartas ni lo subas a git (ya está en `.gitignore`).
- Lo que puede hacer el token lo decide WordPress (FRAP → Tokens): por defecto solo lectura. Para cortar el acceso, revócalo allá.
- Todo cambio queda en WordPress → FRAP → Actividad.

## Sin Node (curl)

```bash
source .env
curl -s -H "{$header}: \$FRAPWP_TOKEN" "\$FRAPWP_API/info"
curl -s -H "{$header}: \$FRAPWP_TOKEN" "\$FRAPWP_API/products?per_page=5&_fields=id,name,regular_price"
curl -s -X PUT -H "{$header}: \$FRAPWP_TOKEN" -H "Content-Type: application/json" -d '{"regular_price":"19900"}' "\$FRAPWP_API/products/123"
```

Base de la API: `{$base}` (si el sitio no tiene enlaces permanentes, la base es `…/?rest_route=/frap/v1` y las rutas se
agregan dentro de `rest_route`; `wp.js` lo hace solo). La API completa está en `api.json`.

MD;
    }

    public static function env($row, $token)
    {
        return "# Kit FRAP WordPress: " . get_bloginfo('name') . "\n"
            . "# SECRETO: no compartas ni subas este archivo a git.\n"
            . "FRAPWP_SITE=" . home_url() . "\n"
            . "FRAPWP_API=" . rest_url(FRAPWP_NAMESPACE) . "\n"
            . "FRAPWP_TOKEN=" . (null === $token ? '' : $token) . "\n"
            . "# Vence: " . wp_date('Y-m-d H:i', (int) $row['expires']) . " (se renueva en WordPress → FRAP → Tokens sin cambiar el token)\n";
    }

    /** Archivos del kit: [ruta dentro del zip => contenido]. $token: el valor en claro o null (sin token). */
    public static function files($row, $token)
    {
        $dir = self::folder($row);
        $has = null !== $token && '' !== $token;
        $skill = 'wordpress-' . self::slug(wp_parse_url(home_url(), PHP_URL_HOST) ?: 'sitio');
        $agents = self::agents_md($row, $has);
        return [
            $dir . '/.env' => self::env($row, $has ? $token : null),
            $dir . '/.gitignore' => ".env\n",
            $dir . '/wp.js' => (string) file_get_contents(FRAPWP_DIR . 'src/kit/wp.js'),
            $dir . '/README.md' => self::readme_md($row, $has),
            $dir . '/AGENTS.md' => $agents,
            $dir . '/CLAUDE.md' => $agents,
            $dir . '/.claude/skills/' . $skill . '/SKILL.md' => self::skill_md($row, $has),
            $dir . '/api.json' => wp_json_encode(self::api($row, $has), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n",
        ];
    }

    /** Zip (deflate) sin depender de ZipArchive. */
    public static function zip($files)
    {
        $data = '';
        $central = '';
        $n = 0;
        $t = getdate();
        $dostime = (($t['hours'] << 11) | ($t['minutes'] << 5) | intdiv($t['seconds'], 2)) & 0xFFFF;
        $dosdate = ((max(0, $t['year'] - 1980) << 9) | ($t['mon'] << 5) | $t['mday']) & 0xFFFF;
        foreach ($files as $name => $content) {
            $content = (string) $content;
            $crc = crc32($content);
            $deflated = gzdeflate($content, 9);
            $method = 8;
            if (false === $deflated || strlen($deflated) >= strlen($content)) {
                $deflated = $content;
                $method = 0;
            }
            $offset = strlen($data);
            $flags = 0x0800; // nombres en UTF-8
            $local = pack('VvvvvvVVVvv', 0x04034b50, 20, $flags, $method, $dostime, $dosdate, $crc, strlen($deflated), strlen($content), strlen($name), 0);
            $data .= $local . $name . $deflated;
            $mode = '/wp.js' === substr($name, -6) ? 0100755 : 0100644;
            $central .= pack('VvvvvvvVVVvvvvvVV', 0x02014b50, (3 << 8) | 20, 20, $flags, $method, $dostime, $dosdate, $crc, strlen($deflated), strlen($content), strlen($name), 0, 0, 0, 0, $mode << 16, $offset) . $name;
            $n++;
        }
        $end = pack('VvvvvVVv', 0x06054b50, 0, 0, $n, $n, strlen($central), strlen($data), 0);
        return $data . $central . $end;
    }

    /** Manda el zip al navegador y termina. */
    public static function send($row, $token)
    {
        $zip = self::zip(self::files($row, $token));
        $file = self::folder($row) . (null === $token ? '-sin-token' : '') . '.zip';
        nocache_headers();
        header('Content-Type: application/zip');
        header('Content-Disposition: attachment; filename="' . $file . '"');
        header('Content-Length: ' . strlen($zip));
        header('X-Content-Type-Options: nosniff');
        echo $zip; // phpcs:ignore WordPress.Security.EscapeOutput -- binario
        exit;
    }
}
