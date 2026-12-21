import { defineLanguageFacet, languageDataProp, LRLanguage, LanguageSupport } from '@codemirror/language';
import { parseMixed, type Parser, type SyntaxNodeRef } from '@lezer/common';
import { styleTags } from '@lezer/highlight';
import type { LRParser } from '@lezer/lr';
import { parser } from './asciidoc-parser.js';
import { cellBlockContext } from './asciidoc-block-context';
import { createNestedContext } from './asciidoc-block-context-logic';
import { asciidocHighlightTags, SPAN_TAGS, TITLE_TAGS } from './asciidoc-highlight-tags';
import { nestDataCell, nestInlineMarkup } from './asciidoc-inline-nesting';
import { nestSourceBody } from './asciidoc-source-highlight';

const LANGUAGE_DATA = { commentTokens: { line: '//' } };

// The nested text is AsciiDoc too: commands that ask for its language data (toggle comment) find it.
const nestedLanguageData = defineLanguageFacet(LANGUAGE_DATA);

const plainContext = createNestedContext(-1);
const italicContext = createNestedContext('_'.codePointAt(0) ?? -1);

/** The parsers for text nested in formatting spans, by the names of the spans around it. */
const nestedParsers = new Map<string, Parser>();

/**
 * The AsciiDoc parser for the text inside `spans` (and the title they stand in, if any), `innermost` the one right around it. The highlighter starts a nested tree unstyled, so the
 * parser styles its whole text as the spans around it do.
 */
function nestedParser(spans: ReadonlySet<string>, innermost: string): Parser {
  // Only an italic span's mark counts as part of a word, so only it changes what may stand against it.
  const inItalic = innermost === 'Italic';
  const key = `${[...spans].toSorted().join(' ')} ${inItalic}`;
  const known = nestedParsers.get(key);
  if (known !== undefined) return known;
  const tags = [...spans].flatMap((span) => SPAN_TAGS[span] ?? TITLE_TAGS[span] ?? []);
  const built = withNestedParsers(spans).configure({
    top: 'InlineText',
    contextTracker: inItalic ? italicContext : plainContext,
    props: [styleTags({ 'InlineText/...': tags }), languageDataProp.add({ InlineText: nestedLanguageData })],
  });
  nestedParsers.set(key, built);
  return built;
}

const NO_SPANS: ReadonlySet<string> = new Set();

let builtCellParser: Parser | null = null;

/** The parser for the blocks of an AsciiDoc cell in a table of delimited data, a document with no header. */
function cellParser(): Parser {
  builtCellParser ??= withNestedParsers(NO_SPANS).configure({ contextTracker: cellBlockContext });
  return builtCellParser;
}

/** The name of the title or term `node` stands in, as a list of one, or an empty list. */
function titleAround(node: SyntaxNodeRef): string[] {
  for (let around = node.node.parent; around !== null; around = around.parent) {
    if (TITLE_TAGS[around.name] !== undefined) return [around.name];
  }
  return [];
}

/**
 * The parser for text inside `spans` (none for a document). Its `wrap` injects embedded source-language
 * parsers into [source,<lang>] block bodies, inert until the language's parser is lazily loaded, and
 * parses the text of a formatting span for the markup nested in it, at any depth.
 */
function withNestedParsers(spans: ReadonlySet<string>): LRParser {
  return parser.configure({
    props: [asciidocHighlightTags],
    wrap: parseMixed((node, input) => nestSourceBody(node, input) ??
      nestDataCell(node, input, () => nestedParser(NO_SPANS, ''), cellParser) ??
      nestInlineMarkup(node, input, (span) => nestedParser(new Set([...spans, ...titleAround(node), span]), span))),
  });
}

const configuredParser = withNestedParsers(NO_SPANS);

/** Build a new AsciiDoc `LRLanguage`. See {@link asciidoc} for why a fresh instance matters. */
function defineAsciidocLanguage(): LRLanguage {
  return LRLanguage.define({ name: 'asciidoc', parser: configuredParser, languageData: LANGUAGE_DATA });
}

/**
 * The canonical AsciiDoc language (CM convention: an `xxxLanguage` singleton alongside the
 * `asciidoc()` support factory). Used for the initial editor mount and by direct-parse consumers.
 */
export const asciidocLanguage = defineAsciidocLanguage();

/**
 * Returns a CM6 LanguageSupport for AsciiDoc.
 *
 * Pass `{ fresh: true }` to wrap a brand-new `Language` instance instead of the {@link asciidocLanguage}
 * singleton. This is load-bearing for the source-highlight loader: when a
 * `[source,<lang>]` parser finishes loading it must force a re-parse so the wrap re-runs and injects
 * it — and CodeMirror only RESTARTS parsing when the `Language` object in the `language` facet
 * actually changes. Reconfiguring the language compartment with the same Language is a parse no-op,
 * which would leave the block un-highlighted forever; reconfiguring with a fresh one restarts it.
 */
export function asciidoc({ fresh = false }: { fresh?: boolean } = {}): LanguageSupport {
  return new LanguageSupport(fresh ? defineAsciidocLanguage() : asciidocLanguage);
}
