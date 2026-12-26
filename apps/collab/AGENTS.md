# Collaboration server (`apps/collab`)

Loaded when an agent reads files under `apps/collab/`. The web side of the editor (collab vs legacy
mode) is in `apps/web/AGENTS.md`.

**Collaboration (Hocuspocus 4):** `apps/collab` runs Hocuspocus v4 as a standalone native-ESM process. There are two
room types, distinguished by name (the convention lives in `@asciidocollab/shared`: `presenceRoomName`/
`isPresenceRoom`):

- **Document rooms** — name `<projectId>/<yjsStateId>`. On WS connect the auth-hook calls
  `GET /internal/collab/auth/document` on the Fastify API to verify ≥`viewer` access and resolve the connection role (
  `editor`/`observer`, via `connectionConfig.readOnly`). Yjs state is persisted to the filesystem as `.yjs` binary
  files (`apps/collab/src/extensions/persistence.ts`, plain `import * as Y from 'yjs'`).
- **Presence rooms** — name `presence/<projectId>`. Authorized via `GET /internal/collab/auth/presence` (project
  membership only). These carry awareness only: no document session, no persistence, exempt from the per-document
  connection caps, and forced read-only at the WS layer so no content can be written.

Besides the collab→API auth calls above, the API→collab direction has one internal endpoint: *
*`POST /internal/collab/apply-edits`** (`apps/collab/src/internal-edit-server.ts`, a small loopback HTTP server separate
from the WS port). The API calls it (via infra `HttpCollaborativeContentEditor`) so a file rename/move can rewrite
cross-file references inside *live* documents through the Yjs source of truth (
`hocuspocus.openDirectConnection().transact()`), instead of writing the file store under an open room and being
clobbered on write-back. The edits are places in one exact text, named by its `baseVersion`: a document that moved on
is left alone and answers with its present text, which the domain scans again (`rewrite-file.ts`). After a few rounds
the edits bring that text along (`baseText`) and are moved by what was typed since. Never change a document by
searching it for a text: the same characters may stand in a code sample. Default is loopback HTTP; harden with
`ASCIIDOCOLLAB_COLLAB_INTERNAL_EDIT_SECRET` and/or mTLS (
`*_INTERNAL_EDIT_TLS_*` on collab, `*_EDIT_TLS_*` on the API) when collab runs off-host. `apps/collab` is native ESM, so
its Jest specs cannot use `jest.mock`/`require` — use `jest.unstable_mockModule` + dynamic `import` (the `jest` global
is provided by `apps/collab/tests/jest-setup.ts`); collab unit tests run in Job 2 (`scripts/ci/unit.sh`).

**Agents' live side:** versions and the revision journal are domain rules (`packages/domain/src/use-cases/live/`)
behind ports; collab only translates. `extensions/revision-recorder.ts` journals every change of a loaded room with
its author, read off the transaction origin: a WebSocket connection's `userId`, or the attribution a
`YjsLiveDocumentGateway` write carries in its direct connection's context. A change with no author (a reference
rewrite, a git landing) drops the document's journal, so agents re-read instead of carrying edits over a change the
journal does not hold; give a new server-side writer an attribution if agents should keep their versions across it.
A gateway read of a dormant room decodes its saved state without loading the room. Agent endpoints serve the
`\n`-only `Y.Text`, never the file's line endings, because versions and edits are in its coordinates.

**Sessions and git:** while git holds the write lock a connection is refused with the shared reason
`git_operation_in_progress`; the web shows the saved text read-only and asks again by itself. Plain-text write-backs
wait until git is done, the Yjs state is still saved. Every such write is announced (`ProjectContentWrites`) before
the lock is looked up, because git waits for announced writes.

**A file saved while its room is closed:** the file is the document's text while its room is closed. The document's
`file` map keeps the SHA-256 of the bytes it last took from or wrote to its file, and of their `\n` text
(`src/file-digest.ts`). A load whose file holds other bytes takes the file in, in `afterLoadDocument`, as a change
nobody made (the revision recorder runs first, `priority` 1000, so the journal drops); a gateway read and
`read-content` of such a dormant state load the room or answer `null` instead of serving the stale state; and a
write-back that finds its file changed takes it in first, then writes both. Taking a file in (`src/file-take-in.ts`)
never drops a side: with the text both started from known, `carryOver`; with it lost, the lines of both, logged as an
error. Writes that waited for git and loads while git is at work are git's: its landing (`replaceDocumentContent`)
adopts the file it wrote. A REST save arrives as `apply-full-content` with `saved: true`: collab writes its file byte
for byte (`writeSaved`) once the document holds it, and the API writes nothing when collab cannot take it. A save
with a `baseVersion` (the domain's `textVersion` of the text the editor loaded) lands only while the live text is at
that version or already holds the save; otherwise it changes nothing and answers `{ changed: true, version }`. A digest
change made by a store uses `SAVED_BY_CALLER`, so it schedules no second store that would keep the room loaded.

**Renamed and moved files:** every read-and-write of a document's file goes through `writeInPlace` in `persistence.ts`,
which asks the database to keep the file where it is (`whileInPlace`) and only then learns its path. The document
remembers its file's bytes only once the database confirmed that: bytes left at an old path, remembered as the file's,
would make the older text at the new path look like a newer save. While the database does not answer, the file is
written where it was and once more later (`held`, as `'database'`). It is held too, not written, when a rename takes
longer than two seconds, since the API waits five for an answer that comes after the write, and when a file the document
knows is not there: a rename the database lost has its files put back within three seconds, so after five it is made
anew.

**Deleted files and projects:** the API deletes the records and takes away what is on disk. A deletion waits for a write
into its file, but not for one of the Yjs state, or of a file the database lost hold of. Every write in
`persistence.ts` therefore looks at the records once it is made; send a new write through `writeUnlessGone`. When its
document is gone it counts as not made, and nothing is removed at once: 30 seconds later the records are read afresh and
only what that write left goes, if it is still unrecorded (`removeIfGone`; never a whole folder with its contents), because creating a file puts its bytes in place before its record,
and the demo project is rebuilt under the same ids. A removal that keeps failing is given up after a fixed number of
tries, with one error; waiting for git is no try. A removal is announced to git as a write is, but unlike a write it does not
go ahead when git's state can not be read. A lookup that fails counts as "still there". After deleting a project the API calls
`POST /internal/collab/close-project`, best-effort: `extensions/deleted-projects.ts` ends every session of its rooms
with the shared reason `project_deleted`. The demo rebuild does not, as its project comes back. A connection refused
because its document is gone is logged at info.

**Line endings:** the shared `Y.Text` holds `\n` only, because CodeMirror counts a line break as one character; a `\r`
in it shifts every offset behind it. Text that enters a document goes through `seedFromFile` or
`withUnixLineEndings`, and text that leaves it for a file or the API through `PersistenceExtension.fileText`. That puts
the file's endings back line by line from the file itself, and falls back on the usual one kept in the document's
`file` map (`src/line-endings.ts`).

**Hocuspocus gaps we close; do not remove these without the tests in `apps/collab/tests/`:**

- A client that leaves during setup, or whose document fails to load, gets no `onDisconnect`. `server.ts` gives back its
  session row and connection slot itself. `room-sessions.ts` orders the row's open and close per room. A row left behind
  makes the file refuse every save and delete.
- A closed room is unloaded twice, so reopening it in between gives two diverging documents.
  `extensions/unload-guard.ts` prevents that.

v4 migration notes: `new Server()` replaces `Server.configure()`; the live-document map moved to
`server.hocuspocus.documents`; the auth hook reads request headers via web `Headers.get()` and sets
`connectionConfig.readOnly` (v4 `onConnect` no longer exposes `connection`). Migrating `apps/collab` to ESM (
`type: module`, node16 resolution, explicit `.js` import specifiers) removed the old `createRequire('yjs')` CJS
workaround.

