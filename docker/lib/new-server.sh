# shellcheck shell=bash
#
# Sets up the installation of a backup on a server that has none. Sourced by restore.sh, which asks first.

# The user the containers run as, who has to be able to read their certificates' keys.
CONTAINER_UID=1000

is_new_server() { [ ! -f "$DOCKER_DIR/.env" ]; }

setting_in_backup() { sed -n "s/^$1=//p" "$BACKUP/env"; }

# Without docker/.env, but with volumes or containers, this is an installation that lost its settings.
refuse_if_installation_exists() {
  local project label left
  project="$(compose config --no-interpolate | sed -n 's/^name: //p')"
  label="label=com.docker.compose.project=$project"
  left="$(docker volume ls -q --filter "$label"; docker ps -aq --filter "$label")"
  [ -z "$left" ] || die "docker/.env is missing, but Docker still has containers or volumes of the installation '$project'.
       So this is not a new server, and nothing was changed. Put its docker/.env back and run this again."
}

check_backup_for_new_server() {
  [ -z "$ONLY$SKIP" ] || usage_error "--only and --skip need an existing installation, and docker/.env is missing here"
  backup_holds env || die "docker/.env is missing here, and the backup has no env to set up a new server from."
  is_chosen database || die "docker/.env is missing here, and the backup has no database to set up a new server from."
}

explain_new_server() {
  cat <<TEXT
THERE IS NO PRODUCTION INSTALLATION HERE YET (docker/.env is missing), so one will be SET UP from the backup in
  $BACKUP
This is not for development: scripts/dev.sh starts a development stack, which has its own database.

These steps will run:
  1. Build the Docker images here, because no ready-made ones are published yet. The web image contains the
     PDF engine, which takes 15-25 minutes to build the first time.
  2. Create docker/.env from the backup, with all its passwords and keys$(is_chosen admin-files && echo ",
     and put your CA certificates and PDF extensions in docker/git-ca/ and docker/pdf-extensions/")
  3. Create the internal certificates in docker/pki/$([ "$(id -u)" = "$CONTAINER_UID" ] || echo ",
     and give their keys to user $CONTAINER_UID, whom the containers run as")
  4. Restore: ${CHOSEN[*]}
  5. Start the installation, which then answers at https://$(setting_in_backup ADC_DOMAIN)

It uses the same address and email account as the installation in the backup. If that one still runs, stop
it before you go on. To change the address, afterwards run ./docker/generate-secrets.sh --domain <address>
and docker compose -f docker/docker-compose.prod.yml up -d.

TEXT
}

set_up_new_server() {
  build_images
  create_settings
  create_containers
}

# docker/Dockerfile copies the PDF engine from the checkout into the web image, so it is built first.
build_images() {
  say "building the images"
  "$DOCKER_DIR/build-pdf-engine.sh"
  compose --env-file "$BACKUP/env" build
}

create_settings() {
  say "creating docker/.env and docker/pki/"
  (umask 077 && cp "$BACKUP/env" "$DOCKER_DIR/.env")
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
