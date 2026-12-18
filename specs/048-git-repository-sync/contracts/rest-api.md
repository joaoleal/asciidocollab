# Contract: Git Sync REST API (apps/api)

**Feature**: `048-git-repository-sync` | Fastify, schema-first validation, session auth, project-scoped.

Conventions: all routes are under an authenticated, project-membership-guarded prefix
`/projects/:projectId/git`. Authorization enforced **in the use case** (Security Constitution), not the
route. Mutating/expensive routes are **rate-limited** (configurable `git.rateLimitMax/Window`), and the
contract notes the `429`. Long-running operations return **202 + a `GitOperation` id** (the client
polls status or subscribes); they do not block the request. Typed domain errors map to safe HTTP codes
(no internals leaked).

## Providers and credentials

`provider` is one of `github`, `gitlab`, `bitbucket` (Bitbucket Cloud — the identifier existing
rows already carry) or `bitbucket-datacenter` (self-hosted Bitbucket Data Center). Git always
authenticates with HTTP Basic auth, the token as the password, handed to git out-of-band
(`GIT_ASKPASS`); the username is decided per provider by the domain's provider strategy:

| Provider | Username git sends | `accountUsername` |
|---|---|---|
| `github` | `x-access-token` | ignored |
| `gitlab` | `oauth2` | ignored |
| `bitbucket` | `x-token-auth` (API tokens, repository/project/workspace access tokens, OAuth tokens) | ignored |
| `bitbucket-datacenter` | the given `accountUsername` (personal HTTP access token), else `x-token-auth` (project/repository HTTP access token) | optional, ≤ 255 chars, no control characters |

`accountUsername` is optional on every body that carries a token (connect, initialize, import,
credential, remote-branches). It is stored beside the encrypted token (plaintext — it is not a
secret, but it is redacted from request logs) and replaced, never merged, by a credential rotation.
A value over the limit or containing control characters is refused with `400`/`422` validation.

No request body carries a server URL. For `bitbucket-datacenter` the server is **derived from
`remoteUrl`**: everything before its `/scm/<PROJECT>/<repo>[.git]` tail
(`https://host[:port][/context]`). A Data Center `remoteUrl` that is not HTTPS, has no
`/scm/<PROJECT>/<repo>` tail, or carries user info, query, fragment, percent-encoding or dot segments
is refused with `400` ("A Bitbucket Data Center repository URL must look like
https://<server>/scm/<PROJECT>/<repository>.git"); a `serverUrl` field sent anyway is ignored. The
derived server is stored with the credential, kept unchanged by a rotation, and named back read-only
by `GET …/git/status` as `serverUrl`. The worker contacts that server without it being on the egress
allowlist, unless the administrator disabled this (`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`), with
three extra refusals, all `422`:

| Code | When |
|---|---|
| `remote_address_not_permitted` | the server resolves to loopback, link-local/metadata, unspecified, multicast, reserved or an administrator-denied address |
| `not_bitbucket_datacenter_server` | its unauthenticated `/rest/api/1.0/application-properties` did not answer as Bitbucket (the answer is never echoed) |
| `datacenter_servers_disabled` | user-named servers are disabled and the host is not on the allowlist |

The same codes are a queued import, initialize, pull, push or fetch's `errorCode`.

## Connection lifecycle (OWNER)

| Method & path | Body | Success | Errors |
|---|---|---|---|
| `POST /projects/:projectId/git/connect` | `{ provider, remoteUrl, token, accountUsername?, branch? }` | `201 { repository }` — links the project to `branch` (default: the remote's own default branch, `main` for an empty remote) by giving it a working tree on that branch. Nothing is pushed and no project file is changed: whatever differs from the branch reads as changes to commit and push, and a branch the remote lacks starts unborn and is created by the first push | 403 role, 401 auth-to-remote, 409 already-connected, 422 validation |
| `POST /projects/:projectId/git/initialize` | `{ provider, remoteUrl, token, accountUsername?, branch? }` | `202 { operationId }` (initial commit+push) | 403, 409 remote-not-empty, 401, 429 |
| `POST /projects/:projectId/git/disconnect` | `{ }` | `200 { ok: true }` (files kept, credential deleted) | 403, 404 not-connected, 429 |
| `PUT  /projects/:projectId/git/credential` | `{ token, accountUsername? }` | `200 { tokenHint }` (the new token is checked against the remote first, with the connected provider's username) | 403, 401, 429 |
| `POST /projects/:projectId/git/oauth/:provider/start` | `{ remoteUrl, branch? }` | `200 { authorizeUrl }` — its `scope` is the provider's configured `..._SCOPES`, which by default include webhook management so the connection gets live updates (`repo` · `read_repository write_repository api` · `repository repository:write webhook`) | 400 for a provider without guided OAuth — including `bitbucket-datacenter`, whose OAuth tokens Atlassian documents for REST only, not git over HTTPS |

## Import into a NEW project (any authenticated user → becomes OWNER)

| `GET /git/providers` | — | `200 { providers: [{ provider, available, reason }] }`, one entry per provider in `GIT_PROVIDERS` order, so a form can offer only providers that can work before anything is typed. `reason` is null, or for `bitbucket-datacenter` with `ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS=disabled` (read by the API too): `datacenter_servers_disabled` (`available: false`) when `ASCIIDOCOLLAB_GIT_EGRESS_ALLOWED_HOSTS` holds no host beyond the hosted providers', otherwise `datacenter_approved_servers_only` (`available: true`). Never names a host | 401 unauthenticated |
| `POST /git/import` | `{ provider, remoteUrl, token, accountUsername?, branch? }` | `202 { operationId, projectId }` | 401 auth, 409 import-already-in-progress, 422, 429 |
| `POST /git/remote-branches` | `{ provider, remoteUrl, token, accountUsername? }` — `provider` is **required**, because it decides the username git signs in with | `200 { defaultBranch, branches[] }` (a pre-submit credential check; nothing stored) | 401 `authentication_failed`; 422 `remote_access_denied` / `remote_repository_not_found` / `remote_host_not_allowed` / `remote_address_not_permitted` / `not_bitbucket_datacenter_server` / `datacenter_servers_disabled` / `repository_unreachable` (also an untrusted TLS certificate); 429 |

## Status, tree decoration, history, diff (VIEWER+)

| `GET /projects/:projectId/git/status` | — | `200 { branch, syncStatus, provider?, serverUrl?, ahead, behind, lastSyncAt, staged[], unstaged[], untracked[], conflicted[] }` — `serverUrl` only for a Data Center connection | 404 not-connected |
| `GET /projects/:projectId/git/tree-status` | — | `200 { statusByFileNodeId: Record<uuid, FileGitStatus> }` (drives FR-025–027) | 404 |
| `GET /projects/:projectId/git/history?path=&limit=&cursor=&message=&author=` | — | `200 { commits: [{ hash, message, author, authoredAt }], nextCursor }` — cursor-paged (default 50, max 200); `cursor` is the opaque token from the previous page; `message`/`author` are case-insensitive plain-text filters | 400 `invalid_cursor` / `invalid_filter`, 404 |
| `GET /projects/:projectId/git/diff?path=&from=&to=` | — | `200 { unified }` — legacy; the web UI no longer calls it | 404 |
| `GET /projects/:projectId/git/changes?commit=` | — | `200 { files: [{ path, oldPath?, status }] }` — a commit against its first parent (a root commit against nothing); no `commit` = the uncommitted working tree | 400 bad hash, 403, 404 |
| `GET /projects/:projectId/git/file-diff?path=&oldPath=&commit=` | — | `200 { path, oldPath?, status, oldContent, newContent, isBinary, tooLarge }` — both full texts for the client-side diff viewer, capped at 1 MiB per side (`tooLarge`); the working-tree form flushes pending write-backs and uses live editor content | 400, 403, 404 |
| `GET /projects/:projectId/git/operations/:opId` | — | `200 { id, kind, state, progress, errorCode? }` | 404 |
| `GET /projects/:projectId/git/behind-ahead` | — | `200 { behind, ahead, published }` — `published: false` means the current branch has no counterpart on the remote yet: `behind` is 0 and `ahead` counts the commits its first push would upload | 404 |
| `GET /projects/:projectId/git/blame?path=` | — | `200 { lines: [{ lineNumber, hash, message, authorName, authorUserId?, authoredAt, content }] }` — `path` may carry a leading `/` (stripped); `..` segments are refused | 400 invalid path, 404 |
| `GET /projects/:projectId/git/connection` | — | `200 { connected: false }` or `200 { connected: true, provider, remoteUrl, currentBranch, defaultBranch, connectedAt }` — the remote URL without any user info. Answers a project with no repository with 200, so the web reads status, branches and file statuses only for a connected one | 403 not a member, 404 `PROJECT_NOT_FOUND` |
| `GET /projects/:projectId/git/live-updates` | — | `200 { mode: 'webhook'\|'polling', reason, provider, delivery, failureDetail, lastDeliveryAt }` — how remote changes reach the project. `delivery` (webhook only) is `awaiting_first`, `arriving` or `missed`; `failureDetail` is the provider's own sanitised refusal reason when `reason` is `provider_rejected`. `reason` is null for `webhook`; for `polling` it is `pending` or one of `webhooks_disabled`, `insufficient_permission`, `provider_rejected`, `provider_unreachable`, `host_not_allowed`, `unsupported_remote`, `credential_missing`. Stored state only; never contacts the provider | 403 not a member, 404 `repository_not_connected`, 503 no database |
| `POST /projects/:projectId/git/fetch` | `{ }` | `202 { operationId }` — "Check for updates": enqueues the same FETCH the background refresh runs, now rather than on its next sweep. A branch the remote does not have succeeds without moving any ref | 403 not a member, 404 not-connected, 409 op-in-progress, 429 |

## Staging & commit (EDITOR+)

These are **synchronous mutating short ops** — they run over the direct worker RPC, not the work-list,
but each **acquires the project single-flight guard** first and returns `409 GitOperationInProgressError`
if a content-changing op (import/pull/checkout) is active (see internal-collab.md §2).

| `POST /projects/:projectId/git/stage` | `{ paths[] }` | `200 { staged[] }` | 403, 409 op-in-progress |
| `POST /projects/:projectId/git/unstage` | `{ paths[] }` | `200 { staged[] }` | 403, 409 op-in-progress |
| `POST /projects/:projectId/git/commit` | `{ message }` (commits **staged only**; author = current user) | `200 { commit }` | 403, 409 op-in-progress, 409 nothing-staged, 422 empty-message, 409 live-flush-failed→abort, 422 `commit_hook_rejected` with `details.hookMessage` (the refusing hook's first output line, control characters removed, ≤ 200 chars), 500 `git_command_failed` |
| `POST /projects/:projectId/git/push` | `{ }` | `202 { operationId }` | 403, 409 non-fast-forward (pull first), 401 |
| `POST /projects/:projectId/git/discard` | `{ paths[] }` \| restore `{ path, commit }` | `200 { ok }` | 403, 409 op-in-progress |
| `POST /projects/:projectId/git/amend` | `{ message? }` (unpushed only) | `200 { commit }` | 403, 409 op-in-progress, 409 already-pushed |

## Pull, branches, conflicts, undo (EDITOR+)

| `POST /projects/:projectId/git/pull` | `{ confirmAffectsOpenFiles?: bool }` | `202 { operationId }` (may enter `AWAITING_CONFLICT`) | 403, 409 open-files-need-confirm, 401 |
| `GET  /projects/:projectId/git/branches` | — | `200 { current, branches[] }` | 404 |
| `POST /projects/:projectId/git/branches` | `{ name }` | `200 { branch }` | 403 |
| `POST /projects/:projectId/git/checkout` | `{ name, confirmAffectsOpenFiles?, stashLocal?: bool }` | `202 { operationId }` | 403, 409 `uncommitted_changes` / `open_files_need_confirm` — one response lists every unacknowledged condition in `error.details.requiredConfirmations` |
| `GET  /projects/:projectId/git/conflicts` | — | `200 { operationId, files: [{ path, isBinary, resolved }] }` | 404 |
| `GET  /projects/:projectId/git/conflicts/stages?path=` | — | `200 { base, ours, theirs }` (client renders 3-way) | 404 |
| `POST /projects/:projectId/git/conflicts/resolve` | `{ path, resolution: 'ours'\|'theirs'\|'merged', mergedContent? }` | `200 { resolved: true }` | 403, 422 |
| `POST /projects/:projectId/git/pull/complete` | `{ }` (all conflicts resolved → resolving commit) | `202 { operationId }` | 409 unresolved-conflicts |
| `POST /projects/:projectId/git/undo-pull` | `{ }` | `202 { operationId }` | 403, 409 nothing-to-undo |

Notes:
- **Write-lock / single-flight (FR-009, FR-031a)**: while an IMPORT/PULL/CHECKOUT operation is `RUNNING`,
  (a) file-tree mutation routes and new edit sessions on affected files, and (b) the mutating git short
  ops (stage/unstage/commit/discard/amend), all return `409 GitOperationInProgressError`. Read-only git
  routes (`status`, `tree-status`, `history`, `diff`, `branches`) still succeed but are served from
  last-known status rather than shelling to `git` while the op holds the lock (D15).
- Every mutating action writes an `AuditLog` entry; every authz denial is logged (FR-022).

## Provider webhook deliveries (public)

| Method & path | Body | Success | Errors |
|---|---|---|---|
| `POST /api/git/webhooks/:provider/:webhookId` | the provider's own payload, any content type, read as raw bytes | `202 { outcome: 'refresh_requested'\|'ignored'\|'acknowledged' }` | `401 webhook_rejected` (unknown or malformed id, provider mismatch, missing or wrong signature — deliberately indistinguishable), `404` unknown provider segment, `413` over `git.webhook.maxBodyBytes`, `429` over `git.webhook.rateLimit*` (per client IP), `503` no database |

- Not behind session auth: the caller is the provider. Each delivery is authenticated by the
  per-repository secret the git-worker registered — `X-Hub-Signature-256` (GitHub) or
  `X-Hub-Signature` (Bitbucket Cloud and Data Center), an HMAC-SHA256 of the exact body bytes, or
  `X-Gitlab-Token` (GitLab), compared in constant time.
- `refresh_requested` (a push to the tracked branch, or with refs the parser could not read) records a
  request the git-worker's scheduler serves with one coalesced FETCH on its next sweep; `ignored` is a
  push to another branch or an unrelated event; `acknowledged` is a ping.
- The hook is registered, and deleted on disconnect, by the git-worker (internal RPC
  `POST /internal/git/webhook/deregister { projectId }` → `{ deregistered }`), never by the API.

