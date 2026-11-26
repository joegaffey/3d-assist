#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BLENDER="${BLENDER:-blender}"
ADDON_MODULE="${BLENDER_MCP_ADDON:-blender_mcp}"
HOST="${BLENDER_MCP_HOST:-127.0.0.1}"
PORT="${BLENDER_MCP_PORT:-9876}"
GPU_BACKEND="${BLENDER_GPU_BACKEND:-opengl}"

if ! command -v "$BLENDER" >/dev/null 2>&1; then
  echo "blender-headless: '$BLENDER' not found. Set BLENDER=/path/to/blender." >&2
  exit 1
fi

if ! command -v xvfb-run >/dev/null 2>&1; then
  echo "blender-headless: xvfb-run not found. Install the xvfb package." >&2
  exit 1
fi

ADDON_PATH="$(find "$HOME/.config/blender" -name "${ADDON_MODULE}.py" -print -quit 2>/dev/null || true)"
if [[ -z "$ADDON_PATH" ]]; then
  echo "blender-headless: the Blender MCP addon is not installed." >&2
  echo "Run: uvx mcp-for-blender install-addon" >&2
  exit 1
fi

if command -v ss >/dev/null 2>&1 && ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN; then
  echo "blender-headless: port $PORT already has a listener; refusing to start a second bridge." >&2
  exit 1
fi

read -r -d '' STARTUP_PY <<'PY' || true
import os
import bpy

module = os.environ.get("BLENDER_MCP_ADDON", "blender_mcp")
host = os.environ.get("BLENDER_MCP_HOST", "127.0.0.1")
port = int(os.environ.get("BLENDER_MCP_PORT", "9876"))

bpy.ops.preferences.addon_enable(module=module)
prefs = bpy.context.preferences.addons.get(module)
if prefs and hasattr(prefs.preferences, "bind_address"):
    prefs.preferences.bind_address = host

scene = bpy.context.scene
scene.blendermcp_port = port
scene.blendermcp_auto_start_server = True
print(f"[3d-assist] Blender MCP addon enabled; bridge should listen on {host}:{port}")
PY

export BLENDER_MCP_ADDON="$ADDON_MODULE"
export BLENDER_MCP_HOST="$HOST"
export BLENDER_MCP_PORT="$PORT"

echo "[3d-assist] launching Blender under Xvfb (GPU backend: $GPU_BACKEND)"

cd "$ROOT"
exec xvfb-run -a \
  --server-args="-screen 0 1920x1080x24 -nolisten tcp" \
  "$BLENDER" \
  --factory-startup \
  --gpu-backend "$GPU_BACKEND" \
  -noaudio \
  --python-expr "$STARTUP_PY" \
  "$@"
