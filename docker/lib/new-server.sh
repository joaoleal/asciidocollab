# shellcheck shell=bash
#
# Sets up the installation of a backup on a server that has none. Sourced by restore.sh, which asks first.

# The user the containers run as, who has to be able to read their certificates' keys.
CONTAINER_UID=1000

is_new_server() { [ ! -f "$DOCKER_DIR/.env" ] || setup_is_unfinished; }

setup_is_unfinished() { [ -f "$UNFINISHED_SETUP" ]; }

checksum_of_settings() { sha256sum < "$BACKUP/env"; }

setting_in_backup() { sed -n "s/^$1=//p" "$BACKUP/env"; }

# Without docker/.env, but with volumes or containers, this is an installation that lost its settings,
# unless they are from a setup that did not finish. That one can only go on with the settings it began with,
# because its database already has their password.
refuse_if_installation_exists() {
  local project label left
  if setup_is_unfinished; then
    [ "$(cat "$UNFINISHED_SETUP")" = "$(checksum_of_settings)" ] \
      || die "the setup that did not finish here used a backup with other settings. Run this again with that backup."
    return 0
  fi
  project="$(compose config --no-interpolate | sed -n 's/^name: //p')"
  label="label=com.docker.compose.project=$project"
  left="$(docker volume ls -q --filter "$label"; docker ps -aq --filter "$label")"
  [ -z "$left" ] || die "docker/.env is missing, but Docker still has containers or volumes of the installation '$project'.
       So this is not a new server, and nothing was changed. Put its docker/.env back and run this again."
}

check_backup_for_new_server() {
  [ -z "$ONLY$SKIP" ] || usage_error "--only and --skip need an existing installation, and there is no finished one here"
  local part
  for part in env database project-files; do
    backup_holds "$part" || die "there is no installation here, and the backup has no $part, which a new server needs."
  done
}

parts_missing_in_backup() {
  local part missing=()
  for part in git-conflicts admin-files; do
    backup_holds "$part" || missing+=("$part")
  done
  echo "${missing[*]}"
}

explain_new_server() {
  local why="docker/.env is missing" missing
  if setup_is_unfinished; then why="an earlier setup did not finish, and this goes on with it"; fi
  missing="$(parts_missing_in_backup)"
  cat <<TEXT
THERE IS NO PRODUCTION INSTALLATION HERE YET ($why), so one will be SET UP from the backup in
  $BACKUP
This is not for development: scripts/dev.sh starts a development stack, which has its own database.

These steps will run:
  1. Create docker/.env from the backup, with all its passwords and keys$(is_chosen admin-files && echo ",
     and put your CA certificates and PDF extensions in docker/git-ca/ and docker/pdf-extensions/")
  2. Create the internal certificates in docker/pki/$([ "$(id -u)" = "$CONTAINER_UID" ] || echo ",
     and give their keys to user $CONTAINER_UID, whom the containers run as")
  3. $(images_step)
  4. Restore: ${CHOSEN[*]}${missing:+
     The backup was made without: $missing}
  5. Start the installation, which then answers at https://$(setting_in_backup ADC_DOMAIN)

It uses the same address and email account as the installation in the backup. If that one still runs, stop
it before you go on. To change the address, afterwards run ./docker/generate-secrets.sh --domain <address>
and docker compose -f docker/docker-compose.prod.yml up -d.

TEXT
}

# A release names published images; in a checkout of the code the compose file builds them.
images_step() {
  if builds_images; then
    echo "Build the Docker images here. This takes about half an hour the first time, most of it for the"
    echo "     PDF engine in the web image."
  else
    echo "Download the Docker images."
  fi
}

# Not `grep -q`, which stops reading at the first match: the pipe then fails under `pipefail`.
builds_images() { compose config --no-interpolate | grep '^    build:' > /dev/null; }

set_up_new_server() {
  create_settings
  get_images
  create_containers
}

get_images() {
  if builds_images; then
    say "building the images"
    compose build
  fi
  say "downloading the images that are not here yet"
  compose pull --policy missing --ignore-buildable
}

# An unfinished setup keeps its docker/.env, to which generate-secrets.sh may have added settings.
create_settings() {
  say "creating docker/.env and docker/pki/"
  if [ ! -f "$DOCKER_DIR/.env" ]; then
    checksum_of_settings > "$UNFINISHED_SETUP"
    (umask 077 && cp "$BACKUP/env" "$DOCKER_DIR/.env.partial")
    mv "$DOCKER_DIR/.env.partial" "$DOCKER_DIR/.env"
  fi
  if is_chosen admin-files; then restore_part admin-files "$BACKUP/${FILE_OF[admin-files]}"; fi
  "$DOCKER_DIR/generate-secrets.sh"
}

# Starts nothing but the database: until the data is there, a visitor could register as the administrator.
create_containers() {
  compose up -d --no-build --wait postgres
  give_keys_to_containers
  compose up --no-start --no-build
}

give_keys_to_containers() {
  [ "$(id -u)" != "$CONTAINER_UID" ] || return 0
  say "giving the certificate keys to user $CONTAINER_UID"
  docker run --rm --network none -v "$DOCKER_DIR/pki:/pki" --entrypoint chown "$(postgres_image)" \
    "$CONTAINER_UID" /pki/api.key /pki/collab.key /pki/git-worker.key
}
