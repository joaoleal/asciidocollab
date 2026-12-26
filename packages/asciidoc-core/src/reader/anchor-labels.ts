/**
 * The labels of anchors in a text. Asciidoctor replaces their references while it reads the blocks, ahead of all others
 * in the text, so that a `{set:}` or a counter in one counts for the conditions below it.
 */

import { behindCharacter } from './source-line';

const WORD = String.raw`\p{Alphabetic}\p{N}\p{Pc}`;
const ID = String.raw`[\p{Alphabetic}_:][${WORD}\-:.]*`;

const LEADING_ANCHOR = new RegExp(String.raw`^\[\[${ID}(?:(,) *|(?=\]\]))`, 'u');
const ANCHOR_START = new RegExp(String.raw`(?<![\\[])\[\[${ID}(?:(,) *)?|(?<!\\)anchor:${ID}\[`, 'gu');

/** Where the bracket stands that closes the label of an anchor macro, or -1. */
function endOfMacro(text: string, start: number): number {
  if (text[start] === ']') return start;
  let end = text.indexOf(']', start + 1);
  while (end !== -1 && text[end - 1] === '\\') end = text.indexOf(']', end + 1);
  return end;
}

/**
 * The label of the anchor a list item, a term or a cell starts with (`LeadingInlineAnchorRx`).
 *
 * @param text - The first line of it.
 * @returns The label, empty without one, and what stands behind the anchor; null where there is no anchor.
 */
export function leadingAnchorOf(text: string): { readonly label: string; readonly behind: string } | null {
  const start = text.startsWith('[[') ? LEADING_ANCHOR.exec(text) : null;
  if (start === null) return null;
  const from = start[0].length;
  const close = text.indexOf(']]', start[1] === undefined ? from : from + 1);
  return close === -1 ? null : { label: text.slice(from, close), behind: text.slice(close + 2) };
}

/**
 * The labels of all anchors in a line of a paragraph (`InlineAnchorScanRx`).
 *
 * @param text - The line.
 * @returns Those that hold a reference or a directive in braces.
 */
export function anchorLabelsIn(text: string): string[] {
  const labels: string[] = [];
  if (!text.includes('{')) return labels;
  // An anchor right behind another one is not seen, as the pattern takes the character before it as well.
  let lastEnd = -1;
  ANCHOR_START.lastIndex = 0;
  for (let start = ANCHOR_START.exec(text); start !== null; start = ANCHOR_START.exec(text)) {
    if (start.index === lastEnd) continue;
    const from = start.index + start[0].length;
    const isMacro = start[0].endsWith('[');
    if (!isMacro && start[1] === undefined) {
      const close = text.startsWith(' ', from) ? from + 1 : from;
      if (text.startsWith(']]', close)) lastEnd = close + 2;
      continue;
    }
    const close = isMacro ? endOfMacro(text, from) : text.indexOf(']]', from + 1);
    // What closes no anchor here closes none further on.
    if (close === -1) break;
    lastEnd = close + (isMacro ? 1 : 2);
    ANCHOR_START.lastIndex = Math.max(lastEnd, behindCharacter(text, start.index));
    const label = text.slice(from, close);
    if (label.includes('{')) labels.push(isMacro ? label.replaceAll(String.raw`\]`, ']') : label.replace(/(?<=.) $/, ''));
  }
  return labels;
}
