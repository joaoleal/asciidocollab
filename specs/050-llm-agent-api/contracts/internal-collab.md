# Contract: Internal Collab Endpoints (apps/collab)

**Feature**: `050-llm-agent-api` | Added to `apps/collab/src/internal-edit-server.ts`; same shared secret and optional
mTLS as the existing endpoints; called only by `apps/api` through the existing `HttpCollaborativeContentEditor`, which also implements the
`CollaborativeDocumentService` port (research D23). Each endpoint only translates to a domain use case. Body caps as today (4 MiB). Every write call runs inside the domain
`GitWriteGuard.during`, which holds the git write announcement for the whole call. Every write request carries
`deadline` (epoch ms); work still queued or not yet applied when it passes is dropped and answered
`{ deadlineExceeded: true }`, nothing applied.

Versions are time-based numbers that only increase (research D6).

**A file saved while its room is closed.** A document's saved live state remembers the SHA-256 of the bytes it last
took from its file or wrote to it, and of the text those bytes hold. A read of a dormant document whose file holds
other bytes (any file-store write that did not go through collab) does not answer the saved state: it loads the room,
and the load takes the file's text in as a change nobody made, which drops the journal, so an agent holding an older
version is told to re-read. `read-content` answers `null` for such a document, so the API serves the file. A
write-back that finds its file changed takes the file in first and then writes both. Taking a file in never drops
either side: when the text both started from is known (the room is in memory, or its text still has the remembered
text digest), the file's change is carried over onto the document's edits (`carryOver`); when it is lost, the lines
of both are kept and an error is logged with the room name, for a person to tidy up. Writes that waited for git, and
loads while git is at work, are left to git's landing (`apply-full-content`), which adopts the file it wrote.

**A person's save.** `PUT …/content` does not write the file of a text document itself: it sends the text through
`apply-full-content` with `saved: true` (no `base`), and collab puts it into the document and writes the file with
exactly those bytes, in order with the room's own write-backs, before it answers; while git is at work the file waits
as any write does. The API offers the save 3 times. A try collab refused (no connection, a 4xx or a 503) wrote
nothing; a try whose answer was lost (a timeout, a broken connection, another 5xx) may have landed, and offering the
same text again confirms it. Once a try is confirmed the save counts: its content version moves and it is audited.
When every try was refused, the save answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 1` and nothing is written,
since a room may be live that never took it. When some try was lost and none confirmed, it answers 503
`SAVE_OUTCOME_UNKNOWN` with `Retry-After: 1`, never claiming nothing was saved; the editor keeps its draft and sends
the same text again. A save whose text was taken (by collab, or written to the file directly) but whose new
content id could not be stored answers the same `SAVE_OUTCOME_UNKNOWN`, never a `500`. The editor counts every
server error but `SERVICE_UNAVAILABLE` (nothing written) as a save that may have landed, a gateway's included.
The editor sends its saves one at a time, in order: each waits for the one before and names the version that
one answered, so its own saves never race. A save under way, or one whose answer was lost, is unconfirmed: it
may have moved the text from the version the next save would name, so the editor sends it again first, against
the same version; the server confirms it if it was made, and the newer text then goes against the version it
answers. Refused as `TEXT_CHANGED`, someone else changed the text, and the newer text waits as a draft.
A save can name the version of the text it was made against: the API serves a text document's `GET …/content` with
`Text-Version: sha256:<hex>` (of the text with every line break `\n`), takes it back as `If-Text-Version` on the `PUT`
and sends it as `baseVersion` with the save. Collab compares it with the live text inside the transaction that would
apply the save: when the live text is at another version and does not already hold the save (a retried save that
landed is confirmed), nothing is changed or written and it answers `200 { changed: true, version }`. The API does not
offer such a save again and answers `409 { error: { code: "TEXT_CHANGED", message, currentVersion } }` with the
current `Text-Version`, so an agent's edit made since the editor loaded the text is never replaced unseen. When an
earlier try's answer was lost, that try may be in the moved-on text, so the save answers `SAVE_OUTCOME_UNKNOWN`
instead, never that nothing was saved. A
successful save answers the saved text's `Text-Version`, which the next save is made against. A save that names no
version replaces whatever the document holds, as before; the web editors always name one. Where the file is written
directly (no collaboration server, or bytes that are not text), the same check runs against the stored file, and
the write is conditional: the document row is matched on the content id read with the file and held while the new
bytes are staged and renamed into place, then committed with a new content id, as a binary replacement is matched
on its digest. Of two saves made against the same version, from one API process or several, exactly one lands; the
other waits for the row, finds the content id changed and is refused with the version the first wrote; when the
first wrote this very text, the second is answered as saved with the content id stored (the ETag a later `HEAD`
sees) and, having written nothing, is not recorded as a save.
The `keepalive` saves an editor sends as it closes or the page unloads name the version too. Cross-origin (the dev
and e2e stacks; production serves web and API on one origin) a `PUT` is preflighted with or without the header, as
`PUT` is not a CORS-safelisted method, so the header costs no extra request; moving the version into the query would
not avoid the preflight. Chromium 151 was seen delivering such a preflighted `keepalive` `PUT` while the page
navigated away; an engine that drops it loses nothing, because the editor writes the text as a localStorage draft
before sending and lets it go only on a successful answer, which a refused (`TEXT_CHANGED`) or dropped save never
gives. These saves take their turn too: idle, the editor sends one at once; behind a save still under way it
waits, and dies with the page, never overtaking it. As the page is usually gone before an answer, a draft can
outlive a save that landed, so a draft never replaces anything by itself: it is kept with what its text builds
on (the version, and the earlier unconfirmed text, if any), a draft holding the text the file opens with is let go
unoffered, and a restored draft is saved as it would have been: the earlier text is confirmed first, then the
draft goes against the version that answers. The person's own earlier save is never a conflict, and an agent's
edit made since is refused as `TEXT_CHANGED` instead of replaced.
Bytes that are not text are written to the file directly.

## `POST /internal/collab/read-versioned`

`{ projectId, yjsStateId }` → `{ content: string | null, version }`. Closes the open revision first, so the version
covers the content returned.

## `POST /internal/collab/changes-since`

`{ projectId, yjsStateId, since, excludeGrantId? }` →
`{ version, changes: [{ by: { kind: "user" | "agent", userId, grantId? }, at, lines: [from, to], text, overlapsClaim }] }`
or `{ tooOld: true, version, overlapsClaim }`. One entry per author and place, joined over all their revisions, with
`at` the last one's ISO time. `lines` count in the current text and `text` is what those lines say now. The text that
was removed is journaled for collab's own use and never leaves it. More than 1000 places, or more than
200,000 steps to find them (each revision takes one per place found so far and one per edit of its own), answer
`tooOld`; typing that never pauses long enough to read answers `503`. `overlapsClaim` is always false here; see `session-changes`.

## `POST /internal/collab/session-changes`

`{ sessions: [{ projectId, sessionId, presence: { grantId, files: [{ yjsStateId, fileNodeId }], agentName, onBehalfOf, activity }, mayClaim, seen: [{ yjsStateId, version }] }], deadline }`
→ `{ documents: [{ sessionId, yjsStateId, …as changes-since, with text null }] }`. The one call the API makes after an
agent's request, whatever the number of its sessions (at most 5, of at most 10 files each): it renews each session's
entry and claims, and tells what others changed in each document since the version the agent last saw, with
`overlapsClaim` for the lines of that session's own claims. With `mayClaim: false` (the grant may no longer edit or
suggest in that project) the session's claims are released instead of renewed. A document several sessions saw at the same version is read once,
and no further document is read once the deadline passed: the answer is then `deadlineExceeded`.

## `POST /internal/collab/apply-anchored-edits`

```json
{ "projectId": "…", "yjsStateId": "…", "baseVersion": 1797800000412, "mode": "atomic", "approved": false, "deletionThreshold": { "percent": 20, "chars": 2000 },
  "attribution": { "userId": "…", "grantId": "…", "agentName": "…" },
  "edits": [{ "anchor": { "lines": [12, 18] }, "expected": "…", "replacement": "…" }] }
```

Inside `exclusive`: read the journal and claims, resolve anchors at `baseVersion` and carry them over later
revisions; then in one `transact`, compare `expected` and apply right to left (research D7, D23). Response:
`{ version, outcomes: [{ index, status: "applied" | "changed" | "claimed", current?, heldBy?: { agentName, onBehalfOf, until }, range?: string | null }], removedChars, documentChars }`.
`baseVersion` too old → `{ tooOld: true, version }`, nothing applied. A batch that removes more than the
`deletionThreshold`, or any batch sent with `hold: true` (a person must approve it), is held: nothing is applied and the
answer is `{ overThreshold, held: [{ index, relPos, line }], refused: [outcome…], removedChars, documentChars }` (research D7).
Each `relPos` follows the text the change expects, so an approval up to 24 hours later sends the changes with
`"anchor": { "relPos": "…" }` and no `baseVersion`: it needs no journal and works after a restart; `expected` is compared as always. `removedChars` counts the
characters of the document that disappear, however much is added; lines that only move are not counted. Two changes that
reach into the same text → `{ overlapping: [i, j] }`, nothing applied. In `atomic` mode with a change that cannot land,
only the changes that failed are listed. `503` when people typed during every attempt to find the places. The
applied revision is journaled with the attribution, and the applied ranges are returned as relative position pairs
for change markers (research D12): the text put in, a point where text was only removed, and `null` for a change whose
text was already as wanted, which touches nothing. With `approved: true` a person decided on the batch, so other agents'
claims do not refuse it.

## `POST /internal/collab/anchor-places`

```json
{ "projectId": "…", "yjsStateId": "…", "baseVersion": 1797800000412, "places": [{ "from": 120, "to": 168, "expected": "…" }] }
```

Turns the places a proposal changes into anchors that follow the text, before the suggestions are stored. `from` and
`to` count characters at `baseVersion` and are carried over later changes; the text there must still equal `expected`.
More than 1000 `places` → `400`; the client splits a longer list into several requests.
Response: `{ places: [{ status: "anchored", relPos: "<base64>" } | { status: "changed", current: string | null }] }`, in
request order, or `{ tooOld: true, version }`. Read-only: no `deadline`, no attribution. `503` when the document cannot
be read.

## `POST /internal/collab/apply-suggestions`

```json
{ "projectId": "…", "yjsStateId": "…", "deadline": 1797800030000, "attribution": { "userId": "…" },
  "items": [{ "id": "…", "anchor": { "relPos": "<base64>" }, "expected": "…", "replacement": "…" }] }
```

Applies accepted suggestions to the live document, loading it when no one has it open (research D9). `relPos` is both
ends of the place packed into one opaque value, resolved in the live document; the expected-text check is the shared
rule from `packages/domain` (D7). Matching items are applied in one transaction attributed to the accepting user; a
suggestion is never partly applied. Response: `{ version, outcomes: [{ id, status: "applied", range, replaced } |
{ id, status: "changed", current }] }`, where `range` (packed like `relPos`) and `replaced` (the old text) let the
accept notice offer Undo. Undo uses the `undo` item shape, which has no suggestion id (the suggestions are deleted):
`{ "undo": { "anchor": { "relPos": "<range>" }, "expected": "<accepted text>", "replacement": "<replaced>" } }`; its
outcomes come in request order without an id. One request holds either accepts or undos: a mix answers `400`, and so do more than 200 `items`, the most one decision names. The API
has already checked that the document belongs to the project. An accept whose text would not fit the 4 MiB body cap
reaches a document in several calls of at most 1.5 MB of text each.

## `POST /internal/collab/agent-presence`

`{ projectId, sessionId?, touch?: { grantId, fileNodeId? }, upsert?: { grantId, files: [{ yjsStateId, fileNodeId }], agentName, onBehalfOf, activity, claims?: [{ yjsStateId, baseVersion, from, to }] }, remove?: true, deadline }`
→ `{ ok: true, refused: [{ yjsStateId, baseVersion, from, to, heldBy: { agentName, onBehalfOf, until } }] }`. Publishes
or removes the synthetic awareness entry in `presence/<projectId>` and in the rooms of the session's documents, and
takes, refreshes or releases the session's region claims, which collab holds in memory (research D11). A claim counts
characters at `baseVersion` and is carried over later changes; a version the journal no longer covers answers `503`.
Claims are taken all or none, in place of those the session had: when one overlaps another grant's live claim, all that
do are listed in `refused` and the session stays as it was. Without `claims` the session keeps and renews those it has.
At most 10 `files` and 20 `claims`. `apply-anchored-edits` refuses another grant's edit inside a live claim with
status `claimed` and the same `heldBy`. Entries also expire in collab 10 minutes after the last request, so a lost
`remove` cannot leave a ghost. `upsert` and `remove` are thin calls into the `UpdateAgentPresence` live use case; its
expiry runs on the timer that releases idle journals (every 10 seconds), which also takes a lapsed claim out of the
entry's `claimedRanges`.

The awareness state is `{ sessionId, user: { kind: "agent", agentName, onBehalfOf, color }, activity, openFileNodeId, claimedRanges: [{ yjsStateId, relPos }], agentCursor: { yjsStateId, relPos } | null }`
(`AgentAwarenessState` in `packages/shared`). Collab drops every awareness entry a client sends that is of the agent
kind or speaks for a session's client id.

A session-less call carries only `touch` (a plain request by a grant that was authorized for the project): it records
the activity for `agent-activity` and publishes nothing. `fileNodeId` is absent when the request names no file (project
details, a file listing, a search, opening an event stream): the agent then counts as active with no file, and no
document's journal is kept for it. Refused and not-found requests are never reported. It is a thin call into the
`RecordAgentFileActivity` live use case (delivery phase 1).

## `POST /internal/collab/agent-activity`

`{ projectId }` → `{ agents: [{ grantId, fileNodeIds, lastActivityAt }] }` (`lastActivityAt` an ISO time; `fileNodeIds`
empty for an agent whose requests named no file). The agents
with a request in the last 10 minutes, read from `AgentFileActivityStore` by the `ListActiveAgents` live use case.
Collab records no names: the API joins the agent's and the member's names from its own grant records, which also
drops a grant revoked or disconnected since. Read-only; no `deadline`.

## `POST /internal/collab/presence-read`

`{ projectId, fileNodeId }` → `{ agents: [{ agentName, onBehalfOf, activity, claims: [{ lines: [from, to], until }] }], people: [{ userId, line: number | null }] }`.
Who is in one file: the agents from `AgentPresencePublisher`, and the people with the document open, identified by
their signed-in connection and never by what the browser says of itself. The API joins the people's display names.
Read-only; no `deadline`.
