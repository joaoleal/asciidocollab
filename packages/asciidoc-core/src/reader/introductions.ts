/** What a part of a book starts with: nothing yet, an introduction of its own, or blocks Asciidoctor puts into one. */
type PartStart = 'empty' | 'introduction' | 'blocks';

/**
 * Knows where the render leaves out a block because it is the introduction of no part, or the abstract of a book without
 * a title (`convert_open` of the HTML converter).
 */
export class Introductions {
  /** Null outside of a part. */
  private part: PartStart | null = null;
  /** Whether the book starts with an abstract, which then belongs to nothing. */
  private hasLooseStart = false;
  private isAtStart = true;

  /**
   * Starts at the body of a document.
   *
   * @param isBook - Whether the document is a book, where alone there are parts.
   * @param hasTitle - Whether it has a title, below which an abstract may stand.
   */
  constructor(private readonly isBook: boolean, private readonly hasTitle: boolean) {}

  /**
   * Notes the title of a section or part.
   *
   * @param level - Its level in the render, 0 for a part.
   */
  startSection(level: number): void {
    this.part = this.isBook && level === 0 ? 'empty' : null;
    this.isAtStart = false;
    this.hasLooseStart = false;
  }

  /** Notes that a block of the document or a section, and not one in another block, is about to be read. */
  startBlock(style: string | null): void {
    if (this.isAtStart) this.hasLooseStart = this.isBook && !this.hasTitle && style === 'abstract';
    this.isAtStart = false;
  }

  /** Notes that such a block has been read. */
  endBlock(style: string | null, isOpen: boolean): void {
    if (this.part === 'empty') this.part = style === 'partintro' || isOpen ? 'introduction' : 'blocks';
  }

  /**
   * Whether the render leaves out a block with all that stands in it.
   *
   * @param kind - What the block is, by its style or fence.
   * @param isInBlock - Whether it stands in another block.
   * @returns True where nothing of it is shown.
   */
  leavesOut(kind: string, isInBlock: boolean): boolean {
    if (kind === 'abstract') return this.hasLooseStart && !isInBlock;
    return kind === 'partintro' && (isInBlock || this.part === null || this.part === 'blocks');
  }
}
