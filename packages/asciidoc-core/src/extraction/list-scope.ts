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

/** Follows a document line by line and tells the lines a list item holds from those after every list. */
export class ListScope {
  private place: Place = 'outside';
  /** Whether the outermost list open is a description list, which an attribute line ends. */
  private isUnderTerm = false;

  /**
   * Take the next line outside every delimited block in.
   *
   * @param line - The line, without its newline.
   * @returns Whether it belongs to a list item, an item of a list already open included.
   */
  read(line: string): boolean {
    if (this.place === 'outside') return false;
    this.place = this.placeAfter(line);
    return this.place !== 'outside';
  }

  /**
   * Open a list at an item outside every list.
   *
   * @param line - The item's first line.
   */
  open(line: string): void {
    this.isUnderTerm = isTermLine(line);
    this.place = placeInItem(line);
  }

  /** Take the opening fence of a delimited block in: it ends every list no `+` attaches it to. */
  openBlock(): void {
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
