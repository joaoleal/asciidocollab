import { BLOCK_ATTRIBUTES_RE, isListItemLine } from '../extraction/grammar';
import { setextTitleLevel } from '../extraction/headings';
import { STYLE_RE } from '../extraction/list-scope';
import { ParagraphScope, type LinePlace } from '../extraction/paragraph-scope';

/** Every line that opens a delimited block; group 1 closes a Markdown code block, whatever its language. */
const FENCE_RE = /^(?:-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|\+{4,}|~{4,}|\/{4,}|--|[|,:!]={3,}|(```)[^`]*)$/;

/** The fence that closes a listing, literal or passthrough block, or a Markdown code block. */
const VERBATIM_CLOSING_RE = /^(?:-{4,}|\.{4,}|\+{4,}|```)$/;

/** The fence of a block that holds other blocks, or of a table. */
const COMPOUND_FENCE_RE = /^(?:={4,}|\*{4,}|_{4,}|--|[|,:!]={3,})$/;

/** The fence of a comment block. */
const COMMENT_FENCE_RE = /^\/{4,}$/;

/** A block title, an attribute entry or a comment line, which leaves what stands above the next block in force. */
const METADATA_LINE_RE = /^(?:\.\.?[^\s.]|:!?\w[^:]*:(?:[ \t]|$)|\/\/(?!\/))/;

/** A section title written with its own marker; group 1 is a document title's. */
const MARKED_TITLE_RE = /^(?:([=#])|={2,6}|#{2,6})[ \t]+\S/;

/** A description-list term with no text of its own, which takes the next text for it, even below a blank line. */
const BARE_TERM_RE = /(?::{2,4}|;;)$/;

/** Block attributes that leave the paragraph or list below an ordinary one: an anchor, an id, a role, an option, a list or admonition style. */
const ORDINARY_ATTRIBUTES_RE =
  /^\[(?:\[[^[\]]*\]|[.#%][^,]*|start=\d+|square|circle|disc|none|unstyled|no-bullet|arabic|decimal|(?:lower|upper)(?:alpha|roman)|horizontal|qanda|NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/;

/** An attribute entry whose value goes on over the next line. */
const WRAPPED_ENTRY_RE = /^:.*\\$/;

/**
 * Follows the delimited blocks that stand in no other block, fed the lines of the assembled document that
 * Asciidoctor's parser reads, to find the comment blocks it skips. Asciidoctor reads a block whole, up to
 * its own closing fence, so one open fence is all there is to know.
 *
 * It never guesses: from the first fence that may as well be text (in a `[source]` paragraph or a wrapped
 * attribute value, say) it knows no comment block any more.
 */
export class TopLevelBlocks {
  /** The line that closes the open block. */
  private closing: string | null = null;
  /**
   * The line that closes the listing, literal, passthrough or comment block inside the open one. Nothing
   * else inside a block is followed, so the line that opened it may have been text.
   */
  private innerClosing: string | null = null;
  /** A fence was met that may be text, so what is open is not known from there on. */
  private lost = false;
  /**
   * The paragraph or list item the last line belongs to: an `ordinary` one, which a fence ends, or an
   * `opaque` one, which may hold the fence.
   */
  private paragraph: 'none' | 'ordinary' | 'opaque' = 'none';
  /** The last line of the paragraph, or the fence just read, which the line below may underline as a title. */
  private lastText = '';
  /** Whether that line is a title if it is underlined: it opened its paragraph, at the start of a section's block. */
  private mayBeTitle = false;
  /** Nothing but attributes, entries and comments since a blank line, a title or the end of a block. */
  private atBlockStart = true;
  /** The last text is a term that still waits for its own. */
  private underTerm = false;
  /** Block attributes stand above that may make the next paragraph verbatim. */
  private styled = false;
  /** The style above makes the next open block a comment. */
  private isCommentNext = false;
  /** The paragraph the last line belongs to is a list item's. */
  private inItem = false;
  /** A `+` stands above, which may join the next block to a list item. */
  private joined = false;
  /** Under a document title, up to a blank line, where a fence may be the author line. */
  private inHeader = false;
  /** The last line is an attribute entry whose value goes on. */
  private wraps = false;
  /** The paragraph the last line belongs to, in whichever block it stands. */
  private text = new ParagraphScope();

  /**
   * A tracker of its own that starts where this one is.
   *
   * @returns A tracker whose reading leaves this one where it is.
   */
  copy(): TopLevelBlocks {
    return Object.assign(new TopLevelBlocks(), this, { text: this.text.copy() });
  }

  /**
   * Whether the next line stands in a listing, literal or passthrough block, where it is shown as it is.
   *
   * @returns `true` in such a block, or in one that likely stands in another block; `false` anywhere else,
   *   or once what is open is not known.
   */
  isInVerbatim(): boolean {
    const closing = this.innerClosing ?? this.closing;
    return !this.lost && closing !== null && VERBATIM_CLOSING_RE.test(closing);
  }

  /**
   * Where the next line stands, in whichever block; an attribute entry in a paragraph is text.
   *
   * @returns Whether a block may start there, a paragraph goes on, or neither is certain.
   */
  nextPlace(): LinePlace {
    return this.text.nextPlace();
  }

  /**
   * Finds the end of the comment block a line opens. A comment in another block, or joined to a list item,
   * is not one: Asciidoctor reads the directives in it, with the rest of that block, before it parses any.
   *
   * @param lines - The lines of the file.
   * @param index - The line, which must be the next one to read.
   * @returns The index of the closing fence, or -1 when the line is not certain to open a comment block, or
   *   the file does not close it.
   */
  commentEnd(lines: readonly string[], index: number): number {
    const line = lines[index].trimEnd();
    const isKnown = !this.lost && this.closing === null && !this.joined && !this.wraps && this.paragraph !== 'opaque';
    const isComment = COMMENT_FENCE_RE.test(line) || (this.isCommentNext && line === '--');
    if (!isKnown || !isComment) return -1;
    for (let at = index + 1; at < lines.length; at += 1) if (lines[at].trimEnd() === line) return at;
    return -1;
  }

  /**
   * Moves past a piece of the assembled document.
   *
   * @param text - One line or more.
   */
  read(text: string): void {
    for (const line of text.split('\n')) {
      // In the middle of a paragraph, what looks like an attribute entry is text, and wraps nothing.
      const mayWrap = this.text.nextPlace() !== 'text';
      this.text.read(line);
      this.readLine(line.trimEnd(), mayWrap);
    }
  }

  private readLine(line: string, mayWrap: boolean): void {
    if (this.lost) return;
    if (this.closing !== null) {
      // A Markdown fence with a language may be the text of a two-line title.
      if (setextTitleLevel(this.lastText, line) !== null) this.lost = true;
      this.lastText = '';
      this.readInner(line, this.closing);
      if (line === this.closing) this.closing = null;
      return;
    }
    const wrapped = this.wraps;
    const underlined = this.paragraph === 'none' ? null : setextTitleLevel(this.lastText, line);
    this.wraps = mayWrap && WRAPPED_ENTRY_RE.test(line);
    if (line === '') {
      // Under a second blank line, a bare term takes even a fence for its text.
      const mayTakeFence = this.underTerm && this.atBlockStart;
      this.startBlock();
      this.inHeader = false;
      if (mayTakeFence) this.paragraph = 'opaque';
    } else if (underlined !== null && this.mayBeTitle) {
      this.startBlock();
      this.inHeader = underlined === 0;
    } else if (FENCE_RE.test(line)) {
      this.openBlock(line, wrapped || underlined !== null);
    } else {
      this.readText(line, wrapped);
    }
  }

  /** Follows the block inside the open one, which the open one's own closing fence ends too. */
  private readInner(line: string, closing: string): void {
    if (line === closing || line === this.innerClosing) this.innerClosing = null;
    else if (this.innerClosing === null && COMPOUND_FENCE_RE.test(closing)) {
      const fence = FENCE_RE.exec(line);
      const opened = fence?.[1] ?? line;
      if (fence !== null && (VERBATIM_CLOSING_RE.test(opened) || COMMENT_FENCE_RE.test(opened))) this.innerClosing = opened;
    }
  }

  /** Ends the paragraph where the next line opens a block of its own. */
  private startBlock(): void {
    this.paragraph = 'none';
    this.inItem = false;
    this.atBlockStart = true;
    this.mayBeTitle = false;
  }

  /** Opens the block of a fence, or gives up when the fence may be text. */
  private openBlock(fence: string, mayBeText: boolean): void {
    const isComment = COMMENT_FENCE_RE.test(fence);
    if (mayBeText || this.paragraph === 'opaque' || (this.inHeader && !isComment)) {
      this.lost = true;
      return;
    }
    this.closing = FENCE_RE.exec(fence)?.[1] ?? fence;
    this.lastText = fence;
    this.startBlock();
    // Text right under a block joined to a list item belongs to the item too.
    this.atBlockStart = !this.joined;
    this.joined = false;
    // Block attributes above a comment are those of the block below it.
    this.styled = this.styled && isComment;
    this.isCommentNext = this.isCommentNext && isComment;
  }

  /** Moves past a line that is neither blank, nor a fence, nor the underline of a title. */
  private readText(line: string, wrapped: boolean): void {
    this.mayBeTitle = false;
    this.lastText = line;
    if (wrapped) {
      this.paragraph = 'opaque';
    } else if (line === '+') {
      this.joined = true;
      this.paragraph = this.paragraph === 'opaque' || this.styled ? 'opaque' : 'none';
    } else if (BLOCK_ATTRIBUTES_RE.test(line)) {
      // Right under text, it may stand in a list item, or be text itself.
      this.atBlockStart = this.atBlockStart && this.paragraph === 'none';
      if (this.paragraph === 'ordinary') this.paragraph = 'none';
      this.styled = this.styled || !ORDINARY_ATTRIBUTES_RE.test(line);
      // Right under a document title, the line is its author, and in a list item or a sample, text.
      const isText = this.inHeader || this.inItem || this.paragraph === 'opaque';
      this.isCommentNext = !isText && (STYLE_RE.exec(line)?.[1] ?? (this.isCommentNext ? 'comment' : '')) === 'comment';
    } else if (this.paragraph !== 'none') {
      this.underTerm = BARE_TERM_RE.test(line);
      this.isCommentNext = false;
    } else if (!METADATA_LINE_RE.test(line)) {
      this.startParagraph(line);
      this.underTerm = BARE_TERM_RE.test(line);
      this.atBlockStart = this.paragraph === 'none';
    }
  }

  /** Starts a title, an item or a paragraph; only one that nothing above has a say in may be a title. */
  private startParagraph(line: string): void {
    const isOwnBlock = this.atBlockStart && !this.joined && !this.underTerm;
    const title = MARKED_TITLE_RE.exec(line);
    const isItem = isListItemLine(line);
    if (title !== null && isOwnBlock && !this.inHeader) {
      this.inHeader = title[1] !== undefined;
    } else if (this.styled || (/^[ \t]/.test(line) && !(isItem && isOwnBlock))) {
      this.paragraph = 'opaque';
    } else {
      this.paragraph = 'ordinary';
      this.mayBeTitle = isOwnBlock && !isItem && !this.inHeader;
    }
    this.inItem = isItem;
    this.styled = false;
    this.isCommentNext = false;
    this.joined = false;
  }
}
