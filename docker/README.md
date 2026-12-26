# Deploying AsciiDoCollab

Everything Docker-related lives in this folder. An installation from a release has no `Dockerfile`, and no
compose files for development and tests.

| File                          | Purpose                                                               |
|-------------------------------|-----------------------------------------------------------------------|
| `docker-compose.prod.yml`     | Production stack (Postgres, api, collab, git-worker, mcp, web, Caddy) |
| `docker-compose.dev.yml`      | Local development dependencies (Postgres + Mailpit)                   |
| `docker-compose.e2e.yml`      | Isolated end-to-end test stack                                        |
| `Dockerfile`                  | Multi-stage build; one image per service                              |
| `Caddyfile`                   | Edge proxy: TLS, security headers, path routing                       |
| `generate-secrets.sh`         | Generates `docker/.env` and the internal mTLS PKI                     |
| `backup.sh`, `restore.sh`     | Back up an installation, and put one back                             |
| `git-worker-egress-policy.md` | Network-layer egress allowlist for the git-worker container           |

## 1. Requirements

- An x86-64 host with Docker Engine 24+ and the Compose v2 plugin, and the buildx plugin if you build the
  images from the source. The images of a release are for x86-64 only.
  On ARM64, build from the source. Docker has to emulate x86-64 for one part of that, the PDF engine:
  Docker Desktop does; on a Linux server, install the emulation first with
  `docker run --privileged --rm tonistiigi/binfmt --install amd64`. We don't test ARM64.
- A domain name with an A/AAAA record pointing at the host. A fixed IP or a
  LAN hostname also works: see [Deploying without a domain](#deploying-without-a-domain).
- Inbound TCP **80** and **443** open. With a public domain, port 80 is required
  for certificate issuance as well as for the HTTPS redirect.
- An SMTP account. Email is required: account verification, invitations
  and password resets all depend on it, and the api refuses to start without a
  sender address.
- Roughly 4 GB RAM and 15 GB disk to start. Most of the disk is for building the images, which a release
  doesn't need. Project storage grows with use.

## 2. Deploy

There are two ways to get the files and the images. After that, everything in this guide works the same.

**From a release**, which has ready-made images. The [releases page](https://github.com/asciidocollab/asciidocollab/releases)
lists the versions; until 0.9.0 is on it, build from the source.

```bash
version=0.9.0
curl -fLO "https://github.com/asciidocollab/asciidocollab/releases/download/v$version/asciidocollab-$version.tar.gz"
curl -fLO "https://github.com/asciidocollab/asciidocollab/releases/download/v$version/asciidocollab-$version.tar.gz.sha256"
sha256sum --check "asciidocollab-$version.tar.gz.sha256"
tar -xzpf "asciidocollab-$version.tar.gz"
cd asciidocollab
```

**From the source**, which builds the images on your host:

```bash
git clone https://github.com/asciidocollab/asciidocollab.git
cd asciidocollab
```

Then, in that folder:

```bash
# Generates docker/.env (0600) and docker/pki/ (internal CA + mTLS keypairs).
# Both are gitignored. Safe to re-run; it will not overwrite existing files.
./docker/generate-secrets.sh --domain docs.example.com --acme-email ops@example.com

# Add your SMTP details, the only values you must fill in by hand.
$EDITOR docker/.env
```

Start a release:

```bash
docker compose -f docker/docker-compose.prod.yml up -d
```

Or build the source and start it. Without `--build`, Docker would first look for published images:

```bash
docker compose -f docker/docker-compose.prod.yml up -d --build
```

The first build from the source takes about half an hour, because it compiles the PDF engine. Docker
keeps the result, and compiles it again only when an upgrade changes the engine or you empty the build cache.

Caddy obtains a certificate on first start; the first request may take a few
seconds. Watch progress with:

```bash
docker compose -f docker/docker-compose.prod.yml logs -f caddy
```

Then open `https://docs.example.com` and register. **The first account to
register becomes the administrator**, so do this immediately after deploying,
before the instance is reachable by anyone else.

### Deploying without a domain

You can deploy to a bare IP or a LAN hostname, for an internal trial or an
air-gapped network. Give the generator the address instead of a domain:

```bash
./docker/generate-secrets.sh --domain 192.168.1.10
```

Then start it as above, with `--build` if you install from the source.

Let's Encrypt cannot issue a certificate for an IP or a name that does not
resolve publicly, so the stack uses a self-signed certificate from Caddy's own
certificate authority instead. Everything else works the same, and traffic is
still encrypted, but browsers show a warning until that authority is trusted.

To remove the warning, install Caddy's root certificate on the machines that
will use the instance:

```bash
docker compose -f docker/docker-compose.prod.yml cp \
  caddy:/data/caddy/pki/authorities/local/root.crt ./asciidocollab-root.crt
```

Then add `asciidocollab-root.crt` to the system or browser trust store. Without
this, users must click through a certificate warning on every new browser
profile.

If the address can change:

- **Changing it later** needs no rebuild: run
  `./docker/generate-secrets.sh --domain <new address>`, which keeps the existing secrets, then
  `docker compose -f docker/docker-compose.prod.yml up -d`.
- **Use a fixed address.** If the host's IP is assigned by DHCP and changes, the
  instance becomes unreachable until you change the address as above. Reserve the
  address on your router, or use a LAN hostname you control.

### What is configured automatically

You provide a domain and SMTP credentials. The scripts and the stack do the rest:

- Postgres password, session secret, session encryption key, the key that
  encrypts stored repository tokens, and the secrets the services share with each
  other (api and collab, api and git-worker, mcp and api) are generated with
  `openssl rand`.
- An internal certificate authority plus mTLS keypairs for api, collab and git-worker.
- TLS certificates for the public domain, via ACME, renewed automatically.
- CORS origins, WebSocket allowed origins, the frontend URL and every internal
  service URL are derived from your domain.
- The database schema is applied on first start by a one-shot `migrate` job.

### Behind another proxy or a load balancer

The included proxy takes the address of whoever connects to it as the client's, and ignores
`X-Forwarded-For` from everyone, private addresses included: rate limits and the audit log use that
address, so a client must not be able to choose it. If you put your own load balancer or proxy in
front, every client would then share its address. Name it in `docker/.env`, as addresses or CIDR
ranges separated by spaces, and run `docker compose -f docker/docker-compose.prod.yml up -d`:

```sh
# docker/.env
ADC_TRUSTED_PROXIES=10.0.0.5 10.0.1.0/24
```

List only addresses that belong to your proxies. Anyone who connects from a listed address can name
any client address.

Caddy passes the address it settled on to the api, and the api believes it from Caddy alone: Caddy has
a fixed address, `.2` of the `edge` network's `/24` (`172.16.103.0/24` unless you change it), and the
api's `ASCIIDOCOLLAB_API_TRUST_PROXY` names that address. It names web's fixed address, `.4`, as well:
web's server rendering calls the api directly, and passes on the one address Caddy wrote into the page
request, so the api's per-address limits count each visitor rather than web. Without that, every visitor
shared web's address: ten loads of the email-confirmation page in an hour, from anyone, refused every
other confirmation, and sixty loads of the registration page in a minute showed everyone registration as
closed. Web forwards the address only when the header holds exactly one address, which is what Caddy
writes; Caddy is the only way to web, and it replaces whatever the browser sent. Any other container that
calls the api directly, such as the MCP server, is known by its own address whatever headers it sends.
The one exception is narrow: the MCP server has a fixed address too, `.3`, named in
`ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES`, and a token exchange or agent call from it is counted, for
failed authentication and the token endpoint's limit alone, under the assistant address it forwards. The
MCP server, in turn, believes `X-Forwarded-For` from Caddy's address alone (`ASCIIDOCOLLAB_MCP_TRUST_PROXY`), so
another container on `edge` that calls it directly is counted under its own address, whatever it forwards.

If that range is already used on your host, pick a free `/24` and give its first three octets:

```sh
# docker/.env
ADC_EDGE_PREFIX=10.213.7
```

Changing it recreates the `edge` network on the next `docker compose … up -d`.

### Git sync settings

Git sync works without any settings: users connect GitHub, GitLab, Bitbucket Cloud
or their own Bitbucket Data Center server with an access token. To change something,
add it to `docker/.env` and run `docker compose -f docker/docker-compose.prod.yml up -d`.
`generate-secrets.sh` keeps these lines when it runs again.

| Variable                                                            | Default                               | What it does                                                                                                                                                                               |
|---------------------------------------------------------------------|---------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`                            | `github.com,gitlab.com,bitbucket.org` | Hosts repositories may be on                                                                                                                                                               |
| `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`                                  | empty                                 | Allowlisted hosts that may be on your private network, like a self-managed `gitlab.internal` at `10.0.12.7`. Add each to the allowlist too                                                 |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`                         | `enabled`                             | `disabled` stops users from naming their own Bitbucket Data Center server                                                                                                                  |
| `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`                      | empty                                 | Networks such a server may never be in, like `10.0.5.0/24`                                                                                                                                 |
| `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`                                  | empty                                 | For servers with a certificate from your own CA: put the PEM file in `docker/git-ca/` and set `/run/git-ca/<file>`                                                                         |
| `ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL`                         | empty                                 | Set it to `https://<your domain>` to have providers announce pushes. The provider must be able to reach that address. When empty, the worker checks for new commits itself                 |
| `ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB`                                | `500`                                 | Largest repository that can be imported                                                                                                                                                    |
| `ASCIIDOCOLLAB_GIT_LFS_THRESHOLD_BYTES`                             | `10485760`                            | Files from this size on are stored with Git LFS                                                                                                                                            |
| `ASCIIDOCOLLAB_GIT_OAUTH_<PROVIDER>_CLIENT_ID`, `..._CLIENT_SECRET` | empty                                 | Adds "connect with" sign-in for `GITHUB`, `GITLAB` or `BITBUCKET`. Register `https://<your domain>/api/git/oauth/<provider>/callback` as the redirect URL, with the provider in lower case |

Every other git setting (the worker identity, concurrency, refresh intervals, OAuth scopes and
endpoints, proxy variables, ...) reaches its container the same way: add it to `docker/.env`. The
compose file names each one without a value, so one that is not set there is left out and its
documented default applies; a value set in the shell that runs `docker compose` is passed on too.
They are listed with their defaults and examples in
[Git repository sync](../CONFIGURATION.md#git-repository-sync). For example:

```sh
# docker/.env
ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS=2
ASCIIDOCOLLAB_GIT_OAUTH_GITLAB_AUTHORIZE_URL=https://gitlab.internal/oauth/authorize
ASCIIDOCOLLAB_GIT_OAUTH_GITLAB_TOKEN_URL=https://gitlab.internal/oauth/token
```

Before connecting a self-hosted server:

- A self-hosted GitLab or GitHub Enterprise server must be on
  `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS`. If it is only on your private network (`10.0.0.5`), list
  it on `ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS` as well; otherwise users are told it resolves to a
  private address. The worked example is in
  [Self-hosted GitLab or GitHub Enterprise Server](../CONFIGURATION.md#self-hosted-gitlab-or-github-enterprise-server).
- Users who may connect a repository can therefore make the worker open HTTPS connections to
  servers on your private network. Read `git-worker-egress-policy.md` before opening the
  instance to people you do not trust with that, and list the networks they must never reach in
  `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`.

Do not scale `git-worker` with `--scale`: the copies would share one worker identity, and all but
one exit. If a worker is removed for good while it was in the middle of an operation, release it
as described in [Several git workers](../CONFIGURATION.md#several-git-workers).

## 3. How it fits together

```
                    ┌──────────────────── edge network ────────────────────┐
  internet ──443──► │ caddy ──► web:3000                                   │
                    │       ──► api:4000                                   │
                    │       ──► collab:4002 (WebSocket)                    │
                    │       ──► mcp:4005 ──► api:4000 (agent interface)    │
                    └──────────┬──────────────────────┬───────────────────-┘
                               │                      │
                    ┌──────────┴──── backend network (internal: true) ─────┐
                    │ api ◄──mTLS──► collab      postgres:5432             │
                    │  └──mTLS──► git-worker ──mTLS──► collab              │
                    │ shared volume: project_storage at /data/storage      │
                    └──────────────────────┬───────────────────────────────┘
                                           │ git-egress network
                                           └──► GitHub, GitLab, Bitbucket
```

Only Caddy publishes ports. Postgres and the internal channels sit on a network
with no route off the host. The git-worker is the only service that contacts the
git providers, over a network of its own.

Everything is served from one origin, so session cookies stay first-party and
CORS is not involved:

| Path                                                      | Service            |
|-----------------------------------------------------------|--------------------|
| `/collab*`                                                | collab (WebSocket) |
| `/api*`, `/auth*`, `/admin*`, `/projects*`                | api                |
| `/oauth*`, `/.well-known/oauth-*` (assistants signing in) | api                |
| `/mcp*` (MCP assistants)                                  | mcp                |
| everything else, including `/agent-consent`               | web                |

The api also serves `/agent/v1` and `/internal/agent/exchange`, for the MCP server
alone. The edge has no route to either, so from outside both end at the web app's
404 page.

If you add a top-level Next.js route, check it against the API prefixes above:
the api would shadow an overlap.

### mTLS between the services

Five internal channels connect them: collab calls the api's auth
server (4001) to authorise every WebSocket connection, and the api calls
collab's edit server (4003) to rewrite references inside live documents. The api
calls the git-worker (4010) for git actions. The git-worker calls collab's edit
server so that commits and pulls see live documents, and the api's server on 4001 to have
the access token of a guided connection renewed before it runs out.

In a single-process deployment all of them are loopback-only. Under Docker they must
bind `0.0.0.0`, so they are protected by three independent layers: the internal
network, a shared secret, and mutual TLS against a private CA. `generate-secrets.sh`
issues the certificates, so this is on by default with no extra work.

Certificates are issued for the compose service names and expire after 825 days.

### The MCP server

`mcp` serves MCP assistants at `/mcp`. It has no database, no storage and no mTLS channel: it is a client of
the agent interface, which it calls on the api's ordinary listener (`api:4000`) over the edge network, like web's
server rendering does. So it holds no certificate and is not on the backend network. It proves itself to the api with
`ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, which only these two services get; to any other caller the api's agent
interface answers 404. For each assistant session it exchanges the assistant's token for a short-lived one held in
memory; a restart ends every session, and assistants reconnect. Its protected resource metadata,
`/.well-known/oauth-protected-resource/mcp`, is served by the api.

An assistant can send files up to the upload limit, as people can. They travel as base64, a third larger, so the edge
allows `/mcp` bodies of 28 MiB; raise that with the upload limit.

### What the api fetches for assistants

Some programs identify themselves with a page their maker publishes. The api reads such a page over HTTPS through the
`edge` network, which has a way out, when an administrator reviews the program and later at most once a day when
someone connects it. If your host filters outbound traffic, allow the api HTTPS to those pages. The programs that
come with AsciiDoCollab carry a copy of their page and work without it.
[AI assistants](../CONFIGURATION.md#ai-assistants) lists them.

### Rotating secrets

Re-running `generate-secrets.sh` with no arguments is always safe: it fills in
values that are missing and never touches anything that already exists,
including SMTP credentials you edited by hand.

Rotation is explicit, one thing at a time, and every rotation writes a
timestamped backup first:

```bash
./docker/generate-secrets.sh --rotate certs          # internal mTLS PKI
./docker/generate-secrets.sh --rotate session        # signs every user out
./docker/generate-secrets.sh --rotate collab-secret  # api <-> collab shared secret
./docker/generate-secrets.sh --rotate git-worker-secret  # api <-> git-worker shared secret
./docker/generate-secrets.sh --rotate agent-secret   # api <-> mcp shared secret
./docker/generate-secrets.sh --rotate db-password    # see below
./docker/generate-secrets.sh --rotate all
```

After `--rotate certs`:

```bash
docker compose -f docker/docker-compose.prod.yml restart api collab git-worker
```

After `--rotate collab-secret` or `--rotate git-worker-secret`, recreate the
services instead; a restart keeps the old values:

```bash
docker compose -f docker/docker-compose.prod.yml up -d api collab git-worker
```

After `--rotate agent-secret`, recreate `api` and `mcp` together. Assistants stay
connected and open a new session on their next request.

```bash
docker compose -f docker/docker-compose.prod.yml up -d api mcp
```

`ASCIIDOCOLLAB_GIT_CREDENTIAL_ENCRYPTION_KEY` is never rotated. It encrypts the
stored repository tokens, so with a different key every connected repository needs
its token entered again.

**Rotating the database password** needs the stack running, because the password
lives in two places: `docker/.env` and the role inside the database volume. The
script changes the live role first and only writes the new value to `.env` if
that succeeded, so an unreachable database aborts the rotation and leaves your
working credentials intact.

```bash
docker compose -f docker/docker-compose.prod.yml up -d postgres
./docker/generate-secrets.sh --rotate db-password
docker compose -f docker/docker-compose.prod.yml up -d api collab git-worker
```

`--rotate all` rotates everything above, the database password included, so it needs
the stack running too. Recreate the services afterwards with
`docker compose -f docker/docker-compose.prod.yml up -d`.

## 4. Operations

### Backups

```bash
./docker/backup.sh                 # into docker/backups/<date and time>/
./docker/backup.sh /mnt/backup     # or into a folder of your choice
```

The folder it makes holds everything a restore needs, and `SHA256SUMS` with their checksums:

| Part            | File                   | What is in it                                                                                                       |
|-----------------|------------------------|---------------------------------------------------------------------------------------------------------------------|
| `database`      | `database.dump`        | Users, projects, comments and settings. Compressed with zstd                                                        |
| `project-files` | `project-files.tar.gz` | The files of every project, with their git history                                                                  |
| `git-conflicts` | `git-conflicts.tar.gz` | Pulls and branch switches that wait for a conflict to be resolved                                                   |
| `admin-files`   | `admin-files.tar.gz`   | The CA certificates and PDF extensions you put in `docker/git-ca/` and `docker/pdf-extensions/`                     |
| `env`           | `env`                  | A copy of `docker/.env`. Without its git encryption key, the stored repository tokens in the database can't be read |

To back up only some parts, name them, or name the ones to leave out:

```bash
./docker/backup.sh --only database,env
./docker/backup.sh --skip env /mnt/backup
```

The database and the files refer to each other, so the script stops `api`, `collab` and `git-worker`
while it copies `project-files` or `git-conflicts`, and starts them again. Nobody can edit during that
time. A backup of the other parts stops nothing. Run a full backup when few people are working, for
example every night from cron:

```cron
15 3 * * * /srv/asciidocollab/docker/backup.sh /mnt/backup
```

**A backup with `env` holds every secret of the installation.** Only the user who ran the script can
read it. Copy it to another machine, somewhere as safe as `docker/.env`. The script never deletes old
backups.

To go back to a backup:

```bash
./docker/restore.sh /mnt/backup/2026-12-24-031500
```

This **replaces** the database and all project files with those in the backup, so what was written since
is lost. It also puts back your CA certificates and PDF extensions, and leaves other files in those
folders alone. It never changes `docker/.env`.

A restore covers every part the backup holds. To restore only some of them:

```bash
./docker/restore.sh --only project-files,git-conflicts /mnt/backup/2026-12-24-031500
./docker/restore.sh --skip admin-files /mnt/backup/2026-12-24-031500
```

The other parts stay as they are now. The database and the files refer to each other, so restoring one
without the other can leave them inconsistent; the script says so before it asks.

The script asks before it starts. It refuses a damaged backup, and one whose git encryption key differs
from the one in `docker/.env`. If a restore fails, `api`, `collab` and `git-worker` stay stopped: fix the
cause and run it again.

Only one backup or restore runs at a time; a second one stops with an error. So a nightly backup that
starts during a restore is not made.

Try a restore on another machine before you need one.

#### Moving to a new server

Unpack the release there, or clone the repository, as in [Deploy](#2-deploy). Use the version that made
the backup, and upgrade afterwards. Then restore a backup that has `env`, `database` and `project-files`:

```bash
./docker/restore.sh /mnt/backup/2026-12-24-031500
```

Without a `docker/.env`, the script sets up a production installation before it restores the data. It
creates `docker/.env` from the backup, and `docker/pki/`. Then it downloads the images of the
release, or builds them in a clone of the repository. It lists these steps first, with the address
the installation will have, and starts only after you type `set up`. In a script of your own, `--yes` does
that only together with `--new-server`.

If the setup fails, fix the cause and run the same command again: it goes on with the setup. The site can't
be reached until everything is restored. If only the last step fails, starting the services, the script says
so. Then start them with `docker compose ... up -d` and don't restore again.

Stop the old installation first: both would use the same address and email account.

A backup doesn't hold compose files of your own. If you have some, such as the one of the
[egress policy](git-worker-egress-policy.md), copy them with the files they mount, and set `COMPOSE_FILE` before the
restore, as [Upgrading](#upgrading) shows. Without them the installation starts without your changes.

### Upgrading

Read first what changed, in the
[newest changelog](https://github.com/asciidocollab/asciidocollab/blob/main/CHANGELOG.md): the one you have
doesn't know the new version yet. Make a backup, then get the new version.

**From a release:** download and check the archive of the new version as in [Deploy](#2-deploy), next to the
folder `asciidocollab/`. In that folder, make the backup:

```bash
./docker/backup.sh
```

Go on only if the backup succeeds, because going back may need it. `docker`, `docker/git-ca` and
`docker/pdf-extensions` have to be real folders: if one is a link, put the folder it links to in its place first,
because unpacking replaces links. Then unpack the new version over the installation:

```bash
tar -xzpf ../asciidocollab-<new version>.tar.gz --strip-components=1 --no-overwrite-dir
./docker/generate-secrets.sh    # adds settings and certificates that are new; keeps the rest
docker compose -f docker/docker-compose.prod.yml up -d
docker compose -f docker/docker-compose.prod.yml restart caddy    # reads the new Caddyfile
```

The archive has no `docker/.env`, `docker/pki/`, backups, CA certificates or PDF extensions, so yours stay.
It replaces every file that came with the previous version, among them `docker-compose.prod.yml` and
`Caddyfile`. Keep your own changes to the stack in a second compose file.

**If you have a second compose file**, such as the one of the [egress policy](git-worker-egress-policy.md), add it
with its own `-f` after `-f docker/docker-compose.prod.yml` in every command of this guide. A command without it
starts the stack without your changes, and says nothing about it. `backup.sh` and `restore.sh` read the files from
a variable instead, which matters most for a restore, because it starts services:

```bash
export COMPOSE_FILE=docker/docker-compose.prod.yml:docker/docker-compose.egress.yml
```

**From the source:** make the backup in the same way, and go on only if it succeeds:

```bash
git pull
./docker/generate-secrets.sh
docker compose -f docker/docker-compose.prod.yml up -d --build
docker compose -f docker/docker-compose.prod.yml restart caddy
```

`docker compose` stops with `run ./docker/generate-secrets.sh again to add it` when the new version needs a
secret your `docker/.env` does not have. The script also drops `ASCIIDOCOLLAB_AGENT_NONCE_SECRET`, which nothing
reads any more.

The `migrate` job runs `prisma migrate deploy`, which applies the reviewed,
version-controlled migrations in `packages/db/prisma/migrations/`. It never
computes a schema diff of its own, so it cannot drop a column to make
the database match the schema file. It skips migrations that are already applied.

#### Upgrading an instance first deployed with `db push`

Earlier versions of this stack applied the schema with `prisma db push`, which
leaves no migration history. Such a database already has the tables but no
`_prisma_migrations` table, so `migrate deploy` would try to create everything
again and fail. Baseline it **once**:

```bash
docker compose -f docker/docker-compose.prod.yml run --rm --entrypoint sh migrate \
  -c 'node_modules/.bin/prisma migrate resolve --applied 0_init'
```

That records the baseline migration as already applied without running its SQL.
Subsequent upgrades then work normally. A fresh install needs none of this.

#### Moving from a source build to a release

This is for a source build from before 0.9.0. A later one has the same migrations as the releases, so move it to a
release that is at least as new, and leave out the comparison of the database below. It could delete newer data.

**Move an older build to 0.9.0, also when there is a newer release, and [upgrade](#upgrading) from there.** The
comparison is only right for 0.9.0. The data is in Docker volumes, which the release uses too, so only your settings
have to move. Download and check the archive of 0.9.0 as in [Deploy](#2-deploy), next to your clone,
`asciidocollab/`. The release has the same folder name, so rename the clone first:

```bash
mv asciidocollab asciidocollab-source
tar -xzpf asciidocollab-0.9.0.tar.gz
sudo cp -a asciidocollab-source/docker/{.env,pki,git-ca,pdf-extensions} asciidocollab/docker/
cd asciidocollab
./docker/generate-secrets.sh
```

An old clone has no `docker/git-ca`, so `cp` may say that it is missing. Everything else has to be copied. Copy your
own compose files too, with the files they mount, such as `docker-compose.egress.yml` and
`git-egress-allowlist.acl`, and add them with `-f` to every command below.

Replace the old containers and make a backup, which needs the container of the git worker that an old installation
doesn't have. `down` keeps the data; never add `-v`, which deletes it. From here until the last step nobody can reach
the site. Go on only if the backup succeeds:

```bash
docker compose -f docker/docker-compose.prod.yml down
docker compose -f docker/docker-compose.prod.yml create git-worker
docker compose -f docker/docker-compose.prod.yml up -d --wait postgres
./docker/backup.sh
```

Before 0.9.0, a change to the database schema rewrote the first migration, and `migrate` does not apply that
one twice. So compare your database with the schema of the release, once, and look at what will change:

```bash
docker compose -f docker/docker-compose.prod.yml run --rm -T migrate node_modules/.bin/prisma \
  migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script > schema-update.sql
less schema-update.sql
```

An empty file means that the comparison failed; without changes, it says `This is an empty migration`.

Apply it, and add the one index that this comparison doesn't cover:

```bash
psql="docker compose -f docker/docker-compose.prod.yml exec -T postgres psql -U asciidocollab -d asciidocollab -v ON_ERROR_STOP=1"
$psql --single-transaction < schema-update.sql
$psql <<'SQL'
CREATE UNIQUE INDEX IF NOT EXISTS "GitOperation_one_active_per_project"
  ON "GitOperation" ("projectId")
  WHERE "state" IN ('QUEUED', 'RUNNING', 'AWAITING_CONFLICT');
SQL
```

If one of them fails, nothing of that command was applied. Find the cause and repeat it before you go on. An
installation first deployed with `db push` also needs its
[baseline](#upgrading-an-instance-first-deployed-with-db-push) now. Then start the release:

```bash
docker compose -f docker/docker-compose.prod.yml up -d
```

A backup made before the move, the one above included, holds the old schema, so restore it with 0.9.0 too. `restore.sh` starts the services, so
after you restore such a backup, stop them at once with `docker compose -f docker/docker-compose.prod.yml stop`. Then
compare, apply and start again as above.

Earlier backups are in `asciidocollab-source/docker/backups/`. Move them before you delete that folder.

### Changing the domain

The web image works on any domain, because the browser calls the API and the
collaboration server on the address of the page it has open. To change the domain,
run `./docker/generate-secrets.sh --domain <new domain>` and then `up -d` again.
[Public address](../CONFIGURATION.md#public-address) lists what else to update.

### Rollback

Look up first, in `CHANGELOG.md`, whether the version you leave changed the schema. The older version brings its
older changelog.

**From a release:** unpack the archive of the previous version over the installation, as for an upgrade:
`tar -xzpf ../asciidocollab-<previous version>.tar.gz --strip-components=1 --no-overwrite-dir`.

**From the source:** run `git checkout <previous version>`, then `docker compose -f docker/docker-compose.prod.yml build`. Build before you restore: a restore starts the
images that are there, and those of the newer version would change the schema again.

Schema changes do not roll back by themselves. If the version you leave changed the schema,
put back the backup you made before the upgrade. What was written since is lost:

```bash
./docker/restore.sh docker/backups/<date and time>    # only if the schema changed
```

Then start the previous version:

```bash
docker compose -f docker/docker-compose.prod.yml up -d
docker compose -f docker/docker-compose.prod.yml restart caddy
```

### Logs and status

```bash
docker compose -f docker/docker-compose.prod.yml ps
docker compose -f docker/docker-compose.prod.yml logs -f api collab git-worker
```

Logs are JSON-file with rotation at 10 MB × 5 per container.

## 5. Troubleshooting

**`collab` exits immediately with a storage error.** It verifies at startup that
it shares a filesystem root with the api. Both must mount `project_storage` at
exactly `/data/storage`. If they diverge, edits are written to two different
places and overwrite each other, so `collab` refuses to start.

**`api` exits with `ASCIIDOCOLLAB_AUTH_EMAIL_FROM is required`.** Set it in
`docker/.env`. The api refuses to start without it, because users could not
verify accounts or reset passwords.

**Certificate issuance fails.** Confirm DNS resolves to this host and that port
80 is reachable from the internet. Let's Encrypt rate-limits failures, so fix
DNS before retrying repeatedly. The `caddy_data` volume must persist across
redeploys or every deploy re-issues.

**WebSocket connections are rejected.** `ASCIIDOCOLLAB_API_FRONTEND_URL`
must match the origin the browser uses. It is derived from `ADC_DOMAIN`,
so a mismatch usually means the domain changed in `docker/.env` without
recreating the containers (`up -d`).

**`migrate` fails with `P3005`, "The database schema is not empty".** The database was
first created with `db push`. Baseline it once, as described in
[Upgrading an instance first deployed with `db push`](#upgrading-an-instance-first-deployed-with-db-push).

## 6. Security

### What you have to protect

`docker/.env` and `docker/pki/` hold every secret in the deployment. Anyone who
can read them controls the instance, and the same goes for the backups `backup.sh` makes. They, the
backups in `docker/backups/` and the timestamped copies that rotation creates are gitignored and never
copied into an image. That does not cover a backup in another folder of the checkout, so choose one
outside it.

`docker/pki/ca.key` is the most sensitive file: it can mint certificates the
services will trust. No container ever needs it and none gets it: each
service is given its own certificate and key and the CA certificate, not the directory.
It stays readable only by you.

### What the stack does for you

- Only the reverse proxy is reachable from outside. The database publishes no
  port at all, and sits on a network with no route off the host.
- The API, the collaboration server and the git worker authenticate each other with
  mutual TLS, so nothing else on the host can use an internal endpoint, not even a
  compromised web container. The MCP server uses none of those channels and holds no key;
  it proves itself with a shared secret, over plain HTTP on the `edge` network.
- HTTPS is obtained and renewed automatically, HTTP is redirected, and responses
  carry HSTS, a content-security policy, and clickjacking/MIME-sniffing
  protections.
- The edge content-security policy is a floor. Every page gets exactly that
  policy (the web container's own is dropped), and so does every API response
  that sends none. An API response that sends a stricter policy of its own keeps
  it: a project file's SVG is served with `sandbox; default-src 'none'`, so it
  runs no script even when opened on its own, however it reached the project.
- Containers run as an unprivileged user with a read-only filesystem, no extra
  Linux capabilities, no ability to gain privileges, and CPU, memory and process
  limits. Nothing has access to the Docker socket.
- Base images are pinned by digest, so a rebuild cannot pull different content.

### Administering the database

Do not publish the Postgres port. Connect through the running container instead:

```bash
docker compose -f docker/docker-compose.prod.yml exec postgres psql -U asciidocollab
```

### Known limits

- **Script execution is not locked down.** The content-security policy restricts
  where images, fonts, styles and network connections may come from, and forbids
  framing the site. It still permits inline and dynamically evaluated scripts,
  because Next.js and the chart renderer require them, so it limits what an
  injected script can reach but does not stop it from running.
- **Secrets are passed as environment variables**, so anyone who can talk to the
  Docker daemon on the host can read them. Access to the daemon already equals root on
  that machine, so control who can log in to the host.
- **One instance of each service, on one host.** No replication or failover, and
  the collaboration server keeps open documents in memory, so it cannot be
  scaled to several replicas. A second git worker needs an
  `ASCIIDOCOLLAB_GIT_WORKER_ID` of its own and is never a replica of the first (see
  [Several git workers](../CONFIGURATION.md#several-git-workers)). Nothing copies backups off the host, and there is no
  log aggregation or metrics. Connect your own.
- **Upgrades apply database migrations automatically.** Take a backup first; see
  [Upgrading](#upgrading).
- **Saving through the editor's REST path is last-writer-wins between people.** When a file is edited without a
  collaboration session (the editor's legacy mode), a save replaces the whole text with no version check, so of two
  people saving the same file the later one wins. Viewers
  are refused and every save is in the audit log. Agents never write this way.

#### LLM agents and MCP

We accepted these trade-offs when we built the agent interface.

- **Revocation reaches streams on other api replicas within 30 seconds.** Revoking or pausing a grant, removing a
  member, switching a project's agents off or the instance's setting closes the agent's event streams at once on the
  api process that handled the change. Any other api process notices on its next periodic check of each stream,
  every 30 seconds (`ASCIIDOCOLLAB_AGENT_STREAM_RECHECK_PERIOD_MS`). This stack runs one api, so the case arises only
  if you run more.
- **Versions, change reports and claims live in the collaboration server's memory.** The revision journal behind
  `ETag`s and "what changed since" answers, and the regions agents claimed, are lost when `collab` restarts. Nothing
  in a document is lost: after a restart an agent's old version is "too old", so its change report says to re-read,
  its next edit is refused with the current version, and it claims its regions again.
- **One internal call between the last permission check and a write.** An agent's write is checked again just
  before it is applied, then sent to `collab`. A role downgrade or revocation that commits during that one call (at
  most 5 seconds; `collab` drops work whose deadline passed) does not stop the write already on its way.
- **Prompt injection is not prevented.** File text and comments reach agents marked as untrusted text written by
  people, but nothing makes an agent obey that marking. Instead, limits outside the agent hold: an agent never exceeds its user's
  current role, owners choose what agents may do per project, changes go through review unless the owners decide
  otherwise and the project has git history to return to, large deletions wait for a person, and daily quotas and the
  audit log bound and record what an agent does.
- **Restarting `mcp` ends every MCP session.** The tokens it exchanged live only in its memory, so
  each assistant has to reconnect, and opens a new session with its own token, after a restart or an upgrade.
- **Several approved people can slow `mcp` down on purpose, together.** It has 8 places for messages over 64 KiB,
  3 for one person, and a message takes one for every 10 MiB. Each may arrive as slowly as 32 KiB a second, so a file of
  20 MiB may hold three places for about 14 minutes. While three people do that, everybody else's messages over 64 KiB wait 5 seconds and get a `503`. Two or more
  who also leave large answers unread can have everybody's reads refused until their connections are cut, and three or
  more doing their worst may use up the container's 1 GB, which restarts `mcp`. Caddy's log shows such uploads as `/mcp`
  requests that take minutes, with the address they come from. A project's administrator ends it by disconnecting the
  agents in the project's agent list. An upload already arriving may still finish; restarting `mcp` ends it at once.
- **Run one `mcp` replica.** A session lives in the memory of the process that opened it, and nothing sends an
  assistant's next request to the same process. With two replicas, requests that reach the other one get a 404.
- **A stolen access token works until it expires.** Assistants send plain Bearer tokens, as the MCP specification
  requires. Someone who copies one can use it at `/mcp`, with the rights of its grant, for at most 10 minutes, or
  until the grant is revoked. It works nowhere else, and it can't be renewed without the refresh token. If a refresh
  token is copied and both copies are used, the grant is revoked. The edge log shows `REDACTED` in place of the
  `Authorization` header; never set Caddy's `log_credentials`.
- **Some programs are not proven to be what they say.** Cursor, Gemini CLI and Junie use a client ID that ships with
  AsciiDoCollab and is public, so another program can use it too. A program that receives its access on the person's
  own computer is not proven either, even with a published page: any program there can listen on that address. The
  consent page says when a name is not verified and where access is sent, and asks people to go on only if they
  started the connection themselves.
- **The api makes HTTPS requests to addresses an administrator reviews.** A program that is not on the list names the
  page that identifies it. The api fetches the page only when an administrator presses *Review*, and refreshes it at most
  once a day after approval. It follows no redirect and connects to public addresses only, so a page can't point it at
  your private network. It connects directly: an outbound proxy set with `HTTPS_PROXY` is not used. Where only a
  proxy leads out, add such a program by hand.
- **A change of an agent's access or of a project's agent policy is checked at once.** Each open agent stream of the
  project rechecks its access immediately on the api process that handled the change, and within 30 seconds on any
  other, like a revocation.
- **An open MCP event stream may keep delivering for up to 30 seconds after revocation.** `mcp` relays the api's
  event stream for the project, so it ends when the api closes that stream: at once on the api process that handled
  the change, and within 30 seconds on any other, the same limit as the api's own streams above. Every tool call and
  resource read after the revocation is refused. Revoking only the MCP token (RFC 7009) counts as a revocation too:
  the api closes every stream opened with it or with a token exchanged from it, and `mcp` then finds the token it
  holds refused and ends the session with all its streams. If that held token is already due for renewal (the
  assistant sent nothing for about four minutes), `mcp` cannot tell without the assistant's credentials: the session
  stays open, delivering nothing, until the assistant's next request is refused or the session's idle time ends it.
- **The api counts MCP assistants apart by the address `mcp` forwards.** `mcp` calls the api directly and names the
  assistant's address, as Caddy gave it, in `X-Forwarded-For`. The api believes that header from `mcp`'s fixed
  address (`ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES`) and for two limits only: the failed-authentication limit
  (`ASCIIDOCOLLAB_AGENT_FAILED_AUTHENTICATION_RATE_LIMIT_MAX`, 30 a minute), which a token the api refuses to
  exchange spends, and the exchange's own limit (`ASCIIDOCOLLAB_AGENT_OAUTH_EXCHANGE_RATE_LIMIT_MAX`, 600 a minute),
  which every new MCP session and every renewed token spends. So one assistant whose tokens fail locks out only
  itself. Everything else, the audit log included, still knows MCP traffic by `mcp`'s own address; the agent
  interface itself is limited per grant and per client. Whoever controls the `mcp` container can name any address
  to those two limits, which is why the setting lists `mcp` alone.
