import type { TextRange } from '@asciidocollab/asciidoc-core';
import type { EditAnchor } from '../ports/storage/collaborative-document-service';
import { findLineEdits, type TextEdit } from './carry-over';

/**
 * Finds the characters of a range of lines, without the last one's line break.
 *
 * @param text - The whole text, line breaks as `\n`.
 * @param first - The first line, 1-based.
 * @param last - The last line, included.
 * @returns The range, or null when the text has no such lines.
 */
export function rangeOfLines(text: string, first: number, last: number): TextRange | null {
  if (first < 1 || last < first) return null;
  let from = 0;
  for (let line = 1; line < first; line += 1) {
    const end = text.indexOf('\n', from);
    if (end === -1) return null;
    from = end + 1;
  }
  let to = from - 1;
  for (let line = first; line <= last; line += 1) {
    if (to === text.length) return null;
    const end = text.indexOf('\n', to + 1);
    to = end === -1 ? text.length : end;
  }
  return { from, to };
}

/** Finds where the n-th occurrence of a passage is; occurrences may overlap. */
function rangeOfOccurrence(text: string, passage: string, n: number): TextRange | null {
  if (passage === '') return null;
  let from = -1;
  for (let found = 0; found < n; found += 1) {
    from = text.indexOf(passage, from + 1);
    if (from === -1) return null;
  }
  return { from, to: from + passage.length };
}

/** The lines a section spans, from its heading to the line before the next one at its level or above. */
export interface SectionLines {
  /** The section's id as the renderer generates it, or null when it has none. */
  readonly id: string | null;
  /** Its first and last line, 1-based and included. */
  readonly lines: { readonly from: number; readonly to: number };
}

/**
 * Resolves the place an agent names in a file: lines, a section or an occurrence of a passage.
 *
 * @param text - The text at the version the agent names the place in, line breaks as `\n`.
 * @param anchor - The place as named.
 * @param sectionsOf - Lists the text's sections; called only for a section anchor.
 * @returns The characters it covers, or null when there is no such place.
 */
export function resolveTextAnchor(
  text: string,
  anchor: EditAnchor,
  sectionsOf: () => readonly SectionLines[],
): TextRange | null {
  switch (anchor.kind) {
    case 'lines': {
      return rangeOfLines(text, anchor.from, anchor.to);
    }
    case 'occurrence': {
      return rangeOfOccurrence(text, anchor.text, anchor.n);
    }
    case 'section': {
      const section = sectionsOf().find(({ id }) => id === anchor.id);
      return section === undefined ? null : rangeOfLines(text, section.lines.from, section.lines.to);
    }
  }
}

/**
 * Splits a replacement into the regions it really changes, compared line by line, so that each can be
 * accepted on its own. Changed lines with only blank lines between them belong together: a passage of
 * several paragraphs that was rewritten as a whole stays one region.
 *
 * @param before - The text that is there.
 * @param after - The text that should be there.
 * @returns The regions in order, in the coordinates of `before`; none when both are the same.
 */
export function changedRegions(before: string, after: string): TextEdit[] {
  const regions: TextEdit[] = [];
  for (const edit of findLineEdits(before, after)) {
    const previous = regions.at(-1);
    const between = previous === undefined ? null : before.slice(previous.to, edit.from);
    if (previous !== undefined && between !== null && between.trim() === '') {
      regions[regions.length - 1] = { from: previous.from, to: edit.to, insert: previous.insert + between + edit.insert };
    } else {
      regions.push(edit);
    }
  }
  return regions;
}
