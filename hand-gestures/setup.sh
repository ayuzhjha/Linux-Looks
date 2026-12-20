#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_UUID="hand-gesture-control@debian-customizations"
EXT_SRC="$ROOT_DIR/$EXT_UUID"
EXT_DST="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
VENV_DIR="$ROOT_DIR/.venv"
PYTHON_BIN="${PYTHON_BIN:-python3}"

echo "==> Compiling GSettings schema"
glib-compile-schemas "$EXT_SRC/schemas"

echo "==> Linking GNOME Shell extension"
mkdir -p "$HOME/.local/share/gnome-shell/extensions"
ln -sfn "$EXT_SRC" "$EXT_DST"

echo "==> Creating Python virtual environment at $VENV_DIR"
if [ -d "$VENV_DIR" ] && [ ! -x "$VENV_DIR/bin/pip" ]; then
    echo "==> Removing incomplete virtual environment at $VENV_DIR"
    rm -rf "$VENV_DIR"
fi
if [ ! -d "$VENV_DIR" ]; then
    if ! "$PYTHON_BIN" -m venv "$VENV_DIR"; then
        rm -rf "$VENV_DIR"
        echo
        echo "Failed to create venv. On Debian 13, install python3.13-venv first:"
        echo "    sudo apt install python3.13-venv"
        echo "Then re-run: ./setup.sh"
        exit 1
    fi
fi

echo "==> Installing Python vision dependencies (OpenCV + MediaPipe)"
"$VENV_DIR/bin/pip" install --upgrade pip
if ! "$VENV_DIR/bin/pip" install -r "$ROOT_DIR/service/requirements.txt"; then
    echo
    echo "WARNING: Installing MediaPipe failed on $("$VENV_DIR/bin/python3" --version)."
    echo "Debian 13 ships Python 3.13; if MediaPipe lacks a cp313 wheel for your arch,"
    echo "install Python 3.11 or 3.12 (e.g. via pyenv or uv) and re-run:"
    echo "    PYTHON_BIN=python3.12 ./setup.sh"
    echo
fi

MODEL_DIR="$ROOT_DIR/service/models"
MODEL_FILE="$MODEL_DIR/hand_landmarker.task"
if [ ! -f "$MODEL_FILE" ]; then
    echo "==> Downloading MediaPipe HandLandmarker model"
    mkdir -p "$MODEL_DIR"
    curl -fSL -o "$MODEL_FILE" \
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" \
        || echo "WARNING: Could not download hand_landmarker.task automatically."
fi

chmod +x "$ROOT_DIR/service/hand_service.py"

echo
echo "Done!"
echo "1. On Wayland, log out and log back in so GNOME Shell discovers the extension."
echo "2. Enable it: gnome-extensions enable $EXT_UUID"
echo "3. Open Preferences (or the top-bar hand icon) to turn on Gesture Control."
