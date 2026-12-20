# Research: Editor Toolbar as a Ribbon

Each entry records a decision, why it was taken, and what was rejected. Paths are relative to `apps/web/` unless they
start with `packages/`, `docs/` or `scripts/`.

## R1. Tabs and toolbar rows: extend the UI kit, one roving primitive

**Decision**: add a roving-focus `Toolbar` primitive to `src/components/ui/toolbar.tsx` (`role="toolbar"`, one Tab stop).
It handles ArrowLeft/ArrowRight/Home/End with **one keydown listener on the container** (event delegation), moving focus
across every focusable item inside it in DOM order and keeping `tabIndex` 0 on the current item and -1 on the rest.
Delegation matters because `Button` drops `onKeyDown` while `disabledReason` or `busy` is set (`button.tsx:167-175`), so
per-item handlers would stop at an unavailable tool. The listener ignores events whose target is outside the
container's DOM, because React bubbles keydown out of portaled menus and selects. ArrowLeft/ArrowRight rove from every
item except a text field, which keeps them and Home/End for its caret; the arrows cannot leave a text field, so the
WAI-ARIA toolbar pattern allows one only as the last control. The Font size is therefore not a text field but a
`Stepper` whose value is a `role="spinbutton"` that is stepped, not typed, as in the APG's own toolbar example:
ArrowUp/ArrowDown by 1, Page Up/Page Down by 5, and the arrows, Home and End stay with the toolbar. (Changed after the
end-of-feature code review, decided with the user; the same `Stepper` now draws the font size on the Settings page and
the gear panel and the zoom of both previews.) Both
ribbon rows use it. The container owns the Tab order: it re-applies `tabIndex` (0 on the current item, -1 on the rest)
whenever its contents change (a `MutationObserver` on its subtree) and when focus enters it, so items mounted later (a
tool back from More, a tab switch, the Table tab, a Radix `Select` trigger or native input) never add a Tab stop.

The tab row is a `Toolbar` holding the tabs and the Go to Symbol and Refactor buttons as one roving set. Tabs use
**manual activation**: arrows move focus, Enter or Space selects (WAI-ARIA tabs pattern, manual variant).

The kit changes FR-016 to FR-018 need, each with tests under `tests/components/ui/`:

- `SegmentedControl`: the same underline on the selected option of every kind, app-wide; for `kind="tabs"`, only when the caller passes panel ids (opt-in, so the three existing tab switchers render the same
  attributes as today), per-option
  `id` and `aria-controls` so the tabpanel can be labelled by its tab, and `ref` passthrough (the `Toolbar` container
  sets `tabIndex`). It gains no key handling: arrow roving comes from an enclosing `Toolbar`, Enter/Space are native
  button activation, and switchers outside the ribbon keep today's keyboard behaviour.
- `Button`/`IconButton`: `pressed` keeps today's fill and gains an underline bar (`--primary`, 2 px), since today it is
  `bg-accent` only (1.1–1.4:1 against the bar, under 3:1). The underline follows `aria-pressed` only, not `aria-expanded`
  (which shares the pressed colour today), so open menu triggers do not gain it. **App-wide by decision** (spec
  clarification): every pressed `Button` and the selected option of every `SegmentedControl`, whatever its kind
  (`tabs`, `toggle`, `radio`), gets it. Affected screens today: `asciidoc-preview.tsx`, `pdf-preview-panel.tsx`,
  `editor/search-view.tsx`, `review/reaction-bar.tsx`, `review/task-panel.tsx`, `show-includes-control.tsx` (pressed
  buttons); `editor/panel-view-tabs.tsx`, `review/comment-rail.tsx`, `review/task-panel.tsx` (tabs);
  `app-theme-card.tsx`, `editor-preferences-card.tsx`, `git/changed-file-diff.tsx`, `git/file-list.tsx`,
  `preview-mode-toggle.tsx`, `preview-style-control.tsx` (toggles); `grammar/grammar-scope-toggle.tsx` and the ribbon's
  "Toolbar rows" (radio). Unchanged: `RailTab` (another component) and the avatar picker's `Pressable` tiles, which
  already show selection with a `border-primary` outline.
- `DropdownMenu`: a checkable item (`DropdownMenuCheckboxItem`/radio item from the Radix primitive already wrapped) for
  the Heading menu's current level, and a secondary-text slot for the markup shown beside each entry.
- `EditorToolbarButton`: a `pressed` passthrough.

**Why**: the kit has no Toolbar component and no roving behaviour (`left-panel-rail.tsx` and `right-panel-rail.tsx`
hand-roll it). `Button` already implements `pressed` and `disabledReason` (focusable, `aria-disabled`, reason as tooltip),
which covers FR-012 once the indicator is added.

**Principle IV**: `@radix-ui/react-toolbar` was considered, being from the mandated component family. Its roving group
covers only its own item components; one Tab stop for a row that mixes a tablist, a Radix `Select` trigger, a number
input and plain buttons needs a container-level handler anyway, and Radix Tabs inside it would bring a second, nested
roving group (a second Tab stop, breaking SC-004). No maintained asset fits, so the kit is extended with a small
first-party primitive. `ponytail:` the two panel rails keep their hand-rolled roving for now; moving them onto
`Toolbar` is a separate change.

## R2. Heading replace and remove: one function, raw marker count on the cursor line

**Decision**: a pure command `setHeadingLevel(state, level)` in `src/lib/codemirror/asciidoc-heading-toggle.ts`, with
`headingLevelAt(state)` returning the **raw `=` count** of the cursor line (0 when it is not a heading). The syntax tree
decides whether the line is a heading; the count comes from this fixed node table (grammar,
`asciidoc-block-token-logic.ts:324-332`):

| Node | `=` count | Menu entry |
|---|---|---|
| `DocumentTitle` | 1 | Heading 1 |
| `Heading1` | 2 | Heading 2 |
| `Heading2` | 3 | Heading 3 |
| `Heading3` | 4 | Heading 4 |
| `Heading4` | 5 | Heading 5 |
| `Heading5` | 6 | none (not in the menu) |

The menu's "Heading N" writes N `=`, as today. On a heading line, choosing a level different from the count replaces the
marker (a 6-`=` line is replaced like any other); choosing the same count removes the marker and its space. On any
other line it inserts the prefix as `insertLinePrefix` does today.

Recorded case: a marker with no title text (`== `) is not a heading in AsciiDoc or in the grammar, so choosing a level
there inserts again, as today; the menu marks no level on such a line.

**Why**: the toolbar writes raw markers, so the raw count is what matters, not `computeHeadingLevels`' effective level
(which folds in `leveloffset`). Asking the syntax tree keeps lines inside listing and literal blocks out, which is the
spec's verbatim-block edge case, with no special case.

**Rejected**: a regex on the line text (would treat `== x` inside a listing block as a heading); reusing
`computeHeadingLevels` (whole-document walk per keystroke for a single-line question).

## R3. Inline style pressed state and toggle-off: one owner, also behind the keyboard shortcuts

**Premise corrected**: the grammar parses `Bold`, `Italic`, `Monospace`, `Highlight`, `Subscript` and `Superscript` only
on the first line of a paragraph, list item, table row or admonition paragraph. Paragraph continuation lines
(`ParagraphContinuation { paragraphLineToken }`), delimited-block bodies (`blockBody { bodyLine* }`), heading and
block-title text are opaque tokens, and Bold/Italic/Monospace are single tokens with no nested nodes. Reading the
document tree alone would miss most real text.

**Decision**: `inlineFormatAt(state, format)` in `src/lib/codemirror/asciidoc-inline-format.ts`:

1. Returns nothing when the cursor is in a verbatim block: listing, literal, passthrough or comment, plus `StemBlock`.
   Today's `isInVerbatimBlock` in `asciidoc-list-continuation.ts` is module-private and also counts tables (where list
   continuation must stop but inline styles do parse), so its four verbatim kinds move to an exported predicate in
   `src/lib/codemirror/asciidoc-verbatim.ts`; list continuation composes it with its table kinds, its behaviour
   unchanged. The inline-format module adds `StemBlock` itself, so list continuation does not change inside STEM
   blocks (out of this feature's scope). Table cells therefore toggle like any other text.
2. Takes the main selection's line, strips a leading heading marker, block-title dot or list marker so only its inline
   text remains, and **parses that text alone with the same AsciiDoc Lezer parser**. A lone line parses as a
   first paragraph line, so the grammar's boundary-aware inline tokens apply to every line, with one owner for the
   rules and no regex.
3. Finds the innermost of the six nodes containing the selection; for nesting (`_*x*_`), re-parses the found node's
   inner text the same way, so an inner style is seen inside an outer one.
4. Returns the span and marker length (constrained `*x*` or unconstrained `**x**`) only when the selection lies wholly
   inside the content.

`ponytail:` a styled span that crosses a line break is not detected; pressing the style there wraps, as today.

`toggleInlineFormat(view, format)` removes the markers when `inlineFormatAt` returns a span, otherwise wraps as today.
The ribbon's tool runner returns focus to the editor after every command (heading, style, insert, table), as today's
buttons do; the keyboard path keeps focus where it already is.
It becomes **the single owner of inline wrapping**: `formatCommands['editor:bold' | 'editor:italic' | 'editor:code']` in
`asciidoc-format-keymap.ts` call it, so Ctrl+B on bold text removes bold just as the ribbon does, and today's
`wrapOrInsert` is replaced by it (wrapping keeps `wrapWith`'s existing behaviour). `asciidoc-format-keymap.ts` and its
test are in scope. The pressed state for all six styles comes from the same function.

**Rejected**: regex scanning around the cursor (re-implements the tokenizer's boundary rules and drifts from them);
narrowing FR-009 to first lines (most bold text sits on continuation lines; SC-005 has no exceptions).

Recorded in the spec's assumptions: because the shortcuts and the tools share one command, Ctrl+B, Ctrl+I and Ctrl+`
also toggle off inside styled text.

## R4. One editor-state bridge, one composite ribbon state

**Premise corrected**: `use-table-context.ts` guards its listener with a module-level `WeakSet<EditorView>`, so a second
selector on the same view would never install, and the listener captures the first hook instance's ref.

**Decision**: one pure function `ribbonEditorState(state)` returns `{ tableContext, headingLevel, activeFormats }`,
compared structurally. `src/hooks/use-ribbon-editor-state.ts` subscribes with `useSyncExternalStore` to a per-view
subscriber set kept in a `WeakMap<EditorView, Set<() => void>>`, fed by one `updateListener` installed once per view. The
ribbon is the **only reader of table context**: `useTableContext` and the `tableContext` prop are removed from
`AsciidocEditor` and `EditorChrome` (`asciidoc-editor.tsx:698,906`).

**Why**: one listener and one owner (DRY); structural equality keeps typing from re-rendering the ribbon (Principle
XIII: per-update work is one tree lookup at the cursor plus one parse of the cursor line, from which
`ribbonEditorState` derives all six styles; nesting re-parses only the found span).

## R5. Fitting to the width: a pure layout function plus measurement

**Decision**: a pure function `fitRibbon(tools, available, widths, rows)` in `src/components/editor/ribbon/fit-ribbon.ts`
returns, for each tool, `named | bare | more`. It applies the spec's order: drop names one whole name-rank at a time,
then move tools to More by keep-rank, then restore names while they fit. The same function fits the tab row: below its
width, tab labels shorten and Settings becomes its icon (spec edge case). **Every tab fits by the same rule**, including
Table and Settings, so FR-006 holds on all of them: table actions and settings controls carry name- and keep-ranks
like the writing tools. An overflowed table action appears in More tools with its unavailable reason; overflowed
settings appear as menu entries (toggles as checkable entries, Theme and Toolbar rows as single-choice lists, font size
as Decrease and Increase entries). The Font size stepper keeps the highest keep-rank. Widths come from a measuring row rendered once
per tab, which is `inert` and `aria-hidden`, renders no tooltips, is outside the accessibility tree, and is rendered
outside the "Editor toolbar" region (a sibling inside a zero-size `overflow: hidden` wrapper, so it adds no scrollable overflow to the editor pane), so it neither duplicates accessible names,
adds Tab stops, nor counts as overflow in the region (`print-preview.spec.ts`'s `misfits` check stays as it is). `available` comes from the existing `useElementWidth`. Open menus close
when the available width changes (spec edge case). The ribbon height is fixed per layout (FR-005), so fitting only ever
changes widths.

**Why**: the algorithm is testable without layout in jsdom; real fitting is checked in a browser by the e2e width sweep
(R11).

**Rejected**: CSS-only overflow (container queries cannot move tools into a menu); measuring live by trial renders
(layout thrash on resize).

## R6. Tool definitions: one table, one owner

**Decision**: `src/components/editor/ribbon/ribbon-tools.ts` holds every tool once: id, name (today's label), icon,
shortcut binding id, markup shown in tooltips, name-rank, keep-rank, the tabs it appears on (Link is on Write and
Insert, from one record) and group, and its command. Table actions carry ranks but no markup: they rewrite the table
rather than write markup, so their tooltip is name plus any reason (FR-015 as amended). The insert helpers
(`insertSnippet`, `insertSnippetAt`, `insertSourceBlock`, `insertCaption`, `insertLinePrefix`) move unchanged from
`editor-toolbar.tsx` into `src/lib/codemirror/asciidoc-insert-commands.ts`; inline wrapping goes to
`toggleInlineFormat` (R3) instead of a third copy. Because the tool table needs commands for all six styles, the
heading and inline-format modules (R2, R3) are built in the foundational phase, before the tool table. Heading 1–5 and the five admonitions become two menu tools whose
entries are the existing commands.

**Tests move with the code**: every assertion in `tests/components/editor/editor-toolbar.test.tsx` (about 25 tests) and
`editor-table-context-toolbar.test.tsx` (about 14) is migrated while green to
`tests/lib/codemirror/asciidoc-insert-commands.test.ts`, `tests/components/editor/ribbon/table-tools.test.ts` and the
ribbon component tests, and only then are the old files deleted. No assertion is dropped; they are the regression net
for FR-003.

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
(FR-010). Because table context comes from the view the ribbon is given (R4), opening another file re-derives it from
that file's cursor (spec edge case), and a collaborator's edit that removes the table clears it on the next update.

## R9. Row layout preference: the existing editor-preferences path, one closed set

**Decision**: the closed set lives once in `packages/primitives/src/toolbar-rows.ts`: `ToolbarRowsValue = 1 | 2`,
`TOOLBAR_ROWS_VALUES`, `isToolbarRowsValue`, exactly as `preview-style.ts` does for preview styles. Every layer derives
from it:

- domain: a `ToolbarRows` value object in `value-objects/editor/toolbar-rows.ts` following `PreviewStyle` (`parse`
  returning a `Result` with `ValidationError` outside the set, `default()` = 2, `.value`); the entity's last, defaulted
  constructor parameter of that type; the save use case parses the input (a failure is its `ValidationError` result)
  and merges as for the other fields. Infrastructure maps the Prisma `Int` through `ToolbarRows.parse` and falls back
  to `default()` for an out-of-set row, so no type assertion is needed and a bad row never fails a read;
- db: `toolbarRows Int @default(2)`; infrastructure: repository mapping through `ToolbarRows.parse` with the default fallback;
- shared: `EditorPreferencesDto.toolbarRows?: ToolbarRowsValue`;
- api: schema `{ type: 'integer', enum: [...TOOLBAR_ROWS_VALUES] }`, body type and mapping, GET field;
- web hook: `EditorPrefs`, `DEFAULT_PREFS`, storage and GET-merge validation through `isToolbarRowsValue`, a synced
  setter (not in `CLIENT_ONLY_KEYS`).

**Audit**: no `AuditLog` entry, an accepted deviation from the `AGENTS.md` rule, inherited from the existing preference
use cases, none of which audit (recorded in the plan's Complexity Tracking).

**Migration**: the column change is folded into `packages/db/prisma/migrations/0_init/migration.sql` per `AGENTS.md`. The
architecture constitution asks for approval before any migrate command; the user gave it for this pre-version-1 period,
covering both `prisma migrate dev` and the `0_init` edit.

**Rejected**: local-storage only (the user chose an account-level setting in clarify); restating `1 | 2` per package
(cross-package duplication, architecture constitution blocking rule).

## R10. Settings tab: one controls component, two layouts

**Superseded in implementation** (see tasks.md, Implementation notes): instead of a `layout` prop,
`editor-settings-panel.tsx` exports `FontSizeStepper`, `fontSizeSteps` and `THEME_OPTIONS`, and the Settings tab renders
them as ribbon items fitted like every other tool, so there is still one owner of each control. The original decision
follows for the record.

**Decision**: `EditorSettingsPanel` gains a `layout` prop: `vertical` (today, the default) or `horizontal` (the
ribbon's Settings row), so there is one set of controls and no near-duplicate component. The non-AsciiDoc
`EditorSettingsControl` keeps rendering the vertical layout and is asserted unchanged (FR-001); its tests for
`EditorSettingsButton`/`EditorSettingsSurface` stay with it, since that control still uses them. The ribbon's Settings row
adds the "Toolbar rows" `SegmentedControl kind="radio"`, which appears only there. `EditorSettingsButton`/
`EditorSettingsSurface` leave the AsciiDoc path. Read-only users get a gear `IconButton` named "Editor settings" that
shows the Settings row in a region of the same name below the tab row; the toolbar grows while it is open, as today's
panel does (spec assumption). `toolbarRows` is threaded from `useEditorPreferences` in `asciidoc-editor.tsx` through
`EditorChrome` like the other preferences, as optional `toolbarRows?`/`setToolbarRows?` props (like `blameEnabled?`),
read only on the AsciiDoc path and defaulting to 2, so the theme editor, `EditorChrome`'s other host, stays unchanged.

**Why**: one set of controls, so the two settings surfaces cannot drift (the risk `editor-settings-control.tsx:12-13`
warns about).

## R11. Browser verification

**Decision**: one new Playwright spec, `e2e/editor-ribbon.spec.ts`, covers what jsdom cannot: the width sweep (240–1440
px, both layouts: no clipped or wrapped control, every action reachable, constant height, tab row shortening at the
narrow end, an open menu closing on resize), 0 px text shift entering and leaving a table, the Table tab following a file
switch, the Tab-stop count (SC-004), and the activation counts of SC-002.

**Shared-account safety**: every spec signs in as one shared account, and `toolbarRows` decides which tools sit in the
row, so flipping it would break any concurrently running spec that clicks a tool. The spec therefore **never writes
`toolbarRows` to the account and never depends on its stored value**: every ribbon test stubs
`GET /auth/me/editor-preferences` with `page.route` (`route.fetch()`, then `toolbarRows` set to the 1 or 2 the test
needs), satisfying `e2e/AGENTS.md` rule 1 (a test that depends on a value seeds it), and **every test that stubs the GET
also stubs the PUT**, because the hook saves a full snapshot on any
setting change and an unstubbed PUT would carry `toolbarRows: 1` to the shared account; the switch is checked by
asserting that stubbed PUT's body. Persistence itself is proved
by the API route tests (`app.inject`) and the Prisma repository integration test. The spec is therefore not a
`PREFERENCE_SPECS` member; `e2e/AGENTS.md` records that `toolbarRows` must never be written to the shared account.

The specs that click the old controls (`editor-line-wrap`, `git-sync-demo`, `editor-insert-source`, `print-preview`)
and `e2e/demo/git-sync.demo.ts` are updated to the ribbon. `editor-refactoring` and `editor-refactoring-collab` find
the Refactor button by name, which the ribbon keeps, so they stay as they are and must keep passing. Contrast (SC-006) is
checked from the design tokens in a unit test using the existing `tests/lib/theme-tokens.ts` helper, as
`tests/components/git/file-status-contrast.test.ts` does.

## R12. Out of scope, recorded

- The account settings page card (`editor-preferences-card.tsx`) does not gain the row choice; the spec places it in the
  Settings tab. The card's hand-written hook mock still needs the new field.
- Highlight, Subscript and Superscript gain no shortcuts.
- The Description List markup stays `:: `.
- No architecture-model change: `docs/architecture` models packages and ports, not web components, and the
  `EditorPreferencesRepository` port is unchanged.
