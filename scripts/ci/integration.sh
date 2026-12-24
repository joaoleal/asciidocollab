#!/usr/bin/env bash
# Job 3 — Infrastructure integration tests. Testcontainers manages its own PostgreSQL
# container; no external database required.
#
# Usage:  scripts/ci/integration.sh            everything
#         scripts/ci/integration.sh tests      without the tests that measure time
#         scripts/ci/integration.sh timing     only those, which need the machine to themselves
set -euo pipefail

CYAN='\033[0;36m'; GREEN='\033[0;32m'; RESET='\033[0m'
step() { echo -e "${CYAN}[ci-integration]${RESET} $*"; }
ok()   { echo -e "${GREEN}[ci-integration]${RESET} $*"; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
source "$ROOT/scripts/lib/timing-tests.sh"

PART="${1:-all}"
case "$PART" in
  all|tests|timing) ;;
  *) echo "Unknown part \"$PART\": use tests or timing." >&2; exit 1 ;;
esac

# The gate builds everything in Job 1 and runs this job beside the unit tests, which read the same dist/.
if [ -z "${CI_ALREADY_BUILT:-}" ]; then
  step "Building packages …"
  pnpm -r build
fi

if [ "$PART" != timing ]; then
step "Infrastructure integration tests …"
# jest.config.cjs deliberately does NOT set `passWithNoTests`: this package has tests, so a run that
# matches none of them is a broken invocation (bad filter, renamed directory, a stray argument
# reaching jest as a test-path pattern), not a clean result. Without that, jest prints "No tests
# found, exiting with code 0" and this gate goes green having tested nothing — which is exactly how
# it once passed. Never add the flag back here or there.
#
# Run WITH --coverage. Without it, the 90% `coverageThreshold` in that package's jest.config.cjs is
# dead configuration: this is the only job that runs the package at all, and it ran plain `jest`, so
# the threshold was checked by nothing. (The unit job — scripts/ci/unit.sh — covers every OTHER
# package but not this one.) Paired with the `collectCoverageFrom` added to that config, the number
# is now measured over the whole of src and actually enforced.
# --experimental-vm-modules, as in the package's own `test` script: jest's CommonJS runtime refuses a
# dynamic import of an ESM-only dependency without it.
rest="$(without_timing packages/infrastructure)"
TESTCONTAINERS_RYUK_DISABLED=true NODE_OPTIONS=--experimental-vm-modules pnpm --filter @asciidocollab/infrastructure exec jest --coverage --coverageReporters=text --coverageReporters=lcov --maxWorkers="$(node scripts/lib/test-workers.mjs)" $rest
fi

if [ "$PART" != tests ]; then
step "Infrastructure tests that measure time (one worker) …"
files="$(timing_files packages/infrastructure)"
TESTCONTAINERS_RYUK_DISABLED=true NODE_OPTIONS=--experimental-vm-modules pnpm --filter @asciidocollab/infrastructure exec jest --maxWorkers=1 --runTestsByPath $files
fi

ok "Integration tests passed ($PART)."
