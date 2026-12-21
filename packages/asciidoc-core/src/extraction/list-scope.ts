/**
 * Which lines a list item takes in. Asciidoctor cuts an item's lines out before it reads the blocks in
 * them, and it looks for section titles only outside every item, so a title line inside one is text.
 */
import { BLOCK_ATTRIBUTES_RE, isListItemLine, isTermLine } from './grammar';

/**
 * Where a line stands to the list item above it: `outside` every item; `inside` one; right under a term
 * with no text of its own (`term`), whose definition may follow blank lines; under a `+` that attaches the
 * next block (`attaching`, `attachingAfterBlank` past one blank line); past blank lines, where only another
 * item, a `+` or indented text goes on with it (`afterBlank`); or under attribute lines that end a
 * description list unless another item follows (`attributes`).
 */
type Place = 'outside' | 'inside' | 'term' | 'attaching' | 'attachingAfterBlank' | 'afterBlank' | 'attributes';

/** A block's title, attribute line or anchor, or an attribute entry: it leads up to the block a `+` attaches. */
const LEADS_BLOCK_RE = /^(?:\.[^\s.[]|:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:[ \t]|$))/u;

const DIRECTIVE_RE = /^(?:ifn?def|ifeval|endif)::/;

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
    this.place = this.place === 'attaching' || this.place === 'attachingAfterBlank' ? 'inside' : 'outside';
  }

  private placeAfter(line: string): Place {
    const { place } = this;
    if (line.trim() === '') return this.placeAfterBlank();
    if (line.trimEnd() === '+') return 'attaching';
    if (isListItemLine(line)) return placeInItem(line);
    const isAttributes = BLOCK_ATTRIBUTES_RE.test(line);
    switch (place) {
      case 'attributes': {
        return isAttributes ? 'attributes' : 'outside';
      }
      case 'attaching':
      case 'attachingAfterBlank': {
        return isAttributes || LEADS_BLOCK_RE.test(line) ? place : 'inside';
      }
      case 'afterBlank': {
        if (DIRECTIVE_RE.test(line)) return place;
        return /^[ \t]/.test(line) ? 'inside' : 'outside';
      }
      default: {
        if (isAttributes && this.isUnderTerm) return 'attributes';
        return place === 'term' && line.startsWith('//') ? place : 'inside';
      }
    }
  }

  private placeAfterBlank(): Place {
    switch (this.place) {
      case 'term':
      case 'attributes': {
        return this.place;
      }
      case 'attaching': {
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

/** Where the line below an item's first line stands. */
function placeInItem(line: string): Place {
  return isTermLine(line) && /[:;][ \t]*$/.test(line) ? 'term' : 'inside';
}
