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
| `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` | Encrypts stored git tokens (`openssl rand -base64 32`). The API refuses to start without it, even if nobody uses git sync; the git worker needs the same value. See [Git repository sync](#git-repository-sync) |

## Public address

**With Docker** there is one setting: the domain you give to `generate-secrets.sh`, stored as `ADC_DOMAIN` in
`docker/.env`. The compose file derives every address below from it, except the webhook one.

```bash
./docker/generate-secrets.sh --domain docs.example.com --acme-email ops@example.com
docker compose -f docker/docker-compose.prod.yml up -d
```

The same two commands change the domain later. The web image needs no rebuild and existing secrets are kept. Three
things outside the stack's reach still hold the old address, so update them yourself if you use them:

- the redirect URI registered with each OAuth provider ([OAuth](#oauth-guided-connect));
- `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` ([webhooks](#live-updates-by-provider-webhook));
- `ASCIIDOCOLLAB_AUTH_EMAIL_FROM`, if the sender is on the old domain.

**Without Docker** set them one by one:

| Variable                                | Read by           | Value for `https://docs.example.com`                                                      |
|-----------------------------------------|-------------------|-------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_API_FRONTEND_URL`        | api               | `https://docs.example.com`                                                                |
| `ASCIIDOCOLLAB_API_CORS_ORIGINS`        | api               | `https://docs.example.com`                                                                |
| `ASCIIDOCOLLAB_COLLAB_ALLOWED_ORIGINS`  | collab            | `https://docs.example.com`                                                                |
| `NEXT_PUBLIC_API_URL`                   | web, at **build** | `same-origin`, or the API's own URL when it has one                                       |
| `NEXT_PUBLIC_COLLAB_URL`                | web, at **build** | `same-origin`, or the collab server's own `wss://` URL when it has one                    |
| `INTERNAL_API_URL`                      | web, at run time  | The address the web server itself reaches the API on, such as `http://api:4000`           |

`same-origin` makes the browser call the address of the page it has open. It needs a reverse proxy that serves
everything on that address: `/api*`, `/auth*`, `/admin*` and `/projects*` go to the API, `/collab*` goes to the collab
server with the `/collab` prefix removed, and the rest goes to the web app. `docker/Caddyfile` is a working example.
`INTERNAL_API_URL` is required with `same-origin`, because the web server has no open page to take an address from.

## Real-time collaboration

The web client connects directly to the collaboration WebSocket server.

| Variable                                        | Purpose                                                                                                           |
|-------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| `NEXT_PUBLIC_COLLAB_URL`                        | WebSocket URL of the collab server, set at build time (default `ws://localhost:4002`). `same-origin`, which the production image uses, means `/collab` on the address of the open page |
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

The API, the collab server and the git worker **must point at the same directory**. They both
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

Connects a project to a remote Git repository for import, commit, push, pull, branches and conflict
resolution. Supported hosts: GitHub (github.com, and GitHub Enterprise Server as described below),
GitLab (gitlab.com or self-managed), Bitbucket Cloud and Bitbucket Data Center.

Two processes take part:

- **`apps/api`** stores each connection's token, encrypted, serves the git routes to the browser,
  runs the guided OAuth sign-in, renews expiring OAuth tokens and receives provider webhooks.
- **`apps/git-worker`** is the only process that runs `git`/`git-lfs` or contacts a remote. It runs
  queued operations (import, initialize, pull, push, branch switch, background fetch) and answers
  the API's short requests (status, stage, commit, diff, ...) over an internal channel. How to run it:
  [`apps/git-worker/README.md`](apps/git-worker/README.md).

The Docker stack (`docker/docker-compose.prod.yml`) runs both and wires the internal channels with
mTLS. [`docker/README.md`](docker/README.md#git-sync-settings) lists which of these settings the
compose file lets you set from `docker/.env`.

> **Before you open git sync to real users.**
>
> - **Guided OAuth returns to the browser it was started in.** Starting the flow leaves a
>   short-lived cookie (`SameSite=Lax`, removed on return) in the browser, and the callback refuses
>   any browser without it. So each provider's redirect URI must use the same host name as the
>   address the browser reaches the API under; in a production deployment that is the one public
>   origin. The session cookie stays `strict`; do not relax `auth.session.cookie.sameSite`.
> - **The OAuth flow and the webhook integration have been verified only against simulated
>   providers.** Check them against your real provider before you depend on them.
> - **Anyone who may connect a repository can make the worker contact servers on your private
>   network** while user-named Bitbucket Data Center servers are enabled (the default). Read
>   [Bitbucket Data Center](#bitbucket-data-center-self-hosted) and decide.

### Every git sync setting

The tables below are the complete list. Each setting is an environment variable. "Read by" says
which process uses it; where both read it, set the same value on both. A malformed value (a
non-number where a number is expected, an unknown choice, a bad CIDR or URL) stops the process at
startup with a configuration error that names the setting.

#### Keys and storage

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` | api, git-worker | none | base64 of 32 bytes: `openssl rand -base64 32` | Encrypts stored access tokens, refresh tokens and webhook secrets (AES-256-GCM). **Required by the API even if nobody uses git sync**: without it the API does not start (`git.credentialEncryptionKey: must not be empty`). The worker must have the identical value. The worker refuses to start without it (`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set`) or with one that is not 32 base64-encoded bytes. A key that differs from the API's can not be detected at startup: every operation that needs a token then fails (the import or pull fails, the worker log shows a decryption error). Never change it on a live instance: stored tokens can not be read with a new key, and every repository has to be connected again |
| `ASCIIDOCOLLAB_STORAGE_PATH` | api, collab, git-worker | `./storage` | directory: `/data/storage` | Project files and each project's git working tree. All three processes must see the same directory |
| `ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT` | git-worker | `./storage-git-conflicts` (Docker image: `/data/git/conflicts`) | directory: `/data/git/conflicts` | Conflicting versions captured by a pull or switch, and the undo snapshot of the last pull. Must be **outside** `ASCIIDOCOLLAB_STORAGE_PATH`'s project directories: inside one, a pull would commit it and an import would delete it. Nothing checks this at startup. Back it up with the database and the storage |
| `ASCIIDOCOLLAB_DATABASE_URL` | api, collab, git-worker | none | `postgresql://user:pass@host:5432/db` | The shared database. A worker whose password is refused exits at startup |
| `TMPDIR` | git-worker | system temp | directory: `/data/git/tmp` | Scratch clones. The Docker image points it at the worker's volume, because its root file system is read-only |

#### Which servers the worker may reach

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` | git-worker (enforces), api | `github.com,gitlab.com,bitbucket.org` | comma-separated host names, exact match, no wildcards: `github.com,gitlab.com,bitbucket.org,gitlab.example.com` | The hosts a remote may be on. Setting it **replaces** the default, so keep the hosted providers you still want. A host must also resolve to a public address unless it is also on `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS` (see [Egress allowlist](#egress-allowlist)). A host missing from the list shows in the connect, import and initialize dialogs as "This server is not allowed to reach `<host>`. Ask an administrator to add the host to the git egress allowlist." (code `remote_host_not_allowed`); a listed host that resolves to a private address shows "`<host>` resolves to a private network address. This server reaches a private network only for hosts an administrator lists as internal git servers (ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS); ask them to add it there." (code `remote_host_private_address`). The API reads it only to tell the dialogs whether Bitbucket Data Center can be used while user-named servers are disabled |
| `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS` | git-worker | empty | comma-separated host names, each also on the allowlist: `gitlab.internal,ghe.corp.example` | Allowlisted hosts that may resolve to a private network (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`): a self-managed GitLab or GitHub Enterprise Server inside your network. Every connection to one (git, git-lfs, webhook and token calls) is HTTPS only and pinned to the addresses checked for it; loopback, link-local, cloud metadata, unspecified and multicast addresses stay refused. A host here but not on `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` stops the worker at startup (`ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists <host>, which ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS does not`). Worked example: [Self-hosted GitLab or GitHub Enterprise Server](#self-hosted-gitlab-or-github-enterprise-server) |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS` | git-worker (enforces), api | `enabled` | `enabled` or `disabled` | Whether a Bitbucket Data Center connection may reach the server it names without that host being on the allowlist, private networks included. The API reads it to show Data Center as "turned off on this server" in the provider list. If the worker has `disabled` and the API `enabled`, users fill in the form and the worker then refuses with "An administrator has turned off connecting to Bitbucket Data Center servers by URL." (code `datacenter_servers_disabled`) |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS` | git-worker | empty | comma-separated IPv4/IPv6 CIDRs: `10.20.0.0/16,fd00:1234::/32` | Networks a user-named Data Center server may never resolve into, on top of the built-in refusals. A refused server shows "The server's address is not one this service may reach" (code `remote_address_not_permitted`). A malformed entry stops the worker at startup |
| `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH` | git-worker | empty (system trust store) | absolute path to a PEM file: `/run/git-ca/company-ca.pem` | Extra CA certificates for a server whose certificate comes from your own CA. Everything the worker sends to a provider trusts them: git, git-lfs, and the REST calls that register, check and delete webhooks, on any host. `NODE_EXTRA_CA_CERTS` is not needed. A path that can not be read stops the worker at startup (`ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH points at a file that cannot be read`). Without it, such a server fails as "The repository could not be reached" (code `repository_unreachable`). There is no setting that turns certificate checks off |
| `ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS` | git-worker | empty | comma-separated host names: `127.0.0.1` | **Development only.** Allowlisted hosts that may resolve to loopback, so a git server on the developer's machine can stand in for a provider (`scripts/dev.sh` sets it). The worker refuses to start with it set when `NODE_ENV=production` |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | git-worker | unset | URL: `http://git-egress-proxy:3128` | A forward proxy for the worker's outbound traffic, the usual way to enforce the allowlist at the network layer ([`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md)). git uses them. Calls to a user-named Data Center server or an internal host (`ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`) ignore them: those go straight to the address the worker checked |
| `NODE_USE_ENV_PROXY` | git-worker | unset | `1` | Makes the worker's provider API calls (registering, checking and deleting webhooks) use the proxy variables above. Node ignores `HTTPS_PROXY` without it, so behind a proxy without this, webhooks are never registered (the repository settings say "The provider could not be reached to register a webhook") and repositories keep polling |

#### The channels between the API and the worker

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_WORKER_URL` | api | `http://127.0.0.1:4010` | URL: `https://git-worker:4010` | Where the API reaches the worker's internal endpoint. If it is wrong, every git action in the browser says "The git service is unavailable. Try again shortly." (HTTP 502, code `git_worker_unavailable`). The API sends every short request to this one worker |
| `ASCIIDOCOLLAB_GIT_WORKER_SECRET` | api | empty | random string: `openssl rand -base64 32` | Shared secret the API sends on that channel. Must equal the worker's `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET`. A mismatch looks like an unreachable worker to users (`git_worker_unavailable`); both logs name it, never the secret: the API logs `The git worker refused the API's internal secret. ASCIIDOCOLLAB_GIT_WORKER_SECRET must equal the worker's ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET.`, the worker `Refused an internal git request: its secret does not match.` with `secretSent` saying whether the request carried one at all |
| `ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS` | api | `30000` | milliseconds | How long the API waits for one short request. The pull/push previews contact the remote inside it, so raise it for very slow remotes. A timeout shows as `git_worker_unavailable` |
| `ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS` | api | `300000` | milliseconds | How long the API waits for a request that changes the project or its connection: connecting, discarding and undoing. The worker finishes these whether or not the API still waits; when the wait runs out anyway, the API reads what became of the change and answers that (done, still finishing, or failed; a connect still under way is `connect_unfinished`), and says `git_worker_unavailable` only when the change never began |
| `ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT` / `_KEY` / `_CA` | api | empty | PEM file paths: `/run/pki/api.crt`, `/run/pki/api.key`, `/run/pki/ca.crt` | The API's client certificate for that channel, and the CA it checks the worker against. All empty means plain HTTP, for loopback only |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_HOST` | git-worker | `127.0.0.1` | address: `0.0.0.0` | Where the worker's internal endpoint listens. Leave it on loopback unless the API runs elsewhere; then set the secret and mTLS too |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT` | git-worker | `4010` | port | Port of that endpoint |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET` | git-worker | empty | random string | Secret required on every request; empty disables the check (loopback development only). Requests without it get `401` |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_TLS_CERT` / `_KEY` / `_CLIENT_CA` | git-worker | empty | PEM file paths: `/run/pki/git-worker.crt`, `/run/pki/git-worker.key`, `/run/pki/ca.crt` | The worker's server certificate and the CA client certificates must come from. All empty means plain HTTP |
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL` | git-worker | `http://127.0.0.1:4001` | URL: `https://api:4001` | The API's internal server (the one bound by `ASCIIDOCOLLAB_COLLAB_INTERNAL_HOST`/`_PORT`), asked to renew a guided connection's access token before it runs out (`POST /internal/git/credential-renewal`). That server has no secret: loopback or mTLS decides who may call it. If it is wrong, tokens are not renewed: once one has expired, pulls and pushes fail with "The repository could not be reached" and the worker logs `could not ask the API to renew a git access token`. Nothing is lost; it works again once the URL is fixed |
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_CERT` / `_KEY` / `_CA` | git-worker | empty | PEM file paths | The worker's client certificate for the API's internal server. Required when that server uses mTLS, as in the Docker stack |
| `ASCIIDOCOLLAB_COLLAB_EDIT_URL`, `ASCIIDOCOLLAB_COLLAB_EDIT_SECRET`, `ASCIIDOCOLLAB_COLLAB_EDIT_TLS_CERT` / `_KEY` / `_CA` | api, git-worker | `http://127.0.0.1:4003`, empty | as in [Internal API ↔ collab channel](#internal-api--collab-channel) | The worker reads open documents' live text before a commit, and hands pulled changes to open documents, through collab's internal edit endpoint. Same values as the API's |

#### The worker's queue and identity

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_WORKER_ID` | git-worker | `git-worker` | 1 to 64 letters, digits, `.`, `_`, `-`: `git-worker-2` | This worker's identity. Give every worker that runs at the same time its own, and keep it across restarts. A second process with an identity that is in use exits at startup with `Another git worker is running as "<id>" (ASCIIDOCOLLAB_GIT_WORKER_ID)`. See [Several git workers](#several-git-workers) |
| `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` | git-worker | `4` | positive integer | How many queued operations one worker runs at the same time, each for a different project. See [Concurrent operations](#concurrent-operations) |
| `ASCIIDOCOLLAB_GIT_WORKER_POLL_INTERVAL_MS` | git-worker | `2000` | milliseconds | How long the worker sleeps when the queue is empty. Higher values delay the start of queued operations |
| `ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS` | git-worker | `15000` | milliseconds | How often a running operation, and the worker's identity, are renewed. Keep it well below the next one |
| `ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS` | git-worker | `60000` | milliseconds | How long without a heartbeat before a worker counts as gone. A restarted worker may wait this long before it starts work, and `release-worker` refuses while the worker was seen within it |

#### Limits

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB` | git-worker (the API accepts it but does not use it) | `500` | positive integer, megabytes | Largest repository an import or connect brings in. A bigger one fails with code `repository_too_large`, and the import dialog says "The repository is larger than this server's size limit for imports, so nothing was imported. Ask an administrator to raise the limit (ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB), or import a smaller repository." |
| `ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES` | git-worker (the API accepts it but does not use it) | `10485760` (10 MiB) | positive integer, bytes | Files at or above this size are committed as Git LFS objects |
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX` | api | `30` | integer | Requests per client address per window on each rate-limited git route (import, commit, push, pull, branches, remote branch lookup and similar). Each route counts separately. Over the limit: HTTP 429, code `RATE_LIMITED` |
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW` | api | `60000` | milliseconds | The window for the limit above |

#### Background refresh and webhooks

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED` | git-worker | `true` | `true` or `false` | Whether the worker fetches connected repositories in the background. `false`: "N to pull" only appears after someone presses "Check for updates" |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS` | git-worker | `10000` | milliseconds | Fetch interval for a repository somebody has open; also how often the worker looks for work to schedule |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS` | git-worker | `300000` | milliseconds | Fetch interval for a repository nobody has open |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS` | git-worker | `60000` | milliseconds | How long after the last status read from an open tab a project still counts as open |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY` | git-worker | `4` | positive integer | How many repositories one sweep queues at a time (database work only; the fetches themselves run under `..._MAX_CONCURRENT_OPERATIONS`) |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` | git-worker | empty (webhooks off) | `http(s)://` origin with an optional path, no credentials, query or fragment: `https://docs.example.com` | The address providers deliver push notifications to: `<base>/api/git/webhooks/<provider>/<id>`. Empty: every repository polls, and its settings say "Instant updates are not enabled on this server." If the provider can not reach the address, the hook is registered but no delivery arrives; the repository is still fetched every `..._SAFETY_NET_INTERVAL_MS` |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS` | git-worker | `600000` | milliseconds | Fetch interval for a repository whose webhook is active, to catch a lost delivery |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS` | git-worker | `3600000` | milliseconds | Wait before retrying a refused or failed registration. Rotating the credential retries at once |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS` | git-worker | `3600000` | milliseconds | How often an active webhook is checked to still exist on the provider |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS` | git-worker | `10000` | milliseconds | Timeout of one provider API call |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL` | git-worker | `https://api.github.com` | URL | GitHub's REST API for github.com remotes. Any other GitHub host uses `https://<host>/api/v3` |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL` | git-worker | `https://api.bitbucket.org/2.0` | URL | Bitbucket Cloud's REST API. GitLab and Data Center are called on the remote's own host; a GitLab served under a sub-path (`https://host/gitlab/group/repo.git`) is found there by itself |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES` | api | `2097152` (2 MiB) | positive integer, bytes | Largest delivery accepted; a bigger one gets `413` |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX` | api | `300` | positive integer | Deliveries per client address per window. Providers deliver from a few addresses, so keep it well above your busiest push rate. Over it: `429`, and the provider retries or drops the delivery |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_WINDOW` | api | `60000` | milliseconds | The window for the limit above |

#### Guided OAuth sign-in

`<P>` is `GITHUB`, `GITLAB` or `BITBUCKET` (Bitbucket Cloud). Bitbucket Data Center has no guided
sign-in: Atlassian documents its OAuth tokens for the REST API only, not for git over HTTPS, so a
Data Center connection always uses an HTTP access token.

| Variable | Read by | Default | Format, example | What it does, and what a mistake looks like |
|---|---|---|---|---|
| `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY` | api | empty | base64 of 32 bytes: `openssl rand -base64 32` | Encrypts the `state` parameter of the sign-in. Required as soon as any `..._CLIENT_ID` is set: the API does not start otherwise (`ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY is required once any git.oauth.<provider>.clientId is configured`) |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_ID` | api | empty | the OAuth app's client id | Turns on "Connect with <provider>" for that provider. Empty hides the button; access tokens work either way. Asked for while it is empty: "Guided connect is not available for this provider." (code `oauth_not_configured`) |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_SECRET` | api | empty | the OAuth app's client secret | Used to exchange the code and to renew tokens. Never logged or sent to a browser. A wrong one fails the sign-in: the browser returns to the project settings with `?gitOAuth=failed`, and the API logs `git oauth token exchange failed` |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_REDIRECT_URI` | api | empty | `https://<your domain>/api/git/oauth/<github\|gitlab\|bitbucket>/callback` | Must equal the redirect URI registered with the provider, character for character, and use the host name the browser reaches the API under. A mismatch is refused by the provider before the user returns, or fails the sign-in (`?gitOAuth=failed`, or `/dashboard?gitOAuthError=1` when the return reaches another browser or host; the API logs `git oauth callback rejected` with `reason: browser_mismatch`) |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_SCOPES` | api | GitHub `repo`; GitLab `read_repository write_repository api`; Bitbucket `repository repository:write webhook` | space-separated scopes | The permissions asked for. Setting it **replaces** the whole default. See the scope table under [OAuth (guided connect)](#oauth-guided-connect) |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_AUTHORIZE_URL` | api | GitHub `https://github.com/login/oauth/authorize`; GitLab `https://gitlab.com/oauth/authorize`; Bitbucket `https://bitbucket.org/site/oauth2/authorize` | URL | Where the browser is sent to sign in. Point it at a self-managed GitLab (`https://gitlab.example.com/oauth/authorize`) to sign in there instead of gitlab.com |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_TOKEN_URL` | api | GitHub `https://github.com/login/oauth/access_token`; GitLab `https://gitlab.com/oauth/token`; Bitbucket `https://bitbucket.org/site/oauth2/access_token` | URL | Where the API exchanges the code and renews tokens. The **API** calls it, not the worker, so the API needs outbound HTTPS to it |

### Egress allowlist

The worker refuses to contact a remote unless all of these hold:

1. The remote is `https://`. A plain `http://` remote is refused before anything is sent ("Use an
   https:// address", code `remote_requires_https`), except on the machine itself during
   development.
   Nor does its URL name a user or a password (`https://user:token@host/...`): a credential
   reaches git only through `GIT_ASKPASS`, so such a URL is refused when it is typed and, for a
   connection stored before that, before anything is sent (code `remote_url_has_credentials`; an
   owner disconnects and connects again with the address alone).
2. Its host is on `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` (exact, case-insensitive match).
3. Every address the host resolves to is public. Private (`10/8`, `172.16/12`, `192.168/16`,
   `100.64/10`, `fc00::/7`), loopback, link-local and cloud metadata addresses are refused, even
   for an allowlisted host. This stops a DNS answer from turning an allowed name into a path to
   your internal network. The one exception is a host an administrator also lists on
   `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`: it may resolve to a private network (never to loopback,
   link-local, a cloud metadata address, unspecified or multicast), and every connection to it is
   pinned to the addresses checked (next section).

Refusal 2 reaches the user as `remote_host_not_allowed`: "This server is not allowed to reach
`<host>`. Ask an administrator to add the host to the git egress allowlist." Refusal 3 for a host
that is on the list is `remote_host_private_address`, which names the internal-hosts setting
instead. A host that does not resolve at all is "The repository could not be reached"
(`repository_unreachable`).

Redirects to another host are never followed. Enforce the same list at the network layer as well,
so a compromised worker can not bypass the check:
[`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md) has docker-compose and
Kubernetes fragments.

#### Self-hosted GitLab or GitHub Enterprise Server

Paste the repository's HTTPS clone URL, then choose **GitLab** or **GitHub** in the dialog. The
address of a self-hosted server does not say which product runs it, so the provider select empties
and the dialog waits for your choice rather than assuming GitHub. Only `github.com`, `gitlab.com`,
`bitbucket.org` and a Bitbucket Data Center `/scm/` clone URL are recognized from the URL.

**On a public address.** Add the host to the allowlist on the worker and the API:

```sh
ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS=github.com,gitlab.com,bitbucket.org,gitlab.example.com
```

**On your internal network: a worked example.** GitLab runs at `https://gitlab.internal`, which
your DNS resolves to `10.0.12.7`, with a certificate issued by your company CA.

```sh
# docker/.env (or the worker's environment). The allowlist is read by the API too.
ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS=github.com,gitlab.com,bitbucket.org,gitlab.internal
# The worker may reach gitlab.internal on a private address.
ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS=gitlab.internal
# The company CA, as a PEM file. In the Docker stack: put it in docker/git-ca/.
ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH=/run/git-ca/company-ca.pem
# Optional: deliver pushes as they happen. gitlab.internal must be able to reach this address.
ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL=https://docs.example.com
```

Then restart the worker (`docker compose -f docker/docker-compose.prod.yml up -d`). A user
connects `https://gitlab.internal/docs/handbook.git` with provider GitLab and an access token.
What the worker does with it:

- It resolves `gitlab.internal` once per operation and checks every address: `10.0.12.7` is a
  private address, which this host may use. Loopback, link-local (`169.254.0.0/16`, including the
  cloud metadata endpoint `169.254.169.254`, and `fe80::/10`), unspecified, multicast and the cloud
  host-service addresses listed under [Bitbucket Data Center](#bitbucket-data-center-self-hosted)
  stay refused ("The server's address is not one this service may reach",
  `remote_address_not_permitted`).
- Every connection goes to the checked address, so a later DNS answer can not redirect it: git
  through `http.curloptResolve` and the worker's loopback CONNECT proxy, git-lfs through the
  worker's gateway (GitLab must serve large files from `gitlab.internal` itself, not from an
  object store on another host), and the webhook calls and token checks through a pinned HTTPS
  connection. These connections do not use `HTTPS_PROXY`: the worker needs a direct route to
  `10.0.12.7` (allow it in the network-layer policy,
  [`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md)).
- HTTPS only, certificate verification always on, against the system CAs plus
  `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`.

Without `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`, the same connection is refused with
"gitlab.internal resolves to a private network address. … ask them to add it there."
(`remote_host_private_address`). Listing a host there trusts whoever controls its DNS records to
point it only at servers you mean: unlike a user-named Data Center server, no probe checks what
answers. List only hosts whose DNS you control.

More about self-hosted servers:

- **Webhooks** call the remote's own host: GitLab at `/api/v4`, GitHub Enterprise at `/api/v3`.
  A GitLab served under a sub-path (`https://example.com/gitlab/group/repo.git`, API at
  `https://example.com/gitlab/api/v4`) is found by itself: when the root answers 404 the worker
  asks each possible split of the path, once. The server must be able to reach
  `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL`; the repository settings say when no delivery has
  arrived (see [Live updates by provider webhook](#live-updates-by-provider-webhook)).
- **Guided OAuth** works against one server per provider: setting
  `ASCIIDOCOLLAB_GIT_OAUTH_GITLAB_AUTHORIZE_URL` and `..._TOKEN_URL` to your GitLab replaces
  gitlab.com for guided sign-in. The **API** calls the token URL, so it needs a route to the
  server. Access tokens work for both either way.
- GitHub Enterprise Server is not a separate provider and has not been tested against a real
  server. git authenticates with the token exactly as on github.com.

### Bitbucket Data Center (self-hosted)

A Data Center server has no fixed host, so each connection names its own: the server is read from
the repository's clone URL, everything before `/scm/`. The repository URL must be an
`/scm/PROJECT/repo.git` URL, for example
`https://bitbucket.example.com:7990/bitbucket/scm/PROJECT/repo.git` (server
`https://bitbucket.example.com:7990/bitbucket`). The server URL is stored with the credential and
recorded in the audit log on connect, import, initialize and credential rotation.

There are two ways to let users reach Data Center servers.

**User-named servers (the default, `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=enabled`).** No
allowlist entry is needed, and the server may be on a private network:

```sh
# Nothing to set for https://bitbucket.example.com:7990 at 10.0.0.5.
# Fence off networks users must never reach through this, for example:
ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS=10.0.20.0/24,10.0.30.0/24
```

The worker contains each such connection:

- It applies to provider `bitbucket-datacenter` only, to the exact host and port of the stored server
  URL, and to operations on that connection only.
- The host is resolved once. Loopback, link-local (`169.254.0.0/16`, the cloud metadata endpoint,
  and `fe80::/10`), unspecified, multicast and reserved addresses are always refused, including
  IPv4 embedded in IPv6. So are the deny CIDRs, and the cloud host-service addresses that sit in
  ranges otherwise allowed: AWS `fd00:ec2::254` (IPv6 metadata) and `fd00:ec2::253` (IPv6 DNS), GCP
  `fd20:ce::254`, Oracle Cloud `fd00:c1::a9fe:a9fe`, Azure's WireServer `168.63.129.16` and Alibaba
  Cloud `100.100.100.200`. Private (RFC 1918, `100.64.0.0/10`, `fc00::/7`) and public addresses are
  allowed. A refused address: "The server's address is not one this service may reach"
  (`remote_address_not_permitted`).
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
  fails with "The server at that address didn't identify itself as Bitbucket Data Center."
  (`not_bitbucket_datacenter_server`); the server's answer is never shown.

> **Residual risk.** With the switch enabled, anyone who may connect a repository can make the
> worker open HTTPS connections to any internal host and port outside the deny list. The probe goes
> first and sends no credentials, but the error codes still reveal whether something answers there
> and whether it looks like Bitbucket. The probe recognises Bitbucket by the shape of its answer; it
> cannot tell a real server from an impostor that copies it, though an impostor only receives the
> token its own user typed. A user-named Data Center server is reached through the worker's own
> pinning proxy and gateway, never through a deployment forward proxy (`HTTPS_PROXY` is ignored for
> it); the network-layer policy must therefore let the worker reach that server directly. Only the
> cloud host-service addresses listed above are refused by exact address; a provider that adds
> another one inside a private range is reachable until you add it to the deny list. Keep the
> network-layer policy ([`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md))
> as the outer bound, list sensitive internal ranges in
> `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`, or switch user-named servers off.

**Approved servers only (`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled`).** Set it on the
worker **and** the API, and allowlist each server:

```sh
ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled
ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS=github.com,gitlab.com,bitbucket.org,bitbucket.example.com
```

The ordinary allowlist rules then apply, so the server must resolve to a **public** address. No
probe is made. A server that is not on the list is refused with "An administrator has turned off
connecting to Bitbucket Data Center servers by URL. Ask them to allow this server."
(`datacenter_servers_disabled`). The provider list in the dialogs says "This server reaches only
the Bitbucket Data Center servers an administrator has approved." while the allowlist names a host
other than the hosted providers', and "turned off on this server" when it names none. A Data
Center server on a private network can only be used with the switch enabled.

**Tokens.** Data Center connections use **HTTP access tokens**. A *personal* token authenticates as
its owner, so the forms ask for that account's username (sent as the git username); a *project* or
*repository* token needs no username (git sends `x-token-auth`). Bitbucket Cloud (`bitbucket.org`)
never needs a username: API tokens and access tokens all authenticate as `x-token-auth` for git, and
as `Authorization: Bearer` for the REST API. App passwords are not supported.

### TLS trust

Certificate verification is always on: the worker pins `http.sslVerify=true` in git's command-line
config and strips `GIT_SSL_NO_VERIFY` from git's environment, and there is deliberately **no**
setting that disables it. A remote presenting an untrusted certificate fails as
`repository_unreachable`; trust its CA with `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH` instead. The bundle
covers every TLS connection the worker makes to a provider: git, git-lfs, and the webhook and token
REST calls. In the Docker stack, put the PEM file in `docker/git-ca/` and set `/run/git-ca/<file>`.

### Credential encryption

`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` is a dedicated key, separate from the session
encryption key, so a leak of one does not expose the other. Access tokens and OAuth tokens are stored
encrypted and decrypted only inside the worker, at the moment an operation needs them. The worker
hands the token to `git` through `GIT_ASKPASS`: never as a command-line argument, never in a remote
URL, never in `.git/config` or a log line. The API needs the key too: it encrypts what users enter,
and it checks webhook deliveries against secrets stored with it. `generate-secrets.sh` never rotates
it.

### Repository size and Git LFS

An import or connect whose repository is larger than `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB` fails with
`repository_too_large` instead of filling the worker's disk or memory. A staged file at or over
`ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES` is committed as a Git LFS object.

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

### The internal channel to the git worker

The API reaches the worker for short operations (status, stage, unstage, commit, connect, branches,
history, diff, blame, conflict resolution, pull/push previews). On one host with the defaults, both
sides use loopback and need nothing. Once they run on separate hosts or containers, set
`ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_HOST`, the shared secret on both sides and mTLS, as the Docker
stack does. Whatever goes wrong on this channel (worker down, wrong URL, wrong secret, certificate
refused, timeout) reaches users as "The git service is unavailable. Try again shortly."

### Concurrent operations

Imports, pulls, pushes, branch switches and background fetches are queued, and the git worker runs
several of them side by side, so one project's large import does not hold up everybody else's pull.
A single project never has more than one active operation, whatever
`ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` is set to. Raise it when many projects wait for
each other and the worker has CPU, disk and network to spare; lower it on a small host. On shutdown
the worker claims nothing more and waits for the operations it is running (the Docker stack gives it
60 seconds).

### Several git workers

One worker is enough for most installs, and it needs no identity setting. More workers can run side
by side against one database and one storage, each with its own `ASCIIDOCOLLAB_GIT_WORKER_ID`.
The API sends every short request to the single worker at `ASCIIDOCOLLAB_GIT_WORKER_URL`; the
others only take queued operations.

**Why identities exist.** A running operation is only ever resumed by the identity that started it,
and a project a worker holds for a short action (a commit, a stage, a discard) is only ever taken
back by that identity. Another worker, or the API, that finds either without a heartbeat can not
tell a crashed worker from a suspended one (a paused container, a machine asleep), and a suspended
worker that resumes would write over whatever happened since. Until the worker is back, git actions
on that project are refused as busy (`409 git_operation_in_progress`; the browser says another git
operation is still running).

**The lifecycle.**

- **Start.** The worker records its identity in the database before it claims anything, and renews
  it every `ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS`. If the identity was renewed recently
  (the process crashed a moment ago, or another one runs), it logs `another process ran under this
  identity until recently; waiting to see whether it still runs` and watches for up to
  `ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS` (60 s). If the identity is still being
  renewed, it exits with `Another git worker is running as "<id>"`. Otherwise it logs `running under
  its identity` and resumes its own unfinished operations.
- **Restart.** Keep the identity. A restarted worker picks up its own unfinished operations. After
  a clean stop it starts at once; after a crash it may wait up to 60 s first.
- **While it runs.** If a renewal finds the identity taken by another process, or released, the
  worker logs `another process has taken over this identity, or it was released; stopping at once`
  and exits.
- **Clean stop.** The worker finishes or records what it was doing and removes its identity row.
- **Removed for good (scaled down, machine gone).** Projects it was in the middle of stay locked
  until you release the identity with `release-worker`.

**Rules that follow.**

- One identity per process, and never the same identity on two processes or two machines at once.
- Do not scale the worker with replicas (`docker compose --scale`, a Kubernetes Deployment with
  `replicas > 1`): the copies share one identity, and every copy but one exits. Add a separate
  service per worker instead, each with its own identity.
- On Kubernetes, use a StatefulSet and set the identity from the pod name, which stays the same
  across restarts. A Deployment gives each restarted pod a new name, so every restart leaves the old
  identity's projects locked until you release it.

**Releasing a worker that will not come back.** First make sure it is stopped: its container
removed, or its machine off. A paused or unreachable worker is not stopped. Then, from wherever a
worker could run (the command reads the same database settings):

```bash
node dist/release-worker.js <worker id>                                   # lists what it holds, changes nothing
node dist/release-worker.js <worker id> --the-worker-is-stopped-for-good  # releases it
```

With Docker: `docker compose -f docker/docker-compose.prod.yml run --rm git-worker node
dist/release-worker.js <worker id> --the-worker-is-stopped-for-good`.

The command logs what the identity holds (running operations and project leases). Without the flag
it changes nothing and exits with `1`. With the flag it refuses, changes nothing and exits with `1`
while the identity was renewed within `ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS` ("Refused:
worker ... still runs"); stop the worker, wait that long, and run it again. A wrong command line or
an identity that is not valid exits with `2`. On success it exits with `0`: the next worker to look
resumes the released operations, and the projects the worker held are free at once.

### Background remote refresh

The git worker fetches each connected repository in the background so the editor can show "N to
pull" without anyone pressing "Check for updates".

The interval is **per repository, never per viewer**: the worker reads the repository's last fetch
from the operation history before queuing another, so ten members with the project open still cause
one fetch per interval, and a manual "Check for updates" counts as that interval's fetch. Repeated
failures back off. Browsers never queue a fetch on a timer; they only re-read the result, once per
tab, and not while the tab is hidden. At the 10 s default an open repository costs about 360 fetches
an hour against the provider — well inside GitHub's, GitLab's and Bitbucket's limits for one token,
but raise the interval if many repositories share one token. A repository with an active provider
webhook skips both intervals and is fetched only when a push arrives, plus a safety-net fetch every
10 minutes. Open-project tracking lives in the worker that serves the internal channel; other
workers treat every repository as idle.

### Live updates by provider webhook

Polling is the fallback. Where the provider allows it, the git worker registers a **push webhook** on
the repository, and the provider tells the API about each push within seconds. The repository is then
fetched on the next scheduler sweep (at most 10 s later), and background polling for it drops to the
safety-net interval. Webhooks are **off** until `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` is set on
the worker.

What it needs:

- **The API's `/api/git/webhooks/` path reachable from the provider**, over HTTPS. The endpoint takes
  no session; each delivery is checked against a random per-repository secret, stored encrypted with
  `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`. Every refused delivery gets the same `401`. Behind
  a reverse proxy, set `ASCIIDOCOLLAB_API_TRUST_PROXY` so the rate limit keys on the real client
  address.
- **The provider API hosts reachable at the network layer**: `api.github.com` and
  `api.bitbucket.org` are hosts git itself never contacts. GitLab, GitHub Enterprise and Data
  Center use the remote's host. Do not add the API hosts to `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`.
  Behind a forward proxy, set `NODE_USE_ENV_PROXY=1` on the worker. See
  [`docker/git-worker-egress-policy.md`](docker/git-worker-egress-policy.md).
- **A token allowed to manage webhooks.** Without the permission, registration is refused, the
  repository keeps polling, and the repository settings say why:
  - GitHub: admin rights on the repository, plus a classic token or OAuth token with `repo` (or the
    narrower `admin:repo_hook`) or a fine-grained token with "Webhooks" read and write.
  - GitLab: the Maintainer or Owner role, plus a token with the `api` scope.
  - Bitbucket Cloud: a repository or workspace access token with the webhook permission, or an
    API token (tied to an Atlassian account) with the `read:webhook:bitbucket`,
    `write:webhook:bitbucket` and `delete:webhook:bitbucket` scopes. The worker sends API tokens as
    `Bearer`, which Atlassian documents as not needing the account email.
  - Bitbucket Data Center: an HTTP access token with repository admin permission.

  Guided OAuth asks for webhook management by default (see the scope table below), so an OAuth
  connection gets live updates as long as the signed-in account has the role above. A repository
  connected through OAuth before the scope was added, or one whose user declined it, holds a token
  that cannot register a webhook: it keeps polling, and the repository settings suggest
  disconnecting and reconnecting with the provider's sign-in to grant the permission.

What the repository settings show while a repository polls:

| Shown | Cause |
|---|---|
| Instant updates are not enabled on this server. | `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` is empty |
| The provider refused to register a webhook with this token. | The token or the account lacks the permission listed above |
| The provider rejected the webhook registration. | The provider refused for another reason, for example a callback address it will not deliver to |
| The provider could not be reached to register a webhook; it will be retried. | No route to the provider API: network policy, or a proxy without `NODE_USE_ENV_PROXY=1` |
| This server is not allowed to reach the provider's API. | The API host resolved to a private or otherwise refused address |
| Instant updates are not available for this remote. | The remote URL has a shape the provider's hook API can not be derived from |
| The repository has too many webhooks to check for an existing one, so none was added. | Remove unused hooks on the provider |

When the provider explained a refusal in its answer, the settings add a line with the provider's
own words, for example `The provider said: “url: Not an allowed webhook destination: not a publicly
routable URL”` (Bitbucket will not deliver to `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` because its
host resolves to a private address). A field-level error (Bitbucket's `error.fields`, GitHub's
`errors`, GitLab's `message` object) is shown in place of the generic sentence around it, such as
"Bad request" or "Validation Failed". The worker logs the same text as `providerDetail`, with the
project and the reason, on every failed attempt. Before it is stored or logged, control characters are removed, the token and the webhook
secret are replaced with `[redacted]`, and the text is cut to 300 characters.

A registered webhook is not taken on trust. The settings show:

| Shown | When |
|---|---|
| Webhook registered — waiting for its first delivery. Until one arrives, remote changes are checked periodically. | The provider accepted the webhook, but no verified delivery has arrived yet |
| Remote changes arrive instantly through a provider webhook. Last delivery: <time>. | Verified deliveries arrive. The worker records the time of each one |
| Webhook registered, but a recent remote change arrived without its delivery, so updates arrive by periodic check. | A fetch found the remote branch moved, no verified delivery had arrived since the fetch before it, and none arrived in the two minutes after. The next delivery or registration clears it |

If the "waiting" or "without its delivery" line persists, look at the hook's recent deliveries on
the provider. The usual causes are a public base URL the provider cannot resolve or reach, a proxy
in front of the API that does not forward `/api/git/webhooks/`, and a TLS certificate the provider
does not trust.

Registration is single-flight per repository across worker processes (a short claim on the
webhook row), and before creating a hook the worker lists the repository's hooks and adopts one
already pointing at this repository's callback URL, deleting any duplicates, so a crash between
the provider call and saving its id never leaves a second hook behind. Deleting a project removes
its hook too: the API records the hook for removal before the project is deleted (deletion never
waits on the provider), and the worker deletes it on its next sweep, retrying with back-off.

### OAuth (guided connect)

To turn on "Connect with <provider>":

1. Register an OAuth application with the provider. Its callback (redirect) URL is
   `https://<your domain>/api/git/oauth/<github|gitlab|bitbucket>/callback`. The Docker stack sets
   `..._REDIRECT_URI` to exactly that.
2. Set `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_ID`, `..._CLIENT_SECRET`, `..._REDIRECT_URI` and
   `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY` on the API, and restart it.

Example for GitHub:

```sh
ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY=<openssl rand -base64 32>
ASCIIDOCOLLAB_GIT_OAUTH_GITHUB_CLIENT_ID=Iv1.0123456789abcdef
ASCIIDOCOLLAB_GIT_OAUTH_GITHUB_CLIENT_SECRET=<from the OAuth app>
ASCIIDOCOLLAB_GIT_OAUTH_GITHUB_REDIRECT_URI=https://docs.example.com/api/git/oauth/github/callback
```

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

#### Renewing access tokens

GitLab and Bitbucket Cloud let the access token of a guided connection expire after two hours and hand
out a refresh token to obtain the next one with. Both are stored encrypted with
`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`. Before it uses a token with less than five minutes left,
the git worker asks the API to renew it (`ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL`): the API holds
the client secrets, which the worker never needs, and the new token goes to the database, never over
that channel. Nothing has to be configured while both run on one host with the default ports.

When a provider refuses to renew a token (the user withdrew the access, or Bitbucket's refresh token
lay unused for three months), the repository shows "The connection to the git provider has
expired." (`connection_expired`), and an owner has to disconnect and connect it again or rotate the
credential to an access token. When the API or the provider can not be reached, nothing changes and
the operation fails as `repository_unreachable`; it works again once they can. Keep `..._CLIENT_ID`,
`..._CLIENT_SECRET`, `..._TOKEN_URL` and `..._REDIRECT_URI` set for as long as guided connections
exist: without them tokens cannot be renewed. A connection made by a version that did not store
refresh tokens has to be made once more.

### When something goes wrong

What users see, keyed by the error code the API returns (the browser's network tab and the API log
show the code):

| Code | Users see | Check |
|---|---|---|
| `git_worker_unavailable` | The git service is unavailable. Try again shortly. | The worker runs; `ASCIIDOCOLLAB_GIT_WORKER_URL`; the secret on both sides; the mTLS files; `ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS` and `ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS` for slow remotes |
| `connect_unfinished` | The repository is still being connected. This page shows it as soon as that is done; there is no need to connect again. | Nothing to fix: the API stopped waiting (`ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS`) while a worker still held the project for that connect. The settings page updates itself once the worker lets go |
| `remote_host_not_allowed` | This server is not allowed to reach `<host>`. Ask an administrator to add the host to the git egress allowlist. | The host is on the worker's `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` |
| `remote_host_private_address` | `<host>` resolves to a private network address. This server reaches a private network only for hosts an administrator lists as internal git servers (ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS); ask them to add it there. | The host is allowlisted but resolves to a private address: list it on `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS` if it is your server, or fix its DNS |
| `remote_requires_https` | The remote URL starts with http:// ... | Use the `https://` clone URL |
| `remote_url_has_credentials` | The remote URL contains a user name or password ... | Give the clone URL without the `user@` or `user:password@` part; the token goes in its own field. A connection stored with one is disconnected and connected again |
| `remote_address_not_permitted` | The server's address is not one this service may reach ... | A user-named Data Center server or an internal host resolved to loopback, link-local, a cloud service address or (Data Center) a deny CIDR |
| `datacenter_servers_disabled` | An administrator has turned off connecting to Bitbucket Data Center servers by URL ... | `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`, and the allowlist |
| `not_bitbucket_datacenter_server` | The server at that address didn't identify itself as Bitbucket Data Center. | The URL points at the Data Center server, and `/rest/api/1.0/application-properties` answers without login |
| `repository_unreachable` | The repository could not be reached ... | DNS, network policy, the CA bundle, the provider's status; for guided connections, token renewal |
| `authentication_failed` | The token was rejected ... | The token, its expiry, and for a Data Center personal token the username |
| `remote_access_denied` | The token is valid but doesn't have access to this repository ... (on a connected repository: ... lacks permission for this — a push needs write access ...) | The token's repository permissions; for a refused push, write access (GitLab "You are not allowed to upload code", GitHub "Permission to … denied", Bitbucket's scope and permission refusals) |
| `remote_push_denied` | The token can read this repository but may not push to it ... | Connecting and rotating a credential ask the host, by a dry-run push that sends nothing, whether the token may write; a read-only token is refused (the credential in use stays). Give the token write access |
| `remote_repository_not_found` | No repository was found at this URL, or the token can't see it. ... | The URL, and that the token can see the repository. Bitbucket Cloud answers git with 401 for a repository that does not exist even to a valid token, so the worker asks Bitbucket's REST API (`ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL`) and reports a 404 there as this |
| `connection_expired` | The connection to the git provider has expired ... | The provider refused to renew a guided token; reconnect |
| `repository_too_large` | The repository is larger than this server's size limit for imports ... | `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB` |
| `oauth_not_configured` | Guided connect is not available for this provider. | `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_ID` |
| `RATE_LIMITED` (429) | Too many ... | `ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX` / `_WINDOW` |
| `git_operation_in_progress` (409) | Another git operation is still running ... | Normal while an operation runs. If it never clears, a worker identity holding the project is gone: see [Several git workers](#several-git-workers) |

Startup refusals, in the process log:

| Process | Message | Fix |
|---|---|---|
| api | `git.credentialEncryptionKey: must not be empty` (or `must be a base64-encoded 32-byte string`) | Set `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` |
| api | `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY is required once any git.oauth.<provider>.clientId is configured` | Set the state key, or clear the client ids |
| git-worker | `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set. ...` or `... must be 32 bytes, base64-encoded ...` | Set the same key as the API's |
| git-worker | `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists <host>, which ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS does not. ...` | Add the host to the allowlist, or remove it from the internal hosts |
| git-worker | `ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS is a development-only setting and must be empty when NODE_ENV=production.` | Remove it |
| git-worker | `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH points at a file that cannot be read: <path>` | Mount the file, fix the path or the permissions |
| git-worker | `Another git worker is running as "<id>" (ASCIIDOCOLLAB_GIT_WORKER_ID)` | Give this process its own identity, or stop the other one |
| git-worker | a configuration error naming a setting (for example `userDataCenterDenyCidrs: must be a list of IPv4/IPv6 CIDR blocks`) | Fix that value |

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
