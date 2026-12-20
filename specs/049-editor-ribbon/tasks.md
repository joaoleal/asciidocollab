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

**Purpose**: the UI-kit extensions, the editor commands, the single tool table and the editor-state bridge every story
builds on.

- [x] T001 [P] Add the roving-focus `Toolbar` primitive in `apps/web/src/components/ui/toolbar.tsx`: `role="toolbar"`, one
  Tab stop, ArrowLeft/ArrowRight/Home/End handled by one container keydown listener across every focusable descendant in
  DOM order (including items with a `disabledReason`); ArrowLeft/ArrowRight rove from a number field too, leaving
  ArrowUp/ArrowDown to change its value, so no control traps focus; the container re-applies the Tab order when its
  contents change and when focus enters, so an item mounted later adds no Tab stop; the listener ignores any key event whose target is outside the container's
  DOM (React bubbles events out of portaled menus), so ArrowLeft/ArrowRight inside an open menu leaves focus in the menu
  (research R1, contracts/ribbon-ui.md).
- [x] T002 [P] Give `Button`/`IconButton`'s `pressed` state today's fill plus an underline, tied to `aria-pressed` only
  (not `aria-expanded`), app-wide, in `apps/web/src/components/ui/button.tsx`, and add a `pressed` passthrough to
  `apps/web/src/components/editor/editor-toolbar-button.tsx`; the indicator measures at least 3:1 against its background in
  light and dark from the design tokens (`apps/web/tests/lib/theme-tokens.ts`) (research R1, FR-017, SC-006).
- [x] T003 [P] Give the selected option of every `SegmentedControl` kind (`tabs`, `toggle`, `radio`) in
  `apps/web/src/components/ui/segmented-control.tsx` today's fill plus an underline, app-wide, measuring at least 3:1 in
  light and dark; for `kind="tabs"` add opt-in per-option `id` and `aria-controls` (emitted only when panel ids are given, so existing
  tab switchers render the same attributes as today) and `ref` passthrough (the enclosing
  `Toolbar` owns `tabIndex`). It gains no key handling, so switchers outside the ribbon keep today's keyboard behaviour
  (research R1, FR-016, FR-017, SC-006).
- [x] T004 [P] Extend `apps/web/src/components/ui/dropdown-menu.tsx` with checkable and single-choice items (from the
  wrapped Radix primitive) and a secondary-text slot for markup beside an entry (research R1, R5, FR-015).
- [x] T005 [P] Move the insert helpers (`insertSnippet`, `insertSnippetAt`, `insertSourceBlock`, `insertCaption`,
  `insertLinePrefix`) unchanged from `apps/web/src/components/editor/editor-toolbar.tsx` into
  `apps/web/src/lib/codemirror/asciidoc-insert-commands.ts`, migrating every assertion about their output from
  `apps/web/tests/components/editor/editor-toolbar.test.tsx` while green (research R6, FR-003).
- [x] T006 [P] Implement `headingLevelAt` and `setHeadingLevel` in `apps/web/src/lib/codemirror/asciidoc-heading-toggle.ts`
  with the node-to-count table, the replace/remove/insert rules, the empty-title case, a line inside a verbatim block
  getting the marker inserted as today, and the main selection only; the commands change the document
  only through CodeMirror transactions (research R2, FR-008, security constraint 6).
- [x] T007 [P] Move the verbatim-only check (listing, literal, passthrough, comment) into an exported predicate in
  `apps/web/src/lib/codemirror/asciidoc-verbatim.ts`, with `asciidoc-list-continuation.ts` composing it with its table
  kinds and its behaviour unchanged (research R3).
- [x] T008 Implement `inlineFormatAt` and `toggleInlineFormat` in `apps/web/src/lib/codemirror/asciidoc-inline-format.ts`:
  skip verbatim blocks through T007's predicate plus `StemBlock`, apply to the main selection only, parse the cursor line's inline text alone with the AsciiDoc parser,
  re-parse inside a found span for nesting, constrained and unconstrained markers, the "wholly inside" rule, covering
  first lines, continuation lines, example-block bodies, table cells, nested `_*x*_` and `##x##`; re-point
  `formatCommands` bold/italic/code in `apps/web/src/lib/codemirror/asciidoc-format-keymap.ts` at it; document changes
  only through CodeMirror transactions (research R3, FR-009, SC-005, security constraint 6). Depends on T007.
- [x] T009 Create the single tool table `apps/web/src/components/editor/ribbon/ribbon-tools.ts`: every Write and Insert
  tool once with today's name, icon, markup, shortcut, tabs (Link on Write and Insert), group, name-rank, keep-rank and
  command (inserts from T005, the six styles through `toggleInlineFormat`, Heading and Admonition as menu tools whose
  entries are `setHeadingLevel` and today's admonition commands); Bold/Italic/Monospace store their shortcut binding
  id (research R6, R7, FR-002, FR-003, FR-015). Depends on T005, T006, T008.
- [x] T010 [P] Add `ribbonEditorState(state)` and `apps/web/src/hooks/use-ribbon-editor-state.ts` (`useSyncExternalStore`,
  one `updateListener` per view, a `WeakMap<EditorView, Set<subscriber>>`, structural equality), returning
  `tableContext`, `headingLevel` and `activeFormats` (one parse of the cursor line for all six styles); migrate every assertion of
  `apps/web/tests/hooks/use-table-context.test.tsx` (listener registration, context value and its fallbacks, reset when
  the view goes away, updates on selection and document change) to its test while green (data-model §3, research R4). Depends on T006, T008.

**Checkpoint**: kit, editor commands, tool table and state bridge ready.

---

## Phase 3: User Story 1 - Find and use formatting tools in any editor width (Priority: P1) 🎯 MVP

**Goal**: the ribbon replaces the wrapping strip, keeps every action, and never wraps or clips.

**Independent Test**: at several editor widths down to 240 px, every Write and Insert action inserts today's markup, the
height is constant, and each action is in the row or in More tools.

- [x] T011 [P] [US1] Implement the pure fitting algorithm `apps/web/src/components/editor/ribbon/fit-ribbon.ts` for every
  row: names drop one whole name-rank at a time, then items move to More by keep-rank, then names return while they fit;
  the same function shortens the tab row (Settings becomes its icon) (research R5, FR-006, FR-007, spec edge cases).
- [x] T012 [P] [US1] Implement `apps/web/src/components/editor/ribbon/ribbon-more-menu.tsx`: a "More tools" menu listing
  each overflowed item by name with its markup or reason, menu tools flattened to their entries, settings as checkable
  and single-choice entries, all text rendered as React text (contracts/ribbon-ui.md, SC-002, security constraint 5).
  Depends on T004.
- [x] T013 [US1] Implement `apps/web/src/components/editor/ribbon/editor-ribbon.tsx` with the Write and Insert tabs: the
  outer `region` "Editor toolbar", a tab row `Toolbar` (tabs plus Go to Symbol and Refactor on every tab), a tabpanel
  holding the tools `Toolbar` in the fixed two-row layout, the Heading and Admonition menus, tooltips "name · shortcut ·
  markup" rendered as text, Bold/Italic/Monospace shortcuts resolved through `useKeyBindings('editor')` (a markup or reason containing `<b>x</b>` shows literally), a runner that returns focus to the
  editor after every command, pressed states and the checked heading level from `useRibbonEditorState`, an `inert`,
  `aria-hidden` measuring row rendered outside the "Editor toolbar" region, inside a zero-size `overflow: hidden` wrapper so
  the editor pane never scrolls sideways (the width sweep checks the pane's `scrollWidth` ≤ `clientWidth` at 240 px), feeding `fitRibbon`, `useElementWidth` for the available width, and open menus closing when
  the width changes. Until T026, today's settings gear and surface sit at the end of the tab row (research R1, R3, R5,
  contracts/ribbon-ui.md, FR-001–FR-009, FR-015, security constraints 5–6). Depends on T001–T004, T009–T012.
- [x] T014 [US1] Mount the ribbon in `apps/web/src/components/editor/editor-chrome.tsx` in place of `EditorToolbar`, migrate
  the remaining assertions of `apps/web/tests/components/editor/editor-toolbar.test.tsx` to the ribbon tests, then delete
  `editor-toolbar.tsx` and its test. Verified in the browser by the ribbon e2e spec (plan § Source Code), every test of which stubs the preferences GET
  (setting `toolbarRows` to the value it needs) and PUT: the width sweep
  240–1440 px on Write and Insert in the two-row layout (no clipped or wrapped control, constant height of at most 116
  px, no tool in More at 520 px, every action reachable within SC-002's activation count, tab row shortening, a menu
  closing on resize) and, in a real browser, a heading level replaced and removed, the checked level, Bold pressed and
  toggled off on a continuation line and through Ctrl+B, focus back in the editor after each. Update
  `apps/web/e2e/editor-insert-source.spec.ts` and `print-preview.spec.ts` (region locator); the two refactoring specs
  keep passing unchanged (research R6, R11, FR-001, FR-003, FR-008, FR-009, SC-001, SC-002, SC-005). Depends on T013.
**Checkpoint**: the ribbon is live with Write and Insert, including heading and style toggles; MVP.

---

## Phase 4: User Story 2 - Headings and text styles show and switch their state (Priority: P2)

**Goal**: heading levels replace or remove; the six styles show pressed and toggle off, from the ribbon and the shortcuts.

**Independent Test**: on headings and styled text (first lines, continuation lines, block bodies, table cells, nested
styles), each action leaves no duplicated marker.

No separate task: the heading and style commands are built in Foundational (T006, T008), wired in T013, and verified
in the browser by T014's e2e cases.

**Checkpoint**: US1 and US2 verified in the browser.

---

## Phase 5: User Story 3 - Table tools appear only while working in a table (Priority: P2)

**Goal**: a contextual Table tab replaces the table strip; the text never moves.

**Independent Test**: entering and leaving a table moves the text by 0 px; each table action edits as today.

- [x] T015 [P] [US3] Move the table actions, ranks and disabled reasons into the pure
  `apps/web/src/components/editor/ribbon/table-tools.ts`, keeping the live re-read of `tableContextField`, and migrate
  every assertion of `apps/web/tests/components/editor/editor-table-context-toolbar.test.tsx` to its test while green
  (research R6, R8, FR-003, FR-012).
- [x] T016 [US3] Add the Table tab to the ribbon: shown while `tableContext !== null` and the user can edit, never selected
  automatically, returning to the previous tab when it disappears (including when a collaborator's edit removes the
  table), fitted like the other rows; verified in the browser by the ribbon e2e spec: 0 px text
  shift entering and leaving a table, the header-row reason on Remove Row, the tab following a file switch, and the
  Table tab in the width sweep; remove `editor-table-context-toolbar.tsx` and its test,
  `apps/web/src/hooks/use-table-context.ts` and `apps/web/tests/hooks/use-table-context.test.tsx`, the `tableContext` prop
  from `editor-chrome.tsx`, `asciidoc-editor.tsx` and `theme-editor.tsx` (`tableContext={null}`), and the
  `jest.mock` of the deleted module in `apps/web/tests/components/editor/asciidoc-editor.test.tsx` and
  `asciidoc-editor-find.test.tsx`, updating `apps/web/tests/components/editor/asciidoc-editor-collab.test.tsx`; hiding the
  tab from read-only users is presentation only (research R4, R8, FR-010, FR-011, FR-006, SC-003, security constraint 7). Depends on
  T010, T014, T015.
**Checkpoint**: US1–US3 work independently.

---

## Phase 6: User Story 4 - Editor settings in the toolbar (Priority: P3)

**Goal**: a Settings tab with today's settings plus the per-account one-row/two-row choice; a gear for read-only users.

**Independent Test**: each setting takes effect and persists as today; the row choice persists to the account; viewers
see Go to Symbol, Refactor and the gear.

- [x] T017 [P] [US4] Add `packages/primitives/src/toolbar-rows.ts` (`ToolbarRowsValue`, `TOOLBAR_ROWS_VALUES`,
  `isToolbarRowsValue`) exported from `packages/primitives/src/index.ts`, following `preview-style.ts` (data-model §1,
  research R9).
- [x] T018 [US4] Add the `ToolbarRows` value object in `packages/domain/src/value-objects/editor/toolbar-rows.ts`
  (following `PreviewStyle`: `parse` returning a `Result` with `ValidationError` outside the set, `default()` = 2),
  `EditorPreferences.toolbarRows` (data-model §1) as the entity's last defaulted constructor parameter, the parse and
  merge in `packages/domain/src/use-cases/settings/save-editor-preferences.ts`, and the default in the get use case
  (research R9, security constraint 1). Depends on T017.
- [x] T019 [US4] Add `toolbarRows Int @default(2)` to `packages/db/prisma/schema.prisma`, then run `prisma migrate dev` and fold
  the SQL into `packages/db/prisma/migrations/0_init/migration.sql` (deleting the generated directory); the user
  authorised this without a further ask while the project is pre-version-1. Non-functional task (research R9). Depends on T018.
- [x] T020 [US4] Map `toolbarRows` in `packages/infrastructure/src/persistence/user/prisma-editor-preferences.repository.ts`
  (upsert create/update, and `toDomain` through `ToolbarRows.parse` falling back to `default()`), proved by a round trip,
  a column-default case and an out-of-set row read as 2 in its integration test (data-model §1
  `EditorPreferences.toolbarRows`). Depends on T019.
- [x] T021 [US4] Add `toolbarRows?: ToolbarRowsValue` to `packages/shared/src/dtos/editor-preferences.dto.ts` and to
  `apps/api/src/routes/auth/me/editor-preferences.ts` (schema `enum: [...TOOLBAR_ROWS_VALUES]`, body type, mapping, GET
  field, a one-line reason for no rate limit beside the route); route tests: GET default 2, PUT 1 persists, omitted keeps
  the stored value, `3`/`0`/`1.5`/`"two"` → 400 with nothing stored, `"2"` → stored as the number 2, a caller only ever
  reads and writes their own record (contracts/editor-preferences-api.md, security constraints 1–3). Depends on T018.
- [x] T022 [US4] Add `toolbarRows` to `apps/web/src/hooks/use-editor-preferences.ts` (`EditorPrefs`, `DEFAULT_PREFS`,
  local-storage and GET-merge validation through `isToolbarRowsValue` with fallback to 2, a synced setter), and update the
  hand-written hook doubles in `apps/web/tests/helpers/editor-preferences.ts`,
  `apps/web/tests/app/(dashboard)/dashboard/settings/editor-preferences-card.test.tsx`,
  `apps/web/tests/components/theme-editor/theme-editor.test.tsx`, `theme-editor-draft.test.tsx` and
  `apps/web/tests/components/editor/asciidoc-editor-collab.test.tsx` (data-model §1
  `EditorPrefs.toolbarRows`, security constraint 4). Depends on T016, T017 (both edit `asciidoc-editor-collab.test.tsx`).
- [x] T023 [P] [US4] Add a `layout` prop (`vertical` default, `horizontal`) to
  `apps/web/src/components/editor/editor-settings-panel.tsx`, with the non-AsciiDoc `EditorSettingsControl` and its tests in
  `apps/web/tests/components/editor/editor-settings-control.test.tsx` unchanged (research R10, FR-001, FR-013).
- [x] T024 [US4] Add the Settings tab to the ribbon, in the one group of tabs after Write and Insert (Table last): the settings controls plus a
  "Toolbar rows" radio (1 row / 2 rows), settings controls ranked and fitted like the other rows; thread `toolbarRows`
  from `apps/web/src/components/editor/asciidoc-editor.tsx` through `editor-chrome.tsx` as optional props defaulting to 2
  (the theme editor stays unchanged) and drive the fixed one-row
  layout of at most 82 px from it; verified in the browser by the ribbon e2e spec: the one-row
  layout, the switch and the Settings tab in the width sweep of both layouts, stubbing the preferences GET **and** PUT
  with `page.route` in every such test so the shared account is never written (research R5, R10, R11, FR-005, FR-006,
  FR-013, SC-001). Depends on T016, T022, T023.
- [x] T025 [US4] Give read-only users a tab row of Go to Symbol, Refactor and an "Editor settings" gear
  (`aria-expanded`, `aria-controls`) that shows a region of the same name holding the Settings row; no Write, Insert or
  Table tab, as presentation only; the read-only view verified in the browser by the ribbon e2e spec (contracts/ribbon-ui.md, FR-014, security constraint 7). Depends on T024.
- [x] T026 [US4] Remove the interim gear and surface from the AsciiDoc path of the ribbon now that Settings is a tab
  (research R10). Depends on T025.
- [x] T027 [US4] Update `apps/web/e2e/editor-line-wrap.spec.ts`, `apps/web/e2e/git-sync-demo.spec.ts` and
  `apps/web/e2e/demo/git-sync.demo.ts` to the Settings tab, and record in `apps/web/e2e/AGENTS.md` that `toolbarRows`
  must never be written to the shared account (research R11; non-functional test maintenance). Depends on T026.

**Checkpoint**: US1–US4 work independently.

---

## Phase 7: User Story 5 - Keyboard and assistive-technology use (Priority: P3)

**Goal**: three Tab stops through the toolbar, announced tabs, states and reasons (non-colour indicators and their
contrast are built and checked in T002 and T003).

**Independent Test**: keyboard-only and screen-reader passes over every tab.

- [x] T028 [US5] Complete the ribbon's keyboard and accessibility contract in
  `apps/web/src/components/editor/ribbon/editor-ribbon.tsx`: names and roles per contracts/ribbon-ui.md, unavailable
  actions focusable with their reason as description, focus order tab row → tools row → out, no focus trap in the
  Settings row; verified in the browser by the ribbon e2e spec by counting Tab stops and roving every row (FR-012, FR-016,
  SC-004). Depends on T016, T027.

**Checkpoint**: all stories complete.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [x] T029 [P] Confirm the app-wide indicator on the screens research R1 lists: their existing test suites pass
  unchanged, and the before/after appearance is checked on the dev stack in light and dark (non-functional review of
  T002 and T003's reach; FR-001, FR-017).
- [x] T030 [P] Document the `Toolbar` primitive and the roving rule in `apps/web/src/components/AGENTS.md`
  (non-functional).
- [x] T031 Walk through `specs/049-editor-ribbon/quickstart.md` on the dev stack in a real browser and record the result
  (non-functional).
- [x] T032 End-of-feature verification: `RUN_WASM=1 RUN_DOCKER=1 pnpm gate` with e2e (security scan included), then the
  `/code-review` loop until it returns no findings (Constitution §End-of-Feature Verification; non-functional).

---

## Implementation notes

Deviations from the tasks as written, and work discovered while implementing:

- T002: no `pressed` passthrough on `EditorToolbarButton`; the ribbon uses `Button`/`IconButton` directly and the old
  toolbar is deleted.
- T003: no ref passthrough on `SegmentedControl`; nothing needed it. Options gained opt-in `id` and `aria-controls`.
- T013, T016, T024, T025, T026 were built together, so no interim gear ever shipped.
- T023: instead of a `layout` prop, `editor-settings-panel.tsx` exports `FontSizeStepper` and `THEME_OPTIONS`, and the
  Settings tab renders them as ribbon items that fit like every other tool. The panel itself is unchanged for
  non-AsciiDoc files.
- The tab row fits by the same rule as the tools row: tab names become icons when narrow (Settings first).
- Found by the browser check: the editor panel could be dragged to 150 px, under the 240 px the ribbon is laid out
  for. The panel now has a 240 px floor (`lib/editor/editor-panel-min-size.ts`, decided with the user).
- Found by the browser check: the status bar's grammar readout could not wrap and overflowed a narrow editor (already
  on main, hidden by test timing). It now breaks between the indicator and the counts, and the narrow-layout e2e
  check waits for the readout.

Implementation review pass 1 (security clean; architecture three P2 and advisories, all fixed):

- The panel minimums live in one module (`PREVIEW_PANEL_MIN_SIZE`, `COMMENTS_PANEL_MIN_SIZE`), and the editor's cap is
  computed from them.
- `fontSizeSteps` in `editor-settings-panel.tsx` is the one owner of the font-size steps and their reasons, for the
  stepper and the More menu.
- The tab row measures the real Go to Symbol and Refactor buttons instead of reserving a fixed 68 px.
- Advisories: `activeInlineFormatSpans` made module-private, the tab icon hoisted into `TabIcon`, the rows value
  normalised once, `Toolbar` member docs as JSDoc, the test language reuses the cached test parser. Not changed:
  `shortcutLabel` shows Ctrl on macOS as the old toolbar did (pre-existing behaviour).

Implementation review pass 2 (security clean with one hardening note; architecture one P2 and advisories, all fixed):

- A viewer's settings row is fitted for the one line it is drawn on; before, a two-row preference made it fit for two
  lines and clip controls in a narrow panel (unit test added).
- The style shortcuts change nothing in a read-only editor (unreachable today, since a viewer's editor takes no focus).
- Advisories: the `toolbarRows` default's docs describe the row count only, `MoreAction.hint`'s doc names `reason`,
  an empty doc line and a repeated `py-1` removed.

Implementation review pass 3 (security clean; architecture one P1, one P2, one advisory):

- P1 fixed: the tools row's width followed a ref object, so a viewer's settings row (shown only once opened) was never
  measured, and the editor's stopped being measured when edit access changed. `useWidthOf` follows the element, kept
  in state by a callback ref (hook test added).
- P2 fixed, decided with the user after screenshots: the tab row had two tablists (writing tabs, Settings alone). It
  is now one group, Write, Insert, Settings, then Table when shown, with Go to Symbol and Refactor at the right. The
  spec (FR-013, US4) and `contracts/ribbon-ui.md` were updated to match.
- Advisory, not changed: the tab row's fit counts the tools row's group gap and padding, so tab names drop slightly
  early; harmless.

Implementation review pass 4 (security clean; architecture two P2 and one advisory, all fixed): the tab-order docs in
`editor-ribbon.tsx` and `ribbon-tools.ts` follow the single tab group; the ribbon's style buttons run
`toggleInlineFormat` (one path, with its read-only guard) instead of repeating it; `useElementWidth` and `useWidthOf`
share one measuring function.

End-of-feature code review (`/code-review`, after the full gate passed):

- Fixed: the heading and list tools left a cursor at the start of the line in front of the marker they inserted, so the
  title typed next landed before it (the list tools carried this from the old toolbar). Tests added.
- Changed, decided with the user: inside the Font size field, ArrowLeft/ArrowRight, Home and End move the caret instead
  of roving the toolbar (research R1 and `contracts/ribbon-ui.md` updated).
- Second pass, fixed with tests: a Select inside a toolbar no longer changes its value on ArrowLeft/ArrowRight, Home or
  End (they rove); a table action run after the document changed re-reads the table the cursor is in, and does nothing
  once it is gone, instead of rewriting the old range; the editor panel's floor is capped so the preview and comments
  keep their own minimums; a bare `== ` line counts as level 2, so choosing a level replaces it instead of stacking, and
  a `====` delimiter is never read as a heading; a selection of styled text with its marks toggles the style off; style
  entries in More tools show and announce their on-state, and heading entries the current level.
- Second pass, decided with the user: the Font size field trapped keyboard focus (arrows stayed in it, and Tab back
  into the row returned to it). Following the WAI-ARIA toolbar example, the size is now a spinbutton that is stepped,
  not typed (ArrowUp/ArrowDown by 1, Page Up/Page Down by 5), so the toolbar keeps its arrows, Home and End. It is
  drawn by a new `Stepper` (`components/ui`): − value + in one frame, at the height of the controls beside it. For
  one look across the app the same `Stepper` now draws the font size on the Settings page (was a drop-down of six
  sizes) and in the gear panel, and the zoom of the HTML and PDF previews (a joined `Select` between the steps). The
  ribbon's Theme and row choice moved to the row's 32 px height. Checked in a real browser, light and dark. Tests added.
- Third pass, fixed with tests: a viewer's settings row no longer offers the row choice (their row is always one line,
  and choosing would have saved a layout for projects they edit); the ribbon's heading level, pressed styles and table
  context also follow a syntax tree that finishes parsing after its time budget, not only cursor and text changes.
- Fourth pass, fixed with tests: the ribbon's cursor readout no longer parses the document on the main thread (before
  the background parse reaches the cursor it shows no heading or style, and the late tree updates it), so typing in a
  long document does not lag; the measuring row measures again when a control widens without a render, as when the web
  font arrives after the first measurement.
- Fifth pass, fixed with tests: choosing a heading level reads the markers written on the line, so markers a paragraph
  absorbs are replaced or removed instead of stacked; the line right after a closed listing block is no longer taken
  as inside it (the closing fence holds its line break), for the heading tool and for the style tools' on-state.
- Sixth pass (after the full gate passed): the Table tab's reasons follow an edit that keeps the table's length, such as
  a changed cell span (fixed, test added). The More menu's "an entry ran" flag became a ref, as in the other menus;
  the reported focus loss did not reproduce (Radix runs the entry in `flushSync`), so this is hardening only.
- Seventh pass: no findings. The full gate (`RUN_WASM=1 RUN_DOCKER=1 pnpm gate`, all ten jobs, e2e 331/331) passed on
  the commit before the sixth pass's two small fixes; after them the web suite (9421), lint, typecheck and the ribbon
  e2e spec passed.
- Fixed on this branch, outside the ribbon: the Dracula, Tomorrow, Espresso and High Contrast editor themes
  set variables nothing read since the highlighting rework, so their text took the app's light or dark palette on the
  theme's own background. Each theme now sets every colour token the editor and its find panel read (a test checks the
  list and contrast floors), and embedded source blocks no longer leak fixed dark colours.
- Gate 2 follow-up, asked by the user: the viewer's settings gear sets `aria-controls` only while its region is open
  (mounted), so it never points at a missing element. Test added.
- Gate 3 follow-up, asked by the user: `ToolbarRows` has `equals()`, as the value-object convention asks. Test added.

Polish results:

- T029: the fill-plus-underline indicator checked in a real browser, light and dark, on the editor (ribbon tabs, a
  pressed Bold, the preview's HTML/PDF switch) and the settings page (theme, editor theme, preview style). The screens'
  unit suites pass unchanged in the full web run.
- T031: quickstart steps 1–4, 6 and 7 are the ribbon e2e spec's cases and pass. Step 5 walked with a throwaway editor
  account: one row takes the toolbar from 114 px to 78 px and a second browser shows one row. Step 8: a theme YAML file
  shows no ribbon and keeps the standalone settings gear. Run on the isolated e2e stack, not `scripts/dev.sh`.

## Dependencies & Execution Order

- **Foundational (T001–T010)** blocks every story. T001–T007 run in parallel; T008 needs T007; T009 needs T005, T006,
  T008; T010 needs T006, T008.
- **US1 (T011–T014)** is the MVP and the host for every later story's ribbon work. T011 and T012 run in parallel.
- **US2** has no task of its own: Foundational builds it, T013 wires it, T014 verifies it.
- **US3 (T015–T016)**: T015 can start after Foundational; T016 needs US1.
- **US4 (T017–T027)**: the preference chain T017 → T018 → T019 → T020, with T021 after T018 and T022 after T017, plus
  T023, can run in parallel with US1–US3 because they touch no ribbon file; T022 waits for T016, which edits the same
  collab test. T024–T027 edit the ribbon and run
  after US3's T016.
- **US5 (T028)** last among the stories.
- **e2e spec order**: `editor-ribbon.spec.ts` is created by T014 and extended in sequence T016 → T024 → T025 → T028.
- **Polish (T029–T032)** last.

## Parallel Examples

```text
Foundational:  T001, T002, T003, T004, T005, T006, T007 together; then T008; then T009, T010
After T010:    T011, T012 (US1) | T015 (US3) | T017 → T018 → T019/T021 (US4) | T023; T022 after T016
```

## Implementation Strategy

1. Foundational, then US1: the ribbon replaces the strip with Write and Insert, headings and styles toggling (MVP; the
   old gear still works).
2. US2 is delivered inside US1. 3. US3: Table tab, strip removed. 4. US4: Settings tab and row choice.
5. US5: keyboard and contrast. 6. Polish and the full gate.

Each step leaves the editor working and its tests green.
