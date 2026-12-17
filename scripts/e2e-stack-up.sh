#!/usr/bin/env bash
# Another name for scripts/e2e-stack-persist.sh: the whole isolated e2e stack, kept running.
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/e2e-stack-persist.sh" "$@"
