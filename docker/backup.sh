#!/usr/bin/env bash
#
# Backs up a running installation into one folder:
#
#   database.dump             the database, in pg_dump's custom format, compressed with zstd
#   project-files.tar.gz      every project's files and git history
#   git-conflicts.tar.gz      pulls and branch switches that wait for a conflict to be resolved, if any
#   admin-files.tar.gz        what you put in docker/git-ca/ and docker/pdf-extensions/
#   env                       a copy of docker/.env
#   SHA256SUMS                checksums, which restore.sh compares before it changes anything
#
# The database and the files reference each other, so api, collab and git-worker are stopped while they are copied and
# started again afterwards, also when the backup fails. Nobody can edit in the meantime.
#
# THE FOLDER HOLDS SECRETS: `env` has every key and password of the installation. Only you can read it
# here; keep the copies you make of it as safe as docker/.env itself.
#
# Usage:
#   ./docker/backup.sh              # into docker/backups/<date and time>/
#   ./docker/backup.sh /mnt/backup  # into /mnt/backup/<date and time>/
#
# COMPOSE_FILE is honoured, for a deployment that adds compose files of its own.
#
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export COMPOSE_FILE="${COMPOSE_FILE:-$HERE/docker-compose.prod.yml}"
WRITERS=(api collab git-worker)

case "${1:-}" in
  -h|--help) sed -n '2,23p' "${BASH_SOURCE[0]}"; exit 0 ;;
  -*) echo "unknown option: $1" >&2; exit 2 ;;
esac
[ $# -le 1 ] || { echo "usage: ./docker/backup.sh [folder]" >&2; exit 2; }

compose() { docker compose --project-directory "$HERE" "$@"; }
die() { echo "FATAL: $*" >&2; exit 1; }

[ -f "$HERE/.env" ] || die "docker/.env is missing, so this is not an installation to back up."
postgres="$(compose ps -q postgres)"
[ -n "$postgres" ] || die "postgres is not running. Start it with: docker compose -f docker/docker-compose.prod.yml up -d postgres"
worker="$(compose ps -aq git-worker)"
[ -n "$worker" ] || die "there is no git-worker container, whose volumes hold the project files."
image="$(docker inspect -f '{{.Image}}' "$postgres")"

mkdir -p "${1:-$HERE/backups}"
target="$(cd "${1:-$HERE/backups}" && pwd)/$(date +%Y-%m-%d-%H%M%S)"
partial="$target.partial"
mkdir "$partial"

# Only what runs now is started again: a service somebody stopped on purpose stays stopped.
running=()
for service in "${WRITERS[@]}"; do
  if [ -n "$(compose ps -q --status running "$service")" ]; then running+=("$service"); fi
done
finish() {
  local status=$?
  trap - EXIT
  rm -rf "$partial"
  if [ ${#running[@]} -gt 0 ]; then
    echo "==> starting ${running[*]}"
    compose start "${running[@]}" || { echo "FATAL: could not start ${running[*]} again; see the output above." >&2; status=1; }
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

if [ ${#running[@]} -gt 0 ]; then
  echo "==> stopping ${running[*]}"
  compose stop "${running[@]}"
fi

# Runs a shell command that sees the project volumes, read-only. It uses the Postgres image because
# that one is always on the host.
with_files() { docker run --rm --network none --volumes-from "$worker:ro" --entrypoint sh "$image" -c "$1"; }

echo "==> copying the database"
compose exec -T postgres pg_dump -U asciidocollab -Fc -Z zstd:9 asciidocollab > "$partial/database.dump"
echo "==> copying the project files"
with_files 'tar cz -C /data/storage .' > "$partial/project-files.tar.gz"
if with_files 'test -d /data/git/conflicts'; then
  echo "==> copying unfinished conflict resolutions"
  with_files 'tar cz -C /data/git conflicts' > "$partial/git-conflicts.tar.gz"
fi
# Certificates of your own CA and PDF extensions live beside the compose file, not in a volume. Both
# folders come with the repository, so one that is missing is one somebody deleted.
folders=()
for folder in git-ca pdf-extensions; do [ ! -d "$HERE/$folder" ] || folders+=("$folder"); done
tar czf "$partial/admin-files.tar.gz" -C "$HERE" --exclude=README.md --files-from <(printf '%s\n' "${folders[@]}")
cp "$HERE/.env" "$partial/env"
(cd "$partial" && sha256sum -- * > "$partial.sums" && mv "$partial.sums" SHA256SUMS)

mv "$partial" "$target"
echo "==> backup written to $target ($(du -sh "$target" | cut -f1))"
