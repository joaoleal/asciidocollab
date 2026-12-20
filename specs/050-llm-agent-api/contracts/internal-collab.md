# Contract: Internal Collab Endpoints (apps/collab)

**Feature**: `050-llm-agent-api` | Added to `apps/collab/src/internal-edit-server.ts`; same shared secret and optional
mTLS as the existing endpoints; called only by `apps/api` through new methods on `HttpCollaborativeContentEditor`
behind new domain ports. Body caps as today (4 MiB). The API checks the git write lock (`writeProjectFiles`) before
every write call, as for existing callers.

Versions are `"<epoch>.<seq>"` from the revision journal (research D6).

## `POST /internal/collab/read-versioned`

`{ projectId, yjsStateId }` → `{ content: string | null, version }`. Closes the open revision first, so the version
covers the content returned.

## `POST /internal/collab/changes-since`

`{ projectId, yjsStateId, since, excludeGrantId? }` →
`{ version, revisions: [{ seq, by: { kind: "user" | "agent", userId, grantId? }, at, edits: [{ from, to, insert }] }] }`
or `{ tooOld: true, version }`.

## `POST /internal/collab/apply-anchored-edits`

```json
{ "projectId": "…", "yjsStateId": "…", "baseVersion": "k3v9.412", "mode": "atomic", "dryRun": false,
  "attribution": { "userId": "…", "grantId": "…", "agentName": "…" },
  "edits": [{ "anchor": { "lines": [12, 18] }, "expected": "…", "replacement": "…" }] }
```

Inside one `connection.transact`: resolve anchors at `baseVersion`, carry them over later revisions, compare
`expected`, apply right to left (research D7). Response:
`{ version, outcomes: [{ index, status: "applied" | "changed", current?, range? }], removedChars, documentChars }`.
`baseVersion` too old → each edit is located by its `expected` text (once in the current text, or once in its
section) and the response carries `rebased: "by-expected-text"`; an edit found zero or several times is a `changed`
outcome with the current text. `dryRun` applies nothing (used for the deletion threshold). The
applied revision is journaled with the attribution, and the applied ranges are returned as relative position pairs
for change markers (research D12).

## `POST /internal/collab/agent-presence`

`{ projectId, sessionId, upsert?: { yjsStateId?, fileNodeId?, agentName, onBehalfOf, activity, claims: [{ yjsStateId, from, to }] }, remove?: true }`
→ `{ ok: true }`. Publishes or removes the synthetic awareness entry in `presence/<projectId>` and in the document room
(research D11). Entries also expire in collab 5 minutes after the last upsert, so a lost `remove` cannot leave a ghost.
