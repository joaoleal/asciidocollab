#!/usr/bin/env bash
# Runs several test suites at once when the machine has room, and one after the other when it has not.
#
#   run_together "api:5:scripts/ci/unit.sh api" "web:3:scripts/ci/unit.sh web"
#
# Each entry is <name>:<weight>:<command>. The command gets its number of workers in TEST_WORKERS, as
# test-workers.mjs shared them out. Suites running side by side write to a log each, printed whole when
# the suite ends, so their output never interleaves. All of them finish even when one fails, and the
# function then fails naming every one that did.
#
# Needs $ROOT, and sources proc.sh for stopping what it started.
source "$ROOT/scripts/lib/proc.sh"

RUN_TOGETHER_PIDS=()
RUN_TOGETHER_LOGS=""

# Background children of a script ignore Ctrl-C, so an interrupted run has to stop them itself.
_run_together_stop() {
  local pid
  for pid in ${RUN_TOGETHER_PIDS[@]+"${RUN_TOGETHER_PIDS[@]}"}; do stop_tree "$pid"; done
  [ -z "$RUN_TOGETHER_LOGS" ] || rm -rf "$RUN_TOGETHER_LOGS"
}

run_together() {
  local entry rest name plan mode share workers failed=() names=()
  local -a weights=()
  local -A command_of=() pid_of=()
  for entry in "$@"; do
    name="${entry%%:*}"; rest="${entry#*:}"
    names+=("$name"); weights+=("$name:${rest%%:*}"); command_of[$name]="${rest#*:}"
  done
  plan="$(node "$ROOT/scripts/lib/test-workers.mjs" "${weights[@]}")" || return 1
  echo "Test workers: $plan"
  read -r mode share <<<"$plan"

  if [ "$mode" = "in-turn" ]; then
    for entry in $share; do
      name="${entry%%=*}"
      TEST_WORKERS="${entry#*=}" bash -c "${command_of[$name]}" || failed+=("$name")
    done
  else
    RUN_TOGETHER_LOGS="$(mktemp -d)"
    trap '_run_together_stop; exit 130' INT TERM
    trap _run_together_stop EXIT
    for entry in $share; do
      name="${entry%%=*}"
      TEST_WORKERS="${entry#*=}" bash -c "${command_of[$name]}" >"$RUN_TOGETHER_LOGS/$name.log" 2>&1 &
      pid_of[$name]=$!
      RUN_TOGETHER_PIDS+=("$!")
    done
    local started=$SECONDS finished status
    while [ "${#pid_of[@]}" -gt 0 ]; do
      status=0
      wait -n -p finished "${pid_of[@]}" || status=$?
      for name in "${!pid_of[@]}"; do
        [ "${pid_of[$name]}" = "$finished" ] || continue
        unset "pid_of[$name]"
        echo -e "\n─── $name ───"
        cat "$RUN_TOGETHER_LOGS/$name.log"
        if [ "$status" -eq 0 ]; then
          echo "─── $name passed after $((SECONDS - started)) s ───"
        else
          echo "─── $name FAILED (exit $status) after $((SECONDS - started)) s ───"
          failed+=("$name")
        fi
      done
    done
    rm -rf "$RUN_TOGETHER_LOGS"
    RUN_TOGETHER_PIDS=(); RUN_TOGETHER_LOGS=""
    trap - INT TERM EXIT
  fi

  if [ "${#failed[@]}" -gt 0 ]; then
    echo "Failed: ${failed[*]}" >&2
    return 1
  fi
}
