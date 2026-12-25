/**
 * What our own readers make of a document, measured as `asciidoctor-answers.mjs` measures Asciidoctor. Everything is
 * imported by name of package or alias, so that `run.mjs` can also build this file against an older revision.
 */

import * as core from '@asciidocollab/asciidoc-core';
import { computeHeadingLevels, headingTitle } from '@/lib/codemirror/asciidoc-effective-levels';
import { computeDiagnostics } from '@/lib/codemirror/asciidoc-diagnostics';
import type { ProjectSymbolIndex } from '@/lib/codemirror/asciidoc-symbol-index';
import { regionLines } from '@/lib/asciidoc/region-scope';
import { ENTRY_NAMES, type ComparisonDocument } from './documents';

/** What a reader found, each a list that is compared as a whole. */
export interface Reading {
  /** `LEVEL TITLE` of every section below a part, in order. */
  readonly headings: readonly string[];
  /** The titles of the document and of its parts, in order. */
  readonly parts: readonly string[];
  /** The titles that belong to no section, in order. */
  readonly discrete: readonly string[];
  readonly anchors: readonly string[];
  readonly references: readonly string[];
  /** The attributes the document has set where it ends. */
  readonly entries: readonly string[];
  /** The kinds of the blocks that are never closed, in order. */
  readonly unclosed: readonly string[];
}

export type Measure = keyof Reading;

export const MEASURES: readonly Measure[] = ['headings', 'parts', 'discrete', 'anchors', 'references', 'entries', 'unclosed'];

const MAIN = 'main.adoc';

const sorted = (names: Iterable<string>): string[] => [...new Set(names)].toSorted();

const isMeasuredAnchor = (id: string): boolean => /^a[\dZ]+$/.test(id);

/** A project without a symbol, so that all that is left to report is in the text itself. */
const NO_SYMBOLS = { references: [], symbols: [], tree: { unresolved: [] } } as unknown as ProjectSymbolIndex;

const FENCE_CONTEXTS: Readonly<Record<string, string>> = {
  '-': 'listing', '.': 'literal', '=': 'example', '*': 'sidebar', _: 'quote', '+': 'pass', '/': 'comment', '`': 'fenced_code', '~': 'open',
};

/** What Asciidoctor calls the block a fence opens. */
export function fenceContext(fence: string): string {
  return fence === '--' ? 'open' : (FENCE_CONTEXTS[fence[0] ?? ''] ?? 'table');
}

const lineNumber = (text: string, position: number): number => text.slice(0, position).split('\n').length;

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
    if (heading.discrete) discrete.push(title);
    else if (heading.effectiveLevel === 0) parts.push(title);
    else headings.push(`${heading.effectiveLevel} ${title}`);
  }

  const isPlain = Object.keys(document.attributes).length === 0 && !hasFiles && !/^(?:if|endif)/m.test(text);
  const read = isPlain ? text : core.withoutSkippedBlocks?.(text, start) ?? text;
  const isLive = (position: number): boolean => isPlain || !regions.inactive[lineNumber(text, position)];
  const anchors = core.extractSymbols(MAIN, read)
    .filter((symbol) => isMeasuredAnchor(symbol.name) && isLive(symbol.range.from))
    .map((symbol) => symbol.name);
  const references = core.extractReferences(MAIN, read)
    .filter((reference) => isLive(reference.range.from))
    .flatMap((reference) => /^<<(r[\dZ]+)/.exec(text.slice(reference.range.from, reference.range.to))?.[1] ?? []);
  const entries = core.extractOwnAttributes(text, null, isPlain ? undefined : start);
  return {
    headings,
    parts,
    discrete,
    anchors: sorted(anchors),
    references: sorted(references),
    entries: sorted([...entries.keys()].filter((name) => ENTRY_NAMES.includes(name))),
    unclosed: computeDiagnostics(NO_SYMBOLS, MAIN, text)
      .filter((found) => found.code === 'unterminated-block')
      .map((found) => fenceContext(text.slice(found.range.from, found.range.to))),
  };
}

/** What Asciidoctor answers: the same measures, no entries where the document hides them, or why it has none. */
export type Answer = (Omit<Reading, 'entries'> & { readonly entries: readonly string[] | null }) | { readonly crash: string };

/**
 * The measures in which a reading differs from what Asciidoctor answers.
 *
 * @param reading - What our reader found.
 * @param answer - What Asciidoctor found; without an answer nothing differs.
 * @returns The names of the measures.
 */
export function differences(reading: Reading, answer: Answer): Measure[] {
  if ('crash' in answer) return [];
  return MEASURES.filter((measure) => answer[measure] !== null && JSON.stringify(reading[measure]) !== JSON.stringify(answer[measure]));
}
