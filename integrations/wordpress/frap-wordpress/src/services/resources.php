<?php

/**
 * Recursos que una integración puede usar y cómo se traducen a la API REST de WordPress / WooCommerce.
 *
 * actions: acciones posibles del recurso (read, create, update, delete).
 * read:    si la lectura viene activada en un token nuevo. Por defecto todo es solo lectura, salvo lo
 *          que tiene datos personales (usuarios, clientes, pedidos), que empieza apagado.
 * woo:     solo existe con WooCommerce activo.
 */
class FRAPWP_RESOURCES
{
    const ACTIONS = ['read', 'create', 'update', 'delete'];

    const ACTION_LABELS = [
        'read' => 'Ver',
        'create' => 'Crear',
        'update' => 'Editar',
        'delete' => 'Eliminar',
    ];

    /**
     * Grupos de campos que un token puede cambiar al EDITAR (recurso => grupo => label, fields, default).
     * Solo aplican a «Editar» (crear no se limita). Un campo que no está en ningún grupo no se puede editar.
     * Los tokens creados antes de esto (sin «fields» guardado) pueden editar todos los grupos.
     */
    public static function field_groups($resource)
    {
        $groups = [
            'products' => [
                'name' => ['label' => 'Nombre y slug', 'fields' => ['name', 'slug'], 'default' => true],
                'content' => ['label' => 'Descripciones', 'fields' => ['description', 'short_description', 'purchase_note'], 'default' => true],
                'status' => ['label' => 'Estado y visibilidad', 'fields' => ['status', 'featured', 'catalog_visibility', 'menu_order', 'reviews_allowed', 'date_created', 'date_created_gmt'], 'default' => true],
                'prices' => ['label' => 'Precios y ofertas', 'fields' => ['regular_price', 'sale_price', 'date_on_sale_from', 'date_on_sale_from_gmt', 'date_on_sale_to', 'date_on_sale_to_gmt', 'cogs_value'], 'default' => true],
                'stock' => ['label' => 'Inventario', 'fields' => ['manage_stock', 'stock_quantity', 'stock_status', 'backorders', 'low_stock_amount', 'sold_individually'], 'default' => true],
                'sku' => ['label' => 'SKU y códigos', 'fields' => ['sku', 'global_unique_id'], 'default' => true],
                'shipping' => ['label' => 'Envío (peso, medidas, clase)', 'fields' => ['weight', 'dimensions', 'shipping_class'], 'default' => true],
                'taxes' => ['label' => 'Impuestos', 'fields' => ['tax_status', 'tax_class'], 'default' => true],
                'taxonomies' => ['label' => 'Categorías, etiquetas y marcas', 'fields' => ['categories', 'tags', 'brands'], 'default' => true],
                'images' => ['label' => 'Imágenes', 'fields' => ['images', 'image'], 'default' => true],
                'attributes' => ['label' => 'Atributos', 'fields' => ['attributes', 'default_attributes'], 'default' => true],
                'related' => ['label' => 'Relacionados (upsells, ventas cruzadas, agrupados)', 'fields' => ['upsell_ids', 'cross_sell_ids', 'grouped_products'], 'default' => true],
                'type' => ['label' => 'Tipo, virtual, descargas y externo', 'fields' => ['type', 'virtual', 'downloadable', 'downloads', 'download_limit', 'download_expiry', 'external_url', 'button_text', 'parent_id'], 'default' => false],
                'meta' => ['label' => 'Metadatos (meta_data de otros plugins)', 'fields' => ['meta_data'], 'default' => false],
            ],
        ];
        $groups = apply_filters('frapwp_field_groups', $groups);
        return isset($groups[$resource]) && is_array($groups[$resource]) ? $groups[$resource] : [];
    }

    /** Parámetros que no son campos (no se revisan al editar). */
    const NOT_FIELDS = ['id', 'product_id', 'context', '_fields', '_frap_links', '_method', 'rest_route', '_locale'];

    /** Grupos que el token puede editar en el recurso, o null si no se limita (recurso sin grupos o token anterior). */
    public static function allowed_groups($token, $resource)
    {
        $groups = self::field_groups($resource);
        if (!$groups) {
            return null;
        }
        $perm = $token['permissions'][$resource] ?? [];
        if (!isset($perm['fields']) || !is_array($perm['fields'])) {
            return null; // token creado antes de los grupos: puede todo, como antes
        }
        $out = [];
        foreach ($groups as $g => $def) {
            if (!empty($perm['fields'][$g])) {
                $out[] = $g;
            }
        }
        return $out;
    }

    /**
     * Campos de una edición que el token NO puede cambiar: [campo => etiqueta del grupo o null si no es de ninguno].
     * $params: los parámetros de la petición (cuerpo y query).
     */
    public static function denied_fields($token, $resource, $params)
    {
        $allowed = self::allowed_groups($token, $resource);
        if (null === $allowed || !is_array($params)) {
            return [];
        }
        $groups = self::field_groups($resource);
        $map = [];
        foreach ($groups as $g => $def) {
            foreach ($def['fields'] as $f) {
                $map[$f] = $g;
            }
        }
        $denied = [];
        foreach (array_keys($params) as $field) {
            $field = (string) $field;
            if (in_array($field, self::NOT_FIELDS, true)) {
                continue;
            }
            $g = $map[$field] ?? null;
            if (null === $g || !in_array($g, $allowed, true)) {
                $denied[$field] = null === $g ? null : $groups[$g]['label'];
            }
        }
        return $denied;
    }

    public static function all()
    {
        $list = [
            'posts' => ['label' => 'Entradas', 'route' => '/wp/v2/posts', 'actions' => self::ACTIONS, 'read' => true],
            'pages' => ['label' => 'Páginas', 'route' => '/wp/v2/pages', 'actions' => self::ACTIONS, 'read' => true],
            'media' => ['label' => 'Medios', 'route' => '/wp/v2/media', 'actions' => ['read', 'update', 'delete'], 'read' => true],
            'categories' => ['label' => 'Categorías', 'route' => '/wp/v2/categories', 'actions' => self::ACTIONS, 'read' => true],
            'tags' => ['label' => 'Etiquetas', 'route' => '/wp/v2/tags', 'actions' => self::ACTIONS, 'read' => true],
            'comments' => ['label' => 'Comentarios', 'route' => '/wp/v2/comments', 'actions' => self::ACTIONS, 'read' => true],
            'users' => ['label' => 'Usuarios', 'route' => '/wp/v2/users', 'actions' => ['read'], 'read' => false, 'personal' => true],
            'plugins' => ['label' => 'Plugins (lista)', 'route' => '/wp/v2/plugins', 'actions' => ['read'], 'read' => true, 'list_only' => true],
            'products' => ['label' => 'Productos', 'route' => '/wc/v3/products', 'actions' => self::ACTIONS, 'read' => true, 'woo' => true, 'sub' => ['variations']],
            'product_categories' => ['label' => 'Categorías de productos', 'route' => '/wc/v3/products/categories', 'actions' => self::ACTIONS, 'read' => true, 'woo' => true],
            // Marcas de WooCommerce (núcleo desde 9.6, taxonomía product_brand): solo si la taxonomía existe.
            'product_brands' => ['label' => 'Marcas de productos', 'route' => '/wc/v3/products/brands', 'actions' => self::ACTIONS, 'read' => true, 'woo' => true, 'taxonomy' => 'product_brand'],
            // Atributos globales de productos (Color, Talla…) y sus términos: product_attributes/<id>/terms[/<id>].
            'product_attributes' => ['label' => 'Atributos de productos', 'route' => '/wc/v3/products/attributes', 'actions' => self::ACTIONS, 'read' => true, 'woo' => true, 'sub' => ['terms']],
            'coupons' => ['label' => 'Cupones', 'route' => '/wc/v3/coupons', 'actions' => self::ACTIONS, 'read' => true, 'woo' => true],
            'orders' => ['label' => 'Pedidos', 'route' => '/wc/v3/orders', 'actions' => ['read', 'update'], 'read' => false, 'woo' => true, 'personal' => true],
            'customers' => ['label' => 'Clientes', 'route' => '/wc/v3/customers', 'actions' => ['read'], 'read' => false, 'woo' => true, 'personal' => true],
        ];
        $woo = class_exists('WooCommerce');
        foreach ($list as $key => $r) {
            if ((!empty($r['woo']) && !$woo) || (!empty($r['taxonomy']) && !taxonomy_exists($r['taxonomy']))) {
                unset($list[$key]);
            }
        }
        return apply_filters('frapwp_resources', $list);
    }

    public static function get($key)
    {
        $all = self::all();
        return $all[$key] ?? null;
    }

    /** Permisos de un token nuevo: solo lectura (sin datos personales). */
    public static function default_permissions()
    {
        $out = [];
        foreach (self::all() as $key => $r) {
            $out[$key] = ['read' => !empty($r['read']), 'create' => false, 'update' => false, 'delete' => false];
            $groups = self::field_groups($key);
            if ($groups) {
                $out[$key]['fields'] = array_map(function ($def) {
                    return !empty($def['default']);
                }, $groups);
            }
        }
        return $out;
    }

    /**
     * Normaliza lo que llega del formulario: [recurso => [acción => '1']]. Lo que no llega queda apagado.
     * Ver es requisito de las demás: no se puede editar lo que no se puede ver.
     */
    public static function sanitize_permissions($input)
    {
        $input = is_array($input) ? $input : [];
        $out = [];
        foreach (self::all() as $key => $r) {
            $row = isset($input[$key]) && is_array($input[$key]) ? $input[$key] : [];
            $perm = [];
            foreach (self::ACTIONS as $a) {
                $perm[$a] = in_array($a, $r['actions'], true) && !empty($row[$a]);
            }
            if (!$perm['read']) {
                $perm = ['read' => false, 'create' => false, 'update' => false, 'delete' => false];
            }
            // campos que puede cambiar al editar: lo que no llega queda apagado
            $groups = self::field_groups($key);
            if ($groups) {
                $fields = isset($row['fields']) && is_array($row['fields']) ? $row['fields'] : [];
                $perm['fields'] = [];
                foreach ($groups as $g => $def) {
                    $perm['fields'][$g] = !empty($fields[$g]);
                }
            }
            $out[$key] = $perm;
        }
        return $out;
    }

    public static function allowed($token, $resource, $action)
    {
        return !empty($token['permissions'][$resource][$action]) && null !== self::get($resource);
    }

    /** Lista para FRAP: recurso → acciones permitidas a este token. */
    public static function summary($token)
    {
        $out = [];
        foreach (self::all() as $key => $r) {
            $acts = [];
            foreach (self::ACTIONS as $a) {
                if (self::allowed($token, $key, $a)) {
                    $acts[] = $a;
                }
            }
            $out[$key] = ['label' => $r['label'], 'allowed' => $acts, 'available' => $r['actions']];
            $groups = self::field_groups($key);
            if ($groups && in_array('update', $acts, true)) {
                $allowed = self::allowed_groups($token, $key);
                $out[$key]['fields'] = [];
                foreach ($groups as $g => $def) {
                    $out[$key]['fields'][$g] = [
                        'label' => $def['label'],
                        'fields' => $def['fields'],
                        'allowed' => null === $allowed || in_array($g, $allowed, true),
                    ];
                }
            }
        }
        return $out;
    }
}
