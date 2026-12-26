#!/usr/bin/env bash
#
# Puts a production installation back to a backup made by backup.sh. It REPLACES what the installation has now.
#
# On a server without docker/.env it SETS UP THE PRODUCTION INSTALLATION FIRST, with the settings in the
# backup. It lists what it will do before it starts.
#
# Usage: ./docker/restore.sh [--yes] [--new-server | --only <parts> | --skip <parts>] <backup folder>
#
#   ./docker/restore.sh docker/backups/2026-12-24-031500       every part the backup holds
#   ./docker/restore.sh --only project-files,git-conflicts …   these parts
#   ./docker/restore.sh --skip admin-files …                   every part but these
#   ./docker/restore.sh --yes …                                without asking first
#   ./docker/restore.sh --new-server …                         only if there is no installation here yet;
#                                                              --yes needs it to set one up
#
# Parts:
#   database        users, projects, comments and settings
#   project-files   every project's files and git history
#   git-conflicts   pulls and branch switches that wait for a conflict to be resolved
#   admin-files     your files in docker/git-ca/ and docker/pdf-extensions/; others there stay
#
# An existing docker/.env is never changed. Its git encryption key has to be the backup's, or the Git tokens in the
# database could not be read.
#
# The backup is checked before anything changes. Then api, collab and git-worker are stopped, so nobody can
# edit. If the restore fails they stay stopped, because the data may be half restored: run it again. That
# also goes on with the setup of a new server that did not finish.
#
# COMPOSE_FILE is honoured, for a deployment that adds compose files of its own.

set -euo pipefail

# shellcheck source=lib/backup-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"
# shellcheck source=lib/new-server.sh
source "$DOCKER_DIR/lib/new-server.sh"
trap 'exit 130' INT TERM HUP

BACKUP=""
ASK=1
NEW_SERVER=""       # --new-server was given
SET_UP=""           # this run sets up the installation
RESTORED=""         # all data is back; only starting the services is left

main() {
  parse_arguments "$@"
  forget_setup_finished_by_hand
  check_backup
  keep_parts_in_backup
  if is_new_server; then
    prepare_new_server
  else
    prepare_existing_installation
  fi

  say "stopping ${WRITERS[*]}"
  compose stop "${WRITERS[@]}"
  local part
  for part in "${CHOSEN[@]}"; do
    say "restoring $part"
    restore_part "$part" "$BACKUP/${FILE_OF[$part]}"
  done
  RESTORED=1
  rm -f "$UNFINISHED_SETUP"
  start_installation
  say "restored ${CHOSEN[*]} from $BACKUP"
}

prepare_new_server() {
  check_backup_for_new_server
  refuse_if_installation_exists
  [ -n "$ASK" ] || [ -n "$NEW_SERVER" ] \
    || die "there is no finished installation here, so this would set up a new installation. Add --new-server if you want that."
  explain_new_server
  confirm "set up"
  SET_UP=1
  set_up_new_server
}

prepare_existing_installation() {
  [ -z "$NEW_SERVER" ] || die "docker/.env exists, so this server has an installation. Leave out --new-server to restore into it."
  check_installation
  check_encryption_key
  warn_about_parts_left_out
  echo "This replaces ${CHOSEN[*]} with the backup in $BACKUP."
  echo "What was written there since the backup is lost."
  confirm "restore"
}

parse_arguments() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --yes)        ASK=""; shift ;;
      --new-server) NEW_SERVER=1; shift ;;
      --only)       ONLY="${2:-}"; [ -n "$ONLY" ] || usage_error "--only needs a list of parts"; shift 2 ;;
      --skip)       SKIP="${2:-}"; [ -n "$SKIP" ] || usage_error "--skip needs a list of parts"; shift 2 ;;
      -h|--help)    print_help "${BASH_SOURCE[0]}"; exit 0 ;;
      -*)           usage_error "unknown option: $1" ;;
      *)            [ -z "$BACKUP" ] || usage_error "give one backup folder"; BACKUP="$1"; shift ;;
    esac
  done
  [ -n "$BACKUP" ] || usage_error "which backup folder?"
  choose_parts database project-files git-conflicts admin-files
}

# ─── Checks, before anything changes ──────────────────────────────────────────
check_backup() {
  [ -f "$BACKUP/$CHECKSUMS" ] || die "$BACKUP has no $CHECKSUMS, so it is not a finished backup."
  BACKUP="$(cd "$BACKUP" && pwd)"
  (cd "$BACKUP" && sha256sum --check --quiet "$CHECKSUMS") || die "the backup is damaged: see the files named above."
}

# The checksums say what a backup holds, so a file that was lost or added is never taken for a choice.
backup_holds() { grep -q "  ${FILE_OF[$1]}\$" "$BACKUP/$CHECKSUMS"; }

# A part named with --only has to be there. Otherwise a part the backup was made without is left out.
keep_parts_in_backup() {
  local part held=()
  for part in "${CHOSEN[@]}"; do
    if backup_holds "$part"; then
      held+=("$part")
    elif [ -n "$ONLY" ]; then
      die "the backup has no $part."
    fi
  done
  [ ${#held[@]} -gt 0 ] || die "the backup holds none of the parts to restore."
  CHOSEN=("${held[@]}")
}

check_installation() {
  require_postgres_running
  require_deployed
}

encryption_key_line() { grep "^ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY=" "$1" || true; }

check_encryption_key() {
  is_chosen database || return 0
  if ! backup_holds env; then
    echo "NOTE: the backup has no env, so check yourself that docker/.env still has the git encryption key of that time."
    return 0
  fi
  [ "$(encryption_key_line "$BACKUP/env")" = "$(encryption_key_line "$DOCKER_DIR/.env")" ] \
    || die "docker/.env has another ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY than the backup.
       Copy that line from $BACKUP/env to docker/.env and run this again."
}

# The database and the files refer to each other.
warn_about_parts_left_out() {
  local part restored=0 left_out=()
  for part in database project-files git-conflicts; do
    if is_chosen "$part"; then restored=1; else left_out+=("$part"); fi
  done
  if [ "$restored" = 1 ] && [ ${#left_out[@]} -gt 0 ]; then
    echo "NOTE: ${left_out[*]} will stay as now, and may not match what is restored."
  fi
}

# The last step before anything changes.
#   $1  what has to be typed, unless --yes was given
confirm() {
  local answer="$1"
  if [ -n "$ASK" ]; then read -r -p "Type '$1' to go on: " answer || true; fi
  [ "$answer" = "$1" ] || die "nothing was changed."
  lock_installation
  trap report_failure EXIT
}

# ─── The parts ────────────────────────────────────────────────────────────────
restore_part() {
  case "$1" in
    database)      restore_database "$2" ;;
    project-files) in_project_volumes rw 'find /data/storage -mindepth 1 -delete && tar xz -C /data/storage' < "$2" ;;
    git-conflicts) in_project_volumes rw 'rm -rf /data/git/conflicts && tar xz -C /data/git' < "$2" ;;
    admin-files)   tar xzf - -C "$DOCKER_DIR" --no-same-owner < "$2" ;;
  esac
}

# Loads the dump beside the current database and then swaps them. So a dump that does not load changes
# nothing, and tables that a newer version added do not survive.
restore_database() {
  run_sql 'DROP DATABASE IF EXISTS asciidocollab_restore WITH (FORCE)'
  run_sql 'CREATE DATABASE asciidocollab_restore'
  compose exec -T postgres pg_restore -U asciidocollab -d asciidocollab_restore --exit-on-error < "$1"
  run_sql 'DROP DATABASE IF EXISTS asciidocollab WITH (FORCE)'
  run_sql 'ALTER DATABASE asciidocollab_restore RENAME TO asciidocollab'
}

run_sql() { compose exec -T postgres psql -U asciidocollab -d postgres -v ON_ERROR_STOP=1 -q -c "$1" < /dev/null; }

# ─── Finishing ────────────────────────────────────────────────────────────────
# `up` and not `start`, because it also runs the migrations a backup from an older version needs.
#
# On an existing installation it names the services that were stopped, and those that never started because
# the end of a setup failed. After a long restore web counts as unhealthy, because its health check needs the
# api, and starting everything would fail on that.
start_installation() {
  local services=()
  if [ -z "$SET_UP" ]; then
    mapfile -t services < <({ printf '%s\n' "${WRITERS[@]}"; compose ps -a --status created --format '{{.Service}}'; } | sort -u)
  fi
  say "starting ${services[*]:-the installation}"
  compose up -d "${services[@]}"
}

report_failure() {
  local status=$?
  trap - EXIT
  if [ "$status" -eq 0 ]; then exit 0; fi
  if [ -n "$RESTORED" ]; then
    echo "FATAL: everything is restored, but not every service started. Do not restore again: fix what the output above says and run
       docker compose -f docker/docker-compose.prod.yml up -d    (with a -f for each compose file of your own)" >&2
  elif [ -n "$SET_UP" ]; then
    echo "FATAL: the setup did not finish. Fix what the output above says and run the same command again; it goes on with the setup." >&2
  else
    echo "FATAL: the restore did not finish, and ${WRITERS[*]} may be stopped. Fix what the output above says and run it again." >&2
  fi
  exit "$status"
}

main "$@"
