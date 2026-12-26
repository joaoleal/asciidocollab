import { isCommentFence } from './line-grammar';
import { isBlank, partOf, type SourceLine } from './source-line';

/** Where a reader takes its lines from: a list of them, or files with includes and conditions. */
export interface LineSource {
  /**
   * Hands out a line.
   *
   * @returns The next one, or undefined at the end.
   */
  next(): SourceLine | undefined;
  /**
   * Looks ahead without deciding a directive.
   *
   * @returns The next line as it stands in its file, which stays.
   */
  peekAsWritten(): SourceLine | undefined;
  /**
   * Hands the lines on as they stand in their file, directives included, until told otherwise.
   *
   * @param isOn - Whether to start or to end it.
   */
  readAsWritten(isOn: boolean): void;
  /**
   * Takes back the last line, to be read again as any other.
   *
   * @param line - What was handed out.
   */
  takeBack(line: SourceLine): void;
  /**
   * Remembers the place.
   *
   * @returns What goes back to it.
   */
  save(): () => void;
  /**
   * Undoes an escape.
   *
   * @param line - What was handed out.
   * @returns It with the backslash that kept it from being a directive, or null where this source took none off it.
   */
  withEscape(line: SourceLine): SourceLine | null;
}

/** Lines that have been read before, in which nothing is left to include or to decide. */
export class LineList implements LineSource {
  private at = 0;

  /**
   * Starts at the first of them.
   *
   * @param lines - What is left to read.
   */
  constructor(private readonly lines: readonly SourceLine[]) {}

  next(): SourceLine | undefined {
    return this.lines[this.at++];
  }

  peekAsWritten(): SourceLine | undefined {
    return this.lines[this.at];
  }

  readAsWritten(): void {
    // They are read already.
  }

  takeBack(): void {
    this.at--;
  }

  save(): () => void {
    const { at } = this;
    return () => {
      this.at = at;
    };
  }

  withEscape(): null {
    return null;
  }
}

/** Where to stop taking lines. */
export interface LineLimit {
  /** The line that closes the block, before which nothing else stops. */
  readonly terminator?: string;
  /** Stops at the `+` that joins the next block to a list item, unless it is the first line. */
  readonly stopsAtJoint?: boolean;
  /**
   * Stops at a line the caller knows, which stays.
   *
   * @param line - The next one.
   * @returns True to stop.
   */
  readonly stop?: (line: SourceLine) => boolean;
  /** Leaves the line comments among the lines. */
  readonly keepsComments?: boolean;
  /** Takes the blank line at the end too, so that the next block counts as standing right below. */
  readonly takesBlank?: boolean;
  /** Takes the lines as they stand in the file, directives included. */
  readonly isAsWritten?: boolean;
}

/** The lines of a block, and what stood between and behind them. */
export interface TakenLines {
  /** Those between where it started and where it stopped. */
  readonly lines: readonly SourceLine[];
  /** The comments left out of the lines. */
  readonly comments: readonly SourceLine[];
  /** The line that closed the block; undefined when it runs to the end. */
  readonly last: SourceLine | undefined;
}

/** Hands out lines one at a time and takes back those that belong to someone else (`Reader` of Asciidoctor). */
export class LineReader {
  /** The lines handed back, the next one at the end. */
  private held: SourceLine[] = [];

  /**
   * Starts at the first line.
   *
   * @param source - Where they come from.
   */
  constructor(private readonly source: LineSource) {}

  /**
   * Looks at the next line, which decides the directives before it.
   *
   * @returns The line, or undefined at the end.
   */
  peek(): SourceLine | undefined {
    const held = this.held.at(-1);
    if (held !== undefined) return held;
    const next = this.source.next();
    if (next !== undefined) this.held.push(next);
    return next;
  }

  /**
   * Hands out the next line.
   *
   * @returns The line, or undefined at the end.
   */
  take(): SourceLine | undefined {
    return this.held.pop() ?? this.source.next();
  }

  /**
   * Takes lines back, to hand them out again.
   *
   * @param lines - The next ones, in their order.
   */
  putBack(lines: readonly SourceLine[]): void {
    for (const line of lines.toReversed()) this.held.push(line);
  }

  /**
   * Takes back the attribute lines below a term once the line below them has been looked at. Where that is an escaped
   * directive, Asciidoctor takes the first character off the first of them in place of the backslash.
   *
   * @param lines - The attribute lines, in their order.
   */
  putBackAboveNext(lines: readonly SourceLine[]): void {
    const next = this.held.at(-1);
    const [first, ...others] = lines;
    const escaped = next === undefined ? null : this.source.withEscape(next);
    if (escaped === null || first === undefined) {
      this.putBack(lines);
      return;
    }
    this.held[this.held.length - 1] = escaped;
    this.putBack([partOf(first, 1), ...others]);
  }

  /**
   * The line below the next one. Looking at it decides the directives between the two, as it does in Asciidoctor.
   *
   * @param isAsWritten - Takes the line as it stands in its file.
   */
  peekBelow(isAsWritten = false): SourceLine | undefined {
    const first = this.take();
    if (first === undefined) return undefined;
    const below = isAsWritten && this.held.length === 0 ? this.source.peekAsWritten() : this.peek();
    this.held.push(first);
    return below;
  }

  /** Remembers the place; what it returns goes back to it, to read the lines from there again. */
  save(): () => void {
    const held = [...this.held];
    const goBack = this.source.save();
    return () => {
      this.held = held;
      goBack();
    };
  }

  /**
   * Goes to the next line that is not blank.
   *
   * @returns The lines it went past, or null when nothing follows.
   */
  skipBlankLines(): SourceLine[] | null {
    const skipped: SourceLine[] = [];
    for (let line = this.peek(); line !== undefined; line = this.peek()) {
      if (line.text !== '') return skipped;
      this.held.pop();
      skipped.push(line);
    }
    return null;
  }

  /** Takes the comment lines and blocks of comment that stand here, up to the first line that is something else. */
  takeComments(): { readonly lines: readonly SourceLine[]; readonly blocks: ReadonlyArray<readonly [SourceLine, SourceLine | undefined]> } {
    const lines: SourceLine[] = [];
    const blocks: Array<readonly [SourceLine, SourceLine | undefined]> = [];
    for (let line = this.peek(); line?.text.startsWith('//') === true; line = this.peek()) {
      const isFence = isCommentFence(line.text);
      if (line.text.startsWith('///') && !isFence) break;
      this.held.pop();
      lines.push(line);
      if (!isFence) continue;
      const block = this.takeUntil({ terminator: line.text, isAsWritten: true, keepsComments: true });
      for (const inner of block.lines) lines.push(inner);
      blocks.push([line, block.last]);
      if (block.last !== undefined) lines.push(block.last);
    }
    return { lines, blocks };
  }

  /** Takes the lines that begin with two slashes, whatever follows (`Reader.skipLineComments`). */
  takeLineComments(): SourceLine[] {
    const lines: SourceLine[] = [];
    for (let line = this.peek(); line?.text.startsWith('//') === true; line = this.peek()) {
      this.held.pop();
      lines.push(line);
    }
    return lines;
  }

  /**
   * Takes lines up to the one that closes them, which is gone too, or without a terminator up to a blank line or
   * another stop, which stays (`Reader.readLinesUntil`).
   *
   * @param limit - Where to stop.
   * @returns The lines.
   */
  takeUntil(limit: LineLimit): TakenLines {
    const lines: SourceLine[] = [];
    const comments: SourceLine[] = [];
    if (limit.isAsWritten) this.source.readAsWritten(true);
    let last: SourceLine | undefined;
    for (let line = this.take(); line !== undefined; line = this.take()) {
      if (limit.terminator === undefined ? this.stopsAt(line, limit, lines.length > 0) : line.text === limit.terminator && !line.isJoint) {
        last = line;
        break;
      }
      const isComment = line.text.startsWith('//') && !line.text.startsWith('///') && !limit.keepsComments;
      (isComment ? comments : lines).push(line);
    }
    if (limit.isAsWritten) this.source.readAsWritten(false);
    if (last !== undefined && limit.terminator === undefined && !(limit.takesBlank && isBlank(last))) {
      if (limit.isAsWritten && this.held.length === 0) this.source.takeBack(last);
      else this.held.push(last);
    }
    return { lines, comments, last };
  }

  private stopsAt(line: SourceLine, limit: LineLimit, hasLines: boolean): boolean {
    if (isBlank(line)) return true;
    if (limit.stopsAtJoint && hasLines && line.text === '+' && !line.isJoint) return true;
    return limit.stop?.(line) ?? false;
  }
}
