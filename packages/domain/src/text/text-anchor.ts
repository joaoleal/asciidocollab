import type { TextRange } from '@asciidocollab/asciidoc-core';
import type { EditAnchor } from '../ports/storage/collaborative-document-service';
import { findLineEdits, type TextEdit } from './carry-over';

/**
 * Builds the table a passage is searched with: for each of its beginnings, how long its longest shorter
 * beginning is that it also ends with.
 */
function borders(passage: string): Int32Array {
  const table = new Int32Array(passage.length);
  let matched = 0;
  for (let at = 1; at < passage.length; at += 1) {
    const code = passage.codePointAt(at);
    while (matched > 0 && passage.codePointAt(matched) !== code) matched = table[matched - 1];
    if (passage.codePointAt(matched) === code) matched += 1;
    table[at] = matched;
  }
  return table;
}

/**
 * Finds where the n-th occurrence of a passage is; occurrences do not overlap. The search reads the text
 * once (Knuth, Morris and Pratt), whatever the passage: the engine's own search falls back to comparing
 * the whole passage at every character for some, which an agent could choose.
 */
function rangeOfOccurrence(text: string, passage: string, n: number): TextRange | null {
  if (passage === '' || n < 1 || n > text.length / passage.length) return null;
  const table = borders(passage);
  let matched = 0;
  let found = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.codePointAt(at);
    while (matched > 0 && passage.codePointAt(matched) !== code) matched = table[matched - 1];
    if (passage.codePointAt(matched) === code) matched += 1;
    if (matched < passage.length) continue;
    found += 1;
    if (found === n) return { from: at + 1 - passage.length, to: at + 1 };
    matched = 0;
  }
  return null;
}

/** The lines a section spans, from its heading to the line before the next one at its level or above. */
export interface SectionLines {
  /** The section's id as the renderer generates it, or null when it has none. */
  readonly id: string | null;
  /** Its first and last line, 1-based and included. */
  readonly lines: { readonly from: number; readonly to: number };
}

/**
 * The places of one text an agent can name: lines, sections and occurrences of a passage. Lines and
 * sections are listed once, on first use, so that resolving many anchors costs little more than one.
 */
export class TextPlaces {
  private lineStarts: number[] | null = null;
  private sections: ReadonlyMap<string, SectionLines> | null = null;

  /**
   * @param text - The text at the version the agent names places in, line breaks as `\n`.
   * @param sectionsOf - Lists the text's sections; called at most once, and only for a section anchor.
   */
  constructor(
    private readonly text: string,
    private readonly sectionsOf: () => readonly SectionLines[],
  ) {}

  /**
   * Resolves the place an agent names. Lines and sections end before the line break of their last line.
   *
   * @param anchor - The place as named.
   * @returns The characters it covers, or null when there is no such place.
   */
  resolve(anchor: EditAnchor): TextRange | null {
    switch (anchor.kind) {
      case 'lines': {
        return this.rangeOfLines(anchor.from, anchor.to);
      }
      case 'occurrence': {
        return rangeOfOccurrence(this.text, anchor.text, anchor.n);
      }
      case 'section': {
        const section = this.sectionsById().get(anchor.id);
        return section === undefined ? null : this.rangeOfLines(section.lines.from, section.lines.to);
      }
    }
  }

  /**
   * Tells which line a character is in.
   *
   * @param offset - The character's offset, up to the text's length.
   * @returns The line, from 1; a line break belongs to the line it ends.
   */
  lineAt(offset: number): number {
    const starts = this.starts();
    let low = 0;
    let high = starts.length;
    while (high - low > 1) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  }

  /** Finds the characters of lines `first` to `last`, without the last one's line break. */
  private rangeOfLines(first: number, last: number): TextRange | null {
    const starts = this.starts();
    if (first < 1 || last < first || last > starts.length) return null;
    return { from: starts[first - 1], to: last === starts.length ? this.text.length : starts[last] - 1 };
  }

  /** Lists where each line starts. */
  private starts(): number[] {
    if (this.lineStarts !== null) return this.lineStarts;
    const starts = [0];
    for (let end = this.text.indexOf('\n'); end !== -1; end = this.text.indexOf('\n', end + 1)) starts.push(end + 1);
    this.lineStarts = starts;
    return starts;
  }

  /** Lists the sections by id; the first one wins where two share an id, as in the rendered document. */
  private sectionsById(): ReadonlyMap<string, SectionLines> {
    if (this.sections !== null) return this.sections;
    const byId = new Map<string, SectionLines>();
    for (const section of this.sectionsOf()) {
      if (section.id !== null && !byId.has(section.id)) byId.set(section.id, section);
    }
    this.sections = byId;
    return byId;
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
