#!/usr/bin/env bash
# Job — production images: build all of them, then start the stack they form.
#
# docker/Dockerfile builds the runtime images the production stack ships from a context that is the
# whole repository, so almost any source change can break it, while nothing else in CI or the local gate
# compiles it. Without this job a broken image or compose file surfaces at deploy time.
#
# SCOPE, so a pass is not over-read: this proves that every image builds and that every service of
# docker-compose.prod.yml starts and passes its health check with generated secrets, and that a caller
# cannot choose the client address the api or mcp sees, while both see the one Caddy worked out, web's server
# rendering included; that the edge neither routes the internal agent interface nor logs a token; and that a
# backup of the stack restores it. It sends no other user requests; the e2e job covers behaviour, against the dev build rather than these images.
#
# The images are built with buildx rather than by compose, so CI can pass its layer cache.
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; RESET='\033[0m'
step() { echo -e "${CYAN}[ci-docker]${RESET} $*"; }
ok()   { echo -e "${GREEN}[ci-docker]${RESET} $*"; }
die()  { echo -e "${RED}[ci-docker]${RESET} $*" >&2; exit 1; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

command -v docker &>/dev/null || die "docker is required."
docker buildx version &>/dev/null || die "docker buildx is required (Docker 23+ ships it; otherwise: docker buildx install)."

# Every runtime target in docker/Dockerfile's stage graph. Keep in step with it: a target added there
# and not here would go unbuilt and untested.
TARGETS=(migrate api collab git-worker mcp web)

# CI passes --cache-from/--cache-to type=gha to share layers between runs; locally the daemon's own
# build cache already does that, so the caller supplies whatever it needs and this script adds none.
CACHE_ARGS=("$@")

# Throwaway names: the images a real deployment on this machine uses are left alone.
IMAGE_PREFIX=asciidocollab-image-check

for target in "${TARGETS[@]}"; do
  step "Building target: $target"
  docker buildx build \
    --file docker/Dockerfile \
    --target "$target" \
    --tag "$IMAGE_PREFIX/$target" \
    --load \
    "${CACHE_ARGS[@]}" \
    .
done

# ─── Start the stack ──────────────────────────────────────────────────────────
# An image that builds can still be unable to start: a required setting missing from the compose file, a
# dependency that differs from the lockfile, a module the image does not contain. So the production
# compose file is started with freshly generated secrets, under its own project name and without
# published ports, and every service has to become healthy.
WORK="$(mktemp -d)"
OVERRIDE="$WORK/override.yml"
compose() { docker compose -p "$IMAGE_PREFIX" -f "$WORK/docker/docker-compose.prod.yml" -f "$OVERRIDE" "$@"; }
cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  for target in "${TARGETS[@]}"; do docker image rm "$IMAGE_PREFIX/$target" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
trap cleanup EXIT

step "Starting the production stack …"
mkdir -p "$WORK/docker/pdf-extensions"
mkdir -p "$WORK/docker/git-ca"
cp docker/docker-compose.prod.yml docker/Caddyfile docker/{generate-secrets,backup,restore}.sh "$WORK/docker/"
bash "$WORK/docker/generate-secrets.sh" --domain stack-check.internal >/dev/null
# The containers read the keys as uid 1000, which need not be the user running this. Throwaway keys.
chmod 644 "$WORK"/docker/pki/*.key
{
  echo "services:"
  for target in "${TARGETS[@]}"; do echo "  $target: {image: $IMAGE_PREFIX/$target}"; done
  echo "  caddy: {ports: !reset []}"
} > "$OVERRIDE"

if ! compose up -d --no-build --wait --wait-timeout 240; then
  compose ps -a
  compose logs --tail 40
  die "The production stack did not become healthy."
fi
compose ps

# A service that could read the CA key could mint a certificate for any other one, and one that could
# read another's key could pass for it.
step "Checking which keys each service can read …"
for service in api collab git-worker; do
  expected="$(printf '%s\n' ca.crt "$service.crt" "$service.key" | sort)"
  mounted="$(compose exec -T "$service" ls /run/pki | tr -d '\r' | sort)"
  [ "$mounted" = "$expected" ] || die "$service can read these files in /run/pki: $(echo "$mounted" | tr '\n' ' ')"
done

# The MCP server has no internal channel, so it is given no key at all.
if compose exec -T mcp ls /run/pki >/dev/null 2>&1; then die "mcp can read /run/pki; it needs no key."; fi

# The MCP server is only reachable through the edge route, and asks an unauthenticated caller for a Bearer
# token, naming its protected resource metadata, which the api serves.
step "Checking the MCP route and its discovery …"
# Busybox wget prints no headers of an error answer, so the web container's node asks, through Caddy.
challenge="$(compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 web node -e "
  fetch('https://stack-check.internal/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    .then((r) => console.log(r.status, r.headers.get('www-authenticate')), (e) => console.log('failed', e.message))
" 2>/dev/null | tr -d '\r' || true)"
grep -q '^401 Bearer .*resource_metadata="https://stack-check.internal/.well-known/oauth-protected-resource/mcp"' \
  <<<"$challenge" || die "/mcp did not answer with the MCP server's Bearer challenge: $challenge"
metadata="$(compose exec -T caddy wget -qO- --no-check-certificate \
  "https://stack-check.internal/.well-known/oauth-protected-resource/mcp" 2>&1 || true)"
grep -q '"resource":"https://stack-check.internal/mcp"' <<<"$metadata" || die "The MCP protected resource metadata is missing: $metadata"

# The agent interface and the token exchange answer the MCP server alone, so the edge routes neither: a caller
# outside gets the web app's 404 page and the api never hears of the request. There is no device page and no
# introspection endpoint; the last is under /oauth, so its 404 is the api's.
step "Checking that the agent interface is not reachable from outside …"
edge_answers="$(compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 web node -e "
  const ask = async (method, path) => {
    const answer = await fetch('https://stack-check.internal' + path, { method, redirect: 'manual' });
    const page = (answer.headers.get('content-type') ?? '').startsWith('text/html') ? 'page' : 'data';
    return method + ' ' + path + ' ' + answer.status + ' ' + page;
  };
  (async () => {
    console.log(await ask('GET', '/agent/v1/me?not-routed-check'));
    console.log(await ask('POST', '/internal/agent/exchange?not-routed-check'));
    console.log(await ask('GET', '/device?not-routed-check'));
    console.log(await ask('POST', '/oauth/introspect'));
  })().catch((error) => console.log('failed', error.message));
" 2>/dev/null | tr -d '\r' || true)"
[ "$edge_answers" = "GET /agent/v1/me?not-routed-check 404 page
POST /internal/agent/exchange?not-routed-check 404 page
GET /device?not-routed-check 404 page
POST /oauth/introspect 404 data" ] || die "The edge answered the internal or removed addresses with: $edge_answers"
api_log="$(compose logs --no-log-prefix api)"
if grep -q "not-routed-check" <<<"$api_log"; then die "The edge passed a request for an internal address to the api."; fi

# An assistant's token travels in the Authorization header of every request, so no log may hold that header.
step "Checking that no service logs an access token …"
compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 web node -e "
  fetch('https://stack-check.internal/mcp?token-log-check', { method: 'POST', body: '{}',
    headers: { authorization: 'Bearer logged-token-marker', 'content-type': 'application/json' } }).then(() => {}, () => {});
" >/dev/null 2>&1 || true
sleep 1
grep -q "token-log-check" <<<"$(compose logs --no-log-prefix caddy)" || die "The request for the token log check never reached the edge."
if grep -q "logged-token-marker" <<<"$(compose logs --no-log-prefix)"; then die "A service logged the access token of a request."; fi

# Rate limits and the audit log use the client address, so nobody may choose it: not even a caller with a
# private address, which is what every client on the same network has.
step "Checking that a caller cannot name its own address …"
spoofed="203.0.113.77"
compose exec -T caddy wget -qO- --no-check-certificate --header "X-Forwarded-For: $spoofed" \
  "https://stack-check.internal/auth/me?forwarded-check" >/dev/null 2>&1 || true
api_log="$(compose logs --no-log-prefix api)"
grep -q "forwarded-check" <<<"$api_log" || die "The request for the address check never reached the api."
if grep -q "$spoofed" <<<"$api_log"; then die "The api believed the X-Forwarded-For a caller sent."; fi

# The api trusts forwarded headers from Caddy's fixed address alone: a request through the edge is known by
# its client's address, and a neighbour on the network that calls the api directly by its own, whatever it
# forwards. The MCP server is such a neighbour, and a client of it.
step "Checking that the api sees the client through the edge, and a direct caller as itself …"
mcp_address="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q mcp)")"
[ -n "$mcp_address" ] || die "Could not read the mcp container's address."
compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 mcp node -e "
  fetch('https://stack-check.internal/auth/me?edge-address-check').then(() => {}, () => {});
  fetch('http://api:4000/auth/me?direct-address-check', { headers: { 'x-forwarded-for': '$spoofed' } }).then(() => {}, () => {});
" >/dev/null 2>&1 || true
sleep 1
api_log="$(compose logs --no-log-prefix api)"
for check in edge-address-check direct-address-check; do
  line="$(grep "incoming request" <<<"$api_log" | grep "$check" | head -1 || true)"
  [ -n "$line" ] || die "The request for the $check never reached the api."
  grep -q "\"remoteAddress\":\"$mcp_address\"" <<<"$line" \
    || die "The api did not see the caller's own address ($mcp_address) for the $check: $line"
done

# Web's server rendering calls the api directly, so it passes on the client address Caddy wrote for the page
# request; otherwise every visitor would share web's address and its per-address limits. The api believes it
# from web's fixed address, and what web passes on is Caddy's, never what the browser sent.
step "Checking that the api sees, through web's server rendering, the client Caddy saw …"
web_address="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q web)")"
trusted="$(compose exec -T api printenv ASCIIDOCOLLAB_API_TRUST_PROXY 2>/dev/null | tr -d '\r' || true)"
grep -qE "(^|,)$web_address(,|$)" <<<"$trusted" \
  || die "The api does not trust web's address ($web_address) for forwarded headers: $trusted"
compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 mcp node -e "
  fetch('https://stack-check.internal/email-confirm?token=web-forwarded-check', { headers: { 'x-forwarded-for': '$spoofed' } })
    .then(() => {}, () => {});
" >/dev/null 2>&1 || true
sleep 1
# The api blanks the token in the logged address, so the request is found by its path; this fresh stack
# makes no other email confirmation. The token must never reach the log.
api_log="$(compose logs --no-log-prefix api)"
! grep -q "web-forwarded-check" <<<"$api_log" || die "The api logged an email-confirmation token in clear."
line="$(grep "incoming request" <<<"$api_log" | grep '"url":"/auth/email/confirm?token=' | head -1 || true)"
[ -n "$line" ] || die "The email-confirmation page never called the api."
grep -q "\"remoteAddress\":\"$mcp_address\"" <<<"$line" \
  || die "The api did not see the visitor's address ($mcp_address) through web's server rendering: $line"

# The MCP server counts failed authentications per client address, and believes X-Forwarded-For from Caddy's
# fixed address alone: a neighbour calling it directly is counted under its own address whatever it forwards,
# and a client through the edge under the address Caddy worked out.
step "Checking that mcp believes the forwarded address from Caddy alone …"
mcp_statuses="$(compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 web node -e "
  const refused = { authorization: 'Bearer wrong', 'content-type': 'application/json' };
  (async () => {
    let direct = 0;
    for (let i = 1; i <= 40; i += 1) {
      const answer = await fetch('http://mcp:4005/mcp', { method: 'POST', headers: { ...refused, 'x-forwarded-for': '203.0.113.' + i }, body: '{}' });
      direct = answer.status;
    }
    const edge = await fetch('https://stack-check.internal/mcp', { method: 'POST', headers: refused, body: '{}' });
    console.log(direct, edge.status);
  })().catch((error) => console.log('failed', error.message));
" 2>/dev/null | tr -d '\r' || true)"
[ "$mcp_statuses" = "429 429" ] \
  || die "mcp believed an X-Forwarded-For from a caller other than Caddy, or not Caddy's (direct, edge): $mcp_statuses"

# The backup and restore scripts run against this stack: what was there at the backup comes back, and what
# came after it is gone, also a table a newer version would have added.
step "Checking that a backup restores the stack …"
sql() { compose exec -T postgres psql -U asciidocollab -d asciidocollab -v ON_ERROR_STOP=1 -qAt -c "$1"; }
files() { compose exec -T git-worker sh -c "$1"; }
export COMPOSE_PROJECT_NAME="$IMAGE_PREFIX" COMPOSE_FILE="$WORK/docker/docker-compose.prod.yml:$OVERRIDE"
sql "INSERT INTO \"SystemSetting\" (key, value, \"updatedAt\") VALUES ('backup-check', 'kept', now())"
files 'mkdir -p /data/storage/backup-check /data/git/conflicts/backup-check
  echo kept > /data/storage/backup-check/.file; echo kept > /data/git/conflicts/backup-check/file'
echo kept > "$WORK/docker/git-ca/check.pem"; echo kept > "$WORK/docker/pdf-extensions/check.rb"
bash "$WORK/docker/backup.sh" "$WORK/backups"
backup="$(echo "$WORK"/backups/*)"
[ "$(LC_ALL=C ls "$backup" | tr '\n' ' ')" = "SHA256SUMS admin-files.tar.gz database.dump env git-conflicts.tar.gz project-files.tar.gz " ] \
  || die "The backup holds: $(ls "$backup")"
[ -z "$(find "$backup" -perm /077)" ] || die "Other users of the host can read the backup."
listing="$(compose exec -T postgres pg_restore -l < "$backup/database.dump")"
grep -q "Compression: zstd" <<<"$listing" \
  || die "The database backup is not compressed."
[ "$(compose ps -q --status running api collab git-worker | wc -l)" = 3 ] || die "The backup left a service stopped."

sql "UPDATE \"SystemSetting\" SET value = 'later' WHERE key = 'backup-check'; CREATE TABLE backup_check_later (id int)"
files 'echo later > /data/storage/backup-check/.file; echo later > /data/storage/.later; rm -r /data/git/conflicts/backup-check'
rm "$WORK/docker/git-ca/check.pem"; echo later > "$WORK/docker/pdf-extensions/check.rb"

# Refused before anything changes: a damaged backup, and one whose Git tokens this installation cannot read.
cp -r "$backup" "$WORK/damaged" && echo x >> "$WORK/damaged/project-files.tar.gz"
if bash "$WORK/docker/restore.sh" --yes "$WORK/damaged" 2>/dev/null; then die "A damaged backup was restored."; fi
cp -r "$backup" "$WORK/other-key"
sed -i 's/^ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY=.*/ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY=other/' "$WORK/other-key/env"
(cd "$WORK/other-key" && sha256sum -- [!S]* > SHA256SUMS)
if bash "$WORK/docker/restore.sh" --yes "$WORK/other-key" 2>/dev/null; then die "A backup with another key was restored."; fi
if echo no | bash "$WORK/docker/restore.sh" "$backup" >/dev/null 2>&1; then die "A restore went on without consent."; fi
[ "$(sql "SELECT value FROM \"SystemSetting\" WHERE key = 'backup-check'")" = later ] || die "A refused restore changed the database."

# A backup of chosen parts holds those alone, stops nothing when it has no files, and restores only itself.
started="$(docker inspect -f '{{.State.StartedAt}}' "$(compose ps -q api)")"
bash "$WORK/docker/backup.sh" --only database,env "$WORK/some"
[ "$(cd "$WORK"/some/* && LC_ALL=C ls | tr '\n' ' ')" = "SHA256SUMS database.dump env " ] || die "--only backed up: $(ls "$WORK"/some/*)"
[ "$(docker inspect -f '{{.State.StartedAt}}' "$(compose ps -q api)")" = "$started" ] || die "A backup without files stopped the api."
bash "$WORK/docker/backup.sh" --skip database,project-files,git-conflicts,env "$WORK/skipped"
[ "$(cd "$WORK"/skipped/* && LC_ALL=C ls | tr '\n' ' ')" = "SHA256SUMS admin-files.tar.gz " ] || die "--skip backed up: $(ls "$WORK"/skipped/*)"
for wrong in "--only everything" "--only database --skip env" "--only"; do
  # shellcheck disable=SC2086 # Each is a list of arguments.
  if bash "$WORK/docker/backup.sh" $wrong 2>/dev/null; then die "backup.sh accepted: $wrong"; fi
done
sql "UPDATE \"SystemSetting\" SET value = 'later still' WHERE key = 'backup-check'"
bash "$WORK/docker/restore.sh" --yes "$WORK"/some/*
[ "$(sql "SELECT value FROM \"SystemSetting\" WHERE key = 'backup-check'")" = later ] || die "The database alone was not restored."
[ "$(files 'cat /data/storage/backup-check/.file')" = later ] || die "Restoring the database alone changed the project files."
# A full backup, of which only the project files are restored; then one that lacks what is asked for.
bash "$WORK/docker/restore.sh" --yes --only project-files "$backup"
[ "$(files 'cat /data/storage/backup-check/.file; ls /data/git/conflicts' | tr '\n' ' ')" = "kept " ] \
  || die "The project files alone were not restored."
[ "$(sql "SELECT value FROM \"SystemSetting\" WHERE key = 'backup-check'")" = later ] || die "Restoring the files alone changed the database."
[ "$(cat "$WORK/docker/pdf-extensions/check.rb")" = later ] || die "Restoring the files alone changed the PDF extensions."
files 'echo later > /data/storage/backup-check/.file'
bash "$WORK/docker/restore.sh" --yes --skip database,project-files,git-conflicts "$backup"
[ "$(cat "$WORK/docker/pdf-extensions/check.rb")$(files 'cat /data/storage/backup-check/.file')" = keptlater ] \
  || die "Skipping parts did not restore the PDF extensions alone."
for wrong in "--only project-files" "--only env" "--only everything" "--only database --skip admin-files" "--skip database"; do
  # shellcheck disable=SC2086 # Each is a list of arguments.
  if bash "$WORK/docker/restore.sh" --yes $wrong "$WORK"/some/* 2>/dev/null; then die "restore.sh accepted: $wrong"; fi
done

bash "$WORK/docker/restore.sh" --yes "$backup"
compose up -d --no-build --wait --wait-timeout 240 || die "The restored stack did not become healthy."
[ "$(sql "SELECT value FROM \"SystemSetting\" WHERE key = 'backup-check'")" = kept ] || die "The database was not restored."
[ -z "$(sql "SELECT to_regclass('backup_check_later')")" ] || die "A table made after the backup survived the restore."
restored="$(files 'cat /data/storage/backup-check/.file /data/git/conflicts/backup-check/file; ls -A /data/storage | grep -c later; stat -c %u /data/storage/backup-check/.file' | tr '\n' ' ')"
[ "$restored" = "kept kept 0 1000 " ] || die "The files were not restored: $restored"
[ "$(cat "$WORK/docker/git-ca/check.pem" "$WORK/docker/pdf-extensions/check.rb" | tr '\n' ' ')" = "kept kept " ] \
  || die "The CA certificates or PDF extensions were not restored."

ok "All production images built (${TARGETS[*]}) and the stack they form is healthy and restores from a backup."
