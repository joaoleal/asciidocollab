import type { ConditionAnswers } from './conditions';
import type { DocumentAttributes } from './document-attributes';
import type { Fence, FenceContext } from './line-grammar';
import { offsetIn, type SourceLine } from './source-line';
import { readsMarkup, type Substitution } from './substitutions';

/** A stretch of one line of a file. */
export interface Place {
  /** The name it was read under. */
  readonly file: string;
  /** The 1-based number of the line. */
  readonly line: number;
  /** Offsets in the file, in UTF-16 units. */
  readonly from: number;
  /** Behind the last character. */
  readonly to: number;
  /** How often the file was included before, where it was. */
  readonly repeat?: number;
}

/** What a line of a file is to the reader. A line that is several things is the last of them it was read as. */
export type LineKind =
  | 'blank'
  | 'title'
  | 'underline'
  | 'author'
  | 'revision'
  | 'entry'
  | 'attributes'
  | 'block-title'
  | 'text'
  | 'verbatim'
  | 'passthrough'
  | 'fence'
  | 'table'
  | 'item'
  | 'term'
  /** A `+` that joins the next block to a list item. */
  | 'joint'
  | 'macro'
  | 'break'
  | 'comment'
  | 'directive'
  | 'include'
  /** Left out by a condition that is not met. */
  | 'skipped'
  /** Nested deeper than the reader goes. */
  | 'too-deep'
  /** In an included file, and not among the lines the include asks for, or front matter that is skipped. */
  | 'unread';

/** A title: that of the document, of a part, chapter or section, or one that belongs to no section. */
export interface HeadingEvent {
  /** Tells it from the other events. */
  readonly type: 'heading';
  /** `name` is the first section of a man page, which the render shows although it is no section to it. */
  readonly role: 'document' | 'section' | 'discrete' | 'name';
  /** The level the render gives it, with every level offset and the rules for parts of a book. */
  readonly level: number;
  /** The level its marker or underline says. */
  readonly writtenLevel: number;
  /** As it is written, without its marker and an anchor at its end. */
  readonly title: string;
  /** Where the text of the title stands. */
  readonly place: Place;
  /** Whether the line below makes it a title. */
  readonly isUnderlined: boolean;
  /** The id written for it, or null where the render makes one up. */
  readonly id: string | null;
  /** In an AsciiDoc cell of a table, which is a document of its own. */
  readonly isNested: boolean;
}

/** An id given to a block by the lines above it, or to a title by the anchor at its end. */
export interface AnchorEvent {
  /** Tells it from the other events. */
  readonly type: 'anchor';
  /** What a cross reference names. */
  readonly id: string;
  /** The id itself, or the whole line where an attribute reference made it. */
  readonly place: Place;
  /** False where no cross reference can lead to it, as the render makes the text it stands above part of a list item. */
  readonly isTarget: boolean;
  /** In an AsciiDoc cell of a table. */
  readonly isNested: boolean;
}

/** An attribute entry. */
export interface EntryEvent {
  /** Tells it from the other events. */
  readonly type: 'entry';
  /** The name as it is written, in small letters. Asciidoctor keeps `numbered` and `hardbreaks` under other names. */
  readonly name: string;
  /** Where the name stands, without a `!` before or behind it. */
  readonly namePlace: Place;
  /** The value on its line and those it is wrapped over, or null where the entry unsets the attribute. */
  readonly value: string | null;
  /** Its first line. */
  readonly place: Place;
  /** The place of the last line of the value. */
  readonly end: Place;
  /** In an AsciiDoc cell of a table. */
  readonly isNested: boolean;
}

/** An include directive that counts. */
export interface IncludeEvent {
  /** Tells it from the other events. */
  readonly type: 'include';
  /** The target with its attribute references replaced. */
  readonly target: string;
  /** The name of the file that was read, or null where none was. */
  readonly file: string | null;
  /** How often that file was included before. */
  readonly repeat: number;
  /** The line of the directive. */
  readonly place: Place;
  /** `unavailable`: its lines are not known, so that nothing below it is certain. `text`: it stays in the text. */
  readonly outcome: 'read' | 'missing' | 'unavailable' | 'text';
  /** The line that was read right before it, be it in another file. Null where no line below could make a title of it. */
  readonly above: Place | null;
}

/** A delimited block that is never closed and takes everything below it. */
export interface UnclosedEvent {
  /** Tells it from the other events. */
  readonly type: 'unclosed';
  /** What its fence opens, which a style above it can turn into something else. */
  readonly context: FenceContext;
  /** The line that opens it. */
  readonly place: Place;
}

/** A delimited block. */
export interface FencedBlock {
  /** The line that closes it. */
  readonly terminator: string;
  /** Where its first fence stands. */
  readonly opening: Place;
  /** Where its last one stands, or null where nothing closes it. */
  readonly closing: Place | null;
}

/** Something found in a document. */
export type StructureEvent = HeadingEvent | AnchorEvent | EntryEvent | IncludeEvent | UnclosedEvent;

/** What a line has of a text: the whole of it, or what is left without a marker or label. */
export interface TextLine {
  /** As it is written, or for a title that an attribute reference made, as that made it. */
  readonly text: string;
  /** Where its first and last character stand, or the whole line of such a title. */
  readonly place: Place;
  /** The line it was read from, by which {@link placeIn} finds a part of the text. */
  readonly source: SourceLine;
}

/**
 * A text whose inline markup the render reads as one: a paragraph, a title, a term, a cell, or the text of a list item.
 * Markup can start on one of its lines and end on another.
 */
export interface MarkupText {
  /** Its lines without the blank ones. */
  readonly lines: readonly TextLine[];
  /** The steps the text goes through, in order. */
  readonly substitutions: readonly Substitution[];
  /** False where the render drops the block it stands in. Whether the title of a document is shown is up to the host. */
  readonly isShown: boolean;
  /** In an AsciiDoc cell of a table. */
  readonly isNested: boolean;
}

/** A condition that leaves out the lines below it. */
export interface SkippedRegion {
  /** The line of the directive. */
  readonly place: Place;
  /** What conditions have to find for the lines to be read. */
  readonly needs: ConditionAnswers;
  /** The files it leaves lines out of. One that an included file opens and does not close goes on behind the include. */
  readonly files: ReadonlySet<string>;
  /** The line of the directive that ends it, or null where it goes on to the end or into another file. */
  readonly end: Place | null;
}

/** A condition that is met, whose lines are read. */
export interface ReadRegion {
  /** The line of the directive. */
  readonly place: Place;
  /** What conditions have to find for the lines to be left out. */
  readonly opposite: ConditionAnswers;
  /** The line of the directive that ends it, or null where it goes on to the end or into another file. */
  readonly end: Place | null;
}

/** What the lines of a document are, and what stands in them, in the order the render reads them. */
export interface DocumentStructure {
  /** For each file that was read, the kind of each of its lines. */
  readonly lines: ReadonlyMap<string, readonly LineKind[]>;
  /** Titles, ids, entries, includes and blocks that are never closed. */
  readonly events: readonly StructureEvent[];
  /** The delimited blocks. */
  readonly blocks: readonly FencedBlock[];
  /** Where to look for references and other inline markup. */
  readonly markup: readonly MarkupText[];
  /** By file, the numbers of lines that an include below them, whose text is not known, could make something else of. */
  readonly doubtfulLines: ReadonlyMap<string, ReadonlySet<number>>;
  /** What a reading with other attributes would show. */
  readonly skippedRegions: readonly SkippedRegion[];
  /** What a reading with other attributes would leave out. */
  readonly readRegions: readonly ReadRegion[];
  /** The attributes where the document ends, as a condition there would see them. */
  readonly attributes: ReadonlyMap<string, string>;
  /** The attributes where the document ends, as a paragraph below its last line would show them. */
  readonly shownAttributes: ReadonlyMap<string, string>;
  /** How many lines all files have that were read, each counted as often as it was included. */
  readonly lineCount: number;
}

type Changeable<Item> = { -readonly [Key in keyof Item]: Item[Key] };

/** A text that was noted and may go on. */
export type NotedText = Changeable<MarkupText>;

/** The lines of a text that have something in them and stand in a file. */
function textLines(lines: readonly SourceLine[]): readonly TextLine[] {
  return lines.flatMap((line) => {
    const place = line.text.trim() === '' ? null : placeOf(line);
    return place === null ? [] : [{ text: line.text, place, source: line }];
  });
}

/** Points in what is recorded, to go back to. */
export interface Checkpoint {
  /** How many there were. */
  readonly events: number;
  /** How many delimited blocks there were. */
  readonly blocks: number;
  /** How many texts there were. */
  readonly markup: number;
  /** How many there were by then. */
  readonly skippedRegions: number;
  /** How many regions had been read by then. */
  readonly readRegions: number;
}

/** Collects what the reader finds. Lines the reader made up itself have no file and leave no trace. */
export class StructureRecorder {
  private readonly kinds = new Map<string, LineKind[]>();
  private readonly events: Array<Changeable<AnchorEvent> | Exclude<StructureEvent, AnchorEvent>> = [];
  private readonly markup: Array<Changeable<MarkupText>> = [];
  private readonly skippedRegions: Array<Changeable<SkippedRegion>> = [];
  private readonly readRegions: Array<Changeable<ReadRegion>> = [];
  private readonly doubtfulLines = new Map<string, Set<number>>();
  private lineCount = 0;
  /** Where the includes stand whose text is not known. */
  private readonly unknown: Place[] = [];
  private readonly blocks: FencedBlock[] = [];
  /** The first fences of the blocks, each with the number of its block. */
  private readonly fences = new Map<SourceLine, number>();

  /**
   * Makes room for the lines of a file, which stay as they are when it is read once more.
   *
   * @param file - The name its lines carry.
   * @param lines - All of them.
   */
  open(file: string, lines: readonly SourceLine[]): void {
    this.lineCount += lines.length;
    if (!this.kinds.has(file)) this.kinds.set(file, lines.map((line) => (line.text === '' ? 'blank' : 'unread')));
  }

  /**
   * Notes what a line is, over what it was taken for before.
   *
   * @param line - Where; nothing is noted without one or for one the reader made up.
   * @param kind - What it is.
   */
  mark(line: SourceLine | undefined, kind: LineKind): void {
    const kinds = line === undefined || line.file === null ? undefined : this.kinds.get(line.file);
    if (line !== undefined && kinds !== undefined) kinds[line.number - 1] = kind;
  }

  /**
   * Notes the same for several lines.
   *
   * @param lines - Where.
   * @param kind - What they are.
   */
  markAll(lines: readonly SourceLine[], kind: LineKind): void {
    for (const line of lines) this.mark(line, kind);
  }

  /**
   * Notes a title, id, entry or include.
   *
   * @param event - What was found.
   */
  add(event: StructureEvent): void {
    this.events.push(event);
    if (event.type === 'include' && event.outcome === 'unavailable') this.unknown.push(event.place);
  }

  /** Whether an include has come up whose text is not known. */
  get hasUnknown(): boolean {
    return this.unknown.length > 0;
  }

  /**
   * Notes that the rows of a table are not certain where an include among them is not known: it can make titles of the
   * first ones, or complete the last.
   *
   * @param rows - The lines between the fences.
   * @param end - The fence below them, if there is one.
   */
  addTable(rows: readonly SourceLine[], end: SourceLine | undefined): void {
    if (!this.hasUnknown) return;
    const first = new Map<string, number>();
    for (const { file, number } of rows) if (file !== null && !first.has(file)) first.set(file, number);
    const isAmongThem = ({ file, line }: Place): boolean => line > (first.get(file) ?? Infinity) && (end?.file !== file || line < end.number);
    if (!this.unknown.some((place) => isAmongThem(place))) return;
    this.addDoubtful(rows);
  }

  /**
   * Notes lines that an include could make something else of, whose text is not known.
   *
   * @param lines - Lines above or around it.
   */
  addDoubtful(lines: readonly SourceLine[]): void {
    for (const { file, number } of lines) {
      if (file === null) continue;
      const lines = this.doubtfulLines.get(file) ?? new Set();
      this.doubtfulLines.set(file, lines.add(number));
    }
  }

  /**
   * Notes a delimited block, once, although the lines of a list item are gone through more than once.
   *
   * @param line - The fence that opens it.
   * @param fence - What that opens.
   * @param last - The fence that closes it, if one does.
   */
  addFenced(line: SourceLine, { context, terminator }: Pick<Fence, 'context' | 'terminator'>, last: SourceLine | undefined): void {
    const opening = placeOf(line);
    if (opening === null || this.fences.has(line)) return;
    this.fences.set(line, this.blocks.length);
    this.blocks.push({ terminator, opening, closing: last === undefined ? null : placeOf(last) });
    if (last === undefined) this.events.push({ type: 'unclosed', context, place: opening });
  }

  /**
   * Notes a text to look for inline markup in, unless its steps leave all markup alone or nothing of it is in a file.
   *
   * @param lines - The lines of the text.
   * @param substitutions - The steps it goes through.
   * @param isNested - Whether it stands in an AsciiDoc cell.
   * @returns What {@link extendMarkup} can add lines to, or null when nothing is noted.
   */
  addMarkup(lines: readonly SourceLine[], substitutions: readonly Substitution[], isNested: boolean): NotedText | null {
    if (!readsMarkup(substitutions)) return null;
    const text: NotedText = { lines: textLines(lines), substitutions, isShown: true, isNested };
    if (text.lines.length === 0) return null;
    this.markup.push(text);
    return text;
  }

  /** Adds lines to a text that goes on after something else was read. */
  extendMarkup(text: NotedText, lines: readonly SourceLine[]): void {
    text.lines = [...text.lines, ...textLines(lines)];
  }

  /**
   * Notes a condition that is not met.
   *
   * @param region - Where it starts and what it asks for.
   * @returns The same, whose end is noted once that is reached.
   */
  addSkippedRegion(region: SkippedRegion): Changeable<SkippedRegion> {
    const noted = { ...region };
    this.skippedRegions.push(noted);
    return noted;
  }

  /**
   * Notes a region whose lines are read.
   *
   * @param region - Where it starts and what would leave it out.
   * @returns The same, whose end is noted once that is reached.
   */
  addReadRegion(region: ReadRegion): Changeable<ReadRegion> {
    const noted = { ...region };
    this.readRegions.push(noted);
    return noted;
  }

  /**
   * Remembers how much is noted so far.
   *
   * @returns The point to go back to or to hide from.
   */
  checkpoint(): Checkpoint {
    return { events: this.events.length, blocks: this.blocks.length, markup: this.markup.length, skippedRegions: this.skippedRegions.length, readRegions: this.readRegions.length };
  }

  /** Forgets what was found since a point, because the lines are read again. */
  goBackTo(point: Checkpoint): void {
    this.events.length = point.events;
    this.markup.length = point.markup;
    this.skippedRegions.length = point.skippedRegions;
    this.readRegions.length = point.readRegions;
    this.blocks.length = point.blocks;
    for (const [line, block] of this.fences) if (block >= point.blocks) this.fences.delete(line);
  }

  /** Notes that the render shows nothing of the text found since a point. */
  hideMarkupSince(point: Checkpoint): void {
    for (const text of this.markup.slice(point.markup)) text.isShown = false;
  }

  /** Notes that the render does not know the ids found since a point. */
  hideAnchorsSince(point: Checkpoint): void {
    for (const event of this.events.slice(point.events)) if (event.type === 'anchor') event.isTarget = false;
  }

  /**
   * Hands over all that was noted.
   *
   * @param attributes - Those conditions see at the end.
   * @param shownAttributes - Those the text sees there.
   * @returns The structure of the document.
   */
  finish(attributes: DocumentAttributes, shownAttributes: DocumentAttributes): DocumentStructure {
    const { kinds, events, blocks, markup, skippedRegions, readRegions, doubtfulLines, lineCount } = this;
    return { lines: kinds, events, blocks, markup, doubtfulLines, skippedRegions, readRegions, attributes: attributes.all, shownAttributes: shownAttributes.all, lineCount };
  }
}

/**
 * Where a line, or the end of it from a character on, stands.
 *
 * @param line - A line, or what is left of one.
 * @param start - The character to start with.
 * @param end - The character before which to end.
 * @returns The place, or null for a line the reader made up.
 */
export function placeOf(line: SourceLine, start = 0, end = line.text.length): Place | null {
  const { file, number, from, span, repeat } = line;
  if (file === null) return null;
  const range = span === undefined ? rangeIn(line, start, end) : { from, to: from + span };
  return { file, line: number, ...range, ...(repeat !== undefined && { repeat }) };
}

/** The offsets of a part of a line. Blanks the reader put in stand nowhere. */
function rangeIn(line: SourceLine, start: number, end: number): Pick<Place, 'from' | 'to'> {
  const from = offsetIn(line, start);
  return { from, to: end <= Math.max(start, line.added ?? 0) ? from : offsetIn(line, end - 1) + 1 };
}

/**
 * Where a part of a text stands. The text does not always hold every character of the file: a table takes the backslash
 * before a separator away, and an include can give its lines another indent.
 *
 * @param line - A line of the text.
 * @param start - The index of the first character of the part.
 * @param end - The index behind its last one.
 * @returns The place, which is the whole line where an attribute reference made the text.
 */
export function placeIn({ place, source }: TextLine, start: number, end: number): Place {
  return source.span === undefined ? { ...place, ...rangeIn(source, start, end) } : place;
}
