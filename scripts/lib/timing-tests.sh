#!/usr/bin/env bash
# The tests that put a limit on elapsed time, or race a timer, listed in scripts/ci/timing-tests.json, need the machine to
# themselves: a stall caused by the suites beside them would fail them without the code having become
# slower. The parallel runs leave them out and the timing runs take exactly them. A small package whose
# coverage depends on such a file is listed whole and only runs alone.
#
# Needs $ROOT. scripts/lib/timing-tests.test.mjs keeps the list complete.

# timing_files <package>: the package's timing tests, one per line. Fails when it has none.
timing_files() {
  PACKAGE="$1" node -p '
    const files = require(process.argv[1]).files[process.env.PACKAGE];
    if (!files?.length) throw new Error(`No timing tests listed for ${process.env.PACKAGE}.`);
    files.join("\n")' "$ROOT/scripts/ci/timing-tests.json"
}

# without_timing <package>: the Jest arguments that leave those files out, one per line.
without_timing() {
  local files
  files="$(timing_files "$1")" || return 1
  echo '--testPathIgnorePatterns=/node_modules/'
  # shellcheck disable=SC2001
  sed -e 's/\./\\./g' -e 's/.*/--testPathIgnorePatterns=\/&$/' <<<"$files"
}
