# Contract: ribbon accessibility and behaviour

What tests and screen readers rely on. Names are the accessible names.

- Container: `role="region"`, name "Editor toolbar". It is no longer itself a toolbar, because toolbars must not nest;
  `print-preview.spec.ts` changes its locator from the toolbar role to the region role.
- Tab row: a `role="toolbar"` named "Toolbar tabs", one roving set holding a `role="tablist"` and the Go to Symbol and
  Refactor buttons; tabs `role="tab"` named "Write", "Insert", "Table" (only while in a
  table and editable), "Settings"; the selected tab has `aria-selected="true"` and a visible underline.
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
- Read-only: no Write, Insert or Table tab; a button named "Editor settings" toggles the Settings row (the same name as
  today's gear, so existing selectors keep working for read-only views).
- Keyboard: Tab enters the tab row, Tab again enters the tools row, Tab again leaves; arrows, Home and End move inside a
  row.
