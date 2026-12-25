#!/usr/bin/env bash
#
# Puts an installation back to a backup made by backup.sh. EVERYTHING the installation holds now is
# replaced: the database, the project files and the unfinished conflict resolutions. The backup's own CA
# certificates and PDF extensions are put back in docker/git-ca/ and docker/pdf-extensions/, and other
# files there stay. docker/.env is compared with the backup's copy and left alone.
#
# The backup is checked before anything changes, and the database is loaded beside the current one
# before it takes its place. api, collab and git-worker are stopped meanwhile. When a restore fails
# after that, they stay stopped, so that nobody works on half of the data: run it again.
#
# Usage:
#   ./docker/restore.sh docker/backups/2026-12-24-031500          # asks before it starts
#   ./docker/restore.sh --yes docker/backups/2026-12-24-031500
#
# On a new server: copy the backup's `env` to docker/.env, unpack its admin-files.tar.gz in docker/,
# deploy as in README.md, then run this.
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export COMPOSE_FILE="${COMPOSE_FILE:-$HERE/docker-compose.prod.yml}"
WRITERS=(api collab git-worker)
KEY=ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY

YES=""
BACKUP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --yes)     YES=1; shift ;;
    -h|--help) sed -n '2,17p' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*)        echo "unknown option: $1" >&2; exit 2 ;;
    *)         [ -z "$BACKUP" ] || { echo "give one backup folder" >&2; exit 2; }; BACKUP="$1"; shift ;;
  esac
done
[ -n "$BACKUP" ] || { echo "usage: ./docker/restore.sh [--yes] <backup folder>" >&2; exit 2; }

compose() { docker compose --project-directory "$HERE" "$@"; }
die() { echo "FATAL: $*" >&2; exit 1; }

# ─── Checks, before anything changes ──────────────────────────────────────────
for file in SHA256SUMS database.dump project-files.tar.gz admin-files.tar.gz env; do
  [ -f "$BACKUP/$file" ] || die "$BACKUP has no $file, so it is not a complete backup."
done
BACKUP="$(cd "$BACKUP" && pwd)"
(cd "$BACKUP" && sha256sum --check --quiet SHA256SUMS) || die "the backup is damaged: its files do not match SHA256SUMS."
[ ! -f "$BACKUP/git-conflicts.tar.gz" ] || grep -q ' git-conflicts.tar.gz$' "$BACKUP/SHA256SUMS" \
  || die "git-conflicts.tar.gz is not listed in SHA256SUMS."
if grep -q ' git-conflicts.tar.gz$' "$BACKUP/SHA256SUMS"; then conflicts=1; else conflicts=""; fi

[ -f "$HERE/.env" ] || die "docker/.env is missing. On a new server, copy the backup's env there and deploy first."
if [ "$(grep "^$KEY=" "$BACKUP/env" || true)" != "$(grep "^$KEY=" "$HERE/.env" || true)" ]; then
  die "docker/.env has another $KEY than the backup, so the stored Git tokens could not be read.
       Copy that line from $BACKUP/env to docker/.env and run this again."
fi

postgres="$(compose ps -q postgres)"
[ -n "$postgres" ] || die "postgres is not running. Deploy the stack first, or start it with: docker compose -f docker/docker-compose.prod.yml up -d postgres"
worker="$(compose ps -aq git-worker)"
[ -n "$worker" ] || die "there is no git-worker container, whose volumes hold the project files. Deploy the stack first."
image="$(docker inspect -f '{{.Image}}' "$postgres")"

if [ -z "$YES" ]; then
  echo "This replaces the database and all project files of this installation with the backup in"
  echo "  $BACKUP"
  echo "Everything written since that backup is lost."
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

echo "==> loading the database"
# Into a new database, so tables a newer version added do not survive, and a failed load changes nothing.
sql() { compose exec -T postgres psql -U asciidocollab -d postgres -v ON_ERROR_STOP=1 -q -c "$1"; }
sql 'DROP DATABASE IF EXISTS asciidocollab_restore WITH (FORCE)'
sql 'CREATE DATABASE asciidocollab_restore'
compose exec -T postgres pg_restore -U asciidocollab -d asciidocollab_restore --exit-on-error < "$BACKUP/database.dump"
sql 'DROP DATABASE IF EXISTS asciidocollab WITH (FORCE)'
sql 'ALTER DATABASE asciidocollab_restore RENAME TO asciidocollab'

# Runs a shell command that sees the project volumes. It uses the Postgres image because that one is
# always on the host.
with_files() { docker run --rm -i --network none --volumes-from "$worker" --entrypoint sh "$image" -c "$1"; }

echo "==> replacing the project files"
with_files 'find /data/storage -mindepth 1 -delete && tar xz -C /data/storage' < "$BACKUP/project-files.tar.gz"
with_files 'rm -rf /data/git/conflicts' < /dev/null
if [ -n "$conflicts" ]; then
  echo "==> replacing the unfinished conflict resolutions"
  with_files 'tar xz -C /data/git' < "$BACKUP/git-conflicts.tar.gz"
fi

echo "==> putting back CA certificates and PDF extensions"
# --no-same-owner: they belong to whoever runs this, also when that is root.
tar xzf "$BACKUP/admin-files.tar.gz" -C "$HERE" --no-same-owner

# `up`, not `start`: it runs the migrations too, which a backup from an older version needs.
echo "==> starting the installation"
compose up -d
echo "==> restored from $BACKUP"
