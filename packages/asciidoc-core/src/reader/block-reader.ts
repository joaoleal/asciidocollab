import { anchorLabelsIn, leadingAnchorOf } from './anchor-labels';
import { BlockAttributes } from './block-attributes';
import type { DocumentAttributes } from './document-attributes';
import { HeaderReader } from './header-reader';
import { Introductions } from './introductions';
import { ALL_LISTS, blockMacroOf, fenceOf, isAnyItem, isAttributeLine, isBreak, isIndented, itemOf, siblingItem, titleOf, type BlockMacro, type Fence, type ItemLine, type ListType } from './line-grammar';
import { LineList, LineReader, type LineLimit, type LineSource, type TakenLines } from './line-reader';
import { LinesAboveReader, type TitleAhead, type DocumentContext } from './lines-above';
import { takeItemLines } from './list-item-lines';
import { Preprocessor, type PreprocessorContext } from './preprocessor';
import { isBlank, partOf, type SourceLine } from './source-line';
import type { LineKind, NotedText } from './structure';
import { BASIC_SUBSTITUTIONS, NORMAL_SUBSTITUTIONS, resolveSubstitutions, TITLE_SUBSTITUTIONS, VERBATIM_SUBSTITUTIONS, type Substitution } from './substitutions';
import { readTableCells, type TableCell } from './table-cells';

/** How deep blocks, list items and cells may stand in each other. What stands deeper is not read. */
const MAX_NESTING = 200;

/** How many lines are read again at most for copies of cells. */
const MAX_COPIED_LINES = 100_000;

/** What became of the lines at a block: a paragraph, which a list item can take into its text, another block, or none. */
type ReadBlock = 'paragraph' | 'other' | null;

/** How a block starts. */
interface BlockStart {
  /** Whether the render shows the title above it, or gives it to the block below. */
  readonly title?: 'shown' | 'hidden' | 'below';
  /** Whether it is part of the item above it, so that nothing above it counts. */
  readonly isFolded?: boolean;
}

/** Where a block stands, as far as it changes how it is read. */
interface BlockPosition {
  /** Right under a list item without a text so far, where nearly everything is that text. */
  readonly isTextOnly: boolean;
  /** The kind of the list whose item the block stands in. */
  readonly list: ListType | null;
  /** The text of the list item, of which a paragraph becomes part, or null where it stays a paragraph. */
  readonly foldsInto: { readonly text: NotedText | null } | null;
}

const ANYWHERE: BlockPosition = { isTextOnly: false, list: null, foldsInto: null };

const VERBATIM_STYLES = new Set(['literal', 'listing', 'source', 'verse']);
const ADMONITIONS = new Set(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']);
/** The styles that make a paragraph a block of another kind, besides those of code. */
const PARAGRAPH_STYLES = new Set(['comment', 'example', 'open', 'pass', 'quote', 'sidebar', 'abstract', 'partintro', ...ADMONITIONS]);
const ADMONITION_START = /^(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION):[ \t]+/;

/** What the lines of a block are, and what is usually done to their text. */
type TextContent = readonly [kind: LineKind, usual: readonly Substitution[]];

const TEXT: TextContent = ['text', NORMAL_SUBSTITUTIONS];
const CODE: TextContent = ['verbatim', VERBATIM_SUBSTITUTIONS];
const FORMULA: TextContent = ['passthrough', BASIC_SUBSTITUTIONS];

/** The blocks whose lines are not read as blocks themselves. */
const TEXT_BLOCKS: ReadonlyMap<string, TextContent> = new Map([
  ['listing', CODE], ['source', CODE], ['literal', CODE], ['fenced_code', CODE], ['verse', ['verbatim', NORMAL_SUBSTITUTIONS]], ['pass', ['passthrough', []]], ['stem', FORMULA], ['latexmath', FORMULA], ['asciimath', FORMULA],
]);

/** Everything the reading of one document needs. */
export interface BlockReaderContext extends PreprocessorContext, DocumentContext {
  /** How deep in other blocks the document stands. */
  readonly depth: number;
  /** For a cell of a table, the attributes the text around it sees, where counters in the text of the cell count. */
  readonly shownAround?: DocumentAttributes;
}

/**
 * Reads the blocks of a document in the order and with the steps of Asciidoctor (`Parser`). It keeps no tree: what it
 * finds goes to the recorder.
 */
export class BlockReader {
  private readonly linesAbove: LinesAboveReader;
  /** The attributes as shown text sees them: an entry counts there only from the block below it on. */
  private shown: DocumentAttributes;
  private depth: number;
  private introductions = new Introductions(false, false);

  /**
   * Gets ready for one document.
   *
   * @param context - Its attributes, where to note what is found, and how includes are resolved.
   */
  constructor(private readonly context: BlockReaderContext) {
    this.linesAbove = new LinesAboveReader(context);
    this.shown = context.attributes;
    this.depth = context.depth;
  }

  /**
   * Reads a whole document (`Parser.parse`).
   *
   * @param source - Its lines.
   * @param hasHeader - False for a chapter by itself, which stands below the header of another file.
   * @returns The attributes its text sees at the end.
   */
  readDocument(source: LineSource, hasHeader: boolean): DocumentAttributes {
    const { attributes } = this.context;
    const reader = new LineReader(source);
    const { above, hasTitle } = hasHeader ? new HeaderReader(this.context, this.linesAbove).read(reader) : { above: new BlockAttributes(), hasTitle: true };
    above.entries.length = 0;
    attributes.endHeader();
    this.shown = attributes.forText(this.context.shownAround ?? null);
    this.introductions = new Introductions(attributes.doctype === 'book', hasTitle);
    this.readBody(reader, above);
    return this.shown;
  }

  /** Reads the sections and the blocks in them (`Parser.nextSection`), whose nesting nothing here depends on. */
  private readBody(reader: LineReader, start: BlockAttributes): void {
    let above = start;
    reader.skipBlankLines();
    for (let next = this.linesAbove.read(reader, above); next !== undefined; next = this.linesAbove.read(reader, above)) {
      const title = this.linesAbove.titleAhead(reader, above);
      if (title !== null) {
        above = this.readSectionTitle(reader, title, above);
        reader.skipBlankLines();
        continue;
      }
      const isOpen = fenceOf(next.text)?.context === 'open' && (above.style === null || above.style === 'open');
      this.introductions.startBlock(above.style);
      if (this.readBlock(reader, above, ANYWHERE, next) !== null) {
        this.introductions.endBlock(above.style, isOpen);
        above = new BlockAttributes();
      }
      reader.skipBlankLines();
    }
    this.keepWaiting(above);
  }

  /** Notes what stands above no block, because the text ends. In an include that is not known there is one to it. */
  private keepWaiting(above: BlockAttributes): void {
    if (this.context.recorder.hasUnknown) this.startBlock(above);
    else for (const entry of above.entries) this.shown.replay(entry);
  }

  /** Reads the title of a section (`Parser.initializeSection`). A block title above it goes to the block below it. */
  private readSectionTitle(reader: LineReader, title: TitleAhead, above: BlockAttributes): BlockAttributes {
    const { attributes } = this.context;
    const isSpecial = attributes.doctype === 'book' && !/^(?:abstract|sect\d)?$/.test(above.style ?? '');
    const level = Math.max(isSpecial ? 1 : 0, title.level + attributes.levelOffset);
    this.introductions.startSection(level);
    this.startBlock(above, { title: 'below' });
    this.linesAbove.readTitle(reader, title, above, 'section', level);
    const below = new BlockAttributes();
    below.title = above.title;
    return below;
  }

  /** Reads the blocks between the fences of another, or in a cell or list item (`Parser.parseBlocks`). */
  private readBlocks(lines: readonly SourceLine[]): void {
    this.readNested(lines, (reader) => {
      while (reader.peek() !== undefined) this.readBlock(reader, new BlockAttributes());
    });
  }

  private readNested(lines: readonly SourceLine[], read: (reader: LineReader) => void): void {
    if (this.depth >= MAX_NESTING) {
      this.markText(lines, 'too-deep');
      return;
    }
    this.depth++;
    read(new LineReader(new LineList(lines)));
    this.depth--;
  }

  /**
   * Reads one block (`Parser.nextBlock`). What its title sets counts for the conditions below the lines read for it.
   *
   * @param reader - Stands above it, or above the blank lines before it.
   * @param above - What stands above the block. A comment empties it, as what it says is for no block.
   * @param position - Where the block stands.
   * @param next - Its first line, where those above it are read already.
   * @returns What was read, or null for a comment, a dropped macro or the end of the text.
   */
  private readBlock(reader: LineReader, above: BlockAttributes, position = ANYWHERE, next?: SourceLine): ReadBlock {
    const read = this.readUntitled(reader, above, position, next);
    if (read !== null && above.title !== null) this.context.attributes.carryOut([above.title]);
    return read;
  }

  private readUntitled(reader: LineReader, above: BlockAttributes, position: BlockPosition, next?: SourceLine): ReadBlock {
    const skipped = reader.skipBlankLines();
    if (skipped === null) return null;
    const isTextOnly = position.isTextOnly && skipped.length === 0;
    const line = next ?? this.linesAbove.read(reader, above, isTextOnly);
    if (line === undefined) {
      if (this.context.recorder.hasUnknown) this.startBlock(above);
      return null;
    }
    reader.take();
    const fence = fenceOf(line.text);
    if (fence !== null) return this.readFenced(reader, line, fence, above);
    const { style } = above;
    if (style === null || !VERBATIM_STYLES.has(style)) {
      const read = this.readOneLiner(line, above, isTextOnly);
      if (read !== undefined) return read;
    }
    reader.putBack([line]);
    if (style !== null && VERBATIM_STYLES.has(style)) return this.readStyled(reader, above, style);
    const item = itemOf(line.text, ALL_LISTS);
    if (item !== null) {
      this.startBlock(above);
      this.readList(reader, line, item);
      return 'other';
    }
    if (this.readsDiscreteTitle(reader, line, above)) return 'other';
    if (style !== null && PARAGRAPH_STYLES.has(style)) return this.readStyled(reader, above, style);
    return this.readParagraph(reader, line, above, { ...position, isTextOnly, list: skipped.length === 0 ? position.list : null });
  }

  /** Reads a break or a block macro; undefined for a line that is neither. */
  private readOneLiner(line: SourceLine, above: BlockAttributes, isTextOnly: boolean): ReadBlock | undefined {
    const { recorder } = this.context;
    const { text } = line;
    if (isBreak(text) && (!isTextOnly || isIndented(text))) {
      recorder.mark(line, 'break');
      this.startBlock(above, { title: 'hidden' });
      return 'other';
    }
    const macro = isIndented(text) ? null : blockMacroOf(text);
    return macro === null ? undefined : this.readMacro(line, macro, above);
  }

  private readMacro(line: SourceLine, macro: BlockMacro, above: BlockAttributes): ReadBlock {
    const { attributes, recorder } = this.context;
    recorder.mark(line, 'macro');
    above.addMacroList(line, macro.start, line.text.slice(macro.start, -1), attributes);
    if (macro.target.includes('{') && attributes.substituteOrDrop(macro.target) === null) {
      above.clear();
      return null;
    }
    const isLeftOut = macro.name === 'toc' && !(attributes.has('toc') && attributes.get('toc-placement') === 'macro');
    this.startBlock(above, { title: isLeftOut ? 'hidden' : 'shown' });
    // The title of an image is not replaced before the whole document is read.
    if (macro.name === 'image') above.title = null;
    return 'other';
  }

  private readsDiscreteTitle(reader: LineReader, line: SourceLine, above: BlockAttributes): boolean {
    if (above.style !== 'discrete' && above.style !== 'float') return false;
    const title = titleOf(line.text, reader.peekBelow()?.text);
    if (title === null) return false;
    this.startBlock(above, { title: 'hidden' });
    above.title = null;
    this.linesAbove.readTitle(reader, { ...title, line }, above, 'discrete', Math.max(0, title.level + this.context.attributes.levelOffset));
    return true;
  }

  /** Notes what the lines above a block give it, now that it is known to be one. */
  private startBlock(above: BlockAttributes, { title = 'shown', isFolded = false }: BlockStart = {}): void {
    const { recorder, isNested } = this.context;
    if (!isFolded) for (const entry of above.entries) this.shown.replay(entry);
    if (above.id?.place) recorder.add({ type: 'anchor', id: above.id.id, place: above.id.place, isTarget: !isFolded, isNested });
    if (above.title === null || title === 'below' || isFolded) return;
    const noted = this.addEarlyMarkup([above.title], TITLE_SUBSTITUTIONS);
    if (noted !== null) noted.isShown = title === 'shown';
  }

  // ── Text ──────────────────────────────────────────────────────────────────

  private addMarkup(lines: readonly SourceLine[], substitutions: readonly Substitution[]): NotedText | null {
    return this.context.recorder.addMarkup(this.shown.linesShown(lines, substitutions), substitutions, this.context.isNested);
  }

  /** Adds the text of an item, a term, a block title or a cell, whose references are replaced ahead of those in paragraphs. */
  private addEarlyMarkup(lines: readonly SourceLine[], substitutions = NORMAL_SUBSTITUTIONS): NotedText | null {
    return this.context.recorder.addMarkup(this.shown.linesOfEarlyText(lines, substitutions), substitutions, this.context.isNested);
  }

  private addText(lines: readonly SourceLine[], [kind, usual]: TextContent, subs: string | undefined): void {
    this.markText(lines, kind);
    const substitutions = resolveSubstitutions(subs, usual);
    this.addMarkup(lines, substitutions);
    // A `{set:}` or a counter in a block counts for the text of the blocks below it, and not for conditions. In a title,
    // a list item or the cell of a table it does not, as Asciidoctor replaces their references ahead of all others.
    this.shown.carryOut(lines, substitutions);
  }

  private markText(lines: readonly SourceLine[], kind: LineKind): void {
    this.context.recorder.markAll(lines.filter((line) => line.text !== ''), kind);
  }

  /** Takes the lines of a paragraph (`Parser.readParagraphLines`). */
  private takeParagraph(reader: LineReader, list: ListType | null, limit: LineLimit = {}): TakenLines {
    const stop = (line: SourceLine): boolean =>
      (line.isJoint === true && line.text === '') || fenceOf(line.text) !== null || isAttributeLine(line.text) || (list !== null && isAnyItem(line.text));
    const taken = reader.takeUntil({ stopsAtJoint: true, stop, ...limit });
    this.context.recorder.markAll(taken.comments, 'comment');
    return taken;
  }

  private readParagraph(reader: LineReader, first: SourceLine, above: BlockAttributes, { isTextOnly, list, foldsInto }: BlockPosition): ReadBlock {
    if (isIndented(first.text) && !above.style) {
      const { lines } = this.takeParagraph(reader, list, { keepsComments: !isTextOnly });
      const isText = isTextOnly || list === 'dlist';
      this.finishParagraph(lines, above, isText ? TEXT : CODE, isText ? foldsInto : null);
      return isText ? 'paragraph' : 'other';
    }
    const { lines } = this.takeParagraph(reader, list);
    if (!isTextOnly && this.readsSpecialParagraph(lines, above)) return 'other';
    this.finishParagraph(lines, above, TEXT, foldsInto);
    this.countLabels(lines);
    return 'paragraph';
  }

  /** Carries out what the labels of the anchors in a paragraph set and count (`Parser.catalogInlineAnchors`). */
  private countLabels(lines: readonly SourceLine[]): void {
    for (const { text } of lines) for (const label of anchorLabelsIn(text)) this.context.attributes.substitute(label);
  }

  /** The same for the anchor an item, a term or a cell starts with; one of a term without a label has the text behind it. */
  private countLeadingLabel(text: string, isTerm = false): void {
    const anchor = text.includes('{') ? leadingAnchorOf(text) : null;
    if (anchor !== null) this.context.attributes.substitute(isTerm && anchor.label === '' ? anchor.behind.trimStart() : anchor.label);
  }

  private finishParagraph(lines: readonly SourceLine[], above: BlockAttributes, content: TextContent, foldsInto: BlockPosition['foldsInto'] = null): void {
    this.startBlock(above, { isFolded: foldsInto !== null });
    if (foldsInto === null) {
      this.addText(lines, content, above.get('subs'));
      return;
    }
    this.markText(lines, 'text');
    if (foldsInto.text === null) this.addEarlyMarkup(lines);
    else this.context.recorder.extendMarkup(foldsInto.text, this.shown.linesOfEarlyText(lines));
  }

  /** Reads a paragraph that is a block of another kind by how it starts: an admonition, or a quote as in Markdown or in `"`. */
  private readsSpecialParagraph(lines: readonly SourceLine[], above: BlockAttributes): boolean {
    const [first, ...others] = lines;
    const label = ADMONITION_START.exec(first.text)?.[0];
    if (label !== undefined) {
      this.context.recorder.mark(first, 'text');
      this.finishParagraph([partOf(first, label.length), ...others], above, TEXT);
      this.countLabels(lines);
      return true;
    }
    if (first.text.startsWith('> ')) {
      this.readMarkdownQuote(lines, above);
      this.countLabels(lines);
      return true;
    }
    return first.text.startsWith('"') && this.readsQuotedParagraph(lines, above);
  }

  private readMarkdownQuote(lines: readonly SourceLine[], above: BlockAttributes): void {
    this.startBlock(above);
    this.context.recorder.markAll(lines, 'text');
    const quoted = lines.map((line) => {
      if (line.text === '>') return partOf(line, 1);
      return line.text.startsWith('> ') ? partOf(line, 2) : line;
    });
    const credit = quoted.at(-1);
    const hasCredit = credit?.text.startsWith('-- ') === true;
    this.readBlocks(hasCredit ? quoted.slice(0, -1) : quoted);
    if (credit !== undefined && hasCredit) this.addCredit(credit);
    else this.addAttribution(above, false);
  }

  /** Adds who said it and where, as the list above a quotation has it, whose references are replaced already. */
  private addAttribution(above: BlockAttributes, hasPlaces = true): void {
    for (const line of above.attribution(hasPlaces)) this.addMarkup([line], NORMAL_SUBSTITUTIONS);
  }

  /** Adds who said it, behind the `-- `, whose references the render replaces at once. */
  private addCredit(line: SourceLine): void {
    const credit = partOf(line, 3);
    this.addMarkup([credit], NORMAL_SUBSTITUTIONS);
    this.context.attributes.carryOut([credit]);
  }

  private readsQuotedParagraph(lines: readonly SourceLine[], above: BlockAttributes): boolean {
    const credit = lines.at(-1);
    const last = lines.at(-2);
    if (credit === undefined || last === undefined || !credit.text.startsWith('-- ') || !last.text.endsWith('"')) return false;
    this.context.recorder.markAll(lines, 'text');
    const withoutEnd = [...lines.slice(0, -2), partOf(last, 0, last.text.length - 1)];
    this.finishParagraph(withoutEnd.map((line, index) => (index === 0 ? partOf(line, 1) : line)), above, TEXT);
    this.addCredit(credit);
    this.countLabels(lines.slice(0, -1));
    return true;
  }

  /** Reads a paragraph that is a block of another kind by the style above it (`Parser.buildBlock` without a terminator). */
  private readStyled(reader: LineReader, above: BlockAttributes, style: string): ReadBlock {
    if (style === 'comment') {
      const { lines } = this.takeParagraph(reader, null, { isAsWritten: true });
      this.context.recorder.markAll(lines, 'comment');
      above.clear();
      return null;
    }
    const isCode = VERBATIM_STYLES.has(style);
    const { lines } = isCode ? reader.takeUntil({ stopsAtJoint: true, keepsComments: true, takesBlank: true }) : this.takeParagraph(reader, null);
    this.readContent(style, above, () => {
      if (style === 'quote' || style === 'verse') this.addAttribution(above);
      this.addText(lines, TEXT_BLOCKS.get(style) ?? TEXT, above.get('subs'));
    });
    return 'other';
  }

  // ── Delimited blocks ──────────────────────────────────────────────────────

  private readFenced(reader: LineReader, line: SourceLine, fence: Fence, above: BlockAttributes): ReadBlock {
    const { recorder } = this.context;
    const { style } = above;
    let context: string = fence.context;
    if (style !== null && fence.styles.has(style)) context = style;
    else if (style !== null && ADMONITIONS.has(style) && fence.styles.has('admonition')) context = 'admonition';
    const isComment = context === 'comment';
    const { lines, comments, last } = reader.takeUntil({ terminator: fence.terminator, isAsWritten: isComment, keepsComments: context !== 'table' });
    recorder.addFenced(line, fence, last);
    if (context === 'table') recorder.addTable(lines, last);
    recorder.markAll(comments, 'comment');
    for (const fenceLine of [line, last]) recorder.mark(fenceLine, isComment ? 'comment' : 'fence');
    if (isComment) {
      recorder.markAll(lines, 'comment');
      above.clear();
      return null;
    }
    this.readContent(context, above, () => {
      if (context === 'quote' || context === 'verse') this.addAttribution(above);
      const content = TEXT_BLOCKS.get(context);
      if (content !== undefined) this.addText(lines, content, above.get('subs'));
      else if (context === 'table') this.readTable(lines, fence, above);
      else this.readBlocks(lines);
    });
    return 'other';
  }

  /** Reads what stands in a block that may be left out as a whole. Entries above such a block still count. */
  private readContent(kind: string, above: BlockAttributes, read: () => void): void {
    const { recorder, depth } = this.context;
    const point = recorder.checkpoint();
    this.startBlock(above, { title: kind === 'pass' ? 'hidden' : 'shown' });
    const isLeftOut = this.introductions.leavesOut(kind, this.depth > depth);
    if (!isLeftOut) {
      read();
      return;
    }
    const around = this.shown;
    this.shown = around.copy();
    read();
    this.shown = around;
    above.title = null;
    recorder.hideMarkupSince(point);
  }

  private readTable(lines: readonly SourceLine[], fence: Fence, above: BlockAttributes): void {
    const { recorder, isNested } = this.context;
    this.markText(lines, 'table');
    for (const cell of readTableCells(lines, { attributes: above.values, fence: fence.terminator, isNested, spent: this.context.spent })) {
      const point = recorder.checkpoint();
      if (cell.content === 'asciidoc') this.readCopies(cell);
      else if (cell.content !== 'literal') this.addEarlyMarkup(cell.lines);
      if (cell.content === 'text') this.countLeadingLabel(cell.lines[0]?.text ?? '');
      if (cell.shown > 0) continue;
      recorder.hideMarkupSince(point);
      recorder.hideAnchorsSince(point);
    }
  }

  /**
   * Reads an AsciiDoc cell once, and again for each copy as far as one counts on from the other. What a copy that the
   * render drops says in its text does not count. Asciidoctor.js shows nothing of a cell in a description list, as it
   * forgets to render it; such a cell is read like any other, as Asciidoctor itself shows it.
   */
  private readCopies({ lines, shown, dropped }: TableCell): void {
    const { recorder, spent } = this.context;
    const counts = lines.some((line) => line.text.includes('{counter')) || lines[0]?.text.startsWith('include::') === true;
    const copies = counts ? shown + dropped : 1;
    for (let copy = 0; copy < copies; copy++) {
      if (copy > 0 && spent.copiedLines > MAX_COPIED_LINES) return;
      if (copy > 0) spent.copiedLines += lines.length;
      const point = recorder.checkpoint();
      const around = this.shown;
      if (copy >= shown) this.shown = around.copy();
      this.readCell(lines);
      this.shown = around;
      if (copy > 0) recorder.goBackTo(point);
    }
  }

  /** Reads an AsciiDoc cell, which is a document of its own (`Table.Cell`). */
  private readCell(lines: readonly SourceLine[]): void {
    this.readNested(lines, () => {
      const [first, ...others] = lines;
      if (first === undefined) return;
      // Only the first line of a cell is asked for a directive again, as all lines were when the table was read.
      const start = first.text.includes('::') ? new Preprocessor([first], this.context) : new LineList([first]);
      const read: SourceLine[] = [];
      for (let line = start.next(); line !== undefined; line = start.next()) read.push(line);
      const cell = new BlockReader({ ...this.context, attributes: this.context.attributes.forCell(), isNested: true, depth: this.depth, shownAround: this.shown });
      cell.readDocument(new LineList([...read, ...others]), true);
    });
  }

  // ── Lists ─────────────────────────────────────────────────────────────────

  /** Reads a list from its first item on (`Parser.parseList`, `parseDescriptionList`, `parseCalloutList`). */
  private readList(reader: LineReader, first: SourceLine, firstItem: ItemLine): void {
    const { type, marker } = firstItem;
    const goesOn = type === 'ulist' || type === 'olist';
    let line = first;
    for (let item: ItemLine | null = firstItem; item !== null; ) {
      this.readItem(reader, line, item);
      if (goesOn) reader.skipBlankLines();
      const next = reader.peek();
      if (next === undefined || isBlank(next)) return;
      line = next;
      item = type === 'dlist' ? siblingItem(next.text, type, marker) : itemOf(next.text, [type]);
    }
  }

  /** Reads an item with everything that belongs to it (`Parser.parseListItem`). */
  private readItem(reader: LineReader, line: SourceLine, item: ItemLine): void {
    const { recorder } = this.context;
    reader.take();
    recorder.mark(line, item.type === 'dlist' ? 'term' : 'item');
    if (item.term === undefined) this.countLeadingLabel(line.text.slice(item.start));
    else {
      this.addEarlyMarkup([partOf(line, item.term.start, item.term.end)]);
      this.countLeadingLabel(line.text.slice(item.term.start, item.term.end), true);
    }
    const text = item.start === -1 ? null : this.addEarlyMarkup([partOf(line, item.start)]);
    this.readNested(takeItemLines(reader, item, recorder), (inner) => this.readItemBlocks(inner, item, text));
  }

  private readItemBlocks(reader: LineReader, item: ItemLine, text: NotedText | null): void {
    const comments = reader.takeLineComments();
    const next = reader.peek();
    if (next === undefined) {
      this.context.recorder.markAll(comments, 'comment');
      return;
    }
    reader.putBack(comments);
    const isAdjacent = next.text !== '';
    let isTextOnly = item.type === 'dlist' ? item.start === -1 : isAdjacent;
    for (let hasBlock = false; reader.peek() !== undefined; isTextOnly = false) {
      const read = this.readBlock(reader, new BlockAttributes(), { isTextOnly, list: item.type, foldsInto: isAdjacent && !hasBlock ? { text } : null });
      hasBlock ||= read !== null;
    }
  }
}
