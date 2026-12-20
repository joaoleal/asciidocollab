# Quickstart: verifying the editor ribbon

Run against the dev stack (`scripts/dev.sh`), signed in as an editor, with an AsciiDoc file open.

1. **Width**: drag the editor/preview divider from widest to narrowest (about 240 px). The toolbar never wraps, never
   clips, and keeps one height; names disappear first, then tools move into "More tools".
2. **Headings**: on `== Title`, choose Heading 3 → `=== Title`; choose Heading 3 again → `Title`.
3. **Styles**: put the cursor inside `*bold*`; Bold shows pressed; press it → `bold`.
4. **Table**: move the cursor into a table. A Table tab appears, the text does not move; on the header row, Remove Row
   is unavailable and says why. Leave the table: the tab goes away.
5. **Settings**: open Settings, switch to "1 row"; reload in another browser and sign in: still one row.
6. **Read-only**: open as a viewer: the tab row holds Go to Symbol, Refactor and the Editor settings gear; the gear
   shows the Settings row; no Write/Insert/Table.
7. **Keyboard**: Tab into the toolbar; 3 Tab presses get past it; arrows move inside each row.
8. **Theme file**: open a theme YAML file: the old settings control is unchanged.

Automated: `cd packages/primitives && npx jest`, `pnpm --filter @asciidocollab/web test`, `cd packages/domain && npx jest`,
`cd packages/infrastructure && npx jest`, `pnpm --filter @asciidocollab/api test`, and
`npx playwright test editor-ribbon` in `apps/web` (see the `quality-gate` skill for the e2e stack).
