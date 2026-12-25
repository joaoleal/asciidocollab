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
  check_failed_backup
  check_interrupted_backup
  set_markers new
  add_what_a_restore_must_remove
  check_refusals
  check_one_at_a_time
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

# Runs a command with a Docker that does something else for some of its commands.
#   $1  the arguments of those commands, as a shell pattern
#   $2  what it does then
with_docker_that() {
  local pattern="$1" action="$2"; shift 2
  mkdir -p "$WORK/bin"
  cat > "$WORK/bin/docker" <<STUB
#!/bin/sh
case "\$*" in $pattern) $action ;; esac
exec "$(command -v docker)" "\$@"
STUB
  chmod +x "$WORK/bin/docker"
  PATH="$WORK/bin:$PATH" "$@"
}

# As when the host is out of memory.
without_docker_run() { with_docker_that 'run\ *' 'echo "no new containers" >&2; exit 125' "$@"; }

# Interrupts a backup twice, as an impatient Ctrl-C does, once it says something. Copying takes until then.
# TERM stands for Ctrl-C, whose signal a script's background commands ignore.
interrupt_backup_at() {
  local pid
  : > "$OUTPUT"
  with_docker_that 'run\ *' 'sleep 60; exit 1' setsid bash "$STACK/backup.sh" "$WORK/interrupted" > "$OUTPUT" 2>&1 &
  for _ in $(seq 100); do
    if grep -q "$1" "$OUTPUT"; then break; fi
    sleep 0.2
  done
  grep -q "$1" "$OUTPUT" || die "the backup never said '$1': $(cat "$OUTPUT")"
  sleep 0.5
  pid="$(pgrep -of "^bash $STACK/backup.sh $WORK/interrupted")"
  kill -TERM -- "-$pid"
  sleep 0.3
  kill -TERM -- "-$pid" 2>/dev/null || true
  if wait $!; then die "the interrupted backup succeeded"; fi
  sleep 3
  expect_writers_running "a backup interrupted at '$1'"
  [ -z "$(ls -A "$WORK/interrupted")" ] || die "an interrupted backup left files behind"
}

expect_writers_running() {
  [ "$(docker compose ps -q --status running api collab git-worker | wc -l)" = 3 ] || die "$1 left a service stopped"
}

started_at() { docker inspect -f '{{.State.StartedAt}}' "$(docker compose ps -q api)"; }

# ─── Checks ───────────────────────────────────────────────────────────────────
check_full_backup() {
  local listing
  docker compose rm -f migrate   # as `docker container prune` does
  backup_as "$FULL"
  expect_files "$FULL" "SHA256SUMS admin-files.tar.gz database.dump env git-conflicts.tar.gz project-files.tar.gz"
  [ -z "$(find "$FULL" -perm /077)" ] || die "other users of the host can read the backup"
  listing="$(docker compose exec -T postgres pg_restore -l < "$FULL/database.dump")"
  grep -q "Compression: zstd" <<<"$listing" || die "the database backup is not compressed"
  expect_writers_running "the backup"
}

check_backup_of_chosen_parts() {
  local before
  before="$(started_at)"
  backup_as "$DATABASE_ONLY" --only "database, env"
  expect_files "$DATABASE_ONLY" "SHA256SUMS database.dump env"
  backup_as "$WORK/admin-only" --skip database,project-files,git-conflicts,env
  expect_files "$WORK/admin-only" "SHA256SUMS admin-files.tar.gz"
  [ "$(started_at)" = "$before" ] || die "a backup without files stopped the api"
}

check_failed_backup() {
  expect_refusal "no new containers" without_docker_run bash "$STACK/backup.sh" --only git-conflicts "$WORK/failed"
  [ -z "$(ls -A "$WORK/failed")" ] || die "a failed backup left files behind"
  expect_writers_running "a failed backup"
}

check_interrupted_backup() {
  interrupt_backup_at "stopping api"
  interrupt_backup_at "copying project-files"
  # The reader leaves after the first line, as a terminal does when its connection drops.
  { backup "$WORK/unread" 2>&1 || true; } | head -n 1
  expect_writers_running "a backup whose output nobody reads"
}

check_one_at_a_time() {
  expect_refusal "another backup or restore" flock "$STACK" bash "$STACK/backup.sh" "$WORK/second"
  expect_refusal "another backup or restore" flock "$STACK" bash "$STACK/restore.sh" --yes "$FULL"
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
  expect_refusal "names no part"     backup --skip " "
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

# First while the settings are made, then while the project files are restored, and then at the very end. By
# then all data is back, so this is an installation, whose next restore has to start every service.
check_setup_that_fails() {
  local other_settings="$WORK/other-settings"
  mv "$STACK/generate-secrets.sh" "$STACK/generate-secrets.real"
  printf '#!/bin/sh\nexit 1\n' > "$STACK/generate-secrets.sh"
  chmod +x "$STACK/generate-secrets.sh"
  expect_refusal "goes on with the setup" restore --yes --new-server "$FULL"
  mv "$STACK/generate-secrets.real" "$STACK/generate-secrets.sh"

  expect_refusal "no new containers" without_docker_run bash "$STACK/restore.sh" --yes --new-server "$FULL"
  [ -z "$(docker compose ps -q --status running api web caddy)" ] || die "an unfinished setup can be reached"

  expect_refusal "not finished setting up" backup "$WORK/unfinished"
  cp -r "$FULL" "$other_settings"
  echo "# other" >> "$other_settings/env"
  (cd "$other_settings" && sha256sum -- [!S]* > SHA256SUMS)
  expect_refusal "other settings" restore --yes --new-server "$other_settings"

  expect_refusal "everything is restored" with_docker_that 'compose\ *\ up\ -d' 'exit 1' \
    bash "$STACK/restore.sh" --yes --new-server "$FULL"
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
  expect_refusal "has no project-files" restore --yes --new-server "$DATABASE_ONLY"
  expect_refusal "nothing was changed" restore "$FULL"
  grep -q "NO PRODUCTION INSTALLATION HERE YET" "$OUTPUT" || die "the setup was not announced: $(cat "$OUTPUT")"
  grep -q "https://$(sed -n 's/^ADC_DOMAIN=//p' "$FULL/env")" "$OUTPUT" || die "the setup did not name the address"
  [ ! -e "$STACK/.env" ] && [ ! -e "$STACK/engine-built" ] || die "a refused setup changed the new server"

  check_setup_that_fails
  expect_refusal "has an installation" restore --yes --new-server "$FULL"
  restore --yes "$FULL"
  wait_until_healthy
  expect_markers "old old old old" "restoring on a new server"
  [ -e "$STACK/engine-built" ] || die "the PDF engine was not built on the new server"
  [ -z "$(find "$STACK/.env" -perm /077)" ] || die "other users of the new server can read docker/.env"

  echo "as after a setup finished by hand" > "$STACK/.setup-unfinished"
  expect_refusal "has an installation" restore --yes --new-server "$FULL"
  [ ! -e "$STACK/.setup-unfinished" ] || die "a running installation still counts as an unfinished setup"
}

main
