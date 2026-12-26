#!/usr/bin/env bash
# Local pre-merge gate runner — runs the CI jobs in order and stops on the first
# failure. Jobs 2-4 run together, and all of them finish before a failure stops the
# gate. Two are opt-in because they are slow: RUN_WASM=1 (the CRuby→wasm engine
# compile) and RUN_DOCKER=1 (the production image build).
#
# The e2e job (scripts/ci/e2e-local.sh) is a fully ISOLATED stack: its own
# containers, ports 4100-4120/3100/5433 and a throwaway database. So you can run
# the whole gate while scripts/dev.sh is up without touching your dev containers,
# ports, or data.
#
# It is NOT safe alongside scripts/e2e-stack-up.sh / e2e-stack-persist.sh, which
# own the same Compose project and ports — the gate will stop at Job 5 with a
# message naming the persistent stack rather than tearing it down. Ctrl-C that
# stack first. See scripts/lib/e2e-lock.sh.
#
# Safe to run alongside scripts/dev.sh. Several jobs run `pnpm -r build`, which includes
# a web `next build` into apps/web/.next — but dev.sh points `next dev` at .next-dev
# (NEXT_DIST_DIR), so the two no longer share a directory. They used to, and it was not
# survivable: a production build rewrote .next/server and .next/static under the live
# Turbopack cache, whose next page compile then re-transformed everything — 200 postcss
# child processes and 12.5 GB, never finishing. See apps/web/next.config.js distDir.
#
# Usage:  pnpm gate            (or: scripts/ci/gate.sh)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

GREEN='\033[0;32m'; CYAN='\033[0;36m'; RESET='\033[0m'
gate() { echo -e "\n${CYAN}━━━ $* ━━━${RESET}"; }

# Nothing a test needs may be missing: a test that did not run is not a pass. The tools are checked
# before the first job rather than an hour in, and the PDF engine is built when it is not there.
for tool in docker pdfinfo pdftotext pdftoppm git; do
  command -v "$tool" &>/dev/null || { echo "The gate needs $tool (pdfinfo, pdftotext and pdftoppm are in poppler-utils)." >&2; exit 1; }
done
# Built by a stage of docker/Dockerfile, as scripts/dev.sh does, whenever it is missing or its inputs changed:
# a stale engine would test the previous gem closure. Job 8 is the host build CI runs.
source "$ROOT/scripts/lib/wasm-engine.sh"
if ! wasm_engine_is_current; then
  gate "Building the PDF wasm engine in Docker, which Jobs 5, 6, 7 and 9 need (15-25 min the first time)"
  wasm_engine_build_in_docker
fi

gate "Job 1/10 — Quality (build · lint · types · architecture · audit)"
"$ROOT/scripts/ci/quality.sh"

# Jobs 2 to 4 read what Job 1 built, must not build themselves (CI_ALREADY_BUILT) and write nothing the
# others read, so they share the machine: side by
# side when enough of it is free, otherwise in turn (scripts/lib/test-workers.mjs decides). The tests
# that measure time come after, with nothing beside them.
gate "Jobs 2-4/10 — Unit tests + coverage · integration tests (Testcontainers) · security scan"
source "$ROOT/scripts/lib/run-together.sh"
export CI_ALREADY_BUILT=1
run_together \
  "api:5:$ROOT/scripts/ci/unit.sh api" \
  "web:3:$ROOT/scripts/ci/unit.sh web" \
  "packages:2:$ROOT/scripts/ci/unit.sh packages git-worker" \
  "integration:2:$ROOT/scripts/ci/integration.sh tests" \
  "security:1:$ROOT/scripts/ci/security.sh"

gate "Jobs 2-3/10, last part — The tests that measure time, alone"
"$ROOT/scripts/ci/unit.sh" timing collab mcp
"$ROOT/scripts/ci/integration.sh" timing
unset CI_ALREADY_BUILT

gate "Job 5/10 — E2E (isolated stack — safe alongside scripts/dev.sh)"
"$ROOT/scripts/ci/e2e-local.sh"

gate "Job 6/10 — PDF reference parity (in-app output vs the canonical toolchain)"
"$ROOT/scripts/ci/pdf-parity.sh"

# The web-format preview's own gates, under the config written for them.
gate "Job 7/10 — Render equivalence (web-format preview vs the canonical toolchain)"
"$ROOT/scripts/ci/render-equivalence.sh"

# Job 8 — the client-side PDF wasm engine. In CI this job is gated to run ONLY when the wasm inputs
# (packages/asciidoc-pdf/ruby/**) change, because the CRuby→wasm compile is heavy (~15-25 min). The
# local gate mirrors that: once an engine exists it is OPT-IN so a routine `pnpm gate` stays fast. Run it (RUN_WASM=1 pnpm
# gate, or `pnpm wasm`) whenever you touch the gem closure or the build toolchain.
if [ "${RUN_WASM:-}" = "1" ]; then
  gate "Job 8/10 — PDF wasm engine build (RUN_WASM=1)"
  "$ROOT/scripts/ci/wasm.sh"
else
  gate "Job 8/10 — PDF wasm engine build — SKIPPED (set RUN_WASM=1 to build; CI runs it on ruby/** changes)"
fi

# Job 9 — the five committed artifacts that are a mechanical derivation of the vendored gem closure
# (catalogue fonts, admonition icons, base-14 stand-ins, rouge palette, theme descriptors).
#
# These ran ONLY as `run:` lines inside ci.yml's `pdf-wasm` job and were invoked by no local script at
# any opt-in level — so a hand-edited `assets/rouge/palette.json` passed a full `RUN_WASM=1
# RUN_DOCKER=1 pnpm gate` and then failed CI, against this repo's own rule that scripts/ci/*.sh is the
# single source of truth for what a job does. ci.yml now calls scripts/ci/artifacts.sh too.
#
# NOT behind RUN_WASM, deliberately: the checks are cheap, and they need only the vendored gem tree the
# wasm build leaves behind. Directly AFTER the wasm job, so that `RUN_WASM=1` checks what it built.
gate "Job 9/10 — Gem-derived artifact drift (fonts · icons · palette · theme descriptors)"
"$ROOT/scripts/ci/artifacts.sh"

# Job 10 — the production Docker images. CI builds these on every run (a broken Dockerfile otherwise
# surfaces at deploy time), but the four targets compile the whole workspace, so locally this is
# OPT-IN to keep a routine `pnpm gate` fast. Run it (RUN_DOCKER=1 pnpm gate) when you touch
# docker/Dockerfile, the compose build args, or anything that changes how the workspace installs.
if [ "${RUN_DOCKER:-}" = "1" ]; then
  gate "Job 10/10 — Production image build (RUN_DOCKER=1)"
  "$ROOT/scripts/ci/docker.sh"
else
  gate "Job 10/10 — Production image build — SKIPPED (set RUN_DOCKER=1 to build; CI runs it every run)"
fi

echo -e "\n${GREEN}✓ All pre-merge gates passed.${RESET}"
