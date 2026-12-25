/**
 * Follows the blocks of a file in the same pass that decides its conditional regions. Asciidoctor drops a
 * region it skips before it looks for blocks, so a fence in one opens and closes nothing below it.
 */
import { conditionalLineKind, INCLUDE_LINE_RE, singleLineConditional } from '../conditional-regions';
import { TAG_MARKER_RE } from './include-selectors';
import { ParagraphScope, type LinePlace } from './paragraph-scope';
import { VerbatimScope } from './text-ranges';

/** Where a line of a file stands. */
export interface LineStanding {
  /** Where it stands to the text above it; an attribute entry at `text` is text. The content of a single-line conditional shares it. */
  readonly place: LinePlace;
  /** Whether it is in a listing, literal, passthrough or comment block, the fences included, or is a comment line. */
  readonly isLiteral: boolean;
}

/** The blocks and the paragraph a line stands in. */
interface Standing {
  readonly blocks: VerbatimScope;
  readonly paragraph: ParagraphScope;
}

/** A line that opens a conditional region or holds its content itself. */
const CONDITIONAL_RE = /^[ \t]*if(?:n?def|eval)::/m;

/**
 * Follows a file line by line. A caller that decides the regions tells {@link LineScope.follow} after each
 * directive; for one that does not, the lines of every region count.
 */
export class LineScope {
  private standing: Standing;
  /** What stands above the region the render skips, while the lines are in one. */
  private above: Standing | null = null;
  private isFirst = true;

  /**
   * @param place - Where the first line stands. A file on its own may go on with the header of a document
   *   that includes it, so by default its first block is not certain to be a paragraph.
   */
  constructor(place: LinePlace = 'unknown') {
    this.standing = { blocks: new VerbatimScope(), paragraph: new ParagraphScope(place) };
  }

  /**
   * Whether the next line stands in a comment block.
   *
   * @returns `true` between the fences of one.
   */
  isInComment(): boolean {
    return this.standing.blocks.isInComment();
  }

  /**
   * Whether the preprocessor reads a conditional directive on the next line. It reads none in a comment block,
   * but in a region it skips it looks for no block either.
   *
   * @returns `false` in a comment block the render reads.
   */
  readsDirectives(): boolean {
    return this.above !== null || !this.isInComment();
  }

  /**
   * Where the next line stands to the text above it.
   *
   * @returns `text` when it goes on with a paragraph.
   */
  nextPlace(): LinePlace {
    return this.standing.paragraph.nextPlace();
  }

  /**
   * Takes in where the lines of the include just read end, for a caller that follows them.
   *
   * @param end - Where the line below the include stands.
   */
  readIncluded(end: LinePlace): void {
    this.standing.paragraph.readIncluded(end);
  }

  /**
   * The blocks open at the next line.
   *
   * @returns A follower of its own, which reading on here leaves as it is.
   */
  blocks(): VerbatimScope {
    return this.standing.blocks.copy();
  }

  /**
   * Takes in whether the render reads the lines from here on. The lines of a region it skips are followed as
   * if it read them, and those below the region go on from what stands above it.
   *
   * @param isRead - Whether every region open at the next line is read.
   */
  follow(isRead: boolean): void {
    if (isRead && this.above !== null) {
      this.standing = this.above;
      this.above = null;
    } else if (!isRead && this.above === null) {
      this.above = this.standing;
      this.standing = { blocks: this.above.blocks.copy(), paragraph: this.above.paragraph.copy() };
    }
  }

  /**
   * Takes in the closing fence of a block around the open one, which ends that one too.
   *
   * @param around - The fence.
   */
  endBlock(around: string): void {
    this.standing.blocks.endBlock(around);
    this.standing.paragraph.endBlock();
  }

  /**
   * Takes the next line in.
   *
   * @param line - The line, without its newline.
   * @param isHeldRead - Whether the condition of a conditional on this one line is known to hold, so that a
   *   fence it holds opens or closes a block.
   * @returns Where the line stands.
   */
  read(line: string, isHeldRead = false): LineStanding {
    const { blocks, paragraph } = this.standing;
    const place = paragraph.nextPlace();
    const kind = conditionalLineKind(line);
    const held = blocks.isInComment() ? null : singleLineConditional(line);
    const heldFence = held !== null && isHeldRead && movesBlocks(blocks, held.text) ? held.text : null;
    // An include may take a tagged part without the text above it.
    const isUnknown = kind === 'endif' || INCLUDE_LINE_RE.test(held?.text ?? line) || TAG_MARKER_RE.test(line);
    if (heldFence !== null) paragraph.read(heldFence);
    else if (isUnknown) paragraph.readUnknown();
    else if (held !== null) paragraph.readOptional(held.text);
    // The lines of a region count only where the render reads it, so its opening line changes nothing.
    // Asciidoctor strips the byte order mark a file may start with.
    else if (kind === null) paragraph.read(this.isFirst ? line.replace(/^\uFEFF/, '') : line);
    this.isFirst = false;
    const wasOpen = blocks.isOpen();
    const isLiteral = blocks.read(heldFence ?? line);
    if (wasOpen && !blocks.isOpen()) paragraph.endBlock();
    return { place, isLiteral };
  }
}

/** Whether a line that a single-line conditional holds opens or closes a block. */
function movesBlocks(blocks: VerbatimScope, held: string): boolean {
  const after = blocks.copy();
  after.read(held);
  return after.openBlocks() !== blocks.openBlocks();
}

/**
 * Whether the blocks of a file may differ with the conditional regions the render reads, as they do where a
 * region holds one of the two fences of a block, or the text above a line that reads as a fence or as the
 * underline of a title.
 *
 * @param content - The file's full text.
 * @returns `false` when every line outside a region stands the same whichever of them the render reads.
 */
export function blocksDependOnRegions(content: string): boolean {
  if (!CONDITIONAL_RE.test(content)) return false;
  const scope = new LineScope();
  const aboveRegions: VerbatimScope[] = [];
  // Follows the lines below a region as if the render skipped it, until both stand the same again.
  let skipping: VerbatimScope | null = null;
  for (const line of content.split('\n')) {
    const kind = conditionalLineKind(line);
    // Whether a comment in a region hides a directive depends on whether the render reads the region.
    if (kind !== null && scope.isInComment() && aboveRegions.length > 0) return true;
    const isDirective = scope.readsDirectives();
    if (isDirective && kind === 'opener') aboveRegions.push(scope.blocks());
    if (isDirective && kind === 'endif') {
      // Two regions whose traces meet stand in more ways than are followed here.
      if (skipping !== null) return true;
      skipping = aboveRegions.pop() ?? null;
    }
    const above = isDirective && singleLineConditional(line) !== null ? scope.blocks() : null;
    scope.read(line, isDirective);
    if (above === null && skipping === null) continue;
    const after = scope.blocks();
    if (above !== null && above.openBlocks() !== after.openBlocks()) return true;
    if (skipping === null) continue;
    skipping.read(line);
    if (skipping.openBlocks() !== after.openBlocks()) return true;
    if (skipping.standing() === after.standing()) skipping = null;
  }
  return false;
}
