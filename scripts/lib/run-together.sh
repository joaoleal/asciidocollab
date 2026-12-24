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
  # Indexed arrays and polling only: the bash of macOS has no associative arrays and no `wait -n`.
  local entry rest plan mode share i status left started
  local names=() weights=() commands=() workers=() pids=() failed=()
  for entry in "$@"; do
    rest="${entry#*:}"
    names+=("${entry%%:*}"); weights+=("${entry%%:*}:${rest%%:*}"); commands+=("${rest#*:}")
  done
  plan="$(node "$ROOT/scripts/lib/test-workers.mjs" "${weights[@]}")" || return 1
  echo "Test workers: $plan"
  read -r mode share <<<"$plan"
  # In the order the suites were given in.
  for entry in $share; do workers+=("${entry#*=}"); done

  if [ "$mode" = "in-turn" ]; then
    for i in "${!names[@]}"; do
      TEST_WORKERS="${workers[$i]}" bash -c "${commands[$i]}" || failed+=("${names[$i]}")
    done
  else
    RUN_TOGETHER_LOGS="$(mktemp -d)"
    trap '_run_together_stop; exit 130' INT TERM
    trap _run_together_stop EXIT
    started=$SECONDS
    for i in "${!names[@]}"; do
      TEST_WORKERS="${workers[$i]}" bash -c "${commands[$i]}" >"$RUN_TOGETHER_LOGS/${names[$i]}.log" 2>&1 &
      pids+=("$!")
    done
    RUN_TOGETHER_PIDS=("${pids[@]}")
    left=${#pids[@]}
    while [ "$left" -gt 0 ]; do
      for i in "${!names[@]}"; do
        [ -n "${pids[$i]}" ] || continue
        kill -0 "${pids[$i]}" 2>/dev/null && continue
        status=0
        wait "${pids[$i]}" || status=$?
        pids[$i]=""
        left=$((left - 1))
        echo -e "\n─── ${names[$i]} ───"
        cat "$RUN_TOGETHER_LOGS/${names[$i]}.log"
        if [ "$status" -eq 0 ]; then
          echo "─── ${names[$i]} passed after $((SECONDS - started)) s ───"
        else
          echo "─── ${names[$i]} FAILED (exit $status) after $((SECONDS - started)) s ───"
          failed+=("${names[$i]}")
        fi
      done
      [ "$left" -eq 0 ] || sleep 0.5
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
