import { BlockAttributes } from './block-attributes';
import { readEntryName, type DocumentAttributes } from './document-attributes';
import { anchorAtEndOf, attributeListOf, blockAnchorOf, blockTitleOf, entryOf, isCommentFence, isLineComment, titleOf, type EntryLine, type TitleLine } from './line-grammar';
import type { LineReader } from './line-reader';
import { partOf, type SourceLine } from './source-line';
import { placeOf, type HeadingEvent, type StructureRecorder } from './structure';
import { TITLE_SUBSTITUTIONS } from './substitutions';

/** What the header and the body of a document share. */
export interface DocumentContext {
  /** As conditions see them. */
  readonly attributes: DocumentAttributes;
  /** Learns what is found. */
  readonly recorder: StructureRecorder;
  /** Whether the document is an AsciiDoc cell of a table. */
  readonly isNested: boolean;
}

/** Reads what stands above blocks and titles: entries, attribute lists, anchors, block titles and comments. */
export class LinesAboveReader {
  /**
   * Gets ready for one document.
   *
   * @param context - What its header and body share.
   */
  constructor(private readonly context: DocumentContext) {}

  /**
   * Reads the lines above a block and the blank lines between them (`Parser.parseBlockMetadataLines`).
   *
   * @param reader - Stands at the first of them.
   * @param above - Learns what they say.
   * @param isTextOnly - Whether they stand below the text of a list item, where only comments and brackets count.
   * @returns False when the text ends with them.
   */
  read(reader: LineReader, above: BlockAttributes, isTextOnly = false): boolean {
    for (let line = reader.peek(); line !== undefined && this.takes(reader, line, above, isTextOnly); line = reader.peek()) {
      reader.take();
      if (reader.skipBlankLines() === null) return false;
    }
    return reader.peek() !== undefined;
  }

  /** Reads the entries in the header and the comments around them (`Parser.processAttributeEntries`). */
  readHeaderEntries(reader: LineReader): void {
    for (this.takeComments(reader); ; this.takeComments(reader)) {
      const line = reader.peek();
      const entry = line === undefined ? null : entryOf(line.text);
      if (line === undefined || entry === null) return;
      this.readEntry(reader, line, entry, null);
      reader.take();
    }
  }

  /**
   * The title the next line holds, unless the style above it makes it one of no section (`Parser.isNextLineSection`).
   *
   * @param reader - Stands at the line.
   * @param above - What stands above it.
   * @returns The title, or null.
   */
  titleAhead(reader: LineReader, above: BlockAttributes): TitleLine | null {
    if (above.style === 'discrete' || above.style === 'float') return null;
    const below = reader.peekBelow(above.style === 'comment');
    return titleOf(reader.peek()?.text ?? '', below?.text);
  }

  /**
   * Takes a title and notes the heading (`Parser.parseSectionTitle`).
   *
   * @param reader - Stands at its line.
   * @param title - What {@link titleAhead} found.
   * @param above - What stands above it, whose id goes before one at the end of the title.
   * @param role - What it is the title of.
   * @param level - Its level in the render.
   * @returns The text of the title, without an anchor at its end.
   */
  readTitle(reader: LineReader, title: TitleLine, above: BlockAttributes, role: HeadingEvent['role'], level: number): string {
    const { recorder, isNested, attributes } = this.context;
    const line = reader.take();
    recorder.mark(line, 'title');
    if (title.isUnderlined) recorder.mark(reader.take(), 'underline');
    // The render takes the anchor off the title of a document, but gives nothing the id.
    const anchor = above.id === null || role === 'document' ? anchorAtEndOf(title.text) : null;
    const text = anchor?.title ?? title.text;
    const place = line === undefined ? null : placeOf(line, title.start, title.start + text.length);
    if (line === undefined || place === null) return text;
    const id = above.id?.id ?? (role === 'document' ? null : (anchor?.id ?? null));
    recorder.add({ type: 'heading', role, level, writtenLevel: title.level, title: text, place, isUnderlined: title.isUnderlined, id, isNested });
    const written = [partOf(line, title.start, title.start + text.length)];
    recorder.addMarkup(role === 'document' ? written : attributes.linesShown(written), TITLE_SUBSTITUTIONS, isNested);
    if (anchor !== null) this.addAnchor(anchor.id, partOf(line, title.start + anchor.start, title.start + anchor.start + anchor.id.length), role !== 'document');
    // The render replaces the references of a title at once, so that a `{set:}` in it counts for the lines below.
    // One of a section waits when nobody needs an id made of it.
    const isReadAtOnce = role === 'discrete' || (role === 'section' && (id === null ? attributes.has('sectids') : id !== ''));
    if (isReadAtOnce) attributes.carryOut(written);
    return text;
  }

  private addAnchor(id: string, line: SourceLine, isTarget: boolean): void {
    const place = placeOf(line);
    if (place !== null) this.context.recorder.add({ type: 'anchor', id, place, isTarget, isNested: this.context.isNested });
  }

  /** Takes in one line, which is left with the reader. An entry or a comment block leaves its last one. */
  private takes(reader: LineReader, line: SourceLine, above: BlockAttributes, isTextOnly: boolean): boolean {
    const { text } = line;
    if (text.startsWith('[')) return this.takesBrackets(line, above);
    if (text.startsWith('/')) return this.takesComment(reader, line, isTextOnly);
    if (isTextOnly) return false;
    if (text.startsWith('.') && blockTitleOf(text) !== null) {
      above.title = partOf(line, 1);
      this.context.recorder.mark(line, 'block-title');
      return true;
    }
    const entry = entryOf(text);
    if (entry === null) return false;
    this.readEntry(reader, line, entry, above);
    return true;
  }

  private takesBrackets(line: SourceLine, above: BlockAttributes): boolean {
    const { recorder, attributes } = this.context;
    const anchor = blockAnchorOf(line.text);
    const list = line.text.startsWith('[[') ? null : attributeListOf(line.text);
    if (anchor === null && list === null) return false;
    if (anchor !== null) above.setAnchor(line, anchor, attributes);
    else if (list !== null) above.addList(line, 1, list, attributes);
    recorder.mark(line, 'attributes');
    return true;
  }

  private takesComment(reader: LineReader, line: SourceLine, isTextOnly: boolean): boolean {
    const { recorder } = this.context;
    if (isLineComment(line.text)) {
      recorder.mark(line, 'comment');
      return true;
    }
    if (isTextOnly || !isCommentFence(line.text)) return false;
    reader.take();
    const { lines, last } = reader.takeUntil({ terminator: line.text, isAsWritten: true, keepsComments: true });
    this.noteComments([line, ...lines], [[line, last]]);
    if (last !== undefined) {
      recorder.mark(last, 'comment');
      reader.putBack([last]);
    }
    return true;
  }

  private takeComments(reader: LineReader): void {
    const { lines, blocks } = reader.takeComments();
    this.noteComments(lines, blocks);
  }

  private noteComments(lines: readonly SourceLine[], blocks: ReadonlyArray<readonly [SourceLine, SourceLine | undefined]>): void {
    const { recorder } = this.context;
    recorder.markAll(lines, 'comment');
    for (const [fence, last] of blocks) recorder.addFenced(fence, { context: 'comment', terminator: fence.text }, last);
  }

  /** Reads an entry with the lines its value is wrapped over (`Parser.processAttributeEntry`). */
  private readEntry(reader: LineReader, first: SourceLine, entry: EntryLine, above: BlockAttributes | null): void {
    const { recorder, attributes, isNested } = this.context;
    const mark = entry.value.slice(-2);
    const start = entry.value;
    let last = first;
    recorder.mark(first, 'entry');
    let isOpen = mark === ' \\' || mark === ' +';
    // In parts, of which only the end is looked at: a value can be wrapped over very many lines.
    const parts = [isOpen ? start.slice(0, -2).trimEnd() : start];
    let end = parts[0]?.slice(-2) ?? '';
    while (isOpen) {
      reader.take();
      const line = reader.peek();
      if (line === undefined || line.text === '') break;
      recorder.mark(line, 'entry');
      last = line;
      const text = line.text.trimStart();
      isOpen = text.endsWith(mark);
      const part = (end === ' +' ? '\n' : ' ') + (isOpen ? text.slice(0, -2).trimEnd() : text);
      parts.push(part);
      end = (end + part).slice(-2);
    }
    const value = parts.join('');
    const { name, isUnset } = readEntryName(entry.name);
    const place = placeOf(first);
    const namePlace = placeOf(first, entry.name.startsWith('!') ? 2 : 1, 1 + entry.name.length - (entry.name.endsWith('!') ? 1 : 0));
    if (place !== null && namePlace !== null) recorder.add({ type: 'entry', name, namePlace, value: isUnset ? null : value, place, end: placeOf(last) ?? place, isNested });
    const stored = attributes.store(entry.name, value);
    if (stored !== null) above?.entries.push(stored);
  }
}
