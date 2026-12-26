#!/usr/bin/env bash
# Job 2 — Unit tests with coverage. No external services required, Docker aside: the API suites start
# their own databases.
#
# Usage:  scripts/ci/unit.sh                      every group, side by side when the machine has room
#         scripts/ci/unit.sh packages timing      only these groups, one after the other
#
# Groups: api · web · git-worker · collab · mcp (one app each) · packages (the packages, except
# asciidoc-core and infrastructure) · timing (asciidoc-core, and the tests that measure time). collab,
# mcp and timing run with nothing beside them; infrastructure is Job 3 (integration.sh). CI divides the
# groups over several machines (.github/workflows/ci.yml): together its jobs must name all of them, as
# this script does without arguments.
#
# The number of Jest workers follows the free cores and memory (scripts/lib/test-workers.mjs);
# TEST_WORKERS=<n> sets it by hand.
set -euo pipefail

CYAN='\033[0;36m'; GREEN='\033[0;32m'; RESET='\033[0m'
step() { echo -e "${CYAN}[ci-unit]${RESET} $*"; }
ok()   { echo -e "${GREEN}[ci-unit]${RESET} $*"; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

source "$ROOT/scripts/lib/timing-tests.sh"

COVERAGE=(--coverage --coverageReporters=text --coverageReporters=lcov)

# Coverage for EVERY package, matching the CI unit job exactly (it enforces the 90% global threshold per
# package). Running fewer here — or without coverage — lets a per-package coverage regression pass
# locally and only fail in CI, which is what previously slipped through.

unit_api() {
  # @fastify/cookie 11.1.2 reaches the (ESM-only) `cookie` package through a dynamic import, which jest's
  # CJS runtime rejects without --experimental-vm-modules. The package's own `test` script sets it; pass
  # it here too since we invoke jest directly for coverage.
  local rest
  rest="$(without_timing apps/api)"
  step "API unit tests with coverage ($WORKERS workers) …"
  (cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS" $rest)
}

unit_web() {
  # The files that put a limit on elapsed time are left to the timing group; see
  # scripts/lib/timing-tests.sh. Never --runInBand: jest ignores the config's workerIdleMemoryLimit in
  # band, and the heap of a single process running every suite passes 2 GB.
  step "Web unit tests with coverage ($WORKERS workers) …"
  (cd apps/web && ASCIIDOCOLLAB_TIMING_TESTS=separate npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS")
}

unit_packages() {
  step "Primitives unit tests with coverage …"
  (cd packages/primitives && npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS")

  # The print-appearance budgets are off here: coverage inflates measured time by 5-20% and parallel
  # workers oversubscribe the CPU. The tests still run, so they still count towards coverage; the timing
  # group runs them again with the budgets on.
  step "Shared unit tests with coverage …"
  (cd packages/shared && ASCIIDOCOLLAB_PERF_BUDGETS=off npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS")

  step "Domain unit tests with coverage …"
  (cd packages/domain && npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS")

  step "Asciidoc-pdf unit tests with coverage …"
  (cd packages/asciidoc-pdf && npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS")
}

unit_git_worker() {
  local rest
  # Runs under ESM, so it needs --experimental-vm-modules (its own `test` script sets it).
  step "Git-worker unit tests with coverage …"
  rest="$(without_timing apps/git-worker)"
  (cd apps/git-worker && NODE_OPTIONS=--experimental-vm-modules npx jest "${COVERAGE[@]}" --maxWorkers="$WORKERS" $rest)
}

# The collaboration server and the MCP server run under ESM, so they need --experimental-vm-modules
# (their own `test` scripts set it). Some of their tests race a timer and count towards the
# coverage, so each runs whole, on one worker with nothing beside it (scripts/ci/timing-tests.json).
unit_collab() {
  step "Collaboration server unit tests with coverage …"
  (cd apps/collab && NODE_OPTIONS=--experimental-vm-modules npx jest "${COVERAGE[@]}" --runInBand)
}

# The parity suite starts the real server and an agent interface stand-in on loopback ports, so it needs
# nothing from outside.
unit_mcp() {
  step "MCP server unit tests with coverage …"
  (cd apps/mcp && NODE_OPTIONS=--experimental-vm-modules npx jest "${COVERAGE[@]}" --runInBand)
}

# Wall-clock limits, which other work on the machine would break without the code having become slower.
# Nothing else of the gate runs beside this group, and it uses one worker whatever the machine has.
unit_timing() {
  # Un-instrumented, and EACH file in its own fresh jest process. A single process accumulates heap
  # across all ~1400 print-appearance tests, and the heaviest cases (largest-document resolve/parse) then
  # blow their budgets from GC pressure rather than from the code.
  step "Shared performance budgets (un-instrumented, per-file isolation) …"
  (
    cd packages/shared
    for perf_spec in tests/print-appearance/*.test.ts; do
      npx jest --runInBand "$perf_spec"
    done
  )

  step "Asciidoc-core unit tests with coverage …"
  (cd packages/asciidoc-core && npx jest "${COVERAGE[@]}" --runInBand)

  step "The single files that measure time …"
  NODE_OPTIONS=--experimental-vm-modules timing_alone apps/api
  NODE_OPTIONS=--experimental-vm-modules timing_alone apps/git-worker
  timing_alone apps/web
}

# One worker rather than --runInBand, which would ignore a config's workerIdleMemoryLimit.
timing_alone() {
  local files
  files="$(timing_files "$1")"
  (cd "$1" && npx jest --maxWorkers=1 --runTestsByPath $files)
}

for group in "$@"; do
  case "$group" in
    api|web|git-worker|collab|mcp|packages|timing) ;;
    *) echo "Unknown group \"$group\": use api, web, git-worker, collab, mcp, packages or timing." >&2; exit 1 ;;
  esac
done

# The gate builds everything in Job 1; building again would rewrite dist/ under the suites running beside.
if [ -z "${CI_ALREADY_BUILT:-}" ]; then
  step "Building packages (generates Prisma client + declaration files) …"
  pnpm -r build
fi

if [ "$#" -eq 0 ]; then
  source "$ROOT/scripts/lib/run-together.sh"
  CI_ALREADY_BUILT=1 run_together \
    "api:5:$ROOT/scripts/ci/unit.sh api" \
    "web:3:$ROOT/scripts/ci/unit.sh web" \
    "packages:2:$ROOT/scripts/ci/unit.sh packages git-worker"
  unit_timing
  unit_collab
  unit_mcp
  ok "All unit tests passed."
  exit 0
fi

for group in "$@"; do
  WORKERS="$(node scripts/lib/test-workers.mjs)"
  "unit_${group//-/_}"
done
ok "Unit tests passed: $*."
