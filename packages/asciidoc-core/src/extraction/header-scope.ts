/**
 * Follows the header of a document. Right under its title Asciidoctor reads the author, then the revision, so
 * neither line opens a paragraph that takes in a section title below it.
 */
import { isBoundaryBlockConstruct } from './grammar';

/** Another line of a header that leaves the author or the revision still to come: an entry, a comment or a directive. */
const PASSES_RE = /^(?::!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:|\/\/|(?:ifn?def|ifeval|endif|include)::)/u;

/** The fence of a comment block, which a header may hold. */
const COMMENT_FENCE_RE = /^\/{4,}$/;

/** An attribute line that names no style: below one that does, a title is a section's, not the document's. */
const UNSTYLED_ATTRIBUTES_RE = /^\[[[.#%]/;

/** Where a line stands to the header: above the title, where the author or then the revision is told, or past both. */
type HeaderPlace = 'aboveTitle' | 'author' | 'revision' | 'over';

/** Tells the author and revision lines from the first lines of paragraphs. */
export class HeaderScope {
  private place: HeaderPlace = 'aboveTitle';

  /**
   * A follower of its own that starts where this one is.
   *
   * @returns A follower whose reading leaves this one where it is.
   */
  copy(): HeaderScope {
    return Object.assign(new HeaderScope(), this);
  }

  /**
   * Whether the author is still to come below the document title.
   *
   * @returns `true` right under the title, entries and comments between them left out.
   */
  isAuthorNext(): boolean {
    return this.place === 'author';
  }

  /** Takes in a blank line, which ends a header but may stand above its title. */
  readBlank(): void {
    if (this.place !== 'aboveTitle') this.place = 'over';
  }

  /**
   * Takes in the opening fence of a block.
   *
   * @param fence - The fence without trailing whitespace.
   */
  readFence(fence: string): void {
    if (!COMMENT_FENCE_RE.test(fence)) this.place = 'over';
  }

  /**
   * Takes in a title.
   *
   * @param isDocumentLevel - Whether it has the level of a document's title, and stands for no discrete heading.
   */
  readTitle(isDocumentLevel: boolean): void {
    // A second title right under the first is the other of two that a condition chooses between.
    this.place = isDocumentLevel && (this.place === 'aboveTitle' || this.place === 'author') ? 'author' : 'over';
  }

  /**
   * Takes in a line outside every block and paragraph, before it is read as a title: Asciidoctor takes whatever
   * stands under the author for the revision, a title too.
   *
   * @param line - The line, neither blank nor a fence.
   * @returns Whether the line is the revision.
   */
  readRevision(line: string): boolean {
    if (this.place === 'over') return false;
    if (isBoundaryBlockConstruct(line)) {
      const leadsToTitle = this.place === 'aboveTitle' && UNSTYLED_ATTRIBUTES_RE.test(line);
      if (!PASSES_RE.test(line) && !leadsToTitle) this.place = 'over';
      return false;
    }
    if (this.place !== 'revision') return false;
    this.place = 'over';
    return true;
  }

  /**
   * Takes in a line of text that starts a block of its own unless it is the author.
   *
   * @returns Whether the line is the author.
   */
  readText(): boolean {
    const isAuthor = this.place === 'author';
    this.place = isAuthor ? 'revision' : 'over';
    return isAuthor;
  }
}
