#!/usr/bin/env bash
# Checks docker/backup.sh and docker/restore.sh against a running production stack. docker.sh calls it for
# the throwaway stack it starts; it overwrites data, so never point it at a real installation.
#
# Every part of the stack gets a marker that says "old". Each check makes a backup, changes the markers to
# "new", restores, and looks at which markers are old again.
#
# Usage: COMPOSE_PROJECT_NAME=… COMPOSE_FILE=… scripts/ci/backup-check.sh <docker folder of the stack> <work folder>
set -euo pipefail

STACK="$1"
WORK="$2"
FULL="$WORK/full"
DATABASE_ONLY="$WORK/database-only"
OUTPUT="$WORK/output.log"

main() {
  mkdir -p "$WORK"
  set_markers old
  check_full_backup
  check_backup_of_chosen_parts
  set_markers new
  add_what_a_restore_must_remove
  check_refusals
  check_restore_of_chosen_parts
  check_full_restore
  check_new_server
}

# ─── Helpers ──────────────────────────────────────────────────────────────────
die() { echo "[backup-check] $*" >&2; exit 1; }
backup() { bash "$STACK/backup.sh" "$@"; }
restore() { bash "$STACK/restore.sh" "$@"; }
in_worker() { docker compose exec -T git-worker sh -c "$1"; }
sql() { docker compose exec -T postgres psql -U asciidocollab -d asciidocollab -v ON_ERROR_STOP=1 -qAt -c "$1"; }

# backup.sh makes a folder named after the time; this gives the one inside a destination a fixed name.
backup_as() {
  local name="$1"; shift
  backup "$@" "$name.dated"
  mv "$name.dated"/* "$name"
}

set_markers() {
  sql "INSERT INTO \"SystemSetting\" (key, value, \"updatedAt\") VALUES ('backup-check', '$1', now())
       ON CONFLICT (key) DO UPDATE SET value = '$1'"
  in_worker "mkdir -p /data/storage/check /data/git/conflicts
    echo $1 > /data/storage/check/.marker; echo $1 > /data/git/conflicts/marker"
  echo "$1" > "$STACK/pdf-extensions/marker.rb"
}

# The markers of database, project-files, git-conflicts and admin-files, in that order.
markers() {
  echo "$(sql "SELECT value FROM \"SystemSetting\" WHERE key = 'backup-check'")" \
    "$(in_worker 'cat /data/storage/check/.marker')" \
    "$(in_worker 'cat /data/git/conflicts/marker')" \
    "$(cat "$STACK/pdf-extensions/marker.rb")"
}

expect_markers() {
  local found
  found="$(markers)"
  [ "$found" = "$1" ] || die "$2: expected the markers '$1', found '$found'"
}

expect_files() {
  local found
  found="$(find "$1" -type f -printf '%f\n' | LC_ALL=C sort | tr '\n' ' ')"
  [ "$found" = "$2 " ] || die "$1 holds: $found"
}

# Passes when the command fails and its output says why.
expect_refusal() {
  local reason="$1"; shift
  if "$@" > "$OUTPUT" 2>&1 < /dev/null; then die "accepted: $*"; fi
  grep -q "$reason" "$OUTPUT" || die "'$*' did not say '$reason' but: $(cat "$OUTPUT")"
}

# Not `up --wait`, which gives up at the first unhealthy service: web is unhealthy for a moment after the
# api was stopped for long, because its health check needs the api.
wait_until_healthy() {
  local states
  for _ in $(seq 48); do
    states="$(docker compose ps --format '{{.Service}}={{.Health}}')"
    if [ "$(grep -c '=healthy$' <<<"$states")" = 7 ]; then return 0; fi
    sleep 5
  done
  die "not every service became healthy: $states"
}

started_at() { docker inspect -f '{{.State.StartedAt}}' "$(docker compose ps -q api)"; }

# ─── Checks ───────────────────────────────────────────────────────────────────
check_full_backup() {
  local listing
  backup_as "$FULL"
  expect_files "$FULL" "SHA256SUMS admin-files.tar.gz database.dump env git-conflicts.tar.gz project-files.tar.gz"
  [ -z "$(find "$FULL" -perm /077)" ] || die "other users of the host can read the backup"
  listing="$(docker compose exec -T postgres pg_restore -l < "$FULL/database.dump")"
  grep -q "Compression: zstd" <<<"$listing" || die "the database backup is not compressed"
  [ "$(docker compose ps -q --status running api collab git-worker | wc -l)" = 3 ] || die "the backup left a service stopped"
}

check_backup_of_chosen_parts() {
  local before
  before="$(started_at)"
  backup_as "$DATABASE_ONLY" --only database,env
  expect_files "$DATABASE_ONLY" "SHA256SUMS database.dump env"
  backup_as "$WORK/admin-only" --skip database,project-files,git-conflicts,env
  expect_files "$WORK/admin-only" "SHA256SUMS admin-files.tar.gz"
  [ "$(started_at)" = "$before" ] || die "a backup without files stopped the api"
}

add_what_a_restore_must_remove() {
  sql 'CREATE TABLE backup_check_new (id int)'
  in_worker 'echo new > /data/storage/.new; echo new > /data/git/conflicts/new'
}

check_refusals() {
  local damaged="$WORK/damaged" other_key="$WORK/other-key"
  cp -r "$FULL" "$damaged"
  echo x >> "$damaged/project-files.tar.gz"
  cp -r "$FULL" "$other_key"
  sed -i 's/^\(ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY\)=.*/\1=other/' "$other_key/env"
  (cd "$other_key" && sha256sum -- [!S]* > SHA256SUMS)

  expect_refusal "unknown part"      backup --only everything
  expect_refusal "not both"          backup --only database --skip env
  expect_refusal "needs a list"      backup --only
  expect_refusal "unknown part"      restore --yes --only env "$FULL"
  expect_refusal "not both"          restore --yes --only database --skip admin-files "$FULL"
  expect_refusal "has no project"    restore --yes --only project-files "$DATABASE_ONLY"
  expect_refusal "none of the parts" restore --yes --skip database "$DATABASE_ONLY"
  expect_refusal "damaged"           restore --yes "$damaged"
  expect_refusal "ENCRYPTION_KEY"    restore --yes "$other_key"
  expect_refusal "nothing was changed" restore "$FULL"
  expect_markers "new new new new" "a refused restore"
}

check_restore_of_chosen_parts() {
  restore --yes "$DATABASE_ONLY"
  expect_markers "old new new new" "restoring a backup of the database alone"
  set_markers new
  restore --yes --only project-files "$FULL"
  expect_markers "new old new new" "restoring only the project files"
  set_markers new
  restore --yes --skip database,project-files,git-conflicts "$FULL"
  expect_markers "new new new old" "restoring all but the data"
  set_markers new
  add_what_a_restore_must_remove
}

# A long restore, during which web becomes unhealthy, still has to start everything again.
make_web_unhealthy() {
  docker compose stop api
  for _ in $(seq 40); do
    if [ "$(docker compose ps --format '{{.Health}}' web)" = unhealthy ]; then return 0; fi
    sleep 5
  done
  die "web stayed healthy without the api, so this no longer checks a long restore"
}

check_full_restore() {
  local left owner
  make_web_unhealthy
  restore --yes "$FULL"
  wait_until_healthy
  expect_markers "old old old old" "restoring everything"
  [ -z "$(sql "SELECT to_regclass('backup_check_new')")" ] || die "a table made after the backup survived"
  left="$(in_worker 'ls -d /data/storage/.new /data/git/conflicts/new 2>/dev/null || true')"
  [ -z "$left" ] || die "files made after the backup survived: $left"
  owner="$(in_worker 'stat -c %u /data/storage/check/.marker')"
  [ "$owner" = 1000 ] || die "the restored files belong to user $owner"
}

# A second folder without docker/.env stands for the new server. The images are built already, and the PDF
# engine takes too long to build here, so its script only leaves a mark.
create_new_server_folder() {
  local source="$1" folder="$2"
  mkdir -p "$folder/git-ca" "$folder/pdf-extensions"
  cp -r "$source"/{docker-compose.prod.yml,Caddyfile,generate-secrets.sh,backup.sh,restore.sh,lib} "$folder/"
  printf '#!/usr/bin/env bash\ntouch "%s/engine-built"\n' "$folder" > "$folder/build-pdf-engine.sh"
  chmod +x "$folder/build-pdf-engine.sh"
}

check_new_server() {
  local old_stack="$STACK"
  STACK="$WORK/new-server"
  create_new_server_folder "$old_stack" "$STACK"
  export COMPOSE_FILE="${COMPOSE_FILE/"$old_stack"/"$STACK"}"

  expect_refusal "not a new server" restore --yes --new-server "$FULL"
  docker compose --project-directory "$old_stack" down --volumes >/dev/null 2>&1

  expect_refusal "Add --new-server"    restore --yes "$FULL"
  expect_refusal "has no env"          restore --yes --new-server "$WORK/admin-only"
  expect_refusal "nothing was changed" restore "$FULL"
  grep -q "NO PRODUCTION INSTALLATION HERE YET" "$OUTPUT" || die "the setup was not announced: $(cat "$OUTPUT")"
  grep -q "https://$(sed -n 's/^ADC_DOMAIN=//p' "$FULL/env")" "$OUTPUT" || die "the setup did not name the address"
  [ ! -e "$STACK/.env" ] && [ ! -e "$STACK/engine-built" ] || die "a refused setup changed the new server"

  restore --yes --new-server "$FULL"
  wait_until_healthy
  expect_markers "old old old old" "restoring on a new server"
  [ -e "$STACK/engine-built" ] || die "the PDF engine was not built on the new server"
  [ -z "$(find "$STACK/.env" -perm /077)" ] || die "other users of the new server can read docker/.env"
  expect_refusal "has an installation" restore --yes --new-server "$FULL"
}

main
