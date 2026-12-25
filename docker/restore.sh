#!/usr/bin/env bash
#
# Puts an installation back to a backup made by backup.sh. Every part the backup holds REPLACES what the
# installation has now: the database, the project files, the unfinished conflict resolutions. The
# backup's own CA certificates and PDF extensions are put back in docker/git-ca/ and
# docker/pdf-extensions/, and other files there stay. docker/.env is compared with the backup's copy and
# left alone. A part stays as it is when the backup was made without it, or when you leave it out here.
#
# The parts are those of backup.sh: database, project-files, git-conflicts and admin-files. `env` is
# never restored, only compared.
#
# The backup is checked before anything changes, and the database is loaded beside the current one
# before it takes its place. api, collab and git-worker are stopped meanwhile. When a restore fails
# after that, they stay stopped, so that nobody works on half of the data: run it again.
#
# Usage:
#   ./docker/restore.sh docker/backups/2026-12-24-031500          # asks before it starts
#   ./docker/restore.sh --yes docker/backups/2026-12-24-031500
#   ./docker/restore.sh --only project-files,git-conflicts docker/backups/2026-12-24-031500
#   ./docker/restore.sh --skip admin-files docker/backups/2026-12-24-031500
#
# On a new server: copy the backup's `env` to docker/.env, unpack its admin-files.tar.gz in docker/,
# deploy as in README.md, then run this.
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export COMPOSE_FILE="${COMPOSE_FILE:-$HERE/docker-compose.prod.yml}"
WRITERS=(api collab git-worker)
KEY=ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY

PARTS=(database project-files git-conflicts admin-files)

usage() { echo "$*" >&2; echo "parts: ${PARTS[*]}; see --help" >&2; exit 2; }
ONLY=""
SKIP=""
YES=""
BACKUP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --yes)     YES=1; shift ;;
    --only)    ONLY="${2:-}"; [ -n "$ONLY" ] || usage "--only needs one or more parts, separated by commas"; shift 2 ;;
    --skip)    SKIP="${2:-}"; [ -n "$SKIP" ] || usage "--skip needs one or more parts, separated by commas"; shift 2 ;;
    -h|--help) sed -n '2,23p' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*)        usage "unknown option: $1" ;;
    *)         [ -z "$BACKUP" ] || usage "give one backup folder"; BACKUP="$1"; shift ;;
  esac
done
[ -n "$BACKUP" ] || usage "usage: ./docker/restore.sh [--yes] [--only <parts> | --skip <parts>] <backup folder>"
[ -z "$ONLY" ] || [ -z "$SKIP" ] || usage "use --only or --skip, not both"
IFS=, read -r -a named <<<"$ONLY$SKIP"
for part in "${named[@]}"; do
  [ "$part" != env ] || usage "env is never restored: compare it with docker/.env and copy what you need by hand"
  [[ " ${PARTS[*]} " == *" $part "* ]] || usage "unknown part: '$part'"
done

compose() { docker compose --project-directory "$HERE" "$@"; }
die() { echo "FATAL: $*" >&2; exit 1; }

# ─── Checks, before anything changes ──────────────────────────────────────────
[ -f "$BACKUP/SHA256SUMS" ] || die "$BACKUP has no SHA256SUMS, so it is not a finished backup."
BACKUP="$(cd "$BACKUP" && pwd)"
(cd "$BACKUP" && sha256sum --check --quiet SHA256SUMS) || die "the backup is damaged: its files do not match SHA256SUMS."
# Only what SHA256SUMS lists counts, so a part that went missing or was added is never taken for a choice.
holds() { grep -q "^[0-9a-f]*  $1\$" "$BACKUP/SHA256SUMS"; }
declare -A FILES=([database]=database.dump [project-files]=project-files.tar.gz
  [git-conflicts]=git-conflicts.tar.gz [admin-files]=admin-files.tar.gz)
chosen=()
for part in "${PARTS[@]}"; do
  if [ -n "$ONLY" ] && [[ ",$ONLY," != *",$part,"* ]]; then continue; fi
  if [[ ",$SKIP," == *",$part,"* ]]; then continue; fi
  if holds "${FILES[$part]}"; then chosen+=("$part"); continue; fi
  [ -z "$ONLY" ] || die "the backup has no $part."
done
[ ${#chosen[@]} -gt 0 ] || die "the backup holds nothing to restore. Its env, if it has one, is for you to compare with docker/.env."
restores() { [[ " ${chosen[*]} " == *" $1 "* ]]; }

[ -f "$HERE/.env" ] || die "docker/.env is missing. On a new server, copy the backup's env there and deploy first."
notes=()
if restores database; then
  if ! holds env; then
    notes+=("The backup has no env, so nobody can check that docker/.env still has the key that reads its Git tokens.")
  elif [ "$(grep "^$KEY=" "$BACKUP/env" || true)" != "$(grep "^$KEY=" "$HERE/.env" || true)" ]; then
    die "docker/.env has another $KEY than the backup, so the stored Git tokens could not be read.
       Copy that line from $BACKUP/env to docker/.env and run this again."
  fi
fi
together=0
for part in database project-files git-conflicts; do if restores "$part"; then together=$((together + 1)); fi; done
if [ "$together" -gt 0 ] && [ "$together" -lt 3 ]; then
  notes+=("This restores only some of: database, project-files, git-conflicts. The others stay as they are now, and may not match.")
fi

postgres="$(compose ps -q postgres)"
[ -n "$postgres" ] || die "postgres is not running. Deploy the stack first, or start it with: docker compose -f docker/docker-compose.prod.yml up -d postgres"
worker="$(compose ps -aq git-worker)"
[ -n "$worker" ] || die "there is no git-worker container, whose volumes hold the project files. Deploy the stack first."
image="$(docker inspect -f '{{.Image}}' "$postgres")"

for note in "${notes[@]}"; do echo "NOTE: $note"; done
if [ -z "$YES" ]; then
  echo "This replaces ${chosen[*]} of this installation with the backup in"
  echo "  $BACKUP"
  echo "What was written there since the backup is lost."
  read -r -p "Type 'restore' to go on: " answer || answer=""
  [ "$answer" = "restore" ] || die "nothing was changed."
fi

# ─── Restore ──────────────────────────────────────────────────────────────────
finish() {
  local status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    echo "FATAL: the restore did not finish. ${WRITERS[*]} stay stopped; fix what the output above says and run it again." >&2
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

echo "==> stopping ${WRITERS[*]}"
compose stop "${WRITERS[@]}"

if restores database; then
  echo "==> loading the database"
  # Into a new database, so tables a newer version added do not survive, and a failed load changes nothing.
  sql() { compose exec -T postgres psql -U asciidocollab -d postgres -v ON_ERROR_STOP=1 -q -c "$1"; }
  sql 'DROP DATABASE IF EXISTS asciidocollab_restore WITH (FORCE)'
  sql 'CREATE DATABASE asciidocollab_restore'
  compose exec -T postgres pg_restore -U asciidocollab -d asciidocollab_restore --exit-on-error < "$BACKUP/database.dump"
  sql 'DROP DATABASE IF EXISTS asciidocollab WITH (FORCE)'
  sql 'ALTER DATABASE asciidocollab_restore RENAME TO asciidocollab'
fi

# Runs a shell command that sees the project volumes. It uses the Postgres image because that one is
# always on the host.
with_files() { docker run --rm -i --network none --volumes-from "$worker" --entrypoint sh "$image" -c "$1"; }

if restores project-files; then
  echo "==> replacing the project files"
  with_files 'find /data/storage -mindepth 1 -delete && tar xz -C /data/storage' < "$BACKUP/project-files.tar.gz"
fi
if restores git-conflicts; then
  echo "==> replacing the unfinished conflict resolutions"
  with_files 'rm -rf /data/git/conflicts && tar xz -C /data/git' < "$BACKUP/git-conflicts.tar.gz"
fi
if restores admin-files; then
  echo "==> putting back CA certificates and PDF extensions"
  # --no-same-owner: they belong to whoever runs this, also when that is root.
  tar xzf "$BACKUP/admin-files.tar.gz" -C "$HERE" --no-same-owner
fi

# `up`, not `start`: it runs the migrations too, which a backup from an older version needs.
echo "==> starting the installation"
compose up -d
echo "==> restored ${chosen[*]} from $BACKUP"
