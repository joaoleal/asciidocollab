/**
 * What our own readers make of a document, measured as `asciidoctor-answers.mjs` measures Asciidoctor. Everything is
 * imported by name of package or alias, so that `run.mjs` can also build this file against an older revision.
 */

import * as core from '@asciidocollab/asciidoc-core';
import { computeHeadingLevels, headingTitle } from '@/lib/codemirror/asciidoc-effective-levels';
import { computeDiagnostics } from '@/lib/codemirror/asciidoc-diagnostics';
import { buildProjectSymbolIndex } from '@/lib/codemirror/asciidoc-symbol-index';
import { regionLines } from '@/lib/asciidoc/region-scope';
import { CHAPTER, ENTRY_NAMES, WORD, type ComparisonDocument } from './documents';
import { answerFaults, chapterFaults, MAIN, optionsFor, unsureFaults, wrongPlaces } from './reader-checks';

/** What a reader found, each a list that is compared as a whole. */
export interface Reading extends Partial<StructureReading> {
  /** `LEVEL TITLE` of every section below a part, in order. */
  readonly headings: readonly string[];
  /** The titles of the document and of its parts, in order. */
  readonly parts: readonly string[];
  /** `LEVEL TITLE` of those that belong to no section, in order. */
  readonly discrete: readonly string[];
  readonly anchors: readonly string[];
  readonly references: readonly string[];
  /** The attributes the document has set where it ends. */
  readonly entries: readonly string[];
  /** The same as `NAME=VALUE`, or null for a reader that is asked for the names alone. */
  readonly values: readonly string[] | null;
  /** The kinds of the blocks that are never closed, in order, where the render reads them; null where a reader is asked for those of all files. */
  readonly unclosed: readonly string[] | null;
  /**
   * The same with those of included files, or null for a reader of one file. Asciidoctor often names the wrong file for a
   * fence next to an include, so that only all of them together can be compared.
   */
  readonly unclosedInAnyFile: readonly string[] | null;
}

/** What only the block reader is asked, of lines, words and places. */
export interface StructureReading {
  /** `LEVEL TITLE` of the titles in the AsciiDoc cells of tables, each once. */
  readonly nested: readonly string[];
  /** The kinds of the lines the words stand on, by word. */
  readonly words: Readonly<Record<string, string>>;
  /** The numbers of the lines of the main file that conditions leave out, without those of directives. */
  readonly skipped: readonly number[];
  readonly includes: readonly IncludeRead[];
  /** The attribute entries in the order they are read, as `NAME=VALUE` or `NAME!`, without those of level offsets. */
  readonly stored: readonly string[];
  /** What is wrong with the places it names, and with its ways to read a part of the document. */
  readonly faults: readonly string[];
}

/** An include directive. */
interface IncludeRead {
  /** The file it stands in, null for the main one. */
  readonly from: string | null;
  /** Null where Asciidoctor counts wrongly. */
  readonly line: number | null;
  readonly target: string;
  /** The file that was read, or null. */
  readonly file: string | null;
}

export type Measure = keyof Reading;

/** Whether the sources this file is built against have the block reader. */
export const HAS_BLOCK_READER = typeof core.readStructure === 'function';

export const MEASURES: readonly Measure[] = ['headings', 'parts', 'discrete', 'anchors', 'references', 'entries', 'values', 'unclosed', 'unclosedInAnyFile', 'nested', 'words', 'skipped', 'includes', 'stored', 'faults'];

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].toSorted();

const isMeasuredAnchor = (id: string): boolean => /^a[\dZ]+$/.test(id);

const FENCE_CONTEXTS: Readonly<Record<string, string>> = {
  '-': 'listing', '.': 'literal', '=': 'example', '*': 'sidebar', _: 'quote', '+': 'pass', '/': 'comment', '`': 'listing', '~': 'open',
};

/** What Asciidoctor calls the block a fence opens. */
export function fenceContext(fence: string): string {
  return fence === '--' ? 'open' : (FENCE_CONTEXTS[fence[0] ?? ''] ?? 'table');
}

/** Titles of included files, which the readers of one file do not see, so that they are not measured. */
const INCLUDED_TITLE = /^Child/;

const lineNumber = (text: string, position: number): number => text.slice(0, position).split(/\r\n|\n|\r/).length;

/**
 * Reads a document with the scanners the features of the application ask today.
 *
 * @param document - The document.
 * @returns What they find.
 */
export function readWithScanners(document: ComparisonDocument): Reading {
  const { text, files } = document;
  const hasFiles = Object.keys(files).length > 0;
  const inherited = new Map(Object.entries(document.attributes));
  const seedAttributes = core.renderGatingAttributes(core.RENDER_INTRINSIC_ATTRIBUTES, inherited);
  const resolveInclude = (_from: string, target: string): string | null => (files[target] === undefined ? null : target);
  const readContent = (file: string): string | null => (file === MAIN ? text : (files[file] ?? null));
  const start = { inherited, includes: { fileId: MAIN, readContent, resolveInclude, seedAttributes: core.RENDER_INTRINSIC_ATTRIBUTES } };

  const lines = text.split('\n');
  const regions = regionLines(text, seedAttributes);
  const context = hasFiles ? { fileId: MAIN, getContent: readContent, resolveInclude, seedAttributes } : undefined;
  const headings: string[] = [];
  const parts: string[] = [];
  const discrete: string[] = [];
  for (const heading of computeHeadingLevels(text, 0, context, seedAttributes)) {
    if (regions.inactive[heading.line] || heading.effectiveLevel < 0 || heading.effectiveLevel > 5) continue;
    const title = headingTitle(lines[heading.line - 1] ?? '', heading).trim();
    if (heading.discrete) discrete.push(`${heading.effectiveLevel} ${title}`);
    else if (heading.effectiveLevel === 0) parts.push(title);
    else headings.push(`${heading.effectiveLevel} ${title}`);
  }

  const isPlain = Object.keys(document.attributes).length === 0 && !hasFiles && !/^(?:if|endif)/m.test(text);
  const read = isPlain ? text : core.withoutSkippedBlocks?.(text, start) ?? text;
  const linesRead = core.readStructure === undefined ? undefined : readMain(document).lines.get(MAIN);
  const isRead = (line: number): boolean => (linesRead === undefined ? !regions.inactive[line] : linesRead[line - 1] !== 'skipped');
  const isLive = (position: number): boolean => isPlain || !regions.inactive[lineNumber(text, position)];
  const anchors = core.extractSymbols(MAIN, read)
    .filter((symbol) => isMeasuredAnchor(symbol.name) && isLive(symbol.range.from))
    .map((symbol) => symbol.name);
  const references = core.extractReferences(MAIN, read)
    .filter((reference) => isLive(reference.range.from))
    .flatMap((reference) => /^<<(r[\dZ]+)/.exec(text.slice(reference.range.from, reference.range.to))?.[1] ?? []);
  const index = buildProjectSymbolIndex(MAIN, readContent, resolveInclude, MAIN, (fileId) => fileId, () => inherited);
  const entries = core.extractOwnAttributes(text, null, isPlain ? undefined : start);
  return {
    headings,
    parts,
    discrete,
    anchors: sorted(anchors),
    references: sorted(references),
    entries: sorted([...entries.keys()].filter((name) => ENTRY_NAMES.includes(name))),
    values: null,
    unclosed: computeDiagnostics(index, MAIN, text)
      .filter((found) => found.code === 'unterminated-block' && isRead(lineNumber(text, found.range.from)))
      .map((found) => fenceContext(text.slice(found.range.from, found.range.to))),
    unclosedInAnyFile: null,
  };
}

/** Stands for a passthrough that is taken out, as in Asciidoctor: the marks around it still see a character. */
const TAKEN = '\u{96}';

/** What a passthrough of two or three marks leaves of a text. That of a macro stays, but a plus in it closes nothing outside. */
const withoutMarked = (whole: string): string =>
  whole.replaceAll(/(\+\+\+?|\$\$)[^]*?\1|pass:[a-z,-]*\[(?:\]|[^]*?[^\\]\])/g, (found) => (found.startsWith('pass:') ? found.replaceAll('+', TAKEN) : TAKEN));

/** A text as the render searches it for references, without what a passthrough keeps from being markup. */
function inlineText(text: core.MarkupText, isCompatible: boolean): string {
  const whole = text.lines.map((line) => line.text).join('\n');
  // One or two pluses are no passthrough in the compatibility mode.
  return isCompatible ? whole.replaceAll(/(\+\+\+|\$\$)[^]*?\1/g, '') : withoutMarked(whole).replaceAll(/(?<=^|[^\p{L}\p{N}_;:\\])\+(?!\s)[^]+?(?<!\s)\+(?![\p{L}\p{N}_])/gmu, '');
}

/** Reads a document with the block reader, as the render reads it. */
const readMain = (document: ComparisonDocument): core.DocumentStructure => core.readStructure(document.text, optionsFor(document));

/** A line that is a directive of a condition, which leaves nothing out by itself. */
const CONDITION = /^\u{FEFF}?(?:ifn?def|ifeval|endif)::.*\]\s*$/u;

/** The kinds of the lines words stand on, for the words a document has only once. */
function kindsOfWords(document: ComparisonDocument, structure: core.DocumentStructure): Record<string, string> {
  const kinds: Record<string, string> = {};
  const twice = new Set<string>();
  const pattern = new RegExp(WORD, 'g');
  for (const [file, text] of [[MAIN, document.text], [CHAPTER, document.files[CHAPTER] ?? '']] as const) {
    for (const [index, line] of text.split(/\r\n|\n|\r/).entries()) {
      for (const [word] of line.matchAll(pattern)) {
        if (word in kinds) twice.add(word);
        kinds[word] = structure.lines.get(file)?.[index] ?? 'none';
      }
    }
  }
  return Object.fromEntries(Object.entries(kinds).filter(([word]) => !twice.has(word)));
}

/** Measures what only the block reader is asked. */
function structureOf(document: ComparisonDocument, structure: core.DocumentStructure): StructureReading {
  const lines = document.text.split(/\r\n|\n|\r/);
  return {
    nested: sorted(structure.events.flatMap((event) => (event.type === 'heading' && event.isNested && event.role !== 'document' && event.role !== 'name' ? [`${event.level} ${event.title}`] : []))),
    words: kindsOfWords(document, structure),
    skipped: (structure.lines.get(MAIN) ?? []).flatMap((kind, index) => (kind === 'skipped' && !CONDITION.test(lines[index] ?? '') ? [index + 1] : [])),
    includes: structure.events.flatMap((event) => (event.type === 'include' ? [{ from: event.place.file === MAIN ? null : event.place.file, line: event.place.line, target: event.target, file: event.file }] : [])),
    stored: structure.events.flatMap((event) => (event.type === 'entry' && event.name !== 'leveloffset' ? [event.value === null ? `${event.name}!` : `${event.name}=${event.value}`] : [])),
    faults: [...wrongPlaces(document, structure), ...chapterFaults(document, structure), ...unsureFaults(document, structure), ...answerFaults(document, structure)],
  };
}

/**
 * Measures what the block reader finds. Its texts are searched for inline markup with plain patterns only, as that
 * is no matter of blocks.
 *
 * @param document - The document.
 * @returns What it finds.
 */
export function readWithBlockReader(document: ComparisonDocument): Reading {
  const structure = readMain(document);
  const headings = structure.events.filter((event) => event.type === 'heading').filter(({ isNested, title }) => !isNested && !INCLUDED_TITLE.test(title));
  const markup = structure.markup.filter((text) => text.isShown);
  const found = (isRead: (text: core.MarkupText) => boolean, pattern: RegExp): string[] =>
    markup.filter((text) => isRead(text)).flatMap((text) => [...inlineText(text, structure.attributes.has('compat-mode')).matchAll(pattern)].map((match) => match[1] ?? ''));
  const titlesOf = (isWanted: (heading: core.HeadingEvent) => boolean): string[] => headings.filter(isWanted).map((heading) => heading.title);
  return {
    headings: headings.filter(({ role, level }) => role === 'section' && level > 0).map(({ level, title }) => `${level} ${title}`),
    parts: titlesOf(({ role, level }) => role === 'document' || (role === 'section' && level === 0)),
    discrete: headings.filter(({ role }) => role === 'discrete').map(({ level, title }) => `${level} ${title}`),
    anchors: sorted([
      ...structure.events.flatMap((event) => (event.type === 'anchor' && event.isTarget ? [event.id] : [])),
      ...found((inline) => inline.substitutions.includes('macros'), /(?<!\\)\[\[\[?(\w+)(?=(?:, *.+?)? ?\]\])/g),
    ].filter((id) => isMeasuredAnchor(id))),
    references: sorted(found((inline) => core.readsCrossReferences(inline.substitutions), /<<(r[\dZ]+)/g)),
    entries: sorted([...structure.shownAttributes.keys()].filter((name) => ENTRY_NAMES.includes(name))),
    values: [...structure.shownAttributes].filter(([name]) => ENTRY_NAMES.includes(name)).map(([name, value]) => `${name}=${value.trimEnd()}`).toSorted(),
    unclosed: null,
    unclosedInAnyFile: structure.events.flatMap((event) => (event.type === 'unclosed' ? [event.context] : [])),
    ...structureOf(document, structure),
  };
}

/** What a style can make of the block a fence opens. Asciidoctor names an unclosed block now by its fence, now by its style. */
const STYLED_AS: Readonly<Record<string, readonly string[]>> = {
  open: ['comment', 'example', 'literal', 'listing', 'pass', 'quote', 'sidebar', 'source', 'verse', 'admonition', 'abstract', 'partintro'],
  listing: ['fenced_code', 'literal', 'source'],
  fenced_code: ['listing'],
  literal: ['listing', 'source'],
  example: ['admonition'],
  quote: ['verse'],
  pass: ['stem', 'latexmath', 'asciimath'],
};

/** If a warning can be about the same block as the one before it. The second time it can have the name of what its style makes of the block. */
const isNamedAgain = (name: string | undefined, before: string | undefined): boolean => name !== undefined && before !== undefined && (name === before || STYLED_AS[before]?.includes(name) === true);

/**
 * Whether the blocks that are never closed are those Asciidoctor warns of. It says some of them only on the console,
 * because the readers it gives the lines of a list item know no other place for a warning.
 */
function sameUnclosed(found: readonly string[], logged: readonly string[], onConsole: readonly string[]): boolean {
  // A block that may be of an included file as well has a question mark, and may be left out. So may one that is named
  // twice: Asciidoctor goes through some lines of a list item once more.
  const isOptional = (count: number): boolean => logged[count]?.endsWith('?') === true || (onConsole.length > 0 && isNamedAgain(logged[count], logged[count - 1]));
  const withOptional = (count: number): number[] => (isOptional(count) ? [count, ...withOptional(count + 1)] : [count]);
  // How many of the warnings can be accounted for so far, as a block may be named in either place.
  let counts = new Set(withOptional(0));
  for (const context of found) {
    const isNamed = (name: string | undefined): boolean => name !== undefined && (name === context || STYLED_AS[context]?.includes(name) === true);
    const isOnConsole = onConsole.some((name) => isNamed(name));
    counts = new Set([...counts].flatMap((count) => [...(isNamed(logged[count]?.replace('?', '')) ? withOptional(count + 1) : []), ...(isOnConsole ? [count] : [])]));
  }
  return counts.has(logged.length);
}

/** The kinds a line can have whose words end up in a block of Asciidoctor. */
const KINDS_OF_CONTEXTS: Readonly<Record<string, readonly string[]>> = {
  title: ['title'], 'block-title': ['block-title'], term: ['term'], item: ['item', 'term', 'text'], cell: ['table'], credit: ['text', 'attributes'], verse: ['text', 'verbatim'], listing: ['verbatim'], literal: ['verbatim'],
  pass: ['passthrough'], stem: ['passthrough'],
};
const PARAGRAPH_KINDS = ['text'];

/** Those of lines the render shows nothing of. */
const HIDDEN_KINDS: ReadonlySet<string> = new Set(['comment', 'skipped', 'unread', 'entry', 'author', 'revision', 'directive', 'include', 'attributes', 'fence']);

/** The words that stand on a line of another kind than the block Asciidoctor puts them in. */
function wrongWords(found: Readonly<Record<string, string>>, contexts: Readonly<Record<string, readonly string[]>>): string[] {
  return Object.entries(found).filter(([word, kind]) => {
    const blocks = contexts[word];
    // Cells that fill no row are dropped, and so are all in the last one.
    if (blocks === undefined) return !HIDDEN_KINDS.has(kind) && kind !== 'table';
    return !blocks.some((block) => (KINDS_OF_CONTEXTS[block] ?? PARAGRAPH_KINDS).includes(kind));
  }).map(([word]) => word);
}

/** What Asciidoctor answers: the same measures, no entries and values where the document hides them, or why it has none. */
export type Answer = (Omit<Required<Reading>, 'entries' | 'unclosed' | 'unclosedInAnyFile' | 'words' | 'faults'> & {
  readonly entries: readonly string[] | null;
  readonly unclosed: readonly string[];
  readonly unclosedInAnyFile: readonly string[];
  readonly unclosedOnConsole: readonly string[];
  /** The kinds of the blocks each word ends up in. */
  readonly words: Readonly<Record<string, readonly string[]>>;
}) | { readonly crash: string };

const isSame = (found: unknown, expected: unknown): boolean => JSON.stringify(found) === JSON.stringify(expected);

/**
 * The measures in which a reading differs from what Asciidoctor answers.
 *
 * @param reading - What our reader found.
 * @param answer - What Asciidoctor found; without an answer nothing differs.
 * @returns The names of the measures.
 */
export function differences(reading: Reading, answer: Answer): Measure[] {
  if ('crash' in answer) return [];
  return MEASURES.filter((measure) => {
    if (measure === 'faults') return (reading.faults ?? []).length > 0;
    if (measure === 'words') return wrongWords(reading.words ?? {}, answer.words).length > 0;
    if (measure === 'includes') return reading.includes !== undefined && !isSame(reading.includes.map((include, index) => (answer.includes[index]?.line === null ? { ...include, line: null } : include)), answer.includes);
    const found = reading[measure] ?? null;
    if (found === null || answer[measure] === null) return false;
    if (measure === 'unclosed' || measure === 'unclosedInAnyFile') return !sameUnclosed(reading[measure] ?? [], answer[measure], answer.unclosedOnConsole);
    return !isSame(found, answer[measure]);
  });
}
