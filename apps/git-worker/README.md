# git-worker

A separate delivery app that runs the real `git` and `git-lfs` command-line tools on behalf of a
project's connected Git repository. It is the only part of the deployment that ever shells out to
`git`, and — together with the network-layer egress allowlist deployers configure around it — the
only part that talks to a remote outside your infrastructure.

It does two things at once:

- **Polls a work queue.** Longer-running operations (import, initialize, pull, push, branch switch)
  are recorded as rows in the `GitOperation` table and claimed by the run loop
  (`src/worker-loop.ts`): up to `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` at once, never
  two for one project, each with a heartbeat. An operation a worker was running when it stopped is
  resumed by that worker's identity when it comes back (`ASCIIDOCOLLAB_GIT_WORKER_ID`).
- **Serves an internal RPC endpoint.** `apps/api` calls the worker directly (`src/internal-git-server.ts`)
  for short, synchronous operations against a project's working tree — status, stage/unstage, commit,
  connect, list branches, history, diff, blame, conflict resolution, and pull/push previews. This
  channel is authenticated with a shared secret (and can be put behind mTLS) and is never logged.

Access tokens (personal and OAuth ones) are decrypted only inside this process, at the
moment a job needs them, and are handed to the `git` CLI out-of-band via `GIT_ASKPASS` — never as a
command-line argument, never in a remote URL, and never written into `.git/config` or a log line.

## Running it locally

`git` and `git-lfs` must be installed on the machine (or container) this runs on — nothing in
`node_modules` provides them. It also needs a reachable Postgres database and the same project-file
storage root as `apps/api` and `apps/collab`.

`scripts/dev.sh` builds and starts it, together with a local git server
(`scripts/dev-git-remote.mjs`) that stands in for a provider. To run it on its own:

```bash
pnpm --filter @asciidocollab/git-worker build
pnpm --filter @asciidocollab/git-worker start
```

Other package scripts:

| Script      | Command                          | Purpose                                   |
|-------------|-----------------------------------|--------------------------------------------|
| `build`     | `tsc`                              | Compile to `dist/`                         |
| `start`     | `node dist/index.js`               | Run the compiled worker                    |
| `test`      | `jest`                             | Unit/integration tests                     |
| `typecheck` | `tsc --noEmit -p tsconfig.eslint.json` | Type-check without emitting            |
| `lint`      | `eslint .`                         | Lint                                       |

The build also produces `dist/release-worker.js`, the command that releases a worker identity that
will not come back (see [Several git workers](../../CONFIGURATION.md#several-git-workers)).

At minimum, set `ASCIIDOCOLLAB_DATABASE_URL`, `ASCIIDOCOLLAB_STORAGE_PATH` (shared with `apps/api`),
`ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT` (outside the storage path) and
`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` (the same value as on `apps/api`). The worker does not
check the key at startup: with a different or empty one, tokens the API encrypted can not be
decrypted, and every git operation that needs a credential fails.

## Docker image

`docker/Dockerfile` builds a dedicated `git-worker` target: the shared Alpine runtime base, plus
`git` and `git-lfs` installed with `apk add` (the only image in the stack that ships them), plus the
worker's own production dependencies deployed with `pnpm deploy`. It mounts the same `project_storage`
volume as the `api` and `collab` images, at the same path, for the same reason those two must agree —
a worker-imported file has to land somewhere the rest of the application can read it back from. The
image sets `ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT=/data/git/conflicts` and `TMPDIR=/data/git/tmp`,
on the worker's own volume.

`docker/docker-compose.prod.yml` runs it as the `git-worker` service, with mTLS to the API and to
collab, on an outbound network of its own. That network has a direct route out: the worker's own
allowlist check is active, the network-layer one is not. To add it, use the egress-proxy fragment in
[`docker/git-worker-egress-policy.md`](../../docker/git-worker-egress-policy.md).

## Configuration

Every setting the worker reads (and the API settings that must match) is listed, with its default,
format, an example and what a mistake looks like, in
[Git repository sync](../../CONFIGURATION.md#git-repository-sync). The authoritative definitions are
in `src/config/git-worker-config.ts`.
