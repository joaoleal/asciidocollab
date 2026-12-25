/**
 * Which lines go on with a paragraph. Asciidoctor reads attribute entries only between blocks, so a line
 * like `:name: value` right under text is text too.
 */
import { conditionalLineKind, INCLUDE_LINE_RE, singleLineConditional } from '../conditional-regions';
import { BLOCK_ATTRIBUTES_RE, VALUE_CONTINUATION_RE, isTermLine } from './grammar';
import { setextTitleLevel } from './headings';
import { TAG_MARKER_RE } from './include-selectors';

/** The opening fence of a block whose lines are no text of the document; group 1 is its closing one, but for Markdown code. */
const VERBATIM_FENCE_RE = /^(?:(-{4,}|\.{4,}|\+{4,}|\/{4,})|```[^`]*)$/;

/**
 * Another line under which a block may start: the fence of a block that holds others or of a table, or the
 * `+` that joins a block to a list item.
 */
const FENCE_RE = /^(?:={4,}|\*{4,}|_{4,}|~{4,}|--|[|,:!]={3,}|\+)$/;

/** An attribute entry, whose value may go on over the next line. */
const ENTRY_RE = /^:!?[\p{L}\p{N}_][^:]*:(?:[ \t]|$)/u;

/** The title of a document or a part, which a header may follow. */
const DOCUMENT_TITLE_RE = /^[=#][ \t]+\S/;

/** A block macro, such as a picture. */
const BLOCK_MACRO_RE = /^[\p{L}\p{N}_-]+::.*\]$/u;

/** Another line that is a block of its own, or leads up to one: a block title, a comment, a section title, a break. */
const SINGLE_LINE_BLOCK_RE = /^(?:\.\.?[^\s.]|\/\/(?!\/)|(?:={2,6}|#{2,6})[ \t]+\S|'{3,}$|<{3,}$| {0,3}([-*_])( *)\1\2\1$)/;

/**
 * Where a line stands: where a block may start, in the middle of a paragraph, or in either, as under a
 * description list's text, in a document header or below an include.
 */
export type LinePlace = 'start' | 'text' | 'unknown';

/**
 * Follows a document line by line and tells the lines that certainly go on with a paragraph. Where that
 * depends on more than the lines above, as under a description list's text or in a document header, it
 * says no until the next blank line.
 */
export class ParagraphScope {
  /** The last line, when the next one may underline it as a title. */
  private lastText = '';
  /** Whether the last line is an attribute entry whose value goes on. */
  private isWrapped = false;
  /** The fence that closes the listing, literal, passthrough or comment block the next line stands in, or `null`. */
  private closing: string | null = null;

  /**
   * @param place - Where the first line stands.
   */
  constructor(private place: LinePlace = 'start') {}

  /**
   * Where the next line stands.
   *
   * @returns `text` when it goes on with a paragraph, unless it ends it: an attribute entry there is text.
   */
  nextPlace(): LinePlace {
    return this.place;
  }

  /**
   * A follower of its own that starts where this one is.
   *
   * @returns A follower whose reading leaves this one where it is.
   */
  copy(): ParagraphScope {
    return Object.assign(new ParagraphScope(), this);
  }

  /**
   * Takes in lines that are not known, such as those of an include or of a region the render may skip. In a
   * listing or a comment they change nothing below it.
   */
  readUnknown(): void {
    if (this.closing !== null) return;
    this.place = 'unknown';
    this.lastText = '';
    this.isWrapped = false;
  }

  /**
   * Takes in a line the render reads or skips. Where the lines below stand is known only when it is the
   * same either way, as it is around an attribute entry.
   *
   * @param text - What the render may read of the line, without its newline.
   */
  readOptional(text: string): void {
    const after = this.copy();
    after.read(text);
    if (after.place !== this.place || after.isWrapped !== this.isWrapped || after.closing !== this.closing) this.readUnknown();
    // What stands above a line below is not certain either, so none underlines it.
    else this.lastText = '';
  }

  /**
   * Takes the next line in.
   *
   * @param text - The line, without its newline.
   */
  read(text: string): void {
    const line = text.trimEnd();
    if (this.closing !== null) {
      if (line === this.closing) this.closing = null;
      return;
    }
    if (this.isWrapped) {
      this.isWrapped = VALUE_CONTINUATION_RE.test(line);
      return;
    }
    const underlined = this.place === 'start' ? null : setextTitleLevel(this.lastText, line);
    // Only the first line of a paragraph may be a title.
    this.lastText = this.place === 'text' ? '' : line;
    const fence = underlined === null ? VERBATIM_FENCE_RE.exec(line) : null;
    if (fence !== null) {
      this.closing = fence[1] ?? '```';
      // The block ends a paragraph, but a comment does not end a document header.
      if (this.place === 'text') this.place = 'start';
      return;
    }
    if (line === '') this.place = 'start';
    else if (this.place === 'unknown') return;
    else if (underlined === 0) this.place = 'unknown';
    else if (underlined !== null || FENCE_RE.test(line)) this.place = 'start';
    else if (this.place === 'start') this.startBlock(line);
    else if (BLOCK_ATTRIBUTES_RE.test(line)) this.place = 'start';
    // In a list item, a block of its own, under which an entry counts.
    else if (BLOCK_MACRO_RE.test(line) || mayEndInBlockStart(line)) this.place = 'unknown';
  }

  private startBlock(line: string): void {
    if (ENTRY_RE.test(line)) this.isWrapped = VALUE_CONTINUATION_RE.test(line);
    else if (DOCUMENT_TITLE_RE.test(line) || mayEndInBlockStart(line)) this.place = 'unknown';
    else if (!BLOCK_ATTRIBUTES_RE.test(line) && !BLOCK_MACRO_RE.test(line) && !SINGLE_LINE_BLOCK_RE.test(line)) this.place = 'text';
  }
}

/** Whether an entry may count right under a line of text: the term of a description list, or an empty table cell. */
function mayEndInBlockStart(line: string): boolean {
  return isTermLine(line) || line.endsWith('|');
}

/**
 * Where each line of a file stands, whatever its includes bring and whichever of its conditional regions
 * the render shows.
 *
 * @param lines - The lines of the file.
 * @param start - Where the first line stands. A file on its own may go on with the header of a document
 *   that includes it, so by default its first block is not certain to be a paragraph.
 * @returns For each line, its place, which the content of a single-line conditional shares; an attribute
 *   entry at `text` is text.
 */
export function linePlaces(lines: readonly string[], start: LinePlace = 'unknown'): LinePlace[] {
  const scope = new ParagraphScope(start);
  return lines.map((line, index) => {
    const place = scope.nextPlace();
    const kind = conditionalLineKind(line);
    const held = singleLineConditional(line);
    // An include may take a tagged part without the text above it.
    const isUnknown = kind === 'endif' || INCLUDE_LINE_RE.test(held?.text ?? line) || TAG_MARKER_RE.test(line);
    if (isUnknown) scope.readUnknown();
    else if (held !== null) scope.readOptional(held.text);
    // The lines of a region count only where the render reads it, so its opening line changes nothing.
    // Asciidoctor strips the byte order mark a file may start with.
    else if (kind === null) scope.read(index === 0 ? line.replace(/^\uFEFF/, '') : line);
    return place;
  });
}
