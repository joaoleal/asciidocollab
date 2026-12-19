# Implementation Plan: Editor Toolbar as a Ribbon

**Branch**: `049-editor-ribbon` | **Date**: 2026-12-19 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/049-editor-ribbon/spec.md`

## Summary

The AsciiDoc editor's wrapping strip of about 35 icon buttons, the table strip that appears above the text, and the
gear settings panel are replaced by one fixed-height ribbon: a tab row (Write, Insert, a Table tab while the cursor is in
a table, Settings, plus Go to Symbol and Refactor) over a tools area of two rows, or one row by the person's choice.
When space runs out, names drop and then tools move into a "More tools" menu, by rank. Headings replace or remove their
level, and the six inline styles show a pressed state and toggle off.

The work is almost entirely in `apps/web`. One field, `toolbarRows`, joins the existing per-account editor preferences,
which touches primitives, domain, infrastructure, shared, db and api along the path `previewStyle` already took. No new package, no
new route, no new runtime dependency.

## Technical Context

**Language/Version**: TypeScript 6; React 19 on Next.js 16 (web); Node.js (api).

**Primary Dependencies**: CodeMirror 6 with the in-repo Lezer AsciiDoc grammar; the in-repo UI kit
(`apps/web/src/components/ui`, Radix-based); `lucide-react` icons; Fastify; Prisma. **Nothing new is added.**

**Storage**: PostgreSQL `editor_preferences` gains `toolbarRows Int @default(2)`; the web hook mirrors it in local
storage as it does every synced preference.

**Testing**: Jest (web: `.test.ts` Node, `.test.tsx` jsdom), in-memory fakes for domain use cases, Testcontainers for the
Prisma repository, `app.inject()` for the route, Playwright for layout, focus and table-shift checks that jsdom cannot
measure. Every task runs through `/tdd`.

**Target Platform**: modern desktop browsers; Linux server.

**Project Type**: web application in the existing monorepo.

**Performance Goals**: none added (Principle II: the spec requests no performance test). Design constraint only: the
ribbon re-renders on a cursor move only when its derived state changes (research R4), and fitting runs on resize, not
on typing.

**Constraints**: the pressed/selected underline is the one change visible outside the editor toolbar, on the 15 screens
research R1 lists (spec clarification, FR-017); fixed toolbar height per layout (116 px two rows, 82 px one row at most, SC-001); no wrap or clip from
240 to 1440 px; only the editor toolbar changes (FR-001); build from the UI kit, extending it (FR-018).

**Scale/Scope**: 1 new UI-kit primitive (`Toolbar`) and 3 extended kit components (`Button` pressed indicator,
`SegmentedControl` tabs, `DropdownMenu` checkable items and secondary text); 4 new editor modules (heading toggle,
inline format, verbatim predicate, insert commands moved), the format keymap re-pointed at the inline-format owner; 1 new state hook
replacing `useTableContext`; the ribbon component family (5 files); 2 removed components (toolbar, table strip) with their
tests migrated; a `layout` prop on the settings panel; 1 preference field through 7 layers including `primitives`; 1
new e2e spec, 5 e2e files updated.

## Constitution Check

*GATE: passed before Phase 0; re-checked after Phase 1 below.*

| Principle | Assessment |
|---|---|
| **I. Clean Code** | Tool ranks and heights are named constants in the tool table, not literals in components. Each command does one thing; detection (`inlineFormatAt`, `headingLevelAt`) is pure and separate from dispatch. |
| **II. TDD (NON-NEGOTIABLE)** | Every task goes through `/tdd`. Layout, focus and table-shift behaviour that jsdom cannot measure is verified in the browser by the e2e spec, whose cases belong to the ribbon task they verify (no separate test-only tasks). |
| **III. Seam Testing** | The save use case is tested against the existing in-memory `EditorPreferencesRepository` fake; the Prisma adapter by its Testcontainers integration test. |
| **IV. Reuse Before Rebuild** | Reuses the Lezer grammar for inline detection on every line by parsing the cursor line alone (R3), the heading nodes (R2), `tableContextField` and the table operations (R8), the insert helpers moved unchanged (R6), `Button`'s `pressed`/`disabledReason` (R1), `useElementWidth` (R5), the settings controls (R10), the preference path and the `primitives` closed-set pattern (R9). `@radix-ui/react-toolbar` was weighed and does not fit a row mixing a tablist, a Select and a number input under one Tab stop; R1 records why, so the kit gains one small first-party primitive. |
| **V. Design Tokens** | Ribbon colours, underline and check marks use tokens only; SC-006 contrast is unit-tested from the tokens in light and dark. |
| **VI. Style Isolation** | Not engaged: no rendered-document styles change. |
| **VII. Per-User Preferences** | Engaged and satisfied: `toolbarRows` is stored on the user's own `EditorPreferences` record and changes only their toolbar. |
| **VIII. Editor Pipeline Integrity** | Not engaged: commands change source through normal CodeMirror transactions, as today; no sanitizer or scroll-sync change. Removing the table strip removes a layout shift rather than adding one. |
| **IX. Untrusted Input Boundary** | Engaged on one field: `toolbarRows` is checked by the route's JSON schema (`enum [1, 2]`) and again by the `ToolbarRows` value object in the save use case. |
| **X. No Source Egress** | Not engaged: no document content leaves the client. |
| **XI. Reference-Build Parity** | Not engaged: no rendering path changes. |
| **XII. Deterministic Output** | Not engaged. |
| **XIII. Non-Blocking Responsiveness** | Satisfied by design: per-update work is one tree lookup at the cursor plus one parse of the cursor line (nested spans re-parse only the found span), with equality-gated re-renders (R4); fitting is resize-driven (R5). |
| **XIV. Sandbox-Safe Dependencies** | Not engaged: no dependency added. |
| **XV. Fidelity Verified Before Done** | Not engaged: no rendering change. |

**Architecture constitution**: the domain change stays in `packages/domain` (entity, constant, use-case input); the
adapter in `packages/infrastructure`; the DTO in `packages/shared`; validation at the API boundary by schema. `apps/web`
does not import the domain. The migration rule applies: the schema change is folded into `0_init`, and the task asks the
user before any migrate command runs.

**Security constitution**: the only server change is one validated field on a route that reads and writes the
authenticated user's own record. No new trust boundary, secret, log field or project-scoped data.

## Project Structure

### Documentation (this feature)

```text
specs/049-editor-ribbon/
├── spec.md
├── plan.md                         # this file
├── research.md                     # decisions R1–R12
├── data-model.md                   # the preference field and the client ribbon model
├── quickstart.md                   # manual verification walk-through
├── contracts/
│   ├── editor-preferences-api.md   # GET/PUT with toolbarRows
│   └── ribbon-ui.md                # roles, names, keyboard behaviour
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/db/prisma/
├── schema.prisma                                   # + toolbarRows Int @default(2)
└── migrations/0_init/migration.sql                 # column folded in
packages/primitives/src/toolbar-rows.ts             # NEW ToolbarRowsValue, TOOLBAR_ROWS_VALUES, isToolbarRowsValue
packages/domain/src/
├── value-objects/editor/toolbar-rows.ts           # NEW ToolbarRows (parse, default), like PreviewStyle
├── entities/editor-preferences.ts                  # + toolbarRows: ToolbarRows (last param, defaulted)
└── use-cases/settings/save-editor-preferences.ts    # + toolbarRows merge
packages/infrastructure/src/persistence/user/prisma-editor-preferences.repository.ts
packages/shared/src/dtos/editor-preferences.dto.ts  # + toolbarRows?: ToolbarRowsValue
apps/api/src/routes/auth/me/editor-preferences.ts   # schema enum, body type, mapping, GET field

apps/web/src/
├── components/ui/
│   ├── toolbar.tsx                                 # NEW roving-focus toolbar primitive (container keydown)
│   ├── button.tsx                                  # pressed: fill + underline, app-wide
│   ├── segmented-control.tsx                       # every kind: fill + underline app-wide; tabs: option ids/aria-controls
│   └── dropdown-menu.tsx                           # checkable/radio items, secondary text
├── components/editor/
│   ├── ribbon/
│   │   ├── editor-ribbon.tsx                       # NEW tab row + tools area + read-only gear
│   │   ├── ribbon-tools.ts                         # NEW the one tool table (names, markup, ranks, commands)
│   │   ├── table-tools.ts                          # NEW table actions + reasons (moved from the strip)
│   │   ├── fit-ribbon.ts                           # NEW pure fitting algorithm
│   │   └── ribbon-more-menu.tsx                    # NEW "More tools" menu
│   ├── editor-toolbar.tsx                          # REMOVED (replaced by the ribbon)
│   ├── editor-toolbar-button.tsx                   # unchanged (the ribbon uses Button/IconButton)
│   ├── editor-table-context-toolbar.tsx            # REMOVED
│   ├── editor-chrome.tsx                           # mounts the ribbon; no table strip, no tableContext prop
│   ├── editor-settings-control.tsx                 # keeps only the non-AsciiDoc control
│   ├── editor-settings-panel.tsx                   # exports FontSizeStepper + THEME_OPTIONS for the ribbon
│   └── asciidoc-editor.tsx                         # drops useTableContext/tableContext; threads toolbarRows
├── lib/codemirror/
│   ├── asciidoc-insert-commands.ts                 # NEW home of today's insert helpers (moved unchanged)
│   ├── asciidoc-heading-toggle.ts                  # NEW headingLevelAt / setHeadingLevel
│   ├── asciidoc-verbatim.ts                        # NEW exported verbatim-only predicate (list continuation reuses it)
│   ├── asciidoc-inline-format.ts                   # NEW inlineFormatAt / toggleInlineFormat (one owner)
│   └── asciidoc-format-keymap.ts                   # bold/italic/code commands call toggleInlineFormat
├── hooks/
│   ├── use-ribbon-editor-state.ts                  # NEW useSyncExternalStore over one listener per view
│   ├── use-table-context.ts                        # REMOVED (the ribbon is the only reader)
│   └── use-editor-preferences.ts                   # + toolbarRows
└── components/theme-editor/theme-editor.tsx        # drops tableContext={null}; otherwise unchanged

apps/web/e2e/
├── editor-ribbon.spec.ts                           # NEW width sweep, table shift, tab stops; row layout via stubbed GET/PUT
└── editor-line-wrap, git-sync-demo, editor-insert-source, print-preview specs; demo/git-sync.demo.ts
apps/web/e2e/AGENTS.md                              # toolbarRows must never be written to the shared account
```

Tests follow each package's mirrored layout next to the files above (existing test files are extended, never
duplicated). The removed toolbar and table-strip tests are migrated assertion by assertion before deletion (R6). No
temporary, comparison or generated files are committed.

**Structure Decision**: the ribbon lives in a `ribbon/` folder beside the editor components it replaces; editor
commands live with the other CodeMirror modules in `lib/codemirror/`; the one new generic control lives in the UI kit.

## Design notes

- **One tool table** (R6) feeds the rows, tooltips, menus and More menu; today's labels are the names, so existing tests
  and e2e selectors by name keep working.
- **One detection owner per question**: heading level (R2), inline format (R3, also behind Ctrl+B/I/`), table context
  (existing). The ribbon never parses text itself.
- **One editor-state bridge** (R4) and one reader of table context: the ribbon.
- **Fixed height**: both layouts reserve their full height on every tab, including Settings and Table, so switching tabs
  or entering a table moves nothing (SC-003).
- **Failure paths**: a failed preference save already falls back to the local copy and retries on the next change; the
  row choice inherits that. A command on a view that is still loading keeps today's "The editor is still loading" reason.

## Complexity Tracking

| Deviation | Why | Simpler alternative rejected because |
|---|---|---|
| Saving `toolbarRows` writes no `AuditLog` entry (`AGENTS.md`: every state change audits) | Inherited: the existing editor-preference use cases audit nothing; a personal display setting has no security or collaboration consequence | Adding audit to one field only would make the preference use case inconsistent; auditing all preferences is out of scope |

## Post-design Constitution re-check

Re-checked after research, data model and contracts: unchanged. The design adds no dependency, no route and no new
store; the one schema change follows the migration rule; the one new kit primitive is the extension FR-018 asks for.
