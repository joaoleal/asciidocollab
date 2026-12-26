<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Web app notes

Loaded when an agent reads files under `apps/web/`. The collaboration server side is in
`apps/collab/AGENTS.md`; e2e-spec rules are in `apps/web/e2e/AGENTS.md`.

## Editor: one way to save

On opening a file the editor calls `GET /projects/:projectId/files/:fileNodeId/collab` (→ `{ yjsStateId, role }`, or 404
for binary assets). The result selects one of two paths:

- **Collab mode** (text document): binds CodeMirror to a shared `Y.Text` over Hocuspocus (`use-collab-document` owns the
  provider+Y.Doc), mounts an **empty** doc populated by sync. The collaboration server owns
  persistence (write-back + room-teardown flush). Observers get a read-only editor; if the WS never syncs within the
  timeout, the editor opens **offline read-only** seeded from `GET /content`. Per-user undo is a Yjs `UndoManager` (
  native CM history is dropped on this path).
- **Unsent text is never dropped.** Sessions live in a registry outside React (`src/lib/collab/document-sessions.ts`),
  one per document. Closing a file or leaving the project keeps its session until the server has acknowledged everything,
  and reopening returns to the same `Y.Doc`. A refused session shows the text read-only and retries by itself. A session
  whose file or project was deleted ends for good: its text can only be copied. The page says once, above the editor,
  that the project is gone (`projectDeleted` in `use-managed-collab`). No document text goes into browser storage.
- **No shared document** (a text file without one, or no session): the text comes from `GET /content` and is read-only.
  The editor never writes through `PUT /content`; only creating a theme file does, with its first text.
- **Any text file is a document**, not only AsciiDoc (the server's rule is in `apps/git-worker/AGENTS.md`, *What a file
  is*). A non-AsciiDoc one opens in the same editor without the AsciiDoc language and features
  (`asciidocEditing: false`), highlighted by `lib/codemirror/file-language.ts` or as plain text; spelling, grammar and
  the word count apply only to prose (`lib/editor/prose-file.ts`). It has no preview panel.

---

**HTML preview:** Asciidoctor.js runs in a dedicated Web Worker (`apps/web/src/workers/asciidoc-render.worker.ts`) and
auto-renders on a debounce (`PREVIEW_DEBOUNCE_MS`, 1500 ms) so typing never blocks the editor thread — there is no
manual Refresh button. The worker post-processes Asciidoctor's HTML with highlight.js (`highlightCodeBlocks`) to add
`.hljs-*` token spans to fenced source blocks; the result is sanitized by DOMPurify on the main thread before injection.
Preview styling (`styles/asciidoc-preview.css`) is driven by the app's `--*` design tokens, so it follows light/dark
theme automatically — never hard-code preview colors.

**Cross-file editor intelligence:** A project can designate a **main file** (
`PUT /projects/:id/main-file`, `SetProjectMainFileUseCase`, editor/owner only) — the root of the include tree that
scopes cross-file resolution. The web `useProjectSymbolIndex` hook walks the cycle-guarded include graph (fetching each
reachable file once, capped concurrency) to build a project symbol index that powers: cross-file
diagnostics, xref go-to-definition + hover, **Go to Symbol** (Ctrl/Cmd+Shift+O), and the assembled include preview (
rendered only while the open file *is* the main file). The AsciiDoc structural rules (reference/symbol extraction, the
include graph, conditional regions, attribute substitution) live in `@asciidocollab/asciidoc-core`, which the web
imports directly so the editor and the server apply identical rules. The Constitution-IX sandbox path resolver is
**domain-owned** (`resolveSandboxedPath` in `packages/domain/src/value-objects/files/sandboxed-path.ts`); since the web
never imports `@asciidocollab/domain`, it keeps a non-authoritative copy in `apps/web/src/lib/asciidoc/sandbox-path.ts`
for the per-keystroke preview. Keep the two in sync. **Refactoring** (Ctrl/Cmd+Shift+R, the "Refactor" header button →
`EditorSymbolRefactor`): find-usages (`GET /projects/:id/symbol-usages`, `FindReferencesUseCase`) and project-wide
rename of an id/anchor/attribute (`POST /projects/:id/symbol-rename`, `RenameSymbolUseCase`, editor/owner). Rename and
file move/rename/delete rewrite `include::`/`image::`/`xref:` references across **all** project files server-side (
best-effort). For any referencing file that is a collaborative document (has a `yjsStateId`) the rewrite is applied
through the **Yjs source of truth** — the API calls the collab server's internal `POST /internal/collab/apply-edits`,
which uses `hocuspocus.openDirectConnection().transact()` so the change shows up live for anyone editing and is **not**
clobbered by the next write-back; files with no collab document fall back to a direct file-store write. The chain is the
domain port `CollaborativeContentEditor` → infra `HttpCollaborativeContentEditor` → collab `internal-edit-server.ts`.
Both refactoring endpoints share the `project.refactoring` rate limit.

**File-tree open-file presence:** Each project has one Yjs awareness presence room. The web hook
`use-project-presence.ts` publishes `{ user, openFileNodeId }` and reads peers; `open-by-others-marker.tsx` renders an
avatar cluster + accessible label on `file-tree-node` rows for files other users have open. Self and the user's own
multi-tab connections are excluded, peers are deduped per file, and markers clear on disconnect. The new domain use case
`AuthorizeProjectPresence` (project membership) backs the presence auth endpoint.

**File-tree drag-and-drop (move):** Dragging a node onto a folder moves it (`MoveFileUseCase`); handlers live in
`file-tree.tsx` (`handleTreeDragStart`) and `file-tree-node.tsx`. Two non-obvious cross-browser HTML5-DnD requirements —
both bugs present as "drop does nothing": (1) guard the dragstart target with `instanceof Element`, **not**
`HTMLElement` — browsers fire `dragstart` on the row's `<svg>` icon when grabbed there (WebKit always), and `SVGElement`
is not an `HTMLElement`, so an `HTMLElement`-only guard silently skips `setData`; (2) set `effectAllowed`/`dropEffect`
to `'move'` and give folders an `onDragEnter` that `preventDefault()`s, or Firefox/Safari resolve `dropEffect` to `none`
and discard the drop. Note: Playwright (and synthetic event tests) paper over (2), so an e2e move test can pass while
real users see nothing — cover the icon-grab case explicitly.

**SSE real-time file tree:** The API broadcasts `FileTreeEventDto` over a per-project in-memory `EventTarget` bus (
`FileTreeEventBus` plugin). The frontend connects via a `SharedWorker` that holds one `EventSource` per project and fans
events to all tabs. `applyEvent()` handles `created/deleted/renamed/moved` events locally; `onUpdate` (called after any
mutation) triggers `fetchTree()` as a reliable fallback. `applyEvent` is idempotent for `created` events to prevent
duplicates when refetch beats SSE delivery.


**Comparison with Asciidoctor** (`tests/asciidoctor-comparison`): whatever reads the structure of AsciiDoc, here or in
`packages/asciidoc-core`, is compared with the installed Asciidoctor on invented documents. The short run is part of the
suite; `known-differences.json` lists what each reader still gets wrong: `scanners` is what most features ask today,
`reader` the block reader in `packages/asciidoc-core/src/reader`, which the warnings of unclosed blocks ask. A change to a reader, or an
upgrade of Asciidoctor, also gets a long run by hand, whose options `run.mjs` explains. What Asciidoctor keeps to itself,
such as the lines its conditions leave out, is learned through calls `asciidoctor-watch.mjs` puts into its source, which
an upgrade can move:
`pnpm --filter @asciidocollab/web tool:compare-asciidoctor --kind=regions --seed=7 --seconds=60 --before=origin/main`. It
prints every document that was right before and is wrong now.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
