#!/usr/bin/env bash
# Instala Piper (voz neuronal local) para que FRAP lea en voz los mensajes de la IA con buena calidad.
#
#   bash scripts/install-piper.sh [voz]
#
# Voces en español (https://huggingface.co/rhasspy/piper-voices):
#   es_MX-claude-high (por defecto, hombre, México)   es_MX-ald-medium (hombre, México)
#   es_AR-daniela-high (mujer, Argentina)             es_ES-davefx-medium (hombre, España)
#   es_ES-sharvard-medium (hombre/mujer, España)
# Se pueden instalar varias (una por ejecución); FRAP usa la del archivo $FRAP_HOME/piper/voz (la última instalada).
#
# Deja en $FRAP_HOME/piper (por defecto ~/.config/frap/piper):
#   piper/              binario de Piper 2023.11.14-2 con sus librerías y espeak-ng-data
#   <voz>.onnx(.json)   modelo de la voz (≈ 60-110 MB)
# Para desinstalar basta con borrar esa carpeta.
set -euo pipefail

VOICE="${1:-es_MX-claude-high}"
case "$VOICE" in es_MX-claude-high|es_MX-ald-medium|es_AR-daniela-high|es_ES-davefx-medium|es_ES-sharvard-medium|es_ES-carlfm-x_low|es_ES-mls_9972-low|es_ES-mls_10246-low) ;;
  *) echo "Voz desconocida: $VOICE" >&2; exit 1 ;; esac
VERSION="2023.11.14-2"
FRAP_HOME="${FRAP_HOME:-$HOME/.config/frap}"
DEST="$FRAP_HOME/piper"

case "$(uname -m)" in
  x86_64) ARCH=x86_64 ;; aarch64|arm64) ARCH=aarch64 ;; armv7l) ARCH=armv7l ;;
  *) echo "Arquitectura no soportada: $(uname -m)" >&2; exit 1 ;;
esac
for cmd in curl tar; do
  command -v "$cmd" >/dev/null || { echo "Falta '$cmd': instálalo y vuelve a intentar." >&2; exit 1; }
done
mkdir -p "$DEST"

if [ ! -x "$DEST/piper/piper" ]; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  echo "→ Descargando Piper $VERSION…"
  curl -fL --progress-bar -o "$TMP/piper.tar.gz" "https://github.com/rhasspy/piper/releases/download/$VERSION/piper_linux_$ARCH.tar.gz"
  tar -xzf "$TMP/piper.tar.gz" -C "$DEST"
  echo "✓ $DEST/piper/piper"
else
  echo "✓ Ya instalado: $DEST/piper/piper"
fi

# es_MX-claude-high → es/es_MX/claude/high/
LOCALE="${VOICE%%-*}"; REST="${VOICE#*-}"; NAME="${REST%-*}"; QUALITY="${REST##*-}"
BASE="https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/${LOCALE%%_*}/$LOCALE/$NAME/$QUALITY/$VOICE"
for ext in onnx onnx.json; do
  FILE="$DEST/$VOICE.$ext"
  if [ ! -s "$FILE" ]; then
    echo "→ Descargando la voz $VOICE ($ext)…"
    curl -fL --progress-bar -o "$FILE.part" "$BASE.$ext"
    mv "$FILE.part" "$FILE"
  fi
done
echo "$VOICE" > "$DEST/voz"
echo "✓ $DEST/$VOICE.onnx"
echo "Listo. Reinicia el bridge: FRAP leerá en voz con Piper."
