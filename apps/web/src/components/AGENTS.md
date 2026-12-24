# UI rules

Build from `components/ui`. ESLint refuses raw `<button>`, direct Radix imports, and styling, `title` or
`disabled` on a button (`eslint.config.js`, tested by `tests/lint/ui-consistency-rules.test.ts`). If a
component cannot do what you need, extend it there; never add an exception.

## Buttons

| You need | Use |
|---|---|
| A button with text | `Button` |
| An icon alone | `IconButton` (`label` is its name and tooltip) |
| A choice between a few options, or tabs | `SegmentedControl` |
| A whole row, card, tile or fold header that can be pressed | `Pressable` |
| A drop-down choice, long lists included (typing finds an option) | `Select`, never a native `<select>` |
| A value stepped down and up (font size, zoom) | `Stepper`: `StepperValue` between the steps, or a `Select` with `frame="joined"` when the values have names; never a number `<input>` |

- **A list that a text field opens** (matches while typing) is an `AnchoredPopup`. It is drawn above the page; a list
  positioned inside a dialog gets cut off by it.
- **A file's git status looks the same everywhere.** The project tree and every git list take their colour from
  `FILE_STATUS_STYLES` (new is green, changed is blue); never pick a status colour in place. The lists add its letter,
  the tree only a `!` for a conflict.
- **Size says where it sits.** `form` (36px) in dialogs, forms and pages; `toolbar` (32px) in the editor
  header, toolbars and banners; `compact` (24px) in side panels and list rows. One size per row. Icon size
  and spacing follow from it. `layout` places the button: `hug`, `fill` or `end`.
- **The button shows what pressing it does.** `opens="menu"` and `opens="panel"` (an
  `AnchoredPanel` under the button) draw a chevron, `opens="dialog"` draws
  three light dots set apart from the name (never type "…" yourself: it reads as a name cut short), and a plain action
  has neither. Every button and menu entry that opens a dialog takes `opens="dialog"`; an icon-only one says it in its
  tooltip.
- **Every button has a tooltip.** It defaults to the name; pass `tooltip` to say more. A native `title` on a
  control is a second tooltip.
- **A disabled button says why**: `disabledReason="Enter a message first"`. Use `busy` while its own action
  runs. It stays focusable, so the keyboard reaches the reason.
- A button inside a form that submits it needs `type="submit"`; the default is `button`.
- One `default` or `destructive` button per dialog or toolbar.
- **A row of controls is a `Toolbar`**: one Tab stop for the whole row, the arrow keys (wrapping), Home and End
  move inside it, and Tab leaves it. A text field keeps those keys for its caret, so the arrows cannot leave it: a
  toolbar holds at most one, as its last control, and a number in a toolbar is a `Stepper`. It remembers the item last focused, starts on a selected tab, and skips items
  under `[inert]`. Keys from a menu or popup it opened (a portal) are not its own, so a menu keeps its arrows. Never
  give the items their own `tabIndex`; the toolbar manages it.
- **On is fill plus an underline.** A pressed `Button`/`IconButton` and the chosen `SegmentedControl` option draw
  `PRESSED_INDICATOR` (`ui/pressed-indicator.ts`) over the accent fill, so the state never rests on colour alone. An
  open menu trigger (`aria-expanded`) gets the fill without the underline.

## Dialogs

Use `AppDialog`, or `ConfirmationDialog` for a yes/no question.

- Always an icon that fits the subject, a title, and a description. Pass buttons as `footer`, so they stay
  visible however long the body gets.
- `tone` is `neutral` unless the user can lose something. **A warning icon only when the text names something
  the user can lose**: `warning` and `destructive` require `risk`, one sentence naming it ("3 uncommitted files
  will be deleted."). If nothing is lost, stay neutral and name the button after the action ("Switch", never
  "Switch anyway").
- One place for errors: the `error` prop, above the buttons. No second message in the body, no toast.
- Pick a `size`. Never set a width or height.

### Destructive actions

A destructive action stays disabled until the complete, current list of what it will destroy is loaded and
visible to the user; the list is frozen while the dialog is open; the request carries what the user was shown
and the server refuses if reality differs; while the list is loading or being recalculated the dialog says so.

## Lists and trees

- Files always go through `components/git/file-list.tsx` (it draws only the visible rows, so thousands are fine).
- Scrollbars stay visible while content overflows. `globals.css` does this for every `overflow-auto` class and
  `SCROLL_AREA_CLASS`. Never hide a scrollbar or set `scrollbar-width`: that brings the auto-hiding bar back.
- **One scrollbar per axis at a time: no scrolling list inside a scrolling body.** A dialog with lists takes
  `body="fill"`, so the lists share its height (`FileListPane` for files) and each scrolls on its own.
- No repeated text. If every row would say the same thing, say it once above the list or put it in the
  tooltip. The flat file list names a folder only for files that share a name.

## Diffs

The same in every diff view: removed is a red background with strikethrough, added is green, and ribbons
connect the matching regions of the two sides.

## Motion

Motion explains a change the user caused or needs to notice. Anything else stays still.

- **Never animate** the editor text, the caret, the previews while they re-render, outline or grammar updates
  while typing, remote cursors, hover in dense lists, or anything that loops for attention. Panels open and close
  instantly, and ribbon rows swap without a fade.
- **Use the shared pieces:** `OVERLAY_MOTION`, `FADE_MOTION` and `TOOLTIP_MOTION` (`ui/motion.ts`) for Radix
  overlays, with `transform-origin` set from the Radix variable so a menu grows from its trigger. Use the
  `animate-fade-*` and `animate-row-flash` utilities, the `--motion-*` tokens in `globals.css`, and `MOTION_MOVE_MS`
  for Web Animations. Animate only `opacity` and `transform` (FLIP for reordering, as `use-flip-on-removal` does),
  never height or width.
- **A closing overlay stays mounted for its exit.** What must happen after it (moving the focus) goes in
  `onCloseAutoFocus`, never behind a timeout, and it takes no clicks meanwhile.
- **Keyboard and Reduce Motion:** an overlay opened from the keyboard appears at once (`<html data-input>`). Under
  Reduce Motion, movement goes (scale, slide, rotation) but short fades and spinners stay. Do not add a blanket
  `animation: none`.
- **Busy indicators wait:** `useDelayedFlag` shows a spinner after 300 ms and keeps it for at least 400 ms. `busy`
  on a button already does this.
- **What fades must also be said:** a status that disappears on a timer also goes to a `role="status"` region that
  is always in the page.
