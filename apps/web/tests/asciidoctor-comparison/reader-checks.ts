/**
 * What the block reader says that no other measure looks at: whether every place it names holds what it says, and whether
 * its ways of reading a part of a document agree with its reading of the whole. Each check gives what is wrong in words, and
 * nothing for a reader that is right.
 */

import * as core from '@asciidocollab/asciidoc-core';
import { CHAPTER, ENTRY_NAMES, WORD, type ComparisonDocument } from './documents';

/** The name the main file is read under. */
export const MAIN = 'main.adoc';

/** The options of the reader for a document, as the render reads it. */
export function optionsFor({ attributes, files }: ComparisonDocument): core.ReadOptions {
  const own = new Map(Object.entries(attributes));
  // Asciidoctor is asked for the title of a document, but for no page around it, as by the app.
  const given = new Map([...core.renderGatingAttributes(core.RENDER_INTRINSIC_ATTRIBUTES, own), ['embedded', '']]);
  return {
    file: MAIN,
    attributes: given,
    locked: new Set([...own.keys(), 'showtitle']),
    resolveInclude: (target) => {
      const content = files[target];
      if (content !== undefined) return { file: target, content };
      return Object.keys(files).length > 0 ? 'missing' : 'text';
    },
  };
}

/** A file with the offsets its lines start at, found without the reader. */
class ReadFile {
  private readonly starts: readonly number[];

  constructor(private readonly text: string) {
    this.starts = [0, ...[...text.matchAll(/\r\n|\n|\r/g)].map((lineBreak) => lineBreak.index + lineBreak[0].length)];
  }

  get lineCount(): number {
    return this.starts.length;
  }

  at({ from, to }: core.Place): string {
    return this.text.slice(from, to);
  }

  line(number: number): string {
    return this.text.slice(this.starts[number - 1], this.starts[number]).replace(/[\r\n]+$/, '').replace(/^\u{FEFF}/u, '');
  }

  /** Whether a place is on the line it names. */
  holds({ line, from, to }: core.Place): boolean {
    return line >= 1 && line <= this.lineCount && from >= (this.starts[line - 1] ?? 0) && from <= to && to <= (this.starts[line] ?? this.text.length + 1);
  }
}

const TITLE_MARK = /^[ \t>]*(={1,6}|#{1,6})[ \t]/;
const UNDERLINES = '=-~^+';
const FENCE = /^(?:--|-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|\+{4,}|\/{4,}|~{4,}|```.*|[|,:!]={3,})$/;

/** The level the source gives a title: null where that cannot be told, and -1 where it stands on no line of its own, as in a cell. */
function levelWritten(file: ReadFile, { isUnderlined, place }: core.HeadingEvent): number | null {
  if (!isUnderlined) return (TITLE_MARK.exec(file.line(place.line))?.[1]?.length ?? 0) - 1;
  // It stands in another file where the title is the last line of an included one.
  const underline = /^([=\-~^+])\1+\s*$/.exec(file.line(place.line + 1))?.[1];
  return underline === undefined ? null : UNDERLINES.indexOf(underline);
}

function faultOf(event: core.StructureEvent, file: ReadFile): string | null {
  const text = file.at(event.place);
  if (!file.holds(event.place)) return 'is on another line';
  switch (event.type) {
    case 'heading': {
      if (text !== event.title && !text.includes('{')) return `stands at ${JSON.stringify(text)}`;
      const level = levelWritten(file, event);
      return level === null || level === -1 || level === event.writtenLevel ? null : `is written with level ${level}`;
    }
    case 'anchor': {
      return text === event.id || text.includes('{') ? null : `stands at ${JSON.stringify(text)}`;
    }
    case 'entry': {
      const name = file.at(event.namePlace);
      if (!text.startsWith(':') || (event.end.file === event.place.file && (!file.holds(event.end) || event.end.line < event.place.line))) return `stands at ${JSON.stringify(text)}`;
      return name.toLowerCase().replaceAll(/[^\w-]/g, '') === event.name && file.holds(event.namePlace) ? null : `is named ${JSON.stringify(name)}`;
    }
    case 'include': {
      return text.trimStart().startsWith('include::') ? null : `stands at ${JSON.stringify(text)}`;
    }
    case 'unclosed': {
      return FENCE.test(text.trimEnd()) ? null : `stands at ${JSON.stringify(text)}`;
    }
  }
}

/** What of the text of a line is looked for in the file: what the documents have only once, and what shows it is exact. */
const EXACT = new RegExp(String.raw`${WORD.source}|<<r[\dZ]+>>|\[\[a[\dZ]+\]\]`, 'g');

/**
 * Checks every place a reading names against the text.
 *
 * @param document - What was read.
 * @param structure - What the reader made of it.
 * @returns The events, texts and files whose places are wrong.
 */
export function wrongPlaces(document: ComparisonDocument, structure: core.DocumentStructure): string[] {
  const files = new Map([[MAIN, new ReadFile(document.text)], ...Object.entries(document.files).map(([name, text]) => [name, new ReadFile(text)] as const)]);
  const wrong: string[] = [];
  for (const [name, kinds] of structure.lines) if (files.get(name)?.lineCount !== kinds.length) wrong.push(`${name} has ${kinds.length} lines`);
  for (const event of structure.events) {
    const file = files.get(event.place.file);
    const fault = file === undefined ? 'is in no file' : faultOf(event, file);
    if (fault !== null) wrong.push(`${event.type} ${event.place.file}:${event.place.line} ${fault}`);
  }
  for (const line of structure.markup.flatMap((text) => text.lines)) {
    for (const match of line.text.matchAll(EXACT)) {
      const place = core.placeIn(line, match.index, match.index + match[0].length);
      const file = files.get(place.file);
      const found = file?.at(place) ?? '';
      if (file?.holds(place) !== true || (found !== match[0] && !found.includes('{') && !found.startsWith('include::'))) wrong.push(`${match[0]} is said to be at ${place.file}:${place.line} ${JSON.stringify(found)}`);
    }
  }
  return wrong;
}

/** What a reading says of one file, or of some of its lines, to compare two readings. */
function saysOf(structure: core.DocumentStructure, file: string, isAsked?: (line: number) => boolean): string[] {
  // Whether a block is closed, and an id has a block below it, depends on all of the text below.
  const events = structure.events.filter((event) => event.place.file === file && (isAsked === undefined || (event.type !== 'unclosed' && event.type !== 'anchor' && isAsked(event.place.line)))).map((event) => {
    const { line } = event.place;
    if (event.type === 'heading') return `${line} ${event.role} ${event.level} ${event.title}`;
    if (event.type === 'anchor') return `${line} ${event.id} ${event.isTarget}`;
    return `${line} ${event.type}`;
  });
  return [...(structure.lines.get(file) ?? []).flatMap((kind, index) => (isAsked?.(index + 1) === false ? [] : [`${index + 1} ${kind}`])), ...events];
}

/** The first things two readings differ in. */
function differencesOf(what: string, found: readonly string[], expected: readonly string[]): string[] {
  const at = Math.max(found.findIndex((says, index) => says !== expected[index]), found.length < expected.length ? found.length : -1);
  return at === -1 ? [] : [`${what}: ${found[at] ?? 'nothing'} instead of ${expected[at] ?? 'nothing'}`];
}

/**
 * Checks that a chapter read by itself is what it is in its book.
 *
 * @param document - A book that includes a chapter; for any other nothing is checked.
 * @param book - The reading of all of it.
 * @returns What differs.
 */
export function chapterFaults(document: ComparisonDocument, book: core.DocumentStructure): string[] {
  const chapter = document.files[CHAPTER];
  if (chapter === undefined) return [];
  const alone = core.readStructure(chapter, { ...optionsFor(document), file: CHAPTER, start: 'chapter' });
  return differencesOf('alone', saysOf(alone, CHAPTER), saysOf(book, CHAPTER));
}

/**
 * Checks that the lines the reader vouches for stay what they are, whatever is in the files it does not know.
 *
 * @param document - What was read.
 * @param structure - The reading with all files known.
 * @returns What differs when all of them, or some, are not known.
 */
export function unsureFaults(document: ComparisonDocument, structure: core.DocumentStructure): string[] {
  const names = Object.keys(document.files);
  const some = new Set(names.filter((name) => (name.length + document.text.length) % 2 === 0));
  return [new Set(names), some].filter((hidden) => hidden.size > 0).flatMap((hidden) => {
    const options = optionsFor(document);
    const partly = core.readStructure(document.text, { ...options, resolveInclude: (target, from, open) => (hidden.has(target) ? 'unavailable' : options.resolveInclude?.(target, from, open) ?? 'text') });
    const unsure = new Set(core.unsureLines(partly, MAIN));
    const isSure = (line: number): boolean => !unsure.has(line);
    // Whatever the include brings, the lines of the main file below it are not known.
    const first = Math.min(Infinity, ...partly.events.flatMap((event) => (event.type === 'include' && event.outcome === 'unavailable' && event.place.file === MAIN ? [event.place.line] : [])));
    const missed = (partly.lines.get(MAIN) ?? []).some((_, index) => index + 1 > first && isSure(index + 1));
    return [...(missed ? ['unsure: a line below an unknown include is said to be certain'] : []), ...differencesOf('unsure', saysOf(partly, MAIN, isSure), saysOf(structure, MAIN, isSure))];
  });
}

/** Attributes nothing in the documents but an entry sets, so that an answer can be put to the test from outside. */
const ANSWERABLE = new Set(['x', 'y', ...ENTRY_NAMES]);

/** Whether giving a condition an answer is the same as setting the attribute: the document neither sets nor shows one. */
const isDecidedOutside = ({ text, files }: ComparisonDocument): boolean => ![text, ...Object.values(files)].some((content) => /ifeval|^\u{FEFF}?:|\{(?:set|counter|[xy]\})/mu.test(content.replace(/\[normal\]\s+QQ.*/, '')));

/**
 * Checks that an answer to a condition reads what setting the attribute would, and that a line all readings leave out
 * is one no answer opens.
 *
 * @param document - What was read.
 * @param structure - The reading of the render.
 * @returns What differs.
 */
export function answerFaults(document: ComparisonDocument, structure: core.DocumentStructure): string[] {
  if (structure.skippedRegions.length === 0 || !isDecidedOutside(document)) return [];
  const options = optionsFor(document);
  const { readings, unreadLines } = core.readEveryRegion(document.text, options);
  const wrong: string[] = [];
  const unread = new Set(unreadLines);
  const answersOfRegions = structure.skippedRegions.map(({ needs }) => needs);
  for (const answers of [...readings.map((reading) => reading.answers), ...answersOfRegions]) {
    if ([...answers.keys()].some((name) => !ANSWERABLE.has(name))) continue;
    const attributes = { ...document.attributes };
    for (const [name, isSet] of answers) {
      if (isSet) attributes[name] = '';
      else delete attributes[name];
    }
    const expected = core.readStructure(document.text, optionsFor({ ...document, attributes }));
    const answered = core.readStructure(document.text, { ...options, answers });
    wrong.push(...differencesOf(`answers ${JSON.stringify([...answers])}`, saysOf(answered, MAIN), saysOf(expected, MAIN)));
    for (const [index, kind] of (expected.lines.get(MAIN) ?? []).entries()) if (kind !== 'skipped' && unread.has(index + 1)) wrong.push(`line ${index + 1} is said to be read by nobody`);
  }
  return wrong;
}
