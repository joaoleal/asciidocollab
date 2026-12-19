# Research: Editor Toolbar as a Ribbon

Each entry records a decision, why it was taken, and what was rejected. Paths are relative to `apps/web/` unless they
start with `packages/` or `docs/`.

## R1. Tabs and toolbar rows: extend the UI kit, one roving primitive

**Decision**: add a roving-focus `Toolbar` primitive to `src/components/ui/toolbar.tsx` (`role="toolbar"`, one Tab stop;
ArrowLeft/ArrowRight/Home/End move focus across every focusable item inside it, in DOM order; `tabIndex` 0 on the current
item and -1 on the rest; disabled-with-reason items stay in the order; arrows are left alone while focus is in a text input such as the font size
field, where they move the caret). Both ribbon rows use it. The tab row is a
`Toolbar` holding `SegmentedControl kind="tabs"` plus the Go to Symbol and Refactor buttons, so the segmented control
needs no focus logic of its own. `EditorToolbarButton` gains a `pressed` passthrough to `IconButton`'s existing `pressed`
prop.

**Why**: the kit has no Tabs or Toolbar component and no roving behaviour (`left-panel-rail.tsx` and
`right-panel-rail.tsx` hand-roll it). FR-016 needs roving on two rows, and FR-018 says extend the kit rather than bypass
it. `Button` already forwards refs, `tabIndex` and `onKeyDown`, and already implements `pressed` and `disabledReason`
(focusable, `aria-disabled`, reason as tooltip), which covers FR-012 with no new code.

**Rejected**: a Radix Toolbar/Tabs dependency (a new dependency for behaviour that fits in one small hook); migrating
the two panel rails to the new hook (not needed by this feature; it can follow separately).

## R2. Heading replace and remove: one function, raw marker on the cursor line

**Decision**: a pure command `setHeadingLevel(state, level)` in `src/lib/codemirror/asciidoc-heading-toggle.ts`. It asks
the syntax tree whether the cursor line is a `DocumentTitle` or `Heading1`–`Heading5` node (grammar nodes already exist);
if so it replaces the raw `=` run and its space, or removes them when the level is the same; otherwise it inserts the
prefix as `insertLinePrefix` does today. The same module exposes `headingLevelAt(state)` for the menu's selected mark.

**Why**: the toolbar writes raw markers, so the raw level is what matters, not `computeHeadingLevels`' effective
level (which folds in `leveloffset`). Asking the syntax tree rather than a regex keeps lines inside listing and literal
blocks out of it, which is the spec's verbatim-block edge case, with no special case.

**Rejected**: a regex on the line text (would treat `== x` inside a listing block as a heading); reusing
`computeHeadingLevels` (whole-document walk per keystroke for a single-line question).

## R3. Inline style pressed state and toggle-off: one detection function

**Decision**: `inlineFormatAt(state, format)` in `src/lib/codemirror/asciidoc-inline-format.ts` resolves the main
selection with `syntaxTree(state).resolveInner(pos, -1)`, walks `.parent` to a `Bold`/`Italic`/`Monospace`/`Highlight`/
`Subscript`/`Superscript` node, and returns its range and marker length (constrained `*x*` vs unconstrained `**x**`) only
when the selection lies wholly inside the node's content. `toggleInlineFormat(view, format)` removes the markers when that
returns a range, and otherwise calls today's `wrapOrInsert`, so an unstyled selection keeps today's markup (FR-003).
The pressed state for all six styles comes from the same function.

**Why**: the grammar already parses these nodes (the tokenizer work in features 030/042). `isInVerbatimBlock` in
`asciidoc-list-continuation.ts` is the existing `resolveInner` + parent-walk pattern.

**Rejected**: regex scanning around the cursor (re-implements the tokenizer's boundary rules and drifts from it).

## R4. One editor-state bridge for table context and pressed states

**Decision**: generalize `src/hooks/use-table-context.ts` into `useEditorStateValue(view, select, equal)`, which keeps its
`updateListener`/WeakSet mechanics, and re-express `useTableContext` on top of it. The ribbon reads `tableContextField`,
`headingLevelAt` and the six `inlineFormatAt` results through it, re-rendering only when the selected value changes.

**Why**: one listener mechanism instead of two (DRY), and the equality check keeps typing from re-rendering the ribbon
(Principle XIII: no per-keystroke work beyond a cheap tree lookup at the cursor).

## R5. Fitting to the width: a pure layout function plus measurement

**Decision**: a pure function `fitRibbon(tools, available, widths, rows)` in `src/components/editor/ribbon/fit-ribbon.ts`
returns, for each tool, `named | bare | more`. It applies the spec's order: drop names one whole name-rank at a time,
then move tools to More by keep-rank, then restore names while they fit. Widths come from a hidden measuring row
rendered once per tab (labelled and bare widths per tool), and `available` from the existing `useElementWidth`. The
ribbon height is fixed per layout (FR-005), so fitting only ever changes widths.

**Why**: the algorithm is testable without layout in jsdom; real fitting is checked in a browser by the e2e width sweep
(R9). This is the algorithm the agreed design already uses, measured clean at 240–1440 px in both layouts.

**Rejected**: CSS-only overflow (container queries cannot move tools into a menu); measuring live by trial renders
(layout thrash on resize).

## R6. Tool definitions: one table, one owner

**Decision**: `src/components/editor/ribbon/ribbon-tools.ts` holds every tool once: id, name (today's label), icon,
shortcut binding id, markup shown in tooltips, name-rank, keep-rank, tab and group, and its command. The existing helpers
(`wrapOrInsert`, `insertSnippet`, `insertSnippetAt`, `insertSourceBlock`, `insertCaption`, `insertLinePrefix`) move
unchanged from `editor-toolbar.tsx` into `src/lib/codemirror/asciidoc-insert-commands.ts` so both the table and the
existing tests use one implementation. Heading 1–5 and the five admonitions become two menu tools whose entries are the
existing commands.

**Why**: tooltip text, More-menu entries and the row render from the same record (FR-015), so markup and names cannot
drift between the three places.

## R7. Shortcuts in tooltips follow the user's bindings

**Decision**: tooltips for Bold, Italic and Monospace read the current binding through `useKeyBindings('editor')`
instead of today's hard-coded "Ctrl+B" strings. Go to Symbol and Refactor keep their fixed strings, because their
shortcuts are not in the rebinding registry.

**Why**: FR-015 says the tooltip shows the shortcut; a hard-coded string is wrong after a user rebinds it on the
keyboard-shortcuts page.

## R8. Table tab: the strip's logic moves, unchanged

**Decision**: the action list and disabled-reason logic in `editor-table-context-toolbar.tsx` become a pure
`tableTools(context, tableText)` in `src/components/editor/ribbon/table-tools.ts`, keeping `dispatchOp`'s live re-read of
`tableContextField`. The strip component and its mount in `editor-chrome.tsx` are deleted (FR-011). The ribbon shows the
Table tab while `tableContext !== null && canEdit`, never selects it itself, and remembers the previous tab to return to
(FR-010).

## R9. Row layout preference: the existing editor-preferences path

**Decision**: `toolbarRows: 1 | 2`, default 2, added the way `minimapEnabled` was: entity constructor parameter (last,
defaulted, validated), `DEFAULT_TOOLBAR_ROWS` constant, save use case merge, Prisma column `toolbarRows Int @default(2)`,
repository mapping, `EditorPreferencesDto.toolbarRows?`, Fastify schema `{ type: 'integer', enum: [1, 2] }`, and the
web hook's `EditorPrefs`/`DEFAULT_PREFS`/storage validation/GET merge/setter (synced, not client-only). No audit entry,
matching the existing preference use cases.

**Migration**: the column change is folded into `packages/db/prisma/migrations/0_init/migration.sql` per `AGENTS.md`.
The architecture constitution requires asking the user before running any migrate command, so that task stops and asks.

**Rejected**: local-storage only (the user chose an account-level setting in clarify).

## R10. Settings tab reuses the settings panel

**Decision**: `EditorSettingsPanel`'s controls render in the Settings tab in a horizontal layout, plus a
`SegmentedControl kind="radio"` for 1 row / 2 rows. `EditorSettingsButton`/`EditorSettingsSurface` are removed from the
AsciiDoc path; `EditorSettingsControl` stays for non-AsciiDoc files (theme editor), unchanged. Read-only users get a gear
`IconButton` that shows the Settings row (FR-014).

## R11. Browser verification

**Decision**: one new Playwright spec, `e2e/editor-ribbon.spec.ts`, covers what jsdom cannot: the width sweep (240–1440
px, both layouts, no clipped or wrapped control, every action reachable, constant height), 0 px text shift entering and
leaving a table, the Tab-stop count, and the row preference persisting across a reload. It changes `toolbarRows`, so it
joins `PREFERENCE_SPECS` and restores the default. The specs that click the old controls (`editor-line-wrap`,
`git-sync-demo`, `editor-insert-source`, `editor-refactoring`, `print-preview`) and `e2e/demo/git-sync.demo.ts` are
updated to the ribbon. Contrast (SC-006) is checked from the design tokens in a unit test using the existing
`tests/lib/theme-tokens.ts` helper, as `tests/components/git/file-status-contrast.test.ts` does.

## R12. Out of scope, recorded

- The account settings page card (`editor-preferences-card.tsx`) does not gain the row choice; the spec places it in the
  Settings tab. The card's hand-written hook mock still needs the new field.
- Highlight, Subscript and Superscript gain no shortcuts.
- The Description List markup stays `:: `.
- No architecture-model change: `docs/architecture` models packages and ports, not web components, and the
  `EditorPreferencesRepository` port is unchanged.
