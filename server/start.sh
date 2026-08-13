#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:$PATH"
if [[ ! -d .venv ]]; then
  uv venv --python 3.12 .venv
  # shellcheck disable=SC1091
  source .venv/bin/activate
  uv pip install "fast-alpr[onnx]" fastapi uvicorn python-multipart pillow numpy
else
  # shellcheck disable=SC1091
  source .venv/bin/activate
fi
echo "Local ALPR starting on http://127.0.0.1:8787 ..."
exec uvicorn main:app --host 127.0.0.1 --port 8787
