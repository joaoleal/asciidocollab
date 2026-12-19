# Phase 0 Research: Git Repository Synchronization

**Feature**: `048-git-repository-sync` | **Date**: 2026-08-24 | [spec.md](./spec.md)

All open decisions from the spec's Clarifications plus the technical unknowns surfaced while
drafting the plan are resolved below. Each entry: **Decision / Rationale / Alternatives considered**.

---

## D1. Git engine — system `git` binary

- **Decision**: Drive the real `git` program via `execFile` (array-arg form; no shell), wrapped by a
  thin `simple-git`-style adapter, running inside the sandbox worker (see D2).
- **Rationale**: Only the CLI provides a real recursive 3-way merge with conflict staging, conflict
  markers, and `merge --continue/--abort` — required by the chosen inline-3-way conflict UX
  (FR-019). Best large-repo performance and best-maintained of all options. Its one real weakness —
  argument injection — is mitigated in code (array args, `--end-of-options`/`--` separators, strict
  validation of every ref/path/remote) and contained by the sandbox.
- **Alternatives considered**: **isomorphic-git** (pure JS) — rejected: no recursive merge strategy,
  no abort/continue, slower on large repos (would force a weaker conflict UX than chosen).
  **nodegit** (libgit2) — rejected: effectively unmaintained (no stable release in >12 months),
  Node 24 ABI/prebuild fragility in containers, no capability advantage over the CLI. **wasm-git** —
  browser-oriented, no server benefit.

## D2. Compute topology — bounded warm git-worker pool (the worker *is* the sandbox)

- **Decision**: A **bounded, autoscaling pool of long-lived git-worker containers** (new app
  `apps/git-worker`), sized to load — not to project count — each consuming a shared job queue (D3).
  A worker runs `git` via `execFile` **inside itself**; each job operates on one project's directory,
  and before each content-touching job the worker scrubs the transient git state an earlier job may
  have left behind (see "Per-job scrub" below). No docker-in-docker and no container spawned per
  operation.
- **Per-job scrub (clarified)**: "clean" means free of *leftover git state*, never "content reset".
  The project's working tree **is** its live content store — collaborative write-backs, REST saves and
  uploads land there — so every uncommitted edit and every new file lives in it as an uncommitted
  change. The original clean-start (`git reset --hard` + `git clean -fdx` before every job) therefore
  destroyed users' work: closed documents' edits and new files were gone before a pull or branch
  switch could capture them (only open documents are flushed from Yjs). The scrub is now
  `recoverInterruptedGitState`: remove lock files older than twice the per-command kill timeout, abort
  a merge a crashed job left in progress, and clear unmerged entries a crashed switch's stash-pop
  left — leaving tracked modifications, untracked and ignored files untouched. A pull or a switch then
  shelves ALL uncommitted project content (and the index) into a stash-shaped commit pinned by the
  backup ref (D14), runs the merge/checkout over a clean `HEAD`, and re-applies the work as
  uncommitted changes — the same shape as `git pull --autostash`, so no service commit enters the
  user's history. A re-apply that overlaps the incoming change is an ordinary conflict. Cross-project isolation never relied on the reset: each project has its own working
  tree, resolved from the job's own project id. FETCH/PUSH (ref-only) skip the scrub.
- **Rationale**: Reconciles the three rejected shapes from clarification — per-project containers
  (sprawl), per-op containers (~0.5 s startup tax on every status/commit), and pure-JS (capability).
  Repository state (the `.git` dir + working tree) persists per project on the shared storage volume;
  only compute is pooled and warm. Mirrors the CI-runner model.
- **Reconciliation required** (see D11): this reframes the Architecture Constitution's "Docker
  container **per git operation**" into a per-job-scoped **shared worker pool**, and honors "no git
  on the host" (git runs only inside worker containers, never the API host).
- **Alternatives considered**: dockerode spawning a fresh container per op (rejected: latency +
  greenfield container-management code for no isolation gain over a clean per-job workspace); running
  git in the API process (rejected: violates "no git on the host", blocks Fastify workers for
  minutes).

## D3. Job dispatch — a polled `GitOperation` work-list table (no queue library)

- **Decision**: No external queue/broker. **Short** git ops (status, diff, stage/unstage, branch list,
  commit-without-push) are handled by a **direct internal-HTTP call** to a git-worker, reusing the
  collab internal-server transport pattern (shared-secret / mTLS) that already exists. **Long**,
  network-bound ops (import/clone, pull, push) are dispatched via the **`GitOperation` table**: the API
  inserts a `QUEUED` row and returns `202`; git-workers poll and claim the next row with a single
  `SELECT … FOR UPDATE SKIP LOCKED` (the canonical safe-claim), run it, and update `state`/`progress`
  on the same row. **Mutating** short ops (stage/unstage/commit/discard/amend) still acquire the
  per-project single-flight guard (D4) before touching the working tree/index — they are refused (`409`)
  while a content-changing op holds it — so FR-009 holds across both transports. **Read-only** short ops
  are lock-free and, during a running content-changing op, are served from last-known status (D15)
  rather than shelling to `git`.
- **Rationale**: The workload is a handful of **human-triggered** git ops per project — nowhere near the
  volume that justifies a broker. The `GitOperation` row already exists for status/progress/the
  write-lock, so it doubles as the work list at zero extra machinery. This avoids introducing the repo's
  first async-framework dependency (see D-removed) and keeps the only raw SQL to one well-understood
  claim query, confined behind `GitOperationRepository.claimNextQueued`.
- **Alternatives considered**: **pg-boss** (rejected as over-engineered for this volume — a whole
  durable-queue framework and schema to schedule a few user-clicked operations; it also became the
  repo's first async framework, a decision bigger than this feature). **BullMQ** (rejected: needs Redis,
  not in the stack). **Synchronous in-request** like clone (rejected: ties up an API worker and the HTTP
  connection for a minutes-long op, and can't survive a restart).

## D4. Single-flight, write-lock & crash recovery — the `GitOperation` row is the single source of truth

- **Decision**: Enforce "one git operation per project at a time" (FR-009) and the content-changing
  **write-lock** (FR-031a) with a **partial unique constraint** on the `GitOperation` table (at most one
  row per `projectId` in a non-terminal state). The same row drives progress (FR-024) and the presence
  "git activity" signal (FR-031). The worker writes a `heartbeatAt`; **crash recovery needs no separate
  scheduler** — `claimNextQueued` first fails any non-terminal op whose heartbeat is stale (worker died)
  and clears its guard, then claims (an optional periodic tick is belt-and-suspenders). The single guard
  covers **all mutating ops** regardless of transport (long table-dispatched ops and short mutating RPCs
  alike, D3). No Postgres advisory locks and no queue-library singleton — one mechanism.
- **Rationale**: Git ops run in a separate worker and the API may be multi-instance, so the guard must be
  shared DB state — but a durable row with a uniqueness constraint already provides that, and a heartbeat
  sweep is a few lines versus reasoning about connection-scoped advisory-lock lifetimes held for minutes.
  The `SKIP LOCKED` claim (D3) also prevents two workers grabbing the same row.
- **Alternatives considered**: Postgres advisory locks (rejected: connection-scoped locks held for the
  whole op complicate lifecycle and add a second locking mechanism); `InMemoryActiveCloneRegistry`
  (rejected: process-local only).

## D5. Credential storage & encryption — reuse `SessionEncryption`, new key + store

- **Decision**: Encrypt the per-connection access token with the existing **AES-256-GCM
  `SessionEncryption`** primitive, instantiated with a **dedicated new key**
  `git.credentialEncryptionKey` (base64 32-byte, config + env, format-validated like
  `auth.session.encryptionKey`). Store the ciphertext in a new `GitCredential` store row; the existing
  dormant `GitRepository.credentialRef` points to it. The plaintext token never touches logs, the DB,
  the working tree, or the client.
- **Rationale**: The security constitution mandates AES-256 at rest; `SessionEncryption`
  (`iv:tag:ciphertext`, aes-256-gcm) is a clean, tested reusable primitive. A separate key isolates
  credential blast radius from session data. `credentialRef` is currently inert scaffolding — this
  wires it to a real store.
- **Execution-time handling (Security Constitution 1.3.0)**: the worker decrypts the token only into
  memory for the duration of a job and supplies it to `git` **out-of-band** — via an ephemeral
  credential helper / `GIT_ASKPASS` script or environment, **never** as a process argument, in the
  remote URL, in `.git/config`, in the working tree, or in any log. The token is scrubbed from memory
  after the job. `tokenHint` (last 4 chars) is the only credential-derived value ever returned to a
  client.
- **Alternatives considered**: store token on `GitRepository` directly (rejected: mixes secret with
  metadata, harder to rotate/redact); external KMS (rejected: no KMS in stack, over-scoped for now).

## D6. Landing pulled/merged content into live Yjs documents — new "replace full content" apply mode

- **Decision**: Add a **new collab internal endpoint** `POST /internal/collab/apply-full-content`
  `{ projectId, yjsStateId, content }` → `{ applied }` that reconciles the document's `Y.Text`
  ("codemirror") to `content` by applying the **minimal set of edits** (a text diff between the current
  live text and `content`) in a **single Yjs transaction** — NOT a delete-all + re-insert (S2). This
  forces writeback of both the Yjs blob and the materialized file. Expose it via a new domain port method
  `CollaborativeContentWriter.replaceContent(projectId, yjsStateId, content)`, implemented on the
  existing `HttpCollaborativeContentEditor` transport (shared-secret + optional mTLS, reused verbatim).
- **Rationale**: The current apply model is literal find/replace only; a pull/merge produces a whole new
  file body that must reach open editors (FR-006) and survive save-back (FR-007) — writing the file on
  disk is not enough (the open room ignores disk and would overwrite it on next writeback). Applying a
  **minimal diff** (rather than replacing the whole text) preserves collaborators' cursors, selections,
  and undo history and keeps the CRDT delta small — important for Principle VIII (editor integrity) and
  XIII (responsiveness). The diff is trivial to compute with the same JS diff lib used to render diffs.
  `CollaborativeContentReader` (already present) is reused unchanged to read live text (for the diff base
  here and for commit capture in D7).
- **Alternatives considered**: whole-`Y.Text` delete-all + insert (rejected, S2: destroys cursors/undo,
  huge deltas); write file on disk and let writeback pick it up (rejected: race + the room ignores disk
  while a session is live).

## D7. Live-aware content capture for commit/push — reuse the download/clone resolver

- **Decision**: When staging/committing, read each active document's **live** content via
  `CollaborativeContentReader` (fall back to the file-store projection for dormant docs), reusing the
  same `resolveDownloadContentSource(..., 'fail')` pattern the clone/download paths already use. If a
  live read fails for an actively edited doc, **abort the commit** (FR-030) rather than commit stale
  bytes.
- **Rationale**: FR-005 requires commits reflect the latest live edits. This exact problem is already
  solved for download/clone; reuse it rather than re-derive.
- **Alternatives considered**: read the disk projection directly (rejected: lags live edits by the
  writeback debounce — would publish stale content).

## D8. Network egress control — deny-by-default, allowlist enforced at the network layer

- **Decision**: Git-worker containers run with **egress denied by default**; only the host(s) of the
  connection's configured `remoteUrl` (and the provider's known git endpoints) are reachable. The
  allowlist is enforced at the **network layer** (network policy / egress proxy) — **not** by URL-string
  validation alone. Additionally, git is configured to **not follow cross-host redirects**
  (`http.followRedirects` restricted), and the remote host is validated against the provider allowlist at
  connect time (S5). Config: `git.egress.allowedHosts` (+ provider defaults).
- **Rationale**: Reconciles the Security Constitution's git-sandbox network rule with the unavoidable
  need to reach a remote while closing redirect-based and DNS-rebinding SSRF (a malicious remote must not
  be able to bounce the worker to an internal host). Honors the Principle IX sandbox intent.
- **Alternatives considered**: URL-string allowlist only (rejected, S5: bypassable via redirect/DNS);
  unrestricted worker egress (rejected: SSRF/exfiltration surface); literal "no network" (rejected:
  impossible for sync).

## D9. Diff & merge presentation — client-side

- **Decision**: Conflict resolution and diff views render **client-side** in `apps/web`. The worker
  supplies base/ours/theirs text (from git's index stages) and unified diffs (`git diff`
  machine-readable); the browser renders them with a JS diff/merge view (jsdiff-family, bundled — no
  external host). The resolved text is sent back and applied by the worker (`git` writes the
  resolution, stages, and continues the merge).
- **Rationale**: Honors Principle X (no server-side rendering of document content) and Principle XIII
  (responsiveness); keeps AsciiDoc content on the client for display.
- **Alternatives considered**: server-rendered diffs (rejected: Principle X).

## D10. Ignored / hidden internal metadata

- **Decision**: A managed `.gitignore` guarantees `.collab/`, `.git/`-internal probes, and other
  platform artifacts are never tracked (FR-008); the worker never stages them. The **file-tree API and
  web tree filter out** `.git/` and `.collab/` entirely (FR-008a) — they are never surfaced as nodes
  and file-operation routes reject any path resolving into them. User-facing dotfiles
  (`.gitignore`, `.gitattributes`, `.github/`) remain normal editable files.
- **Rationale**: Directly from the `.git`-hidden clarification; reuses the existing path-traversal
  guard (`resolveSafe`) extended with an internal-prefix denylist.

## D11. Constitution reconciliation — RATIFIED via amendment

- **Decision**: The two **reference** constitutions are amended (their wording predated a real sync
  feature); the **governance** constitution is left untouched. (a) Architecture Constitution **2.6.0** —
  git runs only in sandboxed `apps/git-worker` containers, never a host process, served by a bounded
  warm pool with single-project-scoped, freshly-cleaned jobs; plus a narrow Data Access
  documented-justification exemption for the single `SELECT … FOR UPDATE SKIP LOCKED` job-claim query
  (confined behind `GitOperationRepository.claimNextQueued`). (b) Security Constitution **1.3.0** — Git
  Sandbox Security reframed to permit the warm pool with per-job scrub + no cross-project state,
  deny-by-default egress allowlisted to the configured remote, and out-of-band credential handling.
  (c) Governance Principle X — **NOT amended**. Git-sync egress is documented at feature scope as a
  user-consented, allowlisted publish (destination is a per-project user-configured remote; egress only
  on explicit user action), which satisfies Principle X's existing gate and is distinct from
  rendering/export egress. An AI unilaterally editing a non-negotiable was the wrong move; if the team
  wants the clarification in the constitution, they ratify it separately.
- **Rationale**: The reference-doc wording came from the dormant FR-011 scaffold and was impossible for
  real sync; the intent (isolation, minimal blast radius, no host git) is preserved and strengthened
  (per-job scrub, network-layer egress allowlist, credential-handling rule). Keeping the non-negotiable
  Principle X text unchanged and handling the egress reasoning at feature scope is the smaller, safer
  governance footprint.

## D12. Large binary assets (FR-041) — Git LFS in the worker image

- **Decision**: Include `git-lfs` in the worker image; assets over a configurable size threshold are
  handled as LFS objects. Non-text assets remain opaque bytes (no merge; choose-a-side on conflict).
- **Rationale**: Keeps large binaries usable without bloating pack history; LFS is the standard
  mechanism and needs no bespoke code.
- **Alternatives considered**: store large assets in-repo (rejected: repo bloat, slow clones).
- **Attaching to an LFS remote** (connect, re-attach): attach never writes the working tree, so it
  cannot leave pointer text there. When the branch tip's `.gitattributes` declares `filter=lfs`, it
  installs the filter locally (so status compares a project file with the object through the clean
  filter and a commit stores a pointer) and runs `git lfs fetch` with the pin and a command-line
  `lfs.url`, so a later checkout of a tracked file smudges from the local store. A failed download
  fails the attach and removes what it created. Tested with real git-lfs.
- **Re-attaching drops no commits**: when an attach moves an existing local branch whose tip the
  remote's history does not contain, the old tip is first pinned as `refs/adc/undo/<uuid>` — a
  recovery handle in the backup-ref namespace's terms (no snapshot, never elected as an undo point),
  retired by the next content operation's inline prune. Refusing to re-attach over unpushed commits
  was the alternative; it was rejected because re-pointing usually happens precisely when the old
  remote is gone, leaving nowhere to push them.

## D13. Delivery phasing

- **Decision**: Ship by the spec's prioritized, independently-testable user stories: **P1 import →
  P2 commit/push → P3 pull → P4 branching → P5 conflicts → P6 init**, then the additive bundles
  (collaboration-aware safety, history/diff/discard, remote automation & extras). Each story is a
  runnable, testable slice per the constitution's phased-delivery rule.
- **Rationale**: This is a large feature; slicing by user story keeps every phase shippable and keeps
  the write-lock / live-apply machinery (needed from P1's import bootstrap onward) incrementally
  exercised.

## D14. Flush open documents before pull / branch switch (data-loss fix, S1)

- **Decision**: Before running a pull or branch switch, **flush every affected open document's live text
  into the working tree first** (the same flush used before a commit, D7). Only then does `git`
  merge/checkout run — so it operates on the true current content, live edits participate in the merge as
  ordinary local changes, and any genuine conflict surfaces through the normal conflict flow (D9). The
  write-lock (FR-031a) prevents new edits racing in after the flush. Uncommitted local changes that would
  be overwritten follow git's own rules — offered via stash (FR-042) or a clear block (FR-018).
- **Rationale**: The authoritative content of an open doc is the Yjs text, which runs ahead of the on-disk
  projection by the writeback debounce. Without the pre-flush, a pull would merge against **stale** disk
  content and then the landing step (D6) would clobber the un-flushed live edits — silent data loss.
  Flushing first is a one-line ordering rule that reuses existing machinery and closes the hole.
- **Alternatives considered**: warn-and-proceed without flushing (rejected: loses recent edits);
  three-way-merge the live Yjs state against git directly (rejected: overengineered — flushing lets git
  do the merge it's good at).

## D15. Status & diff consistency for actively-edited files (S3)

- **Decision**: File-tree status **badges** are served from the working-tree projection (refreshed on
  writeback, ≤ debounce) and are treated as **eventually-consistent** — acceptable for a badge, and
  documented as such. The two moments that must be exact do a **live read of the single file involved**:
  (a) capturing content for a **commit** (D7), and (b) opening the **diff or conflict view** for a
  specific file. No per-file live read is done on every tree-status poll.
- **Rationale**: Correctness where it matters (commit, explicit diff) without paying a live-read cost per
  file on every status refresh (FR-027 wants near-real-time badges). Reuses `CollaborativeContentReader`
  for the exact cases.
- **Alternatives considered**: live-read every file on every poll (rejected: expensive, defeats
  responsiveness); trust the projection everywhere (rejected: a commit/diff could show stale content).

---

## D16. Bitbucket Cloud and Bitbucket Data Center — provider strategies and credential usernames

- **Decision**: Two Bitbucket providers. `bitbucket` stays Bitbucket Cloud (existing rows keep
  working unchanged); `bitbucket-datacenter` is new. Provider-specific behaviour — display name, the
  username git sends, whether an account username is accepted — lives behind a per-provider
  `GitProviderStrategy` (`packages/domain/src/value-objects/project/git-provider-strategies.ts`);
  the web mirrors the presentation half in per-provider descriptors
  (`apps/web/src/lib/git/git-provider-descriptors.ts`: label, icon, URL placeholder, token guide,
  username field, URL recognition). Webhooks or pull requests can add a method per strategy later
  instead of a new switch. Git always uses HTTP Basic auth with the token as the password via
  `GIT_ASKPASS`; the username per provider:

  | Provider | Username | Source |
  |---|---|---|
  | GitHub | `x-access-token` | GitHub App installation tokens use it ([docs](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)); PATs are accepted with it in practice — not stated on a doc page we found |
  | GitLab | `oauth2` | PATs: "Username: Any string that is not empty. GitLab does not validate this value." ([docs](https://docs.gitlab.com/user/profile/personal_access_tokens/)); OAuth: "You should use `oauth2`" ([docs](https://docs.gitlab.com/api/oauth2/)) |
  | Bitbucket Cloud | `x-token-auth` | API tokens: "you can also use the static username `x-bitbucket-api-token-auth` or `x-token-auth`" ([docs](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/)); repository/project/workspace access tokens use `x-token-auth` ([repo](https://support.atlassian.com/bitbucket-cloud/docs/using-access-tokens/), [project](https://support.atlassian.com/bitbucket-cloud/docs/using-project-access-tokens/), [workspace](https://support.atlassian.com/bitbucket-cloud/docs/using-workspace-access-tokens/)); OAuth: "The literal string `x-token-auth` as a substitute for username is required" ([docs](https://support.atlassian.com/bitbucket-cloud/docs/use-oauth-on-bitbucket-cloud/)) |
  | Bitbucket Data Center | the account username for a **personal** HTTP access token; `x-token-auth` for a **project/repository** token | "you can use your user's access token as a substitute for your password"; "When using basic auth with project or repository tokens, you must set the username to `x-token-auth`" ([HTTP access tokens, DC 11.0](https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html)) |

  So only Data Center needs a user-supplied username, and only for personal tokens: the optional
  `accountUsername` (stored next to the encrypted token in `GitCredential.accountUsername`, plaintext,
  redacted from request logs) is sent when given, otherwise `x-token-auth`.
- **Basic, not Bearer**: Data Center also accepts `Authorization: Bearer` (via `http.extraHeader`),
  but that would put the token in git config/argv, and the same page warns of "known issues with
  Bearer Auth and Git LFS" and recommends Basic for LFS. Basic through `GIT_ASKPASS` keeps the
  credential invariant (never in argv, URL, `.git/config` or logs). Note the page also contains a
  sentence saying project/repository tokens work "only with Bearer authentication", contradicting the
  `x-token-auth` Basic instruction above it; we follow the explicit Basic instruction, and it is the
  first thing to check against a real server.
- **App passwords**: Atlassian calls API tokens "the long term replacement for App passwords"
  ([docs](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/)); an App password
  authenticates with the real Bitbucket username, which the Cloud strategy does not send, so App
  passwords are not supported. The token guide links API-token creation
  ([docs](https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/)); clone needs
  `read:repository:bitbucket`, push also `write:repository:bitbucket`.
- **Data Center URLs**: clone URLs are `https://<host>[:port][/<context>]/scm/<project>/<repo>.git`
  (the `/scm/` shape is documented; a context path is a deployment choice). URL validation already
  accepts ports and paths. *(Superseded by the next item.)* At first the host had to be added to
  `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` on the api and the worker, and the SSRF guard still
  refused hosts resolving to private addresses, which blocked a Data Center server on an internal
  network. That was the open question.
- **Data Center server per connection (resolves the open question)**: the user creating a Data Center
  connection names its server base URL (`https://host[:port][/context]`). The domain
  (`normalizeDataCenterServerUrl`, through the strategy's `serverUrlFor`) requires strict HTTPS: no
  user info, query, fragment, percent-encoding or dot segments. The remote must be
  `/scm/<PROJECT>/<repo>` under exactly that host, port and context. The normalized value is stored
  in `GitCredential.serverUrl` and audited on connect, import, initialize and rotation (a rotation
  keeps it). The worker's `RemoteEgressGuard` re-validates it on every use, then:
  - resolves the host once;
  - refuses loopback, link-local (metadata), unspecified, multicast and reserved addresses, IPv4
    embedded in IPv6, the administrator's `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`, and the
    cloud host-service addresses that sit inside otherwise-allowed ranges, by exact address: AWS
    `fd00:ec2::254` (IMDS) and `fd00:ec2::253` (DNS), GCP `fd20:ce::254`, Oracle
    `fd00:c1::a9fe:a9fe`, Azure WireServer `168.63.129.16`, Alibaba `100.100.100.200` (each taken
    from its provider's documentation; AWS's IPv6 time-sync address was not confirmed and is not
    listed);
  - allows private (RFC 1918, CGNAT, ULA) and public addresses;
  - probes the unauthenticated `GET <server>/rest/api/1.0/application-properties` ("No authentication
    is required to call this resource", [REST docs 7.21](https://docs.atlassian.com/bitbucket-server/rest/7.21.0/bitbucket-rest.html))
    and requires the documented shape: a dotted `version`, a `buildNumber` and a `displayName`
    containing "Bitbucket";
  - pins the vetted address: `http.curloptResolve` for git (git ≥ 2.37), a pinned `lookup` with
    SNI on the host name for the probe and webhook REST calls, and — for git-lfs, a Go program with
    its own resolver that ignores the curl option — a loopback HTTP CONNECT proxy inside the worker
    (`pinned-connect-proxy.ts`), handed to git as `http.proxy`, which both git and git-lfs honour.
    The proxy tunnels only to an admitted `host:port` and connects to the vetted address, never
    resolving a name; TLS stays end to end. Inherited `HTTPS_PROXY`/`NO_PROXY`/`ALL_PROXY` are
    dropped from those calls so the environment cannot route git-lfs around it. Tested with git-lfs
    3.7.1 importing an LFS repository from a server whose name resolves nowhere: it fails without the
    proxy entry and succeeds with it, at the first DNS answer even when later answers differ.

  Refusals carry fixed codes (`remote_address_not_permitted`, `not_bitbucket_datacenter_server`,
  `datacenter_servers_disabled`) and never echo the server's answer.
  `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled` restores the allowlist-only rule.

  Residual risk, accepted and documented in `CONFIGURATION.md` and
  `docker/git-worker-egress-policy.md`:
  - a user can reach any internal HTTPS host and port outside the deny list, and the error codes act
    as a coarse port scan;
  - the probe is a fingerprint, not an authentication;
  - a user-named server is reached through the worker's own proxy, never a deployment forward
    proxy, so the network layer must allow direct egress to it;
  - an LFS object smudged by a later local checkout (pull, switch) carries no pin and no
    credential — certificate verification still applies, and a private server refuses it;
  - only the cloud host-service addresses listed above are refused by exact address.

  Alternatives rejected:
  - an admin allowlist of private hosts (the user asked for no per-server env edits);
  - trusting the remote URL's host without a separate server field (the context path is ambiguous,
    and the field makes the exemption explicit and auditable);
  - skipping the probe (it would turn the worker into a general internal HTTPS client).

  The `displayName` rule follows the documented example ("Example.com Bitbucket"). It has not been
  checked against a live Data Center 8.x/9.x server.
- **TLS**: `http.sslVerify=true` is pinned in the secure `-c` config and `GIT_SSL_NO_VERIFY` is
  stripped from git's environment; a private CA is trusted through
  `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH` (→ `-c http.sslCAInfo=<path>`, checked readable at startup).
  There is deliberately no way to disable verification.
- **OAuth for Data Center — deferred**: Data Center is an OAuth 2.0 provider
  (`/rest/oauth2/latest/authorize`, `/rest/oauth2/latest/token`, PKCE, `REPO_READ`/`REPO_WRITE`;
  [docs](https://confluence.atlassian.com/bitbucketserver/bitbucket-oauth-2-0-provider-api-1108483661.html),
  [incoming link](https://confluence.atlassian.com/bitbucketserver/configure-an-incoming-link-1108483657.html)),
  but its documentation describes using those tokens as REST Bearer tokens only, not for git over
  HTTPS, and every server needs its own per-instance client registration. Guided connect therefore
  stays Cloud/GitHub/GitLab only; `POST …/git/oauth/bitbucket-datacenter/start` answers `400`.
- **Error wording**: Atlassian does not document Data Center's git HTTP error bodies; classification
  relies on the HTTP status git reports (401/403/404), the same as the other providers.
- **Alternatives considered**: one `bitbucket` provider with a "self-hosted" flag (rejected: the
  username rules, token guide, OAuth and URL shape all differ, and an explicit provider keeps rows
  self-describing); asking every provider for a username (rejected: only Data Center personal
  tokens need one; elsewhere it is a field people would fill wrongly).

---

## D17. Live remote updates — provider webhooks, polling as the fallback

- **Problem**: the background refresh fetched every open repository every 10 s and every idle one
  every 5 min — about 360 fetches an hour for each open project, nearly all of them finding nothing.
- **Decision**: register a **push webhook** on the provider when the credential allows it, and drop
  background fetching to an infrequent **safety net** (default 10 min, open or idle) for a repository
  whose webhook is active. Where a webhook cannot be registered (no public URL configured, token
  lacks the permission, provider refuses or is unreachable, remote is not a supported provider)
  the repository keeps today's polling cadence, and the UI says which and why.

### Provider findings (official documentation)

| Topic | GitHub | GitLab | Bitbucket Cloud | Bitbucket Data Center |
|---|---|---|---|---|
| Create / delete | `POST /repos/{owner}/{repo}/hooks` → `201` with `id`; `DELETE …/hooks/{hook_id}` → `204` ([REST: repository webhooks](https://docs.github.com/en/rest/repos/webhooks)) | `POST /projects/:id/hooks` (`url`, `token`, `push_events`, …); `DELETE /projects/:id/hooks/:hook_id`, idempotent; creation limited to 5/min per user per project ([Project webhooks API](https://docs.gitlab.com/api/project_webhooks/)) | `POST /repositories/{workspace}/{repo_slug}/hooks` → `201 webhook_subscription` (`description`, `url`, `active`, `secret`, `events`); `DELETE …/hooks/{uid}` → `204` ([API swagger](https://api.bitbucket.org/swagger.json)) | `POST`/`GET /rest/api/1.0/projects/{key}/repos/{slug}/webhooks`, `DELETE …/webhooks/{id}`, body `{name, events, configuration:{secret}, url, active}` ([REST 7.21](https://docs.atlassian.com/bitbucket-server/rest/7.21.0/bitbucket-rest.html) — from a summary of that page, not read verbatim) |
| Permission | `admin:repo_hook` (read, write, ping, **delete**); `write:repo_hook` cannot delete ([OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)); fine-grained "Webhooks: write" ([fine-grained permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) — page truncated, from its summary); deleting needs owner/admin on the repository | Maintainer or Owner role ([Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)); the `api` scope — `write_repository` "Does not support API authentication" ([token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/)) | `read:webhook:bitbucket` + `write:webhook:bitbucket` to create, `delete:webhook:bitbucket` to delete (swagger); the `webhook` scope "is required for any webhook related operation" ([API scopes](https://developer.atlassian.com/cloud/bitbucket/bitbucket-cloud-rest-api-scopes/)) | "repository admins can create repository-level webhooks" ([Manage webhooks](https://confluence.atlassian.com/bitbucketserver/manage-webhooks-938025878.html)); HTTP access tokens can carry project/repository admin ([HTTP access tokens](https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html)) |
| Delivery authenticity | `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>`, compare in constant time; worked vector: secret `It's a Secret to Everybody`, body `Hello, World!` → `sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17` ([Validating deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)); legacy `X-Hub-Signature` is SHA-1 and is not accepted | `X-Gitlab-Token` echoes the configured secret token in plain text (the docs call it the weaker option); signed deliveries (`webhook-id`/`webhook-timestamp`/`webhook-signature: v1,<base64>` over `{id}.{timestamp}.{body}`, `whsec_` key) arrived in 19.0 behind a flag and are GA in 19.1 ([Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)) | `X-Hub-Signature: sha256=<hex HMAC>` ([Manage webhooks](https://support.atlassian.com/bitbucket-cloud/docs/manage-webhooks/) — from a summary of that page) | `X-Hub-Signature`, HMAC-SHA256 by default ([Manage webhooks](https://confluence.atlassian.com/bitbucketserver/manage-webhooks-938025878.html)) |
| Push event | `X-GitHub-Event: push`, payload `ref`/`before`/`after`/`deleted`; `ping` on creation ([Events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads#delivery-headers) — field list from a summary) | `X-Gitlab-Event: Push Hook`, `object_kind: "push"`, `ref`/`before`/`after`; not sent for tag pushes, nor for a push touching more than 3 branches by default ([Push events](https://docs.gitlab.com/user/project/integrations/webhook_events/#push-events)) | `repo:push` (swagger); payload `push.changes[].new/old` — the event-payload pages failed to load, so this shape is **unverified** | `X-Event-Key: repo:refs_changed`, `changes[].ref.id = "refs/heads/…"`, `type: UPDATE`; one request per branch change ([Event payload](https://confluence.atlassian.com/bitbucketserver/event-payload-938025882.html)); `diagnostics:ping` not found in those pages — treated as a ping if seen |
| Expected answer | a 2xx within 10 s ([Best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)) | auto-disabled after 4 (temporary) and 40 (permanent) consecutive failures ([Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/)) | — | — |

Polling-side facts: `git ls-remote` lists refs with their object ids and fetches no objects;
`--heads` is deprecated in favour of `--branches`; `--exit-code` exits 2 when nothing matches
([git-ls-remote](https://git-scm.com/docs/git-ls-remote)). GitHub's REST API does not count a `304`
answer to a conditional request against the primary rate limit
([REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api));
the limit is 5 000 requests an hour, and a mutating request costs 5 points
([Rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).

### Design

- **Who calls the provider**: only `apps/git-worker` — registering a hook is a provider REST call
  with the decrypted credential, and the worker is the one process allowed both. The API only
  *receives* deliveries. Each API call goes through the worker's provider-API client: the remote's
  host must be on `git.egress.allowedHosts`, the API host gets the same private-address (SSRF) check
  as a remote, redirects are not followed, the token goes in `Authorization: Bearer`, and a timeout
  bounds it. The provider API hosts (`api.github.com`, `api.bitbucket.org`; GitLab and Data Center
  serve the API on the remote's own host, GitHub Enterprise under `/api/v3`) must be on the
  **network-layer** allowlist.
- **Per-provider adapters, no provider switch**: domain ports `RepositoryWebhookRegistrar` /
  `RepositoryWebhookRegistrarRegistry` (worker side: `ProviderWebhookApi` descriptions for GitHub,
  GitLab, Bitbucket Cloud and Data Center behind one generic registrar) and
  `WebhookProviderAdapter { verifier, parser }` / `WebhookProviderAdapterRegistry` (infrastructure:
  one adapter per provider, signatures compared in constant time). A new provider adds one entry to
  each registry.
- **State**: a `GitRepositoryWebhook` row per connected repository (`PENDING`/`ACTIVE`/`FAILED`,
  provider hook id, failure reason, the shared secret encrypted with `git.credentialEncryptionKey`,
  last attempt, last delivery, last refresh request); it cascades with the repository row.
- **Registration** is reconciled on every scheduler sweep, so connect, import, initialize and
  repositories that existed before this change are all covered without touching those flows. A
  random 32-byte secret and the row id are saved **before** the provider call, so a delivery that
  arrives at once (GitHub's ping) verifies and a retry after a crash reuses them. A refusal is
  recorded with its reason and retried after `webhookRegistrationRetryIntervalMs` (default 1 h); a
  credential rotation re-arms a failed registration immediately. Disconnect asks the worker to delete
  the hook (best-effort, before the credential is deleted).
- **Single-flight registration**: two worker processes sweeping the same repository must not both
  create a hook. Registration first takes a claim on the webhook row (`claimToken`/`claimExpiresAt`,
  a conditional update or a create whose unique conflict means "lost"; lease 5 min, released by
  token). Under the claim the worker lists the repository's hooks (GitHub `?per_page=100`, GitLab
  `?per_page=100`, Bitbucket Cloud `?pagelen=100` — `paginated_webhook_subscriptions` with
  `values`/`url`/`uuid`, read from the swagger — and Data Center `?limit=100`), adopts the first one
  whose URL is exactly this repository's callback URL and deletes the others; only when none matches
  does it create one. A crash between the provider call and saving its id therefore never leaves a
  second hook. Only the first page is read: a repository with more than 100 hooks may miss a match
  and create one more.
- **Project deletion**: the project row cascades away the repository, webhook and credential rows,
  so the provider hook would be orphaned. `DeleteProjectUseCase` records a `GitWebhookDeregistration`
  tombstone (no foreign key to the project; it copies the encrypted credential, provider, remote,
  hook id) **before** the delete, best-effort — a failure is logged and deletion goes on, never
  blocked by a provider. The worker's sweep (`SweepPendingWebhookDeregistrationsUseCase`, once per
  scheduler sweep) drops a tombstone whose project still exists, otherwise lists hooks by callback
  URL plus the recorded id and deletes them, backing off (doubling, 24 h cap, 10 attempts) on failure.
- **Verification**: an `ACTIVE` hook is checked with a provider `GET` of its id every
  `webhookVerifyIntervalMs` (default 1 h): 2xx keeps it, 404 marks it `FAILED` with `hook_missing`,
  which is due for registration on the next sweep; any other answer records nothing and is retried
  at the next interval. A provider ping was considered and not relied on: GitHub alone has a ping
  endpoint, and a missing delivery is already covered by the safety-net fetch; the `GET` answers the
  one question that matters (does the hook still exist) on all four providers.
- **Delivery** (`POST /api/git/webhooks/:provider/:webhookId`, public): raw-body verification, a body
  cap, a per-IP rate limit, and one uniform `401` for every refusal so webhook ids cannot be probed.
  A verified push to the tracked branch (or with unknown refs) records `refreshRequestedAt`; it does
  **not** fetch. The scheduler treats an unserved request as due on its next sweep (≤ 10 s) and
  enqueues one coalesced FETCH — a burst of pushes costs one fetch, and a project that is busy with
  another operation picks the request up afterwards instead of losing it.
- **Fallback kept as is**: the existing refs-only FETCH stays the polling mechanism; webhooks only
  change *how often* it runs. `ls-remote` comparison and conditional REST requests were considered
  as cheaper polls and left as future options — both still cost a request per repository per
  interval, and the fetch is already refs-only.
- **Alternatives considered**: enqueueing the FETCH directly from the API (rejected: the API would
  need the single-flight guard and a lost enqueue during a busy period would drop the update);
  GitLab's signed deliveries (deferred: GA only in 19.1, and self-managed instances lag — the
  shared token over HTTPS is accepted for now); a GitHub App instead of per-repository hooks
  (rejected for now: needs an app registration per deployment).
- **Not verified against a real provider**: everything here was exercised against fakes. Bitbucket
  Cloud user API tokens are sent as `Authorization: Bearer`: "Bearer authentication removes the need
  to provide the Atlassian email tied to the API token"
  ([Using API tokens](https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/)); Basic
  with email and token also works but would need an email the worker does not hold, so it is not
  used. The token needs `read:webhook:bitbucket`, `write:webhook:bitbucket` and
  `delete:webhook:bitbucket`. The Data Center list response's field names were taken from a summary
  of the REST documentation, not read verbatim.
- **OAuth scopes (decided: request webhook management)**: guided-OAuth connections ask for the
  scope that lets the worker register the push webhook, so they get live updates instead of
  polling. Per provider, from the providers' documentation:
  - GitHub OAuth app (the integration is an OAuth app, not a GitHub App): the existing `repo` already
    covers it — "The `repo` and `public_repo` scopes grant full access to repositories, including
    repository hooks. Use the `admin:repo_hook` scope to limit access to only repository hooks."
    ([OAuth app scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)).
    Default unchanged: `repo`; adding `admin:repo_hook` would request nothing new.
  - GitLab: `api` added; default `read_repository write_repository api`. The hooks API needs API
    authentication, which `write_repository` lacks. `api` is documented as also covering Git over
    HTTP only for personal access tokens
    ([token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/)), while the OAuth
    page names `read_repository`/`write_repository` as the Git-over-HTTPS scopes for OAuth tokens
    ([OAuth 2.0 API](https://docs.gitlab.com/api/oauth2/)), so the git scopes stay.
  - Bitbucket Cloud: `webhook` added; default `repository repository:write webhook`. Every
    `/repositories/{workspace}/{repo_slug}/hooks` operation (GET/POST/PUT/DELETE) carries the
    `oauth2: [webhook]` security requirement, described as "Read and modify your repositories'
    webhooks" ([API swagger](https://api.bitbucket.org/swagger.json)).
  - Bitbucket Data Center: no guided OAuth, nothing to change.

  The defaults live in one per-provider descriptor in `apps/api/src/config/schema-git.ts`, git
  scopes and webhook scopes listed separately; operators can still override `..._SCOPES`, and
  `CONFIGURATION.md` says what each scope is for and that dropping the webhook scope means polling.
  A token that ends up without the scope (the user declined it, an operator removed it, or the
  repository was connected before the change) is refused by the provider (401/403/404), recorded
  as `insufficient_permission`, and the repository keeps polling. Credential origin is not stored,
  so the live-updates indicator cannot tell an OAuth token from a pasted one; when the server offers
  guided sign-in for the provider it adds that reconnecting with that sign-in grants the permission,
  next to the token advice.

---

## Resolved unknowns summary

| Unknown | Resolution |
|---|---|
| Git engine | System `git` CLI via `execFile` (D1) |
| Where git runs | Bounded warm worker pool, worker = sandbox (D2) |
| Async execution | Polled `GitOperation` work-list table + sync RPC; no queue library (D3) |
| Single-flight / write-lock / crash recovery | `GitOperation` unique active-op + heartbeat sweep (D4) |
| Credential secret at rest | `SessionEncryption` AES-256-GCM, dedicated key + `GitCredential` store (D5) |
| Land pulled content into live docs | New `apply-full-content` collab endpoint, **minimal diff** (D6) |
| Commit reads live content | Reuse download/clone live-content resolver (D7) |
| Egress | Deny-by-default, network-layer allowlist + no cross-host redirects (D8) |
| Diff/merge UI | Client-side rendering (D9) |
| Hide `.git`/`.collab` | Tree/API filter + managed `.gitignore` (D10) |
| Constitution tension | Reference-docs amended (arch 2.6.0, security 1.3.0); Principle X untouched (D11) |
| Large binaries | Git LFS in worker image (D12) |
| Pull/switch vs live edits | Flush open docs before pull/switch (D14) |
| Status/diff accuracy | Eventually-consistent badges; live read for commit + open diff (D15) |
| Bitbucket Cloud vs Data Center | Two providers behind per-provider strategies; Basic auth, per-provider username; per-connection Data Center server URL with a contained egress exemption; DC OAuth deferred (D16) |
| Remote change detection cost | Provider push webhooks registered by the worker, verified by the API; polling only as fallback and safety net (D17) |
