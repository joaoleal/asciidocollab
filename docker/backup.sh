#!/usr/bin/env bash
#
# Backs up a running installation into one folder. It holds these parts, all of them unless you choose:
#
#   database        database.dump          users, projects, comments and settings, compressed with zstd
#   project-files   project-files.tar.gz   every project's files and git history
#   git-conflicts   git-conflicts.tar.gz   pulls and branch switches that wait for a conflict to be resolved
#   admin-files     admin-files.tar.gz     what you put in docker/git-ca/ and docker/pdf-extensions/
#   env             env                    a copy of docker/.env
#
# and SHA256SUMS, the list of parts with their checksums, which restore.sh reads first.
#
# The database and the files reference each other, so api, collab and git-worker are stopped while files
# are copied and started again afterwards, also when the backup fails. Nobody can edit in the meantime.
# Without project-files and git-conflicts nothing is stopped.
#
# A BACKUP WITH `env` HOLDS SECRETS: every key and password of the installation. Only you can read it
# here; keep the copies you make of it as safe as docker/.env itself.
#
# Usage:
#   ./docker/backup.sh                               # everything, into docker/backups/<date and time>/
#   ./docker/backup.sh /mnt/backup                   # into /mnt/backup/<date and time>/
#   ./docker/backup.sh --only database               # one part, or several: --only database,env
#   ./docker/backup.sh --skip env /mnt/backup        # everything but
#
# COMPOSE_FILE is honoured, for a deployment that adds compose files of its own.
#
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export COMPOSE_FILE="${COMPOSE_FILE:-$HERE/docker-compose.prod.yml}"
WRITERS=(api collab git-worker)
PARTS=(database project-files git-conflicts admin-files env)

usage() { echo "$*" >&2; echo "parts: ${PARTS[*]}; see --help" >&2; exit 2; }
ONLY=""
SKIP=""
FOLDER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --only)    ONLY="${2:-}"; [ -n "$ONLY" ] || usage "--only needs one or more parts, separated by commas"; shift 2 ;;
    --skip)    SKIP="${2:-}"; [ -n "$SKIP" ] || usage "--skip needs one or more parts, separated by commas"; shift 2 ;;
    -h|--help) sed -n '2,27p' "${BASH_SOURCE[0]}"; exit 0 ;;
    -*)        usage "unknown option: $1" ;;
    *)         [ -z "$FOLDER" ] || usage "give one folder"; FOLDER="$1"; shift ;;
  esac
done
[ -z "$ONLY" ] || [ -z "$SKIP" ] || usage "use --only or --skip, not both"
IFS=, read -r -a named <<<"$ONLY$SKIP"
for part in "${named[@]}"; do
  [[ " ${PARTS[*]} " == *" $part "* ]] || usage "unknown part: '$part'"
done
chosen=()
for part in "${PARTS[@]}"; do
  if [ -n "$ONLY" ] && [[ ",$ONLY," != *",$part,"* ]]; then continue; fi
  if [[ ",$SKIP," == *",$part,"* ]]; then continue; fi
  chosen+=("$part")
done
[ ${#chosen[@]} -gt 0 ] || usage "nothing is left to back up"
# Whether any of the given parts was chosen.
wants() { local part; for part in "$@"; do [[ " ${chosen[*]} " != *" $part "* ]] || return 0; done; return 1; }

compose() { docker compose --project-directory "$HERE" "$@"; }
die() { echo "FATAL: $*" >&2; exit 1; }

[ -f "$HERE/.env" ] || die "docker/.env is missing, so this is not an installation to back up."
if wants database && [ -z "$(compose ps -q postgres)" ]; then
  die "postgres is not running. Start it with: docker compose -f docker/docker-compose.prod.yml up -d postgres"
fi
if wants project-files git-conflicts; then
  worker="$(compose ps -aq git-worker)"
  [ -n "$worker" ] || die "there is no git-worker container, whose volumes hold the project files."
  postgres="$(compose ps -aq postgres)"
  [ -n "$postgres" ] || die "there is no postgres container, whose image this uses to read the volumes."
  image="$(docker inspect -f '{{.Image}}' "$postgres")"
fi

FOLDER="${FOLDER:-$HERE/backups}"
mkdir -p "$FOLDER"
target="$(cd "$FOLDER" && pwd)/$(date +%Y-%m-%d-%H%M%S)"
partial="$target.partial"
mkdir "$partial"

# Only what runs now is started again: a service somebody stopped on purpose stays stopped.
running=()
if wants project-files git-conflicts; then
  for service in "${WRITERS[@]}"; do
    if [ -n "$(compose ps -q --status running "$service")" ]; then running+=("$service"); fi
  done
fi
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

if wants database; then
  echo "==> copying the database"
  compose exec -T postgres pg_dump -U asciidocollab -Fc -Z zstd:9 asciidocollab > "$partial/database.dump"
fi
if wants project-files; then
  echo "==> copying the project files"
  with_files 'tar cz -C /data/storage .' > "$partial/project-files.tar.gz"
fi
if wants git-conflicts; then
  echo "==> copying unfinished conflict resolutions"
  # An empty archive says that there were none, which is not the same as a part left out.
  if with_files 'test -d /data/git/conflicts'; then
    with_files 'tar cz -C /data/git conflicts' > "$partial/git-conflicts.tar.gz"
  else
    tar czf "$partial/git-conflicts.tar.gz" --files-from /dev/null
  fi
fi
if wants admin-files; then
  echo "==> copying CA certificates and PDF extensions"
  # These live beside the compose file, not in a volume. Both folders come with the repository, so one
  # that is missing is one somebody deleted.
  folders=()
  for folder in git-ca pdf-extensions; do [ ! -d "$HERE/$folder" ] || folders+=("$folder"); done
  tar czf "$partial/admin-files.tar.gz" -C "$HERE" --exclude=README.md --files-from <(printf '%s\n' "${folders[@]}")
fi
if wants env; then cp "$HERE/.env" "$partial/env"; fi
(cd "$partial" && sha256sum -- * > "$partial.sums" && mv "$partial.sums" SHA256SUMS)

mv "$partial" "$target"
echo "==> backup of ${chosen[*]} written to $target ($(du -sh "$target" | cut -f1))"
