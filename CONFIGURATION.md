# Configuration reference

Every setting has a secure default, so a local install needs almost none of this.
Copy `.env.example` to `.env.local` and override what you need — `.env.example`
carries the full list with inline descriptions.

If you are deploying with Docker, most of this is handled for you: see
[`docker/README.md`](docker/README.md), where `generate-secrets.sh` produces the
secrets and the compose file derives the URLs from your domain.

---

## Required for any real deployment

| Variable                                    | Purpose                                                                |
|---------------------------------------------|------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_DATABASE_URL`                | PostgreSQL connection string                                           |
| `ASCIIDOCOLLAB_AUTH_SESSION_SECRET`         | Cookie signing secret (`openssl rand -base64 32`)                      |
| `ASCIIDOCOLLAB_AUTH_SESSION_ENCRYPTION_KEY` | Session encryption key (`openssl rand -base64 32`)                     |
| `ASCIIDOCOLLAB_API_FRONTEND_URL`            | Public frontend URL — embedded in password-reset and invitation emails |
| `ASCIIDOCOLLAB_AUTH_EMAIL_FROM`             | From address for outbound email; the API refuses to start without it   |

## Real-time collaboration

The web client connects directly to the collaboration WebSocket server.

| Variable                                        | Purpose                                                                                                           |
|-------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| `NEXT_PUBLIC_COLLAB_URL`                        | WebSocket URL of the collab server (default `ws://localhost:4002`; use `wss://` in production)                    |
| `ASCIIDOCOLLAB_COLLAB_ALLOWED_ORIGINS`          | Comma-separated allowlist of handshake Origins. **Must** be set in production — an empty value disables the check |
| `ASCIIDOCOLLAB_COLLAB_MAX_PAYLOAD_BYTES`        | Maximum size of a single inbound collaboration message                                                            |
| `ASCIIDOCOLLAB_COLLAB_MAX_CONNECTIONS_PER_USER` | Concurrent WebSocket connections allowed per user                                                                 |
| `ASCIIDOCOLLAB_COLLAB_MAX_ROOMS_PER_USER`       | Distinct documents a user may have open at once                                                                   |
| `ASCIIDOCOLLAB_COLLAB_CONNECT_RATE_PER_MIN`     | New connections accepted per user per minute                                                                      |

Two constraints that are easy to miss:

- **The session cookie carries the authentication.** The collab server must share
  a registrable domain with the web app, or the browser will not send the cookie
  on the WebSocket handshake. Serve it over `wss://`.
- **Cross-site WebSocket hijacking** is prevented by the Origin allowlist above.
  Leaving `ALLOWED_ORIGINS` empty is a development-only convenience.

## Shared file storage

`ASCIIDOCOLLAB_STORAGE_PATH` sets the root directory for project files.

The API and the collab server **must point at the same directory**. They both
write document content, so if the paths diverge, edits are written to two
different places and silently overwrite one another. The collab server verifies
this at startup and refuses to run if the check fails.

## Internal API ↔ collab channel

The API and collab server talk over two internal endpoints: collab asks the API
to authorise each connection, and the API asks collab to rewrite cross-file
references inside live documents.

Both default to loopback, which is safe when the two run on the same host. If
they run on separate hosts — or in separate containers — secure them.

| Variable                                                      | Purpose                                                                                              |
|---------------------------------------------------------------|------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_COLLAB_EDIT_URL`                               | Where the API reaches collab's internal edit endpoint (default loopback `:4003`)                     |
| `ASCIIDOCOLLAB_COLLAB_INTERNAL_EDIT_PORT` / `_HOST`           | Where collab binds that endpoint                                                                     |
| `ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT` / `_HOST`                | Where the API binds its authorisation endpoint                                                       |
| `ASCIIDOCOLLAB_COLLAB_EDIT_SECRET`                            | Shared secret for the edit endpoint. Must equal collab's `ASCIIDOCOLLAB_COLLAB_INTERNAL_EDIT_SECRET` |
| `ASCIIDOCOLLAB_COLLAB_EDIT_TLS_*` / `_INTERNAL_EDIT_TLS_*`    | Client and server mTLS material for the edit endpoint                                                |
| `ASCIIDOCOLLAB_COLLAB_INTERNAL_TLS_*` / `_API_INTERNAL_TLS_*` | Client and server mTLS material for the authorisation endpoint                                       |

The Docker deployment sets all of these up automatically, including issuing the
certificates — see the mTLS section of [`docker/README.md`](docker/README.md).

## Email delivery

Email is not optional: account verification, invitations and password resets all
depend on it.

| Variable                                                         | Purpose                     |
|------------------------------------------------------------------|-----------------------------|
| `ASCIIDOCOLLAB_AUTH_EMAIL_PROVIDER`                              | `smtp`, `sendgrid` or `ses` |
| `ASCIIDOCOLLAB_AUTH_SMTP_HOST` / `_PORT` / `_USER` / `_PASSWORD` | SMTP relay settings         |
| `ASCIIDOCOLLAB_AUTH_SENDGRID_API_KEY`                            | SendGrid credentials        |
| `ASCIIDOCOLLAB_AUTH_SES_REGION`                                  | AWS SES region              |

For local development, `scripts/dev.sh` starts [Mailpit](https://mailpit.axllent.org)
and captures everything at `http://localhost:8025`; nothing reaches real addresses.

## PDF converter extensions

Projects can enable converter extensions that change how their PDF is produced —
numbered paragraphs, a generated licence page, multi-column sections. The
application ships a set of these. You can add your own by dropping them into a
folder; no rebuild and no restart is needed.

> **These extensions are as trusted as the application's own code.**
> An extension is Ruby that runs inside the PDF engine **in every project
> member's browser**. It is not sandboxed from the page. Treat adding one exactly
> as you would treat deploying a patch to AsciiDoCollab itself: read it, know
> where it came from, and control write access to the folder.
>
> This is why the folder is the *only* way to add one. A project's stored
> selection is a list of **identifiers**, never code, and nothing under a
> project's own files is ever executed — project content is member-writable, so
> if it were executable, any member with write access could run code in every
> other member's browser.

| Variable                                                | Purpose                                                                                                   |
|---------------------------------------------------------|-----------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_PATH`             | Folder to read extensions from (default `/data/pdf-extensions`)                                           |
| `ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_MAX`              | Most extensions read from the folder (default 50)                                                         |
| `ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_MAX_SOURCE_BYTES` | Largest single extension source (default 256 KiB)                                                         |
| `ASCIIDOCOLLAB_PROJECT_PDF_EXTENSIONS_SCAN_CACHE_TTL`   | How long a folder scan is reused, in ms (default 30000) — bounds how long a new extension takes to appear |

### Adding an extension

One directory per extension, each carrying two files:

```
/data/pdf-extensions/
└── my-extension/
    ├── manifest.json
    └── extension.rb
```

`manifest.json` needs `id`, `displayName` and `description`; `targeting`,
`themeKeys` and `sampleContent` are optional. The `id` is what a project stores
when it enables the extension, so **it must never change** — renaming it silently
disables the extension for every project that had selected it.

Add the directory and it appears in each project's extension list within the scan
cache TTL. Nothing is restarted, and no image is rebuilt.

With Docker, bind-mount the folder:

```yaml
services:
  api:
    volumes:
      - ./pdf-extensions:/data/pdf-extensions:ro
```

Mounting it read-only is worth doing: the application only ever reads from it.

A missing folder is not an error — it simply means no extensions beyond the
shipped ones are offered.

### When something is wrong with an extension

Anything the folder scan rejects is **reported, not silently skipped**. A
malformed `manifest.json`, an oversized source, or an `id` that collides with a
shipped extension all surface in the project's extension list with a reason
attached. One bad directory does not hide the good ones beside it.

### Debugging a misbehaving extension

**An extension that hangs freezes that member's PDF render, and only a page
reload clears it.**

The PDF convert runs under a synchronous `vm.eval` call inside the render worker.
While Ruby is executing, the worker cannot process any message — including its
own cancel. So an extension that loops forever, or blocks on something that never
completes, leaves the render stuck until the browser tab is reloaded or the tab
is closed. There is no timeout that will rescue it.

This is an operational concern rather than a security one — extensions are
deployment-controlled code — but it means the safe place to try a new extension
is a staging deployment, not the one your team is working in. If a render stalls
after you add an extension, remove its directory from the folder and have
affected members reload; the next render will not load it.

## Git repository sync

Connects a project to a remote Git repository (GitHub, GitLab, Bitbucket Cloud, Bitbucket Data
Center, or a compatible self-hosted instance) for import, commit, push, pull, branching and conflict resolution. The actual
`git`/`git-lfs` commands run in a separate app, `apps/git-worker` — see
[`apps/git-worker/README.md`](apps/git-worker/README.md) for how to run and deploy it. This section
covers the security-relevant configuration, most of which lives on `apps/api` and is mirrored by the
worker.

> **Operator actions required before enabling git sync.** These are not optional hardening — each
> one blocks a real (non-mock, non-dev) deployment from working correctly or safely.
>
> - **A pending database migration.** `EditorPreferences` (table `editor_preferences`) gained a
>   `privateCommitEmail Boolean @default(false)` column in `packages/db/prisma/schema.prisma` with
>   **no migration file generated yet**, by this project's migration policy (schema-only changes
>   are checked in first; a human generates and applies the migration separately). The per-user
>   privacy-preserving commit email opt-in will not work against a real database until you run
>   `prisma migrate dev` (or your usual migration workflow) to generate and apply it.
>
>   A second change is captured but **deliberately withheld** even further: "one active git
>   operation per project" is meant to be enforced by a partial unique index on `GitOperation`
>   (`projectId`, scoped to the `QUEUED`/`RUNNING`/`AWAITING_CONFLICT` states) — Prisma 7.9's schema
>   DSL cannot express a partial *unique* index, so there is no schema line to generate a migration
>   from yet. The exact `CREATE UNIQUE INDEX ... WHERE ...` statement is kept at
>   `packages/infrastructure/src/persistence/git/git-operation-active-op-unique-index.sql` so it
>   isn't lost; it must be added to a migration once one is authorized for this feature. Until then,
>   single-flight is enforced defensively in application code (a `SERIALIZABLE` transaction around
>   the claim), not by the database.
>
> - **Guided OAuth connect returns to the browser it was started in.** Starting the flow leaves a
>   short-lived cookie (`SameSite=Lax`, removed on return) in the browser, and the callback refuses
>   any browser without it. So each provider's `redirectUri` must use the same host name as the
>   address the browser reaches the API under; in a production deployment that is the one public
>   origin. The session cookie stays `strict`; do not relax `auth.session.cookie.sameSite`.
>
> - **The OAuth flow has only been verified against a mock provider.** Before enabling it against a
>   real GitHub/GitLab/Bitbucket, it needs a human security review and verification against the real
>   provider's authorize/token endpoints, in addition to registering an OAuth application with that
>   provider (see [below](#oauth-guided-connect)).

### Egress allowlist

| Variable                                  | Purpose                                                                                              |
|--------------------------------------------|--------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`  | Comma-separated hostnames git-worker's outbound git operations may reach (default `github.com,gitlab.com,bitbucket.org`) |

Deny-by-default: a remote whose host is not on this list is rejected before any network attempt is
made. This is enforced at the application layer (`apps/git-worker` resolves and checks the remote's
host, and separately rejects private/link-local addresses and cross-host redirects) **and** must
additionally be enforced at the network layer by whoever deploys the stack — a compromised worker
process must not be able to reach an arbitrary host just because the application-layer check can be
bypassed from inside the container. See
[`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md) for ready-made
docker-compose and Kubernetes fragments; keep both layers' allowlists identical.

A remote is contacted over `https://` only: every operation sends the connection's token. The one
exception is a server on the machine itself (`localhost`, `127.0.0.1`, `[::1]`) for development, which
the worker also refuses unless `ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS` names it. The worker does
not start with that setting when `NODE_ENV=production`.

#### Bitbucket Data Center (self-hosted)

A Data Center server has no fixed host, so each connection names its own. The connect, import and
initialize forms ask for the **Data Center server URL** (`https://host[:port][/context]`, pre-filled
from a pasted `/scm/` clone URL). The repository URL must be an `/scm/PROJECT/repo.git` URL under
that server, for example server `https://bitbucket.example.com:7990/bitbucket` with repository
`https://bitbucket.example.com:7990/bitbucket/scm/PROJECT/repo.git`. The server URL is stored with
the credential, shown read-only when the token is rotated, and recorded in the audit log on
connect, import, initialize and rotation.

| Variable | Purpose |
|---|---|
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS` | `enabled` (default) or `disabled`. Set it to the same value on `apps/git-worker` and `apps/api`: the worker enforces it, and the API reads it (with `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`) to tell the connect, initialize and import dialogs, through `GET /api/git/providers`, that Data Center is turned off before anything is typed. When enabled, the server a Data Center connection names is reached without being on `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`, and may be on a private network. When disabled, the allowlist and public-address rule apply as before, and a server off the list is refused with `datacenter_servers_disabled` |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS` | Comma-separated IPv4/IPv6 CIDRs (`10.20.0.0/16,fd00:ec2::254/128`) a user-named server may never resolve into, on top of the built-in refusals. Empty by default. Set on `apps/git-worker`; a malformed entry stops the worker at startup |

When enabled, the worker contains each such connection:

- It applies to provider `bitbucket-datacenter` only, to the exact host and port of the stored server
  URL, and to operations on that connection only.
- The host is resolved once. Loopback, link-local (`169.254.0.0/16`, the cloud metadata endpoint,
  and `fe80::/10`), unspecified, multicast and reserved addresses are always refused, including
  IPv4 embedded in IPv6. So are the deny CIDRs, and the cloud host-service addresses that sit in
  ranges otherwise allowed: AWS `fd00:ec2::254` (IPv6 metadata) and `fd00:ec2::253` (IPv6 DNS), GCP
  `fd20:ce::254`, Oracle Cloud `fd00:c1::a9fe:a9fe`, Azure's WireServer `168.63.129.16` and Alibaba
  Cloud `100.100.100.200`. Private (RFC 1918, `100.64.0.0/10`, `fc00::/7`) and
  public addresses are allowed.
- The vetted address is pinned for the operation, so a later DNS answer cannot redirect it: git
  through `http.curloptResolve` and a loopback CONNECT proxy inside the worker (`http.proxy`), which
  tunnels only to the admitted server and only to its vetted address; the probe and webhook calls
  through a pinned connection. TLS stays end to end through the proxy, and inherited
  `HTTPS_PROXY`/`NO_PROXY` settings are dropped for these calls so they cannot route around it.
- Large files go through a gateway inside the worker, which contacts the admitted server on
  git-lfs's behalf, at the vetted address. A repository's own `lfs.url` is ignored, and a transfer
  the server sends to any other host or port is refused, as is a redirect. The server must therefore
  serve its large files itself, under the address it is connected with.
- HTTPS only, no redirects, certificate verification always on.
- Before any token is sent, the worker asks the server's unauthenticated
  `/rest/api/1.0/application-properties` and requires a Bitbucket answer. Otherwise the connection
  fails with `not_bitbucket_datacenter_server`; the server's answer is never shown. An address
  refusal reports `remote_address_not_permitted`.

> **Residual risk.** With the switch enabled, anyone who may connect a repository can make the
> worker open HTTPS connections to any internal host and port outside the deny list. The probe goes
> first and sends no credentials, but the error codes still reveal whether something answers there
> and whether it looks like Bitbucket. The probe recognises Bitbucket by the shape of its answer; it
> cannot tell a real server from an impostor that copies it, though an impostor only receives the
> token its own user typed. A user-named Data Center server is reached through the worker's own
> pinning proxy and gateway, never through a deployment forward proxy (`HTTPS_PROXY` is ignored for it); the
> network-layer policy must therefore let the worker reach that server directly. Only the
> cloud host-service addresses listed above are refused by exact address; a provider that adds another one inside a private range is reachable until you
> add it to the deny list. Keep the network-layer policy
> ([`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md)) as the outer bound,
> list sensitive internal ranges in `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`, or set
> `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled` and allowlist your servers:
>
> ```sh
> ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS=github.com,gitlab.com,bitbucket.org,bitbucket.example.com
> ```

Credentials are Data Center **HTTP access tokens**. A *personal* token authenticates as its owner, so
the connect/import/initialize forms ask for that account's username (sent as the git username); a
*project* or *repository* token needs no username (git sends `x-token-auth`). Bitbucket Cloud
(`bitbucket.org`) never needs a username: API tokens and access tokens all authenticate as
`x-token-auth` for git, and as `Authorization: Bearer` for the REST API. App passwords are not
supported.

### TLS trust

| Variable                            | Purpose |
|-------------------------------------|---------|
| `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`  | Absolute path (inside the git-worker container) to a PEM bundle of extra CA certificates git trusts — for a Data Center or other self-hosted server whose certificate is issued by a private CA. Empty (the default) uses the system trust store. Set on `apps/git-worker`; the worker refuses to start if the file is not readable |

Certificate verification is always on: the worker pins `http.sslVerify=true` in git's command-line
config and strips `GIT_SSL_NO_VERIFY` from git's environment, and there is deliberately **no** setting
that disables it. A remote presenting an untrusted certificate fails as `repository_unreachable`;
trust its CA through the bundle above instead.

### Credential encryption

| Variable                                       | Purpose                                                                                    |
|--------------------------------------------------|-----------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`  | Base64, 32-byte AES-256-GCM key encrypting stored git credential tokens (`openssl rand -base64 32`) |

A dedicated key, separate from the session encryption key, so a leak of one does not expose the
other. Personal access tokens and OAuth tokens are stored encrypted at rest and decrypted only at the
moment a git operation needs them; the plaintext token is handed to the real `git` CLI out-of-band via
`GIT_ASKPASS`/environment — never as a command-line argument, never embedded in a remote URL, and
never written into `.git/config` or a log line. `apps/git-worker` needs the identical key
(`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` on that app) to decrypt what this one encrypts.

### Rate limiting

| Variable                             | Purpose                                                        |
|----------------------------------------|--------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX`   | Maximum git operation requests per project per window (default 30) |
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW`| Window length in milliseconds (default 60000)                      |

Applied per project on the mutating/expensive git routes (import, commit, push, pull, branch
operations, and similar). Exceeding it returns `429` with `{ "code": "RATE_LIMITED" }`.

### Repository size and Git LFS

| Variable                                  | Purpose                                                                                    |
|----------------------------------------------|-------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB`      | Maximum repository size in megabytes permitted for import/connect (default 500)           |
| `ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES`   | File size in bytes at or above which a tracked file is handled as a Git LFS object rather than stored inline (default 10485760 — 10 MiB) |

An import or clone whose repository exceeds `maxRepoSizeMB` fails gracefully with a
`repository_too_large` error rather than exhausting worker memory or disk. A staged file at or over
`lfsThresholdBytes` is tracked as a Git LFS pointer instead of being committed inline.

Connecting a project to a remote that tracks files with LFS (its `.gitattributes` declares
`filter=lfs`) installs the LFS filter in the project's repository and downloads the objects the
branch tip references. Connecting never writes project files, so no pointer text appears in them: a
project file equal to the tracked object reads as unchanged, an edited one is committed as a new
LFS object rather than raw bytes, and restoring a file the project lacks writes its content from
the downloaded object. If the objects cannot be downloaded, the connect fails and leaves nothing
behind.

Re-connecting a project whose branch holds commits the new remote lacks (work committed for a
previous remote and never pushed) keeps them reachable: the old branch tip is pinned under
`refs/adc/undo/<uuid>` as a recovery reference before the branch is moved to the remote's tip. Like
the other references in that namespace it is retired by the next pull or branch switch's cleanup.

A project connected before connecting attached its files to the remote (or whose worker storage was
lost) has a repository but no working tree. Its status answers `409 needs_reattach`, and the editor
toolbar and the repository settings show "Repository needs to be re-attached" with a **Re-attach**
button (editors and owners). Re-attaching uses the stored credential, tracks the branch the project
was on, and leaves every project file as it is.

### The internal RPC channel to the git worker

| Variable                             | Purpose                                                                                          |
|----------------------------------------|-------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_URL`       | Base URL of `apps/git-worker`'s internal RPC endpoint (default `http://127.0.0.1:4010`)          |
| `ASCIIDOCOLLAB_GIT_WORKER_SECRET`    | Shared secret sent on that channel; must match the worker's `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET` |
| `ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT` / `_KEY` / `_CA` | Client mTLS material for that channel; all empty disables mTLS (loopback HTTP)   |

The API reaches the worker over this channel for short synchronous operations (status, stage,
unstage, commit, connect, branches, history, diff, blame, conflict resolution, pull/push previews).
It is authenticated with the shared secret above and never logged; secure it the same way as the
api↔collab internal channel once the two run on separate hosts — see
[`apps/git-worker/README.md`](apps/git-worker/README.md).

### Concurrent operations

Imports, pulls, pushes, branch switches and background fetches are queued, and the git worker runs
several of them side by side, so one project's large import does not hold up everybody else's pull.
A single project never has more than one active operation, whatever this is set to.

| Variable                                             | Purpose                                                                           |
|------------------------------------------------------|-----------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` | How many queued operations one worker process runs at the same time (default 4)   |

Raise it when many projects wait for each other and the worker has CPU, disk and network to spare;
lower it on a small host. On shutdown the worker claims nothing more and waits for the operations it is
running.

### Several git workers

More git workers can run side by side, against one database and one storage. Give each its own
identity; a single worker needs none.

| Variable                      | Purpose                                                                                  |
|-------------------------------|------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_ID` | This worker's identity (default `git-worker`): letters, digits, `.`, `_` or `-`, at most 64 |

A running operation is only ever resumed by the worker identity that started it, and a project a
worker holds for a short action (a commit, a stage, a discard) is only ever taken back by that identity.
Another worker, or the API, that finds either without a heartbeat can not tell a crashed worker from a
suspended one (a paused container, a machine asleep), and a suspended worker that resumes would write
over whatever happened since. Until the worker is back, git actions on that project answer "a git
operation is in progress". So:

- **Keep an identity across restarts** of the same worker. A restarted worker picks up its own
  unfinished operations.
- **Never give two running processes, or two machines, the same identity.** A worker refuses to start,
  and exits with an error, while another process still renews the identity. After a crash it waits up
  to `ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS` (60 s) to be sure the old process is gone; after
  a clean stop it starts at once.
- **When you remove a worker for good**, the projects it was in the middle of stay locked until you
  release it. First make sure it is stopped: its container removed, or its machine off. A paused or
  unreachable worker is not stopped. Then, from wherever a worker runs:

  ```bash
  node dist/release-worker.js <worker id>                                   # lists what it holds, changes nothing
  node dist/release-worker.js <worker id> --the-worker-is-stopped-for-good  # releases it
  ```

  With Docker: `docker compose -f docker/docker-compose.prod.yml run --rm git-worker node
  dist/release-worker.js <worker id>`. The command refuses while that identity was renewed within the
  stale-heartbeat window. The next worker to look finishes the released operations, and the projects
  the worker held are free at once.

### Background remote refresh

The git worker fetches each connected repository in the background so the editor can show "N to
pull" without anyone pressing "Check for updates".

| Variable                                                       | Purpose                                                                 |
|----------------------------------------------------------------|-------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS`      | Fetch interval for a repository somebody has open (default 10000)       |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS` | Fetch interval for a repository nobody has open (default 300000)        |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS` | How long a project counts as open after its last status read (default 60000) |

The interval is **per repository, never per viewer**: the worker reads the repository's last fetch
from the operation history before queuing another, so ten members with the project open still cause
one fetch per interval, and a manual "Check for updates" counts as that interval's fetch. Repeated
failures back off. Browsers never queue a fetch on a timer; they only re-read the result, once per
tab, and not while the tab is hidden. At the 10 s default an open repository costs about 360 fetches
an hour against the provider — well inside GitHub's, GitLab's and Bitbucket's limits for one token,
but raise the interval if many repositories share one token. A repository with an active provider
webhook skips both intervals and is fetched only when a push arrives, plus a safety-net fetch every
10 minutes (see [Live updates by provider webhook](#live-updates-by-provider-webhook)). Open-project tracking lives in the
worker process that serves the RPC channel; with several workers, the others fall back to the idle
interval.

### Live updates by provider webhook

Polling is the fallback. Where the provider allows it, the git worker registers a **push webhook** on
the repository, and the provider tells the API about each push within seconds. The repository is then
fetched on the next scheduler sweep (at most 10 s later), and background polling for it drops to a
safety-net interval. Webhooks are **off** until the worker knows the public address that reaches the
API.

| Variable (on `apps/git-worker`) | Purpose |
|---|---|
| `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` | Public origin the provider can reach the API at, e.g. `https://docs.example.com` (no query, fragment or credentials). Deliveries go to `<base>/api/git/webhooks/<provider>/<id>`. Empty (the default) disables webhooks: every repository polls |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS` | Fetch interval for a repository whose webhook is active, open or not (default 600000). It catches a missed or disabled delivery |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS` | How long to wait before retrying a refused or failed registration (default 3600000). Rotating the credential retries at once |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS` | How often an active webhook is checked to still exist on the provider (default 3600000). A hook someone deleted there is marked `hook_missing` and registered again on the next sweep |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS` | Timeout for one provider API call (default 10000) |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL` | GitHub's REST API root (default `https://api.github.com`). A GitHub Enterprise Server remote uses `https://<its host>/api/v3` automatically |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL` | Bitbucket Cloud's REST API root (default `https://api.bitbucket.org/2.0`). GitLab and Bitbucket Data Center serve the API on the remote's own host |

| Variable (on `apps/api`) | Purpose |
|---|---|
| `ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES` | Largest delivery body accepted (default 2097152); a bigger one gets `413` |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX` / `..._WINDOW` | Deliveries per client IP per window (defaults 300 per 60000 ms). Providers deliver from a few addresses, so keep this well above your busiest push rate |

What it needs:

- **The API's `/api/git/webhooks/` path reachable from the internet** (or from your self-hosted
  provider), over HTTPS. The endpoint takes no session; each delivery is checked against a random
  per-repository secret, stored encrypted with `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`, which
  is why the API needs that key as well as the worker. Behind a reverse proxy, set
  `ASCIIDOCOLLAB_API_TRUST_PROXY` so the rate limit keys on the real client address.
- **The provider API hosts on the worker's network allowlist**: `api.github.com` and
  `api.bitbucket.org` are hosts the worker did not need before. GitLab and Data Center use the
  remote's host, which is already allowed. See
  [`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md).
- **A token allowed to manage webhooks.** Without the permission, registration is refused, the
  repository keeps polling, and the repository settings say why:
  - GitHub: admin rights on the repository, plus a classic token or OAuth token with `repo` (or the narrower `admin:repo_hook`) or a
    fine-grained token with "Webhooks" read and write.
  - GitLab: the Maintainer or Owner role, plus a token with the `api` scope.
  - Bitbucket Cloud: a repository or workspace access token with the webhook permission, or an
    API token (tied to an Atlassian account) with the `read:webhook:bitbucket`,
    `write:webhook:bitbucket` and `delete:webhook:bitbucket` scopes. The worker sends API tokens as
    `Bearer`, which Atlassian documents as not needing the account email.
  - Bitbucket Data Center: an HTTP access token with repository admin permission.

  Guided OAuth connect asks for webhook management by default (see the `..._SCOPES` row below), so
  an OAuth connection gets live updates as long as the signed-in account has the role above. A
  repository connected through OAuth before the scope was added, or one whose user declined it,
  holds a token that cannot register a webhook: it keeps polling, and the repository settings
  suggest disconnecting and reconnecting with the provider's sign-in to grant the permission.

Registration is single-flight per repository across worker processes (a short claim on the
webhook row), and before creating a hook the worker lists the repository's hooks and adopts one
already pointing at this repository's callback URL, deleting any duplicates, so a crash between
the provider call and saving its id never leaves a second hook behind. Deleting a project removes
its hook too: the API records the hook for removal before the project is deleted (deletion never
waits on the provider), and the worker deletes it on its next sweep, retrying with back-off.

The webhook integration has been verified only against simulated providers, not a real GitHub,
GitLab or Bitbucket.

### OAuth (guided connect)

| Variable                                                  | Purpose                                                                                    |
|--------------------------------------------------------------|-------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY`            | Base64, 32-byte AES-256-GCM key encrypting the OAuth `state` parameter. Empty unless at least one provider below is configured — **required** the moment any is (the API refuses to start otherwise) |
| `ASCIIDOCOLLAB_GIT_OAUTH_<GITHUB\|GITLAB\|BITBUCKET>_CLIENT_ID` | The provider's OAuth app client id (`BITBUCKET` is Bitbucket Cloud). Empty (the default) means guided connect is unavailable for that provider — manual personal-access-token connect keeps working regardless. Bitbucket Data Center has no guided connect: Atlassian documents its OAuth tokens for the REST API only, not for git over HTTPS, so Data Center connects with an HTTP access token |
| `..._CLIENT_SECRET`                                       | The OAuth app's client secret. Never logged, never returned to a client                    |
| `..._REDIRECT_URI`                                        | The exact redirect URI registered with the provider's OAuth app                            |
| `..._SCOPES`                                              | Space-separated OAuth scopes requested. Defaults: `repo` for GitHub; `read_repository write_repository api` for GitLab; `repository repository:write webhook` for Bitbucket. See the scope table below |
| `..._AUTHORIZE_URL` / `..._TOKEN_URL`                     | The provider's authorize/token endpoints. Default to the real provider (e.g. `https://github.com/login/oauth/authorize` / `.../access_token`) — override for a self-hosted GitLab/Bitbucket instance |

What each default scope is for, and what removing it costs:

| Provider        | Scope                                  | Why it is requested                                                                                                     | Without it                                                                                       |
|-----------------|----------------------------------------|-------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------|
| GitHub          | `repo`                                 | Clone, fetch and push private repositories. It also covers repository webhooks, so no separate hook scope is requested | Nothing works: git cannot reach a private repository                                             |
| GitLab          | `read_repository` / `write_repository` | Clone/fetch and push over HTTPS — the scopes GitLab documents for OAuth tokens on Git over HTTPS                        | Fetch or push is refused                                                                         |
| GitLab          | `api`                                  | Register and delete the project's push webhook through the REST API (`write_repository` cannot call the API)            | No webhook: the repository falls back to periodic polling and its settings say the token lacks permission |
| Bitbucket Cloud | `repository` / `repository:write`      | Clone/fetch and push                                                                                                    | Fetch or push is refused                                                                         |
| Bitbucket Cloud | `webhook`                              | Register and delete the repository's push webhook (required by Bitbucket's hooks endpoints)                            | No webhook: the repository falls back to periodic polling and its settings say the token lacks permission |

`api` is the broadest scope here — GitLab grants it full read/write API access to everything the
user can reach — and is the only way GitLab lets an OAuth token manage webhooks. Drop it (set
`ASCIIDOCOLLAB_GIT_OAUTH_GITLAB_SCOPES=read_repository write_repository`) if your users should not
be asked for it; OAuth-connected GitLab repositories then poll. Overriding `..._SCOPES` replaces
the whole default, so keep the git scopes when you narrow it.

To enable guided OAuth connect for a provider, register an OAuth application with that provider using
the exact `redirectUri` you configure here, then set that provider's `CLIENT_ID`/`CLIENT_SECRET` plus
`ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY`. See **Operator actions required** above for the
host name the `redirectUri` must use and the security review this flow needs before it is exposed to real users.

#### Renewing access tokens

GitLab and Bitbucket Cloud let the access token of a guided connection expire after two hours and hand
out a refresh token to obtain the next one with. Both are stored encrypted with
`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`. Before it uses a token with less than five minutes left,
the git worker asks the API to renew it: the API holds the client secrets, which the worker never needs.
Nothing has to be configured while both run on one host with the default ports. Otherwise, point the
worker at the server the API binds with `ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT` / `_HOST`:

| Variable (git worker)                                             | Purpose                                                                                     |
|-------------------------------------------------------------------|---------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL`                       | Base URL of the API's internal server (default `http://127.0.0.1:4001`)                     |
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_CERT` / `_KEY` / `_CA` | Client mTLS material for it. Required when that server has mTLS on, as in the Docker stack  |

When a provider refuses to renew a token (the user withdrew the access, or Bitbucket's refresh token lay
unused for three months), the repository shows "Reconnect needed", and an owner has to disconnect and
connect it again or enter an access token. Keep `..._CLIENT_ID`, `..._CLIENT_SECRET`, `..._TOKEN_URL` and
`..._REDIRECT_URI` set for as long as guided connections exist: without them tokens cannot be renewed. A
connection made by a version that did not store refresh tokens has to be made once more.

## Behind a reverse proxy

| Variable                           | Purpose                                                                                                                                                                |
|------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_API_TRUST_PROXY`    | Trust `X-Forwarded-*` headers. Enable only when the API is reachable exclusively through your proxy                                                                    |
| `ASCIIDOCOLLAB_API_HTTPS_REDIRECT` | Redirect HTTP to HTTPS at the application. Leave off when the proxy already does it — otherwise internal plaintext callers get redirected into a failing TLS handshake |
| `ASCIIDOCOLLAB_API_CORS_ORIGINS`   | Allowed browser origins. Unnecessary when the app and API share one origin                                                                                             |

## Everything else

Password policy, rate limits, lockout windows, session lifetimes, upload limits
and retention periods all have secure defaults. `.env.example` documents each one
alongside its default value.
