import { EditorView, type Command } from '@codemirror/view';
import { toggleComment } from '@codemirror/commands';
import { toggleInlineFormat, wrapWith } from './asciidoc-inline-format';

/**
 * Formatting shortcuts + auto-pair.
 *  - Mod-b / Mod-i / Mod-` toggle bold / italic / monospace (wrap, or unwrap inside the style),
 *  - Mod-/ toggles a line comment,
 *  - typing an emphasis mark over a selection wraps it (auto-pair).
 * Bindings avoid clashing with save / find / undo.
 *
 */

/** Emphasis marks eligible for type-over-selection auto-wrapping. */
export const AUTO_WRAP_MARKS = new Set(['*', '_', '`', '#', '~', '^']);

/**
 * The formatting commands, by the action id the key bindings registry knows each one by.
 *
 * Commands rather than a ready-made keymap: which key runs which command is the author's to change,
 * and the registry is where that is decided. Binding them here as well would give the same shortcut
 * two owners, and the hard-coded one would quietly win.
 */
export const formatCommands: Readonly<Record<string, Command>> = {
  'editor:bold': toggleInlineFormat('bold'),
  'editor:italic': toggleInlineFormat('italic'),
  'editor:code': toggleInlineFormat('monospace'),
  'editor:toggle-comment': toggleComment,
};

/**
 * Input handler that wraps a non-empty selection when an emphasis mark is typed
 * over it, so selecting "word" and pressing `*` yields `*word*`.
 */
export const autoWrapInputHandler = EditorView.inputHandler.of((view, from, to, text) => {
  if (from === to || !AUTO_WRAP_MARKS.has(text)) return false;
  const selected = view.state.sliceDoc(from, to);
  const { insert, innerFrom, innerTo } = wrapWith(selected, text);
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + innerFrom, head: from + innerTo },
    userEvent: 'input.type',
  });
  return true;
});
