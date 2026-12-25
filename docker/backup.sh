#!/usr/bin/env bash
#
# Backs up a production installation into a new folder, named after the date and time. The database of a
# development stack (scripts/dev.sh) is not touched.
#
# Usage: ./docker/backup.sh [--only <parts> | --skip <parts>] [folder]
#
#   ./docker/backup.sh                          everything, into docker/backups/
#   ./docker/backup.sh /mnt/backup              everything, into /mnt/backup/
#   ./docker/backup.sh --only database,env      these parts
#   ./docker/backup.sh --skip env               everything but these parts
#
# Parts:
#   database        users, projects, comments and settings
#   project-files   every project's files and git history
#   git-conflicts   pulls and branch switches that wait for a conflict to be resolved
#   admin-files     what you put in docker/git-ca/ and docker/pdf-extensions/
#   env             a copy of docker/.env
#
# Nobody can edit while project-files or git-conflicts are copied: api, collab and git-worker are stopped,
# and started again afterwards, also when the backup fails. The other parts stop nothing.
#
# A backup with `env` holds every password and key of the installation. Only you can read it here; keep
# your copies of it as safe as docker/.env.
#
# COMPOSE_FILE is honoured, for a deployment that adds compose files of its own.

set -euo pipefail
umask 077

# shellcheck source=lib/backup-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"

DESTINATION=""
UNFINISHED=""       # the folder being filled; renamed when it is complete
STOPPED=()          # the services to start again
STOPPED_CONTAINERS=()

main() {
  exec < /dev/null   # Docker would read the terminal, and the shell suspends a background job that does
  parse_arguments "$@"
  forget_setup_finished_by_hand
  check_installation
  lock_installation
  create_unfinished_folder
  trap clean_up EXIT
  trap 'exit 130' INT TERM HUP PIPE

  if copies_project_volumes; then stop_writers; fi
  local part
  for part in "${CHOSEN[@]}"; do
    say "copying $part"
    copy_part "$part" "$UNFINISHED/${FILE_OF[$part]}"
  done
  write_checksums
  publish
}

parse_arguments() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --only)    ONLY="${2:-}"; [ -n "$ONLY" ] || usage_error "--only needs a list of parts"; shift 2 ;;
      --skip)    SKIP="${2:-}"; [ -n "$SKIP" ] || usage_error "--skip needs a list of parts"; shift 2 ;;
      -h|--help) print_help "${BASH_SOURCE[0]}"; exit 0 ;;
      -*)        usage_error "unknown option: $1" ;;
      *)         [ -z "$DESTINATION" ] || usage_error "give one folder"; DESTINATION="$1"; shift ;;
    esac
  done
  DESTINATION="${DESTINATION:-$DOCKER_DIR/backups}"
  choose_parts database project-files git-conflicts admin-files env
}

copies_project_volumes() { is_chosen project-files || is_chosen git-conflicts; }

check_installation() {
  [ -f "$DOCKER_DIR/.env" ] || die "docker/.env is missing, so this is not an installation to back up."
  [ ! -f "$UNFINISHED_SETUP" ] || die "restore.sh has not finished setting up this installation. Run it again first."
  if is_chosen database; then require_postgres_running; fi
  if copies_project_volumes; then require_deployed; fi
}

create_unfinished_folder() {
  mkdir -p "$DESTINATION"
  UNFINISHED="$(cd "$DESTINATION" && pwd)/$(date +%Y-%m-%d-%H%M%S).partial"
  mkdir "$UNFINISHED"
}

# Stops only what runs now, so a service somebody stopped on purpose is not started afterwards.
stop_writers() {
  local service container
  for service in "${WRITERS[@]}"; do
    container="$(compose ps -q --status running "$service")"
    if [ -n "$container" ]; then STOPPED+=("$service"); STOPPED_CONTAINERS+=("$container"); fi
  done
  [ ${#STOPPED[@]} -gt 0 ] || return 0
  say "stopping ${STOPPED[*]}"
  compose stop "${STOPPED[@]}"
}

# Starting the services comes first, and nothing may prevent it: not a second Ctrl-C, nor output that fails
# because the terminal is gone.
clean_up() {
  local status=$?
  trap - EXIT
  trap '' INT TERM HUP PIPE
  set +e
  start_writers || status=1
  rm -rf "$UNFINISHED"
  exit "$status"
}

# An interrupted stop goes on inside Docker and would undo the start, so this waits for its end. `setsid`
# keeps Ctrl-C away from Docker's commands. `docker start` and not `compose start`, which refuses when the
# finished container of the migrations is gone, as after `docker container prune`.
start_writers() {
  [ ${#STOPPED[@]} -gt 0 ] || return 0
  say "starting ${STOPPED[*]}"
  setsid --wait docker stop "${STOPPED_CONTAINERS[@]}" > /dev/null 2>&1
  setsid --wait docker start "${STOPPED_CONTAINERS[@]}" > /dev/null && return 0
  echo "FATAL: could not start ${STOPPED[*]} again; see the output above." >&2
  return 1
}

# ─── The parts ────────────────────────────────────────────────────────────────
copy_part() {
  case "$1" in
    database)      copy_database > "$2" ;;
    project-files) in_project_volumes ro 'tar cz -C /data/storage .' > "$2" ;;
    git-conflicts) copy_git_conflicts > "$2" ;;
    admin-files)   copy_admin_files > "$2" ;;
    env)           cp "$DOCKER_DIR/.env" "$2" ;;
  esac
}

copy_database() { compose exec -T postgres pg_dump -U asciidocollab -Fc -Z zstd:9 asciidocollab; }

# Without conflicts the archive is empty, so that a restore removes those that came later. The container
# looks for the folder, so a Docker error is never taken for "no conflicts". A tar archive of nothing is
# all zeros; the tar in the container refuses to make one.
copy_git_conflicts() {
  in_project_volumes ro 'if [ -d /data/git/conflicts ]; then tar cz -C /data/git conflicts
    else head -c 10240 /dev/zero | gzip; fi'
}

copy_admin_files() {
  local folder folders=()
  for folder in git-ca pdf-extensions; do
    if [ -d "$DOCKER_DIR/$folder" ]; then folders+=("$folder"); fi
  done
  printf '%s\n' "${folders[@]}" | tar czf - -C "$DOCKER_DIR" --exclude=README.md --files-from -
}

# ─── Finishing ────────────────────────────────────────────────────────────────
write_checksums() {
  local part files=()
  for part in "${CHOSEN[@]}"; do files+=("${FILE_OF[$part]}"); done
  (cd "$UNFINISHED" && sha256sum "${files[@]}" > "$CHECKSUMS")
}

publish() {
  local finished="${UNFINISHED%.partial}"
  mv "$UNFINISHED" "$finished"
  say "backup of ${CHOSEN[*]} written to $finished ($(du -sh "$finished" | cut -f1))"
}

main "$@"
