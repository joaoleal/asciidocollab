import type { SyntaxNode, SyntaxNodeRef, Tree } from '@lezer/common';
import { footnoteTextRange, isQuotedDataCell, labelRange } from './asciidoc-inline-nesting';
import { dataCellTextRange } from './asciidoc-data-table';
import { attributeEntryLineRanges, builtInCharacterAttribute, verbatimRanges } from '@asciidocollab/asciidoc-core';
import { isRevisionLineText } from './asciidoc-block-token-helpers';

/**
 * Prose extraction + offset mapping — the shared "what is prose" model reused by both the nspell
 * spell-checker (`asciidoc-spellcheck.ts`) and the Harper grammar linter. Pure (no CodeMirror/DOM/Yjs),
 * so it unit-tests against a raw Lezer tree.
 *
 * This module owns the single authority for the classification (verbatim blocks, macros, attributes,
 * URLs, role-span markup, header metadata) via the KEEP/DROP/BOUNDARY logic — by syntax-tree node
 * name, plus one construct the tree cannot answer for, which is excluded by POSITION instead (the
 * attribute entries a header paragraph absorbs when the byline is declined). The one addition grammar
 * needs over spelling is **segmentation at block boundaries** —
 * each contiguous prose block is its own segment, so grammar rules never see the end of one paragraph
 * glued to the start of the next across a skipped code block (which would manufacture false positives).
 */

/** Grammar node names whose text is NOT prose and must not be spell/grammar-checked. */
export const SPELLCHECK_SKIP_NODES = new Set([
  'ListingBlock', 'LiteralBlock', 'PassthroughBlock', 'CommentBlock', 'CommentLine',
  // A paragraph or open block made verbatim by its style (`[source]`, `[comment]`) or its indent.
  'VerbatimParagraph', 'CommentParagraph',
  'StemBlock', 'Monospace', 'AttributeEntry', 'AttributeReference', 'BlockMacro',
  'InlineMacro', 'CrossReference', 'Conditional', 'BlockAttributeLine', 'BlockAnchor',
  // The document-header byline: names, emails, brand words, a version and a date are metadata, not
  // prose. The tokenizer emits these nodes only in header position — the `@context` tracker in
  // `asciidoc-block-context-logic.ts` states where Asciidoctor's header walk allows each of them — so
  // the same text lower in the document stays an ordinary, checked paragraph.
  'AuthorLine', 'RevisionLine',
  // Inline non-prose constructs: URLs, UI/math macros, inline passthrough,
  // anchors, callouts and entities are verbatim/identifier content, not prose (`classify` reads an
  // entity it can decode as its character first).
  'Link', 'InlineStem', 'UiMacro', 'Passthrough', 'InlineAnchor', 'BiblioAnchor',
  'Callout', 'Entity',
  // `{set:name:value}` — the attribute name and value are identifiers, not prose.
  'InlineSet',
  // Table structure. The `[cols="2,1",options="header"]` spec line is its own token (NOT a
  // BlockAttributeLine), and the `|===` fences and `|` cell separators are pure punctuation — all of
  // it is markup, so none of it may be checked. Cell CONTENT stays prose: only the marks are skipped.
  'TableCols', 'TableFence', 'TableCellMark',
  // Literal (`l`) and monospace (`m`) table cells are verbatim and code, like a listing and a code span.
  'LiteralTableCell', 'MonospaceTableCell',
  // The same for a table of delimited data (`,===`), whose cells are printed like any table's.
  'CsvTableFence', 'DsvTableFence', 'DataCellMark', 'LiteralDataCell', 'MonospaceDataCell',
  // `[graphviz, mygraph, svg]` — a diagram declaration line is markup (its body is a ListingBlock).
  'DiagramBlockDeclaration',
  // Standalone markup lines: `<<<` (page break) and `'''` (thematic break) are pure punctuation.
  'PageBreak', 'ThematicBreak',
  // Delimiter fences of blocks whose BODY is prose (example, sidebar, quote, open). The block itself
  // must stay checkable, so only the `====` / `****` / `____` / `--` lines are skipped. Verbatim
  // blocks (listing, literal, passthrough) are already skipped whole, fences included.
  'ExampleFence', 'SidebarFence', 'QuoteFence', 'OpenFence',
  // Admonition labels — the `[NOTE]` block annotation and the `NOTE:` paragraph prefix are markup;
  // the admonition's text after them is ordinary prose and stays checked.
  'AdmonAnnotation', 'AdmonNoteAnnotation', 'AdmonTipAnnotation', 'AdmonWarningAnnotation',
  'AdmonImportantAnnotation', 'AdmonCautionAnnotation',
  'AdmonNotePfx', 'AdmonTipPfx', 'AdmonWarningPfx', 'AdmonImportantPfx', 'AdmonCautionPfx',
  // List item markers (`* `, `. `, and the `[x]`/`[ ]` checkboxes) — markup; the item text is prose.
  'UnorderedMark', 'OrderedMark', 'CalloutListMark', 'CheckDoneMark', 'CheckTodoMark',
]);

// `[.role]##body##` is a single token, but only the role NAME is markup — the body is ordinary prose.
// The prefix/suffix delimiters are DROPped so a word split by the span rejoins (`[.u]##O##nce` → `Once`).
// Handled out-of-band rather than added to SPELLCHECK_SKIP_NODES, which would suppress the body too.
const ROLE_SPAN_NODE = 'RoleSpan';

/** A backslash escape (`\|`, `\*`): it renders as the escaped character alone. */
const ESCAPE_NODE = 'Escape';

/** A table cell's mark (`|`, `a|`, `2+|`): it starts a cell, so it starts a piece of prose of its own. */
const TABLE_CELL_MARK_NODE = 'TableCellMark';

/** The cells of a delimited-data table that hold prose, each a piece of its own. */
const DATA_CELL_NODES = new Set([
  'DataCell', 'HeaderDataCell', 'HeaderStyleDataCell', 'StrongDataCell', 'EmphasisDataCell', 'AsciidocDataCell',
]);

/** The name an attribute entry line sets or unsets (`:name: value`, `:name!:`, `:!name:`). */
const ATTRIBUTE_ENTRY_NAME_RE = /^:!?([A-Za-z0-9][\w-]*)!?:/gm;

// No attribute names defined outside the text.
const NO_NAMES: ReadonlySet<string> = new Set();

/** Inline formatting whose delimiters are markup and whose text is prose. */
const INLINE_FORMAT_MARKS: Readonly<Record<string, string>> = {
  Bold: '*', Italic: '_', Highlight: '#', Subscript: '~', Superscript: '^',
};
const INLINE_FORMAT_NODES = new Set(Object.keys(INLINE_FORMAT_MARKS));

/** Titles, the document's too: the text is prose, the leading `=` marker is markup. */
const HEADING_NODES = new Set(['DocumentTitle', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5']);

/** The `> ` of a Markdown quote line. */
const QUOTE_MARK_NODE = 'QuoteMark';

/** The underline of a two-line section title. */
const SETEXT_UNDERLINE_NODE = 'SetextUnderline';

/** A `+` line joining the next block to a list item, directly or after a block it attached. */
const LIST_CONTINUATION_NODES = new Set(['ListContinuation', 'AttachedContinuation']);

/** A footnote: its text is prose of its own, printed away from the sentence it stands in. */
const FOOTNOTE_NODE = 'Footnote';

/** A `.Title` line: its text is prose, its leading `.` is markup. */
const BLOCK_TITLE_NODE = 'BlockTitle';

/** A description-list term: its text is prose, its trailing `::` / `;;` separator is markup. */
const DESCRIPTION_TERM_NODE = 'DescTerm';

/**
 * Paragraphs: each is its own text even with no blank line before it, as when glued under a delimited
 * block or below a lone `+`.
 */
const PARAGRAPH_NODES = new Set([
  'Paragraph', 'QuoteParagraph', 'AdmonitionParagraph', 'AdmonitionNoteParagraph', 'AdmonitionTipParagraph',
  'AdmonitionWarningParagraph', 'AdmonitionImportantParagraph', 'AdmonitionCautionParagraph',
]);

/**
 * Nodes each of which is a unit of prose of its own: a list item, a description entry. Joined into one
 * segment, an ordered list of fragments, each item ending in a semicolon, reads to the grammar checker
 * as one sentence dozens of words long.
 */
const OWN_SEGMENT_NODES = new Set([
  'UnorderedListItem', 'OrderedListItem', 'CalloutListItem', 'CheckDoneItem', 'CheckTodoItem', 'DescriptionList',
]);

/**
 * Inline constructs that stand for a WORD of the sentence: a code span, an attribute value, a
 * cross-reference, a formula, a passthrough, a URL or macro, a key. Removed outright they left broken
 * sentences — `` `tidewaterd` reads its settings.`` reached the grammar checker as `reads its
 * settings.`, a sentence with no subject — so each is replaced by a neutral capitalised noun that
 * Harper accepts at a sentence start, mid-sentence and repeated. The noun follows the article the
 * author wrote (`an` → {@link PLACEHOLDER_AFTER_AN}), so it never provokes an a/an lint either.
 */
const PLACEHOLDER_NODES = new Set([
  'Monospace', 'AttributeReference', 'CounterReference', 'CrossReference', 'InlineStem', 'Passthrough', 'Link', 'InlineMacro',
  // A callout number in prose (`such as <1>,`) is shown as written, a noun in the sentence.
  'Callout',
  'UiMacro',
]);

/** A display formula block (`[stem]` / `[latexmath]` / `[asciimath]` over a `++++` fence). */
const DISPLAY_FORMULA_NODE = 'StemBlock';

/** Lines that may sit between a display formula and the paragraph above it without ending the sentence. */
const FORMULA_METADATA_NODES = new Set(['BlockAnchor', 'BlockAttributeLine']);

/** Inline macros that render nothing, so they stand for no word and are removed like an anchor. */
const INVISIBLE_MACROS = new Set(['indexterm', 'anchor']);

/** The noun standing in for an inline construct. */
const PLACEHOLDER = 'Code';

/** The noun standing in for an inline construct the author put after `an`. */
const PLACEHOLDER_AFTER_AN = 'Item';

/**
 * Punctuation that must not be preceded by a space. Used to clean up after removed markup: an inline
 * skip can leave the author's space stranded before it (`In section <<install-guide>>.` → `In section .`).
 */
const CLOSING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}']);

/** A contiguous run of prose with a per-character map back to document offsets. */
export interface ProseSegment {
  /** Visible prose text of one contiguous prose block (markup/code/macros removed or replaced). */
  text: string;
  /**
   * `map[i]` = document offset of `text[i]`; `length === text.length`. Non-decreasing: a placeholder
   * noun can be longer than the construct it stands for (`` `a` ``), so its last characters may share
   * an offset. Its first character maps to the construct's start and its last to the construct's
   * last character, so a lint covering the placeholder covers the whole construct.
   */
  map: number[];
  /**
   * True for a list item, a description term or definition, or a table cell: a fragment that may
   * properly begin in lowercase, unlike a sentence of a paragraph.
   */
  fragment?: boolean;
  /**
   * Where the placeholder nouns sit in `text`, as `[start, end)` ranges, ascending; absent when there
   * are none. A lint about a placeholder alone is about the stand-in, not the author's writing.
   */
  placeholders?: PlaceholderSpan[];
  /**
   * The indices `i` of `text` where the document holds markup between `text[i - 1]` and `text[i]`
   * that the text does not show, ascending; absent when there is none. Collapsed spacing is not
   * markup, so a fix may rewrite across it, but rewriting across hidden markup would delete it.
   */
  hidden?: number[];
}

/** One placeholder noun's position in its segment's text. */
export interface PlaceholderSpan {
  /** Index of the noun's first character in the segment text. */
  start: number;
  /** Index just past the noun's last character. */
  end: number;
  /**
   * True when the noun stands for a display formula, whose last document character is on the closing
   * fence: text inserted after it would land on the fence line.
   */
  block?: boolean;
}

const KEEP = 0;
const DROP = 1;
const BOUNDARY = 2;
const PLACEHOLDER_CLASS = 3;
const SUBSTITUTE = 4;

/** A footnote's macro and the text in it, as offsets. */
interface Footnote {
  /** The macro's first character. */
  from: number;
  /** Just past the macro's closing bracket. */
  to: number;
  /** The text's first character. */
  textFrom: number;
  /** Just past the text's last character. */
  textTo: number;
}

/** How each document character is treated, and where a new segment must begin. */
interface Classification {
  /** Per document character: KEEP (prose), DROP (removed markup), BOUNDARY (skipped) or placeholder. */
  cls: Uint8Array;
  /**
   * Document offsets at which a new segment starts even without a blank line before them, each with
   * whether the segment starting there is a fragment.
   */
  segmentStarts: Map<number, boolean>;
  /** The end offset of each construct replaced by a placeholder, keyed by its start offset. */
  placeholderEnds: Map<number, number>;
  /** The start offsets of the placeholders that stand for a display formula. */
  blockPlaceholders: Set<number>;
  /** The footnotes, ascending: the page prints their text apart from the sentence they stand in. */
  footnotes: Footnote[];
  /** The text a built-in character attribute renders as, with its end offset, keyed by its start. */
  substitutions: Map<number, { end: number; text: string }>;
}

/**
 * Whether a paragraph goes on with the one above it past conditional directives alone: Asciidoctor
 * removes an `ifdef::` or `endif::` line before it reads blocks, so the paragraph never ended.
 *
 * @param paragraph - The paragraph node.
 * @returns `true` when only glued directives stand between it and the paragraph above.
 */
function resumesAfterDirective(paragraph: SyntaxNode): boolean {
  let below = paragraph;
  let above = paragraph.prevSibling;
  while (above?.name === 'Conditional' && above.to === below.from) {
    below = above;
    above = above.prevSibling;
  }
  return below !== paragraph && above !== null && PARAGRAPH_NODES.has(above.name) && above.to === below.from;
}

/** An inline passthrough: `+++…+++`, `pass:[…]` or `pass:subs[…]`, its body captured. */
const PASSTHROUGH_RE = /^(?:\+\+\+([^]*)\+\+\+|pass:[a-z,]*\[([^]*)\])$/u;

/** A run of HTML tags and nothing else. */
const HTML_TAGS_RE = /^(?:<\/?[a-z][^<>]*>\s*)+$/iu;

/** The HTML tags that style the text around them and part no word. */
const STYLING_TAG_RE = /^<\/?(?:a|abbr|b|bdi|bdo|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|tt|u|var|wbr)\b/iu;

/**
 * How a passthrough that holds only HTML tags reads (`+++<u>+++word+++</u>+++`): the tags are markup, so the
 * words they touch stay words.
 *
 * @param source - The construct as written.
 * @returns The class of its characters, or `null` for any other construct.
 */
function passedTags(source: string): number | null {
  const found = PASSTHROUGH_RE.exec(source);
  const body = (found?.[1] ?? found?.[2] ?? '').trim();
  if (!HTML_TAGS_RE.test(body)) return null;
  return (body.match(/<[^<>]*>/gu) ?? []).every((tag) => STYLING_TAG_RE.test(tag)) ? DROP : BOUNDARY;
}

/** Classify every document character as KEEP (prose), DROP (removed markup), or BOUNDARY (skipped). */
function classify(tree: Tree | SyntaxNode, text: string, definedElsewhere: ReadonlySet<string>): Classification {
  const cls = new Uint8Array(text.length); // 0 = KEEP by default
  const segmentStarts = new Map<number, boolean>();
  const placeholderEnds = new Map<number, number>();
  const blockPlaceholders = new Set<number>();
  const substitutions = new Map<number, { end: number; text: string }>();
  const footnotes: Footnote[] = [];
  const redefined = new Set([...definedElsewhere, ...Array.from(text.matchAll(ATTRIBUTE_ENTRY_NAME_RE), (match) => match[1].toLowerCase())]);
  const resumedParagraphs = new Set<number>();
  const startSegment = (offset: number, fragment: boolean): void => {
    segmentStarts.set(offset, (segmentStarts.get(offset) ?? false) || fragment);
  };
  const dataSeparators = new Map<number, string>();
  /** The cell separator of a data table, looked up once per table: its cells are all children of its node. */
  const dataSeparator = (table: SyntaxNode | null): string => {
    if (table === null) return ':';
    let separator = dataSeparators.get(table.from);
    if (separator === undefined) {
      const mark = table.getChild('DataCellMark');
      separator = mark === null ? ':' : text.slice(mark.from, mark.to);
      dataSeparators.set(table.from, separator);
    }
    return separator;
  };
  /** Classify the markup nested in a formatting span's text, which starts at `from`. */
  const visitNested = (span: SyntaxNodeRef, from: number): void => {
    const nested = span.node.enter(from, 1);
    if (nested?.type.isTop === true) nested.cursor().iterate(visit);
  };
  const visit = (node: SyntaxNodeRef): boolean | void => {
    if (node.name === 'AttributeReference') {
      // A built-in character attribute reads as what it renders: `{nbsp}` a space, `{empty}` nothing,
      // `{apos}` an apostrophe. One the document or its include tree redefines, or any other value, is
      // unknown here, so it stays a placeholder below.
      const name = text.slice(node.from + 1, node.to - 1).toLowerCase();
      const value = redefined.has(name) ? undefined : builtInCharacterAttribute(name);
      if (value !== undefined) {
        const kind = /^\s+$/u.test(value) ? BOUNDARY : (/^[\u200B\u2060]?$/u.test(value) ? DROP : SUBSTITUTE);
        for (let index = node.from; index < node.to; index++) cls[index] = kind;
        if (kind === SUBSTITUTE) substitutions.set(node.from, { end: node.to, text: value });
        return false;
      }
    }
    if (node.name === ENTITY_NODE) {
      // `&eacute;` inside `Caf&eacute;` is a letter of the word; one it cannot read stays a word break.
      const value = decodeEntity(text.slice(node.from, node.to));
      // A soft hyphen or a zero-width character shows nothing inside the word.
      const invisible = value !== undefined && /^[\u00AD\u200B-\u200D\u2060\uFEFF]$/u.test(value);
      const kind = invisible ? DROP : (value === undefined || /^\s+$/u.test(value) ? BOUNDARY : SUBSTITUTE);
      for (let index = node.from; index < node.to; index++) cls[index] = kind;
      if (kind === SUBSTITUTE && value !== undefined) substitutions.set(node.from, { end: node.to, text: value });
      return false;
    }
    if (PLACEHOLDER_NODES.has(node.name)) {
      const tags = passedTags(text.slice(node.from, node.to));
      if (tags !== null) {
        for (let index = node.from; index < node.to; index++) cls[index] = tags;
        return false;
      }
      const labelled = node.name === 'CrossReference' ? node.node.getChild('XrefLabel') : node.node;
      const range = labelled === null ? null : labelRange(labelled.name, text.slice(labelled.from, labelled.to));
      if (labelled !== null && range !== null) {
        const label = { from: labelled.from + range.from, to: labelled.from + range.to };
        for (let index = node.from; index < label.from; index++) cls[index] = DROP;
        for (let index = label.to; index < node.to; index++) cls[index] = DROP;
        visitNested(labelled, label.from);
        return false;
      }
      const macroName = /^([A-Za-z][\w-]*):/.exec(text.slice(node.from, node.to))?.[1];
      const invisible = node.name === 'InlineMacro' && macroName !== undefined && INVISIBLE_MACROS.has(macroName);
      for (let index = node.from; index < node.to; index++) cls[index] = invisible ? BOUNDARY : PLACEHOLDER_CLASS;
      if (!invisible) placeholderEnds.set(node.from, node.to);
      return false;
    }
    if (node.name === FOOTNOTE_NODE) {
      const note = footnoteTextRange(text.slice(node.from, node.to));
      const textFrom = node.from + (note?.from ?? 0);
      const textTo = node.from + (note?.to ?? 0);
      cls.fill(BOUNDARY, node.from, node.to);
      if (note === null) return false;
      cls.fill(KEEP, textFrom, textTo);
      for (let index = textFrom; index < textTo; index++) {
        if (text[index] === '\\' && text[index + 1] === ']') cls[index] = DROP;
      }
      footnotes.push({ from: node.from, to: node.to, textFrom, textTo });
      visitNested(node, textFrom);
      return false;
    }
    if (node.name === DISPLAY_FORMULA_NODE) {
      for (let index = node.from; index < node.to; index++) cls[index] = BOUNDARY;
      // Authors set a formula inside a sentence (`…which takes` / formula / `seconds.`): a paragraph
      // that stops mid-sentence, then a paragraph that resumes it in lowercase. There, the formula is a
      // word of that sentence: everything from the end of the text before it up to the line the
      // sentence resumes on becomes one placeholder. After a heading, a title, a list item or a
      // finished sentence, the formula stands alone and so does the text after it.
      let before = node.node.prevSibling;
      while (before !== null && FORMULA_METADATA_NODES.has(before.name)) before = before.prevSibling;
      const after = node.node.nextSibling;
      let next = node.to;
      while (next < text.length && isSpace(text[next])) next++;
      let previous = before?.to ?? 0;
      while (previous > 0 && isSpace(text[previous - 1])) previous--;
      const continuesSentence = before?.name === 'Paragraph' && after?.name === 'Paragraph' &&
        previous > 0 && !/[.!?]/.test(text[previous - 1]) && after.from === next && /\p{Ll}/u.test(text[next]);
      if (continuesSentence) {
        resumedParagraphs.add(next);
        for (let index = previous; index < next - 1; index++) cls[index] = PLACEHOLDER_CLASS;
        placeholderEnds.set(previous, next - 1); // the newline before the resumed line stays
        blockPlaceholders.add(previous);
      }
      return false;
    }
    if (LIST_CONTINUATION_NODES.has(node.name)) {
      // The `+` joins a new block to the item: markup, and the end of the item's text.
      for (let index = node.from; index < node.to; index++) cls[index] = DROP;
      startSegment(node.from, true);
      startSegment(node.to, false);
      return false;
    }
    // A paragraph that resumes a sentence around a display formula or a conditional directive continues
    // its segment.
    if (PARAGRAPH_NODES.has(node.name) && !resumedParagraphs.has(node.from) && !resumesAfterDirective(node.node)) {
      startSegment(node.from, false);
    }
    if (OWN_SEGMENT_NODES.has(node.name)) {
      startSegment(node.from, true);
      startSegment(node.to, false);
    }
    if (node.name === DESCRIPTION_TERM_NODE) {
      // The term names what the entry describes; it is not the first words of the definition.
      let separatorFrom = node.to;
      while (separatorFrom > node.from && (text[separatorFrom - 1] === ':' || text[separatorFrom - 1] === ';')) {
        separatorFrom--;
      }
      for (let index = separatorFrom; index < node.to; index++) cls[index] = DROP;
      startSegment(node.to, true); // the definition
      return; // keep descending: the term's inline markup is classified as on any line
    }
    if (INLINE_FORMAT_NODES.has(node.name)) {
      // `*bold*`, `__italic__`, `H~2~O`, `mc^2^`, `#marked#`: the marks go, so the text inside joins
      // the words around it (`**str**ong` → `strong`).
      const mark = INLINE_FORMAT_MARKS[node.name];
      // A role in front of the marks (`[.role]*bold*`) is markup too.
      let from = node.from;
      if (text[from] === '[') {
        const close = text.indexOf(']', from);
        for (let index = from; index <= close; index++) cls[index] = DROP;
        from = close + 1;
      }
      // One token each. Bold, italic and highlight are constrained or unconstrained, and a constrained
      // span never opens with a doubled mark; a sub- or superscript has single marks.
      const doubles = node.name !== 'Subscript' && node.name !== 'Superscript';
      const width = doubles && text[from + 1] === mark ? 2 : 1;
      for (let index = from; index < from + width; index++) cls[index] = DROP;
      for (let index = node.to - width; index < node.to; index++) cls[index] = DROP;
      visitNested(node, from + width);
      return;
    }
    if (HEADING_NODES.has(node.name)) {
      // A heading is a unit of its own, and its `==` marker is markup.
      let textFrom = node.from;
      while (textFrom < node.to && (text[textFrom] === '=' || text[textFrom] === '#')) textFrom++;
      while (textFrom < node.to && (text[textFrom] === ' ' || text[textFrom] === '\t')) textFrom++;
      for (let index = node.from; index < textFrom; index++) cls[index] = DROP;
      // Closing marks that repeat the opening ones (`== Setup ==`) are markup too.
      const marker = text.slice(node.from, textFrom).trimEnd();
      const newline = text.indexOf('\n', textFrom);
      const lineEnd = newline === -1 ? text.length : newline;
      const title = text.slice(textFrom, lineEnd).trimEnd();
      if (marker !== '' && title.endsWith(marker) && /[ \t]/.test(title.at(-marker.length - 1) ?? '') &&
          title.slice(0, -marker.length).trim() !== '') {
        for (let index = textFrom + title.length - marker.length; index < lineEnd; index++) cls[index] = DROP;
      }
      startSegment(node.from, false);
      startSegment(node.to, false);
      return;
    }
    if (node.name === 'IndexTerm') {
      // `((term))` shows its text: the parentheses are markup.
      for (const index of [node.from, node.from + 1, node.to - 2, node.to - 1]) cls[index] = DROP;
      return false;
    }
    if (node.name === 'ConcealedIndexTerm') {
      for (let index = node.from; index < node.to; index++) cls[index] = BOUNDARY;
      return false;
    }
    if (node.name === QUOTE_MARK_NODE) {
      // A Markdown quote's `> ` is markup.
      for (let index = node.from; index < node.to; index++) cls[index] = DROP;
      return false;
    }
    if (node.name === SETEXT_UNDERLINE_NODE) {
      // A two-line title's underline is markup.
      for (let index = node.from; index < node.to; index++) cls[index] = BOUNDARY;
      return false;
    }
    if (node.name === BLOCK_TITLE_NODE) {
      // A title is a heading, not the first words of the block under it.
      cls[node.from] = DROP; // the leading `.`
      startSegment(node.from, false);
      startSegment(node.to, false);
      return;
    }
    if (node.name === ROLE_SPAN_NODE) {
      const spanText = text.slice(node.from, node.to);
      const bracketEnd = spanText.indexOf(']'); // end of the `[.role]` name
      let delimiter = bracketEnd + 1;
      let hashes = 0;
      while (bracketEnd !== -1 && spanText[delimiter] === '#') {
        hashes++;
        delimiter++;
      }
      if (bracketEnd === -1 || hashes === 0) {
        // Malformed span — treat it all as a boundary rather than leaking markup as prose.
        for (let index = node.from; index < node.to; index++) cls[index] = BOUNDARY;
        return;
      }
      const bodyFrom = node.from + delimiter; // first body char (after `[.role]##`)
      const bodyTo = node.from + spanText.length - hashes; // first trailing `#`
      for (let index = node.from; index < bodyFrom; index++) cls[index] = DROP; // `[.role]##` prefix
      for (let index = bodyTo; index < node.to; index++) cls[index] = DROP; // `##` suffix
      visitNested(node, bodyFrom);
      return; // body chars stay KEEP so they join the surrounding prose
    }
    if (node.name === ESCAPE_NODE) {
      cls[node.from] = DROP; // the backslash; the character it escapes is text
      return;
    }
    if (DATA_CELL_NODES.has(node.name)) {
      const quoted = isQuotedDataCell(node);
      const shown = dataCellTextRange(text.slice(node.from, node.to), quoted) ?? { from: 0, to: 0 };
      const from = node.from + shown.from;
      const to = node.from + shown.to;
      cls.fill(BOUNDARY, node.from, from);
      cls.fill(BOUNDARY, to, node.to);
      startSegment(node.from, true);
      // Of a run of quotes one shows (`""`), and of an escaped separator only the separator.
      const separator = dataSeparator(node.node.parent);
      for (let index = from; index < to; index++) {
        if (quoted ? text[index] === '"' && text[index - 1] === '"' && index > from : text[index] === '\\' && text[index + 1] === separator) {
          cls[index] = DROP;
        }
      }
      visitNested(node, from);
      return false;
    }
    if (node.name === TABLE_CELL_MARK_NODE) {
      // Each cell is its own piece of text: joined, the cells of a row (`Name Default Meaning`) read
      // as one ungrammatical sentence. The mark itself is skipped below with the other table markup.
      startSegment(node.from, true);
    }
    if (SPELLCHECK_SKIP_NODES.has(node.name)) {
      for (let index = node.from; index < node.to; index++) cls[index] = BOUNDARY;
    }
  };
  tree.cursor().iterate(visit);

  // Verbatim regions (listing / literal / passthrough / comment blocks, fences included, plus `//`
  // line comments) are code samples, never prose. The node rules above already skip a TOP-LEVEL
  // `ListingBlock`, but the grammar models every delimited block's body as flat raw lines, so a
  // listing NESTED inside an example/sidebar/quote/admonition block produces no node at all and its
  // code would be spell- and grammar-checked as the outer block's prose — false positives on a very
  // common AsciiDoc shape, and ones the author cannot act on. `verbatimRanges` answers this from the
  // text, matching each fence to the delimiter that opened it, and is the SAME authority the preview
  // and reference-extraction layers use to decide what is a code sample.
  for (const { from, to } of verbatimRanges(text)) {
    for (let index = from; index < Math.min(to, text.length); index++) cls[index] = BOUNDARY;
  }

  // Attribute entries (`:toc: left`, `:product-name: AsciidoCollab`, `:sectnums!:`, a `\`-wrapped
  // value) are configuration, not writing: the name is an AsciiDoc syntax identifier and the value is
  // overwhelmingly a token, path, version, or brand word. At a block boundary they parse as
  // `AttributeEntry` and are already skipped by node.
  //
  // Restricted to the DOCUMENT HEADER, and only as a safety net for it. Elsewhere an attribute-shaped
  // line is NOT an attribute entry: Asciidoctor recognises entries only at a block boundary, so
  // `:note: the ratio was mesured wrong` sitting inside a paragraph is ordinary prose — and the
  // tokenizer agrees, parsing it as paragraph continuation. Masking it document-wide silently dropped
  // that line from checking, hiding real typos in real sentences, which is a worse failure than the
  // false positives this exists to prevent. In the header the risk is the other way round: the byline
  // predicates are deliberately conservative, and a declined author line reopens the paragraph
  // absorption that swallows every entry under it, so the net stays.
  const entryRanges = attributeEntryLineRanges(text);
  const headerEnd = documentHeaderEnd(text, entryRanges);
  for (const { from, to } of entryRanges) {
    if (from >= headerEnd) break; // ranges are ascending — past the header, nothing else qualifies
    for (let index = from; index < Math.min(to, text.length); index++) cls[index] = BOUNDARY;
  }
  return { cls, segmentStarts, placeholderEnds, blockPlaceholders, footnotes, substitutions };
}

/**
 * Offset at which the AsciiDoc document header ends. Everything from there on is body, where a
 * construct is only a construct at a block boundary and the syntax tree is the authority.
 *
 * A header exists only when the document reaches a level-0 title (`= `) across nothing but the lines
 * Asciidoctor lets precede one — blank lines, comment lines, attribute entries and block-attribute
 * lines, the same set `blockContext`'s HEADER_START admits. It is the only shape in which the byline
 * can absorb the entries beneath it. Without such a title, there is no header and the answer is 0: a
 * document that opens with prose or a list has none, so an attribute-shaped line anywhere in it is
 * body text. Requiring the title on line ONE was the earlier bug: a licence comment or a stray leading
 * newline turned the safety net off for exactly the documents that carry a full header.
 *
 * The walk mirrors Asciidoctor's `parse_header_metadata` (parser.rb), which is what decides whether a
 * line renders as configuration or as writing: attribute entries (comment lines discarded with them)
 * are consumed BEFORE the author line, again BETWEEN the author and revision lines, and again after —
 * and the author line itself is read UNCONDITIONALLY, whatever its shape, while the revision line is
 * taken only if it matches. So the header is
 * `title, entry*, [any one line], entry*, [revision], entry*`, and it ends at the first line that
 * sequence does not reach.
 *
 * Mirroring it (rather than requiring the byline to sit directly under the title, as the GRAMMAR does)
 * is what keeps the mask a working safety net: with `= T\n:a: 1\nJoao Leal\n:b: 2\n\nBody.` the
 * tokenizer declines the byline — an entry precedes it — so `Joao Leal` opens a paragraph that absorbs
 * `:b: 2`, no `AttributeEntry` node is emitted for it, and stopping the header at the declined byline
 * left that entry to be spell-checked as prose. Stopping at the first BLANK line is the other failure:
 * a header that ends at a body line (`= T\nAda Zyxwv\nv1.0\nBody line.\n:note: a real sentence`) would
 * mask the `:note:` paragraph continuation under it, hiding a genuine typo.
 *
 * @param text - The full document text.
 * @param entryRanges - The document's attribute-entry spans, ascending (each starts at a line start
 *   and covers any `\`-continuation lines), so the walk agrees with the mask that uses them.
 * @returns The exclusive end offset of the header region (0 when the document has no header).
 */
function documentHeaderEnd(text: string, entryRanges: ReadonlyArray<{ from: number; to: number }>): number {
  const entryEnds = new Map(entryRanges.map(({ from, to }) => [from, to]));
  const lineEndAt = (start: number): number => {
    const nextBreak = text.indexOf('\n', start);
    return nextBreak === -1 ? text.length : nextBreak;
  };
  const nextLineAt = (start: number): number => Math.min(lineEndAt(start) + 1, text.length);
  /** Advance over the run of attribute entries and comment lines Asciidoctor consumes at this point. */
  const skipEntriesAndComments = (start: number): number => {
    let position = start;
    while (position < text.length) {
      const entryEnd = entryEnds.get(position);
      if (entryEnd !== undefined) {
        position = Math.min(entryEnd, text.length); // an entry owns its `\`-continuation lines
        continue;
      }
      if (!text.startsWith('//', position)) return position;
      position = nextLineAt(position);
    }
    return position;
  };
  /** True at the end of the document or on a blank line, both of which close the header. */
  const isBlankAt = (position: number): boolean =>
    position >= text.length || text.slice(position, lineEndAt(position)).trim() === '';

  // Find the document title across the lines that may precede it. `==`+ is a section heading, not a
  // level-0 title, so require exactly one `=`; anything that is not blank, a comment, an entry or a
  // block-attribute line is body, and a body line before the title means the document has no header.
  // A block TITLE (`.Caption`) is body here for the same reason it is in the context tracker:
  // Asciidoctor abandons header parsing when one sits above the doctitle.
  let titleStart = 0;
  for (;;) {
    titleStart = skipEntriesAndComments(titleStart);
    if (titleStart >= text.length) return 0;
    const line = text.slice(titleStart, lineEndAt(titleStart));
    if (/^=[ \t]/.test(line)) break;
    // Blank and block-attribute lines are transparent above the title; anything else ends the search.
    if (line.trim() !== '' && !/^\[.*\][ \t]*$/.test(line)) return 0;
    titleStart = nextLineAt(titleStart);
  }
  const firstBreak = text.indexOf('\n', titleStart);
  if (firstBreak === -1) return text.length; // a title and nothing else

  let position = skipEntriesAndComments(firstBreak + 1);
  if (isBlankAt(position)) return position;
  position = skipEntriesAndComments(nextLineAt(position)); // the author line, whatever it says
  if (!isBlankAt(position) && isRevisionLineText(text.slice(position, lineEndAt(position)))) {
    position = skipEntriesAndComments(nextLineAt(position));
  }
  return position;
}

/** True for a letter or digit, which glues onto an adjacent placeholder as part of one word. */
function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

/** A character entity, `&name;` or `&#code;`: the character it renders reads in its place. */
const ENTITY_NODE = 'Entity';

/** The named entities prose uses beyond the accented letters {@link decodeEntity} composes. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', ensp: '\u2002', emsp: '\u2003',
  thinsp: '\u2009', shy: '\u00AD', copy: '\u00A9', reg: '\u00AE', trade: '\u2122', hellip: '\u2026',
  mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D',
  laquo: '\u00AB', raquo: '\u00BB', deg: '\u00B0', plusmn: '\u00B1', times: '\u00D7', divide: '\u00F7',
  middot: '\u00B7', bull: '\u2022', sect: '\u00A7', para: '\u00B6', euro: '\u20AC', pound: '\u00A3',
  yen: '\u00A5', cent: '\u00A2', aelig: '\u00E6', AElig: '\u00C6', oslash: '\u00F8', Oslash: '\u00D8',
  szlig: '\u00DF', eth: '\u00F0', ETH: '\u00D0', thorn: '\u00FE', THORN: '\u00DE', oelig: '\u0153',
  OElig: '\u0152', iexcl: '\u00A1', iquest: '\u00BF', rarr: '\u2192', larr: '\u2190',
};

/** The combining mark each accent name of an HTML letter entity (`&eacute;`, `&ccedil;`) stands for. */
const ENTITY_ACCENTS: Readonly<Record<string, string>> = {
  grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', uml: '\u0308', ring: '\u030A', cedil: '\u0327',
};

/**
 * The character an entity renders: a numeric one by its code, a named one from the common set, an
 * accented letter (`&eacute;`) composed from its letter and accent.
 *
 * @param entity - The entity's source, `&` and `;` included.
 * @returns The character, or `undefined` for one not known here.
 */
function decodeEntity(entity: string): string | undefined {
  const name = entity.slice(1, -1);
  const numeric = /^#(?:x([\da-f]+)|(\d+))$/iu.exec(name);
  if (numeric !== null) {
    const code = numeric[1] === undefined ? Number.parseInt(numeric[2], 10) : Number.parseInt(numeric[1], 16);
    return code > 0 && code <= 0x10_FF_FF ? String.fromCodePoint(code) : undefined;
  }
  if (Object.hasOwn(NAMED_ENTITIES, name)) return NAMED_ENTITIES[name];
  const accented = /^([a-z])([a-z]+)$/iu.exec(name);
  const accent = accented === null || !Object.hasOwn(ENTITY_ACCENTS, accented[2]) ? undefined : ENTITY_ACCENTS[accented[2]];
  if (accented === null || accent === undefined) return undefined;
  const letter = `${accented[1]}${accent}`.normalize('NFC');
  return letter.length === 1 ? letter : undefined;
}

/** True when a document character is horizontal/vertical whitespace. */
function isSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

/**
 * Extract prose-only segments from a parsed AsciiDoc document. Markup/code/macros are removed; each
 * contiguous prose block (separated by a skipped block or a blank line) becomes its own segment.
 *
 * @param tree - The document's syntax tree, or the node to extract from.
 * @param text - The full document text.
 * @param definedElsewhere - Lowercase attribute names the include tree defines; a built-in one among
 *   them no longer reads as its built-in value.
 * @returns The segments in document order.
 */
export function extractProseSegments(
  tree: Tree | SyntaxNode,
  text: string,
  definedElsewhere: ReadonlySet<string> = NO_NAMES,
): ProseSegment[] {
  const classification = classify(tree, text, definedElsewhere);
  const { footnotes } = classification;
  if (footnotes.length === 0) return segmentsBetween(text, classification, 0, text.length);
  // The sentence around a footnote reads on past it, and the footnote's text is read on its own.
  const around = new Uint8Array(classification.cls);
  for (const { from, to } of footnotes) around.fill(BOUNDARY, from, to);
  const segments = segmentsBetween(text, { ...classification, cls: around }, 0, text.length);
  const notes = footnotes.flatMap(({ textFrom, textTo }) => segmentsBetween(text, classification, textFrom, textTo));
  return [...segments, ...notes].toSorted((a, b) => a.map[0] - b.map[0]);
}

/** The segments of the text from `from` up to `to`. */
function segmentsBetween(text: string, classification: Classification, from: number, to: number): ProseSegment[] {
  const { cls, segmentStarts, placeholderEnds, blockPlaceholders, substitutions } = classification;

  // Materialise the visible prose + a per-char document-offset map. DROP chars vanish (so a role-span
  // body rejoins the prose around it); a BOUNDARY run collapses to a single space (a word separator
  // whose map points at the boundary start), so an inline skip never fuses two words.
  //
  // Consecutive horizontal spaces are collapsed to one. Without this, extraction MANUFACTURES runs of
  // spaces the author never typed — `In section <<install-guide>>.` becomes `In section  .` because the
  // skipped cross-reference contributes a separator space right after the real one, and `| a | b`
  // becomes `  a   b` once the cell marks are skipped. Harper then reports "there are 2 spaces where
  // there should be only one" against markup the author cannot fix. Newlines are never collapsed: the
  // segment splitter below relies on them to find blank lines (block boundaries).
  const chars: string[] = [];
  const map: number[] = [];
  // Indices into `chars` at which a segment must end (a forced segment start was crossed there), each
  // with whether the segment beginning there is a fragment.
  const forcedBreaks = new Map<number, boolean>();
  // Each placeholder noun's position in `chars`, ascending.
  const placeholderSpans: PlaceholderSpan[] = [];
  const forceBreak = (offset: number): void => {
    const fragment = segmentStarts.get(offset);
    if (fragment === undefined) return;
    forcedBreaks.set(chars.length, (forcedBreaks.get(chars.length) ?? false) || fragment);
  };
  /** True when the last word emitted is the article `an`. */
  const followsAn = (): boolean => {
    let end = chars.length;
    while (end > 0 && isSpace(chars[end - 1])) end--;
    let start = end;
    while (start > 0 && /\p{L}/u.test(chars[start - 1])) start--;
    return chars.slice(start, end).join('').toLowerCase() === 'an';
  };
  const lastIsHorizontalSpace = (): boolean => {
    const last = chars.at(-1);
    return last === ' ' || last === '\t';
  };
  /** True when nothing more is needed to separate words here — a newline already does it. */
  const lastSeparatesWords = (): boolean => {
    const last = chars.at(-1);
    return last === undefined || last === ' ' || last === '\t' || last === '\n' || last === '\r';
  };
  // True when the trailing space sits where markup was removed, so it is ours to clean up rather than
  // the author's spacing. A real `Hello .` typo keeps its space (and its lint); `See <<x>>.` does not.
  let trailingSpaceFollowsRemovedMarkup = false;
  for (let index = from; index < to; ) {
    forceBreak(index);
    const kind = cls[index];
    const placeholderEnd = kind === PLACEHOLDER_CLASS ? placeholderEnds.get(index) : undefined;
    const substitution = kind === SUBSTITUTE ? substitutions.get(index) : undefined;
    if (placeholderEnd !== undefined) {
      // Letters glued to the construct (`{tool}ctl`, `pre``fix```) belong to the same word, so the
      // placeholder takes them in: kept beside it, they fused with the noun into a misspelling.
      // Only text touching the construct counts: a display formula's placeholder begins and ends on
      // whitespace, so the words around it stay words.
      let wordFrom = index;
      const gluedBefore = !isSpace(text[index]);
      const fence = placeholderSpans.at(-1)?.end ?? 0; // never take letters from the previous noun
      while (gluedBefore && chars.length > fence && map.at(-1) === wordFrom - 1 && isWordChar(chars.at(-1)) &&
          !forcedBreaks.has(chars.length)) {
        chars.pop();
        wordFrom = map.pop() ?? wordFrom;
      }
      let wordTo = placeholderEnd;
      const gluedAfter = !isSpace(text[placeholderEnd - 1]);
      while (gluedAfter && wordTo < to && cls[wordTo] === KEEP && isWordChar(text[wordTo]) && !segmentStarts.has(wordTo)) wordTo++;
      if (isWordChar(chars.at(-1))) {
        chars.push(' ');
        map.push(wordFrom);
      }
      const word = followsAn() ? PLACEHOLDER_AFTER_AN : PLACEHOLDER;
      placeholderSpans.push({
        start: chars.length,
        end: chars.length + word.length,
        ...(blockPlaceholders.has(index) ? { block: true } : {}),
      });
      for (let offset = 0; offset < word.length; offset++) {
        chars.push(word[offset]);
        map.push(offset === word.length - 1 ? wordTo - 1 : Math.min(wordFrom + offset, wordTo - 1));
      }
      trailingSpaceFollowsRemovedMarkup = false;
      index = wordTo;
    } else if (substitution !== undefined) {
      const { end, text: value } = substitution;
      // Its last character maps to the closing brace, so an insertion after it lands after the reference;
      // it is protected like a placeholder, so no fix rewrites part of the reference.
      placeholderSpans.push({ start: chars.length, end: chars.length + value.length });
      for (let offset = 0; offset < value.length; offset++) {
        chars.push(value[offset]);
        map.push(offset === value.length - 1 ? end - 1 : Math.min(index + offset, end - 1));
      }
      trailingSpaceFollowsRemovedMarkup = false;
      index = end;
    } else if (kind === KEEP) {
      const char = text[index];
      const isHorizontalSpace = char === ' ' || char === '\t';
      // A real space is dropped only when it would merely extend an existing run of spaces.
      if (isHorizontalSpace && lastIsHorizontalSpace()) {
        index++;
        continue;
      }
      // Drop a space stranded before closing punctuation by the markup that used to sit between them.
      if (trailingSpaceFollowsRemovedMarkup && CLOSING_PUNCTUATION.has(char) && lastIsHorizontalSpace()) {
        chars.pop();
        map.pop();
      }
      chars.push(char);
      map.push(index);
      if (!isHorizontalSpace) trailingSpaceFollowsRemovedMarkup = false;
      index++;
    } else if (kind === DROP) {
      index++;
    } else {
      if (lastSeparatesWords()) {
        // Nothing separates to add (a space or newline already does, or we are at the start); just
        // remember that markup was removed here so a stranded space can be cleaned up below.
        trailingSpaceFollowsRemovedMarkup = true;
      } else {
        chars.push(' ');
        map.push(index);
        trailingSpaceFollowsRemovedMarkup = true;
      }
      index++;
      // A placeholder character that is not a construct's start (part of it was masked by a later
      // rule) is skipped like any boundary.
      while (index < to && (cls[index] === BOUNDARY ||
          (cls[index] === PLACEHOLDER_CLASS && !placeholderEnds.has(index)))) {
        forceBreak(index);
        index++;
      }
    }
  }

  // Split into block-level segments at blank lines (a run of whitespace containing ≥2 newlines), then
  // trim surrounding whitespace from each so a segment starts/ends on real prose. Whitespace-only runs
  // (e.g. a collapsed code block sitting alone between blank lines) yield no segment.
  const segments: ProseSegment[] = [];
  const n = chars.length;
  let index = 0;
  while (index < n) {
    // Skip whitespace between segments, noting whether a fragment's forced start lies in it.
    let fragment = forcedBreaks.get(index) ?? false;
    while (index < n && isSpace(chars[index])) {
      index++;
      fragment ||= forcedBreaks.get(index) ?? false;
    }
    if (index >= n) break;
    const start = index;
    let lastProse = index; // index of the last non-whitespace char seen in this segment
    let index_ = index;
    while (index_ < n) {
      if (index_ > start && forcedBreaks.has(index_)) break; // a list item, title or cell ends here
      if (chars[index_] === '\n') {
        // Peek across the whitespace run following this newline; ≥2 newlines ⇒ blank line ⇒ block break.
        let k = index_;
        let newlines = 0;
        while (k < n && isSpace(chars[k])) {
          if (chars[k] === '\n') newlines++;
          k++;
        }
        if (newlines >= 2) break; // segment ends at lastProse; resume scanning at k
        index_++;
      } else {
        if (!isSpace(chars[index_])) lastProse = index_;
        index_++;
      }
    }
    const placeholders = placeholderSpans
      .filter((span) => span.start >= start && span.end <= lastProse + 1)
      .map((span) => ({ ...span, start: span.start - start, end: span.end - start }));
    const segmentMap = map.slice(start, lastProse + 1);
    const hidden = hiddenMarkupIndices(segmentMap, text);
    segments.push({
      text: chars.slice(start, lastProse + 1).join(''),
      map: segmentMap,
      ...(fragment ? { fragment: true } : {}),
      ...(placeholders.length > 0 ? { placeholders } : {}),
      ...(hidden.length > 0 ? { hidden } : {}),
    });
    index = index_;
  }
  return segments;
}

/** The indices of a segment's map whose gap from the previous offset skips a non-space document character. */
function hiddenMarkupIndices(segmentMap: number[], text: string): number[] {
  const hidden: number[] = [];
  for (let index = 1; index < segmentMap.length; index++) {
    for (let offset = segmentMap[index - 1] + 1; offset < segmentMap[index]; offset++) {
      if (!isSpace(text[offset])) {
        hidden.push(index);
        break;
      }
    }
  }
  return hidden;
}

/** Map a lint span (offsets into a segment's `text`) to an absolute document range. */
export function spanToDocumentRange(
  segment: ProseSegment,
  spanStart: number,
  spanEnd: number,
): { from: number; to: number } {
  // A zero-width span (spanEnd === spanStart) marks an insertion point, not a range — Harper emits
  // these for boundary/insert-after lints. Mapping `to` via `map[spanEnd - 1] + 1` would land it at
  // `map[spanStart - 1] + 1`, *before* `from`, inverting the range and misplacing the fix. Collapse
  // it to a true zero-width range at the insertion point instead.
  if (spanEnd <= spanStart) {
    const at =
      spanStart < segment.map.length
        ? segment.map[spanStart]
        : (segment.map.at(-1) ?? 0) + 1; // insertion at the very end of the segment
    return { from: at, to: at };
  }
  return { from: segment.map[spanStart], to: segment.map[spanEnd - 1] + 1 };
}
