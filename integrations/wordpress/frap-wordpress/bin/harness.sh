#!/usr/bin/env bash
# Validaciones del plugin FRAP WordPress (solo lectura). Uso: npm run check
#   1. php -l en todo el plugin (excluye libs/).
#   2. JavaScript ES5 en src/js (sin arrow functions, let/const ni template literals).
#   3. Cada require_once de los cargadores apunta a un archivo que existe.
#   4. Sin tokens de GitHub escritos en el código.
#   5. Toda ruta REST del plugin pide permission_callback.
#   6. El CLI del kit (src/kit/wp.js) compila con Node y no lleva tokens.
set -u
DIR="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
fail() { printf '  [FAIL] %s\n' "$*"; FAIL=$((FAIL + 1)); }

echo "1. Sintaxis PHP"
while IFS= read -r f; do
    php -l "$f" > /dev/null 2>&1 || fail "php -l: ${f#$DIR/}"
done < <(find "$DIR" -name '*.php' -not -path "$DIR/libs/*" -not -path "$DIR/.git/*")

echo "2. JavaScript ES5"
while IFS= read -r f; do
    grep -nE '=>|\blet |\bconst |`' "$f" | sed "s#^#  ${f#$DIR/}:#" | grep . && fail "sintaxis no ES5 en ${f#$DIR/}"
done < <(find "$DIR/src/js" -name '*.js')

echo "3. require_once"
while IFS= read -r line; do
    file=$(echo "$line" | sed -E "s/.*FRAPWP_DIR \. '([^']+)'.*/\1/")
    [ -f "$DIR/$file" ] || fail "no existe $file"
done < <(grep -rhoE "require_once FRAPWP_DIR \. '[^']+\.php'" "$DIR/index.php" "$DIR/src")

echo "4. Secretos"
grep -rnE 'gh[pousr]_[A-Za-z0-9]{20,}|github_pat_' "$DIR" --include='*.php' --include='*.js' --exclude-dir=libs --exclude-dir=.git && fail "posible token en el código"

echo "5. Rutas REST con permission_callback"
routes=$(grep -rc "register_rest_route" "$DIR/src" | awk -F: '{s+=$2} END {print s}')
perms=$(grep -rc "'permission_callback' => \[FRAPWP_AUTH::class, 'check'\]" "$DIR/src" | awk -F: '{s+=$2} END {print s}')
[ "$routes" = "$perms" ] || fail "hay $routes register_rest_route y $perms con FRAPWP_AUTH::check"

echo "6. Kit (src/kit/wp.js)"
if command -v node > /dev/null 2>&1; then
    node --check "$DIR/src/kit/wp.js" 2>/dev/null || fail "sintaxis de src/kit/wp.js"
else
    echo "  (sin node: se omite)"
fi
grep -nE 'frapwp_[a-f0-9]{20,}' "$DIR/src/kit/wp.js" && fail "src/kit/wp.js no puede llevar un token"

if [ "$FAIL" -gt 0 ]; then
    echo "✗ $FAIL validaciones fallaron"
    exit 1
fi
echo "✓ Todo OK"
