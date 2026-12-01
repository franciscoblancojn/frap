<?php

use franciscoblancojn\wordpress_utils\FWUSystemLog;

/**
 * Formularios de la pestaña Tokens (admin-post.php): crear, guardar permisos, renovar, revocar y eliminar.
 */
class FRAPWP_API_TOKENS
{
    const NONCE = 'frapwp_tokens';

    public static function init()
    {
        foreach (['create', 'save', 'renew', 'revoke', 'delete', 'kit', 'kit_new', 'kit_rotate'] as $a) {
            add_action('admin_post_frapwp_' . $a, [self::class, $a]);
        }
    }

    private static function guard()
    {
        if (!current_user_can('manage_options')) {
            wp_die('No tienes permisos para gestionar los tokens de FRAP.', 403);
        }
        check_admin_referer(self::NONCE);
    }

    private static function back($status, $message)
    {
        set_transient('frapwp_respond_' . get_current_user_id(), ['status' => $status, 'message' => $message], 60);
        wp_safe_redirect(admin_url('admin.php?page=' . FRAPWP_KEY));
        exit;
    }

    private static function id()
    {
        return sanitize_text_field(wp_unslash($_POST['id'] ?? ''));
    }

    private static function audit($type, $row)
    {
        FWUSystemLog::add(FRAPWP_KEY, [
            'type' => 'token_' . $type,
            'date' => wp_date('Y-m-d H:i:s'),
            'token' => $row['name'] ?? '?',
            'user' => get_current_user_id(),
            'expires' => isset($row['expires']) ? wp_date('Y-m-d H:i:s', (int) $row['expires']) : null,
            'permissions' => isset($row['permissions']) ? FRAPWP_RESOURCES::summary($row) : null,
        ]);
    }

    public static function create()
    {
        self::guard();
        $name = sanitize_text_field(wp_unslash($_POST['name'] ?? ''));
        if ('' === $name) {
            self::back('error', 'Ponle un nombre al token (p. ej. "FRAP de Francisco").');
        }
        $perms = wp_unslash($_POST['perm'] ?? []);
        list($row, $token) = (new FRAPWP_USE_DATA_TOKENS())->create($name, absint($_POST['hours'] ?? FRAPWP_DEFAULT_HOURS), $perms);
        self::audit('create', $row);
        // El valor se muestra una sola vez, a quien lo creó. El kit con el token se puede bajar en esos 10 minutos.
        set_transient('frapwp_new_token_' . get_current_user_id(), ['id' => $row['id'], 'token' => $token], 10 * MINUTE_IN_SECONDS);
        set_transient('frapwp_kit_token_' . get_current_user_id(), ['id' => $row['id'], 'token' => $token], 10 * MINUTE_IN_SECONDS);
        self::back('success', 'Token creado. Cópialo ahora: no se vuelve a mostrar.');
    }

    public static function save()
    {
        self::guard();
        $data = new FRAPWP_USE_DATA_TOKENS();
        $id = self::id();
        if (!$data->find($id)) {
            self::back('error', 'El token no existe.');
        }
        $name = sanitize_text_field(wp_unslash($_POST['name'] ?? ''));
        $changes = ['permissions' => FRAPWP_RESOURCES::sanitize_permissions(wp_unslash($_POST['perm'] ?? []))];
        if ('' !== $name) {
            $changes['name'] = $name;
        }
        $row = $data->update($id, $changes);
        self::audit('save', $row);
        self::back('success', 'Permisos guardados.');
    }

    public static function renew()
    {
        self::guard();
        $row = (new FRAPWP_USE_DATA_TOKENS())->renew(self::id(), absint($_POST['hours'] ?? FRAPWP_DEFAULT_HOURS));
        if (!$row) {
            self::back('error', 'El token no existe.');
        }
        self::audit('renew', $row);
        self::back('success', 'Token renovado hasta ' . wp_date('Y-m-d H:i', (int) $row['expires']) . '. El valor no cambia: FRAP sigue funcionando sin tocar nada.');
    }

    public static function revoke()
    {
        self::guard();
        $row = (new FRAPWP_USE_DATA_TOKENS())->revoke(self::id());
        if (!$row) {
            self::back('error', 'El token no existe.');
        }
        self::audit('revoke', $row);
        self::back('success', 'Token revocado: deja de funcionar de inmediato.');
    }

    /** Kit (.zip) sin el token: el .env va con FRAPWP_TOKEN vacío para pegarlo. */
    public static function kit()
    {
        self::guard();
        $row = (new FRAPWP_USE_DATA_TOKENS())->find(self::id());
        if (!$row) {
            self::back('error', 'El token no existe.');
        }
        self::audit('kit', $row);
        FRAPWP_KIT::send($row, null);
    }

    /** Kit con el token recién creado (solo quien lo creó, en sus primeros 10 minutos, una vez). */
    public static function kit_new()
    {
        self::guard();
        $key = 'frapwp_kit_token_' . get_current_user_id();
        $new = get_transient($key);
        $row = $new ? (new FRAPWP_USE_DATA_TOKENS())->find($new['id']) : null;
        if (!$row || $new['id'] !== self::id()) {
            self::back('error', 'El token ya no se puede incluir (pasaron más de 10 minutos o ya se descargó). Usa «Descargar kit con token nuevo».');
        }
        delete_transient($key);
        self::audit('kit', $row);
        FRAPWP_KIT::send($row, $new['token']);
    }

    /** Kit con un token nuevo para este registro: el anterior deja de funcionar (FRAP u otros kits que lo usen). */
    public static function kit_rotate()
    {
        self::guard();
        $data = new FRAPWP_USE_DATA_TOKENS();
        $r = $data->rotate(self::id());
        if (!$r) {
            self::back('error', 'El token no existe.');
        }
        list($row, $token) = $r;
        self::audit('rotate', $row);
        FRAPWP_KIT::send($row, $token);
    }

    public static function delete()
    {
        self::guard();
        $data = new FRAPWP_USE_DATA_TOKENS();
        $row = $data->find(self::id());
        if (!$row || !$data->delete($row['id'])) {
            self::back('error', 'El token no existe.');
        }
        self::audit('delete', $row);
        self::back('success', 'Token eliminado.');
    }
}

FRAPWP_API_TOKENS::init();
