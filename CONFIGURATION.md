# Configuration reference

Every setting has a secure default, so a local install needs almost none of this.
Copy `.env.example` to `.env.local` and override what you need — `.env.example`
carries the full list with inline descriptions.

If you are deploying with Docker, most of this is handled for you: see
[`docker/README.md`](docker/README.md), where `generate-secrets.sh` produces the
secrets and the compose file derives the URLs from your domain.

---

## Required for any real deployment

| Variable                                      | Purpose                                                              |
|-----------------------------------------------|----------------------------------------------------------------------|
| `ASCIIDOCOLLAB_DATABASE_URL`                  | PostgreSQL connection string                                         |
| `ASCIIDOCOLLAB_AUTH_SESSION_SECRET`           | Cookie signing secret (`openssl rand -base64 32`)                    |
| `ASCIIDOCOLLAB_AUTH_SESSION_ENCRYPTION_KEY`   | Session encryption key (`openssl rand -base64 32`)                   |
| `ASCIIDOCOLLAB_API_FRONTEND_URL`              | Address people open the app on ([Public address](#public-address))   |
| `ASCIIDOCOLLAB_AUTH_EMAIL_FROM`               | From address for outbound email; the API refuses to start without it |
| `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` | Encryption key for stored git tokens (`openssl rand -base64 32`)     |
| `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`         | Shared by the API and the MCP server (`openssl rand -base64 32`)     |

The API refuses to start without `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`, even if nobody uses git sync. The git
worker needs the same value. See [Git repository sync](#git-repository-sync).

In production the API and the MCP server both refuse to start without `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, even while
agents are switched off. Give both the same value: at least 32 printable characters, without spaces. See [AI assistants](#ai-assistants).

## Public address

**With Docker**, you give the domain to `generate-secrets.sh`, which stores it as `ADC_DOMAIN` in `docker/.env`. The
compose file works out the other addresses from it.

```bash
./docker/generate-secrets.sh --domain docs.example.com --acme-email ops@example.com
docker compose -f docker/docker-compose.prod.yml up -d
```

To change the domain later, run the same two commands. The script keeps your secrets, and you don't rebuild the web
image. If you use any of these, change them yourself:

- the redirect URI registered with each OAuth provider ([OAuth](#oauth-guided-connect));
- `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` in `docker/.env` ([webhooks](#live-updates-by-provider-webhook));
- `ASCIIDOCOLLAB_AUTH_EMAIL_FROM` in `docker/.env`, if the sender is on the old domain.

**Without Docker**, set each address:

| Variable                         | Read by          | Value for `https://docs.example.com`                                            |
|----------------------------------|------------------|---------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_API_FRONTEND_URL` | api and collab   | `https://docs.example.com`                                                      |
| `NEXT_PUBLIC_API_URL`            | web, at build    | `same-origin`, or the API's own URL when it has one                             |
| `NEXT_PUBLIC_COLLAB_URL`         | web, at build    | `same-origin`, or the collab server's own `wss://` URL when it has one          |
| `INTERNAL_API_URL`               | web, at run time | The address the web server itself reaches the API on, such as `http://api:4000` |

Links in emails start with `ASCIIDOCOLLAB_API_FRONTEND_URL`. The API refuses changes sent from a page on any other
address. The collab server refuses connections from one too. `ASCIIDOCOLLAB_COLLAB_ALLOWED_ORIGINS` replaces that
address for the collab server only, so leave it empty unless you need that.

If `NEXT_PUBLIC_COLLAB_URL` is not set, the web app uses `ws://localhost:4002`. The production image is built with
`same-origin`.

With `same-origin`, the browser calls the address of the page it has open, so a reverse proxy has to serve everything
there. Send `/api*`, `/auth*`, `/admin*`, `/projects*`, `/oauth*` and `/.well-known/oauth-*` to the API,
`/mcp*` to the [MCP server](#mcp-server), `/collab*` to the collab server with the `/collab` prefix removed, and the rest
to the web app. `docker/Caddyfile` does this. Never route `/agent/v1` or `/internal`: the MCP server calls them on the
API directly, and nothing else may. Set `INTERNAL_API_URL` too, because the web
server has no open page to take an address from.

If the API has its own address instead, also set `ASCIIDOCOLLAB_API_CORS_ORIGINS` to `https://docs.example.com`, so that
browsers let the app call it.

## Real-time collaboration

The web client connects directly to the collaboration WebSocket server.

| Variable                                        | Purpose                                                                                   |
|-------------------------------------------------|-------------------------------------------------------------------------------------------|
| `NEXT_PUBLIC_COLLAB_URL`                        | WebSocket URL of the collab server, set at build time ([Public address](#public-address)) |
| `ASCIIDOCOLLAB_COLLAB_ALLOWED_ORIGINS`          | Comma-separated Origins that may connect (default: `ASCIIDOCOLLAB_API_FRONTEND_URL` only) |
| `ASCIIDOCOLLAB_COLLAB_MAX_PAYLOAD_BYTES`        | Maximum size of a single inbound collaboration message                                    |
| `ASCIIDOCOLLAB_COLLAB_MAX_CONNECTIONS_PER_USER` | Concurrent WebSocket connections allowed per user                                         |
| `ASCIIDOCOLLAB_COLLAB_MAX_ROOMS_PER_USER`       | Distinct documents a user may have open at once                                           |
| `ASCIIDOCOLLAB_COLLAB_CONNECT_RATE_PER_MIN`     | New connections accepted per user per minute                                              |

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
startup with a configuration error that names the setting. Names ending in `_MS` are in
milliseconds, and lists are separated by commas.

#### Keys and storage

| Variable                                      | Read by                 | Default                   | Purpose                                                                          |
|-----------------------------------------------|-------------------------|---------------------------|----------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` | api, git-worker         | none                      | Encrypts stored credentials. See [Credential encryption](#credential-encryption) |
| `ASCIIDOCOLLAB_STORAGE_PATH`                  | api, collab, git-worker | `./storage`               | Project files and git working trees. The same directory for all three            |
| `ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT`       | git-worker              | `./storage-git-conflicts` | Versions kept for conflicts and for undoing a pull (see below)                   |
| `ASCIIDOCOLLAB_DATABASE_URL`                  | api, collab, git-worker | none                      | The shared database, such as `postgresql://user:pass@host:5432/db`               |
| `TMPDIR`                                      | git-worker              | system temp               | Directory for scratch clones                                                     |

`ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT` holds the conflicting versions captured by a pull or switch, and
the undo snapshot of the last pull. It must be **outside** the project directories in
`ASCIIDOCOLLAB_STORAGE_PATH`: inside one, a pull would commit it and an import would delete it.
Nothing checks this at startup. Back it up with the database and the storage.

The Docker image sets it to `/data/git/conflicts` and `TMPDIR` to `/data/git/tmp`. Both are on the
worker's volume; scratch clones need it because the image's root file system is read-only. A worker
exits at startup when the database refuses its password.

#### Which servers the worker may reach

| Variable                                       | Read by         | Default                               | Purpose                                                                                                         |
|------------------------------------------------|-----------------|---------------------------------------|-----------------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`       | api, git-worker | `github.com,gitlab.com,bitbucket.org` | Hosts a remote may be on. See [Egress allowlist](#egress-allowlist)                                             |
| `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`             | git-worker      | empty                                 | Allowlisted hosts that may be on a private network ([example](#self-hosted-gitlab-or-github-enterprise-server)) |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`    | api, git-worker | `enabled`                             | `enabled` or `disabled`: whether users may name a [Data Center server](#bitbucket-data-center-self-hosted)      |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS` | git-worker      | empty                                 | Networks a user-named Data Center server may never be on, such as `10.20.0.0/16,fd00:1234::/32`                 |
| `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`             | git-worker      | empty (system trust store)            | PEM file with your own CA certificates. See [TLS trust](#tls-trust)                                             |
| `ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS`  | git-worker      | empty                                 | **Development only.** Allowlisted hosts that may be on this machine, such as `127.0.0.1`                        |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`        | git-worker      | unset                                 | Forward proxy for outbound traffic. See [Forward proxy](#forward-proxy)                                         |
| `NODE_USE_ENV_PROXY`                           | git-worker      | unset                                 | `1` sends webhook calls through that proxy too                                                                  |

`ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS` lets a git server on the developer's machine stand in for a
provider; `scripts/dev.sh` sets it. The worker refuses to start with it when `NODE_ENV=production`.

#### The channels between the API and the worker

See [The internal channel to the git worker](#the-internal-channel-to-the-git-worker).

| Variable                                                             | Read by         | Default                 | Purpose                                                                                    |
|----------------------------------------------------------------------|-----------------|-------------------------|--------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_URL`                                       | api             | `http://127.0.0.1:4010` | Where the API reaches the worker, such as `https://git-worker:4010`                        |
| `ASCIIDOCOLLAB_GIT_WORKER_SECRET`                                    | api             | empty                   | Shared secret the API sends. Must equal the worker's `..._INTERNAL_SECRET`                 |
| `ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS`                                | api             | `30000`                 | How long the API waits for one short request                                               |
| `ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS`                         | api             | `300000`                | How long the API waits for connecting, discarding and undoing                              |
| `ASCIIDOCOLLAB_GIT_WORKER_TLS_CERT` / `_KEY` / `_CA`                 | api             | empty                   | The API's client certificate, and the CA it checks the worker against                      |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_HOST`                             | git-worker      | `127.0.0.1`             | Address the worker listens on                                                              |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_PORT`                             | git-worker      | `4010`                  | Port the worker listens on                                                                 |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET`                           | git-worker      | empty                   | Secret required on every request. Empty turns the check off                                |
| `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_TLS_CERT` / `_KEY` / `_CLIENT_CA` | git-worker      | empty                   | The worker's server certificate, and the CA client certificates must come from             |
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_URL`                          | git-worker      | `http://127.0.0.1:4001` | The API's internal server, asked to [renew access tokens](#renewing-access-tokens)         |
| `ASCIIDOCOLLAB_GIT_WORKER_API_INTERNAL_TLS_CERT` / `_KEY` / `_CA`    | git-worker      | empty                   | The worker's client certificate for the API's internal server                              |
| `ASCIIDOCOLLAB_COLLAB_EDIT_URL`                                      | api, git-worker | `http://127.0.0.1:4003` | Collab's edit endpoint. See [Internal API ↔ collab channel](#internal-api--collab-channel) |
| `ASCIIDOCOLLAB_COLLAB_EDIT_SECRET`                                   | api, git-worker | empty                   | Shared secret for that endpoint                                                            |
| `ASCIIDOCOLLAB_COLLAB_EDIT_TLS_CERT` / `_KEY` / `_CA`                | api, git-worker | empty                   | Client certificate for that endpoint                                                       |

The worker uses collab's edit endpoint to read the live text of open documents before a commit, and to
hand them pulled changes. Give it the same three values as the API.

#### The worker's queue and identity

| Variable                                             | Read by    | Default      | Purpose                                                                                     |
|------------------------------------------------------|------------|--------------|---------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_ID`                        | git-worker | `git-worker` | This worker's identity, different for each. See [Several git workers](#several-git-workers) |
| `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` | git-worker | `4`          | [Operations one worker runs at once](#concurrent-operations), each for a different project  |
| `ASCIIDOCOLLAB_GIT_WORKER_POLL_INTERVAL_MS`          | git-worker | `2000`       | Wait between checks of an empty queue. Higher values delay new operations                   |
| `ASCIIDOCOLLAB_GIT_WORKER_HEARTBEAT_INTERVAL_MS`     | git-worker | `15000`      | How often a running operation and the identity are renewed. Keep it well below the next one |
| `ASCIIDOCOLLAB_GIT_WORKER_STALE_HEARTBEAT_AFTER_MS`  | git-worker | `60000`      | Time without a heartbeat before a worker counts as gone                                     |

An identity is 1 to 64 letters, digits, `.`, `_` or `-`, such as `git-worker-2`.

#### Limits

| Variable                                | Read by    | Default             | Purpose                                                               |
|-----------------------------------------|------------|---------------------|-----------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB`    | git-worker | `500`               | Largest repository, in megabytes, that an import or connect brings in |
| `ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES` | git-worker | `10485760` (10 MiB) | Files of this size or larger are committed as Git LFS objects         |
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX`      | api        | `30`                | Requests per client address in one window, counted per route          |
| `ASCIIDOCOLLAB_GIT_RATE_LIMIT_WINDOW`   | api        | `60000`             | Length of that window, in milliseconds                                |

The API accepts the first two settings but does not use them. The rate limit covers import, commit, push,
pull, branches, remote branch lookup and similar routes. A request over it gets HTTP 429, code
`RATE_LIMITED`.

#### Background refresh and webhooks

See [Background remote refresh](#background-remote-refresh) and
[Live updates by provider webhook](#live-updates-by-provider-webhook).

| Variable                                                          | Read by    | Default                         | Purpose                                                            |
|-------------------------------------------------------------------|------------|---------------------------------|--------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED`             | git-worker | `true`                          | Whether connected repositories are fetched in the background       |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS`         | git-worker | `10000`                         | Fetch interval for a repository somebody has open                  |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_IDLE_INTERVAL_MS`    | git-worker | `300000`                        | Fetch interval for a repository nobody has open                    |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ACTIVE_WINDOW_MS`    | git-worker | `60000`                         | How long a project counts as open after a tab last read its status |
| `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_MAX_CONCURRENCY`     | git-worker | `4`                             | Repositories one sweep queues at a time                            |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL`                       | git-worker | empty (webhooks off)            | Address providers deliver to, such as `https://docs.example.com`   |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_SAFETY_NET_INTERVAL_MS`         | git-worker | `600000`                        | Fetch interval while a webhook is active, to catch a lost delivery |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS` | git-worker | `3600000`                       | Wait before retrying a refused or failed registration              |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_VERIFY_INTERVAL_MS`             | git-worker | `3600000`                       | How often an active webhook is checked to still exist              |
| `ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_PROVIDER_TIMEOUT_MS`            | git-worker | `10000`                         | Timeout of one provider API call                                   |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_GITHUB_API_URL`                        | git-worker | `https://api.github.com`        | GitHub's REST API, for github.com remotes                          |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL`                     | git-worker | `https://api.bitbucket.org/2.0` | Bitbucket Cloud's REST API                                         |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_MAX_BODY_BYTES`                        | api        | `2097152` (2 MiB)               | Largest delivery accepted. A bigger one gets HTTP 413              |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX`                        | api        | `300`                           | Deliveries per client address in one window. More get HTTP 429     |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_WINDOW`                     | api        | `60000`                         | Length of that window, in milliseconds                             |

#### Guided OAuth sign-in

`<P>` is `GITHUB`, `GITLAB` or `BITBUCKET` (Bitbucket Cloud). Bitbucket Data Center has no guided
sign-in: Atlassian documents its OAuth tokens for the REST API only, not for git over HTTPS, so a
Data Center connection always uses an HTTP access token. For the setup, see
[OAuth (guided connect)](#oauth-guided-connect).

| Variable                                       | Read by | Default      | Purpose                                                                               |
|------------------------------------------------|---------|--------------|---------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY` | api     | empty        | Encrypts the sign-in `state` (`openssl rand -base64 32`). Required with any client id |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_ID`        | api     | empty        | Turns on "Connect with `<provider>`". Empty hides the button                          |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_SECRET`    | api     | empty        | Exchanges the code and renews tokens. Never logged or sent to a browser               |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_REDIRECT_URI`     | api     | empty        | Must equal the redirect URI registered with the provider                              |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_SCOPES`           | api     | per provider | Permissions asked for, separated by spaces. Setting it **replaces** the default       |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_AUTHORIZE_URL`    | api     | per provider | Where the browser is sent to sign in                                                  |
| `ASCIIDOCOLLAB_GIT_OAUTH_<P>_TOKEN_URL`        | api     | per provider | Where the API exchanges the code and renews tokens                                    |

### Egress allowlist

The worker refuses to contact a remote unless all of these hold:

1. The remote is `https://`. A plain `http://` remote is refused before anything is sent ("Use an
   https:// address", code `remote_requires_https`), except on the machine itself during
   development.
   Nor does its URL name a user or a password (`https://user:token@host/...`): a credential
   reaches git only through `GIT_ASKPASS`, so such a URL is refused when it is typed and, for a
   connection stored before that, before anything is sent (code `remote_url_has_credentials`; an
   owner disconnects and connects again with the address alone).
2. Its host is on `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`, a comma-separated list of host names
   (exact, case-insensitive match, no wildcards). Setting it **replaces** the default, so keep the
   hosted providers you still want.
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

The worker enforces the allowlist. The API reads it only to tell the dialogs whether Bitbucket Data
Center can be used while user-named servers are disabled.

#### Forward proxy

A forward proxy is the usual way to enforce the allowlist at the network layer. Point the worker at it:

```sh
HTTPS_PROXY=http://git-egress-proxy:3128
NODE_USE_ENV_PROXY=1
```

git uses `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` by itself. The calls that register, check and delete
webhooks use them only with `NODE_USE_ENV_PROXY=1`. Without it, webhooks are never registered behind a
proxy: the repository settings say "The provider could not be reached to register a webhook", and
repositories keep polling. Calls to a user-named Data Center server or to a host on
`ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS` ignore the proxy and go straight to the address the worker checked.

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
worker **and** the API, and allowlist each server. If only the worker has it, users can fill in the form
before the worker refuses.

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
REST calls. You don't need `NODE_EXTRA_CA_CERTS`. The worker refuses to start when it cannot read the
file. In the Docker stack, put the PEM file in `docker/git-ca/` and set `/run/git-ca/<file>`.

### Credential encryption

`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` is a dedicated key, separate from the session
encryption key, so a leak of one does not expose the other. Access tokens and OAuth tokens are stored
encrypted and decrypted only inside the worker, at the moment an operation needs them. The worker
hands the token to `git` through `GIT_ASKPASS`: never as a command-line argument, never in a remote
URL, never in `.git/config` or a log line. The API needs the key too: it encrypts what users enter,
and it checks webhook deliveries against secrets stored with it.

The key is 32 random bytes in base64 (`openssl rand -base64 32`), used with AES-256-GCM. Neither process
starts without a valid one, and the API needs it even if nobody uses git sync.

- **Give both processes the same key.** Neither detects a difference at startup. Every operation that needs a
  token then fails, and the worker log shows a decryption error.
- **Never change it on a live instance.** Tokens stored with the old key cannot be read, so every repository
  has to be connected again. `generate-secrets.sh` never rotates it.

### Repository size and Git LFS

An import or connect whose repository is larger than `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB` fails with
`repository_too_large` instead of filling the worker's disk or memory. The dialog tells the user to ask an
administrator to raise the limit, or to import a smaller repository. A staged file at or over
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
`ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_HOST` (such as `0.0.0.0`), the shared secret on both sides and mTLS, as the Docker
stack does. Whatever goes wrong on this channel (worker down, wrong URL, wrong secret, certificate
refused, timeout) reaches users as "The git service is unavailable. Try again shortly." (HTTP 502, code
`git_worker_unavailable`).

**Secret.** Generate one with `openssl rand -base64 32` and set it as `ASCIIDOCOLLAB_GIT_WORKER_SECRET` on the
API and `ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET` on the worker. A request without it gets `401`. An empty
one turns the check off, which is only safe on loopback. When the two differ, both logs say so and leave
the secret out:

```text
api:        The git worker refused the API's internal secret. ASCIIDOCOLLAB_GIT_WORKER_SECRET must equal the worker's ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET.
git-worker: Refused an internal git request: its secret does not match.
```

The worker's `secretSent` log field says whether the request carried a secret at all.

**mTLS.** The TLS settings are paths to PEM files, such as `/run/pki/api.crt`, `/run/pki/api.key` and
`/run/pki/ca.crt` for the API, and `/run/pki/git-worker.crt` and `/run/pki/git-worker.key` for the worker.
With all of them empty, the channel is plain HTTP, which is for loopback only.

**Time limits.** The pull and push previews contact the remote within `ASCIIDOCOLLAB_GIT_WORKER_TIMEOUT_MS`, so
raise it for very slow remotes. Connecting, discarding and undoing get
`ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS`, and the worker finishes them even when the API stops waiting. The
API then checks what became of the change and reports it as done, still finishing or failed. A connect that is
still running is reported as `connect_unfinished`, and a change that never began as `git_worker_unavailable`.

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
pull" without anyone pressing "Check for updates". With
`ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_ENABLED=false`, it appears only after someone does.

`ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS` is also how often the worker looks for work to
schedule. `..._MAX_CONCURRENCY` limits only the queuing, which is database work; the fetches themselves count
towards `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS`.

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

That setting is an `http(s)://` origin with an optional path, and no credentials, query or fragment.
Providers deliver to `<base>/api/git/webhooks/<provider>/<id>`. If a provider cannot reach the address, the
webhook is registered but nothing arrives, and the repository is still fetched at the safety-net interval.
A refused or failed registration is tried again after
`ASCIIDOCOLLAB_GIT_WORKER_WEBHOOK_REGISTRATION_RETRY_INTERVAL_MS`, or at once when the credential is rotated.

Providers deliver from a few addresses, so keep `ASCIIDOCOLLAB_GIT_WEBHOOK_RATE_LIMIT_MAX` well above your
busiest push rate. A provider retries or drops a delivery that is refused.

What it needs:

- **The API's `/api/git/webhooks/` path reachable from the provider**, over HTTPS. The endpoint takes
  no session; each delivery is checked against a random per-repository secret, stored encrypted with
  `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`. Every refused delivery gets the same `401`. Behind
  a reverse proxy, set `ASCIIDOCOLLAB_API_TRUST_PROXY` to the proxy's address so the rate limit keys
  on the real client address.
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

| Shown                                                                                 | Cause                                                                                          |
|---------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------|
| Instant updates are not enabled on this server.                                       | `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` is empty                                           |
| The provider refused to register a webhook with this token.                           | The token or the account lacks the permission listed above                                     |
| The provider rejected the webhook registration.                                       | The provider refused for another reason, for example a callback address it will not deliver to |
| The provider could not be reached to register a webhook; it will be retried.          | No route to the provider API: network policy, or a proxy without `NODE_USE_ENV_PROXY=1`        |
| This server is not allowed to reach the provider's API.                               | The API host resolved to a private or otherwise refused address                                |
| Instant updates are not available for this remote.                                    | The remote URL has a shape the provider's hook API can not be derived from                     |
| The repository has too many webhooks to check for an existing one, so none was added. | Remove unused hooks on the provider                                                            |

When the provider explained a refusal in its answer, the settings add a line with the provider's
own words, for example `The provider said: “url: Not an allowed webhook destination: not a publicly
routable URL”` (Bitbucket will not deliver to `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` because its
host resolves to a private address). A field-level error (Bitbucket's `error.fields`, GitHub's
`errors`, GitLab's `message` object) is shown in place of the generic sentence around it, such as
"Bad request" or "Validation Failed". The worker logs the same text as `providerDetail`, with the
project and the reason, on every failed attempt. Before it is stored or logged, control characters are removed, the token and the webhook
secret are replaced with `[redacted]`, and the text is cut to 300 characters.

A registered webhook is not taken on trust. The settings show:

| Shown                                                                                                             | When                                                                        |
|-------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------|
| Webhook registered — waiting for its first delivery. Until one arrives, remote changes are checked periodically.  | The provider accepted the webhook, but no verified delivery has arrived yet |
| Remote changes arrive instantly through a provider webhook. Last delivery: `<time>`.                              | Verified deliveries arrive. The worker records the time of each one         |
| Webhook registered, but a recent remote change arrived without its delivery, so updates arrive by periodic check. | A fetch found a change that no delivery had announced (see below)           |

"Without its delivery" appears when a fetch found the remote branch moved, no verified delivery had arrived since the
fetch before it, and none arrived in the two minutes after. The next delivery or registration clears it.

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

To turn on "Connect with `<provider>`":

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

The redirect URI must equal the registered one character for character, and use the host name the browser
reaches the API under. When a sign-in fails:

- **The provider shows an error, or the browser returns with `?gitOAuth=failed`.** The redirect URI does not
  match, or the client secret is wrong. For a wrong secret, the API logs `git oauth token exchange failed`.
- **The browser returns to `/dashboard?gitOAuthError=1`.** The sign-in came back to another browser or host
  name. The API logs `git oauth callback rejected` with `reason: browser_mismatch`.

Each provider's default addresses:

| Provider        | `..._AUTHORIZE_URL`                           | `..._TOKEN_URL`                                  |
|-----------------|-----------------------------------------------|--------------------------------------------------|
| GitHub          | `https://github.com/login/oauth/authorize`    | `https://github.com/login/oauth/access_token`    |
| GitLab          | `https://gitlab.com/oauth/authorize`          | `https://gitlab.com/oauth/token`                 |
| Bitbucket Cloud | `https://bitbucket.org/site/oauth2/authorize` | `https://bitbucket.org/site/oauth2/access_token` |

The API calls the token URL itself, so the API process needs outbound HTTPS to it. To sign in to a
self-managed GitLab instead of gitlab.com, set both GitLab URLs to that server.

What each default scope is for, and what removing it costs:

| Provider        | Scope                                  | Why it is requested                                              | Without it                                                 |
|-----------------|----------------------------------------|------------------------------------------------------------------|------------------------------------------------------------|
| GitHub          | `repo`                                 | Clone, fetch and push private repositories. Also covers webhooks | Nothing works: git cannot reach a private repository       |
| GitLab          | `read_repository` / `write_repository` | Clone, fetch and push over HTTPS                                 | Fetch or push is refused                                   |
| GitLab          | `api`                                  | Register and delete the project's push webhook                   | No webhook: the repository polls, and its settings say why |
| Bitbucket Cloud | `repository` / `repository:write`      | Clone/fetch and push                                             | Fetch or push is refused                                   |
| Bitbucket Cloud | `webhook`                              | Register and delete the repository's push webhook                | No webhook: the repository polls, and its settings say why |

`api` is the broadest scope here. GitLab grants it full read/write API access to everything the user can
reach, and `write_repository` cannot call the API, so GitLab lets an OAuth token manage webhooks no other way.
Drop it (set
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

Otherwise set the URL, such as `https://api:4001`. The worker calls `POST /internal/git/credential-renewal`
there, on the server bound by `ASCIIDOCOLLAB_COLLAB_INTERNAL_HOST` and `_PORT`. It has no secret:
loopback or mTLS decides who may call it, so when it uses mTLS, as in the Docker stack, the worker needs the
`..._API_INTERNAL_TLS_*` files. If the URL is wrong, pulls and pushes fail with "The repository could not be
reached" once a token has expired, and the worker logs `could not ask the API to renew a git access token`.
Nothing is lost; it works again once the URL is fixed.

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

| Code                              | Users see                                                                              | Check                                                                                      |
|-----------------------------------|----------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------|
| `git_worker_unavailable`          | The git service is unavailable. Try again shortly.                                     | [The internal channel to the git worker](#the-internal-channel-to-the-git-worker)          |
| `connect_unfinished`              | The repository is still being connected. ...                                           | Nothing to fix: the settings page updates itself once the worker is done                   |
| `remote_host_not_allowed`         | This server is not allowed to reach `<host>`. ...                                      | The host is on the worker's `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`                       |
| `remote_host_private_address`     | `<host>` resolves to a private network address. ...                                    | Add your own server to `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`, or fix its DNS                  |
| `remote_requires_https`           | The remote URL starts with http:// ...                                                 | Use the `https://` clone URL                                                               |
| `remote_url_has_credentials`      | The remote URL contains a user name or password ...                                    | Give the URL without `user@` or `user:password@`; the token has its own field              |
| `remote_address_not_permitted`    | The server's address is not one this service may reach ...                             | The server is on loopback, link-local, a cloud service address or a deny CIDR              |
| `datacenter_servers_disabled`     | An administrator has turned off connecting to Bitbucket Data Center servers by URL ... | `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`, and the allowlist                             |
| `not_bitbucket_datacenter_server` | The server at that address didn't identify itself as Bitbucket Data Center.            | The URL, and that `/rest/api/1.0/application-properties` answers without login             |
| `repository_unreachable`          | The repository could not be reached ...                                                | DNS, network policy, the CA bundle, the provider's status, token renewal                   |
| `authentication_failed`           | The token was rejected ...                                                             | The token, its expiry, and for a Data Center personal token the username                   |
| `remote_access_denied`            | The token is valid but doesn't have access to this repository ...                      | The token's repository permissions (see below)                                             |
| `remote_push_denied`              | The token can read this repository but may not push to it ...                          | Give the token write access (see below)                                                    |
| `remote_repository_not_found`     | No repository was found at this URL, or the token can't see it. ...                    | The URL, and that the token can see the repository (see below)                             |
| `connection_expired`              | The connection to the git provider has expired ...                                     | The provider refused to renew a guided token; reconnect                                    |
| `repository_too_large`            | The repository is larger than this server's size limit for imports ...                 | `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB`                                                       |
| `oauth_not_configured`            | Guided connect is not available for this provider.                                     | `ASCIIDOCOLLAB_GIT_OAUTH_<P>_CLIENT_ID`                                                    |
| `RATE_LIMITED` (429)              | Too many ...                                                                           | `ASCIIDOCOLLAB_GIT_RATE_LIMIT_MAX` / `_WINDOW`                                             |
| `git_operation_in_progress` (409) | Another git operation is still running ...                                             | Normal while one runs. If it never clears, see [Several git workers](#several-git-workers) |

Notes on some of the codes:

- **`connect_unfinished`**: the API stopped waiting (`ASCIIDOCOLLAB_GIT_WORKER_CHANGE_TIMEOUT_MS`) while a worker
  still held the project for that connect. There is no need to connect again.
- **`remote_url_has_credentials`**: a connection that was stored with such a URL has to be disconnected and
  connected again.
- **`remote_access_denied`**: on a connected repository the message says the token lacks permission for this. For
  a refused push, check write access: GitLab says "You are not allowed to upload code", GitHub "Permission to …
  denied", and Bitbucket names the missing scope or permission.
- **`remote_push_denied`**: connecting, or rotating a credential, asks the host with a dry-run push that sends
  nothing whether the token may write. A read-only token is refused, and the credential in use stays.
- **`remote_repository_not_found`**: Bitbucket Cloud answers git with 401 for a repository that does not exist,
  even to a valid token. The worker therefore asks Bitbucket's REST API
  (`ASCIIDOCOLLAB_GIT_WEBHOOK_BITBUCKET_API_URL`), and reports a 404 from there as this.

Startup refusals, in the process log:

| Process    | Message                                                                                                                 | Fix                                                                 |
|------------|-------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------|
| api        | `git.credentialEncryptionKey: must not be empty` (or `must be a base64-encoded 32-byte string`)                         | Set `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY`                   |
| api        | `ASCIIDOCOLLAB_GIT_OAUTH_STATE_ENCRYPTION_KEY is required once any git.oauth.<provider>.clientId is configured`         | Set the state key, or clear the client ids                          |
| git-worker | `ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY is not set. ...` or `... must be 32 bytes, base64-encoded ...`             | Set the same key as the API's                                       |
| git-worker | `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS lists <host>, which ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS does not. ...`             | Add the host to the allowlist, or remove it from the internal hosts |
| git-worker | `ASCIIDOCOLLAB_GIT_DEV_LOOPBACK_REMOTE_HOSTS is a development-only setting and must be empty when NODE_ENV=production.` | Remove it                                                           |
| git-worker | `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH points at a file that cannot be read: <path>`                                         | Mount the file, fix the path or the permissions                     |
| git-worker | `Another git worker is running as "<id>" (ASCIIDOCOLLAB_GIT_WORKER_ID)`                                                 | Give this process its own identity, or stop the other one           |
| git-worker | a configuration error naming a setting (for example `userDataCenterDenyCidrs: must be a list of IPv4/IPv6 CIDR blocks`) | Fix that value                                                      |

## AI assistants

People connect assistants such as Claude Code to their projects. Agents are off until an administrator turns them on
on the **AI Agents** page of the user menu; after that each project's owners decide for their project. An assistant needs
one address, `<public address>/mcp`. The person signs in through the browser and chooses what it may do. **Connect an
assistant**, on the account page, shows the exact settings for each program.

These programs are allowed from the start:

| Program            | How it identifies itself                                   |
|--------------------|------------------------------------------------------------|
| Claude Code        | A page its maker publishes                                 |
| Visual Studio Code | A page its maker publishes                                 |
| GitHub Copilot CLI | A page its maker publishes, or `asciidocollab-copilot-cli` |
| Codex              | A page its maker publishes                                 |
| Google Antigravity | A page its maker publishes                                 |
| OpenCode           | A page its maker publishes                                 |
| Cursor             | `asciidocollab-cursor`                                     |
| Gemini CLI         | `asciidocollab-gemini-cli`                                 |
| JetBrains Junie    | `asciidocollab-junie`                                      |

A name starting with `asciidocollab-` is a client ID the person puts in the program's settings. It is public, so the
sign-in page says that the program's name is not verified.

**Changing the list.** On the **AI Agents** page an administrator can suspend or remove any program, and add others by
hand. When someone tries to connect an unlisted program that publishes a page about itself, they can ask for it, and the
request appears there. **Review** reads the program's page; **Approve** allows the program for everyone.

**Updates keep your changes.** The API adds a program from the list above only if the instance has never had it. A
program you suspended or removed stays that way after a restart or an update.

**Self-registration** lets a program add itself as a request, for an administrator to approve. It is off by default; the
switch is on the **AI Agents** page.

**Internet access.** The API reads those pages itself, over HTTPS. It reads a page when an administrator reviews the
program, and later at most once a day when someone connects it. The listed programs come with a copy of their page, so
they also work on an instance without internet access. A new program can't be reviewed there; add it by hand.

| Variable                                     | Read by  | Default   | Purpose                                                     |
|----------------------------------------------|----------|-----------|-------------------------------------------------------------|
| `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`        | api, mcp | none      | Proves to the API that the caller is the MCP server         |
| `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES`   | api      | empty     | The MCP server's addresses and CIDR ranges, comma-separated |
| `ASCIIDOCOLLAB_AGENT_DEFAULT_READ_MAX_BYTES` | api      | `1048576` | Largest file or text an assistant reads at once             |

The API answers its agent interface to nobody but the MCP server. Without the right secret a caller gets the 404 of an
address that doesn't exist. The MCP server never starts without the secret. The API starts without it outside
production, but then no assistant can connect; `scripts/dev.sh` sets one.

Raising `ASCIIDOCOLLAB_AGENT_DEFAULT_READ_MAX_BYTES`, or the same limit on the **AI Agents** page, helps up to about 6
MiB: the MCP server passes on no answer over 8 MiB as it is sent, and tells the assistant to read a part.

The rate limits, lifetimes and defaults are listed in `.env.example`.

## MCP server

`apps/mcp` serves the assistants at `<public address>/mcp`. It holds no data: every tool call becomes one call to the
agent interface, with a short-lived token it exchanges for the assistant's own and keeps in memory.

In development, `scripts/dev.sh` starts it on port 4005 and the web app passes `/mcp`, `/oauth` and
`/.well-known/oauth-*` on, so an assistant connects to `http://localhost:3000/mcp`.

| Variable                                 | Default                 | Purpose                                                                |
|------------------------------------------|-------------------------|------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_MCP_PUBLIC_URL`           | none, required          | The public address, the same as `ASCIIDOCOLLAB_API_FRONTEND_URL`       |
| `ASCIIDOCOLLAB_MCP_AGENT_API_URL`        | `http://localhost:4000` | Where it reaches the API                                               |
| `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`    | none                    | The same value as the API's ([AI assistants](#ai-assistants))          |
| `ASCIIDOCOLLAB_MCP_ALLOWED_ORIGINS`      | the public address      | Origins whose web pages may call it, comma-separated                   |
| `ASCIIDOCOLLAB_MCP_TRUST_PROXY`          | `false`                 | Addresses and CIDR ranges of the proxy in front of it, comma-separated |
| `ASCIIDOCOLLAB_STORAGE_MAX_UPLOAD_BYTES` | `20971520`              | The upload limit it shares with the API                                |

Assistants learn the public address from both the API and the MCP server, so the two settings must agree. Only requests
from an address in `ASCIIDOCOLLAB_MCP_TRUST_PROXY` have the first entry of their `X-Forwarded-For` believed; `true` is
refused. `docker/` sets it to Caddy's fixed address, and the API's address to `http://api:4000`.

An assistant can send files up to the upload limit, the same as a person in the browser. A message without a file holds
at most 8 MiB, or more when the upload limit needs it. If you raise the upload limit, raise the `/mcp` limit in
`docker/Caddyfile` too: a file grows by a third on its way.

It checks the token before it reads any of a body, and reads at most 1 MiB of a request that opens a session. A body is
held in memory whole while it is read, so bodies over 64 KiB take turns for a number of places, one for every 10 MiB.
Smaller ones, which nearly all calls are, have fixed places of their own (512 in all, 64 per address, 8 per person):

| Variable                                       | Default | Purpose                                                              |
|------------------------------------------------|---------|----------------------------------------------------------------------|
| `ASCIIDOCOLLAB_MCP_MAX_BODY_READS`             | `8`     | Places in all                                                        |
| `ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_ADDRESS` | `6`     | From one client address (for IPv6, one /64)                          |
| `ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_PERSON`  | `3`     | For one person; a file of 20 MiB takes all three                     |
| `ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_PERSON`    | `50`    | Sessions one person holds open, over all their connections           |

Past a body limit a request waits up to 5 seconds, then gets `503` or `429` with `Retry-After`. Requests that open a
session have places of their own, as many again. A body over 64 KiB keeps its place until its request is answered. A
body on a session must bring at least 32 KiB a second, or it gets `408`. The defaults suit the 1 GB container of
`docker/`; raise them together with its memory.

It serves 6 requests at once for one person (`ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_PERSON`), over all their
assistants, each request of a batch counted; past that a request waits up to 5 seconds, then gets `429`. Each holds its
answer in memory until the assistant has read it, so raise this with the container's memory in mind. The connection of
an assistant that stops reading for 30 seconds is closed.

An assistant that starts when its connection holds 10 sessions already (`ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_GRANT`), or
its person 50, takes the place of the one of theirs idle longest, and gets `503` only when all are in use.

Its limits (sessions, sessions per grant and per person, requests in progress per person, subscriptions,
idle time, stream age, failed authentications, bodies read at once) are listed with their defaults in `.env.example`.

It names the assistant's address, the one it counts failures under, in `X-Forwarded-For` on every call to the API.
The API believes it only from the addresses in `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES` (comma-separated addresses
and CIDR ranges, empty by default; `docker/` sets it to the MCP server's fixed address), and only for its failed
authentication limit and the token endpoint's limit, so one assistant whose tokens fail cannot lock out the others.
List the MCP server alone: whoever controls a listed address can name any address to those two limits.

## Cleaning up old records

The API deletes records nobody needs any more, once an hour. Each kind is kept for its own number of days:

| Variable                                               | Default | Days it keeps                                                  |
|--------------------------------------------------------|---------|----------------------------------------------------------------|
| `ASCIIDOCOLLAB_CLEAN_UP_AGENT_READS_DAYS`              | `90`    | Assistants' reads, sign-ins and edit sessions in the audit log |
| `ASCIIDOCOLLAB_CLEAN_UP_READ_NOTIFICATIONS_DAYS`       | `30`    | Notifications, counted from when they were read                |
| `ASCIIDOCOLLAB_CLEAN_UP_NOTIFICATIONS_DAYS`            | `90`    | All notifications, read or not                                 |
| `ASCIIDOCOLLAB_CLEAN_UP_DECIDED_ACTIONS_DAYS`          | `90`    | Approval requests that were decided or expired                 |
| `ASCIIDOCOLLAB_CLEAN_UP_EMPTY_PROPOSALS_DAYS`          | `90`    | Proposals with no suggestion left                              |
| `ASCIIDOCOLLAB_CLEAN_UP_AGENT_USAGE_DAYS`              | `90`    | How many edits an assistant made each day                      |
| `ASCIIDOCOLLAB_CLEAN_UP_AGENT_CHANGE_MARKERS_DAYS`     | `30`    | Marks in the editor on text an assistant changed               |
| `ASCIIDOCOLLAB_CLEAN_UP_UNAPPROVED_AGENT_CLIENTS_DAYS` | `30`    | Programs that asked to be let in and got no answer             |
| `ASCIIDOCOLLAB_CLEAN_UP_INVITATIONS_DAYS`              | `90`    | Invitations, counted from when they expired                    |
| `ASCIIDOCOLLAB_CLEAN_UP_GIT_OPERATIONS_DAYS`           | `90`    | Finished git operations                                        |

| Variable                                  | Default | Purpose                                      |
|-------------------------------------------|---------|----------------------------------------------|
| `ASCIIDOCOLLAB_CLEAN_UP_INTERVAL_MINUTES` | `60`    | Minutes between two clean-ups                |
| `ASCIIDOCOLLAB_CLEAN_UP_BATCH_SIZE`       | `1000`  | Most records deleted at a time, up to 10,000 |

Every value is a whole number from 1. To keep something for good, set a very large number of days.

- **Never deleted:** changes, decisions and refusals in the audit log, and everything people did there.
- **Deleted as soon as they expire:** sign-in sessions, and the links that reset a password, change an email address or
  verify one.
- **Git operations:** the newest 20 of each kind in each project stay, because undoing a pull needs them.

Failed sign-ins have their own setting, `ASCIIDOCOLLAB_FAILED_SIGN_IN_RETENTION_DAYS` (90 days).

## Behind a reverse proxy

| Variable                           | Default | Purpose                                                            |
|------------------------------------|---------|--------------------------------------------------------------------|
| `ASCIIDOCOLLAB_API_TRUST_PROXY`    | `false` | Whose `X-Forwarded-For` and `X-Forwarded-Proto` headers to believe |
| `ASCIIDOCOLLAB_API_HTTPS_REDIRECT` | `false` | Whether the API itself redirects HTTP to HTTPS                     |
| `ASCIIDOCOLLAB_API_CORS_ORIGINS`   | empty   | Browser origins allowed to call the API                            |

`ASCIIDOCOLLAB_API_TRUST_PROXY` takes `false` for nobody, or the addresses and CIDR ranges of your proxies, separated by
commas. `true` believes every caller, so use it only when nothing but your proxy can reach the API. `docker/` sets it to
the fixed addresses of Caddy and of the web server, whose server rendering forwards the visitor's address.

Leave `ASCIIDOCOLLAB_API_HTTPS_REDIRECT` off when the proxy already redirects. Otherwise calls inside the network are
redirected into a failing TLS handshake. `ASCIIDOCOLLAB_API_CORS_ORIGINS` is unnecessary when the app and the API share
one address.

## Everything else

Password policy, rate limits, lockout windows, session lifetimes, upload limits
and retention periods all have secure defaults. `.env.example` documents each one
alongside its default value.
