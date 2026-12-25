#!/usr/bin/env bash
#
# Builds the PDF engine that the web image serves to browsers. It is not in git, and an image built
# without it has no PDF export or PDF preview, so run this before `docker compose ... up -d --build`.
#
# Needs only Docker. The first run takes 15-25 minutes; later runs end at once unless an upgrade
# changed what the engine is built from.
#
# Usage: ./docker/build-pdf-engine.sh
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../scripts/lib/wasm-engine.sh
source "$ROOT/scripts/lib/wasm-engine.sh"

if wasm_engine_is_current; then
  echo "==> the PDF engine is up to date"
  exit 0
fi
echo "==> building the PDF engine (15-25 minutes the first time)"
wasm_engine_build_in_docker || { echo "FATAL: the PDF engine was not built; see the output above." >&2; exit 1; }
echo "==> the PDF engine is ready"
