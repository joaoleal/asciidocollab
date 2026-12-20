# Feature Specification: Editor Toolbar as a Ribbon

**Feature Branch**: `049-editor-ribbon`

**Created**: 2026-12-19

**Status**: Draft

**Input**: User description: "Replace the AsciiDoc editor's formatting toolbar with a tabbed ribbon: Write, Insert, Settings and a contextual Table tab; two rows of tools by default; never wraps or clips at any editor width; heading and text-style actions toggle; tooltips show the markup; one Tab stop per row. Only the editor toolbar changes."

## Context

Today the editor's toolbar is one strip of about 35 icon buttons. In a narrow editor panel it wraps onto several rows: at 520 px, the editor's share of a laptop screen with files and preview open, it is four rows and 137 px tall. The buttons carry no names, the table tools open a second strip that pushes the text down whenever the cursor enters a table, and the editor settings live behind a gear in a separate panel.

Only the editor toolbar changes. The project header, Git controls, export, side panels, preview, and the settings control shown for non-AsciiDoc files stay as they are.

## Clarifications

### Session 2026-12-19

- Q: Should the tool area always use two rows, or should each person choose between one and two rows? → A: Each person chooses in the Settings tab; two rows is the default, and the choice is saved to the account like the other editor settings.
- Q: Should the non-colour indicator for pressed buttons and selected tabs appear only in the ribbon, or everywhere the app shows those states? → A: Everywhere: the shared pressed-button and tab-switcher styles keep today's fill and gain an underline, after the user reviewed the change on the real screens.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Find and use formatting tools in any editor width (Priority: P1)

An author writing AsciiDoc picks a formatting or insert action from a toolbar organised into a **Write** tab (headings, text styles, lists, link) and an **Insert** tab (tables, images, captions, admonitions, blocks, links, cross-references, footnotes). However narrow the editor panel is, the toolbar keeps the same height and never wraps or cuts anything off: tool names disappear first, then the least-used tools move into a "More" menu that lists them by name. Hovering or focusing any tool shows its name, its keyboard shortcut, and the AsciiDoc markup it writes.

**Why this priority**: it is the reason for the change. It replaces today's wrapping strip and must keep every existing action reachable; without it nothing else in this feature has a home.

**Independent Test**: open an AsciiDoc file, use each tab's actions at several editor widths (including a very narrow one), and confirm each inserts the same markup as today, the toolbar height never changes, and every action is reachable either in the row or in the More menu.

**Acceptance Scenarios**:

1. **Given** an AsciiDoc file open for editing, **When** the author chooses Insert → Admonition → TIP, **Then** a TIP admonition block is inserted at the cursor exactly as today's TIP button inserts it.
2. **Given** an editor panel 520 px wide, **When** the toolbar is shown, **Then** it occupies at most 116 px of height in the two-row layout and no Write or Insert tool has moved into More tools.
3. **Given** an editor panel 240 px wide, **When** the author opens the More menu, **Then** every tool not shown in the row is listed there with its name and markup, and choosing one performs the action.
4. **Given** the author widens the panel, **When** space allows, **Then** tools return from the More menu and names reappear.
5. **Given** any tool, **When** the author hovers or focuses it, **Then** a tooltip shows its name, its shortcut if it has one, and the markup it writes.
6. **Given** the Write or Insert tab, **When** the toolbar is shown, **Then** Go to Symbol and Refactor are available on every tab.

---

### User Story 2 - Headings and text styles show and switch their state (Priority: P2)

Choosing a heading level on a line that is already a heading replaces its level instead of adding a second marker; choosing the same level again turns the line back into body text. Bold, Italic, Monospace, Highlight, Subscript and Superscript show as pressed when the cursor or selection is inside text with that style, and pressing them there removes the style.

**Why this priority**: today choosing Heading 3 on a heading produces `=== == Title`, and pressing Bold on bold text adds more asterisks. A ribbon with a Heading menu and pressed states promises the opposite, so the behaviour has to match it.

**Independent Test**: on a heading, choose each level and the current level again; inside bold text, press Bold; confirm the source text after each step.

**Acceptance Scenarios**:

1. **Given** the line `== Daily checks`, **When** the author chooses Heading 3, **Then** the line becomes `=== Daily checks`.
2. **Given** the line `=== Daily checks`, **When** the author chooses Heading 3 again, **Then** the line becomes `Daily checks`.
3. **Given** the Heading menu is open on a heading line, **Then** the line's current level is marked as selected.
4. **Given** the cursor inside `*daily checks*`, **When** the toolbar is shown, **Then** Bold shows as pressed; **When** the author presses Bold, **Then** the text becomes `daily checks` and Bold is no longer pressed.
5. **Given** plain selected text, **When** the author presses Bold, **Then** the text is wrapped in bold markup as today.

---

### User Story 3 - Table tools appear only while working in a table (Priority: P2)

While the cursor is inside an AsciiDoc table, a **Table** tab appears in the toolbar holding today's table actions (add and remove rows and columns, move a column, format the table). It never opens by itself, so the text does not move when the cursor enters or leaves a table. An action that cannot apply says why, for example "Cannot remove the header row". When the cursor leaves the table the tab disappears, and if it was open the toolbar returns to the tab used before.

**Why this priority**: it removes the second table strip that today shifts the text whenever the cursor crosses a table edge, and it keeps the table tools within the same toolbar height.

**Independent Test**: move the cursor into and out of a table, open the Table tab, run each action, and confirm the text never shifts and each action edits the table as today.

**Acceptance Scenarios**:

1. **Given** the cursor outside any table, **Then** no Table tab is shown.
2. **Given** the cursor moves into a table, **Then** a Table tab appears, the current tab stays selected, and the editor text does not move.
3. **Given** the Table tab is open and the cursor is on the header row, **Then** Remove Row is shown as unavailable and its tooltip says why.
4. **Given** the Table tab is open, **When** the cursor leaves the table, **Then** the tab disappears and the toolbar shows the tab used before the Table tab.
5. **Given** a table action, **When** it runs, **Then** it edits the table exactly as today's equivalent table button does.

---

### User Story 4 - Editor settings in the toolbar (Priority: P3)

The editor settings (font size, editor theme, soft wrap, text preview, blame) and a new choice between one and two rows of tools move from the gear panel into a **Settings** tab, after Write and Insert in the same group of tabs. People who can only read a file get no Write, Insert or Table tab; a gear button opens the same Settings row for them.

**Why this priority**: it removes a separate panel and keeps all editor controls in one place, but the settings already work today, so it adds convenience rather than new capability.

**Independent Test**: change each setting from the Settings tab as an editor and as a read-only viewer, and confirm each takes effect and persists as today.

**Acceptance Scenarios**:

1. **Given** the Settings tab, **When** the author increases the font size, **Then** the editor text grows and the size persists as today.
2. **Given** soft wrap is on, **Then** its control shows a check mark and a visible on-state; turning it off unwraps long lines.
3. **Given** a user who can only read the file, **When** the editor opens, **Then** no Write, Insert or Table tab is shown, and a gear button opens the Settings row.
4. **Given** a non-AsciiDoc file such as a theme file, **When** it is open, **Then** its existing settings control is unchanged.
5. **Given** the two-row default, **When** the author chooses one row in the Settings tab, **Then** the tools area switches to one row at once, and the choice still applies after signing in from another browser.

---

### User Story 5 - Keyboard and assistive-technology use (Priority: P3)

Keyboard users reach the toolbar with few Tab presses: each toolbar row is one Tab stop, and the arrow keys, Home and End move within it. Screen readers announce the tabs as tabs, the selected tab, pressed states, and why an action is unavailable.

**Why this priority**: today a keyboard user passes about 35 Tab stops to get past the toolbar; the ribbon must not regress accessibility while it changes the layout.

**Independent Test**: navigate the toolbar with the keyboard only and with a screen reader, and confirm stops, announcements and focus order.

**Acceptance Scenarios**:

1. **Given** focus before the toolbar, **When** the user presses Tab, **Then** focus lands on the tab row; one more Tab moves to the tools row; another leaves the toolbar.
2. **Given** focus in a toolbar row, **When** the user presses the arrow keys, Home or End, **Then** focus moves within that row only.
3. **Given** an unavailable action, **When** it receives focus, **Then** it stays focusable and announces why it is unavailable.
4. **Given** the selected tab or a pressed style, **Then** its state is shown by more than colour, with an indicator of at least 3:1 contrast against its background, in light and dark mode.

### Edge Cases

- **Very narrow panel (240 px and below)**: the tab row and the tools row both stay on one line; tab labels may shorten (Settings becomes its icon) but never wrap.
- **Panel resized while a menu is open**: the menu closes rather than pointing at a tool that moved.
- **A collaborator's edit removes the table around the cursor**: the Table tab disappears as if the cursor had left the table.
- **Cursor in a table when another file is opened**: the Table tab follows the new file's cursor.
- **Partially styled selection** (a selection that covers part of a bold span): pressing Bold wraps the selection, as today; it only removes the style when the cursor or selection lies wholly inside the styled span.
- **Heading action on a line inside a verbatim block** (listing, literal): behaves as today's heading buttons do there (inserts the marker); no special case is added.
- **Read-only user inside a table**: no Table tab is shown.
- **Multiple selections**: actions apply to the main selection, as today.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The AsciiDoc editor's formatting toolbar MUST be replaced by a ribbon with a tab row and a tools area. Only the editor toolbar changes; the project header, Git controls, export, side panels, preview, and the settings control for non-AsciiDoc files MUST stay unchanged, except for the app-wide pressed and selected indicator of FR-017 and these changes decided with the user during implementation: the editor panel's 240 px minimum width, the status bar's grammar readout wrapping instead of overflowing, one `Stepper` control for every stepped value (font size on the Settings page and in the gear panel, zoom in the HTML and PDF previews), and editor themes that set every colour the editor reads.
- **FR-002**: The ribbon MUST offer a Write tab (Heading menu with Heading 1-5; Bold, Italic, Monospace, Highlight, Subscript, Superscript; Ordered, Unordered, Check and Description lists; Link) and an Insert tab (Table, Image, Caption; Admonition menu with NOTE, TIP, WARNING, IMPORTANT, CAUTION; Code Block, Example Block, Sidebar, Blockquote, STEM Block, Comment Block; Link, Cross-reference, Footnote).
- **FR-003**: Every action in today's formatting toolbar MUST remain available under its current name, and MUST write the same markup as today except where FR-008 and FR-009 change the behaviour.
- **FR-004**: Go to Symbol and Refactor MUST be available from the tab row on every tab, with their current shortcuts.
- **FR-005**: The tools area MUST lay out its tools in two rows by default, or in one row when the person has chosen that layout in the Settings tab; the choice MUST be saved to the person's account and follow them to every browser, like the other editor settings, and the toolbar's total height MUST NOT change with the editor width or the active tab.
- **FR-006**: The toolbar MUST never wrap onto more lines than its layout defines and MUST never clip a control, at any editor panel width down to 240 px.
- **FR-007**: When the tools do not fit, the toolbar MUST first hide tool names (least important first, a whole priority group at a time), then move the least-used tools into a "More" menu that lists each with its name and markup; tools and names MUST come back when space allows.
- **FR-008**: Choosing a heading level MUST replace the line's existing heading level; choosing the line's current level MUST remove the heading marker; the Heading menu MUST mark the line's current level.
- **FR-009**: Bold, Italic, Monospace, Highlight, Subscript and Superscript MUST show a pressed state when the cursor or selection lies wholly inside text with that style, and pressing them in that state MUST remove the style's markers; otherwise they MUST wrap the selection as today.
- **FR-010**: While the cursor is inside an AsciiDoc table and the user can edit, the ribbon MUST show a Table tab with today's table actions; the tab MUST NOT open by itself, and MUST disappear when the cursor leaves the table, returning to the previously used tab if it was open.
- **FR-011**: The separate table toolbar strip MUST be removed, so the editor text does not move when the cursor enters or leaves a table.
- **FR-012**: An unavailable action MUST stay focusable and state why it is unavailable, in its tooltip and to assistive technology.
- **FR-013**: The ribbon MUST offer a Settings tab, in the same group of tabs as Write and Insert (Table, when shown, comes last), holding font size, editor theme, soft wrap, text preview, blame and the row layout (FR-005); the existing settings MUST keep their current persistence and effect. The separate gear settings panel for AsciiDoc files MUST be removed.
- **FR-014**: Users who cannot edit the file MUST see no Write, Insert or Table tab; their tab row holds Go to Symbol, Refactor and an Editor settings gear, which shows and hides the Settings row below it.
- **FR-015**: Every tool's tooltip MUST show its name, its keyboard shortcut if it has one, and the markup it writes (table actions, which rewrite the table rather than write markup, show their name and any unavailable reason); More-menu and submenu entries MUST show the markup too.
- **FR-016**: Each toolbar row MUST be a single Tab stop with arrow-key, Home and End navigation inside it; tabs MUST be announced as tabs with the selected one identified; pressed and on-states MUST be announced.
- **FR-017**: The selected tab and every pressed or on-state MUST be shown by more than colour, with an indicator of at least 3:1 contrast against its background in light and dark mode. The indicator (today's fill plus an underline) MUST apply app-wide wherever a pressed button or the selected option of a segmented switcher (tabs, toggles or single-choice) appears, not only in the ribbon; nothing else about those screens changes.
- **FR-018**: The ribbon MUST use the application's existing UI controls and design tokens; where a control lacks a needed capability, that control MUST be extended rather than bypassed.

### Key Entities

- **Ribbon tab**: a named set of tool groups (Write, Insert, Table, Settings). Table exists only while the cursor is in a table.
- **Tool**: an action with a name, icon, optional shortcut, the markup it writes, a priority for keeping its name, and a priority for staying in the row.
- **Toolbar layout preference**: one row or two rows of tools, per account, defaulting to two rows.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: At an editor width of 520 px the toolbar is at most 116 px tall in the two-row layout and at most 82 px in the one-row layout, against 137 px today, and no taller at any width.
- **SC-002**: At every editor width from 240 px to 1440 px, no control is clipped or wrapped, and every Write and Insert action is reachable with at most three activations: the tab, then the tool, or the tab, then a menu (Heading, Admonition or More tools), then its entry.
- **SC-003**: Moving the cursor into or out of a table moves the editor text by 0 px.
- **SC-004**: A keyboard user passes the whole toolbar in 3 Tab presses or fewer, against about 35 today.
- **SC-005**: Choosing the current heading level, or pressing a style on already-styled text, produces no duplicated markers in any of the six text styles or five heading levels.
- **SC-006**: All state indicators, in the ribbon and on every other screen with a pressed button or segmented switcher, measure at least 3:1 contrast in light and dark mode.

## Assumptions

- Bold, Italic and Monospace's keyboard shortcuts run the same commands as their tools, so they also toggle a style off inside styled text.
- For read-only users the toolbar's height follows the gear: the Settings row appears below the tab row when opened, as today's settings panel does; FR-005's fixed height applies to people who can edit.
- The editor opens on the Write tab each time; the last-used tab is not remembered between sessions.
- Settings keep today's storage: font size, theme, soft wrap and text preview persist as they do now, and blame stays a toggle that is not saved, as today; the row layout is stored the same way as the account-level ones.
- The 240 px lower bound is the narrowest editor panel the layout allows: the panel cannot be dragged narrower (it could reach 150 px, 20 % of the space beside the widest file tree, before this feature). Nothing narrower is designed for. When the preview and comments are both open beside an editor area narrower than about 414 px, their own minimums win and the editor panel can go below 240 px.
- Admonitions and headings are grouped into menus; the individual Heading 1-5 and admonition buttons are not kept alongside them.
- The Description List action keeps today's markup, even though it is not a complete description-list entry; changing it is out of scope.
- A contextual tab that appears only in a context is a known ribbon pattern; a patent check before commercial release should include it (raised during design, not a blocker for implementation).
