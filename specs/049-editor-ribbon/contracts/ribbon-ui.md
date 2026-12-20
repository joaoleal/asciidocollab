# Contract: ribbon accessibility and behaviour

What tests and screen readers rely on. Names are the accessible names.

- Container: `role="region"`, name "Editor toolbar". It is no longer itself a toolbar, because toolbars must not nest;
  `print-preview.spec.ts` changes its locator from the toolbar role to the region role.
- Tab row: a `role="toolbar"` named "Toolbar tabs", one roving set holding one `role="tablist"` named "Editor tabs"
  and, at the right, the Go to Symbol and Refactor buttons; tabs `role="tab"` in the order "Write", "Insert",
  "Settings", "Table" (Table last, only while in a table and editable, so the others never move); the selected tab has
  `aria-selected="true"` and a visible underline.
- Tools row: a `role="tabpanel"` labelled by the selected tab, containing one `role="toolbar"` named after it (for
  example "Write tools").
- Go to Symbol and Refactor: buttons in the tab row with today's names, on every tab.
- Each tool: a button named by today's label; tooltip "Name · shortcut · markup". Toggles carry `aria-pressed`.
  Unavailable tools carry `aria-disabled="true"` and the reason as their description.
- Menus: "Heading" and "Admonition" menu buttons (`aria-haspopup="menu"`); entries named "Heading 1"…"Heading 5" and
  "NOTE"…"CAUTION"; the current heading level is `aria-checked="true"`.
- More menu: a button named "More tools", listing each overflowed tool by name with its markup. An overflowed menu
  tool (Heading, Admonition) appears flattened as its entries ("Heading 2", "TIP"), so every action in More is one
  activation away (SC-002).
- Settings: "Decrease font size", "Increase font size", "Font size", "Theme", "Soft Wrap", "Text preview", "Blame" (kept
  names), plus a radio group "Toolbar rows" with "1 row" and "2 rows".
- Read-only: no Write, Insert or Table tab; the tab row holds Go to Symbol, Refactor and a button named "Editor
  settings" (`aria-expanded`, `aria-controls`) that shows and hides a region named "Editor settings" holding the Settings
  row (the gear keeps today's name, so existing selectors keep working for read-only views).
- Keyboard: Tab enters the tab row, Tab again enters the tools row, Tab again leaves; ArrowLeft/ArrowRight, Home and End
  move inside a row; inside a text field (the Font size field) Home, End and the arrows move its caret, an arrow at the
  edge of the text moves on to the next control, ArrowUp/ArrowDown change the value, and Tab leaves it, so no control
  traps focus (changed after the code review, decided with the user).
- Every ribbon command returns focus to the editor after it runs, as today's buttons do.
- Overflow on every tab: the Table and Settings rows fit like the others; an overflowed table action appears in More
  tools with its reason; overflowed settings appear as menu entries (toggles as checkable entries, Theme as a
  single-choice list, font size as Decrease and Increase entries, Toolbar rows as a single-choice pair).
