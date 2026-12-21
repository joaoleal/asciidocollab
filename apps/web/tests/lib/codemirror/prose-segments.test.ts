import fs from 'node:fs';
import path from 'node:path';
import { buildParser } from '@lezer/generator';
import type { Tree } from '@lezer/common';
import { extractProseSegments, spanToDocumentRange } from '@/lib/codemirror/prose-segments';
import { createTestBlockTokenizer, createTestBlockContext } from '../../helpers/asciidoc-test-tokenizer';

// Build the parser from the grammar source (as the spellcheck/fold tests do): the generated
// `asciidoc-parser.js` is ESM the node-project Jest transform does not compile. extractProseSegments
// is a pure function over (tree, text), so no live editor/DOM is needed — this runs in the node project.
const grammarPath = path.resolve(__dirname, '../../../src/lib/codemirror/asciidoc.grammar');
const grammarSource = fs.readFileSync(grammarPath, 'utf8');
const parser = buildParser(grammarSource, {
  externalTokenizer: (_name: string, terms: Record<string, number>) => createTestBlockTokenizer(terms),
  contextTracker: (terms: Record<string, number>) => createTestBlockContext(terms),
});

function parse(text: string): Tree {
  return parser.parse(text);
}

/** Concatenated visible text of every segment (segments joined by ' | ' for readability). */
function segmentTexts(text: string): string[] {
  return extractProseSegments(parse(text), text).map((s) => s.text);
}

describe('extractProseSegments', () => {
  test('extracts a single prose paragraph as one segment with a correct offset map', () => {
    const text = 'hello world\n';
    const segments = extractProseSegments(parse(text), text);
    expect(segments).toHaveLength(1);
    expect(segments[0].text).toBe('hello world');
    // map[i] points at the document char that text[i] came from.
    expect(segments[0].map).toHaveLength(segments[0].text.length);
    for (let index = 0; index < segments[0].text.length; index++) {
      expect(text[segments[0].map[index]]).toBe(segments[0].text[index]);
    }
  });

  test('splits two paragraphs separated by a blank line into two segments', () => {
    expect(segmentTexts('First paragraph here.\n\nSecond paragraph here.\n')).toEqual([
      'First paragraph here.',
      'Second paragraph here.',
    ]);
  });

  test('keeps a soft-wrapped (single-newline) paragraph as one segment', () => {
    expect(segmentTexts('First line\nsecond line\n')).toEqual(['First line\nsecond line']);
  });

  test('never yields prose from inside a verbatim listing block, and does not join the prose around it', () => {
    const text = 'Before code.\n\n----\nnotprose zzqx\n----\n\nAfter code.\n';
    const segments = segmentTexts(text);
    expect(segments).toEqual(['Before code.', 'After code.']);
    expect(segments.join(' ')).not.toContain('notprose');
    expect(segments.join(' ')).not.toContain('zzqx');
  });

  test('a document that is entirely a code block yields zero segments', () => {
    expect(segmentTexts('----\nonly code here\n----\n')).toEqual([]);
  });

  test('collapses an inline skip node to a separator without splitting the sentence', () => {
    // The bare URL (Link) is skipped; the surrounding prose stays ONE grammar segment so "Visit … now"
    // is linted together, but the URL text itself is never prose.
    const segments = segmentTexts('Visit https://exampledomain.test now\n');
    expect(segments).toHaveLength(1);
    expect(segments[0]).not.toContain('exampledomain');
    expect(segments[0]).toBe('Visit Code now');
  });

  test.each(['Note:see the docs [sic] for more', 'The ratio:one to two [1] holds', 'An image:x [alt] here'])(
    '%s holds no macro, for its target would hold a space', (text) => {
      expect(segmentTexts(`${text}\n`)).toEqual([text]);
    });

  test.each([
    ['See image:my pic.png[alt] now', 'See Code now'], ['See menu:My File[Save] now', 'See Code now'],
    ['See xref:my sec[the section] now', 'See the section now'],
  ])('%s names a target with a space in it', (text, visible) => {
    expect(segmentTexts(`${text}\n`)).toEqual([visible]);
  });

  test('the sentence punctuation after a bare URL stays prose', () => {
    expect(segmentTexts('Visit https://x.org/a. Then (https://x.org/b), done.\n')).toEqual(['Visit Code. Then (Code), done.']);
  });

  test('reconstructs a role-span body so a word split by markup rejoins as one prose word', () => {
    // `[.underline]##O##nce` renders as "Once"; the role name + `##` delimiters are markup.
    const segments = segmentTexts('[.underline]##O##nce upon a loop.\n');
    expect(segments).toHaveLength(1);
    expect(segments[0]).not.toContain('underline');
    expect(segments[0]).not.toContain('#');
    expect(segments[0]).toMatch(/^Once upon a loop\.$/);
  });

  test('excludes the document-header author/revision byline', () => {
    const text = '= Guided Tour\nThe Zyxwv Team <hello@zyxwv.test>\nv1.0, 2026-07-18\n\nOrdinary prose.\n';
    const segments = segmentTexts(text);
    expect(segments.join(' | ')).not.toContain('Zyxwv');
    expect(segments).toContain('Ordinary prose.');
  });

  test('excludes the byline even when something precedes the title', () => {
    // The byline is excluded by NODE (the tokenizer emits AuthorLine/RevisionLine in header position),
    // not by counting lines from the top. A positional rule missed this shape entirely — a licence
    // comment above the title, and the author's name and email address were spell-checked.
    const text = '// Copyright 2026 Zyxwv\n= Guided Tour\nThe Zyxwv Team <hello@zyxwv.test>\n:p: v\n\nOrdinary prose.\n';
    const segments = segmentTexts(text);
    expect(segments.join(' | ')).not.toContain('Zyxwv');
    expect(segments.join(' | ')).not.toContain('hello@zyxwv.test');
    expect(segments).toEqual(['Guided Tour', 'Ordinary prose.']);
  });

  test('a leading blank line does not expose the whole header to the checker', () => {
    // The checker-facing half of the tracker's leading-blank-line gap: with the header lost, the byline
    // and every entry it absorbed reached the spell/grammar checker as one prose segment.
    const text = '\n= Guided Tour\nThe Zyxwv Team <hello@zyxwv.test>\nv1.0\n:product-name: Zzqxbrand\n\nOrdinary prose.\n';
    const joined = segmentTexts(text).join(' | ');
    expect(joined).not.toContain('Zyxwv');
    expect(joined).not.toContain('Zzqxbrand');
    expect(segmentTexts(text)).toEqual(['Guided Tour', 'Ordinary prose.']);
  });

  test.each([
    ['a leading blank line', '\n'],
    ['several leading blank lines', '\n\n'],
    ['a leading whitespace-only line', ' \n'],
    ['a leading block-attribute line', '[#custom-id]\n'],
  ])('excludes the byline and its entries with %s above the title', (_label, lead) => {
    // Asciidoctor skips blank lines and collects block metadata BEFORE it looks for the doctitle, so
    // all of these still have a real header. A leading EMPTY line used to lose it outright — the
    // grammar's `nl` has no exported term id, so it reached the context tracker as an unknown term and
    // ended the header before it began. The byline was then spell-checked and `:toclevels: 3` reached
    // the grammar checker as prose.
    const text = `${lead}= Guided Tour\nThe Zyxwv Team <hello@zyxwv.test>\nv1.0, 2026-07-18\n:toclevels: 3\n\nOrdinary prose.\n`;
    const segments = segmentTexts(text);
    expect(segments.join(' | ')).not.toContain('Zyxwv');
    expect(segments.join(' | ')).not.toContain('toclevels');
    expect(segments).toEqual(['Guided Tour', 'Ordinary prose.']);
  });

  test('a leading blank line does not manufacture a header where there is none', () => {
    // The header rescue is keyed on reaching a level-0 title across only the lines that may precede
    // one; without such a title the answer must still be "no header", so body text stays checked.
    expect(segmentTexts('\nJane Doe writes here.\n:sub: teh value is wrong\n').join(' | '))
      .toContain('teh value is wrong');
  });

  test('the line under a title reached across leading lines is the byline, and the entries stay shielded', () => {
    // The header walk has to survive the same leading lines the tokenizer does, or the two disagree.
    // Asciidoctor reads any line under the title as the author line and never renders it as text.
    const text = '// Copyright 2026\n= T\nSome long prose that Asciidoctor reads as the author.\n:a: Zzqxbrand\n\nBody.\n';
    expect(segmentTexts(text)).toEqual(['T', 'Body.']);
  });

  test('a sentence directly under the title is the byline, not a checked paragraph', () => {
    // Asciidoctor takes it as the author line (split into names) and renders none of it.
    const text = '= T\nThis introductory sentence has a typoo in it.\n\nBody.\n';
    expect(segmentTexts(text)).toEqual(['T', 'Body.']);
  });

  test('a sentence under the title after a blank line IS checked', () => {
    // The blank line ends the header, so the sentence is the first paragraph.
    const text = '= T\n\nThis introductory sentence has a typoo in it.\n';
    expect(segmentTexts(text).join(' | ')).toContain('typoo');
  });

  describe('attribute entries are configuration, never prose', () => {
    // Regression: a document header's entries reached the checker as prose and were spell-checked, so
    // `toclevels`, `sectnums`, `sectnumlevels` and the brand word `AsciidoCollab` were all underlined.
    // The AttributeEntry NODE was already skipped, but the block tokenizer emits it only where the line
    // OPENS a block — after the author byline the header is one paragraph, and a paragraph absorbs every
    // following line, so the entries parsed as ParagraphContinuation. They are excluded by position now.
    const HEADER = [
      '= Showcase Document',
      'Ada Zyxwv',
      'v1.0, 2026-07-26',
      ':toc: left',
      ':toclevels: 3',
      ':icons: font',
      ':experimental:',
      ':sectnums:',
      ':sectnumlevels: 3',
      ':stem:',
      ':product-name: AsciidoCollab',
      ':showcase-version: 1.0',
      '',
      'Ordinary prose.',
      '',
    ].join('\n');

    test('no entry of a full document header survives as prose, only its title', () => {
      expect(segmentTexts(HEADER)).toEqual(['Showcase Document', 'Ordinary prose.']);
    });

    test.each([
      ['toc'], ['toclevels'], ['icons'], ['experimental'], ['sectnums'], ['sectnumlevels'],
      ['stem'], ['product-name'], ['AsciidoCollab'], ['showcase-version'],
    ])('"%s" never appears as prose', (token) => {
      expect(segmentTexts(HEADER).join(' | ')).not.toContain(token);
    });

    test('excludes an unset entry in either form', () => {
      expect(segmentTexts('Prose above.\n\n:sectnums!:\n:!zzqxunset:\n\nProse below.\n')).toEqual([
        'Prose above.',
        'Prose below.',
      ]);
    });

    test('excludes every line of a `\\`-wrapped value, not just the first', () => {
      const text = 'Prose above.\n\n:zzqxattr: firstpart \\\nzzqxcontinued\n\nProse below.\n';
      const joined = segmentTexts(text).join(' | ');
      expect(joined).not.toContain('zzqxattr');
      expect(joined).not.toContain('zzqxcontinued'); // the continuation line is value text too
      expect(segmentTexts(text)).toEqual(['Prose above.', 'Prose below.']);
    });

    test('an attribute-looking line inside a listing block is verbatim, not an entry', () => {
      // It must not be checked either way, but for the VERBATIM reason: the shared engine excludes
      // entries inside verbatim/comment blocks, so the masking never reaches into a code sample that
      // happens to document AsciiDoc syntax. (Prose AFTER such a block is separately lost to a
      // pre-existing tokenizer limitation — a block construct inside a listing body breaks the block —
      // so this case asserts only that the sample text never surfaces.)
      expect(segmentTexts('Prose above.\n\n----\n:zzqxsample: zzqxvalue\n----\n').join(' | '))
        .not.toContain('zzqx');
    });

    test('an INDENTED attribute-looking line is not treated as an entry', () => {
      // AsciiDoc has no indented attribute-entry form (the shared `ATTR_ENTRY_LINE_RE` is anchored at
      // column 0), so this line is not masked as one — masking it here would mean applying a rule the
      // preview and attribute-resolution layers do not. Inside a paragraph the line is prose; alone at a
      // block start, an indented line is a literal paragraph, which is not prose either.
      expect(segmentTexts('Configured by\n  :product-name: AsciidoCollab\n')).toEqual(['Configured by\n :product-name: AsciidoCollab']);
    });

    test('a body line that merely contains a colon is still checked', () => {
      expect(segmentTexts('Note: this line has a colon but is ordinary prose.\n')).toEqual([
        'Note: this line has a colon but is ordinary prose.',
      ]);
    });
  });

  test('degenerate inputs (empty / whitespace-only) yield zero segments', () => {
    expect(segmentTexts('')).toEqual([]);
    expect(segmentTexts('   \n\n  \t\n')).toEqual([]);
  });

  // One case per non-prose category: the excluded token's identifier text must never surface as prose,
  // while any real prose in the same document still does (proving exclusion is scoped, not total).
  describe.each([
    ['verbatim listing block', '----\nzzqxblock\n----\n', 'zzqxblock'],
    ['inline monospace', 'Prose `zzqxmono` here.\n', 'zzqxmono'],
    ['attribute entry', ':zzqxattr: value\n\nProse.\n', 'zzqxattr'],
    ['attribute reference', 'Welcome to {zzqxref} today.\n', 'zzqxref'],
    ['inline set', 'Prose with {set:zzqxset:zzqxval} inside.\n', 'zzqxset'],
    ['bare URL link', 'Visit https://zzqxlink.test now\n', 'zzqxlink'],
    ['html entity', 'Tom &zzqxent; here\n', 'zzqxent'],
    ['block image macro', 'image::zzqximg.png[alt]\n\nProse.\n', 'zzqximg'],
    ['comment line', '// zzqxcomment note\n\nProse.\n', 'zzqxcomment'],
    ['table cols spec line', '[cols="2,1",options="zzqxhdr"]\n|===\n| A | B\n|===\n', 'zzqxhdr'],
    ['a literal column of csv data', '[cols="1,l"]\n,===\nother,zzqxcsv\n,===\n', 'zzqxcsv'],
    ['a monospace column of dsv data', '[cols="m,1"]\n:===\nzzqxdsv:other\n:===\n', 'zzqxdsv'],
    ['diagram declaration', '[graphviz, zzqxdiag, svg]\n----\ndigraph {}\n----\n', 'zzqxdiag'],
    ['single-character cross-reference', 'See <<x>> zzqxafter.\n', '>>'],
  ])('excludes %s', (_label, snippet, forbidden) => {
    test(`"${forbidden}" never appears as prose`, () => {
      expect(segmentTexts(snippet).join(' | ')).not.toContain(forbidden);
    });
  });

  // A delimited block's body is modelled as flat raw lines, so a listing NESTED inside a block whose
  // body IS prose (example / sidebar / quote / open / admonition) produces no node of its own. Without
  // a positional verbatim scan its code was checked as the outer block's prose.
  describe('verbatim content nested inside a prose-bodied block', () => {
    const NESTED = '====\nintro\n----\nzzqxnested teh notaword\n----\n====\n\nProse below.\n';

    test('the nested listing body never reaches the checker', () => {
      expect(segmentTexts(NESTED).join(' | ')).not.toContain('zzqxnested');
    });

    test('the surrounding prose still does', () => {
      expect(segmentTexts(NESTED)).toEqual(['intro', 'Prose below.']);
    });

    test.each([
      ['sidebar', '****'],
      ['quote', '____'],
      ['open', '--'],
    ])('a listing nested in a %s block is excluded too', (_label, fence) => {
      const text = `${fence}\nintro\n....\nzzqxnested\n....\n${fence}\n\nProse below.\n`;
      expect(segmentTexts(text).join(' | ')).not.toContain('zzqxnested');
    });

    test('a top-level listing is still excluded (unchanged)', () => {
      expect(segmentTexts('----\nzzqxtop\n----\n\nProse.\n').join(' | ')).not.toContain('zzqxtop');
    });
  });

  // An attribute entry is only an entry at a BLOCK BOUNDARY. The positional mask that rescues a
  // document header (where a declined byline reopens paragraph absorption) must not reach into the
  // body, where an attribute-shaped line inside a paragraph is ordinary prose the author can fix.
  describe('attribute-shaped lines in the body stay prose', () => {
    test('a `:name:` line inside a paragraph is still checked', () => {
      const text = 'Some prose here.\n:note: the ratio was mesured wrong\nMore prose.\n';
      expect(segmentTexts(text).join(' | ')).toContain('mesured');
    });

    test('a document with no header does not get header treatment', () => {
      // No level-0 title ⇒ no document header ⇒ nothing to rescue positionally.
      const text = 'Opening prose.\n:sub: teh value is wrong\n';
      expect(segmentTexts(text).join(' | ')).toContain('teh value is wrong');
    });

    test('the header below its title is still excluded', () => {
      const text = '= T\nAda Zyxwv\nv1.0, 2026-07-26\n:product-name: Zzqxbrand\n\nReal prose.\n';
      expect(segmentTexts(text).join(' | ')).not.toContain('Zzqxbrand');
      expect(segmentTexts(text)).toEqual(['T', 'Real prose.']);
    });

    test('an entry at a body block boundary is excluded by its node, not by position', () => {
      const text = '= T\n\nProse.\n\n:zzqxbody: value\n\nMore prose.\n';
      expect(segmentTexts(text).join(' | ')).not.toContain('zzqxbody');
    });

    test('the header ends at the first BODY line, not at the first blank line', () => {
      // Asciidoctor's header is `title, entry*, author, entry*, [revision], entry*`, so `Body line.`
      // ends it — the `:note:` under it is paragraph continuation, ordinary prose. Running the mask on
      // to the first blank line swallowed that line and hid the typo, the very failure restricting the
      // mask to the header is meant to prevent.
      const text = '= T\nAda Zyxwv\nv1.0\nBody line.\n:note: the ratio was mesured wrong\n\nEnd.\n';
      const joined = segmentTexts(text).join(' | ');
      expect(joined).toContain('mesured');
      expect(joined).not.toContain('v1.0'); // the byline above it is still metadata
    });

    test('a byline followed by entries still shields every entry under it', () => {
      // The other direction: here the header really does run to the blank line, and the entries the
      // byline's paragraph absorbs must stay masked.
      const text = '= T\nAda Zyxwv\n:product-name: Zzqxbrand\n:toclevels: 3\n\nReal prose.\n';
      expect(segmentTexts(text)).toEqual(['T', 'Real prose.']);
    });

    test('a comment line inside the header does not end it', () => {
      const text = '= T\nAda Zyxwv\n// a note\n:product-name: Zzqxbrand\n\nReal prose.\n';
      expect(segmentTexts(text)).toEqual(['T', 'Real prose.']);
    });

    test('entries ABOVE the byline do not end the header, so the ones below stay masked', () => {
      // Asciidoctor consumes entries before reading the author line, and the tokenizer now agrees, so
      // this byline IS an AuthorLine and the entries below it are real `AttributeEntry` nodes. The
      // positional net still has to agree with that: ending the header at the byline is what once let
      // `:b:`/`:product-name:` reach the checker as prose, back when the byline was declined here.
      const text = '= T\n:a: 1\nAda Zyxwv\n:b: 2\n:product-name: Zzqxbrand\n\nBody.\n';
      const joined = segmentTexts(text).join(' | ');
      expect(joined).not.toContain('Zzqxbrand');
      expect(joined).not.toContain(':b: 2');
      expect(segmentTexts(text)).toContain('Body.');
    });

    test('a five-word line under the title is the byline, and the entries under it stay shielded', () => {
      // Asciidoctor reads any line under the title as the author line, whatever its word count.
      const text = '= T\nJane Q Public Doe Smith\n:toclevels: 3\n:product-name: Zzqxbrand\n\nBody.\n';
      expect(segmentTexts(text)).toEqual(['T', 'Body.']);
    });
  });

  describe('table markup', () => {
    const TABLE = '[cols="2,1",options="header"]\n|===\n| Name | Notes\n| a | b\n|===\n';

    test('keeps cell content but excludes the cols spec, fences, and every cell separator', () => {
      const joined = segmentTexts(TABLE).join(' ');
      // Cell prose is still checked…
      expect(joined).toContain('Name');
      expect(joined).toContain('Notes');
      // …but none of the surrounding markup is. The grammar tokenizes only the ROW-LEADING pipe, so a
      // mid-row separator would otherwise leak into the prose handed to the checker.
      expect(joined).not.toContain('cols=');
      expect(joined).not.toContain('|===');
      expect(joined).not.toContain('|');
    });

    test('an anchored, titled table keeps its anchor and cols line out and its title apart', () => {
      const text = '[[settings-table]]\n.Common settings\n[cols="3,1,4",options="header"]\n|===\n|Name |Meaning\n|===\n';
      const segments = segmentTexts(text);
      const joined = segments.join(' | ');
      expect(joined).not.toContain('settings-table');
      expect(joined).not.toContain('cols');
      expect(joined).not.toContain('.Common');
      // The title is a heading of its own, not the start of the table's first sentence.
      expect(segments).toContain('Common settings');
    });

    test('a code span opening a cell is skipped like any other code span', () => {
      const joined = segmentTexts('|===\n|`journal.retention_days` |How long segments are kept.\n|===\n').join(' | ');
      expect(joined).not.toContain('`');
      expect(joined).not.toContain('retention_days');
      expect(joined).toContain('How long segments are kept.');
    });
  });

  describe('block markup never reaches the checker', () => {
    test.each([
      ['page break', 'Before.\n\n<<<\n\nAfter.\n', ['Before.', 'After.']],
      ['thematic break', "Before.\n\n'''\n\nAfter.\n", ['Before.', 'After.']],
      ['example fences', '====\nInside example.\n====\n', ['Inside example.']],
      ['sidebar fences', '****\nInside sidebar.\n****\n', ['Inside sidebar.']],
      ['quote fences', '____\nInside quote.\n____\n', ['Inside quote.']],
      ['open-block fences', '--\nInside open.\n--\n', ['Inside open.']],
      ['admonition block label', '[NOTE]\n====\nInside note.\n====\n', ['Inside note.']],
      ['admonition paragraph prefix', 'NOTE: inline admonition text.\n', ['inline admonition text.']],
      ['unordered list markers', '* item one\n* item two\n', ['item one', 'item two']],
      ['ordered list markers', '. first\n. second\n', ['first', 'second']],
      ['checklist markers', '* [x] done thing\n* [ ] todo thing\n', ['done thing', 'todo thing']],
    ])('strips %s but keeps the prose', (_label, snippet, expected) => {
      expect(segmentTexts(snippet)).toEqual(expected);
    });
  });

  // A code span, an attribute value, a cross-reference or a formula stands for a word of the sentence.
  // Deleted, it left `reads its settings.` — a sentence with no subject that the grammar checker
  // flagged. A neutral noun keeps the sentence whole, and every character of it maps back into the
  // construct, so a lint that touches the placeholder underlines the construct itself.
  describe('an inline construct that stands for a word is replaced by a neutral noun', () => {
    test.each([
      ['a code span', '`tidewaterd` reads its settings.\n', 'Code reads its settings.'],
      ['an attribute reference', '{product} moves event data.\n', 'Code moves event data.'],
      ['a cross-reference', '<<vasquez2020>> describes a method.\n', 'Code describes a method.'],
      ['an inline formula', 'where stem:[\\lambda] is the rate.\n', 'where Code is the rate.'],
      ['a passthrough', 'The +{date}+ value is kept.\n', 'The Code value is kept.'],
      ['a keyboard macro', 'Press kbd:[Ctrl+C] to stop.\n', 'Press Code to stop.'],
      ['a link without a label', 'Read link:https://zzqx.test[] first.\n', 'Read Code first.'],
      ['an image', 'Read image:zzqx.png[A zzqx chart] first.\n', 'Read Code first.'],
    ])('%s', (_label, text, expected) => {
      expect(segmentTexts(text)).toEqual([expected]);
    });

    // A link or cross-reference label is what the reader sees in the sentence, so it is checked as prose.
    test.each([
      ['a link macro', 'Read link:https://zzqx.test[the guide] first.\n'],
      ['a URL', 'Read https://zzqx.test[the guide] first.\n'],
      ['a cross-reference', 'Read <<setup,the guide>> first.\n'],
      ['an xref macro', 'Read xref:setup[the guide] first.\n'],
      ['a link opening a new window', 'Read link:https://zzqx.test[the guide^] first.\n'],
      ['a link with attributes', 'Read link:https://zzqx.test[the guide,window=_blank] first.\n'],
      ['a link with a quoted label', 'Read link:https://zzqx.test["the guide",role=external] first.\n'],
    ])('the label of %s stays prose', (_label, text) => {
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Read the guide first.');
      const at = segment.text.indexOf('guide');
      expect(text.slice(segment.map[at], segment.map[at + 4] + 1)).toBe('guide');
    });

    test('the placeholder agrees with the article the author wrote', () => {
      expect(segmentTexts('Start an `ingest` worker and a `sink` worker.\n')).toEqual([
        'Start an Item worker and a Code worker.',
      ]);
    });

    test('a lint on the placeholder covers the whole construct', () => {
      const text = 'Run `a` and `tidewaterd` now.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Run Code and Code now.');
      expect(segment.map).toHaveLength(segment.text.length);
      for (let index = 1; index < segment.map.length; index++) {
        expect(segment.map[index]).toBeGreaterThanOrEqual(segment.map[index - 1]);
      }
      const first = segment.text.indexOf('Code');
      expect(spanToDocumentRange(segment, first, first + 4)).toEqual({ from: 4, to: 7 });
      const second = segment.text.lastIndexOf('Code');
      expect(spanToDocumentRange(segment, second, second + 4)).toEqual({
        from: text.indexOf('`tidewaterd`'),
        to: text.indexOf('`tidewaterd`') + '`tidewaterd`'.length,
      });
    });

    test('letters glued to the construct become part of the placeholder', () => {
      const text = 'Run {tool}ctl now, then pre``fix`` and v{major}.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Run Code now, then Code and Code.');
      const first = segment.text.indexOf('Code');
      expect(spanToDocumentRange(segment, first, first + 4)).toEqual({
        from: text.indexOf('{tool}'),
        to: text.indexOf('{tool}ctl') + '{tool}ctl'.length,
      });
      const second = segment.text.indexOf('Code', first + 4);
      expect(spanToDocumentRange(segment, second, second + 4)).toEqual({
        from: text.indexOf('pre``'),
        to: text.indexOf('``fix``') + '``fix``'.length,
      });
    });

    test('each segment records where its placeholders sit in its text', () => {
      const text = 'Intro.\n\nRun `a` and {tool}ctl now.\n';
      const [first, second] = extractProseSegments(parse(text), text);
      expect(first.placeholders).toBeUndefined();
      expect(second.text).toBe('Run Code and Code now.');
      expect(second.placeholders).toEqual([{ start: 4, end: 8 }, { start: 13, end: 17 }]);
    });

    test.each([
      ['two attribute references', 'Run {a}{b} now.\n'],
      ['a code span and a cross-reference', 'Run `ab`<<ref>> now.\n'],
      ['a code span and an attribute reference', 'Run `x`{abc} now.\n'],
    ])('%s side by side are two whole placeholders', (_label, text) => {
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Run Code Code now.');
      expect(segment.placeholders).toEqual([{ start: 4, end: 8 }, { start: 9, end: 13 }]);
    });

    test('the space inserted before a placeholder maps onto the construct, like the noun', () => {
      const text = '_word_{attr} rest.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('word Code rest.');
      expect(segment.map[4]).toBe(text.indexOf('{'));
      expect(segment.map[5]).toBe(text.indexOf('{'));
    });

    test('a display formula inside a sentence is a placeholder marked as a block', () => {
      const text = 'Clearing takes\n\n[stem]\n++++\nt = Q\n++++\n\nseconds.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.placeholders).toEqual([{ start: 15, end: 19, block: true }]);
    });

    // Asciidoctor's built-in character attributes render as the character, so they read as it.
    test.each([
      ['a non-breaking space', 'The rod weighs 5{nbsp}kg and Mr.{nbsp}Smith agrees.\n', 'The rod weighs 5 kg and Mr. Smith agrees.'],
      ['an empty value', 'It is a C{empty}ase of {blank}taste.\n', 'It is a Case of taste.'],
      ['an apostrophe', "Don{apos}t stop.\n", "Don't stop."],
      ['a word value', 'Use {cpp} daily.\n', 'Use C++ daily.'],
    ])('%s reads as the character it renders', (_label, text, expected) => {
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe(expected);
      expect(segment.map).toHaveLength(segment.text.length);
    });

    // A fix must never rewrite part of the reference: the character stands for the whole construct.
    test('a built-in character is protected like a placeholder, and ends on its closing brace', () => {
      const text = 'Tom {amp} Jerry.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Tom & Jerry.');
      expect(segment.placeholders).toEqual([{ start: 4, end: 5 }]);
      expect(spanToDocumentRange(segment, 4, 5).to).toBe(text.indexOf('}') + 1);
    });

    test('a built-in the document redefines is a placeholder, not the built-in character', () => {
      expect(segmentTexts(':cpp: Cpp\n\nUse {cpp} daily.\n')).toEqual(['Use Code daily.']);
    });

    test('an invisible index term leaves no placeholder', () => {
      expect(segmentTexts('The journal indexterm:[journal] keeps events.\n')).toEqual(['The journal keeps events.']);
    });
  });

  // A display formula is often part of a sentence: `…which takes` / formula / `seconds.` The text after
  // it then starts in lowercase, and checked on its own it was flagged for capitalisation.
  describe('a display formula inside a sentence', () => {
    test('joins the text around it when the text after it continues the sentence', () => {
      const text = 'Clearing the backlog takes\n\n[latexmath]\n++++\nt = \\frac{Q}{C}\n++++\n\nseconds.\nNothing is lost.\n';
      const [segment, ...rest] = extractProseSegments(parse(text), text);
      expect(rest).toEqual([]);
      expect(segment.text).toBe('Clearing the backlog takes Code\nseconds.\nNothing is lost.');
      const at = segment.text.indexOf('Code');
      const { from, to } = spanToDocumentRange(segment, at, at + 4);
      expect(text.slice(from, to)).toContain(String.raw`\frac{Q}{C}`);
    });

    test.each([
      ['a heading', '== Results\n\n[stem]\n++++\nE = mc^2\n++++\n\nwhere E is energy.\n', ['Results', 'where E is energy.']],
      ['a finished sentence', 'It holds.\n\n[stem]\n++++\nE = mc^2\n++++\n\nwhere E is energy.\n', ['It holds.', 'where E is energy.']],
      ['a list item', '* the rate\n\n[stem]\n++++\nE = mc^2\n++++\n\nwhere E is energy.\n', ['the rate', 'where E is energy.']],
      ['a block title', '.Energy\n[stem]\n++++\nE = mc^2\n++++\n\nwhere E is energy.\n', ['Energy', 'where E is energy.']],
    ])('stands apart after %s', (_label, text, expected) => {
      expect(segmentTexts(text)).toEqual(expected);
    });

    test('stands apart when the text after it starts a new sentence', () => {
      const text = 'The capacity is:\n\n[stem]\n++++\nC = W/T\n++++\n\nThe workload uses part of it.\n';
      expect(segmentTexts(text)).toEqual(['The capacity is:', 'The workload uses part of it.']);
    });
  });

  test('a footnote glued to a full stop reads apart from its sentence', () => {
    expect(segmentTexts('It costs disk space.footnote:[The zzqx metric reports it.]\n')).toEqual([
      'It costs disk space.', 'The zzqx metric reports it.',
    ]);
  });

  describe('a fragment may start in lowercase', () => {
    test('list items, table cells and definitions are fragments; paragraphs and titles are not', () => {
      const text = 'A paragraph.\n\n* an item\n\nTerm:: a definition\n\n.A title\n|===\n|a cell\n|===\n';
      const fragments = extractProseSegments(parse(text), text).map((segment) => [segment.text, segment.fragment === true]);
      expect(fragments).toEqual([
        ['A paragraph.', false],
        ['an item', true],
        ['Term', true],
        ['a definition', true],
        ['A title', false],
        ['a cell', true],
      ]);
    });
  });

  describe('inline formatting marks are markup, the text inside is prose', () => {
    test.each([
      ['bold and italic', 'A *bold* word and an _italic_ one.\n', 'A bold word and an italic one.'],
      ['unconstrained marks inside a word', 'A **str**ong and __we__ak mark.\n', 'A strong and weak mark.'],
      ['subscript and superscript', 'Water is H~2~O and E is mc^2^.\n', 'Water is H2O and E is mc2.'],
      ['a highlight', 'A #marked# word.\n', 'A marked word.'],
      ['an unconstrained highlight', 'A ##marked## word.\n', 'A marked word.'],
      ['an unconstrained highlight inside a word', 'In a word##s## here.\n', 'In a words here.'],
    ])('%s', (_label, text, expected) => {
      expect(segmentTexts(text)).toEqual([expected]);
    });
  });

  test('the paragraph after a table is not a fragment', () => {
    const text = '|===\n|a |b\n|===\n\nthe results were good.\n';
    const segments = extractProseSegments(parse(text), text);
    expect(segments.at(-1)).toEqual(expect.objectContaining({ text: 'the results were good.' }));
    expect(segments.at(-1)?.fragment).toBeUndefined();
  });

  describe('units of prose that are not paragraphs', () => {
    test('a heading is its own segment, without its marker', () => {
      expect(segmentTexts('== Results\nThe rate rose.\n')).toEqual(['Results', 'The rate rose.']);
    });

    test('each list item is its own segment, so a list of fragments is not one long sentence', () => {
      const text = 'The gateway:\n\n. checks the token;\n. parses the body\nas JSON;\n. answers the producer.\n';
      expect(segmentTexts(text)).toEqual([
        'The gateway:', 'checks the token;', 'parses the body\nas JSON;', 'answers the producer.',
      ]);
    });

    test('each description entry is its own segment, its term apart and without the separator', () => {
      expect(segmentTexts('Broker:: stores events\nWorker:: reads them\n')).toEqual([
        'Broker', 'stores events', 'Worker', 'reads them',
      ]);
      expect(segmentTexts('Broker;;\nstores events\n')).toEqual(['Broker', 'stores events']);
    });

    test('each table cell is its own segment', () => {
      expect(segmentTexts('|===\n|Name |Meaning of it\n|other |more text\n|===\n')).toEqual([
        'Name', 'Meaning of it', 'other', 'more text',
      ]);
    });

    test('a block title loses its dot and stands apart from the block under it', () => {
      expect(segmentTexts('.Startup order\nThe broker starts first.\n')).toEqual([
        'Startup order', 'The broker starts first.',
      ]);
    });
  });

  describe('inline markup on a paragraph or list item continuation line', () => {
    test.each([
      ['a cross-reference', 'First line.\nSee <<haldane2019>> here.\n', 'haldane2019'],
      ['an inline stem expression', 'First line.\nSecond stem:[W \\cdot T] here.\n', 'cdot'],
      ['a footnote id', 'First line.\nSecond footnote:zzqx[A note.] here.\n', 'zzqx'],
      ['an inline macro', 'First line.\nSee link:https://zzqx.test[] here.\n', 'zzqx'],
      ['a bare URL', 'First line.\nSee https://zzqx.test/a here.\n', 'zzqx'],
      ['a passthrough', 'First line.\nSee +{zzqx}+ here.\n', 'zzqx'],
      ['an attribute reference', 'First line.\nSee {zzqx} here.\n', 'zzqx'],
      ['an inline anchor', 'First line.\nSee [[zzqx-id]]here.\n', 'zzqx'],
      ['a list item continuation xref', '* First item\nsee <<zzqx2019>> here.\n', 'zzqx2019'],
      ['a description continuation stem', 'Term:: first\nsee stem:[\\zzqx] here.\n', 'zzqx'],
    ])('%s on line two never reaches the checker', (_label, snippet, hidden) => {
      const joined = segmentTexts(snippet).join(' | ');
      expect(joined).not.toContain(hidden);
      expect(joined).toContain('here.');
    });

    test('a bibliography item with an emphasised second line keeps the next anchor out of the prose', () => {
      const text = [
        '* [[[okafor2021,1]]] Chidinma Okafor.',
        '_Backpressure in Pipelines_.',
        'Technical report, 2021.',
        '* [[[haldane2019,2]]] Rosalind Haldane.',
        '',
      ].join('\n');
      const joined = segmentTexts(text).join(' | ');
      expect(joined).not.toContain('haldane2019');
      expect(joined).not.toContain('[[[');
      expect(joined).not.toContain('*');
      expect(joined).toContain('Rosalind Haldane.');
    });
  });

  describe('no manufactured spacing (skipped markup must not invent lints)', () => {
    test('an inline skip does not leave a run of spaces behind', () => {
      // `In section <<install-guide>>.` used to extract as `In section  .` — the author's space plus
      // the separator space standing in for the cross-reference — which the checker reported as
      // "there are 2 spaces where there should be only one" against markup the author cannot fix.
      const text = 'See the note footnote:[A remark.].\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).not.toMatch(/ {2}/);
      expect(segment.text).toBe('See the note.');
    });

    test('a mid-sentence skip still separates the words around it', () => {
      const text = 'See [[install-guide]] for details.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('See for details.');
      expect(segment.text).not.toMatch(/ {2}/);
    });

    test('a skip never fuses the words on either side of it', () => {
      const text = 'Prose footnote:[zzqx]here.\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Prose here.');
    });

    test("does NOT silence the author's own spacing mistake", () => {
      // Only spacing left behind by REMOVED MARKUP is cleaned up. A genuine stray space before a
      // period is real prose the checker should still flag, so it must survive extraction.
      const text = 'Hello .\n';
      const [segment] = extractProseSegments(parse(text), text);
      expect(segment.text).toBe('Hello .');
    });
  });
});

describe('the prose of a table', () => {
  test('skips literal and monospace cells and reads every other cell on its own', () => {
    const text = '[cols="1,l,m,1"]\n|===\n|First cell |teh literal |teh code |Last cell\n|===\n';
    expect(segmentTexts(text)).toEqual(['First cell', 'Last cell']);
  });

  test('reads an escaped separator as cell text, not a new cell', () => {
    const text = '|===\n|this \\| that\n|===\n';
    expect(segmentTexts(text)).toEqual(['this | that']);
  });
});

describe('the prose of a compound block', () => {
  test.each([
    ['an example block', '====\nThe *bold* `make` teh cat.\n====\n'],
    ['a sidebar', '****\nThe *bold* `make` teh cat.\n****\n'],
    ['a quote block', '____\nThe *bold* `make` teh cat.\n____\n'],
    ['an open block', '--\nThe *bold* `make` teh cat.\n--\n'],
    ['an admonition block', '[NOTE]\n====\nThe *bold* `make` teh cat.\n====\n'],
  ])('in %s reads without its markup', (_label, text) => {
    expect(segmentTexts(text)).toEqual(['The bold Code teh cat.']);
  });

  test('in a list inside a sidebar is one fragment per item', () => {
    const text = '****\n* administering servers;\n* patience.\n****\n';
    const segments = extractProseSegments(parse(text), text);
    expect(segments.map((segment) => [segment.text, segment.fragment === true])).toEqual([
      ['administering servers;', true],
      ['patience.', true],
    ]);
  });
});

describe('a built-in character attribute', () => {
  test('reads as its built-in value', () => {
    const text = 'We use {cpp} daily.\n';
    expect(extractProseSegments(parse(text), text)[0].text).toBe('We use C++ daily.');
  });

  test('stands as a placeholder when an included file redefines it', () => {
    const text = 'We use {cpp} daily.\n';
    const [segment] = extractProseSegments(parse(text), text, new Set(['cpp']));
    expect(segment.text).toBe('We use Code daily.');
  });
});

describe('the markup a segment hides', () => {
  test('is marked where removed markup sits between two characters', () => {
    const text = '*The* the cat.\n';
    const [segment] = extractProseSegments(parse(text), text);
    expect(segment.text).toBe('The the cat.');
    expect(segment.hidden).toEqual([3]);
  });

  test('is marked where a skipped construct was removed', () => {
    const text = 'Prose footnote:[zzqx]here.\n';
    const [segment] = extractProseSegments(parse(text), text);
    expect(segment.text).toBe('Prose here.');
    expect(segment.hidden).toEqual([6]);
  });

  test('is not marked where only collapsed spacing was skipped', () => {
    const text = 'We saw the  the result.\n';
    const [segment] = extractProseSegments(parse(text), text);
    expect(segment.text).toBe('We saw the the result.');
    expect(segment.hidden).toBeUndefined();
  });
});

describe('spanToDocumentRange', () => {
  test('maps a lint span in segment coords to an absolute document range', () => {
    const text = 'hello world\n';
    const [segment] = extractProseSegments(parse(text), text);
    // The span covering "world" (segment offsets 6..11) → document offsets 6..11.
    expect(spanToDocumentRange(segment, 6, 11)).toEqual({ from: 6, to: 11 });
    expect(text.slice(6, 11)).toBe('world');
  });

  test('lands on the intended characters in the SECOND segment of a multi-segment document', () => {
    const text = 'Before code.\n\n----\ncode\n----\n\nThe wolrd here.\n';
    const segments = extractProseSegments(parse(text), text);
    const second = segments.at(-1);
    if (!second) throw new Error('expected a second prose segment');
    const at = second.text.indexOf('wolrd');
    const { from, to } = spanToDocumentRange(second, at, at + 'wolrd'.length);
    expect(text.slice(from, to)).toBe('wolrd');
  });

  test('a span across a reconstructed role-span body maps to a range that includes the dropped markup', () => {
    const text = '[.underline]##O##nceword\n'; // renders "Onceword"
    const [segment] = extractProseSegments(parse(text), text);
    const at = segment.text.indexOf('Onceword');
    const { from, to } = spanToDocumentRange(segment, at, at + 'Onceword'.length);
    // The document slice spans the dropped `##…##` delimiters, so it is not literally "Onceword",
    // but it starts at the O and ends at the last body char.
    expect(text[from]).toBe('O');
    expect(text.slice(from, to)).toContain('nceword');
  });

  test('a zero-width span (an insertion point) maps to a non-inverted, zero-width range', () => {
    const text = 'hello world\n';
    const [segment] = extractProseSegments(parse(text), text);
    // Harper can report a zero-width span at a mid-segment insertion point (spanEnd === spanStart).
    const { from, to } = spanToDocumentRange(segment, 6, 6);
    expect(to).toBeGreaterThanOrEqual(from); // never inverted…
    expect(from).toBe(6); // …and anchored exactly at the insertion point
    expect(to).toBe(6);
  });

  test('a zero-width span at the very end of the segment maps just past the last prose char', () => {
    const text = 'hello world\n';
    const [segment] = extractProseSegments(parse(text), text);
    const end = segment.text.length; // one past the last mapped char
    const { from, to } = spanToDocumentRange(segment, end, end);
    expect(from).toBe(to);
    expect(from).toBe((segment.map.at(-1) ?? 0) + 1);
  });
});

describe('extractProseSegments — verbatim paragraphs are not prose', () => {
  test.each([
    ['a [source] paragraph', '[source,bash]\ntidectl flow list --sort lag\n\nProse here.\n'],
    ['a [literal] open block', '[literal]\n--\nfinsh sectoin\n--\n\nProse here.\n'],
    ['a [comment] paragraph', '[comment]\nsome sectoin text\n\nProse here.\n'],
    ['an indented paragraph', 'Prose here.\n\n  $ cd dir\n  $ tidectl status --json\n'],
  ])('%s', (_label, text) => {
    expect(segmentTexts(text)).toEqual(['Prose here.']);
  });
});

describe('extractProseSegments — markup inside a description-list term', () => {
  test('a code span in a term is a placeholder, and bold marks are dropped', () => {
    expect(segmentTexts('`tidectl` flag:: def one\n\nTerm with *bold*:: def two\n')).toEqual([
      'Code flag', 'def one', 'Term with bold', 'def two',
    ]);
  });

  test('attribute references, cross references and macros in a term read as they do in a paragraph', () => {
    expect(segmentTexts('{product-name} setup:: def one\n\n<<install,Installing it>>:: def two\n')).toEqual([
      ...segmentTexts('{product-name} setup\n'), 'def one', 'Installing it', 'def two',
    ]);
    expect(segmentTexts('<<install>>:: See install.\n')).toEqual([...segmentTexts('<<install>>\n'), 'See install.']);
    expect(segmentTexts('kbd:[Ctrl+C] key:: def\n')).toEqual([...segmentTexts('kbd:[Ctrl+C] key\n'), 'def']);
  });
});

describe('extractProseSegments — macros across lines', () => {
  test('a footnote or link whose brackets close on the next line leaves no markup', () => {
    expect(segmentTexts('A sentence.footnote:[A footnote that\nspans two lines.] And more.\n')).toEqual([
      'A sentence. And more.', 'A footnote that\nspans two lines.',
    ]);
    expect(segmentTexts('See link:https://x.org[a link\nlabel] now.\n')).toEqual(['See a link\nlabel now.']);
  });
});

describe('extractProseSegments — data tables', () => {
  test('each cell of a table whose format is csv is a piece of its own, not one comma-joined sentence', () => {
    const text = '[format=csv]\n|===\nName,Role\nAlice,Engineer\n|===\n';
    const segments = extractProseSegments(parse(text), text);
    expect(segments.map((segment) => segment.text)).toEqual(['Name', 'Role', 'Alice', 'Engineer']);
    expect(segments.every((segment) => segment.fragment)).toBe(true);
  });

  test.each([
    ['quotes around a cell', ',===\n"Fast, small",b\n,===\n', ['Fast, small', 'b']],
    ['a doubled quote', ',===\n"Say ""hi"" now",b\n,===\n', ['Say "hi" now', 'b']],
    ['a quoted cell over two lines', ',===\nz,"One\ntwo"\n,===\n', ['z', 'One\ntwo']],
    ['an escaped separator', ':===\nNote\\: read:b\n:===\n', ['Note: read', 'b']],
    ['a separator of its own', '[separator=;]\n,===\na, b;c\n,===\n', ['a, b', 'c']],
    ['a comment line between rows', ',===\na,b\n// zzqx, note\nc,d\n,===\n', ['a', 'b', 'c', 'd']],
  ])('reads a data cell past %s', (_label, source, expected) => {
    expect(segmentTexts(source)).toEqual(expected);
  });
});

describe('extractProseSegments — nested tables', () => {
  test('the cells of a `!===` table in an AsciiDoc cell are text, its fences and marks are not', () => {
    expect(segmentTexts('|===\na|\n!===\n!*Bold* word !other\n!===\n|===\n')).toEqual(['Bold word', 'other']);
  });
});

describe('extractProseSegments — character entities', () => {
  test('an entity reads as the character it renders, so a word holding one stays whole', () => {
    expect(segmentTexts('A Caf&eacute; in Z&uuml;rich &amp; na&#239;ve &#x2014; done.\n'))
      .toEqual(['A Café in Zürich & naïve — done.']);
  });

  test('a space entity is a word break, and a soft hyphen leaves the word whole', () => {
    expect(segmentTexts('A&nbsp;B co&shy;operate\n')).toEqual(['A B cooperate']);
    expect(segmentTexts('micro&#8203;service &#x2060;x&#8205;y z&#xFEFF;w\n')).toEqual(['microservice xy zw']);
  });

  test('an entity it cannot read stays a word break', () => {
    expect(segmentTexts('A &unknownthing; B\n')).toEqual(['A B']);
  });
});

describe('extractProseSegments — paragraphs with no blank line between', () => {
  test('a paragraph glued to a delimited block is its own text, as Asciidoctor renders it', () => {
    expect(segmentTexts('Para one\n====\ninside the example\n====\nAfter it\n')).toEqual(['Para one', 'inside the example', 'After it']);
    expect(segmentTexts('Text\n****\nside\n****\n')).toEqual(['Text', 'side']);
  });

  test('a definition an attribute entry cuts through is one text', () => {
    expect(segmentTexts('Term:: text\n:note: x\nmore\n')).toEqual(['Term', 'text\nmore']);
  });

  test('a sentence a conditional directive cuts through is one text', () => {
    expect(segmentTexts('The text here\nifdef::x[]\ncontinues here\nendif::[]\nand ends.\n')).toHaveLength(1);
  });

  test('a lone `+` line ends the paragraph above it', () => {
    expect(segmentTexts('Para\n+\nmore\n')).toEqual(['Para', '+\nmore']);
  });

  test('admonition, quote and literal paragraphs glued to a paragraph stay apart', () => {
    expect(segmentTexts('NOTE: A note\n====\nbody\n====\n')).toEqual(['A note', 'body']);
  });
});

describe('extractProseSegments — blocks attached to a list item', () => {
  test('a `+` after an attached block joins the next paragraph to the item, so it is no text', () => {
    expect(segmentTexts('* item\n+\n----\ncode\n----\n+\nAttached.\n')).toEqual(['item', 'Attached.']);
    expect(segmentTexts('Term:: def\n+\n.Title\n[source]\n----\nx\n----\n+\nMore.\n')).toEqual(['Term', 'def', 'Title', 'More.']);
  });

  test('a `+` after a block no list item owns stays text, as Asciidoctor renders it', () => {
    expect(segmentTexts('----\ncode\n----\n+\nAttached.\n')).toEqual(['+\nAttached.']);
    expect(segmentTexts('Para\n\n+\nAttached.\n')).toEqual(['Para', '+\nAttached.']);
  });
});

describe('extractProseSegments — index terms', () => {
  test('a flow index term is its text, and a concealed one leaves nothing', () => {
    expect(segmentTexts('Index ((Big Cats)) and (((cats,lions))) Lions.\n')).toEqual(['Index Big Cats and Lions.']);
  });
});

describe('extractProseSegments — inline attribute lists', () => {
  test('any attribute list before #text# makes a span whose text is prose', () => {
    expect(segmentTexts('and [#other]#marked# words, [x y]#zed# and [role=x]##why##not.\n')).toEqual([
      'and marked words, zed and whynot.',
    ]);
  });
});

describe('extractProseSegments — labels with commas and multi-line passthroughs', () => {
  test('a cross reference label keeps its commas', () => {
    expect(segmentTexts('See <<sec,Installing, configuring>> now.\n')).toEqual(['See Installing, configuring now.']);
  });

  test('a +++ passthrough may run onto the next line of its paragraph', () => {
    expect(segmentTexts('Start +++a\nb+++ end.\n')).toEqual(['Start Code end.']);
  });
});

describe('extractProseSegments — Markdown-compatible syntax', () => {
  test('fenced code is no prose, and a # title or a > quote loses its marks', () => {
    expect(segmentTexts('```\nconst teh = 1;\n```\n\n## The setup\n\n> Quoted words\n> go on.\n')).toEqual([
      'The setup', 'Quoted words\ngo on.',
    ]);
  });

  test('the closing marks of a title are markup, when they repeat its opening ones', () => {
    expect(segmentTexts('== Setup ==\n\n## Install ##\n\n=== Keep #\n')).toEqual(['Setup', 'Install', 'Keep #']);
  });
});

describe('extractProseSegments — a two-line section title', () => {
  test('is a unit of its own without its underline, and the text under it is prose', () => {
    expect(segmentTexts('Intro.\n\nSee belo\n---------\nThe code runs.\n')).toEqual(['Intro.', 'See belo', 'The code runs.']);
  });
});

describe('extractProseSegments — callout lists', () => {
  test('each callout item is a fragment of its own, without its marker', () => {
    expect(segmentTexts('<1> loads the library\n<.> prints a number\n')).toEqual(['loads the library', 'prints a number']);
  });
});

describe('extractProseSegments — list continuation and inline leaks', () => {
  test('a + line attaching a block to a list item is markup between two units', () => {
    expect(segmentTexts('* item\n+\nSecond paragraph here.\n')).toEqual(['item', 'Second paragraph here.']);
  });

  test('a role in front of bold, and passthroughs, leave no markup', () => {
    expect(segmentTexts('A [.role]*bold role* word.\n')).toEqual(['A bold role word.']);
    expect(segmentTexts('Pass ++Code++ and +literal x+ end.\n')).toEqual(['Pass Code and Code end.']);
  });

  test('a counter stands as a placeholder', () => {
    expect(segmentTexts('Step {counter:item} here.\n')).toEqual(['Step Code here.']);
  });
});

describe('extractProseSegments — a callout number in prose', () => {
  test('stands as a placeholder noun, since Asciidoctor shows it as written', () => {
    expect(segmentTexts('Numbered markers, such as <1>, point to notes.\n')).toEqual(['Numbered markers, such as Code, point to notes.']);
  });
});

describe('extractProseSegments — markup that does not change the rendered words leaves the segment alone', () => {
  // A dismissed issue is keyed by its words and their neighbours in the segment text, so the segment must
  // be the words Asciidoctor renders: formatting a neighbour keeps the dismissal.
  test.each([
    ['bold on a neighbouring word', 'Hello wrold here.\n', '*Hello* wrold here.\n'],
    ['bold inside a table cell', '|===\n| Hello wrold | b\n|===\n', '|===\n| *Hello* wrold | b\n|===\n'],
    ['an escaped mark', 'Hello wrold *here.\n', 'Hello wrold \\*here.\n'],
  ])('%s', (_label, plain, marked) => {
    expect(segmentTexts(marked)).toEqual(segmentTexts(plain));
  });

  test('a footnote after the sentence adds its own text and leaves the sentence alone', () => {
    expect(segmentTexts('Hello wrold here.footnote:[x]\n')).toEqual(['Hello wrold here.', 'x']);
  });
});

describe('extractProseSegments — the text of a footnote', () => {
  test.each([
    ['A note.footnote:[It holds, *say*, a \\] mark.]\n', ['A note.', 'It holds, *say*, a ] mark.']],
    ['Two.footnote:[The first.] More.footnote:[The second.]\n', ['Two. More.', 'The first.', 'The second.']],
    ['Old.footnoteref:[ref1,The older form.]\n', ['Old.', 'The older form.']],
    ['Again.footnote:ref1[]\n', ['Again.']],
  ])('%j reads as %j', (source, expected) => {
    expect(segmentTexts(source)).toEqual(expected);
  });

  test('maps each character of the footnote back to the document', () => {
    const text = 'A note.footnote:[It holds.] End.\n';
    const note = extractProseSegments(parse(text), text)[1];
    expect(note.map).toEqual(Array.from({ length: 9 }, (_, index) => text.indexOf('It holds.') + index));
  });
});

describe('extractProseSegments — titles', () => {
  test.each([
    ['= Guided Tour\n\nBody.\n', ['Guided Tour', 'Body.']],
    ['Guided Tour\n===========\n\nBody.\n', ['Guided Tour', 'Body.']],
    ['= Book\n\nBody.\n\n= Second Part\n\nMore.\n', ['Book', 'Body.', 'Second Part', 'More.']],
    ['= The {prod} Guide =\n', ['The Code Guide']],
  ])('%j is checked with its title', (source, expected) => {
    expect(segmentTexts(source)).toEqual(expected);
  });
});

describe('a passthrough that holds only HTML tags', () => {
  test.each([
    ['This is +++<u>+++underlind+++</u>+++ text.', 'This is underlind text.'],
    ['+++<u>+++Very imporant text+++</u>+++ here.', 'Very imporant text here.'],
    ['An pass:[<b>]odd wrd pass:[</b>]here.', 'An odd wrd here.'],
    ['One+++<br>+++two.', 'One two.'],
    ['Press +++<b>x</b>+++ now.', 'Press Code now.'],
  ])('%s', (source, expected) => {
    expect(segmentTexts(`${source}\n`)).toEqual([expected]);
  });
});

test('a comment line in a paragraph is not checked, and the text goes on below it', () => {
  expect(segmentTexts('One two\n// tpyo\nthree.\n')).toEqual(['One two\nthree.']);
});
