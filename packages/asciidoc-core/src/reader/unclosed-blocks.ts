import { isAsciiDocument } from '../extraction/include-selectors';
import type { ConditionAnswers } from './conditions';
import { directiveOf } from './line-grammar';
import { keyOf, kindsIn, MAX_LINES_READ, readEveryRegion, readsLine, readWith, unsureLines, type Reading, type ReadOptions } from './read-structure';
import { linesOf } from './source-line';
import { MatchedFences, type Culprit } from './matched-fences';
import type { FencedBlock, LineKind, Place, ReadRegion } from './structure';

/** The blocks a reading leaves open, in all files. */
const openIn = ({ blocks }: Reading): readonly FencedBlock[] => blocks.filter(({ closing }) => closing === null);

const isSamePlace = (one: Place | null, other: Place): boolean => one?.file === other.file && one.from === other.from && one.repeat === other.repeat;

/** Whether one of the fences of a reading closes a block that another one leaves open, or is closed itself. */
const closesOneOf = ({ blocks }: Reading, open: readonly FencedBlock[]): boolean =>
  blocks.some(({ opening, closing }) => closing !== null && open.some((block) => isSamePlace(opening, block.opening) || isSamePlace(closing, block.opening)));

/** Tells a place from the others, but not the times a file is included. */
const offsetKeyOf = ({ file, from }: Place): string => `${file}\t${from}`;

/** Whether a block is one of others, which another reading may have found. */
const isAmong = ({ opening }: FencedBlock, others: readonly FencedBlock[]): boolean => others.some((other) => isSamePlace(other.opening, opening));

/** The kinds of the lines that leave nothing of theirs in the text. */
const LEFT_OUT: ReadonlySet<LineKind> = new Set(['directive', 'include', 'skipped', 'too-deep', 'unread']);

const withBlanks = (text: string): string => text.replaceAll(/[^\r\n]/g, ' ');

/** A file with blanks in the place of what a reading leaves out of it, so that all else stands where it did. */
function linesTaken(content: string, kinds: readonly LineKind[]): string {
  const lines = linesOf(content, '');
  const texts = lines.map(({ text: line, from, number }, index) => {
    const text = content.slice(from, lines[index + 1]?.from);
    if (LEFT_OUT.has(kinds[number - 1])) return withBlanks(text);
    const directive = directiveOf(line);
    if (directive === null || directive.isEscaped || directive.name === 'include' || directive.text === '') return text;
    // The text of a condition that is met gets a line of its own, for which there is room in front of it.
    const end = directive.start + directive.text.length;
    return `${' '.repeat(directive.start - 1)}\n${directive.text}${withBlanks(text.slice(end))}`;
  });
  return content.slice(0, lines[0].from) + texts.join('');
}

/** Reads a document with other answers to its conditions, to see whether they close what one reading leaves open. */
class OtherReadings {
  private readonly known: Map<string, Reading>;
  /** For each reading, the fences that open a block. */
  private readonly openings: ReadonlyArray<{ readonly reading: Reading; readonly offsets: ReadonlySet<string> }>;
  private readonly linesWith = new Map<string, readonly number[]>();
  private readonly alone = new Map<string, Reading>();
  private readonly fencesOf = new Map<string, MatchedFences | null>();
  private readonly openInRegions = new Map<string, readonly number[]>();
  private linesRead = 0;

  /**
   * Starts with what was read already.
   *
   * @param options - What the document is read with.
   * @param content - Its text.
   * @param included - The texts of the files it includes.
   * @param readings - Those that together see its regions.
   */
  constructor(private readonly options: ReadOptions, private readonly content: string, private readonly included: ReadonlyMap<string, string>, private readonly readings: readonly Reading[]) {
    this.known = new Map(readings.map((reading) => [keyOf(reading.answers), reading]));
    this.openings = readings.map((reading) => ({ reading, offsets: new Set(reading.blocks.map(({ opening }) => offsetKeyOf(opening))) }));
  }

  /**
   * Whether none of them closes a block. An include whose text is not known closes nothing.
   *
   * @param culprit - The fence that is left over.
   * @param open - The block that is open because of it.
   * @param reading - The reading that leaves it open.
   * @param certain - The blocks that are open whatever the regions hold.
   * @returns False as well where it would take too long to tell.
   */
  leaveOpen({ place, terminator }: Culprit, open: FencedBlock, reading: Reading, certain: readonly FencedBlock[]): boolean {
    const terminators = [...new Set([terminator, open.terminator])];
    // A block of another kind is open because of the same fence where what opens it does not do so elsewhere.
    const isAnother = (block: FencedBlock): boolean => !isAmong(block, certain) && (terminators.includes(block.terminator) || this.isNoOpeningElsewhere(block.opening));
    for (const answers of this.answersFor(terminators, reading)) {
      const other = this.read(answers);
      if (other === null) return false;
      if (readsLine(other, place.file, place.line) && !openIn(other).some(isAnother)) return false;
    }
    return true;
  }

  private isNoOpeningElsewhere(place: Place): boolean {
    return this.openings.some(({ reading, offsets }) => reading.lines.has(place.file) && readsLine(reading, place.file, place.line) && !offsets.has(offsetKeyOf(place)));
  }

  /**
   * The fences of an included file when the lines the render takes from it are read by themselves.
   *
   * @param file - One that the document reaches.
   * @returns Null for the document, and for a file that leaves a block open.
   */
  fencesAlone(file: string): MatchedFences | null {
    const known = this.fencesOf.get(file);
    if (known !== undefined) return known;
    const reading = file === this.options.file ? null : this.readAlone(file, this.readings[0]);
    const fences = reading === null || openIn(reading).length > 0 ? null : new MatchedFences(reading);
    this.fencesOf.set(file, fences);
    return fences;
  }

  /**
   * Whether a block is open only because an included document leaves one open: without the files that are included, its
   * fence closes a block.
   *
   * @param opening - The fence of one that is left open.
   * @param reading - The reading that leaves it open.
   * @returns False where the file of the block leaves one open by itself, and where only a sample of code or text does.
   */
  isLeftOver(opening: Place, reading: Reading): boolean {
    const own = this.readAlone(opening.file, reading);
    if (openIn(own).length > 0 || !own.blocks.some(({ closing }) => closing?.from === opening.from)) return false;
    const [render] = this.readings;
    // One that the render reads as well has a fence too many because the document has the other one.
    const isNew = (included: string): boolean => reading === render || !render.lines.has(included);
    const documents = new Set(reading.events.flatMap((event) => (event.type === 'include' && event.file !== null && isAsciiDocument(event.target) && isNew(event.file) ? [event.file] : [])));
    return [...documents].some((file) => openIn(this.readAlone(file, reading)).length > 0);
  }

  private readAlone(file: string, reading: Reading): Reading {
    const key = `${file}\t${keyOf(reading.answers)}`;
    const alone = this.alone.get(key) ?? readWith(new Map(), linesTaken(this.contentOf(file), kindsIn(reading, file)), { ...this.options, file });
    this.alone.set(key, alone);
    return alone;
  }

  private contentOf(file: string): string {
    return this.included.get(file) ?? this.content;
  }

  private read(answers: ConditionAnswers): Reading | null {
    const key = keyOf(answers);
    let reading = this.known.get(key);
    if (reading !== undefined) return reading;
    if (this.linesRead > MAX_LINES_READ) return null;
    reading = readWith(answers, this.content, this.options);
    this.linesRead += reading.lineCount;
    this.known.set(key, reading);
    return reading;
  }

  /** The answers that add a region with such a fence to a reading, or take one away. */
  private *answersFor(terminators: readonly string[], reading: Reading): Generator<ConditionAnswers> {
    for (const other of this.readings) if (other !== reading && this.addsFence(terminators, reading, other)) yield new Map([...other.answers, ...reading.answers]);
    for (const region of reading.readRegions) if (!this.isWhole(region, reading.answers)) yield new Map([...reading.answers, ...region.opposite]);
    for (const region of reading.skippedRegions) {
      const answers = new Map([...reading.answers, ...region.needs]);
      if (this.mayHoldFence(terminators, region.place, reading) && !this.isWhole(region, answers)) yield answers;
    }
  }

  /**
   * The fences of a file that open a block which their region does not close.
   *
   * @param reading - One that has the lines of the region.
   * @param file - Where to look for them.
   * @returns Where they start.
   */
  openAlone({ readRegions, answers }: Reading, file: string): ReadonlySet<number> {
    return new Set(readRegions.flatMap((region) => (region.place.file === file ? (this.openInRegion(region, answers) ?? []) : [])));
  }

  /** Whether a region closes all blocks it opens, so that the lines around it are read the same without it. */
  private isWhole(region: Pick<ReadRegion, 'place' | 'end'>, answers: ConditionAnswers): boolean {
    return this.openInRegion(region, answers)?.length === 0;
  }

  /** Where the blocks start that a region does not close, or null where it goes on in another file. */
  private openInRegion({ place, end }: Pick<ReadRegion, 'place' | 'end'>, answers: ConditionAnswers): readonly number[] | null {
    if (end === null) return null;
    const { file, from, to } = place;
    const key = `${file}\t${from}\t${keyOf(answers)}`;
    const known = this.openInRegions.get(key);
    if (known !== undefined) return known;
    const content = this.contentOf(file);
    // The text of a condition stands between its brackets.
    const start = end.from === from ? content.indexOf('[', from) + 1 : to;
    const text = content.slice(start, end.from === from ? to - 1 : end.from);
    const open = openIn(readWith(answers, text, { ...this.options, file, start: 'chapter' })).flatMap(({ opening }) => (opening.file === file ? [start + opening.from] : [start]));
    this.openInRegions.set(key, open);
    return open;
  }

  private addsFence(terminators: readonly string[], reading: Reading, other: Reading): boolean {
    const isNew = (file: string, line: number): boolean => readsLine(other, file, line) && (!reading.lines.has(file) || !readsLine(reading, file, line));
    return [...other.lines.keys()].some((file) => terminators.some((terminator) => this.linesOf(file, terminator).some((line) => isNew(file, line))));
  }

  private mayHoldFence(terminators: readonly string[], { file, line: firstLine }: Place, reading: Reading): boolean {
    return [...terminators, 'include::'].some((text) => this.linesOf(file, text).some((line) => line >= firstLine && !readsLine(reading, file, line)));
  }

  /** The numbers of the lines of a file that a text stands in. */
  private linesOf(file: string, text: string): readonly number[] {
    const key = `${text}\t${file}`;
    const lines = this.linesWith.get(key) ?? linesOf(this.contentOf(file), file).flatMap((line) => (line.text.includes(text) ? [line.number] : []));
    this.linesWith.set(key, lines);
    return lines;
  }
}

/**
 * Finds the blocks of a file that are never closed: those of the render, and those of the regions it leaves out. Where a
 * condition decides, be it that an include above it is not known, a block is one only if no other region
 * with such a fence can close it: its two fences can stand below conditions that say the same in other words. A fence of
 * this file that an unclosed block of an included one leaves over is none, as the block is found there.
 *
 * @param content - The text of the file.
 * @param options - What it is read with.
 * @returns The places of the fences that open them, in order.
 */
export function unclosedBlocks(content: string, options: ReadOptions): readonly Place[] {
  const { file, resolveInclude = () => 'unavailable' as const } = options;
  const included = new Map<string, string>();
  const watched: ReadOptions = {
    ...options,
    resolveInclude: (target, from, open) => {
      const answer = resolveInclude(target, from, open);
      if (typeof answer === 'object') included.set(answer.file, answer.content);
      return answer;
    },
  };
  const { readings } = readEveryRegion(content, watched);
  const [render] = readings;
  const unsure = new Set(unsureLines(render, file));
  const certain = openIn(render).filter(({ opening }) => opening.file !== file || !unsure.has(opening.line));
  const others = new OtherReadings(watched, content, included, readings);
  const inRender = new MatchedFences(render);
  const found = new Map<number, Place>();
  for (const block of certain) {
    const place = block.opening.file === file ? block.opening : inRender.causeAbove(block, (name) => others.fencesAlone(name))?.place;
    if (place?.file === file && !unsure.has(place.line) && !others.isLeftOver(place, render)) found.set(place.line, place);
  }
  for (const [index, reading] of readings.entries()) {
    // A region with a fence that closes what the render leaves open has none too many.
    const open = closesOneOf(reading, openIn(render)) ? [] : openIn(reading).filter((block) => !isAmong(block, certain));
    const fences = open.length === 0 ? inRender : new MatchedFences(reading);
    const openAlone = open.length === 0 ? new Set<number>() : others.openAlone(reading, file);
    for (const block of open) {
      const own = { place: block.opening, terminator: block.terminator };
      const culprits = reading === render ? [own] : fences.culpritsOf(block, inRender, (fence) => fence.file === file && openAlone.has(fence.from));
      const [first] = culprits;
      if (first === undefined || first.place.file !== file || found.has(first.place.line) || others.isLeftOver(first.place, reading)) continue;
      const culprit = culprits.find(({ place, terminator }) => {
        // The first reading that has a line has the fewest conditions turned round for it.
        const isKnown = place.file !== file || found.has(place.line) || readings.slice(0, index).some((earlier) => readsLine(earlier, file, place.line));
        return !isKnown && others.leaveOpen({ place, terminator }, block, reading, certain);
      });
      if (culprit !== undefined) found.set(culprit.place.line, culprit.place);
    }
  }
  return [...found.values()].toSorted((one, other) => one.from - other.from);
}
