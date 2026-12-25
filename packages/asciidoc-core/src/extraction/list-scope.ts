/**
 * Which lines a list item takes in. Asciidoctor cuts an item's lines out before it reads the blocks in
 * them, and it looks for section titles only outside every item, so a title line inside one is text.
 */
import { BLOCK_ATTRIBUTES_RE, isListItemLine, isTermLine } from './grammar';

/**
 * Where a line stands to the list item above it:
 *
 * - `outside` every item, or `inside` one;
 * - `term`: under a term with no text of its own, whose definition may follow blank lines, but not blank
 *   lines below a comment (`termComment`);
 * - `attaching`: under a `+` that attaches the next block, `attachingLed` past that block's title or
 *   attribute line, `attachingAfterBlank` past one blank line;
 * - `afterBlank`: past blank lines, where only another item, a `+` or indented text goes on with the item;
 * - `attributes`: under attribute lines that end a description list unless another item follows.
 */
type Place = 'outside' | 'inside' | 'term' | 'termComment' | 'attaching' | 'attachingLed' | 'attachingAfterBlank' | 'afterBlank' | 'attributes';

/** A block's title, attribute line or anchor, or an attribute entry: it leads up to the block a `+` attaches. */
const LEADS_BLOCK_RE = /^(?:\.[^\s.[]|:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:[ \t]|$))/u;

const DIRECTIVE_RE = /^(?:ifn?def|ifeval|endif)::/;

/**
 * Whether the block attributes above a line still wait for their block below it: at another metadata line,
 * a comment, an attribute entry or a conditional directive.
 *
 * @param line - The line, without its newline.
 * @returns `false` when the line is the block they describe.
 */
export function keepsBlockAttributes(line: string): boolean {
  return BLOCK_ATTRIBUTES_RE.test(line) || LEADS_BLOCK_RE.test(line) || line.startsWith('//') || DIRECTIVE_RE.test(line);
}

/** A block macro alone on its line, which Asciidoctor looks for before a list. */
const BLOCK_MACRO_RE = /^(?:(?:image|video|audio)::[^\s[][^[]*|toc::|include::[^\s[][^[]*)\[.*\][ \t]*$/;

/** The style an attribute line names; a later line's replaces it. */
export const STYLE_RE = /^\[([A-Za-z][\w-]*)(?=[\],.#%])/;

/** The styles that make the paragraph below one block, whatever its lines look like. */
export const PARAGRAPH_STYLES = new Set(['source', 'listing', 'literal', 'verse']);

/** Follows a document line by line and tells the lines a list item holds from those after every list. */
export class ListScope {
  private place: Place = 'outside';
  /** Whether the outermost list open is a description list, which an attribute line ends. */
  private isUnderTerm = false;
  /** Whether an attribute line above makes the next block a paragraph even where a list marker opens it. */
  private isParagraphNext = false;

  /**
   * A follower of its own that starts where this one is.
   *
   * @returns A follower whose reading leaves this one where it is.
   */
  copy(): ListScope {
    return Object.assign(new ListScope(), this);
  }

  /**
   * Whether the last line taken in belongs to a list item.
   *
   * @returns `false` outside every list.
   */
  isOpen(): boolean {
    return this.place !== 'outside';
  }

  /**
   * Take the next line outside every delimited block in.
   *
   * @param line - The line, without its newline.
   * @returns Whether it belongs to a list item, an item of a list already open included.
   */
  read(line: string): boolean {
    if (this.place !== 'outside') this.place = this.placeAfter(line);
    if (this.place === 'outside' || this.place === 'attributes') {
      const style = BLOCK_ATTRIBUTES_RE.test(line) ? STYLE_RE.exec(line)?.[1] : undefined;
      if (style !== undefined) this.isParagraphNext = PARAGRAPH_STYLES.has(style);
    } else {
      this.isParagraphNext = false;
    }
    return this.place !== 'outside';
  }

  /**
   * Take the first line of a block outside every list in: it opens a list when it is an item, and no block
   * macro, title, attribute entry or paragraph of its own style.
   *
   * @param line - The first line of the block, without its newline.
   */
  startBlock(line: string): void {
    if (keepsBlockAttributes(line)) return;
    if (!this.isParagraphNext && isListItemLine(line) && !BLOCK_MACRO_RE.test(line)) {
      this.isUnderTerm = isTermLine(line);
      this.place = placeInItem(line);
    }
    this.isParagraphNext = false;
  }

  /** Take a section title or an include in: the attribute lines above describe it, and nothing below. */
  passBlock(): void {
    this.isParagraphNext = false;
  }

  /** Take the opening fence of a delimited block in: it ends every list no `+` attaches it to. */
  openBlock(): void {
    this.isParagraphNext = false;
    this.place = this.place.startsWith('attaching') ? 'inside' : 'outside';
  }

  private placeAfter(line: string): Place {
    const { place } = this;
    if (line.trim() === '') return this.placeAfterBlank();
    // Under attribute lines that ended the list a `+` is text, and so is a second one in a row.
    if (line.trimEnd() === '+') {
      if (place === 'attributes') return 'outside';
      return place === 'attaching' ? 'inside' : 'attaching';
    }
    // Below the style of a paragraph that ended a description list, a line like a term is that paragraph.
    if (place === 'attributes' && this.isParagraphNext && isTermLine(line)) return 'outside';
    if (isListItemLine(line)) return placeInItem(line);
    const isAttributes = BLOCK_ATTRIBUTES_RE.test(line);
    switch (place) {
      case 'attributes': {
        return isAttributes ? 'attributes' : 'outside';
      }
      case 'attaching':
      case 'attachingLed':
      case 'attachingAfterBlank': {
        if (!isAttributes && !LEADS_BLOCK_RE.test(line)) return 'inside';
        return place === 'attaching' ? 'attachingLed' : place;
      }
      case 'afterBlank': {
        if (DIRECTIVE_RE.test(line)) return place;
        return /^[ \t]/.test(line) ? 'inside' : 'outside';
      }
      default: {
        if (isAttributes && this.isUnderTerm) return 'attributes';
        if (place === 'term' && DIRECTIVE_RE.test(line)) return place;
        return isBare(place) && line.startsWith('//') ? 'termComment' : 'inside';
      }
    }
  }

  private placeAfterBlank(): Place {
    switch (this.place) {
      case 'term':
      case 'attributes': {
        return this.place;
      }
      case 'attaching':
      case 'attachingLed': {
        return 'attachingAfterBlank';
      }
      case 'attachingAfterBlank': {
        return 'outside';
      }
      default: {
        return 'afterBlank';
      }
    }
  }
}

/** Whether a term's definition is still to come. */
function isBare(place: Place): boolean {
  return place === 'term' || place === 'termComment';
}

/** Where the line below an item's first line stands. */
function placeInItem(line: string): Place {
  return isTermLine(line) && /[:;][ \t]*$/.test(line) ? 'term' : 'inside';
}
