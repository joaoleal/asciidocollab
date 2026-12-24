# Contract: Browser Routes (apps/api)

**Feature**: `050-llm-agent-api` | Session auth (`requireAuth`, email verified), origin check, today's error shape
`{ error: { code, message } }`. Authorization in use cases. Agent credentials are refused here (research D4).
A `GET` with a rate limit answers `403 EMBEDDED_LOAD`, uncounted, to an image, frame or `no-cors` load, and
`403 FORBIDDEN_ORIGIN`, uncounted, to a page of another origin.
Each write route has a configurable rate limit under `agent.browser.<route>` unless marked "no limit" with the reason.
The agent lists (`/projects/:projectId/agents`, `/auth/me/agents`, a grant's `projects`, the consent picker and
`/admin/agents/clients`) page with an opaque `nextCursor`: base64url, at most 1024 characters, carrying the sort key of
the page's last row. The next page starts after the first row that sorts past that key, so a row that left the list or
moved since never makes "load more" repeat or skip one. A cursor that is not base64url answers `400`.

## Project agent policy (owner)

| Route | Notes |
|---|---|
| `GET /projects/:projectId/agent-policy` | any member: `{ mode, switches…, gitConnected }` (header display, FR-027) |
| `GET /projects/:projectId/agent-policy/clients` | owner: `{ clients: [{ id, name }] }`, every agent an administrator approved, by name, to choose `allowedClientIds` from |
| `PUT /projects/:projectId/agent-policy` | owner; `409 git_repository_required` for review-free choices without git (FR-028a); audited; notifies every member |
| `GET /projects/:projectId/agents?q=&state=&cursor=` | connected agents (owner: all; others: all, with actions only on their own, FR-079) |
| `GET /projects/:projectId/agents?active=true` | any member: the agents active now (a request in the last 10 minutes, or a live stream on this API process) → `{ data: [{ grantId, agentName, userName, own, state, activity, files: [{ fileNodeId, path }], lastActivityAt, activeUntil, allowedActions }], complete }`; `activity` is `WAITING_APPROVAL` with an undecided action, else what the agent says in its open edit session, else `EDITING` or `PROPOSING` after a direct change or suggestion in the last 10 minutes, else `READING`; `activeUntil` is null while the agent holds a stream; `complete: false` when collab did not answer and only streaming agents are listed; re-read on the `agents-changed` project event (FR-078, FR-079). No limit: read-only, member-only, one collab read |
| `GET /auth/me/project-agent-events` | signed-in user: SSE, the only connection a project list opens. On every `agents-changed` or `agent-policy-changed` of any project the user is a member of, one event `{ projectId, agents: { policyMode, activeUntil: (ISO time \| null)[] } }`, with `activeUntil` holding one entry per active agent (null while it holds a stream; empty while agents are off). `agents` is the same object `GET /projects` and `POST /projects/:projectId/clone` return per project. Membership is checked for every event: a removed member hears nothing more of the project, an added one starts to. One change costs one membership and summary read, shared by all open streams; changes to one project while it is being read cost one more. An agent that keeps working is announced again at most every 60 s, so it may leave a list up to that much early. A person holds at most `ASCIIDOCOLLAB_AGENT_BROWSER_STREAM_PER_USER_CAP` streams (default 10; one more answers 429 `TOO_MANY_STREAMS` with `Retry-After: 30`), and each is closed after `ASCIIDOCOLLAB_AGENT_BROWSER_STREAM_MAX_AGE_MS` (default 2 hours) and opened again by the browser. Events are not replayed, so the page reads its list again whenever the stream connects. Keepalive comment every 30 s; ends when the server closes. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_PROJECT_AGENT_EVENTS_RATE_LIMIT_MAX` / `_WINDOW`, default 300 per minute; a refused stream is opened again after 30 s (FR-078, FR-079) |
| `GET /projects/:projectId/events` | any member: SSE of the project's changes. Every event carries ids only: `proposal-changed` has no rationale and `agent-request` neither the requester nor the text, which the page reads through the member-checked routes. Membership is checked again on `members-changed` (sent when a member is removed) and with each keepalive (30 s), and the stream closes for a person who is no longer a member. Events published while a check runs, `members-changed` itself included, are held until a check confirms the membership: delivered in order to a member, dropped for a person removed. A check that cannot be made keeps them held until a later one confirms; the third failure in a row closes the stream, as does a 1001st held event (the browser reconnects and reads afresh). At most one check runs and one more waits. A malformed project id answers 400 |
| `DELETE /projects/:projectId/agents/:grantId` | owner, or the grant's user: disconnect from the project (FR-028c) |

## Account: connected agents

| Route | Notes |
|---|---|
| `GET /auth/me/agents?q=&state=&policy=&cursor=` | grants with projects, scopes, path patterns, expiry, last use, edits today and `quotas`; `state` is `ACTIVE`, `PAUSED`, `REVOKED` or `CONNECTED` (every one not revoked), and `counts: { connected, revoked }` says how many match the rest of the filter in each; each grant's project list searchable, filterable and paged through `GET /auth/me/agents/:grantId/projects?q=&coverage=all|covered|removed&cursor=` |
| `GET /auth/me/agents/:grantId/available-projects?q=&policy=&cursor=&limit=` | every project of the user, as the consent picker lists them, for the dialog that changes the grant → `{ data, total, nextCursor, latestExpiry }`; a project that cannot be given says why in `unavailable`; `latestExpiry` is the latest end the instance allows this grant. `404` for another user's grant |
| `PATCH /auth/me/agents/:grantId` | changes access both ways; at least one of `{ addScopes?, removeScopes?, addProjects?, removeProjects?, paths?, expiresAt? }` → `{ data: grant }`. A change that gives anything (a scope, a project, more paths, a later end) needs a password entered within the last five minutes (`POST /auth/reauthenticate`), else `401` with `reauth_required`; one that only takes away does not. `400` for a project the user does not belong to or whose policy refuses this agent, an end beyond the instance maximum or already past, or a grant left without a scope or project; `404` for another user's grant; `409` for a revoked one, or for giving a scope or project while agents are off. Streams on a lost project close at once; the grant's other streams check their access again before their next event; members get `agents-changed`; audited (`agent.access_changed`, with what was added and removed). Limit `ASCIIDOCOLLAB_AGENT_BROWSER_GRANT_ACCESS_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `PUT /auth/me/agents/:grantId/editor-requests` | `{ allowed }` → `{ data: grant }`: allows or refuses requests from other editors of its projects (FR-094). Neither way needs the password, since it decides who may ask, never what the agent may do; it is a control of its own beside changing access. `404` for another user's grant, `409` for a revoked one; members get `agents-changed`; audited (`agent.grant_requesters_changed`). Limit `ASCIIDOCOLLAB_AGENT_BROWSER_GRANT_EDITOR_REQUESTS_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `POST /auth/me/agents/:grantId/pause` / `resume` / `revoke` | |
| `POST /auth/me/agents/revoke-all` | `{ grants: [{ id, updatedAt }] }` exactly as listed; refused when the user's live grants differ (the button stays disabled until the complete list is shown) |
| `GET /auth/me/agents/:grantId/activity?show=&cursor=&limit=` | from the audit log, newest first; `show=changes` leaves out reads, sign-ins and starting or stopping work: what the agent did, what its user did with it and what happened to it automatically, not what other people decided → `{ data: [{ id, action, at, by: "agent" \| "user" \| "system", projectName, operation, path, request, reason }], total, nextCursor, now: [{ projectName, agent }], mostOpenSuggestions: { projectName, count } \| null }`; the cursor fixes the instant of the first page, so later actions never shift a page. `now` (the agent's row of `GET /projects/:projectId/agents?active=true`, at most 10 projects) and `mostOpenSuggestions` are filled on the first page only. `404` for another user's grant. No limit: read-only, own grant only |
| `GET /auth/me/agents/:grantId/waiting?projectId=` | everything the agent has waiting, with versions, for the dialog that declines it → `{ agentName, userName, data: [{ id, kind: "suggestion" \| "pending-action", updatedAt, projectName, … }], total }`; at most 5000 items, and `total` above that means it cannot be declined at once. Without `projectId`: the caller's own agent, in every project where they are an editor or owner. With it: that project's review list, any agent connected there, editor or owner only (`403`). No limit: read-only |
| `POST /auth/me/agents/:grantId/decline-all` | `{ items: [{ id, kind, updatedAt }], projectId? }` (1 to 5000) exactly as listed by `waiting` with the same `projectId` (FR-042a, FR-040) → `{ suggestions, pendingActions }`; `409 ITEMS_CHANGED` with nothing declined when the list is not the current one; `403`, `404` as for the list. Audited. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_GRANT_DECLINE_ALL_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `GET /admin/audit-logs?agentGrantId=` | the existing admin audit log, filtered to one agent: entries on its grant and entries naming it as their origin. Limit: the audit log's own |

## Suggestions, proposals, pending actions

| Route | Notes |
|---|---|
| `POST /projects/:projectId/suggestions` | a human suggestion (FR-047): `{ fileId, anchor: { relPos, quote: { prefix, exact, suffix }, lineHint?, sectionId? }, text, rationale? }` → `201 { id }`; `relPos` is the selection packed as one base64 value and `exact` the complete selected text. Editor or owner only; audited. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_SUGGESTION_CREATE_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `POST /projects/:projectId/suggestions/accept` | `{ items: [{ id, updatedAt }] }` (≤ 200) → collab applies them to the live document whether or not it is open (research D9); a collab call with an unknown outcome marks them outdated, one known to have done nothing leaves them open (`skipped` with the reason `unavailable`); `{ accepted: [{ id, fileId, range, text, replaced }], acceptedFiles: [{ id, fileId, path }], outdated: [{ id, current }], skipped: [{ id, reason }] }`; a suggestion of a new file or of new bytes for one is written as people create and upload files, `acceptedFiles` names the file written (no Undo), and an outdated one has `current: null`. Accepted suggestions are deleted; `range`, `text` and `replaced` stay in the browser for Undo only, for the 20 seconds the notice offers it; `range` is an opaque string. Editor or owner only; `409 git_operation_in_progress` while git holds the project. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_SUGGESTION_ACCEPT_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `POST /projects/:projectId/suggestions/undo-accept` | `{ changes: [{ fileId, range, expected, replacement }] }` (≤ 200) from the accept notice; every `fileId` must be a file of `:projectId`, else `404`. Answers `{ undone, left: [{ index, reason: "changed" | "unknown" }] }`: a change whose text was touched since is left alone (`changed`), and one collab did not confirm is `unknown`. Editor or owner only; audited; `409 git_operation_in_progress` as above. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_SUGGESTION_UNDO_ACCEPT_RATE_LIMIT_MAX` / `_WINDOW`, default 20 per minute; at most 8 MiB |
| `POST /projects/:projectId/suggestions/reject` | `{ items, reason? }` (≤ 200; reason ≤ 1000 characters) → `{ rejected: [id], skipped: [{ id, reason }] }`; rejected suggestions are deleted, the reason reaches the agent. Editor or owner only; audited. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_SUGGESTION_REJECT_RATE_LIMIT_MAX` / `_WINDOW`, default 60 per minute |
| `GET /projects/:projectId/review-queue?agent=&file=&cursor=` | suggestions (open and outdated) and pending actions together, oldest first (FR-082), each with the `grantId` it was made under so the list filters by agent: `{ entries: [{ kind: "suggestion", suggestion } | { kind: "pending-action", pendingAction }], total, nextCursor }`; a pending action names who asked for it (`askedBy`) and says whether the reader may approve it (`mayApprove`) and reject it (`mayReject`); the cursor is a position in time, so deciding an entry does not restart the list; any member; no limit: read-only, paged (≤ 100) |
| `GET /projects/:projectId/review-queue/count` | `{ suggestions, pendingActions, total }` for the review panel and the project header, counted in the database without reading any item; any member. Limit `ASCIIDOCOLLAB_AGENT_BROWSER_REVIEW_QUEUE_COUNT_RATE_LIMIT_MAX` / `_WINDOW`, default 300 per minute |
| `POST /projects/:projectId/pending-actions/:id/approve` | the agent's user or a project owner, else `403`; no body. Authorizes the agent again and checks the request's conditions as it runs → `{ state: "APPLIED" \| "FAILED", failureReason }`; an approval whose process died before the outcome was stored becomes `FAILED` within about two minutes, saying that the change may have been made; `404` for no such action in the project; `409 not_waiting` when it was decided or expired; `409 git_operation_in_progress` with the action still waiting; push also requires recent re-authentication (`401 reauth_required`); 60/min (`pendingActionApprove`) |
| `POST /projects/:projectId/pending-actions/:id/reject` | the agent's user, or any editor or owner of the project (who can decline everything of an agent too), else `403`; the same errors, nothing changes → `{ state: "REJECTED", failureReason: null }`; 60/min (`pendingActionReject`) |
| `GET /projects/:projectId/pending-actions/:id/image` | any member: the staged image a waiting binary replacement or new binary file would write, unchanged, with `X-Content-Type-Options: nosniff`, `Content-Disposition: attachment`, `Cache-Control: no-store` and, for SVG, the sandbox `Content-Security-Policy`; `404` for no such waiting action in the project or one without an image. Each review-queue pending action carries `image: { mediaType, replacedFileId } \| null`; the card shows the replaced file from `GET /projects/:projectId/assets/:fileId` beside it |
| `GET /projects/:projectId/suggestions/:id/image` | any member: the staged image an open binary suggestion (new binary file or new bytes for one) would write, unchanged, with the same headers as the pending-action image; `404` for no such suggestion in the project, one without an image, or staged bytes that expired. Each review-queue suggestion carries `image: { mediaType, replacedFileId } \| null`. No limit: read-only, one image per suggestion already listed |
| `GET /projects/:projectId/files/:fileId/agent-changes` | any member: text agents changed directly in the last 30 days, the latest 500 → `{ changes: [{ id, relPos, agentName, actsFor, appliedAt }] }`; none for a binary file; no limit: read-only and bounded |
| `POST /auth/reauthenticate` | `{ password }` → stamps `reauthAt` on the session; rate-limited like sign-in (the same `max` and window), counted per signed-in person rather than per address, and failures count toward the sign-in lockout (`AuthAttemptTelemetry`); on lockout the session is ended |

The existing review routes gain: `mentions: [{ userId } | { grantId }]` (at most 20) on create and reply;
`assigneeGrantId` on task assignment (instead of `assigneeId`), with `seenUpdatedAt`, the `updatedAt` of the task as
shown, required when an agent newly gets the task (`400` without it) and refused with `409 ITEM_CHANGED` when the task
changed since, so the agent never works from text the person did not read; and in every item, where they apply, `agent` (the agent
that wrote a reply), `assigneeAgent`, `mentions` and `agentRequests: [{ agent: { grantId, agentName, userName },
delivered, reason: NOT_ALLOWED|FROM_AGENT|GRANT_INACTIVE|TEXT_CHANGED|null, askedBy }]`. They keep the review write limit. Every change of a
comment, task or reply is stored only over the version it was made to (retried on a fresh read up to 5 times), so two
members changing one item at once cannot undo each other; one that keeps changing answers `409 ITEM_CHANGED`.
`GET /projects/:projectId/mention-candidates?q=` → `{ data: { members: [{ id, displayName, avatarKey }], agents:
[{ grantId, agentName, userName }] } }`, any member, at most 20 of each, `q` at most 100 characters (FR-093). No limit:
read-only, member-only.

## Notifications

| Route | Notes |
|---|---|
| `GET /auth/me/notifications?unread=&cursor=` | |
| `POST /auth/me/notifications/read` | `{ ids } | { all: true }`; no limit: authenticated, cheap, single-row updates bounded by page size |

## Consent page

See [oauth.md](./oauth.md): `GET /oauth/authorize`, `POST /oauth/authorize/decision`, `GET /device`,
`POST /oauth/device/verify`. The consent page reads what it shows from
`GET /auth/me/agent-consent?requestId=` → `{ data: { kind, agent: { name, state }, account: { displayName, email },
scopes, projects, paths, latestExpiry, audience } }` (validated exactly as the decision will be; `400 invalid_request`
for an unknown, expired or other user's request). Its project picker uses
`GET /auth/me/agent-consent/projects?requestId=&q=&policy=allowing|all&cursor=&limit=` →
`{ data: [{ id, name, role, policyMode, unavailable: null | "project_policy" | "client_not_allowed" }], total, nextCursor }`
(FR-085).

## Instance administration

| Route | Notes |
|---|---|
| `GET` / `PATCH /admin/agents/settings` | `{ mode, clientSelfRegistration, defaults }` (FR-086) |
| `GET /admin/agents/clients?q=&state=&cursor=` | without `state`, removed clients are left out of the items, `total` and paging; `state=REMOVED` returns them |
| `POST /admin/agents/clients` | add by hand `{ name, redirectUris, confidential }` → client id (and secret once), `PENDING` |
| `POST /admin/agents/clients/:id/review` | reads the ID page of a client that has one and stores what it says: `200` the client as listed; `422 { error: { code: 'client_page_refused', message } }` when the page cannot be used, with a general reason; `409` for a client with no ID page or a removed one. Audited. Own rate limit |
| `POST /admin/agents/clients/:id/approve` / `suspend` / `reinstate` / `remove` | `approve`, `reinstate` and `remove` take `{ updatedAt }` as shown (`remove` also `grantCount`); refused with `409` when the client or its live grant count changed; `approve` of a client whose ID page was never read is refused with `409` |

A listed client carries `{ id, clientId, name, state, createdVia, identity: 'verified' | 'claimed', idPageHost: string | null,
redirectUris, reviewedAt: string | null, changedSinceReview: boolean, requestedBy, grantCount, createdAt, updatedAt }`.
`identity` is `verified` for a client with an ID page and `claimed` for every other. `requestedBy` names the person whose
attempt created a request, else `null`. An unreviewed request has its host as its name. Administrators see pending
requests first, with a count on the section.

## Connect an assistant

| Route | Notes |
|---|---|
| `GET /auth/me/agents/connect` | `{ enabled, serverUrl, clients: [{ clientId, name, identity }] }`: whether agents are on for the instance, the MCP address, and every approved client by name. Any signed-in, confirmed user. |
| `GET /auth/me/agent-request?clientId=` | `{ data: { clientId, host: string \| null, name: string \| null, status: 'unknown' \| 'waiting' \| 'suspended' \| 'removed' \| 'approved' } }`. Stores nothing. `host` is the ID page's host; `name` is `null` until an administrator has reviewed the ID page. `400` for an id that is neither known nor an acceptable ID-page address; `403` while agents are off. Own rate limit (`agentRequestStatus`) |
| `POST /auth/me/agent-request` | `{ clientId }` → the same shape. An unknown program is recorded for the administrators and answers `waiting`; a known one answers its status and stays as it is. `429 { error: { code: 'agent_requests_full', message } }` at 5 waiting requests of the person or 100 on the instance. JSON only, origin checked. Audited once. Own rate limit (`agentRequest`, 10 a minute) |

The page at `/agent-request?client_id=` is where `GET /oauth/authorize` leads for a program that is not approved. Only its
button sends the `POST`.

The page at `/dashboard/account/agents/connect` (linked from Connected agents) lists the approved programs with exact, copyable
settings for the ones this version has instructions for, by `clientId`, and the bare address for any other. While agents
are off it says so and that an administrator can turn them on. It never shows a secret.

The consent page's data (`GET /auth/me/agent-consent`) gains
`agent: { …, identity, idPageHost }` and `returnsTo: { kind: 'web' | 'this_computer', address }`.
