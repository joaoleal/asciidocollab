import { BlockReader } from './block-reader';
import type { ConditionAnswers } from './conditions';
import { DocumentAttributes } from './document-attributes';
import { withoutFrontMatter } from './included-lines';
import { Preprocessor, type IncludeResolver } from './preprocessor';
import { linesOf } from './source-line';
import { StructureRecorder, type DocumentStructure, type IncludeEvent, type LineKind, type Place, type SkippedRegion } from './structure';

/** What a document is read with. */
export interface ReadOptions {
  /** The name of the file, which the places in the result carry. */
  readonly file: string;
  /** The attributes the render sets before the document, with `embedded` among them where it puts no page around it. */
  readonly attributes?: ReadonlyMap<string, string>;
  /** Those of them no entry of the document changes. */
  readonly locked?: ReadonlySet<string>;
  /** Those that are not there although every document starts with them, as a file that includes this one has unset them. */
  readonly unset?: ReadonlySet<string>;
  /** Finds included files. Without it every include is `unavailable`. */
  readonly resolveInclude?: IncludeResolver;
  /**
   * `chapter` for a file that others include and that is read alone: it has no header, so that its first title is a
   * section, and stands below the header of the document around it.
   */
  readonly start?: 'document' | 'chapter';
  /** What conditions find in place of what the document says, as a {@link SkippedRegion} needs it. */
  readonly answers?: ConditionAnswers;
}

const NO_ANSWERS: ConditionAnswers = new Map<string, boolean>();

/** The text with the lines behind the last one that is not blank left out, as Asciidoctor prepares a document. */
function withoutBlankEnd<Line extends { readonly text: string }>(lines: readonly Line[]): readonly Line[] {
  return lines.slice(0, lines.findLastIndex((line) => line.text !== '') + 1);
}

/**
 * Reads a document as Asciidoctor does and says what each of its lines is.
 *
 * @param content - The text of the document.
 * @param options - What it is read with.
 * @returns The kinds of its lines, and the titles, ids, entries, includes, markup and skipped regions in it.
 */
export function readStructure(content: string, options: ReadOptions): DocumentStructure {
  const { file, start = 'document', resolveInclude = () => 'unavailable' as const } = options;
  const attributes = DocumentAttributes.ofDocument(options.attributes ?? new Map(), options.locked ?? new Set(), options.unset ?? new Set());
  const recorder = new StructureRecorder();
  const lines = linesOf(content, file);
  recorder.open(file, lines);
  const read = attributes.has('skip-front-matter') ? withoutFrontMatter(lines) : lines;
  if (read.length < lines.length) {
    const skipped = lines.slice(0, lines.length - read.length);
    recorder.markAll(skipped, 'unread');
    attributes.setFromHeader('front-matter', skipped.slice(1, -1).map((line) => line.text).join('\n'));
  }
  const context = { attributes, recorder, resolveInclude, answers: options.answers ?? NO_ANSWERS, includedFrom: new Map<string, string>(), spent: { includes: 0, characters: 0, copiedCells: 0, copiedLines: 0 }, timesIncluded: new Map<string, number>(), isNested: false, depth: 0 };
  const shown = new BlockReader(context).readDocument(new Preprocessor(withoutBlankEnd(read), context), start === 'document');
  return recorder.finish(attributes, shown);
}

/** How often a document is read at most to see its regions one by one. */
const MAX_READINGS = 16;

/** After how many lines it is not read for one more region alone, as a long book would take too long to read that often. */
export const MAX_LINES_READ = 100_000;

/** How often it is read after that, with as many of the regions left at once as go together. */
const MAX_READINGS_TOGETHER = 4;

/** After how many lines it is not read once more at all. */
const MAX_LINES_READ_TOGETHER = 4 * MAX_LINES_READ;

/** How many combinations of conditions are tried for it. */
const MAX_TRIES = 64;

/** One reading of a document. */
export interface Reading extends DocumentStructure {
  /** What its conditions were told, in place of what the document says. */
  readonly answers: ConditionAnswers;
}

/** The readings of a document that together see its regions. */
export interface RegionReadings {
  /** The first is the one of the render; each other one gives some conditions another answer. */
  readonly readings: readonly Reading[];
  /** The numbers of the lines of the file that every reading leaves out. */
  readonly unreadLines: readonly number[];
}

/** What the lines of a file are; none for one that was not read. */
export const kindsIn = ({ lines }: DocumentStructure, file: string): readonly LineKind[] => lines.get(file) ?? [];

/** The answers that open the first of the regions and all others that do not need an opposite one. */
function needsTogether(regions: readonly SkippedRegion[]): ConditionAnswers {
  const together = new Map<string, boolean>();
  for (const { needs } of regions) {
    if ([...needs].some(([name, answer]) => (together.get(name) ?? answer) !== answer)) continue;
    for (const [name, answer] of needs) together.set(name, answer);
  }
  return together;
}

/** Reads a document with some answers given. */
export const readWith = (answers: ConditionAnswers, content: string, options: ReadOptions): Reading => ({ ...readStructure(content, { ...options, answers }), answers });

/** Tells sets of answers apart. */
export const keyOf = (answers: ConditionAnswers): string => [...answers].map(([name, answer]) => `${name}\t${answer}`).toSorted().join('\n');

/**
 * Reads a document as often as it takes for every conditional region to be read once: as the render does, and then
 * with other answers to its conditions. An attribute, or a comparison written the same way, has the same answer all through
 * a reading, as if the render had set or unset it for good.
 *
 * @param content - The text of the document.
 * @param options - What it is read with.
 * @returns The readings, and the lines none of them reads.
 */
export function readEveryRegion(content: string, options: ReadOptions): RegionReadings {
  const { file, answers: start = NO_ANSWERS } = options;
  const read = (answers: ConditionAnswers): Reading => readWith(answers, content, options);
  const first = read(start);
  const readings = [first];
  let unreadLines = kindsIn(first, file).flatMap((kind, index) => (kind === 'skipped' ? [index + 1] : []));
  const tried = new Set([keyOf(start)]);
  const queue = [first];
  let linesRead = first.lineCount;
  const mayHelp = ({ files, place }: SkippedRegion): boolean => files.has(file) && (place.file !== file || unreadLines.some((line) => line >= place.line));
  const add = (reading: Reading): void => {
    linesRead += reading.lineCount;
    const left = unreadLines.filter((line) => !readsLine(reading, file, line));
    if (left.length < unreadLines.length) readings.push(reading);
    unreadLines = left;
  };
  // Region by region first, as those that are read together can be variants of each other.
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const region of next.skippedRegions) {
      if (!mayHelp(region) || readings.length >= MAX_READINGS || tried.size > MAX_TRIES || linesRead > MAX_LINES_READ) continue;
      const answers = new Map([...next.answers, ...region.needs]);
      const key = keyOf(answers);
      if (tried.has(key)) continue;
      tried.add(key);
      const reading = read(answers);
      add(reading);
      queue.push(reading);
    }
  }
  for (const reading of readTogether(first, read, mayHelp, () => linesRead <= MAX_LINES_READ_TOGETHER)) add(reading);
  return { readings, unreadLines };
}

/** Reads on with as many of the regions left at once as go together, a few times, as those can have others in them. */
function* readTogether(start: Reading, read: (answers: ConditionAnswers) => Reading, isWanted: (region: SkippedRegion) => boolean, isAffordable: () => boolean): Generator<Reading> {
  let last = start;
  for (let count = 0; count < MAX_READINGS_TOGETHER && isAffordable(); count++) {
    const needs = needsTogether(last.skippedRegions.filter((region) => isWanted(region)));
    if (needs.size === 0) return;
    last = read(new Map([...last.answers, ...needs]));
    yield last;
  }
}

/** Whether a reading has a line of a file, and no condition leaves it out. */
export const readsLine = (reading: DocumentStructure, file: string, line: number): boolean => reading.lines.get(file)?.[line - 1] !== 'skipped';

/**
 * For each file with an include whose text is not known, the line of the first one. An include of such a file is one too.
 */
function linesToTheUnknown(includes: readonly IncludeEvent[]): ReadonlyMap<string, number> {
  const lines = new Map<string, number>();
  const placesOf = new Map<string, Place[]>();
  for (const { file, place } of includes) {
    if (file === null) continue;
    const places = placesOf.get(file);
    if (places === undefined) placesOf.set(file, [place]);
    else places.push(place);
  }
  const waiting = includes.filter((include) => include.outcome === 'unavailable').map((include) => include.place);
  for (let place = waiting.pop(); place !== undefined; place = waiting.pop()) {
    const { file, line } = place;
    const known = lines.get(file);
    lines.set(file, Math.min(line, known ?? line));
    if (known === undefined) waiting.push(...(placesOf.get(file) ?? []));
  }
  return lines;
}

/** The files that are read, be it once more, below an include whose text is not known. */
function filesBelow(includes: readonly IncludeEvent[], unknown: ReadonlyMap<string, number>): ReadonlySet<string> {
  const below = new Set<string>();
  for (let count = -1; count < below.size; ) {
    count = below.size;
    for (const { file, place } of includes) if (file !== null && (below.has(place.file) || place.line > (unknown.get(place.file) ?? Infinity))) below.add(file);
  }
  return below;
}

/** What a line becomes the title of a section instead of, when the next one underlines it. */
const TITLE_KINDS: ReadonlySet<LineKind> = new Set(['text', 'item', 'term', 'macro', 'verbatim', 'passthrough', 'fence']);

/** What is not read at all. */
const UNSURE_KINDS: ReadonlySet<LineKind> = new Set(['skipped', 'too-deep', 'unread']);

/**
 * The lines of a file a reading cannot vouch for: those left out by a condition or an include, those nested deeper than
 * the reader goes, and all below an include whose text is not known, which could open a block or set an attribute. The line
 * right above such an include is one too where a line in the include can make it a title, and so are the rows of a table that such an include stands in.
 *
 * @param structure - The reading.
 * @param file - The name of one that was read.
 * @returns The numbers of the lines, in order.
 */
export function unsureLines(structure: DocumentStructure, file: string): number[] {
  const includes = structure.events.filter((event) => event.type === 'include');
  const unknown = linesToTheUnknown(includes);
  const lastSure = filesBelow(includes, unknown).has(file) ? 0 : (unknown.get(file) ?? Infinity);
  const linesAbove = new Set(includes.flatMap(({ outcome, above }) => (outcome === 'unavailable' && above?.file === file ? [above.line] : [])));
  // A title is none any more when the include puts something between it and the line that underlines it.
  const underlined = new Set(structure.events.flatMap((event) => (event.type === 'heading' && event.isUnderlined && event.place.file === file ? [event.place.line] : [])));
  const isUnsure = (kind: LineKind, line: number): boolean =>
    UNSURE_KINDS.has(kind) || line > lastSure || structure.doubtfulLines.get(file)?.has(line) === true || (linesAbove.has(line) && (TITLE_KINDS.has(kind) || (kind === 'title' && underlined.has(line))));
  return kindsIn(structure, file).flatMap((kind, index) => (isUnsure(kind, index + 1) ? [index + 1] : []));
}
