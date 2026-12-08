#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FORMA="$ROOT_DIR/.agents/forma_binary/forma"
MODELS_DIR="$ROOT_DIR/models"
ASSETS_DIR="$ROOT_DIR/assets"

mkdir -p "$ASSETS_DIR"

for f in "$MODELS_DIR"/*.forma; do
  name="$(basename "$f" .forma)"
  echo "=== Building $name.glb ==="
  "$FORMA" eval --scene --critique --out "$ASSETS_DIR/$name.glb" "$f"
done

echo "All GLB assets built in $ASSETS_DIR"
