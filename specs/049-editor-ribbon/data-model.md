# Data Model: Editor Toolbar as a Ribbon

## 1. Toolbar row layout (persisted, per account)

One new field on the existing per-user `EditorPreferences` record. Nothing else is stored. The closed set is defined once
in `packages/primitives/src/toolbar-rows.ts` (`ToolbarRowsValue`, `TOOLBAR_ROWS_VALUES`, `isToolbarRowsValue`); every
row below derives from it.

| Layer | Field | Type | Default | Rule |
|---|---|---|---|---|
| Prisma `EditorPreferences` (`editor_preferences`) | `toolbarRows` | `Int` | `2` | column default 2, so existing rows read as two rows |
| Domain value object `ToolbarRows` | `value` | `ToolbarRowsValue` | `ToolbarRows.default()` = 2 | `parse(raw)` returns a `Result` failing with `ValidationError` outside the set, like `PreviewStyle` |
| Domain entity `EditorPreferences` | `toolbarRows` | `ToolbarRows` | `ToolbarRows.default()` | last constructor parameter, defaulted |
| Domain `SaveEditorPreferencesInput` | `toolbarRows?` | `number` | — | parsed with `ToolbarRows.parse`, a failure is the use case's `ValidationError` result; omitted ⇒ keep stored value, else default (existing merge rule) |
| Shared `EditorPreferencesDto` | `toolbarRows?` | `ToolbarRowsValue` | — | optional on the wire, like the other later fields |
| Web `EditorPrefs` | `toolbarRows` | `ToolbarRowsValue` | `2` | synced key (not in `CLIENT_ONLY_KEYS`); the local-storage read and the account GET merge each accept only `1` or `2`, anything else falls back to `2` |

Reading a stored value outside the set (only possible by a manual database edit) yields `ToolbarRows.default()`; the
repository maps through `ToolbarRows.parse` and falls back, so a bad row never fails a read.

Invariant: a preference never touches shared content (Principle VII); this one only changes the person's own toolbar.

## 2. Ribbon model (client only, not persisted)

**Tool**: `id`, `name` (today's label), `icon`, `markup` (shown in tooltip and menus), `shortcut` (binding id or fixed
text, optional), `tabs` (one or more of `write | insert | table | settings`; Link is on both Write and Insert), `group`, `nameRank` (lower drops its name first), `keepRank` (lower
moves to More first), and `run(view)`. Menu tools (Heading, Admonition) carry `entries`, each a tool without ranks.

**Ribbon state**: `selectedTab` (`write | insert | table | settings`), `previousTab` (restored when the Table tab
disappears), `settingsOpen` (read-only users), and the derived editor state from §3. Opening on Write each time is the
spec's assumption; nothing here is remembered across sessions.

**Fit result**: per tool `named | bare | more`, computed by `fitRibbon` from tool widths, available width and row count.

## 3. Editor-derived state (read from CodeMirror, re-rendered on change only)

One composite value, `ribbonEditorState(state)`, compared structurally (research R4); it parses the cursor line once
and derives all six styles from that parse:

| Value | Source | Used for |
|---|---|---|
| `tableContext` | existing `tableContextField` | Table tab presence and table tool availability |
| `headingLevel` (raw `=` count `1–6`, 0 = not a heading; research R2 table) | `headingLevelAt(state)` | Heading menu's selected mark (1–5), replace/remove |
| `activeFormats` (set of six styles) | `inlineFormatAt(state, f)` | pressed state, toggle-off |
