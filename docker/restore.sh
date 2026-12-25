#!/usr/bin/env bash
#
# Puts an installation back to a backup made by backup.sh. It REPLACES what the installation has now.
#
# Usage: ./docker/restore.sh [--yes] [--only <parts> | --skip <parts>] <backup folder>
#
#   ./docker/restore.sh docker/backups/2026-12-24-031500       every part the backup holds
#   ./docker/restore.sh --only project-files,git-conflicts …   these parts
#   ./docker/restore.sh --skip admin-files …                   every part but these
#   ./docker/restore.sh --yes …                                without asking first
#
# Parts:
#   database        users, projects, comments and settings
#   project-files   every project's files and git history
#   git-conflicts   pulls and branch switches that wait for a conflict to be resolved
#   admin-files     your files in docker/git-ca/ and docker/pdf-extensions/; others there stay
#
# docker/.env is never changed. Its git encryption key has to be the backup's, or the Git tokens in the
# database could not be read.
#
# The backup is checked before anything changes. Then api, collab and git-worker are stopped, so nobody can
# edit. If the restore fails they stay stopped, because the data may be half restored: run it again.
#
# On a new server: copy the backup's env to docker/.env, unpack its admin-files.tar.gz in docker/, deploy
# as in README.md, then run this.
#
# COMPOSE_FILE is honoured, for a deployment that adds compose files of its own.

set -euo pipefail

# shellcheck source=lib/backup-common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/backup-common.sh"

BACKUP=""
ASK=1

main() {
  parse_arguments "$@"
  check_backup
  keep_parts_in_backup
  check_installation
  check_encryption_key
  warn_about_parts_left_out
  if [ -n "$ASK" ]; then ask_for_consent; fi

  trap report_failure EXIT
  trap 'exit 130' INT TERM HUP
  say "stopping ${WRITERS[*]}"
  compose stop "${WRITERS[@]}"
  local part
  for part in "${CHOSEN[@]}"; do
    say "restoring $part"
    restore_part "$part" "$BACKUP/${FILE_OF[$part]}"
  done
  start_installation
  say "restored ${CHOSEN[*]} from $BACKUP"
}

parse_arguments() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --yes)     ASK=""; shift ;;
      --only)    ONLY="${2:-}"; [ -n "$ONLY" ] || usage_error "--only needs a list of parts"; shift 2 ;;
      --skip)    SKIP="${2:-}"; [ -n "$SKIP" ] || usage_error "--skip needs a list of parts"; shift 2 ;;
      -h|--help) print_help "${BASH_SOURCE[0]}"; exit 0 ;;
      -*)        usage_error "unknown option: $1" ;;
      *)         [ -z "$BACKUP" ] || usage_error "give one backup folder"; BACKUP="$1"; shift ;;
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
  [ -f "$DOCKER_DIR/.env" ] || die "docker/.env is missing. On a new server, copy the backup's env there and deploy first."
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

ask_for_consent() {
  local answer=""
  echo "This replaces ${CHOSEN[*]} with the backup in $BACKUP."
  echo "What was written there since the backup is lost."
  read -r -p "Type 'restore' to go on: " answer || true
  [ "$answer" = restore ] || die "nothing was changed."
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

run_sql() { compose exec -T postgres psql -U asciidocollab -d postgres -v ON_ERROR_STOP=1 -q -c "$1"; }

# ─── Finishing ────────────────────────────────────────────────────────────────
# `up` and not `start`, because it also runs the migrations a backup from an older version needs.
start_installation() {
  say "starting the installation"
  compose up -d
}

report_failure() {
  local status=$?
  trap - EXIT
  [ "$status" -eq 0 ] || echo "FATAL: the restore did not finish, and ${WRITERS[*]} may be stopped. Fix what the output above says and run it again." >&2
  exit "$status"
}

main "$@"
