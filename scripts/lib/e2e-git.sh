#!/usr/bin/env bash
# Git sync for the e2e stacks: a local git remote (scripts/dev-git-remote.mjs) and the git worker, so
# the git specs always run. Source this after scripts/lib/proc.sh. `e2e_git_env` goes before the API
# starts (the API and the worker have to agree on these values), `e2e_git_start` after it.

# e2e_git_env <worker port> <remote port>
e2e_git_env() {
  export ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT="$1"
  export ASCIIDOCOLLAB_GIT_WORKER_URL="http://127.0.0.1:$1"
  # The worker has the API renew the access tokens of guided connections.
  export ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL="http://127.0.0.1:${ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT:-4001}"
  # apps/web/e2e/helpers/git.ts reads these two to find the remote.
  export ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT="$2"
  export ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN="e2e-git-token"
  # base64 of a 32-byte string; test only. The API refuses to start without one.
  export ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY="Y2ktdGVzdC1naXQtY3JlZGVudGlhbC1rZXktMzJieXQ="
  # The worker refuses loopback remotes, except for the hosts this development-only setting names.
  export ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS="github.com,gitlab.com,bitbucket.org,127.0.0.1"
  export ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS="127.0.0.1"
  # Beside the file storage, never inside it: a pull would stage it as project content.
  export ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT="$ROOT/.local/e2e/git-conflicts"
  export ASCIIDOCOLLAB_DEV_GIT_REMOTE_ROOT="$ROOT/.local/e2e/git-remotes"
  # A spec that waits for a colleague's push to show as "pull available" (apps/web/e2e/helpers/git.ts
  # pullViaUi) has what is left of its 45 s after the push; the 10 s production sweep could eat it.
  export ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS=3000
}

# Starts both and returns once they accept connections. Fails when either exits first.
e2e_git_start() {
  rm -rf "$ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT" "$ASCIIDOCOLLAB_DEV_GIT_REMOTE_ROOT"
  node "$ROOT/scripts/dev-git-remote.mjs" &
  GIT_REMOTE_PID=$!
  node "$ROOT/apps/git-worker/dist/index.js" &
  GIT_WORKER_PID=$!
  _e2e_git_wait "$GIT_REMOTE_PID" "$ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT" "git remote" \
    && _e2e_git_wait "$GIT_WORKER_PID" "$ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT" "git worker"
}

e2e_git_stop() {
  stop_tree "${GIT_WORKER_PID:-}"
  stop_tree "${GIT_REMOTE_PID:-}"
}

_e2e_git_wait() {
  local pid="$1" port="$2" name="$3"
  until (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "The $name exited before it listened on port $port." >&2
      return 1
    fi
    sleep 0.5
  done
}

# `prisma db push` mirrors only what schema.prisma can express, so the partial-unique index that allows
# one active git operation per project never reaches a pushed database. Production gets it from the
# committed migration; this replays it here. The statement is `IF NOT EXISTS`-guarded.
e2e_git_schema() {
  ASCIIDOCOLLAB_RAW_SQL_FILE="$ROOT/packages/infrastructure/src/persistence/git/git-operation-active-op-unique-index.sql" \
    node -e '
    const fs = require("fs");
    const { Client } = require("pg");
    const sql = fs.readFileSync(process.env.ASCIIDOCOLLAB_RAW_SQL_FILE, "utf8");
    const statements = sql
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
  '
}
