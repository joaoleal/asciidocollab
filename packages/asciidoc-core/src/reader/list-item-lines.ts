import { blockTitleOf, entryOf, fenceOf, isAnyItem, isAttributeLine, isLiteralInItem, itemOf, NESTABLE_LISTS, siblingItem, type ItemLine, type ListType } from './line-grammar';
import type { LineReader } from './line-reader';
import { isBlank, type SourceLine } from './source-line';
import type { StructureRecorder } from './structure';

/** What the `+` above a line does: nothing, join the next block, or nothing any more because there was a second one. */
type Continuation = 'none' | 'joins' | 'frozen';

/**
 * Collects the lines of one list item with its nested lists and joined blocks. Each method that takes a line says
 * whether the item goes on; when it does not, the line that ended it is back with the reader.
 */
class ItemLines {
  private readonly lines: SourceLine[] = [];
  private continuation: Continuation = 'none';
  private hasNestedList = false;
  private hasText: boolean;
  /** The place of a `+` below a blank line, which joins a block to an item further up. */
  private detachedJoint: number | null = null;

  constructor(
    private readonly reader: LineReader,
    private readonly item: ItemLine,
    private readonly recorder: StructureRecorder,
  ) {
    this.hasText = item.start !== -1;
  }

  read(): readonly SourceLine[] {
    for (let line = this.reader.take(); line !== undefined && this.takes(line); line = this.reader.take());
    const joint = this.detachedJoint === null ? undefined : this.lines[this.detachedJoint];
    if (this.detachedJoint !== null && joint !== undefined) this.lines[this.detachedJoint] = { ...joint, text: '' };
    for (let last = this.lines.at(-1); last !== undefined && (last.isJoint || last.text === ''); last = this.lines.at(-1)) {
      this.lines.pop();
      if (last.isJoint) break;
    }
    return this.lines;
  }

  private takes(read: SourceLine): boolean {
    if (this.isSibling(read)) return this.endBefore([read]);
    const line = read.text === '+' ? this.asJoint(read) : read;
    const above = this.lines.at(-1);
    if (above?.isJoint) {
      this.startJoining(above);
      if (line.isJoint) {
        if (this.continuation !== 'frozen') this.lines.push(line);
        this.continuation = 'frozen';
        return true;
      }
    }
    if (fenceOf(line.text) !== null) return this.takesBlock(line);
    const isJoined = this.continuation === 'joins';
    if (this.item.type === 'dlist' && !isJoined && isAttributeLine(line.text)) return this.takesAttributes(line);
    if (isJoined && !isBlank(line)) return this.takesJoined(line);
    if (above !== undefined && isBlank(above)) return this.takesBelowBlank(line);
    if (!isBlank(line)) this.hasText = true;
    if (!isBlank(line) && !line.isJoint) this.noteNestedList(line, this.hasNestedList ? ['dlist'] : NESTABLE_LISTS);
    this.lines.push(line);
    return true;
  }

  private endBefore(lines: readonly SourceLine[]): false {
    this.reader.putBack(lines);
    return false;
  }

  /** Adds lines one by one, as a block can have more of them than a call takes arguments. */
  private addAll(lines: readonly SourceLine[]): void {
    for (const line of lines) this.lines.push(line);
  }

  private isSibling(line: SourceLine): boolean {
    return siblingItem(line.text, this.item.type, this.item.marker) !== null;
  }

  private asJoint(line: SourceLine): SourceLine {
    this.recorder.mark(line, 'joint');
    return { ...line, isJoint: true };
  }

  private startJoining(above: SourceLine): void {
    if (this.continuation !== 'none') return;
    this.continuation = 'joins';
    this.hasText = true;
    if (!this.hasNestedList) this.lines[this.lines.length - 1] = { ...above, text: '' };
  }

  /** A delimited block belongs to the item only when it is joined to it. */
  private takesBlock(fence: SourceLine): boolean {
    if (this.continuation !== 'joins') return this.endBefore([fence]);
    const { terminator = '', context = 'open' } = fenceOf(fence.text) ?? {};
    const block = this.reader.takeUntil({ terminator, keepsComments: true });
    if (block.last === undefined) this.recorder.addFenced(fence, { context, terminator }, block.last);
    this.lines.push(fence);
    this.addAll(block.lines);
    if (block.last !== undefined) this.lines.push(block.last);
    this.continuation = 'none';
    return true;
  }

  /** Attributes under a term belong to the item when a list of another kind stands below them, and otherwise end it. */
  private takesAttributes(first: SourceLine): boolean {
    const held = [first];
    let next = this.reader.peek();
    for (; next !== undefined && fenceOf(next.text) === null && (isBlank(next) || isAttributeLine(next.text)); next = this.reader.peek()) {
      held.push(next);
      this.reader.take();
    }
    if (next === undefined) {
      // At the end of the text they belong to nothing.
      this.recorder.markAll(held.filter((line) => !isBlank(line)), 'attributes');
      return true;
    }
    if (fenceOf(next.text) !== null || !isAnyItem(next.text) || this.isSibling(next)) {
      this.reader.putBackAboveNext(held);
      return false;
    }
    this.addAll(held);
    return true;
  }

  private takesJoined(line: SourceLine): boolean {
    if (isLiteralInItem(line.text)) {
      this.takeIndented(line);
      this.continuation = 'none';
      return true;
    }
    this.lines.push(line);
    if (blockTitleOf(line.text) !== null || isAttributeLine(line.text) || entryOf(line.text) !== null) return true;
    if (!this.hasNestedList) this.noteNestedList(line, NESTABLE_LISTS);
    this.continuation = 'none';
    return true;
  }

  /** Below a blank line only a `+`, a nested list or an indented paragraph still belong to an item that has a text. */
  private takesBelowBlank(first: SourceLine): boolean {
    let line = first;
    if (isBlank(line)) {
      if (this.reader.skipBlankLines() === null) return false;
      line = this.reader.take() ?? line;
      if (this.isSibling(line)) return this.endBefore([line]);
    }
    if (line.text === '+') {
      this.detachedJoint = this.lines.length;
      this.lines.push(this.asJoint(line));
    } else if (!this.hasText) {
      if (!this.hasNestedList) this.lines.pop();
      this.lines.push(line);
      this.hasText = true;
    } else if (this.noteNestedList(line, NESTABLE_LISTS)) {
      this.lines.push(line);
    } else if (isLiteralInItem(line.text)) {
      this.takeIndented(line);
    } else {
      return this.endBefore([line]);
    }
    return true;
  }

  private takeIndented(line: SourceLine): void {
    this.reader.putBack([line]);
    const stop = this.item.type === 'dlist' ? (next: SourceLine): boolean => this.isSibling(next) : undefined;
    this.addAll(this.reader.takeUntil({ stopsAtJoint: true, keepsComments: true, ...(stop && { stop }) }).lines);
  }

  /** Notes that a line starts a nested list. A term without a text of its own leaves the item waiting for one. */
  private noteNestedList(line: SourceLine, types: readonly ListType[]): boolean {
    const nested = itemOf(line.text, types);
    if (nested === null) return false;
    this.hasNestedList = true;
    if (nested.type === 'dlist' && nested.start === -1) this.hasText = false;
    return true;
  }
}

/**
 * Takes the lines of a list item below its first one (`Parser.readLinesForListItem`).
 *
 * @param reader - Stands below the line that starts the item.
 * @param item - What starts the item.
 * @param recorder - Learns which lines join blocks to items.
 * @returns The lines, with the `+` of the item itself emptied.
 */
export function takeItemLines(reader: LineReader, item: ItemLine, recorder: StructureRecorder): readonly SourceLine[] {
  return new ItemLines(reader, item, recorder).read();
}
