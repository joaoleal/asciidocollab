import { diceFor } from './documents';

/** Lines someone may be typing, or has only half of. */
const TYPED_LINES = ['----', '....', '====', '****', '--', '|===', '////', '++++', '____', '```', '* item', '[source]', '+', 'text', 'term::', '', '== New', 'ifdef::x[]', 'endif::[]', '[NOTE]', 'psql> select', '-------', ':leveloffset: +1', ':k: v'];

/**
 * A real document as it is while someone edits it: cut off, with a line missing, half a line, a line too many or a
 * part of it pasted in again.
 *
 * @param texts - The documents to choose from.
 * @param seed - The seed of the run.
 * @param index - The place of the edited document in it.
 * @returns The text after one or two edits.
 */
export function editedText(texts: readonly string[], seed: number, index: number): string {
  const dice = diceFor(seed, index);
  let text = texts[dice(texts.length)] ?? '';
  for (let edit = dice(2); edit >= 0; edit--) {
    const lines = text.split('\n');
    const at = dice(lines.length);
    const kind = dice(5);
    if (kind === 0) text = text.slice(0, dice(text.length + 1));
    if (kind === 1) lines.splice(at, 1);
    if (kind === 2) lines.splice(at, 0, TYPED_LINES[dice(TYPED_LINES.length)] ?? '');
    if (kind === 3) lines[at] = (lines[at] ?? '').slice(0, dice((lines[at] ?? '').length + 1));
    if (kind === 4) lines.splice(at, 0, ...lines.slice(dice(lines.length)).slice(0, 1 + dice(8)));
    if (kind !== 0) text = lines.join('\n');
  }
  return text;
}
