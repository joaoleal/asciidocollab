#!/usr/bin/env bash
set -euo pipefail

# ─── Colours ─────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; RESET='\033[0m'

info()    { echo -e "${CYAN}[dev]${RESET} $*"; }
success() { echo -e "${GREEN}[dev]${RESET} $*"; }
warn()    { echo -e "${YELLOW}[dev]${RESET} $*"; }
die()     { echo -e "${RED}[dev]${RESET} $*" >&2; exit 1; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Capture a sane terminal snapshot up front so cleanup can restore it after a
# TUI child (next dev) leaves it in raw / application cursor-key mode, and load
# the process-tree stop helper so cleanup leaves no orphaned next-server, etc.
source "$ROOT/scripts/lib/term.sh"
source "$ROOT/scripts/lib/proc.sh"
term_save

# ─── Requirements ─────────────────────────────────────────────────────────────
# What a machine needs before this script can bring the app up; it installs and builds the rest,
# including the PDF engine (built in Docker, so no Ruby is needed). The versions come from
# package.json: `engines.node` and the major of `packageManager`.
missing=()
for cmd in docker node pnpm git; do command -v "$cmd" &>/dev/null || missing+=("$cmd"); done
if (( ${#missing[@]} )); then
  die "Missing: ${missing[*]}. Install Docker (https://docs.docker.com/get-docker/), Node.js 24+ \
(https://nodejs.org), pnpm 11+ (\`corepack enable pnpm\` or https://pnpm.io/installation) and git, then re-run."
fi

read -r NODE_MIN PNPM_MIN < <(node -p '
  const p = require(process.argv[1]);
  `${p.engines.node.match(/\d+/)[0]} ${p.packageManager.match(/@(\d+)/)[1]}`' "$ROOT/package.json")
(( "$(node -p 'process.versions.node.split(".")[0]')" >= NODE_MIN )) \
  || die "Node.js $NODE_MIN+ is required; found $(node --version)."
(( "$(pnpm --version | cut -d. -f1)" >= PNPM_MIN )) \
  || die "pnpm $PNPM_MIN+ is required; found $(pnpm --version). Run: corepack enable pnpm"
docker compose version &>/dev/null \
  || die "Docker Compose v2 (\`docker compose\`) is required: install the Compose plugin."
docker buildx version &>/dev/null \
  || die "Docker's buildx plugin is required, to build the PDF engine: https://docs.docker.com/build/install-buildx/"
docker info &>/dev/null \
  || die "Docker is installed but its daemon is not reachable: start Docker, or give your user access to it."
command -v git-lfs &>/dev/null \
  || warn "git-lfs not found: git sync works, but repositories that use Git LFS will fail."

# node_modules, the builds and the PDF engine's build cache take about 10 GB on first run.
free_gb=$(( $(df -Pk "$ROOT" | awk 'NR == 2 { print $4 }') / 1024 / 1024 ))
(( free_gb >= 10 )) || warn "Only ${free_gb} GB free on the disk holding $ROOT; the first run needs about 10 GB."

# ─── Env file ─────────────────────────────────────────────────────────────────
# Created from .env.example on first run. Any secret it lacks is generated and kept for later runs:
# the git credential key in particular must outlive this run, or every saved token is lost.
ENV_FILE="$ROOT/.env.local"
[[ -f "$ENV_FILE" ]] && info "Using existing .env.local" || info "Creating .env.local from .env.example …"
generated_secrets="$(node "$ROOT/scripts/lib/dev-env.mjs" "$ROOT/.env.example" "$ENV_FILE")" \
  || die "Could not write $ENV_FILE."
for secret in $generated_secrets; do success "Generated $secret in .env.local."; done

# Source env file
set -a; source "$ENV_FILE"; set +a

# ─── Shared collaboration storage (CRITICAL) ──────────────────────────────────
# The API and the collaboration server BOTH read and write project files. The
# collab server owns persistence while a document is open (write-back on edit and
# room teardown); the API serves GET /content, downloads, and previews from the
# same files. If the two processes use different storage roots they silently
# diverge: collaborative edits never reach the REST source of truth, downloads and
# other clients see stale content, and REST writes overwrite collaborative edits
# (and vice-versa) — i.e. users see different things and clobber each other.
#
# Each server defaults `storagePath` to a CWD-relative "./storage". Because we
# start them from their own app directories below (apps/api, apps/collab), that
# default would resolve to two DIFFERENT directories. Pin a single ABSOLUTE root
# here so both processes share it regardless of CWD. (Respects an explicit
# override from .env.local if the operator set one.)
export ASCIIDOCOLLAB_STORAGE_PATH="${ASCIIDOCOLLAB_STORAGE_PATH:-$ROOT/.local/dev/storage}"
info "Shared file storage: $ASCIIDOCOLLAB_STORAGE_PATH"

# The git worker's conflict/undo store defaults to a CWD-relative path too, and it
# MUST be a sibling of the project working trees, never inside one: a pull or switch
# would stage it as project content, and an import would delete it.
export ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT="${ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT:-$ROOT/.local/dev/git-conflicts}"

# Local git remote (scripts/dev-git-remote.mjs) so git sync works without a provider
# account: http://127.0.0.1:4020/<name>.git, token below, `handbook.git` pre-seeded.
# The worker refuses loopback remotes by design (SSRF guard); the DEV-ONLY exemption
# reopens loopback for 127.0.0.1 alone, and the worker refuses to start with it in
# production. The provider defaults stay on the allowlist so real remotes still work.
export ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT="${ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT:-4020}"
export ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN="${ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN:-dev-git-token}"
export ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS="${ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS:-github.com,gitlab.com,bitbucket.org,127.0.0.1}"
export ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS="${ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS:-127.0.0.1}"

# The API answers the agent interface to nobody but the MCP server, which proves itself with this.
export ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET="${ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET:-dev-agent-internal-secret-not-for-production}"

# The folder an administrator drops PDF extensions into; pdf-extensions.spec.ts writes there. The
# production default (/data/pdf-extensions) is a bind mount. Looked at again every second, not every 30.
export ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_PATH="${ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_PATH:-$ROOT/.local/dev/pdf-extensions}"
export ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_SCAN_CACHE_TTL="${ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_SCAN_CACHE_TTL:-1000}"

# The browser connects to the collaboration WebSocket directly. Pin it so a
# .env.local generated before the collaboration feature existed still works.
export NEXT_PUBLIC_COLLAB_URL="${NEXT_PUBLIC_COLLAB_URL:-ws://localhost:${ASCIIDOCOLLAB_COLLAB_PORT:-4002}}"

# ─── Ports ────────────────────────────────────────────────────────────────────
# Each server binds a fixed port; one already taken would only surface as a crash halfway through
# startup. The database and mail ports count only when this stack's containers are not the ones
# holding them.
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
PORTS=(
  "web:3000"
  "API:${ASCIIDOCOLLAB_API_PORT:-4000}"
  "API internal:${ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT:-4001}"
  "collab:${ASCIIDOCOLLAB_COLLAB_PORT:-4002}"
  "collab edits:${ASCIIDOCOLLAB_COLLAB_INTERNAL_EDIT_PORT:-4003}"
  "git worker:${ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT:-4010}"
  "MCP server:${ASCIIDOCOLLAB_MCP_PORT:-4005}"
  "git remote:${ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT}"
)
if [[ -z "$(docker compose -f "$ROOT/docker/docker-compose.dev.yml" ps --quiet --status running)" ]]; then
  PORTS+=("PostgreSQL:5432" "Mailpit SMTP:1025" "Mailpit UI:8025")
fi
taken=()
for entry in "${PORTS[@]}"; do port_in_use "${entry##*:}" && taken+=("${entry%:*} (${entry##*:})"); done
(( ${#taken[@]} == 0 )) || die "Ports already in use: ${taken[*]}. Stop whatever holds them (another dev.sh?) and re-run."

# ─── Docker services ──────────────────────────────────────────────────────────
# --wait blocks until all services with healthchecks report healthy.
# For postgres this means the DB and the asciidocollab database both exist,
# because the official postgres image only accepts connections after its
# POSTGRES_DB initialisation script has run.
info "Starting infrastructure services (PostgreSQL + Mailpit) …"
docker compose -f "$ROOT/docker/docker-compose.dev.yml" up -d --wait
success "PostgreSQL is ready."

# ─── Dependencies ─────────────────────────────────────────────────────────────
info "Installing dependencies …"
pnpm install --frozen-lockfile

# ─── Build ────────────────────────────────────────────────────────────────────
# Deliberately NOT `pnpm build` (= `pnpm -r build`). That would include apps/web's
# `next build` — a full PRODUCTION build — whose output this script then throws
# away, because it starts `next dev` below and Next compiles on demand in dev.
#
# Worse than wasteful: `next build`'s static-generation stage spawns a jest-worker
# pool sized to the machine's core count (24 cores → "Collecting page data using 23
# workers"), and each child loads the whole app module graph. On a many-core box the
# pool has repeatedly grown unbounded here — 588 node processes / 21.7 GB observed —
# until the kernel OOM-killer fired and took desktop apps down with it.
#
# So: build every workspace project EXCEPT the web app, then run only the web app's
# `prebuild`. prebuild is still required — it generates assets `next dev` needs at
# runtime (the wasm engine copies, MathJax/pdf.js vendor assets, Hunspell
# dictionaries and the generated lezer parser). It is normally an implicit npm
# lifecycle hook of `build`, so skipping `build` means invoking it explicitly.
info "Building packages …"
pnpm -r --filter '!@asciidocollab/web' build

# ─── PDF engine ───────────────────────────────────────────────────────────────
# PDF export runs Asciidoctor-PDF compiled to WebAssembly. The engine is a build output, not a
# download: built by a stage of docker/Dockerfile when missing or when the files it is built from
# changed. The first build takes 15–25 minutes; later ones reuse Docker's build cache.
source "$ROOT/scripts/lib/wasm-engine.sh"
if wasm_engine_is_current; then
  info "PDF engine is up to date."
else
  info "Building the PDF engine in Docker (first build: 15–25 minutes) …"
  wasm_engine_build_in_docker || die "Building the PDF engine failed — see the output above."
  success "PDF engine built."
fi

info "Preparing web app assets …"
pnpm --filter @asciidocollab/web run prebuild

# ─── Database schema ──────────────────────────────────────────────────────────
# ASCIIDOCOLLAB_DATABASE_URL is already exported from the sourced env file.
# prisma.config.ts reads it and passes it as the datasource URL.
info "Applying database schema …"
(cd "$ROOT/packages/db" && pnpm exec prisma db push)

# `db push` only knows the Prisma DSL, which cannot express the partial unique
# index that limits each project to one active git operation. Apply that
# hand-written SQL here, as the e2e scripts do. Every statement is
# `IF NOT EXISTS`-guarded, so re-running is safe. `pg` is resolved from
# packages/infrastructure, which depends on it.
(cd "$ROOT/packages/infrastructure" && \
  ASCIIDOCOLLAB_RAW_SQL_FILE="src/persistence/git/git-operation-active-op-unique-index.sql" node -e '
    const fs = require("fs");
    const { Client } = require("pg");
    const statements = fs.readFileSync(process.env.ASCIIDOCOLLAB_RAW_SQL_FILE, "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    (async () => {
      const c = new Client({ connectionString: process.env.ASCIIDOCOLLAB_DATABASE_URL });
      await c.connect();
      try {
        for (const statement of statements) await c.query(statement);
      } finally {
        await c.end();
      }
    })().catch((e) => { console.error(e.message); process.exit(1); });
  ') || die "Applying the git single-flight index failed."
success "Database schema applied."

# ─── Process cleanup on exit ──────────────────────────────────────────────────
API_PID=""
COLLAB_PID=""
GIT_WORKER_PID=""
GIT_REMOTE_PID=""
MCP_PID=""
WEB_PID=""

_cleaned=0
cleanup() {
  # Guard against running twice (the INT trap fires, then the EXIT trap fires
  # again as the script unwinds).
  [[ "$_cleaned" == 1 ]] && return 0
  _cleaned=1
  trap '' INT TERM   # ignore further Ctrl-C while shutting down
  echo ""
  info "Shutting down …"
  # Stop each server and its children (stop_tree blocks until they exit, so the
  # terminal is free to restore and no next-server is left orphaned).
  stop_tree "$API_PID"
  stop_tree "$COLLAB_PID"
  stop_tree "$GIT_WORKER_PID"
  stop_tree "$GIT_REMOTE_PID"
  stop_tree "$MCP_PID"
  stop_tree "$WEB_PID"
  term_restore
  info "Stopped. Docker services are still running — stop them with: docker compose -f docker/docker-compose.dev.yml down"
}
trap cleanup EXIT INT TERM

# ─── Start services ───────────────────────────────────────────────────────────
API_PORT="${ASCIIDOCOLLAB_API_PORT:-4000}"
INTERNAL_PORT="${ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT:-4001}"

info "Starting API server …"
(cd "$ROOT/apps/api" && NODE_ENV=development node dist/index.js) &
API_PID=$!

# Wait for the API BEFORE starting the collab server. The collab server runs a
# startup storage-consistency check (and per-connection auth) against the API's
# internal port; starting it before the API is listening makes that check fail.
info "Waiting for the API (:$API_PORT public, :$INTERNAL_PORT internal) …"
until node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
  "http://localhost:${API_PORT}/health"; do
  kill -0 "$API_PID" 2>/dev/null || die "API exited before becoming ready — see output above."
  sleep 0.5
done
until (exec 3<>"/dev/tcp/127.0.0.1/${INTERNAL_PORT}") 2>/dev/null; do
  kill -0 "$API_PID" 2>/dev/null || die "API exited before its internal server came up — see output above."
  sleep 0.5
done
exec 3>&- 2>/dev/null || true
success "API is ready."

info "Starting collab server …"
(cd "$ROOT/apps/collab" && NODE_ENV=development node dist/index.js) &
COLLAB_PID=$!

# The git worker is the only process that runs git. It shares the storage root,
# database and credential key exported above, and listens on loopback (:4010) for
# the API's synchronous git calls.
info "Starting local git remote …"
node "$ROOT/scripts/dev-git-remote.mjs" &
GIT_REMOTE_PID=$!

info "Starting git worker …"
(cd "$ROOT/apps/git-worker" && NODE_ENV=development \
  ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL="${ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL:-http://127.0.0.1:${INTERNAL_PORT}}" \
  node dist/index.js) &
GIT_WORKER_PID=$!

# The MCP server is only a client of the agent interface, so it waits for nothing but the API. Its
# protected resource and every token name the public URL, which must be the API's frontend URL, not the
# port it listens on.
MCP_PORT="${ASCIIDOCOLLAB_MCP_PORT:-4005}"
info "Starting MCP server …"
(cd "$ROOT/apps/mcp" && NODE_ENV=development \
  ASCIIDOCOLLAB_MCP_PORT="$MCP_PORT" \
  ASCIIDOCOLLAB_MCP_PUBLIC_URL="${ASCIIDOCOLLAB_MCP_PUBLIC_URL:-${ASCIIDOCOLLAB_API_FRONTEND_URL:-http://localhost:3000}}" \
  ASCIIDOCOLLAB_MCP_AGENT_API_URL="${ASCIIDOCOLLAB_MCP_AGENT_API_URL:-http://localhost:${API_PORT}}" \
  node dist/index.js) &
MCP_PID=$!

# NEXT_DIST_DIR keeps the dev server's Turbopack cache out of `.next`, which every build path
# (pnpm gate, the e2e scripts, CI) fills with a PRODUCTION build. Sharing one directory let a build
# rewrite .next/server + .next/static under the live dev cache; the next page compile then
# re-transformed everything, spawning 200 postcss child processes and 12.5 GB before finishing. Set
# inline rather than exported, so only `next dev` sees it and every build still targets `.next`.
info "Starting web app …"
#
# It also stands in for the production edge: an assistant signs in at the web app's address, which
# forwards /mcp, /oauth and /.well-known/oauth-* (apps/web/next.config.js) to these two.
(cd "$ROOT/apps/web" && NEXT_DIST_DIR=.next-dev INTERNAL_API_URL="${INTERNAL_API_URL:-http://localhost:${API_PORT}}" \
  ASCIIDOCOLLAB_MCP_PORT="$MCP_PORT" pnpm dev) &
WEB_PID=$!

echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo -e "  ${GREEN}AsciiDoCollab is running${RESET}"
echo ""
echo -e "  Web app   →  ${CYAN}http://localhost:3000${RESET}"
echo -e "  API       →  ${CYAN}http://localhost:4000${RESET}"
echo -e "  Collab    →  ${CYAN}ws://localhost:${ASCIIDOCOLLAB_COLLAB_PORT:-4002}${RESET}"
echo -e "  MCP       →  ${CYAN}${ASCIIDOCOLLAB_MCP_PUBLIC_URL:-${ASCIIDOCOLLAB_API_FRONTEND_URL:-http://localhost:3000}}/mcp${RESET}  (connect assistants here)"
echo -e "  API docs  →  ${CYAN}http://localhost:4000/documentation${RESET}"
echo -e "  Email UI  →  ${CYAN}http://localhost:8025${RESET}  (captured emails)"
echo -e "  Git remote → ${CYAN}http://127.0.0.1:${ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT}/<name>.git${RESET}  (token: ${ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN}; handbook.git is seeded)"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"
echo ""
echo -e "  Press ${YELLOW}Ctrl+C${RESET} to stop the app servers."
echo -e "  Run ${YELLOW}docker compose -f docker/docker-compose.dev.yml down${RESET} to also stop the database."
echo ""

wait "$API_PID" "$COLLAB_PID" "$GIT_WORKER_PID" "$GIT_REMOTE_PID" "$MCP_PID" "$WEB_PID"
