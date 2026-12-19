---

description: "Task list for the editor ribbon"
---

# Tasks: Editor Toolbar as a Ribbon

**Input**: Design documents from `/specs/049-editor-ribbon/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, security-constraints.md

**Implementation**: Every task MUST be executed via the `/tdd` skill (see Constitution §Implementation
Discipline). Tasks describe WHAT to implement; the skill owns the red-green-refactor cycle. DO NOT split
a deliverable into separate "write test" and "write implementation" tasks — one deliverable = one task.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1–US5)
- Paths are relative to the repository root. Tests live under each package's `tests/`, mirroring `src/`.

## Phase 1: Setup

No setup tasks: no new package, dependency or configuration.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: the UI-kit extensions, the single tool table and the editor-state bridge every story builds on.

- [ ] T001 [P] Add the roving-focus `Toolbar` primitive in `apps/web/src/components/ui/toolbar.tsx`: `role="toolbar"`, one
  Tab stop, ArrowLeft/ArrowRight/Home/End handled by one container keydown listener across every focusable descendant in
  DOM order (including items with a `disabledReason`), arrows left to the caret while focus is in a text input
  (research R1, contracts/ribbon-ui.md).
- [ ] T002 [P] Give `Button`/`IconButton`'s `pressed` state a non-colour indicator in
  `apps/web/src/components/ui/button.tsx`, and add a `pressed` passthrough to
  `apps/web/src/components/editor/editor-toolbar-button.tsx` (research R1, FR-017).
- [ ] T003 [P] Extend `SegmentedControl` `kind="tabs"` in `apps/web/src/components/ui/segmented-control.tsx` with an
  underline on the selected tab, per-option `id` and `aria-controls`, and `ref`/`tabIndex` passthrough so an enclosing
  `Toolbar` can rove over it; manual activation (arrows focus, Enter/Space select) (research R1, FR-016, FR-017).
- [ ] T004 [P] Extend `apps/web/src/components/ui/dropdown-menu.tsx` with a checkable item (from the wrapped Radix
  primitive) and a secondary-text slot for markup beside an entry (research R1, FR-015).
- [ ] T005 Move the insert helpers (`insertSnippet`, `insertSnippetAt`, `insertSourceBlock`, `insertCaption`,
  `insertLinePrefix`) unchanged from `apps/web/src/components/editor/editor-toolbar.tsx` into
  `apps/web/src/lib/codemirror/asciidoc-insert-commands.ts`, migrating every assertion about their output from
  `apps/web/tests/components/editor/editor-toolbar.test.tsx` while green (research R6, FR-003).
- [ ] T006 Create the single tool table `apps/web/src/components/editor/ribbon/ribbon-tools.ts`: every Write and Insert
  tool once with today's name, icon, markup, shortcut, tab, group, name-rank, keep-rank and command; Heading and
  Admonition as menu tools whose entries are today's commands; Bold/Italic/Monospace shortcuts read from
  `useKeyBindings('editor')` (research R6, R7, FR-002, FR-003, FR-015). Depends on T005.
- [ ] T007 Add `ribbonEditorState(state)` and `apps/web/src/hooks/use-ribbon-editor-state.ts` (`useSyncExternalStore`, one
  `updateListener` per view, a `WeakMap<EditorView, Set<subscriber>>`, structural equality), returning `tableContext` for
  now (data-model §3, research R4).

**Checkpoint**: kit, tool table and state bridge ready.

---

## Phase 3: User Story 1 - Find and use formatting tools in any editor width (Priority: P1) 🎯 MVP

**Goal**: the ribbon replaces the wrapping strip, keeps every action, and never wraps or clips.

**Independent Test**: at several editor widths down to 240 px, every Write and Insert action inserts today's markup, the
height is constant, and each action is in the row or in More tools.

- [ ] T008 [P] [US1] Implement the pure fitting algorithm `apps/web/src/components/editor/ribbon/fit-ribbon.ts`: names drop
  one whole name-rank at a time, then tools move to More by keep-rank, then names return while they fit; the same
  function shortens the tab row (Settings becomes its icon) (research R5, FR-007, spec edge cases).
- [ ] T009 [P] [US1] Implement `apps/web/src/components/editor/ribbon/ribbon-more-menu.tsx`: a "More tools" menu listing
  each overflowed tool by name with its markup, menu tools flattened to their entries (contracts/ribbon-ui.md, SC-002).
- [ ] T010 [US1] Implement `apps/web/src/components/editor/ribbon/editor-ribbon.tsx` with the Write and Insert tabs: the
  outer `region` "Editor toolbar", a tab row `Toolbar` (tabs plus Go to Symbol and Refactor on every tab), a tabpanel
  holding the tools `Toolbar` in the fixed two-row layout, the Heading and Admonition menus, tooltips "name · shortcut ·
  markup", an `inert`, `aria-hidden` measuring row feeding `fitRibbon`, `useElementWidth` for the available width, and open
  menus closing when the width changes. Until T026, today's settings gear and surface sit at the end of the tab row
  (research R1, R5, contracts/ribbon-ui.md, FR-001–FR-007, FR-015). Depends on T001–T004, T006, T008, T009.
- [ ] T011 [US1] Mount the ribbon in `apps/web/src/components/editor/editor-chrome.tsx` in place of `EditorToolbar`, migrate
  the remaining assertions of `apps/web/tests/components/editor/editor-toolbar.test.tsx` to the ribbon tests, then delete
  `editor-toolbar.tsx` and its test; the non-AsciiDoc path (`theme-editor.tsx`) is unchanged (research R6, FR-001,
  FR-003). Depends on T010.
- [ ] T012 [US1] Add `apps/web/e2e/editor-ribbon.spec.ts` covering the width sweep 240–1440 px in the two-row layout (no
  clipped or wrapped control, constant height of at most 116 px, every action reachable within SC-002's activation
  count, tab row shortening, a menu closing on resize), and update `apps/web/e2e/editor-insert-source.spec.ts`,
  `editor-refactoring.spec.ts` and `print-preview.spec.ts` (region locator) to the ribbon (research R11, SC-001, SC-002).
  Depends on T011.

**Checkpoint**: the ribbon is live with Write and Insert; MVP.

---

## Phase 4: User Story 2 - Headings and text styles show and switch their state (Priority: P2)

**Goal**: heading levels replace or remove; the six styles show pressed and toggle off, from the ribbon and the shortcuts.

**Independent Test**: on headings and styled text (first lines, continuation lines, block bodies, nested styles), each
action leaves no duplicated marker.

- [ ] T013 [P] [US2] Implement `headingLevelAt` and `setHeadingLevel` in
  `apps/web/src/lib/codemirror/asciidoc-heading-toggle.ts` with the node-to-count table, replace/remove/insert rules and
  the empty-title case (research R2, FR-008).
- [ ] T014 [P] [US2] Implement `inlineFormatAt` and `toggleInlineFormat` in
  `apps/web/src/lib/codemirror/asciidoc-inline-format.ts`: skip verbatim blocks, parse the cursor line's inline text alone
  with the AsciiDoc parser, re-parse inside a found span for nesting, constrained and unconstrained markers, "wholly
  inside" rule; re-point `formatCommands` bold/italic/code in `apps/web/src/lib/codemirror/asciidoc-format-keymap.ts` at
  it (research R3, FR-009, SC-005).
- [ ] T015 [US2] Extend `ribbonEditorState` with `headingLevel` and `activeFormats`, and wire the ribbon: Heading menu
  entries call `setHeadingLevel` and mark the current level as checked, the six style tools call `toggleInlineFormat` and
  show `aria-pressed` (data-model §3, contracts/ribbon-ui.md, FR-008, FR-009). Depends on T007, T010, T013, T014.

**Checkpoint**: US1 and US2 work independently.

---

## Phase 5: User Story 3 - Table tools appear only while working in a table (Priority: P2)

**Goal**: a contextual Table tab replaces the table strip; the text never moves.

**Independent Test**: entering and leaving a table moves the text by 0 px; each table action edits as today.

- [ ] T016 [P] [US3] Move the table actions and disabled reasons into the pure
  `apps/web/src/components/editor/ribbon/table-tools.ts`, keeping the live re-read of `tableContextField`, and migrate
  every assertion of `apps/web/tests/components/editor/editor-table-context-toolbar.test.tsx` to its test while green
  (research R8, FR-003, FR-012).
- [ ] T017 [US3] Add the Table tab to the ribbon: shown while `tableContext !== null` and the user can edit, never selected
  automatically, returning to the previous tab when it disappears; remove `editor-table-context-toolbar.tsx` and its test,
  `apps/web/src/hooks/use-table-context.ts`, and the `tableContext` prop from `editor-chrome.tsx` and
  `asciidoc-editor.tsx`, updating `apps/web/tests/components/editor/asciidoc-editor-collab.test.tsx` (research R4, R8,
  FR-010, FR-011). Depends on T007, T010, T016.
- [ ] T018 [US3] Extend `apps/web/e2e/editor-ribbon.spec.ts`: 0 px text shift entering and leaving a table, the header-row
  reason on Remove Row, the tab following a file switch (research R11, SC-003). Depends on T012, T017.

**Checkpoint**: US1–US3 work independently.

---

## Phase 6: User Story 4 - Editor settings in the toolbar (Priority: P3)

**Goal**: a Settings tab with today's settings plus the per-account one-row/two-row choice; a gear for read-only users.

**Independent Test**: each setting takes effect and persists as today; the row choice persists to the account; viewers
see only the gear and Settings.

- [ ] T019 [P] [US4] Add `packages/primitives/src/toolbar-rows.ts` (`ToolbarRowsValue`, `TOOLBAR_ROWS_VALUES`,
  `isToolbarRowsValue`) exported from `packages/primitives/src/index.ts`, following `preview-style.ts` (data-model §1,
  research R9).
- [ ] T020 [US4] Add `toolbarRows` to the domain: `DEFAULT_TOOLBAR_ROWS` in
  `packages/domain/src/constants/editor-preferences.ts`, the last defaulted constructor parameter of
  `EditorPreferences.toolbarRows` (data-model §1) throwing `ValidationError` outside the set, `parseToolbarRows`, and the
  merge in `packages/domain/src/use-cases/settings/save-editor-preferences.ts`; the get use case's default carries it
  (research R9, security constraint 1). Depends on T019.
- [ ] T021 [US4] Add `toolbarRows Int @default(2)` to `packages/db/prisma/schema.prisma`, then **stop and ask the user**
  before running `prisma migrate dev` and folding the SQL into `packages/db/prisma/migrations/0_init/migration.sql`
  (deleting the generated directory). Non-functional task; a "no" leaves the feature unmergeable (research R9,
  architecture constitution migration policy). Depends on T020.
- [ ] T022 [US4] Map `toolbarRows` in `packages/infrastructure/src/persistence/user/prisma-editor-preferences.repository.ts`
  (upsert create/update and `toDomain` through `parseToolbarRows`), proved by a round trip and a column-default case in
  its integration test (data-model §1 `EditorPreferences.toolbarRows`). Depends on T021.
- [ ] T023 [US4] Add `toolbarRows?: ToolbarRowsValue` to `packages/shared/src/dtos/editor-preferences.dto.ts` and to
  `apps/api/src/routes/auth/me/editor-preferences.ts` (schema `enum: [...TOOLBAR_ROWS_VALUES]`, body type, mapping, GET
  field, a one-line reason for no rate limit beside the route); route tests: GET default 2, PUT 1 persists, omitted
  keeps the stored value, `3`/`0`/`"2"`/`1.5` → 400 with nothing stored (contracts/editor-preferences-api.md, security
  constraints 1–3). Depends on T020.
- [ ] T024 [US4] Add `toolbarRows` to `apps/web/src/hooks/use-editor-preferences.ts` (`EditorPrefs`, `DEFAULT_PREFS`,
  local-storage and GET-merge validation through `isToolbarRowsValue` with fallback to 2, a synced setter), and update the
  hand-written hook doubles in `apps/web/tests/helpers/editor-preferences.ts`,
  `apps/web/tests/app/(dashboard)/dashboard/settings/editor-preferences-card.test.tsx` and the two theme-editor tests
  (data-model §1 `EditorPrefs.toolbarRows`, security constraint 4). Depends on T019.
- [ ] T025 [P] [US4] Extract `apps/web/src/components/editor/editor-settings-controls.tsx` (one set of controls, `vertical`
  or `horizontal`), with `editor-settings-panel.tsx` rendering the vertical layout and the non-AsciiDoc
  `EditorSettingsControl` asserted unchanged (research R10, FR-001, FR-013).
- [ ] T026 [US4] Add the Settings tab to the ribbon, set apart from the writing tabs, with the horizontal controls and a
  "Toolbar rows" radio (1 row / 2 rows) driving a fixed one-row layout of at most 82 px; remove the interim gear and
  surface from the AsciiDoc path; read-only users get only an "Editor settings" gear that shows the Settings row (research
  R10, contracts/ribbon-ui.md, FR-005, FR-013, FR-014). Depends on T010, T024, T025.
- [ ] T027 [US4] Update `apps/web/e2e/editor-line-wrap.spec.ts`, `apps/web/e2e/git-sync-demo.spec.ts` and
  `apps/web/e2e/demo/git-sync.demo.ts` to the Settings tab; extend `apps/web/e2e/editor-ribbon.spec.ts` with the one-row
  layout and the switch, using `page.route` stubs for the preferences GET and PUT so the shared account is never written,
  and the read-only view; record in `apps/web/e2e/AGENTS.md` that `toolbarRows` must never be written to the shared
  account (research R11, SC-001). Depends on T012, T026.

**Checkpoint**: US1–US4 work independently.

---

## Phase 7: User Story 5 - Keyboard and assistive-technology use (Priority: P3)

**Goal**: three Tab stops through the toolbar, announced tabs, states and reasons, non-colour indicators.

**Independent Test**: keyboard-only and screen-reader passes over every tab.

- [ ] T028 [US5] Verify and complete the ribbon's keyboard and accessibility contract in
  `apps/web/src/components/editor/ribbon/editor-ribbon.tsx`: names and roles per contracts/ribbon-ui.md, unavailable
  actions focusable with their reason as description, focus order tab row → tools row → out; extend
  `apps/web/e2e/editor-ribbon.spec.ts` to count Tab stops (FR-012, FR-016, SC-004). Depends on T015, T017, T026.
- [ ] T029 [P] [US5] Check the selected-tab underline, pressed and on-state indicators at ≥ 3:1 against their background
  in light and dark from the design tokens, using `apps/web/tests/lib/theme-tokens.ts` (FR-017, SC-006). Depends on T002,
  T003.

**Checkpoint**: all stories complete.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [ ] T030 [P] Document the `Toolbar` primitive and the roving rule in `apps/web/src/components/AGENTS.md`
  (non-functional).
- [ ] T031 Walk through `specs/049-editor-ribbon/quickstart.md` on the dev stack in a real browser and record the result
  (non-functional).
- [ ] T032 End-of-feature verification: `pnpm gate` with e2e (security scan included) plus `RUN_DOCKER=1`, then the
  `/code-review` loop until it returns no findings (Constitution §End-of-Feature Verification; non-functional).

---

## Dependencies & Execution Order

- **Foundational (T001–T007)** blocks every story. T001–T004 and T007 are parallel; T006 needs T005.
- **US1 (T008–T012)** is the MVP and the host for every later story's ribbon work.
- **US2 (T013–T015)**: T013 and T014 can start right after Foundational (pure editor modules); T015 needs US1's ribbon.
- **US3 (T016–T018)**: T016 can start after Foundational; T017 needs US1.
- **US4 (T019–T027)**: the preference chain T019 → T020 → T021 → T022, with T023 and T024 after T020/T019, runs in
  parallel with US1–US3; T026 needs US1's ribbon and T024, T025.
- **US5 (T028–T029)** needs US2–US4 on the ribbon.
- **Polish (T030–T032)** last.

## Parallel Examples

```text
Foundational:  T001, T002, T003, T004, T007 together; then T005 → T006
After T006:    T008, T009 (US1) | T013, T014 (US2) | T016 (US3) | T019 → T020 → T023, T024 (US4) | T025
```

## Implementation Strategy

1. Foundational, then US1: the ribbon replaces the strip with Write and Insert (MVP; the old gear still works).
2. US2: correct headings and style toggles. 3. US3: Table tab, strip removed. 4. US4: Settings tab and row choice.
5. US5: keyboard and contrast verification. 6. Polish and the full gate.

Each step leaves the editor working and its tests green.
