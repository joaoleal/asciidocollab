# Contract: Agent Interface `/agent/v1` (apps/api)

**Feature**: `050-llm-agent-api` | The normative description is an OpenAPI 3.1 document generated from the route
schemas and served at `GET /agent/v1/openapi.json` (FR-076). This file lists the routes and the cross-cutting rules
that document must state.

## Cross-cutting rules

- **Internal**: the interface answers only `apps/mcp`, which sends the service secret in `X-Agent-Internal-Secret`; the edge
  has no route to it, and without the secret every path answers as an unknown route ([oauth.md](./oauth.md)).
- **Auth**: `Authorization: Bearer <token>`, a token of audience `AGENT_API` from the exchange. A `sessionId` cookie or
  an `Origin` header → `401` / `403` (research D4). `WWW-Authenticate: Bearer` with `error`. While agents are off on the instance, every request is
  refused with `instance_setting`, whatever the route.
- **Permission**: `AgentAuthorizer` at the start of the use case and again before any write lands (research D5).
  Outside the grant or missing → `404` identical bodies (FR-020). Scope, role and policy are judged before paths, so a
  refusal for one of them reads the same for a hidden file and a missing one.
- **Errors**: `application/problem+json` (RFC 9457) with `type`, `title`, `status`, `detail` and, when relevant,
  `refusal: { reason: "role" | "scope" | "project_policy" | "project_switch" | "client_not_allowed" | "instance_setting" | "grant_state" | "claimed" | "quota" | "limit", detail }` (FR-016; this is the one list: the
  domain's internal `not_in_grant` is always answered as the 404 of a missing resource, and a suspended or removed
  client is `client_not_allowed`) or `conflicts: [{ index, reason, current }]`. `current` is the text now there, wrapped
  as untrusted; giving it back is audited as a read (`agent.read`, operation `conflict`). It is `null` when the place is
  gone, when the grant lacks `files:read`, and once the texts of one answer reach the read limit.
- **Ids in the path**: a project, file, item, session, action or other id in the path that is not a UUID answers
  `400 invalid_request` before the route runs, after authentication; it is never a `404` or a `500`.
- **Untrusted data**: every response carrying document or comment text sets `Agent-Content-Trust: untrusted` and wraps
  text in `{ "untrusted": true, "text": "…" }` objects in JSON bodies (FR-032, FR-092).
- **People**: only `{ displayName, kind: "person" | "agent" }` (FR-033).
- **Versions**: `ETag` on every file read (text: a time-based version that only increases, binary `"sha256:<hex>"`). A text read of some lines (`?lines=`) is tagged `"<version>;lines=<from>-<to>"` with the lines actually sent, so its tag never stands for other lines or the whole file; that tag is no write precondition, and `If-Match` takes only `"<version>"`. `If-None-Match` → `304` only for the tag of exactly what the read would send; a read answered `304` does not count as the agent having seen the file.
  Writes require `If-Match` or a `baseVersion` member → missing `428`, stale `412` with the current version.
- **Retries**: no request keys (research D8). After a lost answer the agent re-reads the file; the version shows
  whether its change landed.
- **Limits**: `RateLimit-Policy`, `RateLimit` on every response, plus `Agent-Quota: edits=<left today>;
  open-suggestions=<left in this project>` and `Agent-Limits: read=<bytes>; batch=<changes>,<bytes>; upload=<bytes>`
  (FR-071); `429` + `Retry-After`; each request counts against its grant's and its client's bucket for the route's family, in both or in neither, so a request the client's bucket refuses spends nothing of the grant's; a request refused for a paused grant, an unapproved client or the instance setting
  counts too; size limits checked before work
  (FR-071) → `413` / `422` with the limit; an edit batch over 100 changes or 256 KiB is refused before any work. A
  grant paused by its quota resumes when the UTC day ends. Quota reached → `403 refusal.reason=quota` and the grant is paused.
  A write refused while another write of the grant is still running gets the same `403` but leaves the grant active,
  since that write may give its count back; the grant is paused by a refusal that finds no write running.
  `edits` counts applied writes (edits, creations, uploads, staged files, deletes, moves, commits): each write is
  counted before it runs, so the limit holds for writes made at once, and the count is given back when it applied
  nothing (`412`, `409`, `400` for overlapping changes, a refusal on the second authorization, git busy, a live side
  that did not answer). A batch whose outcome the live side could not report keeps its count. A failure to record
  the count once the write ran never changes the write's answer: it is logged, and that count stays in flight, kept,
  until the day ends. A write held for
  approval is not counted when it is held; it counts once a person approves it and it applies, without being refused
  or pausing the grant at the limit. A write the instance setting holds for approval is never counted before it runs,
  so at the limit it is held rather than refused; an edit batch held only because it removes too much is counted
  before it runs, since that is known only once the live side has it, and the count is given back. Every write is
  asked about again right before it runs; when approval became required since the first answer, it is held for a
  person (`202` pending) instead of applied, and its count is given back.
- **Access notices**: every response to an authenticated agent carries `Agent-Access: <ISO 8601 time>`, the last change of
  the grant. A value other than the last one seen means that `GET /agent/v1/me` may tell other permissions, projects,
  paths or another end.
- **Change notices**: when the agent has an open edit session, every response except the event stream and a `429`
  carries `Agent-Changes: files=<n>; overlapping=<n>` (files others changed since the agent last saw them, and those of
  them with a change inside a claimed region), and JSON object bodies, problems included, carry `changes: [{ projectId,
  fileId, path, gone, by, at, lines: [from,to], overlapsClaim }]`, at most 100 (FR-063). `by`, `at` and `lines` are `null`
  when the file changed too long ago to tell how: read it again. A file that was deleted or left the agent's paths is
  `gone: true, path: null`. The agent has seen a file once it reads all of it (also as a `304`) or asks for its changes;
  its own writes do not count. The notice is left out when the live side does not answer in time, and never fails the
  response it goes with. No answer has a member `changes` of its own.
- **Paging**: a listing answers `{ items: [...] }`; `Link` (RFC 8288) `rel="next"` with an opaque cursor; `limit` ≤ 200.
- **Audit**: every success and every refusal (research D5, FR-072).

Rate-limit families (config `agent.api.<family>`): `read`, `search`, `write`, `upload`, `events`.

## Projects and files

| Method & path | Scope | Notes |
|---|---|---|
| `GET /agent/v1/projects` | `projects:read` | granted projects visible now: `{ id, name, role, policy, effective: { capabilities[] } }` |
| `GET /agent/v1/projects/{p}` | `projects:read` | |
| `GET /agent/v1/projects/{p}/files` | `files:read` | tree filtered by path patterns; `{ id, path, kind: text|binary, mediaType, size, version }`; a text file's `size` and `version` are `null` (they come with a read, so a listing never reads every document), as is a binary's `version` until its digest is first computed |
| `GET /agent/v1/projects/{p}/files/{f}` | `files:read` | text: body is the source (`text/plain`), `?lines=10-40`, `Agent-Lines: <from>-<to>/<total>`; binary: bytes with stored type, `nosniff`, `attachment` for SVG and for every type the app does not show inline (anything but a picture, sound, film or document text type, compared without parameters), and for SVG `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` (FR-098, FR-099) |
| `GET /agent/v1/projects/{p}/files/{f}/outline` | `files:read` | sections with ids and line ranges |
| `GET /agent/v1/projects/{p}/files/{f}/changes?since=<version>` | `files:read` | `{ from, to, revisions: [{ by, at, lines, text }] }`, without the agent's own changes and without the text that was there before; changes that touch are joined, `lines` are those of the file now and `text` is what they say now. `304` when the file is still at `since`; `410 version_too_old { currentVersion }` → re-read; `400` for a version the file has not reached or a file that is no text; `422 limit` past the read limit (FR-062) |
| `GET /agent/v1/projects/{p}/search?q=` | `files:read` | ≤ 200 results; include resolution and results never cross path patterns (FR-021) |
| `GET /agent/v1/projects/{p}/files/{f}/presence` | `files:read` | `{ people: [{ displayName, kind, line }], agents: [{ displayName, kind, onBehalfOf, activity, claims: [{ lines, until }] }] }`. For this route and `changes`, a missing file and one outside the grant are both `404`; an agent with an open edit session on the file, which knows of it, gets `410 gone` once it is deleted (FR-068) |

## Review

| Method & path | Scope | Notes |
|---|---|---|
| `GET /agent/v1/projects/{p}/review-items?file=&kind=&state=&limit=&cursor=` | `review:read` | `{ items: [{ id, kind, state, file: { id \| null, path } \| null, line, quoted, body, author: { displayName, kind }, own, asksYou, assignee, assignedToYou, change: { op, text } \| null, answersThreadId, createdAt, updatedAt, replies: [{ id, body, author, own, asksYou, createdAt }] }] }`, oldest first, paged with `Link` (a page also ends once its text reaches the read limit); texts wrapped as untrusted, authors as display name and kind (FR-092). `state`: `open`, `resolved` for comments; a task's status; `open`, `outdated` for suggestions. `asksYou` marks a request that reached this agent and still counts, so one missed while no stream was open is still found: it is false once somebody other than the requester rewrote the text, or the requester may no longer ask (neither the grant's user, nor an editor or owner while the grant takes editors' requests). A suggestion of a new file names its path with `id: null`; the agent's own suggestion whose file was deleted is listed `outdated` with `file: null` and keeps its replies. Items on files outside the grant are left out; a `file` outside it answers `404`. Read bucket |
| `GET /agent/v1/projects/{p}/suggestion-decisions?limit=` | `review:read` | `{ items: [{ id, decision: accepted \| rejected, reason, decidedAt }] }`: what people decided about this grant's own suggestions, newest first, read from the audit record because a decided suggestion is deleted. `reason` is wrapped as untrusted, or null (FR-045). An accepted text may have been changed or taken back since. Read bucket |
| `POST /agent/v1/projects/{p}/review-items/{id}/replies` | `review:write` | `{ body, mentions?: [{ displayName, kind: person \| agent }] }` (at most 20; the agent only knows display names, so a name stands for everyone in the project who has it, and one nobody has answers `400`) → `201 { id, createdAt }`; `{id}` is the first item of a thread, else `404`; agent mentions never create requests (FR-095); named people are notified. Write bucket |
| `POST /agent/v1/projects/{p}/proposals` | `review:write` | `{ title, rationale, answersThreadId?, suggestions: [change] }`, where a change has one of four shapes chosen by `op`: a text change `{ op: REPLACE | INSERT | DELETE, fileId, anchor, expected, text?, rationale? }`; a new text file `{ op: CREATE_FILE, path, text, rationale? }` (the path and extension rules of `create_file`, text ≤ 256 KiB); a new binary file `{ op: ADD_BINARY, path, stagedAssetId, rationale? }`; new bytes for a binary file `{ op: REPLACE_BINARY, fileId, stagedAssetId, baseSha256, rationale? }`, where `baseSha256` is the digest of the bytes the agent replaces. Every path, new or existing, must be inside the grant, and a staged asset must be one this grant staged in this project and is used once per proposal, else `404`; a new path that is taken answers `409 file_conflict`, a `baseSha256` that is no longer the file's `412 version_too_old` with `currentVersion`, and a new file's missing folder `404`. Accepting re-checks the target (path still free, or the file's bytes still those of `baseSha256`) and the staged bytes through the upload checks people's uploads pass; bytes changed since, or a staged asset expired (24 hours), make the suggestion outdated and nothing is written. Whole-file changes answer `line: null` and an empty `expected`. Text changes: anchors checked first, nothing stored on mismatch (`409 edit_conflict`, `conflicts: [{ index, reason: "changed", current }]`, `current` as under Errors, FR-037); split per region (FR-038b). `201 { proposalId, suggestions: [{ id, op, line, expected, updatedAt }] }`. `op` is `REPLACE`, `INSERT` or `DELETE`; an `INSERT` anchors on existing text, repeats it in `expected`, and puts `text` right behind it. A `lines` anchor ends before the line break of its last line; the n-th occurrence counts occurrences that do not overlap. Changes of one file that overlap answer `400`. More suggestions than a proposal or the project may hold → `403` with reason `quota`, and the grant is paused. Binary changes come with staged assets (FR-101) |
| `POST /agent/v1/projects/{p}/suggestions/{id}/replace` | `review:write` | replaces an outdated suggestion of the grant (FR-046) with one text change in the shape above (a whole-file change is proposed anew): `201 { suggestions }`; `409 state_conflict` when it is not outdated; `404` for any other suggestion |
| `POST /agent/v1/projects/{p}/suggestions/withdraw` | `review:write` | `{ ids[] }` (≤ 200) own open and outdated suggestions only: `200 { withdrawn: [id], skipped: [id] }` |
| — | — | no accept or reject route exists for agents (FR-044) |

## Direct edits

`POST /agent/v1/projects/{p}/files/{f}/edits` — `files:write`, policy `ALLOWED` with direct edits on, git repository
connected.

```json
{ "baseVersion": 1797800000412, "mode": "atomic",
  "edits": [{ "anchor": { "lines": [12, 18] } | { "section": "_installation" } | { "occurrence": { "text": "…", "n": 2 } },
              "expected": "…", "replacement": "…" }] }
```

- `mode` is `atomic` unless the request says `partial`. The version may be sent as `If-Match` instead of `baseVersion`.
- `200 { version, applied: [i…], conflicts? }`; `conflicts` only in `partial` mode, when some changes did not fit. A
  change whose text is already as wanted is in `applied`, leaves no mark and is not counted as a change.
- `409 edit_conflict { conflicts: [{ index, reason: "changed" | "claimed", current, holder?, until? }] }`, with `holder:
  { displayName, kind: "agent", onBehalfOf }` and `until` for a claimed one (FR-053, FR-065), when nothing was made:
  one change does not fit in `atomic` mode, or none does in `partial` mode.
- `202 { pendingActionId, conflicts? }` when over the deletion threshold or the instance requires approval (FR-056,
  FR-028). In `partial` mode the changes that fit wait together and the others are listed. Each waiting change keeps an
  anchor that follows its text, so approval does not depend on how long the live side remembers. An approved batch goes
  in even where another agent has claimed the region, because a person decided. `422` with
  `refusal.reason: "limit"` and nothing kept when 100 of the grant's requests wait already, or this one would take their
  stored texts past 8 MiB together (one request is always kept).
- `409 git_operation_in_progress` while git holds the project, as the existing routes answer (FR-057). The grant check
  runs first, so an agent outside the grant gets `404` and never learns of git activity.
- `428 base_version_required` without a version; `412 version_too_old { currentVersion }` when the version is older than
  what the live side still knows. `413` with `refusal.reason: "limit"` for more changes or text than `Agent-Limits: batch=`
  allows (the bytes are those of the texts, not of the JSON; the JSON itself may take 3 MiB). `400` when two changes reach
  into the same text, and for a text cut inside a character.
- `503 collaboration_unavailable` or `deadline_exceeded`: nothing changed. `504 outcome_unknown`: the answer was lost and
  the edit may have landed; read the file again (FR-055).
- Rate limit: the `write` family. Every batch handed to the live side counts against `edits` of the day, also one that
  conflicts or waits for approval; one refused before that does not.

## Files: create, upload, delete, move

| Method & path | Scope | Notes |
|---|---|---|
| `POST /agent/v1/projects/{p}/files` | `files:create` | text file `{ path, content }`, `path` inside the grant's paths; `201` or `202` (approval-required instance) |
| `POST /agent/v1/projects/{p}/uploads` | `files:create` | raw body, `Content-Type`, `?path=` inside the grant's paths; through `UploadAsset` with content sniffing; an SVG outside the safe subset → `415` with the reason, never modified (FR-099); a path that becomes a text document takes only `text/plain`, `text/asciidoc`, `text/csv` or `text/markdown` (any other declared type, `text/xml` included, → `415`), and every writer's document is stored as one of those four, anything else as `text/plain`; limit = instance upload size, checked from `Content-Length` before reading; `415` mismatch, `413` size |
| `PUT /agent/v1/projects/{p}/files/{f}/content` | `files:write` + `files:delete` | binary replace, `If-Match` required; `200` / `202` / `403 project_switch` per delete-and-move choice (FR-100); the bytes go in only while the file still has the `If-Match` digest, so of two concurrent replaces one lands and the other gets `412` with the version that did, and none of its bytes |
| `POST /agent/v1/projects/{p}/staged-assets` | `review:write` | stage a binary for a suggestion (FR-101) |
| `DELETE /agent/v1/projects/{p}/files/{f}` | `files:delete` | `204` / `202 { pendingActionId }` / `403` per choice (FR-059, FR-059a) |
| `POST /agent/v1/projects/{p}/files/{f}/move` | `files:delete` | `{ newPath }`, same outcomes; source and `newPath` must both be inside the grant's paths (FR-059a), else `404` as for any path outside the grant. Runs a person's own move, so references to the file are rewritten as for a person, with every render option the project sets deciding the conditional regions |
| `GET /agent/v1/projects/{p}/pending-actions/{id}` | any | `{ id, kind, state, failureReason, createdAt, expiresAt }` of an own pending action; another agent's, and one that touches a file outside the grant's paths, is `404`. Rate limit: the `read` family |

## Git

| Method & path | Scope | Notes |
|---|---|---|
| `GET /agent/v1/projects/{p}/git/status`, `/git/log`, `/git/diff` | `git:read` | the status answers `{ branch, syncStatus, files: [{ path, previousPath, changeType, state }] }`; the diff keeps only the files whose every path (before and after a rename or copy) lies inside the grant's paths, read as git names them: quoted names are unquoted and the tab git ends a name with a space with is dropped; a file whose path cannot be read is left out |
| `POST /agent/v1/projects/{p}/git/commits` | `git:commit` | `{ message, files[] }`; existing commit use case; switch "git commits" must be on. A named file whose pending change is a rename commits the deletion of the path it came from too, so that path must be inside the grant as well, else `404` as for any path outside it; checked again when an approved commit runs |
| `POST /agent/v1/projects/{p}/git/push-requests` | `git:commit` | always `202 { pendingActionId }`; approval needs re-authentication; never force (FR-060). The request records the checked-out branch and the outgoing commits it lists; the push sends exactly those or nothing: approving fails (nothing queued) when the branch or the outgoing commits differ, and the git worker checks both again while it holds the project, failing the queued push with `PUSH_CHANGED_SINCE_APPROVAL` |

## Sessions and events

| Method & path | Scope | Notes |
|---|---|---|
| `POST /agent/v1/projects/{p}/edit-sessions` | `files:read` | `{ files[], regions?: [{ fileId, lines | section }], activity: READING | EDITING | PROPOSING | WAITING_APPROVAL }` → `201 { id, expiresAt, files: [{ fileId, version }] }` (changes after `version` are reported) or `409` with `refusal.reason: "claimed"` and `{ index, holder, until }` of the first region another agent holds, nothing claimed (FR-065). Naming regions needs `files:write` or `review:write` as well, and a project and role that let the agent edit or suggest: otherwise `403` with the reason. At most 10 text files and 20 regions (`400`), 5 open sessions per grant (`422 limit`). `expiresAt` is 10 minutes after the agent's last request and every request renews it |
| `PATCH /agent/v1/projects/{p}/edit-sessions/{id}` | `files:read` | `{ regions?, activity? }` → `200 { id, activity, expiresAt }`; `regions` replaces those the session has, all or none; `403` and `409` as above, and then the session is as it was. When the grant is narrowed so that it may neither edit nor suggest, its regions are given up at its next request |
| `DELETE /agent/v1/projects/{p}/edit-sessions/{id}` | `files:read` | `204`; releases claims |
| `GET /agent/v1/projects/{p}/events` | `projects:read` | SSE: `file-changed`, `review-changed`, `proposal-changed`, `pending-action-changed`, `request` (FR-094), `access-revoked` (then close, FR-010a; also when the token the stream was opened with, or the token it was exchanged from, is revoked: a token gone before its expiry); closed after 2 hours at most (FR-067), the client reconnects; per-grant stream cap; every re-check (periodic, or at once on a policy change or a change of the grant's access) holds the events published from its start until a re-check confirms access, then delivers them in order; a re-check that cannot be read keeps them held and is tried again at the next interval, and the third failure in a row closes the stream, as does a 1001st held event (the agent reconnects); at most one re-check runs and one more waits |
| `GET /agent/v1/me` | — | grant: scopes, projects, expiry, quotas and today's usage |
