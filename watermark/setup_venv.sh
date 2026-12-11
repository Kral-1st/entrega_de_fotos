#!/bin/bash
# setup_venv.sh — Crea la venv para el módulo de watermark
# Correr una sola vez desde la raíz del proyecto:
#   bash watermark/setup_venv.sh

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV_DIR="$SCRIPT_DIR/venv"

echo "[INFO] Creando venv en $VENV_DIR ..."
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
# 3.12 a fuerza: numpy 1.26.4 no tiene wheel para 3.13+
"$UV" venv --python 3.12 --clear "$VENV_DIR"

echo "[INFO] Instalando dependencias..."
"$UV" pip install --python "$VENV_DIR/bin/python3" -r "$SCRIPT_DIR/requirements.txt"

echo ""
echo "[OK] venv lista en: $VENV_DIR"
echo "[OK] Intérprete: $VENV_DIR/bin/python3"
echo ""
echo "Asegúrate de tener exiftool instalado:"
echo "  sudo apt install libimage-exiftool-perl"
