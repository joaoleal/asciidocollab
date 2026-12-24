# Data Model: Safe API for LLM Agents

**Feature**: `050-llm-agent-api` | [plan.md](./plan.md) | [research.md](./research.md)

Prisma models are proposed for `packages/db/prisma/schema.prisma`; until version 1 ships the generated SQL is folded
into `0_init`. Domain entities and value objects follow the code conventions (`static create()`, `private
constructor`, `ValidationError`, `Timestamps`). Every new repository port in `packages/domain/src/ports/agent/` (and the
others named below) gets an in-memory fake in `packages/domain/tests/ports/<area>/`.

Secrets: every token, code and refresh value is stored as `sha256` only. No table stores a usable credential.

Closed value sets that also cross the wire (review item kinds, statuses and anchor states, suggestion operations and
outcomes, agent activity, pending action kinds
and states, scopes, policy modes, notification kinds) are defined once in `packages/primitives`; the domain and
`packages/shared` both import them, so there is no mirrored copy to keep in step.

---

## Delegation

### AgentClient

An agent application the instance allows.

| Field | Type | Rules |
|---|---|---|
| id | UUID | |
| clientId | string | public identifier, unique: the address of the program's ID page (`https`, at most 512 characters, [contracts/oauth.md](./contracts/oauth.md)), or an ID of ours, `[A-Za-z0-9._-]{8,64}` |
| name | string | 1–60 chars, rendered as plain text; no control character and no invisible formatting character (zero-width characters, direction marks and overrides) (FR-088b) |
| ownerUserId | UUID? | the administrator who added it; null for the others |
| requestedByUserId | UUID? | the person whose attempt to connect asked for a `METADATA_DOCUMENT` client |
| redirectUris | string[] | exact-match list (SEC-011); `https`, or loopback `http` to `127.0.0.1`, `[::1]` or `localhost` per RFC 8252, whose port is ignored when matching |
| grantTypes | enum[] | `authorization_code`, `refresh_token` |
| secretHash | string? | confidential clients only; PKCE is required anyway |
| state | enum | `PENDING` → `APPROVED` ⇄ `SUSPENDED`; `REMOVED` is terminal |
| createdVia | enum | `ADMIN`, `DYNAMIC_REGISTRATION`, `PRECONFIGURED`, `METADATA_DOCUMENT` |
| reviewedAt | DateTime? | when an administrator last had the ID page read; null when nobody has |
| fetchedAt | DateTime? | when the ID page was last read successfully; at `authorize`, a copy older than 24 hours is read again |
| fetchTriedAt | DateTime? | when an automatic read was last started; at least 10 minutes lie between two |
| changedSinceReview | bool | the page now names another program, or another host or scheme to return to; the stored copy stays in use |

A `METADATA_DOCUMENT` client starts `PENDING` with its page's host as its name and no return address. It is approved
only once its page was read, and only as the administrator was shown it (`updatedAt`). At most 5 requests wait per person and 100 on the
instance. Whether a client is *verified* or only *claimed* is derived from its `clientId`, never stored.

At start the API inserts each preconfigured client whose `clientId` has no row, in any state, as `APPROVED`; it changes
no row that exists. `REMOVED` rows are therefore kept.

Transitions: only an instance administrator moves state (browser session). Suspending closes the client's streams
(FR-010a) and refuses its tokens; removing revokes every grant of the client.

### AgentGrant

One user's delegation to one client.

| Field | Type | Rules |
|---|---|---|
| id | UUID | |
| userId | UUID | cascade delete with the user |
| agentClientId | UUID | `AgentClient.id` (not the public `clientId` string) |
| scopes | enum[] | `projects:read files:read review:read review:write files:write files:create files:delete git:read git:commit` |
| pathPatterns | string[] | optional globs, project-relative, validated (no `..`, no absolute); at most 50 per grant, each at most 512 characters and 32 segments, so what one path check costs stays bounded; a run of `**` segments is stored as one |
| allowRequestsFromEditors | bool | default `false` (FR-094) |
| expiresAt | DateTime | ≤ the time it was granted or last extended + instance maximum (default 90 d) (FR-002a) |
| lastUsedAt | DateTime | bumped at most once a minute |
| state | enum | `ACTIVE` ⇄ `PAUSED`; `REVOKED` terminal |
| pauseReason | enum? | `USER`, `QUOTA` |
| pausedAt | DateTime? | when the grant was paused, set exactly while `PAUSED`; the sweep resumes a `QUOTA` pause from an earlier UTC day by this, never by `updatedAt`, which a change of access or losing a project moves. A row paused before this column existed (a database whose schema was pushed over it) holds NULL and reads, and is swept, as paused at its `updatedAt` |
| revokedReason | enum? | `USER`, `REVOKE_ALL`, `PASSWORD_CHANGED`, `PASSWORD_RESET`, `ACCOUNT_DELETED`, `REFRESH_REUSE`, `CODE_REUSE`, `TOKEN_REVOKED`, `NO_PROJECTS`, `IDLE`, `EXPIRED`, `CLIENT_REMOVED` |
| quotas | Json | `{ editsPerDay, openSuggestionsPerProject, suggestionsPerProposal }`: only `editsPerDay` is a daily counter (`AgentUsageDay.edits`, every applied write: edits, creations, uploads, deletes, moves, commits); open suggestions are counted from the review rows; suggestions per proposal are checked on the request |

**AgentGrantProject** `(grantId, projectId, removedAt?, removedReason?)`: at least one live row per grant (FR-002).
Removal reasons: `MEMBER_REMOVED` (written by `RemoveMemberUseCase`, which also closes the user's agent streams on the
project, before it removes the membership, so a failure leaves the member in place, unannounced and unaudited, and a
retry ends only what is left; it runs once more after the membership is gone, for a grant the member approved in
between, and a failure of that pass is logged while the removal is still announced and audited; permanent: re-adding the user does not restore it, FR-019), `OWNER_DISCONNECTED` (also written for every grant
right before an owner deletes the project, whose rows the deletion then takes with it; a stored grant left without a
live row reads as `REVOKED` / `NO_PROJECTS`),
`USER_REMOVED`. Rows are kept for the audit trail.

Invariants (`@invariant` on the entity): never zero live projects while active; `expiresAt` within the instance
maximum; scopes non-empty; access changes only by the user's own hand: taking away at any time, giving more with a recent
password and within what the user, the projects' policies and the instance allow.

### AgentAuthorizationCode

| Model | Fields | Rules |
|---|---|---|
| AgentAuthorizationCode | codeHash, agentClientId, userId, requested (scopes, projects, paths, expiry), redirectUri, codeChallenge (S256), resource, expiresAt (60 s), usedAt? | single use; a second use revokes the grant it produced |

### AgentToken

| Field | Type | Rules |
|---|---|---|
| tokenHash | string | unique |
| grantId | UUID | |
| kind | enum | `ACCESS`, `REFRESH` |
| audience | enum | `AGENT_API`, `MCP` (FR-007) |
| familyId | UUID | refresh rotation family |
| expiresAt | DateTime | access 10 min; refresh ≤ grant `expiresAt` |
| usedAt | DateTime? | refresh: set on rotation; use of a row with `usedAt` → revoke grant (FR-005) |
| subjectTokenId | UUID? | an exchanged `AGENT_API` token: the `MCP` token it was exchanged for; revoking that token revokes this one (research D16) |

### AgentConsentDecision

`(requestHash, expiresAt)`, primary key `requestHash`, the SHA-256 of an authorization consent request id. A consent
request id is stateless (signed), so this row is what makes its decision single-use: approving and denying, or
approving twice, from two tabs inserts one row, and the decision that does not insert it is refused. Swept with the
other credentials once the request has expired (`expiresAt` is the decision time plus the request's lifetime).

---

## Policy

### ProjectAgentPolicy (one per project)

| Field | Type | Default |
|---|---|---|
| projectId | UUID (PK) | |
| mode | enum `DISABLED`, `SUGGEST_ONLY`, `ALLOWED` | `DISABLED` (FR-025) |
| allowDirectEdits | bool | `false` |
| allowNewFiles | bool | `true` |
| allowGitCommits | bool | `false` |
| allowPushRequests | bool | `false` |
| deleteMove | enum `NEVER`, `WITH_APPROVAL`, `WITHOUT_APPROVAL` | `WITH_APPROVAL` |
| deletionThresholdPercent / deletionThresholdChars | int | 20 / 2000 (instance default) |
| allowedClientIds | UUID[]? | null = every approved client |
| updatedById, updatedAt | | |

Invariants: `allowDirectEdits` and `deleteMove = WITHOUT_APPROVAL` require a connected git repository at the time they
are set. `AgentAuthorizer` also treats them as off whenever the project has no `GitRepository` row, so every path
that removes the row (disconnect, a failed initialize in git-worker) is covered without a writer of its own. The
disconnect use case additionally resets the stored values to `false` / `WITH_APPROVAL` (publishing through
`ProjectEventPublisher`) and notifies members with agents (FR-028a). Clone copies the row before the owner
`ProjectMember` row is written, as every clone write must (FR-026; apps/api AGENTS.md). A missing row reads as the default.

### Instance setting

`SystemSetting` keys: `agents.mode`, `agents.clientSelfRegistration`, `agents.defaults` (research D20).

---

## Review (extended)

### ReviewComment (existing) — new kind and columns

`kind` (enum `ReviewItemKind`) gains `SUGGESTION`. `documentId` becomes nullable with `onDelete: SetNull` (it is required for
comments and tasks, enforced by the entity), because file-creation and binary suggestions have no document and a
suggestion must survive its file's deletion.

| New column | Type | Meaning |
|---|---|---|
| suggestionOp | enum? `REPLACE`, `INSERT`, `DELETE`, `CREATE_FILE`, `ADD_BINARY`, `REPLACE_BINARY` | |
| suggestionText | text? | new text (≤ 256 KiB); null for `DELETE` and binaries |
| suggestionAssetId | UUID? | staged binary (see StagedAsset) |
| suggestionTargetPath | string? | for `CREATE_FILE` / `ADD_BINARY` |
| targetFileNodeId | UUID? | the binary file a `REPLACE_BINARY` suggestion replaces |
| baseAssetSha256 | string? | for `REPLACE_BINARY` |
| outcome | enum? `OPEN`, `ACCEPTING`, `OUTDATED` | `ACCEPTING` only while collab applies an accept (research D9) |
| rejectReason | text? | ≤ 1000 chars, reaches the agent |
| proposalId | UUID? | |
| grantId | UUID? | originating grant; null for a human suggestion |
| answersThreadId | UUID? | the comment or task the suggestion answers (FR-096) |
| requestedById | UUID? | the member who asked (FR-094) |
| assigneeGrantId | UUID? | agent assignee of a task (see AgentRequest) |

Entity invariants (extended): a suggestion is a root item; it has no status, assignee or due date; `REPLACE`, `INSERT`
and `DELETE` have a located anchor whose quote `exact` is the replaced text (`INSERT` has an empty exact and a
zero-width anchor); `CREATE_FILE` and `ADD_BINARY` have no anchor and a target path; outcome transitions:

```text
OPEN ─accept→ ACCEPTING ─applied→ deleted
  │               ├─mismatch→ OUTDATED ─replace→ deleted (new suggestion OPEN)
  │               ├─collab known to have done nothing→ OPEN
  │               └─outcome unknown / left after a crash→ OUTDATED
  ├─reject→ deleted
  ├─withdraw (agent)→ deleted
  └─30 days untouched / file deleted→ OUTDATED
```

Target invariant: a text suggestion (`REPLACE`, `INSERT`, `DELETE`) has a `documentId`, or none once its file was
deleted (the database sets it to null), and is then outdated by definition, with no write needed; `CREATE_FILE` and
`ADD_BINARY` have a `suggestionTargetPath` and no document; `REPLACE_BINARY` has a `targetFileNodeId`. `ADD_BINARY` and `REPLACE_BINARY` also have a `suggestionAssetId`; once their staged asset is removed (the database sets it to null) they are outdated by definition, like a text suggestion without its file. Accepting a whole-file suggestion re-checks its target (the path still free and its folder still there, or the replaced file's bytes still those of `baseAssetSha256`) and the staged bytes through the upload checks, then writes through file creation or upload; a failed check makes it `OUTDATED` and writes nothing. Comments and
tasks always have a `documentId`. A reply's `documentId` is its thread's: the replies to a suggestion lose it with the
suggestion's file and stay with the suggestion until it is decided (they go with it), while a comment's or task's replies
go with their root, are no longer read once the file is gone, and are removed by the sweep with it. The agent learns of an orphaned suggestion from its next listing; an outdated suggestion stays until the agent
replaces or withdraws it or a person rejects it (FR-045, FR-046).

A decided suggestion is deleted; its audit record (actor, proposal, originating grant, outcome) is all that remains
(FR-045). Undo after an accept restores text, not the suggestion (FR-042).

### Proposal

`(id, projectId, grantId?, authorUserId, title ≤ 200, rationale ≤ 4000, answersThreadId?, requestedById?, createdAt)`.
Status is derived from its suggestions.

### ReviewMention

`(id, commentId, targetUserId?, targetGrantId?)`: exactly one target. Only members who can see the project, and grants
connected to it, are valid targets (FR-093a).

### AgentRequest

`(id, commentId, grantId, requestedById, delivered: bool, notDeliveredReason?: enum NOT_ALLOWED, FROM_AGENT,
GRANT_INACTIVE, TEXT_CHANGED, createdAt)`. Created for each agent mention or agent task assignment (FR-094, FR-095).
When anyone but the requester rewrites the comment or task, its delivered requests become not delivered with
`TEXT_CHANGED`: the agent was asked for other words. A request is stored against the text it was made for, compared with
the comment in the same transaction, so one made while the text is being rewritten ends the same way.

Task assignment to an agent: `ReviewComment.assigneeGrantId UUID?` beside `assigneeId`; exactly one of the two for an
agent-assigned task. A task closes when every suggestion with `answersThreadId = task.id` is accepted (FR-096).
Assigning a task to an agent carries the `updatedAt` the person was shown and is refused when the task has another
one. Every change of a comment, task or reply is a conditional update on `(id, projectId, updatedAt, anchorLineHint)` as
read, retried on a fresh read at most 5 times; the line hint is in the condition because collab re-measures it without
a new version. Each change gives the item a strictly later `updatedAt`, so two changes never share a version.

---

## Pending actions

### PendingAction

| Field | Type | Rules |
|---|---|---|
| id | UUID | |
| projectId, grantId | UUID | |
| requestedById | UUID? | FR-094 |
| kind | enum `DELETE`, `MOVE`, `OVERSIZE_EDIT`, `BINARY_REPLACE`, `PUSH`, `DIRECT_WRITE` | `DIRECT_WRITE` when the instance requires approval |
| payload | Json | exact request (file ids, versions, edits, target path, staged asset). A held edit is `{ fileNodeId, edits: [{ anchor, expected, replacement }] }` with `anchor` a relative position pair (base64) that follows its text, because the version the agent read is forgotten long before the 24 hours are over |
| effects | Json | human-readable list of what it removes or sends (FR-059) |
| storedBytes | Int | bytes `payload` and `effects` take as JSON; a held edit has its texts in both |
| state | enum `PENDING`, `APPROVED`, `APPLIED`, `REJECTED`, `EXPIRED`, `CANCELLED`, `FAILED` | |
| decidedById, decidedAt, failureReason | | |
| expiresAt | DateTime | +24 h (FR-060) |

Only the grant's user and project owners approve; any editor may also reject, as declining everything of an agent does
(FR-042a). The decision is claimed atomically; while git holds the project the
action stays `PENDING`. One grant has at most 100 `PENDING` actions, and at most 8 MiB of
`storedBytes` in them unless it has only one, counted and inserted atomically. `CANCELLED` when the project goes disabled (FR-023). On approve: re-authorize, re-check preconditions, then `APPLIED` or
`FAILED` with the reason. An action still `APPROVED` once the collab deadline and a minute have passed belongs to a process
that died: the sweep ends it as `FAILED` with a reason saying the change may have been made, and never runs it again.

### StagedAsset

A binary uploaded by an agent for a suggestion or pending action, not yet in the tree: `(id, projectId, grantId,
mimeType, sizeBytes, sha256, storageKey, expiresAt)`. Bytes go through the `StagedAssetStore` port, whose root is outside
every project directory (so they never appear in the file tree or the git working tree); removed
when its suggestion is accepted or its action closes, and otherwise after 24 h, so a binary suggestion left
undecided for a day becomes outdated. Bytes stored a day ago whose record went with a deleted project or account go in
the same sweep.

### Asset (existing)

Gains `sha256 String?`, filled on upload; cleared by every other writer of the bytes (git reconciler, import, clone,
file create) and computed and saved on the next read when empty (research D15). The read saves it in one conditional
update, only while the row is still as it read it (no digest, same type, size and write times), so a digest of bytes a
writer replaced meanwhile is never kept.

### GitOperation (existing)

Gains `expectedCommits String[]` (default empty). A push queued for an approved agent request carries the branch in
`branch` and the outgoing commits the approver was shown, newest first; the worker pushes only while both are still
what the push would send.

### Document (existing)

`mimeType` is only ever `text/plain`, `text/asciidoc`, `text/csv` or `text/markdown`: the entity records any other type,
whoever writes it, as `text/plain`.

---

## Activity, presence, attribution

### AgentEditSession

| Model | Fields |
|---|---|
| AgentEditSession | id, grantId, projectId, fileNodeIds[], lastSeen Json (fileNodeId → version), activity enum (`READING`, `EDITING`, `PROPOSING`, `WAITING_APPROVAL`), expiresAt (10 minutes after the agent's last request; every request renews it), closedAt? |

A session names 1 to 10 text files; a grant has at most 5 sessions open. `lastSeen` only moves forward: when the agent
reads a whole file or asks for its changes. Ended rows are deleted by the sweep.

Region claims are not stored in Postgres: they live in collab memory (see Live state below, research D11).

### AgentChangeMarker

`(id, documentId, anchorRelPos Bytes, grantId, agentName, userId, appliedAt)`; swept after 30 days by default (research D12); the audit record keeps the attribution after that (FR-058).

### AgentUsageDay

`(grantId, day, edits, inFlight)`, unique `(grantId, day)`; day in UTC. `inFlight` counts the writes of `edits` still running: each is counted before it lands and may give its count back. A refused write pauses the grant with `QUOTA` only when it finds `inFlight` at 0, so writes that applied fill the day; a reservation whose process died stays in flight until the day ends, and that day the grant is refused at the limit without being paused. A grant paused with `QUOTA` resumes when its day ends, the day read from `AgentGrant.pausedAt`.

### Notification

`(id, userId, kind, projectId?, subjectType, subjectId, text ≤ 300, createdAt, readAt?)`. Kinds: `AGENT_PAUSED_QUOTA`,
`AGENT_DISCONNECTED_BY_OWNER`, `AGENT_REVOKED`, `AGENT_IDLE_REVOKED`, `PROPOSAL_WAITING`, `PENDING_ACTION_WAITING`,
`PROJECT_AGENT_POLICY_CHANGED`, `MENTIONED`, `AGENT_FALLBACK_NO_GIT` (FR-087). `AGENT_REVOKED` covers rights changes
and leaked credentials (`CODE_REUSE`, `REFRESH_REUSE`); its text names which. `text` is built server-side from
templates; agent-supplied strings inside it are plain text.

### Session (existing)

No schema change: `data` gains `reauthAt` (epoch ms), stamped by `POST /auth/reauthenticate`; approving a push needs
it within 5 minutes (research D10).

### AuditLog (existing)

No schema change: `metadata` gains `{ via: 'agent' | 'mcp', grantId, clientId, agentName, requestedById? }` for agent actions.
`withOrigin` writes the first four on every entry an agent's request leads to, from the request origin the agent
routes build; the token endpoint's own entries (issue, refresh, revoke) name the client `agentClientId`, as before.
A direct edit is known before it is made: `AgentEditIntent` (`agent_edit_intents`) holds the audit record the edit gets
if nobody settles it, `agent.edited` with `outcome: "unknown"`, and no text. It is stored before the call to collab and
replaced by the real record in one transaction, or dropped when nothing changed. One still there once the collab
deadline and a minute have passed belongs to a process that died: the sweep moves it to the audit log, once, and never
makes the edit again.

New action constants in `packages/domain/src/audit-actions.ts` (`AUDIT_AGENT_*`). A `(metadata->>'grantId')` index is
added through Prisma's `@@index` on a generated column only if the "everything one agent did in a day" view (SC-008)
measures slow; the existing `(timestamp, userId, action)` index is the first try.

---

## Live (non-persisted) state

Each is reached only through a domain port, so its storage can change without touching use cases (research D23).

| State | Port / adapter today | Notes |
|---|---|---|
| Revision journal | `RevisionJournalStore` / in memory, in collab | per document, kept while the room is loaded or an agent is using the file; lost on restart (research D6) |
| Agent awareness entries | `AgentPresencePublisher` / Yjs awareness, in collab | one synthetic awareness client per live edit session (research D11) |
| Region claims | `RegionClaimStore` / in memory, in collab | per document: holder grant, range as relative positions, expiry = last request + 5 min (FR-064); a claim overlapping another grant's live claim is refused; only an agent that may edit or suggest can claim, and it loses its claims once it may do neither; a person's approval of a held batch is not refused by claims; lost on restart (research D11) |
| Agent file activity | `AgentFileActivityStore` / in memory, in collab | last agent request per file and grant, and per project and grant for requests that name no file; drives retention and "active now" (10 min, FR-054, FR-078) |
| Agent stream registry | `StreamRegistry` / in memory, in the API | open SSE responses indexed by grant, user, project, client (research D14) |
