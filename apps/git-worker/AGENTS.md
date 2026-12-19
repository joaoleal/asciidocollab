# Git repository sync: architecture notes

Loaded when an agent reads files under `apps/git-worker/`. The git routes in `apps/api`, the git
use cases in `packages/domain`, the git persistence in `packages/infrastructure` and the git
components in `apps/web` point here, so this is the single place these decisions live.

**Git repository sync (`apps/git-worker`):** A dedicated delivery app is the **only** process that ever shells out to
`git`/`git-lfs`, and — with the deployer's network-layer egress allowlist around it — the only one that talks to a
remote. It works two ways at once: it **polls the `GitOperation` work queue** for the long, content-touching
operations (import, initialize, pull, push, branch switch), running at most one per project with a heartbeat so a
crashed worker's op is resumed by that worker's identity rather than stuck; and it **serves an internal RPC endpoint** (
`src/internal-git-server.ts`) that `apps/api` calls for the short synchronous ops (status, stage/unstage, commit,
connect, list branches, history, diff, blame, conflict resolution, pull/push previews). Access tokens are decrypted only
inside this process, at job time, and handed to `git` out-of-band via `GIT_ASKPASS` — never a CLI argument, a remote
URL, `.git/config`, or a log line. Every invocation goes through `src/git/run-git-command.ts`, which pins a secure
global `-c` config (no cross-host HTTP redirects, a closed protocol allowlist, cleared credential helpers,
`core.symlinks=false`, `safe.bareRepository=explicit`, hooks only from the repository's own `.git/hooks`). **Project
files are written by users, so git must never take one for its own configuration**: never assemble a `git` process
outside `run-git-command.ts`, and run a command that needs no repository (`ls-remote`) in an empty scratch directory.
`docker/docker-compose.prod.yml` runs the worker; its egress policy is `docker/git-worker-egress-policy.md`, and every
setting is documented in `CONFIGURATION.md`.

**Renewing access tokens:** GitLab and Bitbucket Cloud let a guided connection's access token expire after two hours
and replace the refresh token on every use. The worker never renews one itself: the OAuth client secrets stay in
`apps/api`, which already calls the token endpoints to connect. Whatever contacts a remote takes its credential from
`src/credentials/renewing-credential-source.ts`, never from the store directly; when the token is due (five minutes
before it expires) that asks the API's internal server (`POST /internal/git/credential-renewal`) and then reads the new
token from the database, so no token crosses the channel. `apps/api/src/lib/git-credential-renewal.ts` renews under a
claim on the `GitCredential` row (`PrismaGitCredentialRenewals`): a refresh token works once, so two renewals at a time
would end the connection. A refused renewal forgets the refresh token, marks the repository `NEEDS_REAUTH` and reports
`connection_expired`; an API or provider that cannot be reached is `repository_unreachable` and changes nothing.

**Live remote updates = provider webhooks, polling as fallback:** the worker registers a push
webhook per connected repository (only it may call a provider API: `src/webhooks/provider-api-client.ts`
applies the remote allowlist, the SSRF check on the API host, no redirects, a timeout). Per-provider
behaviour is one `ProviderWebhookApi` description each (`src/webhooks/provider-webhook-apis.ts`) on
the worker side and one `WebhookProviderAdapter` (verifier + parser) each in
`packages/infrastructure/src/services/git-webhooks/`. Add a provider there, not with a switch.
Registration is reconciled on every scheduler sweep (`EnsureRepositoryWebhookUseCase`); the id and
encrypted secret are saved **before** the provider call so an immediate ping verifies. It runs under
a claim on the webhook row (single-flight across workers) and adopts an existing hook with our
callback URL before creating one. Deleting a project records a `GitWebhookDeregistration` tombstone
first; the worker's sweep deletes the provider hook later, so deletion never waits on a provider.
`ACTIVE` hooks are re-checked with a provider GET (`hook_missing` re-registers). The public
`POST /api/git/webhooks/:provider/:webhookId` verifies the raw body (never re-serialize it: the HMAC
covers the exact bytes), answers one uniform `401` for every refusal, and only **records**
`refreshRequestedAt`; the scheduler turns that into one coalesced FETCH on its next sweep. Do not
enqueue from the API, because the request would be lost while the project is busy. An `ACTIVE`
webhook moves the repository to the safety-net interval. Webhooks stay off until the worker's
`ASCIIDOCOLLAB_GIT_WEBHOOK_PUBLIC_BASE_URL` is set. Provider calls use Node `fetch`, which ignores
`HTTPS_PROXY` without `NODE_USE_ENV_PROXY=1` (`docker/git-worker-egress-policy.md`). Guided OAuth
asks for the webhook-management scope by default so OAuth connections get webhooks too; the
per-provider defaults (git scopes and webhook scopes listed apart) are `GIT_OAUTH_PROVIDER_DEFAULTS`
in `apps/api/src/config/schema-git.ts` — GitHub's `repo` already covers hooks, GitLab adds `api`,
Bitbucket Cloud adds `webhook`.

**Git single-flight = project write-lock:** At most one *active* `GitOperation` may exist per project. Enforced by a
partial `UNIQUE` index on `projectId` scoped to the non-terminal states (`QUEUED`/`RUNNING`/`AWAITING_CONFLICT`) —
hand-authored raw SQL because Prisma 7's DSL cannot express a partial unique index, and invisible to the migration-drift
gate by design (see `packages/infrastructure/src/persistence/git/git-operation-active-op-unique-index.sql`; do not "fix"
it into the schema DSL). `PrismaGitOperationRepository#withGuard` backstops synchronous callers (which hold no
`GitOperation` row while they decide) with a per-project **lease row** in `GitProjectLock` (`PrismaGitProjectLock`, PK `projectId`) held
for the whole guarded action; `enqueue` takes the same lease around its insert, so neither a second guard nor a queued op
can start meanwhile, from any process. The lease is typed Prisma only (insert = acquire, PK conflict = busy, conditional
`updateMany` = renew / take over an expired lease, conditional `deleteMany` = release) and holds **no DB transaction**
while the action does git/network work; it lives 30 s by default, renewed every 5 s while the action runs. The row
records its holder's worker identity (`GitProjectLock.workerId`, null for the API) and what it is held for
(`GitProjectLock.purpose`, the `GitGuardOptions.purpose` every `withGuard` caller passes; `ENQUEUE` for `enqueue`'s
own), so the API can tell a connect still at work (`isGuardedByWorkerFor(projectId, 'CONNECT')`) from any other holder. **An expired lease is taken over
only by the same identity** (the worker restarted), never while an action of that same process still holds it, or by
anyone once `release-worker` deleted it; another worker or the API answers busy (`409 git_operation_in_progress`)
meanwhile, for the reason given under the claim rule below. An expired API lease is anybody's: the API has no identity
that comes back. Its queued insert is fenced (`HeldProjectLock.writeWhileHeld`: one transaction that renews the lease
first, so it commits only while the lease is the caller's, and locks the row against a takeover until then). Never guard by locking a ROW the action may write (the old `SERIALIZABLE`
`GitRepository` "self-touch" did, and every action that wrote that row — disconnect, undo — deadlocked on its own guard
until Prisma's 30 s P2028), and don't bring back the advisory lock that replaced it: it needed raw SQL the architecture
constitution only allows for `claimNextQueued`, and it held a transaction open for the whole action. A "guard"
`GitOperation` row was evaluated and rejected: it needs a kind and a `triggeredByUserId` the guard has no value for, and
it would surface through `findActiveOperation` (the web's git-activity read) and the stale-`RUNNING` reclaim in
`claimNextQueued`. The state machine (single source of truth: `GIT_OPERATION_LEGAL_TRANSITIONS` in the domain port) is
`QUEUED → RUNNING → {SUCCEEDED, FAILED, ABORTED, AWAITING_CONFLICT}`, and `AWAITING_CONFLICT → RUNNING`;
`QUEUED → RUNNING` is `claimNextQueued`'s job, not `transition`'s, and a queued `FETCH` can go straight to `ABORTED`
through `withdrawQueuedFetch`.

**Other writers of the working tree (`ProjectContentWrites`):** the API and collab write the same files. Looking at the lock
and writing afterwards leaves a gap, so a writer announces itself first and looks then, and git marks its operation
active first and waits for announced writers then (`src/awaited-content-writes.ts`). In the API every route that writes
project files goes through `writeProjectFiles` (`apps/api/src/lib/git-write-lock.ts`), which answers `409
git_operation_in_progress`; add each new one to `apps/api/tests/routes/projects/writes-during-git.test.ts`. Undo and
discard begin their operation BEFORE they compare what the project holds.

**A worker may be replaced, so it asks before it writes (`src/claim.ts`):** claiming an operation gives it a fresh
`claimId`; heartbeats and state changes name it, and fail for a worker whose operation was claimed again. A suspended
worker does not notice that by itself, so all work runs under a `Claim` and every adapter that changes something
(`underClaim` in the composition root), every git command and every direct file write (`confirmClaim()`) confirms it
first. Wrap a new writing adapter the same way. A guarded action confirms its lease likewise. Work that was stopped
leaves its operation `RUNNING` (`{ kind: 'unfinished' }`) for whoever claims it next, so **every handler must be safe to
run again** from any point. **Only the worker that claimed an operation resumes it:** a confirmation is a check, not a fence. A step confirmed
just before a worker was suspended (one file write, one database statement or collab request already sent, a git
process already running) still lands when it resumes, and once another worker had finished the operation and someone
edited the file, that late write replaced the edit (reproduced with `SIGSTOP`). Since no store can check a fencing
token, no other worker may take a running operation over at all. Each process runs under an identity
(`ASCIIDOCOLLAB_GIT_WORKER_ID`, default `git-worker`, kept across restarts) that `claimNextQueued`, `begin` and the
move back to `RUNNING` record as `GitOperation.workerId`; a stale `RUNNING` operation is resumed only by its own
identity, or by anyone once nobody holds it. Queued work is anybody's, as before. Within one process, the loop hands a
fresh claim to a run already under way (its own, or an RPC run announced in `OperationsHeldHere`) instead of starting
it twice. `src/worker-identity.ts` takes the identity's `GitWorker` row (`PrismaGitWorkerPresence`) before anything is
claimed: a row renewed within the stale window is watched that long, and any renewal means another live process, so
the worker refuses to start; a renewal that finds the row taken stops the process at once; a clean shutdown deletes
the row. An identity that will never come back (scaled down) keeps its operations until an operator runs
`node dist/release-worker.js <id> --the-worker-is-stopped-for-good` (`src/worker-release.ts`), which refuses while the
identity still renews its row, gives every released operation a new claim and deletes the identity's project guard
leases. **What remains:** (1) an assumption, that one identity never runs in two processes at once. Docker stops a
container before restarting it, but two machines or two containers given one identity, or a release confirmed for a
worker that is only paused, reopen the window. (2) The API's guarded writes other than the queued insert: an
initialize's `beforeQueued` (the repository link and credential) and a disconnect (webhook removal through the worker,
credential and link deletes, audit) run under an API lease and are not fenced, so an API process stalled past its
lease still lands them after a takeover. They touch the connection, never project files.

**Always-revertible, never-lossy sync (the feature's core invariant):** Only **pull** and **branch switch** replay
other changes over the user's work, so only they can conflict. The working tree is the live content store: **nothing
may reset or clean it**, and no git action may destroy work its user has not been shown.

- **While a conflict waits, the project is untouched.** An `AWAITING_CONFLICT` operation leaves the source branch,
  files, staging and open documents exactly as they were, and only captures the conflicting versions. The operation
  stays active, so the project stays write-locked until it is completed or aborted. That lock is a product decision;
  do not lift it.
- **The result is known before any file changes.** Completing merges in git's object database
  (`src/git/combined-merge.ts`), records the finished result in the snapshot, and only then lands it
  (`operation-landing.ts`, `content-landing.ts`). Landing replaces only files that still hold a known version;
  anything else is someone's later edit and stays.
- **Once git has moved, an operation can not fail.** The file tree, documents and repository row follow in
  `landCompletely` (domain), and whatever goes wrong there is a `LandingUnfinishedError`: the operation stays `RUNNING`,
  so the project stays locked, and is claimed and finished again until it is complete. Landing is therefore idempotent.
  After five minutes a change that can not be delivered is left out and reported as drift; after fifteen the operation
  fails (`dispatch/interrupted-landing.ts`). Never turn such a failure into `FAILED` or `AWAITING_CONFLICT`.
- **Recovery runs first.** Every handler picks up what an earlier run left (`finishInterrupted`, `resume`) before
  anything that can refuse, the credential included: a recorded result is finished, or taken back when one of its files
  was edited since, and the file tree follows either way. A discard and an undo run synchronously, but have a `DISCARD`
  or `UNDO_PULL` operation from before they touch a file, so that the same goes for them.
- **The user's index is never scratch space.** Stage into a throwaway copy (`withIndexCopy`, `content-trees.ts`), so
  what was staged and what was not survives.
- **An answer applies only to the conflict it was given for.** If a file changed since, completing is refused with
  `409 conflicts_reopened` and the new conflicts are shown.
- **Undo is refused after any later work.** A clean pull or switch records the state it left; `UndoPullUseCase` names
  the operation it undoes and answers `409 changed_since_operation`, listing what changed (`later-work.ts`). There is
  no "undo anyway".
- **Discard destroys only what was shown.** `GET .../git/discard-preview` returns the complete list and a fingerprint;
  the discard request carries that fingerprint, and a mismatch is `409 changes_outdated`. The check runs under the
  project guard, never only in the browser. A restore from a commit never deletes: a file that commit does not have
  is refused. One that was cut short is taken back if a file it names was edited since. The UI half of this rule is in `apps/web/src/components/AGENTS.md`.

- **No request reaches `.git` or `.collab`.** A caller-supplied path is checked with the domain's `isProjectContentPath`
  in the use case, and again here with `staysInsideWorkingTree`, before anything is read, written or removed. Staying
  inside the working tree is not enough: git's metadata and the collaboration state live there too.

- **Typing while git works survives.** With each changed file the worker sends the text git started from (`base`), and
  collab applies only the difference to the live document (`apps/collab/src/carry-over.ts`). A file git would remove is
  kept if someone typed in it.

Shelved work is pinned under **`refs/adc/undo/<operationId>`** (`src/git/backup-references.ts`), so it survives
`git gc`. One undo point is kept per project: `MergeConflictOps` prunes the others as it pins a new one, and
`UndoReferenceSweeper` reclaims what a crash left behind. Conflict blobs and snapshots live under
`ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT`, which **must be a sibling of the project working trees, never inside one**: a
pull or switch would stage them and an import would delete them. The per-job scrub (`recoverInterruptedGitState`,
`working-tree.ts`) only removes stale locks and aborts a crashed merge or stash-pop.

**What an import, pull or switch may bring in:** a name is anything but a separator, a control character or a
text-direction override (`unsupportedNameReason` in the domain, the one rule for repositories and for names typed or
uploaded in the app, which `FileName` also keeps to 255 bytes); a file whose name breaks it is left out and reported as
drift. Submodules
and symbolic links are never files of the project: they stay in git and are reported (`GitSkippedEntry`). A tree
holding `.git` or `.collab` at any depth, in any spelling, is refused before anything is written
(`refuseReservedNames`, `RepositoryHasReservedNamesError`). Paths reach git as `:(literal)` pathspecs, after `--`.

**What a file is (document or asset):** one domain rule, `projectFileKind` (`packages/domain/src/value-objects/files/
project-file-kind.ts`), decides it for an import, every landing (pull, switch, undo, discard), an upload, a file
created in the app and a project clone. Text is a co-editable `Document`: no NUL byte, strict UTF-8 (a BOM is fine),
not a Git LFS pointer, and at most `MAX_EDITABLE_TEXT_BYTES` (4 MiB; AsciiDoc and theme files have no size limit).
Anything else is an `Asset`, and so is every file in a picture, PDF, font, archive, media or program format whatever
its bytes, SVG included: it is served as an image by `/projects/:id/images/*`, which reads assets only. A landing makes
the row follow the content: text that was an asset becomes a document, and a document whose content turns binary
becomes an asset, unless its room is open (the binary change is then dropped with
`content_dropped_binary_open_document`). Never decide a file's kind by its name alone, and never add a second rule.

**Time limits:** a git command is killed after a minute, one that transfers a repository or large files after an hour
(`TRANSFER_TIMEOUT_MS`); a stalled transfer is given up long before by git's own low-speed limit and by git-lfs. A
transfer holds no lock while it waits for the network, so the stale-lock age stays tied to the one-minute limit. Reads
run with `GIT_OPTIONAL_LOCKS=0`, so a status never takes the index lock a commit or pull needs.

**The `.gitignore` is the users' file:** they edit it in the editor like any other project file, and the platform
never writes, reads or rewrites it. The platform's own exclusions (`.collab/`, `*.tmp`) live in the repository's
`.git/info/exclude`, which `run-git-command.ts` rewrites before every git process (`src/git/platform-exclusions.ts`),
plus the `PROJECT_CONTENT_PATHSPECS` excludes that every status read and every whole-project stage use. The pathspecs
are the guarantee: a `.gitignore` outranks `info/exclude`, so a user's `!.collab/` re-includes the files for git, and
only the pathspecs still keep them out. Never write platform rules into `.gitignore`.

**Connect and initialize write nothing they could not keep:** the repository row and the credential are written by
`enqueue`'s `beforeQueued`, under the lease and only once no other operation is active; a refused request leaves the
running one's remote and token alone, and re-attaching restores a repository's own `origin` if it fails.

**The queue:** one worker runs up to `ASCIIDOCOLLAB_GIT_WORKER_MAX_CONCURRENT_OPERATIONS` operations at once, each for
a different project and each with its own heartbeat. More workers may run side by side, each with its own `ASCIIDOCOLLAB_GIT_WORKER_ID`. A member's action does not wait for a background refresh that has
not started: the queued `FETCH` is withdrawn (`BackgroundFetchYieldingGitOperationRepository`) and the scheduler queues
the next one.

**Git never prompts:** every child process gets `forbidPrompts()` (`run-git-command.ts`), or git-lfs opens a password
dialog on the machine's desktop. Switch downloads the target's large files first, because a checkout runs without a
credential.

**Live updates:** the worker writes file nodes in its own process, so the API never hears about them. The API's
`src/plugins/git-operation-watcher.ts` reads the rows of queued pulls and switches, and sends `tree-changed` and
`git-state-changed` on the project's event stream; routes that change git state synchronously send them directly. The
watcher and the bus are per API process.

**Git providers are strategies, not switches:** everything provider-specific sits behind one per-provider object
— the domain's `GitProviderStrategy` (`value-objects/project/git-provider-strategies.ts`: display name, the
username git sends, whether an account username is accepted) and the web's presentation descriptor
(`apps/web/src/lib/git/git-provider-descriptors.ts`: label, icon, URL placeholder, token guide, token kinds —
the "Token type" choice and which kind needs the owner's username — remote-URL shape check, URL auto-detection). `bitbucket` is Bitbucket Cloud (kept for existing rows); `bitbucket-datacenter` is
self-hosted Data Center, whose personal HTTP access tokens need the owner's username
(`GitCredential.accountUsername`) — every other token authenticates with a fixed username. Add a provider (or a
per-provider capability such as webhooks) there, never as a new `switch` on the provider name. Every git
dialog shows request-level errors in ONE place, `components/git/git-dialog-error.tsx`, directly above its
action buttons (the rule is written there); a field's own problem stays beside the field. Prisma's enum
spelling is mapped explicitly in `persistence/git/git-provider-column.ts`.

**Data Center server per connection:** a `bitbucket-datacenter` connection's server is DERIVED from
its remote URL — everything before `/scm/PROJECT/repo` (`serverUrlFor(remoteUrl)` →
`dataCenterServerUrlFromRemoteUrl`); no request carries a server URL. It is stored as
`GitCredential.serverUrl`. The API reads `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS` too, for
`GET /api/git/providers`, so the web offers Data Center as unavailable before anything is typed. The worker reaches it without the egress allowlist
only through `apps/git-worker/src/git/remote-egress-guard.ts`, which re-validates the stored value,
resolves once, refuses loopback/link-local/metadata/multicast/reserved and admin deny CIDRs
(`classifyUserServerAddress` in `egress-allowlist.ts`), probes the unauthenticated
`/rest/api/1.0/application-properties` (`bitbucket-server-probe.ts`), and pins the vetted address
(git `http.curloptResolve` plus the loopback CONNECT proxy in `pinned-connect-proxy.ts`; REST through
`pinned-https.ts`). Every git call that carries a credential must pass the `config` the guard returns:
drop it and DNS rebinding is open again. A call that moves large files runs through the admission's
`withLargeFiles`, never with an `lfs.url` of its own: git-lfs contacts whatever address the server's
batch answer names and never proxies loopback, so for a user-named server it only ever talks to
`lfs-gateway.ts`, which refuses any address off the admitted server. The admin switch is
`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`, and the residual risk is written up in `CONFIGURATION.md`.

**Internal servers (`ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`):** an allowlisted host the administrator also
lists as internal (a self-managed GitLab or GitHub Enterprise on a private network) takes the same
pinned path through `RemoteEgressGuard` (`pinnedRemote`), without the Bitbucket probe: every resolved
address must be public or private (`classifyUserServerAddress`), git gets `curloptResolve` + the
CONNECT proxy, git-lfs the gateway, and provider REST calls (`provider-api-client.ts`,
`sendToInternalHost`) the pinned transport. The internal list only relaxes the address rule; the
startup check refuses an internal host missing from the allowlist. An allowlisted host that resolves
to a private address without the listing is `private_address` → `RemoteHostPrivateAddressError` →
`remote_host_private_address`, never the "add it to the allowlist" refusal. Provider calls to a
public host use `fetch`, which trusts the CA bundle through `trustCaBundleForProviderCalls`.

