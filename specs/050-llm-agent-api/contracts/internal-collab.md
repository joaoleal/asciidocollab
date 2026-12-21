# Contract: Internal Collab Endpoints (apps/collab)

**Feature**: `050-llm-agent-api` | Added to `apps/collab/src/internal-edit-server.ts`; same shared secret and optional
mTLS as the existing endpoints; called only by `apps/api` through the existing `HttpCollaborativeContentEditor`, which also implements the
`CollaborativeDocumentService` port (research D23). Each endpoint only translates to a domain use case. Body caps as today (4 MiB). Every write call runs inside the domain
`GitWriteGuard.during`, which holds the git write announcement for the whole call. Every write request carries
`deadline` (epoch ms); work still queued or not yet applied when it passes is dropped and answered
`{ deadlineExceeded: true }`, nothing applied.

Versions are time-based numbers that only increase (research D6).

## `POST /internal/collab/read-versioned`

`{ projectId, yjsStateId }` → `{ content: string | null, version }`. Closes the open revision first, so the version
covers the content returned.

## `POST /internal/collab/changes-since`

`{ projectId, yjsStateId, since, excludeGrantId? }` →
`{ version, revisions: [{ seq, by: { kind: "user" | "agent", userId, grantId? }, at, edits: [{ from, to, insert }] }] }`
or `{ tooOld: true, version }`.

## `POST /internal/collab/apply-anchored-edits`

```json
{ "projectId": "…", "yjsStateId": "…", "baseVersion": 1797800000412, "mode": "atomic", "deletionThreshold": { "percent": 20, "chars": 2000 },
  "attribution": { "userId": "…", "grantId": "…", "agentName": "…" },
  "edits": [{ "anchor": { "lines": [12, 18] }, "expected": "…", "replacement": "…" }] }
```

Inside `exclusive`: read the journal and claims, resolve anchors at `baseVersion` and carry them over later
revisions; then in one `transact`, compare `expected` and apply right to left (research D7, D23). Response:
`{ version, outcomes: [{ index, status: "applied" | "changed" | "claimed", current?, heldBy?, range? }], removedChars, documentChars }`.
`baseVersion` too old → `{ tooOld: true, version }`, nothing applied. A `deletionThreshold` in the request makes the answer
`{ overThreshold: true, removedChars, documentChars }` with nothing applied (research D7). The
applied revision is journaled with the attribution, and the applied ranges are returned as relative position pairs
for change markers (research D12).

## `POST /internal/collab/apply-suggestions`

```json
{ "projectId": "…", "yjsStateId": "…", "attribution": { "userId": "…" },
  "items": [{ "id": "…", "anchor": { "relPos": ["<base64>", "<base64>"] }, "expected": "…", "replacement": "…" }] }
```

Applies accepted suggestions to the live document, loading it when no one has it open (research D9). Each anchor is a
relative-position pair resolved in the live document; the expected-text check is the shared rule from
`packages/domain` (D7). Matching items are applied in one transaction attributed to the accepting user; a suggestion is
never partly applied. Response: `{ version, outcomes: [{ id, status: "applied" | "changed", current?, range?,
replaced? }] }`, where `range` (relative positions) and `replaced` (the old text) let the accept notice offer Undo.
Undo uses the `undo` item shape, which has no suggestion id (the suggestions are deleted):
`{ "undo": { "anchor": { "relPos": […] }, "expected": "<accepted text>", "replacement": "<replaced>" } }`. The API
has already checked that the document belongs to the project.

## `POST /internal/collab/agent-presence`

`{ projectId, sessionId?, touch?: { grantId, fileNodeId? }, upsert?: { yjsStateId?, fileNodeId?, agentName, onBehalfOf, activity, claims: [{ yjsStateId, from, to }] }, remove?: true }`
→ `{ ok: true, refused: [{ yjsStateId, from, to, heldBy: { agentName, onBehalfOf } }] }`. Publishes or removes the
synthetic awareness entry in `presence/<projectId>` and in the document room, and takes, refreshes or releases the
session's region claims, which collab holds in memory (research D11): a claim overlapping another grant's live claim
is refused and listed in `refused`. `apply-anchored-edits` refuses another grant's edit inside a live claim with
status `claimed`. Entries also expire in collab 10 minutes after the last upsert, so a lost `remove` cannot leave a ghost.
A session-less call carries only `touch` (a plain request by a grant that was authorized for the project): it records
the activity for `agent-activity` and publishes nothing. `fileNodeId` is absent when the request names no file (project
details, a file listing, a search, opening an event stream): the agent then counts as active with no file, and no
document's journal is kept for it. Refused and not-found requests are never reported. It is a thin call into the `RecordAgentFileActivity` live use case (delivery
phase 1). `upsert` and `remove` are thin calls into the `UpdateAgentPresence` live use case (delivery phase 3); a
claim leaves the entry's `claimedRanges` as soon as it lapses, so presence never shows an expired claim.

## `POST /internal/collab/agent-activity`

`{ projectId }` → `{ agents: [{ grantId, fileNodeIds, lastActivityAt }] }` (`lastActivityAt` an ISO time; `fileNodeIds`
empty for an agent whose requests named no file). The agents
with a request in the last 10 minutes, read from `AgentFileActivityStore` by the `ListActiveAgents` live use case.
Collab records no names: the API joins the agent's and the member's names from its own grant records, which also
drops a grant revoked or disconnected since. Read-only; no `deadline`.

## `POST /internal/collab/presence-read`

`{ projectId, fileNodeId }` → `{ entries: [{ agentName, onBehalfOf, activity, claims: [{ from, to }] }] }`. The live
agent presence on one file, read from `AgentPresencePublisher` (delivery phase 3, with edit sessions). Read-only; no
`deadline`.
