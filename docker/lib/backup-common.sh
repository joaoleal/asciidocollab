# shellcheck shell=bash
#
# What backup.sh and restore.sh share: the parts of a backup, how they are chosen on the command line,
# and how the installation is reached. Sourced, never run.

DOCKER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export COMPOSE_FILE="${COMPOSE_FILE:-$DOCKER_DIR/docker-compose.prod.yml}"

# The services that write to the database or the project files.
WRITERS=(api collab git-worker)

# Each part of a backup, and the file that holds it.
declare -A FILE_OF=(
  [database]=database.dump
  [project-files]=project-files.tar.gz
  [git-conflicts]=git-conflicts.tar.gz
  [admin-files]=admin-files.tar.gz
  [env]=env
)
CHECKSUMS=SHA256SUMS

# Exists while restore.sh sets up a new server, so that a setup that failed is continued by the next run.
UNFINISHED_SETUP="$DOCKER_DIR/.setup-unfinished"

# ─── Messages ─────────────────────────────────────────────────────────────────
say() { echo "==> $*"; }
die() { echo "FATAL: $*" >&2; exit 1; }
usage_error() { echo "$* (see --help)" >&2; exit 2; }

# Prints the comment at the top of a script, which is its help text.
print_help() { awk 'NR == 1 { next } !/^#/ { exit } { sub(/^# ?/, ""); print }' "$1"; }

# ─── Choosing parts ───────────────────────────────────────────────────────────
ONLY=""
SKIP=""
CHOSEN=()

in_list() { [[ ",$2," == *",$1,"* ]]; }

# Fills CHOSEN with those of the given parts that --only and --skip leave.
choose_parts() {
  local offered part
  offered="$(IFS=,; echo "$*")"
  [ -z "$ONLY" ] || [ -z "$SKIP" ] || usage_error "use --only or --skip, not both"
  ONLY="${ONLY//[[:space:]]/,}"   # so "database, env" means the same as "database,env"
  SKIP="${SKIP//[[:space:]]/,}"
  if [[ "$ONLY$SKIP" =~ ^,+$ ]]; then usage_error "the list names no part"; fi
  for part in ${ONLY//,/ } ${SKIP//,/ }; do
    in_list "$part" "$offered" || usage_error "unknown part '$part'; the parts are: ${offered//,/, }"
  done

  CHOSEN=()
  for part in "$@"; do
    if [ -n "$ONLY" ] && ! in_list "$part" "$ONLY"; then continue; fi
    if in_list "$part" "$SKIP"; then continue; fi
    CHOSEN+=("$part")
  done
  [ ${#CHOSEN[@]} -gt 0 ] || usage_error "that leaves no part"
}

is_chosen() { in_list "$1" "$(IFS=,; echo "${CHOSEN[*]}")"; }

# ─── The installation ─────────────────────────────────────────────────────────
compose() { docker compose --project-directory "$DOCKER_DIR" "$@"; }

# One backup or restore at a time: each stops services that the other one would start. The lock is on the
# docker folder itself and ends with the script.
lock_installation() {
  local lock
  exec {lock}< "$DOCKER_DIR"
  flock --nonblock "$lock" || die "another backup or restore of this installation is running. Wait until it is done."
}

# The setup starts the api only when all data is back. So an api that has run means that somebody finished
# the setup by hand, and going on with it would replace what was written since.
forget_setup_finished_by_hand() {
  [ -f "$UNFINISHED_SETUP" ] || return 0
  local state
  state="$(compose ps -a --format '{{.State}}' api 2>/dev/null || true)"
  if [ -n "$state" ] && [ "$state" != created ]; then rm -f "$UNFINISHED_SETUP"; fi
}

require_postgres_running() {
  [ -n "$(compose ps -q postgres)" ] \
    || die "postgres is not running. Start it with: docker compose -f docker/docker-compose.prod.yml up -d postgres"
}

require_deployed() {
  [ -n "$(compose ps -aq git-worker)" ] && [ -n "$(compose ps -aq postgres)" ] \
    || die "there are no containers of this installation, so its files can't be reached. Deploy it first."
}

# Runs a shell command that sees the volumes with the project files. It borrows them from the git worker,
# which has them all, and uses the Postgres image, because that one is always on the host.
#   $1  ro or rw
#   $2  the command
in_project_volumes() {
  local worker
  worker="$(compose ps -aq git-worker)"
  docker run --rm -i --network none --volumes-from "$worker:$1" --entrypoint sh "$(postgres_image)" -c "$2"
}

postgres_image() { docker inspect -f '{{.Image}}' "$(compose ps -aq postgres)"; }
