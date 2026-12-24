# Phase 0 Research: Safe API for LLM Agents

**Feature**: `050-llm-agent-api` | **Date**: 2026-12-20, revised 2026-12-23 | [spec.md](./spec.md) | [plan.md](./plan.md)

The decisions below resolve every technical unknown found while drafting the plan. Each entry has a
**Decision**, a **Rationale** and the **Alternatives considered**. Facts about today's code are cited by path, so a
reader can check them.

---

## What exists today (the ground the design stands on)

| Area | Fact | Where |
|---|---|---|
| Browser auth | `@fastify/session` cookie `sessionId`, Postgres store, `SameSite=Strict`; `requireAuth` reads only `request.session.userId` | `apps/api/src/plugins/auth.ts`, `require-auth.ts` |
| CSRF | global Origin check on POST/PATCH/PUT/DELETE; a request without `Origin` passes as a non-browser client | `apps/api/src/plugins/origin-check.ts` |
| Rate limiting | `@fastify/rate-limit` with `global: false`; per-route `rateLimitMax`/`rateLimitWindow` from convict fragments | `apps/api/src/plugins/rate-limit.ts`, `apps/api/src/config/schema-*.ts` |
| Errors | routes map `Result` errors themselves to `{ error: { code, message } }`; no Problem Details | `apps/api/src/plugins/error-handler.ts`, `apps/api/src/lib/git-error-response.ts` |
| Audit | `AuditLog` (user, project, action, resource, metadata); `recordAuthorizationDenial` writes `authz.denied` | `packages/domain/src/use-cases/audit-recording.ts` |
| Session revocation hooks | password change, password reset and admin user removal call `sessionRepo.deleteByUserId` | `packages/domain/src/use-cases/auth/{change-password,reset-password,remove-user}.ts` |
| Crypto | `SessionEncryption` (AES-256-GCM); `CryptoTokenGenerator` (random hex, sha256 hash); outbound PKCE helpers | `packages/infrastructure/src/services/`, `apps/api/src/lib/git-oauth.ts` |
| No JWT/OAuth server library | none in any workspace `package.json` | — |
| Instance settings | `SystemSetting` key/value with `get`/`set` port; `GET`/`PATCH /admin/settings` | `packages/domain/src/ports/admin/system-setting.repository.ts` |
| Roles | `Role` VIEWER/EDITOR/OWNER on `ProjectMember`; checks in use cases | `packages/domain/src/value-objects/identity/role.ts` |
| Live events | one SSE route `GET /projects/:projectId/events` on an in-process `fileTreeEventBus`; review changes are signals clients refetch on | `apps/api/src/routes/projects/events.ts`, `apps/api/src/plugins/file-tree-event-bus.ts` |
| Review | one `ReviewComment` table (kinds COMMENT, TASK; self-referential threads; anchor = Yjs relative position pair + quote + line hint + section); assignee on tasks; plain-text bodies | `packages/db/prisma/schema.prisma`, `packages/domain/src/entities/review-comment.ts`, `apps/web/src/components/review/` |
| Mentions, notifications | none exist | — |
| Collab internal API | `apply-edits`, `apply-structured-replacement` (expected-text check by match ordinal), `apply-full-content` (carry-over from `base`), `read-content`, `flush-writebacks`; shared secret and optional mTLS | `apps/collab/src/internal-edit-server.ts`, `apps/collab/src/apply-edits.ts`, `apps/collab/src/carry-over.ts` |
| Collab identity | only a browser session cookie forwarded to the API; no service principal; the server sets no awareness | `apps/collab/src/extensions/auth-hook.ts` |
| File identity | `FileNode.id` is stable across renames; `Document.contentId` is the current `ETag` | `apps/api/src/routes/projects/file-content.ts` |
| **Versions** | **`contentId` changes only on the REST PUT save; collab writebacks keep it, so today's `ETag` is not a content version** | `packages/domain/src/use-cases/content/save-document-content.ts` |
| History | one Yjs blob per document, overwritten; no snapshots; undo only in the browser's `Y.UndoManager` | `packages/infrastructure/src/persistence/storage/filesystem-yjs-state-store.ts` |
| Uploads | `UploadAssetUseCase`; editor/owner; MIME allowlist includes SVG; **the MIME check trusts the client-declared type, no content sniffing**; instance size limit | `packages/domain/src/use-cases/content/upload-asset.ts` |
| Download headers | `nosniff` and CSP only at the edge (`docker/Caddyfile`), not in the API | `docker/Caddyfile` |
| Git presence and lock | `GitRepository.findByProjectId` non-null means connected; `writeProjectFiles` refuses content writes during IMPORT/PULL/BRANCH_SWITCH/DISCARD/UNDO_PULL | `apps/api/src/lib/git-write-lock.ts` |
| Project settings UI | section registry with `ownerOnly` sections | `apps/web/src/components/settings/sections.ts` |
| Guided Tour | `apps/api/data/demo-project/` chapters 01–06; manifest with fixed UUIDs; reseeded when its content hash changes | `apps/api/src/bootstrap/demo-project/manifest.ts` |

---

## D1. Where the authorization server lives: inside `apps/api`

- **Decision**: `apps/api` hosts the OAuth 2.1 authorization server (`/oauth/*`, `/.well-known/*`), the agent interface
  (`/agent/v1/*`) and the token exchange (`/internal/agent/exchange`). Only the first is public: the edge routes neither
  of the others, and both answer the MCP server alone (D4). The grant logic (create, change access, revoke, rotate, effective
  permission) is domain use cases behind ports in `packages/domain/src/ports/agent/`; Prisma adapters in
  `packages/infrastructure`.
- **Rationale**: Consent needs the browser session, the project membership and the policy, which all live in the API.
  Grants are revoked by the same use cases that already revoke sessions (password change, reset, user removal). One
  process keeps "revocation takes effect on the next request" trivially true.
- **Alternatives considered**: An external identity provider (Keycloak, ORY Hydra): a second stateful service for
  self-hosters, and consent still needs AsciiDoCollab's project data, so it would call back anyway. A full OAuth
  library (`oidc-provider`): built around OpenID Connect and a JWT/session model of its own, hard to make it store only
  hashes and to bind grants to projects and paths; the needed subset (code + PKCE, refresh rotation, revocation,
  metadata, ID pages) is small and testable.

## D2. Token format: opaque, hashed Bearer tokens, valid only at `/mcp`

Rewritten on 2026-12-23. The first version bound every token to a key with DPoP (RFC 9449).

- **Decision**: Access and refresh tokens are 256-bit random opaque strings. Only their sha256 is stored, together with
  the grant, the audience and the expiry. An assistant sends its access token as `Authorization: Bearer <token>`, never
  in the query string. The token has the audience `MCP`: it works at `/mcp` and nowhere else, and lives 10 minutes. A
  refresh token is used only to renew an expired access token (about once every 10 minutes, never per request); each
  renewal replaces it with a new one of the same family, with no overlap period, and presenting a replaced refresh token
  again revokes the grant (FR-005).
- **Addresses**: the existing public URL setting `ASCIIDOCOLLAB_API_FRONTEND_URL` gives the `issuer` and the RFC 9728
  `resource`. Request headers (`Host`, `X-Forwarded-*`) are never used for either.
- **Why DPoP went**: the MCP authorization specification requires Bearer tokens, and the assistants people use send
  nothing else. Tested on 2026-12-23 against a small authorization server that logs every request, Claude Code 2.1.356
  and OpenCode 2.6.7 each finished the browser sign-in and then called `/mcp` with `Authorization: Bearer` and no `DPoP`
  header. With DPoP required, neither could connect.
- **What limits a stolen token instead**: one audience, a 10-minute life, rotation with reuse detection, live permission
  on every request (D5), and TLS. The rest is a residual risk, recorded in
  [security-constraints.md](./security-constraints.md).
- **Rationale for opaque tokens**: revocation is immediate, because every request looks the token up anyway (FR-010,
  FR-013); hashing satisfies FR-009.
- **Alternatives considered**: DPoP where the program supports it, Bearer otherwise: two ways to connect to test and
  explain, and a thief picks the weaker one. mTLS-bound tokens (RFC 8705): needs client certificates through the edge.
  JWT access tokens: self-contained claims tempt skipping the per-request lookup that live permission requires, and
  revocation needs a deny list. A local bridge program that signs for the assistant: one more thing to install, for
  every person and every update.

## D3. DPoP nonces and replay cache: withdrawn

Withdrawn on 2026-12-23 with DPoP (D2). There are no proofs, so there is no nonce secret, no `DpopProofReplay` table and
no replay cache in either process. `jose` leaves the workspace.

## D4. The agent interface answers only the MCP server

Rewritten on 2026-12-23. The first version offered `/agent/v1` to any agent.

- **Decision**: The agent routes live in one encapsulated Fastify scope `/agent/v1`, outside the `protectedRoutes`
  scope. Every request to it, and to `POST /internal/agent/exchange`, must carry `X-Agent-Internal-Secret` equal to
  `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, compared in constant time before anything else, the body included. Without it the answer is
  the 404 of an unknown route. Then the scope's own `preHandler` refuses any request carrying the `sessionId` cookie or
  an `Origin` header, reads the Bearer token and calls `AuthenticateAgentRequest`, which checks the token (audience
  `AGENT_API`), loads the grant and returns an `AgentPrincipal`.
- **Two locks**: the edge has no route to these paths, so from outside they are the web app's 404; and the secret keeps
  out every other container on the network. In production the API and the MCP server refuse to start without it.
- **Browser routes** keep `requireAuth`, which reads only the session, so an `Authorization` header there is ignored and
  the request is refused for lack of a session; a test pins this.
- **Rationale**: One public way in is one to secure, document and test. No program in the preconfigured list (D25) uses
  a REST interface of ours; they all speak MCP. The interface keeps its routes, rules and tests, since the MCP server needs them.
- **Alternatives considered**: keeping `/agent/v1` public with Bearer tokens: a second place where a stolen token works.
  mTLS between the two, as on the api's other internal channels: those have a listener of their own, while this one
  shares the api's ordinary port with web's server rendering. A network of its own for the two: the secret would still
  be wanted, because web calls the same port.
- **CORS**: none for `/agent/v1` and `/oauth/token`; browser-based agents are out of scope.

## D5. Effective permission: one domain service, evaluated twice

- **Decision**: `AgentAuthorizer.evaluate(principal, projectId, capability, path?)` in the domain returns either an
  allowed decision or a typed refusal (`role`, `scope`, `project_policy`, `project_switch`, `client_not_allowed`,
  `instance_setting`, `grant_state`, `not_in_grant`; the API adds `claimed`, `quota` and `limit`, and contracts/agent-api.md holds
  the one list). A suspended or removed client is refused as `client_not_allowed`. It reads the user's current `ProjectMember` row, the grant, the
  project agent policy, and the instance setting each time. Every agent use case calls it at the start and **again
  immediately before handing a write to collab or to storage**. `not_in_grant` and a missing resource map to the same
  404 (FR-020). Each refusal is audited with `recordAuthorizationDenial` (`reason` = the refusal code).
  Every path an operation touches is checked: a move's source **and** destination, and the path of a create or upload,
  must match the grant's patterns, through the same resolver as reads (FR-059a).
- **Capabilities, not scopes, inside the domain**: scopes map to capabilities (`read`, `review.write`, `edit`,
  `create`, `delete_move`, `git.read`, `git.commit`, `git.push_request`), each with the minimum role of FR-015.
  The policy switches and the instance setting turn a capability off or into "needs approval".
- **Residual window**: between the second check and the Yjs transaction there is one internal call. Every write
  request carries an absolute `deadline` (the API's call timeout, 5 s); collab checks it when the work leaves the
  `exclusive` queue and again just before `transact`, and drops the work with `deadlineExceeded` once it has passed,
  so nothing lands after the API has given up. A downgrade that commits inside that window lands after the write. Recorded as a known limit; SC-002
  is tested with the downgrade committed before the second check. Accepted as residual risk in the plan's security
  review.
- **Alternatives considered**: Checking inside collab (collab would need the membership, grant and policy tables and
  the instance setting: a second authorization engine). Row locks on `ProjectMember` (raw SQL outside Prisma's model,
  Architecture constitution forbids without a recorded exemption, and it would block owners' membership changes behind
  agent traffic).

## D6. Content versions: a per-document revision journal in collab

- **Decision**: Collab keeps, per document, a **revision journal**: a monotonically increasing sequence number and, for
  each revision, the text changes (as `TextEdit` lists in the coordinates of the previous revision, each with the text it
  removed, so the text at an older version can be worked out from the live one, which D7's anchors need), the author
  (`user` or `agent` with grant and user), and the time. Updates are coalesced: a revision closes on any read through
  the internal API, on an agent edit, or 1 s after its first change. The journal lives **in collab memory**, keyed by
  `yjsStateId`, behind the `RevisionJournalStore` port (D23). A document's journal is kept while its room is loaded or an agent is using the file (a live edit
  session on it, a live event stream on its project, or an agent request about it in the last 10 minutes, which the API reports to collab with
  `agent-presence`); after that it is dropped, and it is lost on restart. The version is a time-based number that only
  increases: a revision takes `max(previous + 1, now in ms)`, and a document whose journal starts empty (room loaded,
  or collab restarted) takes the current time, so every version is higher than any issued before. A version older than the journal's
  oldest revision is "too old": change reports say "re-read", conditional reads answer 200 with the content, and edits
  are refused with `412` and the current version.
- **Bounds**: a document's journal keeps at most 10,000 revisions and 4 MiB (4,194,304 bytes,
  `ASCIIDOCOLLAB_COLLAB_JOURNAL_MAX_BYTES_PER_DOCUMENT`), whichever is reached first; past either the oldest revisions
  are dropped, and versions before them are too old. A revision counts for its inserted and removed text in UTF-8 plus 64 bytes for
  itself and for each edit, so many edits without text add up too. 4 MiB holds several rewrites of a long document,
  while pasting a large text again and again cannot take the process's memory. A revision larger than the whole budget
  is not kept; the document's version still moves on.
- **Where it is exposed**: new internal endpoints `read-versioned`, `changes-since`, `apply-anchored-edits`,
  `apply-suggestions` and `agent-presence` (see
  [contracts/internal-collab.md](./contracts/internal-collab.md)). The browser routes keep their `contentId` ETag
  unchanged.
- **Rationale**: Every content change goes through Yjs in collab (rooms load dormant documents on demand), so collab is
  the only place that sees all changes with their authors. Memory only, and only for files in use, costs no database
  writes and holds nothing for idle files. A too-old edit is refused, never guessed at, so it cannot land wrong.
- **Alternatives considered**: Yjs state vector as the version (exact, but carrying an edit over requires the old
  text, which needs `gc: false` snapshots: unbounded document growth). A Postgres revision table (a write per
  coalesced revision from every typing session; durable across restarts, which agents do not need: they re-read).
  A fixed time window (keeps idle files' history for nothing, and still expires under an agent that is working). A content hash
  (detects change, cannot rebase or report who changed what).
- **Multiple collab replicas**: today a room lives in one collab process; the journal follows the same placement.
- **Clock**: collab assumes the host clock does not go backwards across a restart; `max(previous + 1, now)` keeps
  versions increasing within a run whatever the clock does.

## D7. Direct edits: anchored, expected-text, all-or-nothing in one Yjs transaction

- **Decision**: `apply-anchored-edits` receives `baseVersion`, an ordered list of edits (anchor by line range, by
  section id, or by n-th occurrence of a text; plus `expected` and `replacement`), `mode` (`atomic` | `partial`), and the
  attribution. Inside `LiveDocumentGateway.exclusive` (D23): read the journal since `baseVersion` and the live claims
  through their async ports, resolve each anchor in the base revision's text and carry the range over every later
  revision (an anchor whose range was touched by a later revision is a conflict); then, in one synchronous
  `transact`, compare the live text there with `expected` and apply all (atomic) or the clean ones (partial) right to
  left.
  When `baseVersion` is too old (D6), nothing is applied: the answer is `412` with the current version.
  Answer the new version, per-edit outcome and, for conflicts, the current text. The carry-over uses the existing
  first-party `carry-over.ts` edit algebra (Constitution IV: extend an in-repo asset), moved from `apps/collab` to
  `packages/domain` (it is pure and dependency-free) so collab and the API import it from there instead of one app
  importing another. The rule "the expected text is still at this anchor" lives there once, used by direct edits and
  by accepts; the browser never decides it.
- **Deletion threshold** (FR-056): passed into `ApplyAnchoredEdits`, which answers "over threshold" without applying,
  inside the same exclusive step as the apply (D23); the API then creates the pending action. No dry run. The answer
  carries an anchor for each change that fits, and approval replays the changes by those anchors: the journal that
  `baseVersion` needs is gone after ten idle minutes, an approval may come a day later. Quotas are
  consumed through `AgentUsageRepository.consume` before dispatch and given back through `release` when the
  write applied nothing; a held write is counted when it is approved and applies.
- **Alternatives considered**: Reusing `apply-structured-replacement` (it skips mismatches silently and is keyed by
  match ordinal over the whole document: no base version, no atomicity, no conflict report). Reusing
  `apply-full-content` (a whole-file replace, banned by FR-050).

## D8. No request keys: a lost answer is resolved by re-reading

- **Decision**: Agent writes carry no `Idempotency-Key` and the server keeps no record of past requests (FR-055). An
  agent whose answer was lost re-reads the file: the version (D6) and the text show whether its change landed. A
  repeated anchored edit whose text was already replaced is refused as a conflict; a repeated insert or create can
  land twice, which the agent avoids by re-reading first.
- **Rationale**: Saved replies would hold document text after a grant ends; time-based versions already tell the agent
  what it needs.
- **Alternatives considered**: Postgres records keyed by grant + method + route + key, keeping the reply or only the
  outcome (declined by the user).

## D9. Suggestions: a third review item kind, accepted by collab on the live document

- **Decision (storage)**: `ReviewItemKind` gains `SUGGESTION`. A suggestion is a root `ReviewComment` row whose
  anchor is the existing anchor (relative position pair + quote); the quote's `exact` is the text it replaces
  (FR-035). New nullable columns hold the suggestion payload (`suggestionOp`, `suggestionText`, `suggestionAssetId`,
  `outcome`, `proposalId`, `grantId`, `answersThreadId`, `requestedById`). A `Proposal` table groups them. The entity
  invariants extend the existing ones (a suggestion has an anchor unless it creates a file; no status/assignee).
- **Decision (accept)**: Collab applies every accept to the live document, loading it if no one has it open, by the
  same path as agent edits; the browser only sends the ids. There is one rule whether or not anyone has the file open:
  1. `POST …/suggestions/accept` with the exact ids shown (FR-040). The API checks the user is an editor or owner and
     claims the suggestions with a conditional update (`OPEN` → `ACCEPTING`); ids already claimed or gone are reported
     as skipped, so two people cannot accept the same one.
  2. The API calls collab `apply-suggestions` once per document with each suggestion's relative-position anchor and
     expected text. Collab resolves the anchors, checks the text (D7), and applies the matching ones in one
     transaction attributed to the accepting user.
  3. Applied suggestions are deleted and mismatches become `OUTDATED` with the current text. A call that
     loses its answer may have been applied (it can only land before its `deadline`, D5), so its suggestions also become
     `OUTDATED`, shown with the current text, so the person sees whether it landed. A call known to have done nothing
     (collab could not be reached, refused it, or dropped it at its deadline) opens its suggestions again, reported as
     skipped with the reason `unavailable`; a sweep moves suggestions left in `ACCEPTING` longer than the collab call timeout
     (after a crash) to `OUTDATED` the same way. The audit records the user as the actor, with the proposal and the originating agent;
     the agent is notified. The accepted text is the user's edit: no agent change marker (D12).
  The answer carries, per applied change, its new range (relative positions) and the replaced text. The browser keeps
  them only in the accept notice, shown for 20 seconds; **Undo** sends them back to `…/suggestions/undo-accept`. Undo is a new edit by the
  person, checked like any edit: the use case requires every `fileId` to be a file of the project in the route
  (otherwise 404) and the user to be an editor or owner, and collab applies it through the `undo` item shape
  of `apply-suggestions` with the accepted text as expected text, so a change someone has since touched is left alone
  and reported.
  Nothing is stored on the server for Undo, and the suggestions do not come back (FR-042).
  Rejecting, withdrawing and replacing delete the suggestion and write the audit record (FR-045). An agent may
  propose a change that was rejected before.
- **Rationale**: Applying in collab means a change never depends on a person's browser, the server records what
  collab applied rather than what a browser reports, and the same anchor check serves direct edits and accepts. Undo cannot use the
  editor's own undo, because a server-applied change reaches the editor as a remote update.
- **Large suggestions** (FR-038a): rendering only; the stored change stays one replacement. Region splitting
  (FR-038b) happens at proposal creation: the API diffs `exact` against the new text with the line-level pass of
  `carry-over.ts` and stores one suggestion per separated hunk.
- **Alternatives considered**: A separate `Suggestion` table (duplicates anchoring, threads, rail, tray and project
  list; the spec requires reuse, FR-034). Applying in the accepting user's editor as a local Yjs transaction, with a
  server-side fallback when the file is not open (two paths with different rules, and the server would trust the
  browser's report of what it applied).

## D10. Pending actions: a table, listed with suggestions

- **Decision**: `PendingAction(kind: DELETE | MOVE | OVERSIZE_EDIT | BINARY_REPLACE | PUSH | DIRECT_WRITE, payload Json,
  effects Json, grantId, requestedById?, projectId, state, expiresAt)`. Approval re-runs `AgentAuthorizer` for the
  **agent's** user and checks the approver is that user or a project owner, plus the payload's preconditions (file
  version, path still free). Push approval additionally requires a fresh password re-entry (session `reauthAt` within
  5 minutes) and enqueues a `PUSH` `GitOperation` through the existing push path, with the approver as actor;
  git-worker runs it as for any push (the push has no force option, so remote history is never rewritten). A sweep expires rows after 24 hours.
- The review panel lists pending actions next to suggestions through one combined endpoint, so "accept all" and
  "decline all" over a filter cover both (FR-042a).

## D11. Edit sessions, region claims and agent presence

- **Decision**: `AgentEditSession` rows in Postgres (files, last-seen versions, activity). **Region claims live in
  collab memory** behind the `RegionClaimStore` port (D23), per document, beside the revision journal (D6). A claim is a line range or section id, held as a
  relative-position pair so it follows the text as it changes. `TakeRegionClaims` runs inside
  `LiveDocumentGateway.exclusive` and `RegionClaimStore.tryClaim` is atomic by contract (D23), so of two agents asking
  for the same section at once, one gets it and the other is refused with the holder (FR-065). Collab also refuses, inside `apply-anchored-edits`,
  another agent's edit inside a live claim; humans are never checked. Claims expire 5 minutes after the agent's last
  request (the API refreshes them with the change report below), are released when the session closes, and are lost on a
  collab restart, after which agents claim again. A session expires 10 minutes after the agent's last request (every
  request renews it); a lapsed claim leaves the presence entry's `claimedRanges` at once, so presence never shows it.
- **Alternatives considered**: Claim rows in Postgres (check-then-insert races between requests and needs an extra
  per-file row to serialize them).
- **Change reports** (FR-063): the agent hook calls the `ReportConcurrentChanges` use case (D23), which loads the
  agent's open sessions after the handler runs, checks its access, and makes one call to collab (`session-changes`)
  that renews the sessions and tells what changed in each file since the session's last-seen version, excluding the
  agent's own revisions; access is checked again before anything is told; the summary
  goes into an `Agent-Changes` response header (counts) and a `changes` member of JSON bodies; MCP prefixes tool
  results with it.
- **Presence**: collab gains `agent-presence` (internal). For each live edit session collab publishes a **synthetic
  awareness entry** in the document room and in `presence/<projectId>`: a separate `Awareness` instance per session
  with its own client id, whose updates are applied to the room's awareness; fields
  `user = { kind: 'agent', agentName, onBehalfOf, color: <agent token> }`, `claimedRanges` (relative position pairs) and
  `openFileNodeId`. Removing the session (close or expiry) sets the state to null, which clients see as a leave.
  Every end of access (revoke, pause, access taken away, a client suspended or removed, a project that disables agents, the
  instance switch) goes through `StopAgentWork`, which closes the agent's event streams and edit sessions and removes
  the entries. A client cannot publish an agent entry: collab strips one it did not make itself.
- **Alternatives considered**: Presence through the API's SSE bus only (the editor's participant list and cursors are
  built from Yjs awareness; a second channel would need a second renderer). Letting agents connect as Yjs clients
  (needs a service identity in collab's cookie-only auth and gives agents an unbounded write channel).

## D12. Change markers on agent text: anchored records, 30 days

- **Decision**: Each applied direct agent edit stores an `AgentChangeMarker(documentId,
  anchorRelPos, grantId, agentName, userId, appliedAt)`, using the review anchor packing. The editor shows a marker on
  the range while it still resolves; hover names agent, user and time (FR-080). Rows older than 30 days are swept; the audit record keeps the attribution after that (FR-058).
  They are attribution, not history: no old text is stored (FR-058). An accepted suggestion gets no marker: the
  accepting user is its author (FR-043).

## D13. Notifications and mentions

- **Decision**: New `Notification(userId, kind, projectId?, subjectRef, text, createdAt, readAt)` with a header
  notification centre (unread count, list, mark read) fed by the existing per-project SSE plus a per-user poll on focus
  (the user may have no project open). Mentions are stored structurally: a comment body keeps plain text, and a
  `ReviewMention(commentId, targetUserId?, targetGrantId?)` row per mention; the composer inserts `@Name` tokens from the
  picker and sends the targets alongside the body. `AgentRequest(commentId, grantId, requestedById, delivered, reason)`
  records whether the agent was asked (FR-094).
- **Rationale**: Parsing names back out of free text would let a display name collide with an agent's label.

## D14. Live events for agents

- **Decision**: `GET /agent/v1/projects/{projectId}/events` (SSE), fed by the same `fileTreeEventBus` plus new event
  types published through the `ProjectEventPublisher` port, filtered per event by the `AuthorizeStreamEvent` use case
  (grant path patterns, `AgentAuthorizer`). The stream registers through the `StreamRegistry` port, indexed by grant,
  user and project, opened through the `OpenAgentStream` use case, which
  holds the per-grant cap through the atomic `tryRegister(entry, cap)`; every revocation trigger of FR-010a calls
  `registry.close(selector, reason)`, which writes `event: access-revoked` and ends the response. Streams are capped
  per grant (default 4) and announce `retry:`.
- **Multiple API replicas**: the bus is in-process today (an existing limitation); revocation is additionally caught by
  re-checking the grant state every 30 s on each stream (the `RecheckStream` use case), so a stream on another replica closes within 30 s (FR-010a,
  accepted in the plan's security review).

## D15. Binary files: one upload path, now checked against content

- **Decision**: Agent uploads call `UploadAssetUseCase` unchanged in authority (a new `AgentUploadAsset` use case only
  adds the agent authorizer and quota, then delegates). Because FR-099 requires the media type to be checked against the
  content and today's use case trusts the declared type, the use case gains a `MediaTypeSniffer` port (infrastructure
  adapter: magic-byte signatures for every allowlisted type). This also hardens people's uploads, which go through the
  same use case (Principle IX: one path).
- **SVG** (FR-099): an uploaded SVG is **never modified**; it is accepted or refused. For people's and agents' uploads:
  1. **Check on upload**: an `SvgValidator` port; the infrastructure adapter parses with a strict XML parser (no DTD,
     no entities; size up to the instance upload limit, depth and element count under `agents.svg.maxDepth`, default
     64, and `agents.svg.maxElements`, default 50,000) and walks the tree against an allowlist of drawing elements
     and presentation attributes. A file containing anything else is refused with the reason: `script`,
     `foreignObject`, event-handler attributes, animation elements that change links or attributes, or any link or
     CSS `url()` except a same-file `#id`. A CSS image function that takes a plain string as a file to load
     (`image()`, `image-set()`, `-webkit-image-set()`, `cross-fade()`, `-webkit-cross-fade()`, `src()`) is held to
     the same rule for every string inside it, and is refused when it is not closed or builds its argument from a
     substitution function (`var()`, `attr()`, `env()`, `if()`, `inherit()`, a custom `--function()`), which could
     bring in a string from a custom property. `@import` is refused in every form. A file that does not parse is
     refused.
  2. **Served inert**: every SVG response (the existing `/projects/:id/images/*` route, which serves inline, and the
     agent download) carries `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` and
     `X-Content-Type-Options: nosniff`, so opening it directly runs nothing.
  3. **No rendering by the system**: no SVG is ever rendered, rasterized or converted by the server or by any background
     job. The person's browser displays it as today, through the preview's `<img>` element (Asciidoctor's `image::`
     output), where browsers never run scripts; the plan adds nothing there.
  4. **SVGs that arrive another way** (git pull, import, clone, and files stored before this feature) are kept byte for
     byte; layers 2 and 3 make them inert.
- **Downloads**: the agent route sets `Content-Type` from the stored type, `X-Content-Type-Options: nosniff`,
  `Content-Disposition: attachment` for SVG and HTML, and `Cache-Control: no-store`. Text documents come back as
  `text/plain; charset=utf-8` (or `text/asciidoc`) with the version `ETag`.
- **Binary versions**: assets have no version today. `Asset` gains `sha256`, computed on upload; when it is empty it is
  computed and saved the first time the file is read (kept by decision over a startup backfill). Every other writer of
  asset bytes clears it, so the next read recomputes it: the git change reconciler (pull, including the
  projection-only write of an existing asset), repository import, project clone, file create and demo-project
  provisioning. The rule is structural: an `Asset` is constructed without a hash unless the caller computed it from the
  bytes it writes, and `AssetRepository.save` stores what it is given, so any writer that does not compute the hash
  leaves it empty and the next read recomputes it. A stale hash would let
  an agent's `If-Match` replace a binary that changed under it. The binary `ETag` is `"sha256:<hex>"`. Replacing a binary requires `If-Match` with it (FR-100).
- **Library**: `file-type` (MIT) for magic bytes is considered; a hand-written table of signatures for the 8 allowlisted
  types that have them is smaller (`application/octet-stream`, `text/plain` and `text/csv` have none: they are
  accepted only if the bytes are valid UTF-8 text for the two text types, and as-is for `octet-stream`, which is never
  served inline) and has no ESM-only friction in the domain-facing adapter. Decision: hand-written table in
  `packages/infrastructure`, tested against fixture files; revisit if the allowlist grows.

## D16. MCP: a separate thin delivery app

- **Decision**: New app `apps/mcp` using the official TypeScript MCP SDK (`@modelcontextprotocol/sdk`) over the
  Streamable HTTP transport, mounted at `/mcp` by the edge. It is a protected resource (RFC 9728 metadata pointing at
  the API's authorization server). It exchanges the assistant's token for an `/agent/v1` token at
  `POST /internal/agent/exchange` (same grant, same user, audience narrowed) and calls the agent interface over HTTP with
  that one. Both calls carry the service secret (D4). Tools map one-to-one to agent routes and carry `readOnlyHint` and
  `destructiveHint`; binary files are resources (`blob`, base64, with `mimeType`) and an `upload_file` tool within the
  same limit.
- **Token exchange limits**: the exchange cannot widen anything: the issued token has the subject token's grant, user
  and permissions. Only a caller with the service secret can ask for one. The issued token lives at most 5 minutes, has
  no refresh token, is held only in memory for the MCP session, and is revoked with the subject token
  (`AgentToken.subjectTokenId`). Audit records carry `via: 'mcp'`. The assistant's token is never passed on, as the MCP
  specification demands. The real exposure, `apps/mcp` holding many users' tokens at once, is bounded by those limits.
- **Rationale**: As a plain client of the agent interface it cannot grant more than the interface (FR-077) by
  construction, and its audit records are the API's. A separate process keeps the SDK's dependencies out of the API.
- **Alternatives considered**: MCP inside `apps/api` (shares the process but needs its own principal model; easy to
  bypass the agent scope by calling use cases directly). RFC 8693 token exchange at the public `/oauth/token`, as first
  built: with one caller, a public grant type is only something more to attack.
- **Architecture model**: a new app means updating `docs/architecture` (container, deployment, CI job) in the same
  change, plus `docker/docker-compose.*.yml` and a Caddy route.

## D17. Problem Details on the agent scope only

- **Decision**: The `/agent/v1` and `/oauth` scopes install their own error handler emitting RFC 9457
  `application/problem+json` (`type` URIs under `https://asciidocollab.dev/problems/<code>`, `title`, `status`, `detail`,
  plus `refusal` for authorization reasons and `conflicts` for edit conflicts). OAuth endpoints use RFC 6749 error JSON
  as the standard requires. Browser routes keep today's shape.

## D18. Rate limits and quotas

- **Decision**: A new config fragment `apps/api/src/config/schema-agent.ts` with one `rateLimitMax`/`rateLimitWindow`
  pair per OAuth endpoint (SEC-007) and per agent route family (read, search, write, upload, events), keyed by grant
  id (never by IP, so the user's browser buckets are untouched, FR-069). The daily quota uses `AgentUsageDay(grantId, day,
  edits)` (every applied write counts) behind `AgentUsageRepository.consume`, an atomic check-and-increment by contract (D23);
  the audit is written separately. Open suggestions per project are counted from the review rows inside the insert's
  transaction; suggestions per proposal are checked on the request. A `QUOTA` pause is lifted when the UTC day ends.
  `RateLimit-Policy` and `RateLimit` headers are added by a hook from the limiter's state; `Agent-Quota` (remaining
  edits today, open suggestions left in the project) and `Agent-Limits` (read, batch and upload sizes) announce the
  allowance (FR-071).

## D19. Revision of the security constitution

- **1.4.0 (2026-12-20)** added "Delegated agent credentials" beside "Session-based authentication", with DPoP-bound
  tokens and the device grant.
- **2.0.0 (2026-12-23, major)** replaces that text. Agents connect only through the MCP server, by authorization code
  with PKCE; no device grant and no long-lived personal token. Access tokens are Bearer tokens, valid only at the MCP
  server, 10 minutes at most, stored hashed. The agent interface is internal and proves its caller with a service secret.
  Only programs an administrator allows can be granted access, and the common ones ship allowed. An address an outsider
  supplies is never fetched until an administrator asks for it. The version is major because a stated guarantee, the
  binding of a token to a key, is withdrawn. The project owner approved it on 2026-12-23; the text is in
  `.specify/memory/security_constitution.md`.

## D20. Instance setting and defaults

- **Decision**: `SystemSetting` keys `agents.mode` (`off` | `approval_required` | `on`, default `off` on upgrade and on
  new installs), `agents.clientSelfRegistration` (`false`), and `agents.defaults` (JSON: limits, quotas, max grant
  lifetime 90 d, idle revoke 30 d, deletion threshold 20 % / 2,000 chars). Configuration file values seed the defaults;
  the admin page overrides them, as `maxUploadSizeBytes` already works.
- **Rationale**: an instance upgrade must not suddenly expose agents; the project default (disabled) is a second lock.

## D21. Guided Tour chapter

- **Decision**: New `apps/api/data/demo-project/chapters/07-ai-agents.adoc` with a `DEMO_FILES` entry (fixed UUID v4
  values), `include::` after the Git chapter in `index.adoc`; edits to `01-welcome` (what you will learn),
  roles section, and `04-collaborating` (suggestions). The content hash changes, so existing installs reseed (FR-091).
  The demo project's policy stays disabled; the chapter says controls are visible but disabled in the read-only tour.

## D22. Performance targets (deferred in the spec, set here)

- Agent read of a 1 MiB file: p95 under 300 ms on the dev stack; anchored edit batch of 100 changes: p95 under 500 ms;
  presence visible within 5 s (SC-012). Measured by an opt-in performance tool, not asserted in unit tests
  (Constitution II).

## D23. Storage and transport stay behind ports: state can move without touching use cases

- **Decision**: Every rule about versions, the journal, claims, agent activity, accepts, quotas, streams, sweeps and
  time lives in `packages/domain`; where state is kept, and how the API reaches collab, are adapter choices made in a
  composition root. Moving the journal, the version counters, the claims or the activity windows to Postgres or Redis
  is a new adapter that passes the port's contract suite plus one change of wiring; no entity, use case, route or
  wire contract changes.
- **Every port is asynchronous** (returns a `Promise`), so an in-memory adapter today and a database adapter later
  have the same shape. Nothing a database adapter would need to do runs inside a synchronous Yjs transaction.
- **Serialization is a stated contract, not an accident.** Collab does not process requests one at a time today (they
  interleave at every `await`). `LiveDocumentGateway.exclusive(document, work)` runs `work` with no other `exclusive`
  work on the same document at the same time (today: a per-document promise queue in collab; with several collab
  processes, the adapter would take a lock). `ApplyAnchoredEdits`, `ApplySuggestions`, `UndoAcceptedChanges` and
  `TakeRegionClaims` run inside it: they read claims and the journal through the async ports, then call
  `transact(document, work)`, whose synchronous `work` only re-checks the expected text against the live text and
  replaces. Human typing can still land between the reads and `transact`; the expected-text check inside `transact`
  covers that, as it does today.
- **Domain rules (pure)**:
  - `ContentVersion.next(previous, now)`: `max(previous + 1, now in ms)`; an empty journal starts at `now` (D6).
  - `Revision` (edits, author, time); the carry-over algebra and the expected-text rule (`text/carry-over.ts`, D7).
  - `RegionClaim` with `overlaps()` and `isLive(now)` (D11).
  - The retention rule, the 10-minute agent-activity window, the 10-minute presence expiry, the 2-hour stream limit,
    the per-grant stream cap and the deletion threshold (FR-054, FR-056, FR-067, FR-078).
- **Live ports** (`packages/domain/src/ports/live/`), keyed by `DocumentId` (the adapter maps it to a Yjs room):
  - `RevisionJournalStore`: `append(document, revision, now) → version`, where the store assigns
    `ContentVersion.next` atomically (no read-compute-write across the port); `since(document, version)` → revisions
    or "too old"; `current`; `discard`. The open revision being coalesced (1 s window, D6) is held by the store, not
    by the Yjs observer: `RecordRevision` appends changes and the store closes a revision on a read, an agent edit or
    after 1 s.
  - `RegionClaimStore`: `tryClaim(document, claim, now)` → the claim or the conflicting holder, atomic by contract;
    `refresh`, `release`, `liveFor`.
  - `AgentFileActivityStore`: `touch(document, grant, now)`, `isInUse(document, now)`.
  - `LiveDocumentGateway`: `exclusive`, and `transact(document, work)` where `work` gets a `LiveTextDocument` (`text`,
    `resolve` an opaque anchor, `anchorFor` a range, `replace` with an attribution) and every replace in one `work`
    lands as one change. The only port that knows a live editor exists; Yjs stays in its adapter.
- **Other ports this feature adds or tightens** (in their existing areas):
  - `Clock` (`now()`) in a general ports folder; every new time rule takes it, never `new Date()`.
  - `CollaborativeDocumentService`: how API use cases reach the live side; its adapter is the HTTP client of the
    internal collab endpoints. Its contract returns typed results, including `ApplyOutcomeUnknown` when the apply may
    or may not have happened (today: a timeout). Domain rules never mention HTTP or timeouts.
  - `AgentUsageRepository.consume(grantId, day, kind, limit)` → ok or exhausted, an atomic check-and-increment by
    contract; `day` comes from `Clock`. The audit record is written separately (the action itself lands in collab, so
    no shared transaction is assumed).
  - `SuggestionRepository.claimForAccept([{ id, updatedAt }])` → the ids moved from `OPEN` to `ACCEPTING`, compare
    and set on `updatedAt`.
  - `StreamRegistry` (`tryRegister(entry, cap)`, atomic, and `close(selector, reason)`), the one port for open streams; `ProjectEventPublisher`
    for every event a use case emits (`proposal-changed`, `pending-action-changed`, `request`, the git-disconnect
    policy reset), whose adapter is today's in-process `fileTreeEventBus`.
  - `StagedAssetStore`: blob storage for staged binaries, with a root outside every project directory.
  - A domain `GitWriteGuard.during(projectId, work)` over the existing `ProjectContentWrites` and
    `GitOperationRepository` ports: it refuses with `GitOperationInProgressError` when git holds the project and
    otherwise **holds the `ProjectContentWrites` announcement for the whole of `work`**, exactly as
    `writeProjectFiles` does today, so git cannot start between the check and the write. Agent routes, approvals and
    accepts use it; `writeProjectFiles` becomes a thin caller of it. Every new writer is added to
    `writes-during-git.test.ts` (apps/api and apps/git-worker AGENTS.md).
  - Each repository with an expiry rule gets `expireBefore(now)`.
- **Use cases** (domain):
  - Live side, run by collab: `ApplyAnchoredEdits` (takes the deletion threshold and answers "over threshold" itself,
    so no dry run is needed), `ApplySuggestions`, `UndoAcceptedChanges`, `ReadChangesSince`, `RecordRevision`,
    `TakeRegionClaims`, `ReleaseIdleJournals`.
  - API side: `AuthenticateAgentRequest` (token lookup, audience and grant checks, `AgentPrincipal`),
    `AuthorizeStreamEvent`, `RecheckStream`, `ReportConcurrentChanges`, the edit, accept and agent use cases.
  - Sweeps, each a use case over `expireBefore(now)`: pending actions (24 h), `ACCEPTING` left after a crash, change
    markers (30 d), staged assets, idle grants, outdated suggestions (30 d). Timers live only in
    composition roots; ages come from config.
- **Delivery code only translates**: Fastify plugins (`agent-auth.ts`: cookie and `Origin` refusal, header parsing,
  the service secret; the SSE route: writing events), collab endpoints and Yjs observers, the MCP app and web hooks
  turn requests and events into use-case calls and results into responses.
- **Proof that a swap is safe**: each port has a contract suite in `packages/domain/tests/ports/<area>/`
  (`describeRegionClaimStoreContract(factory)` and so on), including concurrent `tryClaim`, concurrent `append` and
  concurrent `consume` races, run against the domain fake and every adapter. A new adapter is accepted when it passes.
- **Adapters today**: in-memory `RevisionJournalStore`, `RegionClaimStore`, `AgentFileActivityStore` and `SystemClock`
  in `packages/infrastructure`; `YjsLiveDocumentGateway` (with the per-document queue) and the synthetic-awareness
  `AgentPresencePublisher` in `apps/collab`; an in-memory `StreamRegistry` in the API; Prisma adapters for the
  repositories; a filesystem `StagedAssetStore`.
- **Alternatives considered**: Journal and claim logic inside `apps/collab` (the earlier draft: storage and rules
  mixed in a delivery app). Relying on collab handling one request at a time (it does not).

## D24. MCP authenticates each request itself

- **Decision**: A session id only routes; every MCP request is authenticated by its own token. A token whose SHA-256
  matches the one the session last exchanged (compared in constant time) is admitted while the exchanged token is
  current. Any other token is exchanged at `/internal/agent/exchange` (D16), and `GET /agent/v1/me` must name the
  session's grant; otherwise the request is refused and the session it named is left alone.
- **Rationale**: The exchange proves everything needed: the token is live, has the MCP audience and belongs to a live
  grant. The exchanged token expires no later than the MCP token or the grant, and is revoked with the MCP token it came
  from (`AgentToken.subjectTokenId`). Every tool call and resource read reaches the agent interface with that token, and
  `apps/mcp` serves no cached document data, so a revoked, paused or expired grant takes effect on the next action,
  without a second round trip per request. An assistant that renewed its token goes on in the same session.
- **Alternatives considered**: a token introspection endpoint (RFC 7662), called per request or per session: it answers
  what the exchange already answers, so it was removed. Signed JWT access tokens checked locally by `apps/mcp`:
  revocation would wait for the token to expire.

## D25. Which programs may connect: ID pages and a preconfigured list

- **Decision**: A program is identified by the page its maker publishes, a Client ID Metadata Document: the `client_id`
  is the page's `https` address, and the page holds the program's name and return addresses. A program without one gets a
  fixed public ID that ships with AsciiDoCollab (`asciidocollab-cursor`, `asciidocollab-gemini-cli`,
  `asciidocollab-junie`, `asciidocollab-copilot-cli`), which the person puts in its settings. The programs people
  commonly use ship approved; the list is in [contracts/oauth.md](./contracts/oauth.md).
- **Evidence**: tested on 2026-12-23 against a small authorization server that logs every request. Claude Code 2.1.356
  and OpenCode 2.6.7 did the same thing in both runs:

  | Server metadata offers | What the program sends as `client_id` |
  |---|---|
  | ID pages (`client_id_metadata_document_supported`) | its own page: `https://claude.ai/oauth/claude-code-client-metadata`, `https://opencode.ai/oauth/opencode/client.json` |
  | registration only | the ID it got by registering itself, a new one for each installation |

  Both use the authorization code with PKCE (S256), a loopback return address on a port chosen at run time, and the
  `resource` parameter. The other programs of the list have not been
  tested this way.
- **Why ID pages**: one approval covers everyone who uses the program, because the ID is the same on every computer.
  With self-registration each installation is a new client with a name it chose itself, so an administrator would approve
  the same program again and again without knowing who made it.
- **The list is starting data, not a rule**: at start the API adds each entry whose `client_id` has no row in any state,
  and never changes a row that exists. So an administrator's suspension or removal survives restarts and upgrades. One
  constant in `apps/api` holds the list, and no other code names a program. Entries with a page carry a copy of it, so an
  instance without internet access can use them.
- **Fetching a page is a server-side request to an address somebody else chose.** An unknown address is recorded only
  when a signed-in person presses *Ask an administrator*, so a link or an image in a document can't file a request in
  the reader's name. It is fetched when an administrator presses *Review*. The fetch is HTTPS
  only, to public addresses only, with the connection pinned to the address that was checked, no redirect, 5 seconds and
  64 KiB at most. An approved page is read again at most every 24 hours; when its name or the host or scheme of a return address
  changed, the stored copy stays in use until an administrator reviews it.
- **What it does not prove**: a page proves who publishes the program, not which program on the person's computer listens
  on a loopback address. A shipped ID proves nothing. The consent page says which of the two it is and where access is
  sent (FR-011c).
- **Alternatives considered**: self-registration on by default: any script on the internet could fill the
  administrators' list. An empty list: every self-hoster would have to look up addresses before the first person could
  connect. A list built into the code that decides at run time: an administrator could not withdraw a program. Fetching
  unknown pages at once, for a nicer request list: lets any signed-in person make the server call an address they chose.
