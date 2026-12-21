import fs from 'node:fs';
import path from 'node:path';
import { buildParser } from '@lezer/generator';
import type { LRParser } from '@lezer/lr';
import { TreeFragment, type Tree } from '@lezer/common';
import { createTestBlockTokenizer, createTestBlockContext } from '../../helpers/asciidoc-test-tokenizer';

const grammarPath = path.resolve(__dirname, '../../../src/lib/codemirror/asciidoc.grammar');
const grammarSource = fs.readFileSync(grammarPath, 'utf8');

let parser: LRParser;
try {
  parser = buildParser(grammarSource, {
    externalTokenizer: (_name: string, terms: Record<string, number>) => createTestBlockTokenizer(terms),
    contextTracker: (terms: Record<string, number>) => createTestBlockContext(terms),
  }) as LRParser;
} catch {
  parser = null as unknown as LRParser;
}

function parseDocument(text: string): Tree {
  return parser.parse(text);
}

function hasNode(tree: Tree, typeName: string): boolean {
  const cursor = tree.cursor();
  do {
    if (cursor.name === typeName) return true;
  } while (cursor.next());
  return false;
}

function nodeAt(tree: Tree, typeName: string, position: number): boolean {
  const cursor = tree.cursor();
  do {
    if (cursor.name === typeName && cursor.from <= position && cursor.to > position) return true;
  } while (cursor.next());
  return false;
}

function collectNodes(tree: Tree, typeName: string): Array<{ from: number; to: number }> {
  const results: Array<{ from: number; to: number }> = [];
  const cursor = tree.cursor();
  do {
    if (cursor.name === typeName) results.push({ from: cursor.from, to: cursor.to });
  } while (cursor.next());
  return results;
}

/** The data cells of `source` in order, each as its node name and text. */
function dataCells(source: string): string[] {
  const cells: string[] = [];
  parseDocument(source).iterate({
    enter: (node) => {
      if (node.name.endsWith('DataCell')) cells.push(`${node.name} ${source.slice(node.from, node.to)}`);
    },
  });
  return cells;
}

/** The names of the nodes inside the first `blockName` node, in document order. */
function namesInside(tree: Tree, blockName: string): string[] {
  const [block] = collectNodes(tree, blockName);
  const names: string[] = [];
  tree.iterate({ from: block.from, to: block.to, enter: (node) => {
    if (node.from >= block.from && node.to <= block.to && node.name !== blockName) names.push(node.name);
  } });
  return names;
}

describe('AsciiDoc Lezer Grammar', () => {
  test('grammar compiles without error', () => {
    expect(parser).not.toBeNull();
  });

  // ── Document title ──────────────────────────────────────────────────────────

  describe('DocumentTitle', () => {
    test('recognises = Title at document start', () => {
      const tree = parseDocument('= My Document\n');
      expect(hasNode(tree, 'DocumentTitle')).toBe(true);
    });

    test('DocumentTitle node spans the entire title line', () => {
      const tree = parseDocument('= Hello World\n');
      const nodes = collectNodes(tree, 'DocumentTitle');
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes[0].from).toBe(0);
    });
  });

  // ── Section headings ────────────────────────────────────────────────────────

  describe('Section headings', () => {
    test('recognises level-1 heading (== H2)', () => {
      const tree = parseDocument('== Introduction\n');
      expect(hasNode(tree, 'Heading1')).toBe(true);
    });

    test('recognises level-2 heading (=== H3)', () => {
      const tree = parseDocument('=== Background\n');
      expect(hasNode(tree, 'Heading2')).toBe(true);
    });

    test('recognises level-3 heading (==== H4)', () => {
      const tree = parseDocument('==== Details\n');
      expect(hasNode(tree, 'Heading3')).toBe(true);
    });

    test('recognises level-4 heading (===== H5)', () => {
      const tree = parseDocument('===== Sub-details\n');
      expect(hasNode(tree, 'Heading4')).toBe(true);
    });

    test('recognises level-5 heading (====== H6)', () => {
      const tree = parseDocument('====== Fine\n');
      expect(hasNode(tree, 'Heading5')).toBe(true);
    });

    test('heading node starts at position 0', () => {
      const tree = parseDocument('== My Heading\n');
      const nodes = collectNodes(tree, 'Heading1');
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes[0].from).toBe(0);
    });
  });

  // ── Inline marks ────────────────────────────────────────────────────────────

  describe('Bold', () => {
    test('recognises constrained bold *text*', () => {
      const tree = parseDocument('Some *bold* text\n');
      expect(hasNode(tree, 'Bold')).toBe(true);
    });

    test('recognises unconstrained bold **text**', () => {
      const tree = parseDocument('Some **bold** text\n');
      expect(hasNode(tree, 'Bold')).toBe(true);
    });

    test('Bold node is positioned at the mark start', () => {
      const tree = parseDocument('Hello *world* end\n');
      expect(nodeAt(tree, 'Bold', 6)).toBe(true);
    });
  });

  describe('Italic', () => {
    test('recognises constrained italic _text_', () => {
      const tree = parseDocument('Some _italic_ text\n');
      expect(hasNode(tree, 'Italic')).toBe(true);
    });

    test('recognises unconstrained italic __text__', () => {
      const tree = parseDocument('Some __italic__ text\n');
      expect(hasNode(tree, 'Italic')).toBe(true);
    });
  });

  // ── Constrained / unconstrained boundary rules ────────────────────
  describe('Constrained boundary rules', () => {
    test('`a*b*c` does NOT form a Bold node (mark embedded in a word)', () => {
      expect(hasNode(parseDocument('a*b*c\n'), 'Bold')).toBe(false);
    });

    test('`2*3*4` does NOT form a Bold node', () => {
      expect(hasNode(parseDocument('2*3*4\n'), 'Bold')).toBe(false);
    });

    test('`x_y_z` does NOT form an Italic node', () => {
      expect(hasNode(parseDocument('x_y_z\n'), 'Italic')).toBe(false);
    });

    test('`a*b* c` with a trailing space inside still does not bold (opener abuts a word char)', () => {
      expect(hasNode(parseDocument('a*b* c\n'), 'Bold')).toBe(false);
    });

    test('genuine `*bold*` at a word boundary forms a Bold node', () => {
      expect(hasNode(parseDocument('a *bold* b\n'), 'Bold')).toBe(true);
    });

    test('unconstrained `a**b**c` forms a Bold node even mid-word', () => {
      expect(hasNode(parseDocument('a**b**c\n'), 'Bold')).toBe(true);
    });

    test('unconstrained `un__der__score` forms an Italic node mid-word', () => {
      expect(hasNode(parseDocument('un__der__score\n'), 'Italic')).toBe(true);
    });

    test('a constrained Bold with no closing mark does not bold the rest of the line', () => {
      expect(hasNode(parseDocument('a *unterminated word\n'), 'Bold')).toBe(false);
    });
  });

  describe('Monospace', () => {
    test('recognises monospace `code`', () => {
      const tree = parseDocument('Run `command` now\n');
      expect(hasNode(tree, 'Monospace')).toBe(true);
    });
  });

  describe('Highlight', () => {
    test('recognises highlight #text#', () => {
      const tree = parseDocument('This is #important# text\n');
      expect(hasNode(tree, 'Highlight')).toBe(true);
    });
  });

  describe('RoleSpan', () => {
    test('recognises a constrained role span [.lead]#text#', () => {
      const tree = parseDocument('A [.lead]#styled# span\n');
      expect(hasNode(tree, 'RoleSpan')).toBe(true);
    });

    test('recognises an unconstrained role span [.lead]##text##', () => {
      const tree = parseDocument('A [.lead]##styled##span\n');
      expect(hasNode(tree, 'RoleSpan')).toBe(true);
    });

    test('recognises a multi-role span [.role1.role2]#text#', () => {
      const tree = parseDocument('A [.big.red]#x# span\n');
      expect(hasNode(tree, 'RoleSpan')).toBe(true);
    });

    test('RoleSpan is positioned at the opening bracket', () => {
      const tree = parseDocument('A [.lead]#x# span\n');
      expect(nodeAt(tree, 'RoleSpan', 2)).toBe(true);
    });

    test('a plain `[note]` block-attr-looking fragment is NOT a RoleSpan', () => {
      const tree = parseDocument('see [note] here\n');
      expect(hasNode(tree, 'RoleSpan')).toBe(false);
    });
  });

  describe('Subscript', () => {
    test('recognises subscript ~text~', () => {
      const tree = parseDocument('H~2~O\n');
      expect(hasNode(tree, 'Subscript')).toBe(true);
    });
  });

  describe('Superscript', () => {
    test('recognises superscript ^text^', () => {
      const tree = parseDocument('E=mc^2^\n');
      expect(hasNode(tree, 'Superscript')).toBe(true);
    });
  });

  // ── Delimited blocks ────────────────────────────────────────────────────────

  describe('Listing block', () => {
    test('recognises ---- delimited listing block', () => {
      const tree = parseDocument('----\ncode here\n----\n');
      expect(hasNode(tree, 'ListingBlock')).toBe(true);
    });

    test('ListingBlock spans delimiter-to-delimiter', () => {
      const source = '----\ncode\n----\n';
      const tree = parseDocument(source);
      const nodes = collectNodes(tree, 'ListingBlock');
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes[0].from).toBe(0);
      expect(nodes[0].to).toBeGreaterThanOrEqual(source.length - 1);
    });
  });

  describe('Example block', () => {
    test('recognises ==== delimited example block', () => {
      const tree = parseDocument('====\ncontent\n====\n');
      expect(hasNode(tree, 'ExampleBlock')).toBe(true);
    });
  });

  // Example, sidebar, quote, open and admonition blocks hold ordinary blocks, as in Asciidoctor: their
  // paragraphs and lists carry inline markup, a heading inside is a plain paragraph, and a fence closes
  // only the block whose opening fence it repeats exactly.
  describe('a compound block body', () => {
    // Asciidoctor reads a delimited block's lines up to the first line that repeats its own fence,
    // whatever was opened inside it, so the outermost open block whose fence a line repeats closes there.
    test('an unclosed block inside closes with the block around it, and a heading after it is a heading', () => {
      const text = '====\n--\ntext\n====\n\n== After\n\nafter\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      const [example] = collectNodes(tree, 'ExampleBlock');
      expect(example.to).toBe(text.indexOf('\n\n== After') + 1);
      expect(nodeAt(tree, 'OpenBlock', text.indexOf('text'))).toBe(true);
      expect(nodeAt(tree, 'Heading1', text.indexOf('After'))).toBe(true);
    });

    test('an unclosed listing inside closes with the example block around it', () => {
      const text = '====\n----\ncode\n====\nAfter.\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(collectNodes(tree, 'ExampleBlock')[0].to).toBe(text.indexOf('After.'));
      expect(nodeAt(tree, 'Paragraph', text.indexOf('After.'))).toBe(true);
    });

    test('a `[NOTE]` over the fence of the block it sits in leaves that fence closing the block', () => {
      const text = '====\n[NOTE]\n====\nx\n====\n====\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(hasNode(tree, 'AdmonitionNoteBlock')).toBe(false);
      expect(collectNodes(tree, 'ExampleBlock')).toHaveLength(2);
      expect(nodeAt(tree, 'ExampleBlock', text.indexOf('x\n'))).toBe(false);
    });

    test.each([
      ['ExampleBlock', '====\nThe *bold* and `code` here.\n====\n'],
      ['SidebarBlock', '****\nThe *bold* and `code` here.\n****\n'],
      ['QuoteBlock', '____\nThe *bold* and `code` here.\n____\n'],
      ['OpenBlock', '--\nThe *bold* and `code` here.\n--\n'],
      ['AdmonitionNoteBlock', '[NOTE]\n====\nThe *bold* and `code` here.\n====\n'],
    ])('parses the inline markup of a paragraph in a %s', (blockName, text) => {
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(namesInside(tree, blockName)).toEqual(expect.arrayContaining(['Paragraph', 'Bold', 'Monospace']));
    });

    test('parses a list inside a sidebar', () => {
      const tree = parseDocument('****\n* one\n* two\n****\n');
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(namesInside(tree, 'SidebarBlock').filter((name) => name === 'UnorderedListItem')).toHaveLength(2);
    });

    test('keeps a listing inside an example block verbatim', () => {
      const tree = parseDocument('====\n----\n*not bold*\n----\n====\n');
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(namesInside(tree, 'ExampleBlock')).toContain('ListingBlock');
      expect(hasNode(tree, 'Bold')).toBe(false);
    });

    test('reads a heading inside a block as a paragraph', () => {
      const tree = parseDocument('====\n== Inside\n\nText.\n====\n');
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(hasNode(tree, 'Heading1')).toBe(false);
      expect(namesInside(tree, 'ExampleBlock').filter((name) => name === 'Paragraph')).toHaveLength(2);
    });

    test('ends a paragraph at the closing fence', () => {
      const text = '====\nA paragraph\nrunning into the fence\n====\n\nAfter.\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      const [block] = collectNodes(tree, 'ExampleBlock');
      expect(block.to).toBeLessThanOrEqual(text.indexOf('After.'));
      expect(collectNodes(tree, 'Paragraph').map((node) => text.slice(node.from, node.to).trim()))
        .toEqual(['A paragraph\nrunning into the fence', 'After.']);
    });

    test('nests a block of another type', () => {
      const tree = parseDocument('====\nOuter.\n\n****\nSide *bold*.\n****\n====\n');
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(namesInside(tree, 'ExampleBlock')).toEqual(expect.arrayContaining(['SidebarBlock', 'Bold']));
    });

    test('nests a block of the same type under a fence of another length', () => {
      const text = '====\nOuter.\n\n======\nInner.\n======\n\nStill outer.\n====\n\nAfter.\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      const blocks = collectNodes(tree, 'ExampleBlock');
      expect(blocks).toHaveLength(2);
      expect(blocks[0].to).toBe(text.indexOf('\nAfter.'));
      expect(blocks[1].to).toBeLessThan(text.indexOf('Still outer.'));
      expect(nodeAt(tree, 'ExampleBlock', text.indexOf('After.'))).toBe(false);
    });
  });

  describe('Literal block', () => {
    test('recognises .... delimited literal block', () => {
      const tree = parseDocument('....\nliteral text\n....\n');
      expect(hasNode(tree, 'LiteralBlock')).toBe(true);
    });

    test('a marker-looking line inside the block is enclosed by the LiteralBlock', () => {
      // '....\n' is offsets 0-4; '* x' starts at offset 5. The bullet line must resolve to an
      // ancestor LiteralBlock and must NOT produce a sibling UnorderedListItem — this is what
      // makes the command's ancestor-walk suppression sound.
      const tree = parseDocument('....\n* x\n....\n');
      expect(nodeAt(tree, 'LiteralBlock', 6)).toBe(true);
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
    });

    test('.... followed by a space is still an ordered list item (depth 4), not a literal block', () => {
      const tree = parseDocument('.... item\n');
      expect(hasNode(tree, 'OrderedListItem')).toBe(true);
      expect(hasNode(tree, 'LiteralBlock')).toBe(false);
    });
  });

  describe('Sidebar block', () => {
    test('recognises **** delimited sidebar block', () => {
      const tree = parseDocument('****\ncontent\n****\n');
      expect(hasNode(tree, 'SidebarBlock')).toBe(true);
    });

    // Reported bug: a sidebar delimiter glued directly under a prose line (NO blank line) must still
    // open the block. Asciidoctor's `block_terminates_paragraph` rule ends the paragraph at the `****`
    // delimiter (verified: `sdfsdf\n****\n…` renders a <p> followed by a separate <div class=
    // "sidebarblock">), so the editor must not absorb the delimiter into the paragraph.
    test('recognises a **** sidebar block glued to a preceding prose line (no blank line)', () => {
      const tree = parseDocument('sdfsdf\n****\nSidebar block\n****\n');
      expect(hasNode(tree, 'SidebarBlock')).toBe(true);
    });
  });

  // A delimited-block delimiter terminates an open paragraph even with no blank line between them
  // (Asciidoctor `block_terminates_paragraph`). Unlike a section heading or list marker — which a
  // paragraph DOES absorb — these fenced delimiters always start their block.
  describe('delimited block terminates a preceding paragraph (no blank line)', () => {
    const cases: Array<[string, string]> = [
      ['ExampleBlock', 'some prose\n====\nbody\n====\n'],
      ['ListingBlock', 'some prose\n----\nbody\n----\n'],
      ['LiteralBlock', 'some prose\n....\nbody\n....\n'],
      ['QuoteBlock', 'some prose\n____\nbody\n____\n'],
      ['PassthroughBlock', 'some prose\n++++\nbody\n++++\n'],
      ['OpenBlock', 'some prose\n--\nbody\n--\n'],
      ['CommentBlock', 'some prose\n////\nhidden\n////\n'],
      ['TableBlock', 'some prose\n|===\n| a | b\n|===\n'],
      ['CsvTableBlock', 'some prose\n,===\na,b\n,===\n'],
      ['DsvTableBlock', 'some prose\n:===\na:b\n:===\n'],
    ];
    for (const [node, source] of cases) {
      test(`${node} opens when glued under prose`, () => {
        expect(hasNode(parseDocument(source), node)).toBe(true);
      });
    }
  });

  // A block attribute line or a block anchor ends a paragraph too, as Asciidoctor reads one: the
  // attributes belong to the block below. A title or an attribute entry is still paragraph text.
  describe('a block attribute line terminates a preceding paragraph (no blank line)', () => {
    test.each([
      ['Para\n[NOTE]\nText\n'], ['Para\n[[anchor]]\nText\n'], ['Para\n[x]  \nText\n'],
      ['Para\n[]\nText\n'], ['Para\n[#id.role]\nText\n'], ['NOTE: Para\n[TIP]\nText\n'],
    ])('%j is two blocks', (source) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, 'ParagraphContinuation')).toBe(false);
      expect(hasNode(tree, 'BlockAttributeLine') || hasNode(tree, 'BlockAnchor')).toBe(true);
    });

    test.each([
      ['Para\n[ x]\nText\n'], ['Para\n[[a b]]\nText\n'], ['Para\n[see below] more\nText\n'],
      ['Para\n.Title\nText\n'], ['Para\n:attr: x\nText\n'],
    ])('%j stays one paragraph', (source) => {
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'ParagraphContinuation')).toHaveLength(2);
    });
  });

  // A line containing ONLY whitespace (spaces/tabs) is a blank line in AsciiDoc — it separates
  // blocks exactly like a truly empty line. Reported bug: trailing whitespace on the separating line
  // was absorbed as paragraph text, so the following block (admonition, stem, list, delimited block…)
  // did not start a new block.
  // An empty list item (`. ` / `* ` with no text on the marker line) must not break the list: the
  // glued following line is the item's principal-text continuation, not a new paragraph.
  // A list item's or a description's text runs on over lines that would open a block elsewhere, as
  // Asciidoctor reads it: only a blank line, a list marker of any kind, a block attribute line, a
  // delimiter, a block macro, a `+` or a preprocessor directive ends it.
  describe('a list item or description text absorbs its glued lines', () => {
    test.each([
      ['* item\n== Head\n', 'Heading1'], ['* item\n.Title\n', 'BlockTitle'],
      ['* item\nNOTE: x\n', 'AdmonitionNoteParagraph'], ['* item\n:attr: v\n', 'AttributeEntry'],
      ['Term:: def\n== Head\n', 'Heading1'], ['* item\n# h\n', 'DocumentTitle'], ['* item\n> q\n', 'QuoteParagraph'],
      ['* item\n---\n', 'ThematicBreak'], ["* item\n'''\n", 'ThematicBreak'], ['* item\n<<<\n', 'PageBreak'],
    ])('%j is item text, not a %s', (source, node) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, node)).toBe(false);
      expect(hasNode(tree, 'Continuation') || hasNode(tree, 'DescriptionContinuation')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a comment line inside the text is a comment, and the text goes on after it', () => {
      const tree = parseDocument('* item\n// c\nmore\n');
      expect(hasNode(tree, 'CommentLine')).toBe(true);
      expect(hasNode(tree, 'Continuation')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test.each([
      ['* item\n[NOTE]\nx\n', 'BlockAttributeLine'], ['* item\n----\ncode\n----\n', 'ListingBlock'],
      ['* item\n<1> x\n', 'CalloutListItem'], ['* item\nTerm:: d\n', 'DescriptionList'],
      ['* item\n. ord\n', 'OrderedListItem'], ['* item\nimage::a.png[]\n', 'BlockMacro'],
      ['* item\nifdef::x[]\nmore\nendif::[]\n', 'Conditional'],
    ])('%j ends the text at a %s', (source, node) => {
      expect(hasNode(parseDocument(source), node)).toBe(true);
    });
  });

  describe('empty list item keeps the list (continuation, not a paragraph)', () => {
    test('an ordered list survives an empty `. ` item and continues', () => {
      const tree = parseDocument('. part of list\n. \nstill part of list\n');
      expect(collectNodes(tree, 'OrderedListItem')).toHaveLength(2);
      expect(hasNode(tree, 'Continuation')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('an unordered list survives an empty `* ` item and continues', () => {
      const tree = parseDocument('* part of list\n* \nstill part of list\n');
      expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(2);
      expect(hasNode(tree, 'Continuation')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });
  });

  // An admonition paragraph (`NOTE: …`) absorbs glued following lines like any paragraph, so a
  // heading marker on the next line (no blank between) is plain admonition text, NOT a section title.
  describe('admonition paragraph absorbs glued continuation lines', () => {
    test('glued lines under NOTE: are admonition continuation, not a heading', () => {
      const tree = parseDocument('NOTE: One of five built-in admonition block types.\n== This is not a title yet\nanother line\n');
      expect(hasNode(tree, 'Heading1')).toBe(false);
      // NOTE: now produces AdmonitionNoteParagraph (per-severity split)
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionNoteParagraph');
      expect(hasAdmon).toBe(true);
      // The glued lines belong to the admonition (their own node so they inherit the admonition tag),
      // not the plain ParagraphContinuation — so the whole NOTE block highlights as one admonition.
      expect(collectNodes(tree, 'AdmonitionContinuation')).toHaveLength(2);
      expect(hasNode(tree, 'ParagraphContinuation')).toBe(false);
    });

    test('a heading after a BLANK line below NOTE: is still a heading', () => {
      expect(hasNode(parseDocument('NOTE: an admonition.\n\n== A Real Title\n'), 'Heading1')).toBe(true);
    });

    test('a delimited block glued under NOTE: still opens (block terminates paragraph)', () => {
      expect(hasNode(parseDocument('NOTE: an admonition.\n----\ncode\n----\n'), 'ListingBlock')).toBe(true);
    });
  });

  // A paragraph, list item, description entry or admonition paragraph absorbs its glued following
  // lines, and Asciidoctor applies the SAME inline substitutions to them as to the first line. The
  // continuation line must therefore carry inline nodes: without them an xref key, a stem expression,
  // a code span or a macro target on line two reached the spell and grammar checkers as prose.
  describe('inline markup on a continuation line', () => {
    const containers: Array<[string, string, string]> = [
      ['a paragraph', 'First line.\n', 'ParagraphContinuation'],
      ['an unordered list item', '* First item\n', 'Continuation'],
      ['an ordered list item', '. First item\n', 'Continuation'],
      ['a description entry', 'Term:: definition\n', 'DescriptionContinuation'],
      ['an admonition paragraph', 'NOTE: First line.\n', 'AdmonitionContinuation'],
    ];
    const constructs: Array<[string, string]> = [
      ['CrossReference', '<<haldane2019>>'],
      ['InlineStem', String.raw`stem:[W \cdot T]`],
      ['Monospace', '`journal.retention_days`'],
      ['Bold', '*strong*'],
      ['Italic', '_emphasis_'],
      ['Footnote', 'footnote:[A note.]'],
      ['InlineMacro', 'link:https://example.com[the site]'],
      ['Link', 'https://example.com/path'],
      ['Passthrough', '+{date}+'],
      ['AttributeReference', '{product}'],
      ['InlineAnchor', '[[anchor-id]]'],
      ['BiblioAnchor', '[[[okafor2021,1]]]'],
      ['UiMacro', 'kbd:[Ctrl+C]'],
      ['Entity', '&amp;'],
      ['RoleSpan', '[.term]#word#'],
    ];
    for (const [containerName, firstLine, continuationNode] of containers) {
      for (const [construct, markup] of constructs) {
        test(`${construct} mid-line on a continuation of ${containerName}`, () => {
          const second = `See ${markup} here.\n`;
          const source = firstLine + second;
          const tree = parseDocument(source);
          const lineStart = firstLine.length;
          expect(collectNodes(tree, continuationNode)).toEqual([{ from: lineStart, to: source.length }]);
          expect(nodeAt(tree, construct, lineStart + 'See '.length)).toBe(true);
          expect(hasNode(tree, '⚠')).toBe(false);
        });
        test(`${construct} at the start of a continuation of ${containerName}`, () => {
          const second = `${markup} here.\n`;
          const source = firstLine + second;
          const tree = parseDocument(source);
          expect(collectNodes(tree, continuationNode)).toEqual([{ from: firstLine.length, to: source.length }]);
          expect(nodeAt(tree, construct, firstLine.length)).toBe(true);
          expect(hasNode(tree, '⚠')).toBe(false);
        });
      }
    }

    test('a hard line break on a continuation line is a HardBreak', () => {
      const tree = parseDocument('First line.\nSecond line +\nThird line.\n');
      expect(collectNodes(tree, 'ParagraphContinuation')).toHaveLength(2);
      expect(hasNode(tree, 'HardBreak')).toBe(true);
    });

    test('a continuation line still absorbs a heading or list marker as text', () => {
      const tree = parseDocument('First line.\n== Not a heading\n* not an item\n');
      expect(hasNode(tree, 'Heading1')).toBe(false);
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
      expect(collectNodes(tree, 'ParagraphContinuation')).toHaveLength(2);
    });

    test('the last line of a document without a trailing newline is still a continuation', () => {
      const tree = parseDocument('First line.\nSee <<x1>> here.');
      expect(collectNodes(tree, 'ParagraphContinuation')).toHaveLength(1);
      expect(hasNode(tree, 'CrossReference')).toBe(true);
    });

    // A list item's continuation that OPENS with emphasis was taken by the inline-emphasis branch,
    // which runs before the line-start checks: the parser could shift the italic only by closing the
    // list item and opening a new paragraph, and that paragraph then absorbed every following item
    // (in a bibliography, each later `[[[ref]]]` anchor became paragraph text).
    test('an emphasised continuation line does not end the list item and swallow the next items', () => {
      const source = '* [[[a,1]]] Author.\n_Title_.\nPublisher, 2021.\n* [[[b,2]]] Other.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(2);
      expect(collectNodes(tree, 'BiblioAnchor')).toHaveLength(2);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
      expect(hasNode(tree, 'Italic')).toBe(true);
    });

    test('an emphasised continuation line stays in its paragraph', () => {
      const tree = parseDocument('First line.\n*Bold* start.\n');
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(1);
      expect(collectNodes(tree, 'ParagraphContinuation')).toHaveLength(1);
      expect(hasNode(tree, 'Bold')).toBe(true);
    });
  });

  // Heading markers are 1–6 `=` (levels 0–5). A run of 7+ `=` then space+text is NOT a heading — it
  // is plain text. Reported regression: `=================== Not a Section` was tokenized as Heading5.
  describe('a run of 7+ equals is not a heading', () => {
    test('19 equals + text is a Paragraph, not a heading', () => {
      const tree = parseDocument('=================== Not a Section\n');
      expect(hasNode(tree, 'Heading5')).toBe(false);
      expect(hasNode(tree, 'DocumentTitle')).toBe(false);
      expect(hasNode(tree, 'Paragraph')).toBe(true);
    });

    test('7 equals + text is a Paragraph, not a heading', () => {
      const tree = parseDocument('======= Too deep to be a section\n');
      expect(hasNode(tree, 'Heading5')).toBe(false);
      expect(hasNode(tree, 'Paragraph')).toBe(true);
    });

    test('exactly 6 equals + text is still a level-5 heading (no regression)', () => {
      expect(hasNode(parseDocument('====== Deep section\n'), 'Heading5')).toBe(true);
    });

    test('a bare run of 4+ equals (no text) is still an example-block delimiter', () => {
      expect(hasNode(parseDocument('====\nbody\n====\n'), 'ExampleBlock')).toBe(true);
    });
  });

  // A section title must have actual title text. `== ` with an empty (or whitespace-only) title is a
  // paragraph in Asciidoctor, and the outline's HEADING_RE (`^(={1,6})\s+\S`) already omits it — the
  // tokenizer must agree so the editor highlight and the Outline panel never disagree.
  describe('an empty-title heading marker is not a heading', () => {
    test('`== ` with no title text is a Paragraph, not a Heading1', () => {
      const tree = parseDocument('== \n');
      expect(hasNode(tree, 'Heading1')).toBe(false);
    });

    test('`= ` with no title text is not a DocumentTitle', () => {
      expect(hasNode(parseDocument('= \n'), 'DocumentTitle')).toBe(false);
    });

    test('`==   ` with only whitespace after the marker is not a Heading1', () => {
      expect(hasNode(parseDocument('==   \n'), 'Heading1')).toBe(false);
    });

    test('`== Real` with title text is still a Heading1 (no regression)', () => {
      expect(hasNode(parseDocument('== Real\n'), 'Heading1')).toBe(true);
    });

    test('`==   Spaced` with extra leading spaces before the title is still a Heading1', () => {
      expect(hasNode(parseDocument('==   Spaced\n'), 'Heading1')).toBe(true);
    });

    // The marker may be separated from the title by a TAB as well as a space (Asciidoctor `[ \t]+`),
    // matching the outline's `\s+` so the editor highlight and the Outline panel agree.
    test('`==\\tTabbed` with a tab after the marker is a Heading1', () => {
      expect(hasNode(parseDocument('==\tTabbed\n'), 'Heading1')).toBe(true);
    });

    test('`=\\tTitle` with a tab after the marker is a DocumentTitle', () => {
      expect(hasNode(parseDocument('=\tTitle\n'), 'DocumentTitle')).toBe(true);
    });

    test('`==\\t` with only a tab and no title text is not a Heading1', () => {
      expect(hasNode(parseDocument('==\t\n'), 'Heading1')).toBe(false);
    });
  });

  describe('whitespace-only line is a blank line (block separator)', () => {
    test('AdmonitionParagraph starts after a whitespace-only line', () => {
      const tree = parseDocument('Intro.\n   \nNOTE: an admonition follows a spaces-only line.\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionNoteParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('AdmonitionParagraph (tab) starts after a whitespace-only line', () => {
      const tree = parseDocument('Intro.\n\t\nNOTE: an admonition follows a tab-only line.\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionNoteParagraph');
      expect(hasAdmon).toBe(true);
    });

    test.each([
      ['InlineStem', 'Intro.\n   \nEuler: stem:[e^(i*pi) + 1 = 0].\n'],
      ['UnorderedListItem', 'Intro.\n   \n* a list item after a spaces-only line\n'],
      ['ListingBlock', 'Intro.\n   \n----\ncode\n----\n'],
    ])('%s starts after a whitespace-only line', (node, source) => {
      expect(hasNode(parseDocument(source), node)).toBe(true);
    });

    test('a truly empty line still separates blocks (no regression)', () => {
      const tree = parseDocument('Intro.\n\nNOTE: still an admonition.\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionNoteParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('an INDENTED non-empty line is NOT treated as blank (it is a literal paragraph)', () => {
      // Asciidoctor renders an indented line at a block start as a literal block (`<pre>`).
      const tree = parseDocument('   indented prose, not a blank line\n');
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 0, to: 36 }]);
    });
  });

  describe('Quote block', () => {
    test('recognises ____ delimited quote block', () => {
      const tree = parseDocument('____\nquoted text\n____\n');
      expect(hasNode(tree, 'QuoteBlock')).toBe(true);
    });
  });

  describe('Passthrough block', () => {
    test('recognises ++++ delimited passthrough block', () => {
      const tree = parseDocument('++++\n<b>raw html</b>\n++++\n');
      expect(hasNode(tree, 'PassthroughBlock')).toBe(true);
    });
  });

  describe('Open block', () => {
    test('recognises -- delimited open block', () => {
      const tree = parseDocument('--\ncontent\n--\n');
      expect(hasNode(tree, 'OpenBlock')).toBe(true);
    });
  });

  describe('STEM block', () => {
    test.each(['latexmath', 'asciimath'])('recognises a [%s] annotated ++++ block', (notation) => {
      const tree = parseDocument(`[${notation}]\n++++\n\\rho = \\frac{\\lambda}{C}\n++++\n`);
      expect(hasNode(tree, 'StemBlock')).toBe(true);
      expect(hasNode(tree, 'BlockAttributeLine')).toBe(false);
    });

    test.each([
      ['[asciimath] over a paragraph', '[asciimath]\nA plain paragraph.\n'],
      ['[latexmath] over a literal block', '[latexmath]\n....\nx\n....\n'],
      ['[stem] over a paragraph', '[stem]\nA plain paragraph.\n'],
    ])('reads %s as a block attribute line, not a broken formula', (_label, source) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, 'StemBlock')).toBe(false);
      expect(hasNode(tree, 'BlockAttributeLine')).toBe(true);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('recognises [stem] annotated ++++ block', () => {
      const tree = parseDocument('[stem]\n++++\nx^2 + y^2\n++++\n');
      expect(hasNode(tree, 'StemBlock')).toBe(true);
    });

    test('recognises a [stem] block whose fence is longer than four pluses', () => {
      const tree = parseDocument('[stem]\n+++++\nx^2 + y^2\n+++++\n');
      expect(hasNode(tree, 'StemBlock')).toBe(true);
    });
  });

  // Asciidoctor strips trailing whitespace from every line before it reads it, so a fence followed
  // by spaces or tabs still opens and closes its block.
  describe('an admonition style line', () => {
    test.each([
      ['at the end of the document', '[NOTE]'],
      ['on the last line', '[NOTE]\n'],
      ['over a last unterminated line', '[NOTE]\nx'],
      ['after a paragraph', 'Some text.\n\n[CAUTION]\n'],
      ['over a paragraph', '[NOTE]\nSome text.\n'],
    ])('parses without an error %s', (_name, text) => {
      expect(hasNode(parseDocument(text), '⚠')).toBe(false);
    });

    test('keeps its block when a title, attribute lines, comments and blank lines come before the fence', () => {
      const text = '[NOTE]\n// a comment\n[#id]\n.The *title*\n\n====\nx\n====\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      const [block] = collectNodes(tree, 'AdmonitionNoteBlock');
      expect(block).toEqual({ from: 0, to: text.length });
      expect(nodeAt(tree, 'BlockTitle', text.indexOf('The'))).toBe(true);
    });
  });

  describe('a last line without a newline', () => {
    test.each([
      ['a paragraph', 'Some *text*'],
      ['a block title', '.Title'],
      ['a list item', '* item'],
      ['a checklist item', '* [ ] item'],
      ['a description entry', 'Term:: definition'],
      ['an admonition paragraph', 'NOTE: careful'],
    ])('ends %s without an error', (_name, text) => {
      expect(hasNode(parseDocument(text), '⚠')).toBe(false);
    });
  });

  // Asciidoctor reads a table cell by cell, each from an unescaped separator to the next, and parses a
  // cell by its style: its specifier's (`a|`), else its column's in `cols`, and none in the header row.
  describe('a table cell', () => {
    test('in a literal column is verbatim, in the header row it is not', () => {
      const text = '[cols="1,l"]\n|===\n|h1 |*h2*\n\n|a |*b*\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(nodeAt(tree, 'Bold', text.indexOf('*h2*'))).toBe(true);
      expect(nodeAt(tree, 'LiteralTableCell', text.indexOf('*b*'))).toBe(true);
      expect(nodeAt(tree, 'Bold', text.indexOf('*b*'))).toBe(false);
    });

    test('takes the column styles of an attribute line above a title and a blank line', () => {
      const text = '[cols="1,l"]\n.The *title*\n\n|===\n|a |*b*\n|===\n';
      const tree = parseDocument(text);
      expect(nodeAt(tree, 'LiteralTableCell', text.indexOf('*b*'))).toBe(true);
    });

    test('with an AsciiDoc specifier holds blocks', () => {
      const text = '|===\n|one a|* first\n* second\n|two\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(2);
      expect(nodeAt(tree, 'TableCell', text.indexOf('one'))).toBe(true);
      expect(nodeAt(tree, 'TableCell', text.indexOf('two'))).toBe(true);
    });

    test('with a literal specifier is verbatim', () => {
      const text = '|===\n|a l|*b*\n|===\n';
      expect(nodeAt(parseDocument(text), 'Bold', text.indexOf('*b*'))).toBe(false);
    });

    test('ends at a separator mid-line, so no markup crosses it', () => {
      const text = '|===\n|*a | b* |c\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, 'Bold')).toBe(false);
      expect(collectNodes(tree, 'TableCell')).toHaveLength(3);
    });

    test('does not end at an escaped separator', () => {
      const text = '|===\n|a \\| b |c\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    });

    test('starts at the separator the table names', () => {
      const text = '[separator=!]\n|===\n!a ! *b*\n|===\n';
      const tree = parseDocument(text);
      expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
      expect(nodeAt(tree, 'Bold', text.indexOf('*b*'))).toBe(true);
    });

    test('holds text written before the first separator, as Asciidoctor recovers it', () => {
      // Error recovery once closed the table here with a zero-length listing fence, which opened a
      // listing instead and repeated without end.
      const text = '|===\nlead text\n|a |b\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(collectNodes(tree, 'TableCell')).toHaveLength(3);
      expect(hasNode(parseDocument('|===\nm\n|==='), 'TableBlock')).toBe(true);
    });

    test('continues over a following line, which never starts a block', () => {
      const text = '|===\n|a\n* not a list\n|b\n|===\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
      expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    });
  });

  describe('a backslash', () => {
    test.each([
      ['in a path', 'C:\\Users\\me\n'],
      ['before a mark', 'a \\*not bold* b\n'],
    ])('%s parses without an error', (_name, text) => {
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(hasNode(tree, 'Bold')).toBe(false);
    });
  });

  describe('a block title', () => {
    test('carries inline markup, as Asciidoctor substitutes it', () => {
      const text = '.The *bold* and `code` title\n----\ncode\n----\n';
      const tree = parseDocument(text);
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(nodeAt(tree, 'BlockTitle', text.indexOf('title'))).toBe(true);
      expect(nodeAt(tree, 'Bold', text.indexOf('bold'))).toBe(true);
      expect(nodeAt(tree, 'Monospace', text.indexOf('code'))).toBe(true);
    });
  });

  describe('a fence with trailing whitespace', () => {
    test.each([
      ['ListingBlock', '----'],
      ['LiteralBlock', '....'],
      ['PassthroughBlock', '++++'],
      ['CommentBlock', '////'],
      ['ExampleBlock', '===='],
      ['SidebarBlock', '****'],
      ['QuoteBlock', '____'],
      ['OpenBlock', '--'],
    ])('opens and closes a %s', (nodeName, fence) => {
      const text = `${fence}  \nbody\n${fence}\t\n\nAfter the block.\n`;
      const tree = parseDocument(text);
      const cursor = tree.cursor();
      let blockTo = -1;
      do {
        if (cursor.name === nodeName) blockTo = cursor.to;
      } while (cursor.next());
      expect(blockTo).toBeGreaterThan(0);
      expect(blockTo).toBeLessThanOrEqual(text.indexOf('After'));
    });

    test('still marks a [stem] line over a fence with trailing whitespace', () => {
      expect(hasNode(parseDocument('[stem]\n++++ \nx^2\n++++\n'), 'StemBlock')).toBe(true);
    });
  });

  describe('Comment block', () => {
    test('recognises //// delimited comment block', () => {
      const tree = parseDocument('////\ncommented out\n////\n');
      expect(hasNode(tree, 'CommentBlock')).toBe(true);
    });
  });

  // ── Comment lines ────────────────────────────────────────────────────────────

  describe('CommentLine', () => {
    test('recognises // comment line', () => {
      const tree = parseDocument('// This is a comment\n');
      expect(hasNode(tree, 'CommentLine')).toBe(true);
    });

    test('CommentLine node starts at position 0', () => {
      const tree = parseDocument('// comment\n');
      const nodes = collectNodes(tree, 'CommentLine');
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes[0].from).toBe(0);
    });
  });

  // ── Attributes ───────────────────────────────────────────────────────────────

  describe('AttributeEntry', () => {
    test('recognises :attr-name: value', () => {
      const tree = parseDocument(':author: Jane Doe\n');
      expect(hasNode(tree, 'AttributeEntry')).toBe(true);
    });

    test('AttributeEntry spans the full line', () => {
      const source = ':version: 1.0\n';
      const tree = parseDocument(source);
      const nodes = collectNodes(tree, 'AttributeEntry');
      expect(nodes.length).toBeGreaterThan(0);
      expect(nodes[0].from).toBe(0);
    });
  });

  describe('AttributeReference', () => {
    test('recognises {attr} reference in text', () => {
      const tree = parseDocument('Version {version} released\n');
      expect(hasNode(tree, 'AttributeReference')).toBe(true);
    });

    test('AttributeReference is positioned at the brace start', () => {
      const tree = parseDocument('Hello {name}\n');
      expect(nodeAt(tree, 'AttributeReference', 6)).toBe(true);
    });
  });

  // ── Macros ───────────────────────────────────────────────────────────────────

  describe('BlockMacro', () => {
    test('recognises image:: block macro', () => {
      const tree = parseDocument('image::path/to/image.png[Alt text]\n');
      expect(hasNode(tree, 'BlockMacro')).toBe(true);
    });

    test('recognises video:: block macro', () => {
      const tree = parseDocument('video::video.mp4[]\n');
      expect(hasNode(tree, 'BlockMacro')).toBe(true);
    });

    test('recognises include:: block macro', () => {
      const tree = parseDocument('include::chapter1.adoc[]\n');
      expect(hasNode(tree, 'BlockMacro')).toBe(true);
    });
  });

  // Asciidoctor matches a footnote or an inline macro with no word boundary before it, so the usual
  // `…at the cost of disk space.footnote:[…]` puts the macro right after the full stop.
  describe('a macro glued to the punctuation before it', () => {
    test.each([
      ['Footnote', 'disk space.footnote:[The journal reports it.]'],
      ['Footnote', 'one,footnote:[A remark.] two'],
      ['Footnote', 'really?footnote:[A remark.]'],
      ['InlineMacro', 'see the guide.link:https://example.com[here]'],
    ])('%s after punctuation is recognised', (node, line) => {
      const tree = parseDocument(`${line}\n`);
      expect(nodeAt(tree, node, line.search(/footnote|link/))).toBe(true);
    });
  });

  describe('macros with an empty target', () => {
    test.each(['indexterm:[journal]', 'indexterm2:[journal]', 'pass:[<u>x</u>]'])('%s is an InlineMacro', (macro) => {
      const tree = parseDocument(`The ${macro} keeps events.\n`);
      expect(nodeAt(tree, 'InlineMacro', 'The '.length)).toBe(true);
    });
  });

  describe('InlineMacro', () => {
    test('recognises link: inline macro', () => {
      const tree = parseDocument('Visit link:https://example.com[the site]\n');
      expect(hasNode(tree, 'InlineMacro')).toBe(true);
    });

    test('recognises image: inline macro', () => {
      const tree = parseDocument('See image:icon.png[icon] for reference\n');
      expect(hasNode(tree, 'InlineMacro')).toBe(true);
    });
  });

  // ── Cross-references ─────────────────────────────────────────────────────────

  describe('CrossReference', () => {
    test('recognises <<id>> cross-reference', () => {
      const tree = parseDocument('See <<section-id>> for details\n');
      expect(hasNode(tree, 'CrossReference')).toBe(true);
    });

    test('recognises <<id,label>> cross-reference with label', () => {
      const tree = parseDocument('See <<intro,Introduction>> for details\n');
      expect(hasNode(tree, 'CrossReference')).toBe(true);
    });

    test('CrossReference is positioned at <<', () => {
      const tree = parseDocument('See <<intro>>\n');
      expect(nodeAt(tree, 'CrossReference', 4)).toBe(true);
    });

    test('a labelled xref distinguishes target from label sub-nodes', () => {
      const source = 'See <<intro,Introduction>>\n';
      const tree = parseDocument(source);
      // Target sub-node covers the tail of `intro` (offset 8 — the opener consumes `<<` + the first
      // id char as a guard); label sub-node covers `Introduction`.
      expect(nodeAt(tree, 'XrefTarget', 8)).toBe(true);
      expect(nodeAt(tree, 'XrefLabel', source.indexOf('Introduction'))).toBe(true);
    });

    test('a bare xref has a target sub-node and no label sub-node', () => {
      const tree = parseDocument('See <<intro>>\n');
      expect(nodeAt(tree, 'XrefTarget', 8)).toBe(true);
      expect(hasNode(tree, 'XrefLabel')).toBe(false);
    });
  });

  // ── Table column specifiers ──────────────────────────────────────
  describe('Table cols specifier', () => {
    test('`[cols="1,>2"]` tokenizes a TableCols sub-node', () => {
      const tree = parseDocument('[cols="1,>2"]\n');
      expect(hasNode(tree, 'TableCols')).toBe(true);
    });

    test('the TableCols sub-node covers the cols value', () => {
      const source = '[cols="1,1,1"]\n';
      const tree = parseDocument(source);
      // The value `1,1,1` begins at offset 7 (after `[cols="`).
      expect(nodeAt(tree, 'TableCols', 8)).toBe(true);
    });

    test('a non-cols block-attribute line has no TableCols node', () => {
      expect(hasNode(parseDocument('[source,ruby]\n'), 'TableCols')).toBe(false);
    });
  });

  // ── Footnotes ─────────────────────────────────────────────────────────────────

  describe('Footnote', () => {
    test('recognises footnote:[text] macro', () => {
      const tree = parseDocument('Some text footnote:[This is a note]\n');
      expect(hasNode(tree, 'Footnote')).toBe(true);
    });
  });

  // ── List items ───────────────────────────────────────────────────────────────

  describe('OrderedListItem', () => {
    test('recognises . ordered list item', () => {
      const tree = parseDocument('. First item\n');
      expect(hasNode(tree, 'OrderedListItem')).toBe(true);
    });

    test('recognises multi-level .. ordered list item', () => {
      const tree = parseDocument('.. Nested item\n');
      expect(hasNode(tree, 'OrderedListItem')).toBe(true);
    });

    test('recognises explicit-number `1.` ordered list item', () => {
      const tree = parseDocument('1. Step\n');
      expect(hasNode(tree, 'OrderedListItem')).toBe(true);
    });

    test('recognises multi-digit explicit `12.` ordered list item', () => {
      const tree = parseDocument('12. Step\n');
      expect(hasNode(tree, 'OrderedListItem')).toBe(true);
    });

    test.each([
      ['a. alpha\nb. beta\n', 2],
      ['A. Smith wrote this.\n', 1],
      ['i) one\nii) two\niv) four\n', 3],
      ['  b. indented\n', 1],
    ])('%j: letter and roman markers number a list, as in Asciidoctor', (source, items) => {
      expect(collectNodes(parseDocument(source), 'OrderedListItem')).toHaveLength(items);
    });

    test.each(['ab. two letters\n', 'Para\na. inside a paragraph\n', 'q) not roman\n', 'a.b no space\n'])(
      '%j is not a list item', (source) => {
        expect(hasNode(parseDocument(source), 'OrderedListItem')).toBe(false);
      });

    test('`....` line-only remains a LiteralBlock, not ordered', () => {
      const tree = parseDocument('....\nx\n....\n');
      expect(hasNode(tree, 'LiteralBlock')).toBe(true);
    });
  });

  describe('UnorderedListItem', () => {
    test('recognises * unordered list item', () => {
      const tree = parseDocument('* First bullet\n');
      expect(hasNode(tree, 'UnorderedListItem')).toBe(true);
    });

    test('recognises ** nested unordered list item', () => {
      const tree = parseDocument('** Nested bullet\n');
      expect(hasNode(tree, 'UnorderedListItem')).toBe(true);
    });
  });

  describe('CheckTodoItem / CheckDoneItem', () => {
    test('recognises * [ ] unchecked checklist item as CheckTodoItem', () => {
      expect(hasNode(parseDocument('* [ ] Unchecked task\n'), 'CheckTodoItem')).toBe(true);
    });

    test('recognises * [x] checked checklist item as CheckDoneItem', () => {
      expect(hasNode(parseDocument('* [x] Checked task\n'), 'CheckDoneItem')).toBe(true);
    });

    test('recognises * [X] checked checklist item (uppercase) as CheckDoneItem', () => {
      expect(hasNode(parseDocument('* [X] Done task\n'), 'CheckDoneItem')).toBe(true);
    });

    test('recognises dash `- [ ]` unchecked checklist item as CheckTodoItem', () => {
      expect(hasNode(parseDocument('- [ ] task\n'), 'CheckTodoItem')).toBe(true);
    });

    test('recognises dash `- [x]` checked checklist item as CheckDoneItem', () => {
      expect(hasNode(parseDocument('- [x] task\n'), 'CheckDoneItem')).toBe(true);
    });
  });

  // A bare URL is matched as Asciidoctor matches one: after a boundary, and never ending in
  // sentence punctuation or a closing parenthesis, which stay prose.
  test.each([
    ['and [#other]#marked# words\n', 4, 20], ['[#a.b]#c# x\n', 0, 9], ['[x y]#z# x\n', 0, 8], ['[role=x]#y# x\n', 0, 11],
  ])('%j holds a role span', (source, from, to) => {
    expect(collectNodes(parseDocument(source), 'RoleSpan')).toEqual([{ from, to }]);
  });

  test.each([
    ['x)*b* c\n', 'Bold', true], ['x.*b* c\n', 'Bold', true], ['x/_b_ c\n', 'Italic', true], ['x]#b# c\n', 'Highlight', true],
    ['x;*b* c\n', 'Bold', false], ['x:*b* c\n', 'Bold', false], ['x}*b* c\n', 'Bold', false], ['x<*b* c\n', 'Bold', false],
    ['a *b*é c\n', 'Bold', false], ['a `b`" c\n', 'Monospace', false], ['x"`b` c\n', 'Monospace', false],
  ])('%j: %s is %s, by the boundaries Asciidoctor applies', (source, node, present) => {
    expect(hasNode(parseDocument(source), node)).toBe(present);
  });

  test('a constrained role span needs a boundary before its attribute list', () => {
    const tree = parseDocument('a[.r]#b# c\n');
    expect(hasNode(tree, 'RoleSpan')).toBe(false);
    expect(hasNode(tree, 'Highlight')).toBe(true);
  });

  test.each([
    ['A sentence.footnote:[A footnote that\nspans two lines.] And more.\n', 'Footnote', 11, 54],
    ['See link:https://x.org[a link\nlabel] now.\n', 'InlineMacro', 4, 36],
    ['x stem:[sqrt(4)\n= 2] y\n', 'InlineStem', 2, 20],
    ['x footnote:[a \\] b] y\n', 'Footnote', 2, 19],
    ['x footnote:[a https://x.org[b] c] y\n', 'Footnote', 2, 33],
    ['x footnote:[a xref:x[b] link:c[d]] y\n', 'Footnote', 2, 34],
    ['x footnote:[a kbd:[b] c] y\n', 'Footnote', 2, 21],
    ['x footnote:[a [b] c] y\n', 'Footnote', 2, 17],
    ['x link:a.html[A [b\\] c] y\n', 'InlineMacro', 2, 23],
  ])('%j holds a %s whose brackets Asciidoctor closes there', (source, node, from, to) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, node)).toEqual([{ from, to }]);
    expect(hasNode(tree, '⚠')).toBe(false);
  });

  test.each([
    ['[format=csv]\n|===\nName,*Role*\nA,B\n|===\n', 'CsvTableBlock'],
    ['[%header,format="csv"]\n|===\nName,Role\n|===\n', 'CsvTableBlock'],
    ['[format=tsv]\n|===\nName\tRole\n|===\n', 'CsvTableBlock'],
    ['[format=dsv]\n|===\nName:Role\n|===\n', 'DsvTableBlock'],
  ])('%j holds its data in a %s, as the format names it', (source, node) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, node)).toEqual([{ from: source.indexOf('|==='), to: source.length }]);
    expect(collectNodes(tree, 'TableCell')).toEqual([]);
    expect(hasNode(tree, '⚠')).toBe(false);
  });

  test('a `!===` table in an AsciiDoc cell is a nested table whose cells `!` separates', () => {
    const source = '|===\na|\n!===\n!*x* !y\n!===\n|===\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'TableBlock')).toEqual([{ from: 0, to: source.length }, { from: 8, to: 26 }]);
    expect(collectNodes(tree, 'TableCell')).toEqual([{ from: 13, to: 18 }, { from: 18, to: 21 }]);
    expect(collectNodes(tree, 'Bold')).toEqual([{ from: 14, to: 17 }]);
    expect(hasNode(tree, '⚠')).toBe(false);
  });

  test.each([
    [',===\na,b\n,===\n', ['DataCell a', 'DataCell b']],
    [',===\nName,Role\n\na,b\n,===\n', ['HeaderDataCell Name', 'HeaderDataCell Role', 'DataCell a', 'DataCell b']],
    [',===\nName,"Ro\nle"\n\na,b\n,===\n', ['DataCell Name', 'DataCell "Ro\nle"', 'DataCell a', 'DataCell b']],
    ['[cols="1,l,m"]\n,===\na,b\nc,d\n,===\n', ['DataCell a', 'LiteralDataCell b', 'MonospaceDataCell c', 'DataCell d']],
    ['[%header,cols="s,e"]\n:===\na:b\nc:d\n:===\n', ['HeaderDataCell a', 'HeaderDataCell b', 'StrongDataCell c', 'EmphasisDataCell d']],
    [',===\n"a, ""b"", c",d\n,===\n', ['DataCell "a, ""b"", c"', 'DataCell d']],
    [',===\na "b, c"\n,===\n', ['DataCell a "b', 'DataCell  c"']],
    [`:===\n${String.raw`a\:b:c`}\n:===\n`, [String.raw`DataCell a\:b`, 'DataCell c']],
    ['[format=tsv]\n|===\na, b\tc\t\n|===\n', ['DataCell a, b', 'DataCell c\t']],
    ['[format=csv,separator=;]\n|===\na,b;c\n|===\n', ['DataCell a,b', 'DataCell c']],
    [`[format=csv,separator=${String.raw`\t`}]\n|===\na,b\tc\n|===\n`, ['DataCell a,b', 'DataCell c']],
    ['[format=dsv]\n,===\na,b:c\n,===\n', ['DataCell a,b', 'DataCell c']],
    [',===\na,b\n// c, d\ne,f\n,===\n', ['DataCell a', 'DataCell b', 'DataCell e', 'DataCell f']],
  ])('%j splits into the cells Asciidoctor makes', (source, expected) => {
    expect(dataCells(source)).toEqual(expected);
    expect(hasNode(parseDocument(source), '⚠')).toBe(false);
  });

  test('an unclosed quote runs to the end of its table, not past it', () => {
    const source = ',===\na,"b\nc,d\n,===\n\n== Next\n';
    expect(dataCells(source)).toEqual(['DataCell a', 'DataCell "b\nc,d']);
    expect(hasNode(parseDocument(source), 'Heading1')).toBe(true);
  });

  test.each([
    ['|===\na|\n----\nq, so|r\n----\n|z\n|===\n', 'ListingBlock'],
    ['|===\na|\n[format=csv]\n!===\nq,b|r\n!===\n|z\n|===\n', 'CsvTableBlock'],
  ])('%j ends the block inside a cell where the separator ends the cell', (source, block) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, block)).toEqual([{ from: collectNodes(tree, block)[0].from, to: source.indexOf('|r') }]);
    expect(collectNodes(tree, 'TableCell').map(({ from }) => from)).toEqual([source.indexOf('|r'), source.indexOf('|z')]);
  });

  test.each(['|===\n|a |b\n// c | *d*\n|c |d\n|===\n', '|===\nl|a\n// c | *d*\nb |c\n|===\n', '|===\n// c | *d*\n|a |b\n|===\n'])(
    'a comment line in the table %j is a comment, a separator in it and all', (source) => {
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'CommentLine')).toEqual([{ from: source.indexOf('//'), to: source.indexOf('\n', source.indexOf('//')) + 1 }]);
      expect(hasNode(tree, 'Bold')).toBe(false);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

  test('a table after a data-format table is read by its own separator again', () => {
    const tree = parseDocument('[format=csv]\n|===\na,b\n|===\n\n|===\n|x |y\n|===\n');
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
  });

  test.each(['|', '!', ',', ':'])('a line that only starts with `%s===` is paragraph text, not a fence', (mark) => {
    const source = `Para *a\n${mark}=== x* y\nmore\n`;
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'Paragraph')).toEqual([{ from: 0, to: source.length }]);
    expect(collectNodes(tree, 'Bold')).toEqual([{ from: 5, to: 15 }]);
  });

  test('a span runs on over a paragraph line that starts with `|`, but never past a table cell', () => {
    expect(collectNodes(parseDocument('Para *a\n| b* c\n'), 'Bold')).toEqual([{ from: 5, to: 12 }]);
    expect(collectNodes(parseDocument('|===\n|*a\n|b* c\n|===\n'), 'Bold')).toEqual([]);
  });

  test('a lone `+` line ends a paragraph and opens the next one, as Asciidoctor reads it', () => {
    const tree = parseDocument('Para *b\n+\nmore* x\n');
    expect(collectNodes(tree, 'Paragraph')).toEqual([{ from: 0, to: 8 }, { from: 8, to: 18 }]);
    expect(collectNodes(tree, 'Bold')).toEqual([]);
  });

  test.each([
    'link:a.html[Guide] Title\n------------------------\n\nText\n',
    '*bold* Title\n------------\n\nText\n',
    '((idx)) Title\n-------------\n\nText\n',
    '+x+ Title\n---------\n\nText\n',
    'https://x.org Title\n-------------------\n\nText\n',
  ])('a two-line title opening with inline markup in %j stays a heading', (source) => {
    const tree = parseDocument(source);
    expect(hasNode(tree, 'SetextUnderline')).toBe(true);
    expect(hasNode(tree, 'ListingBlock')).toBe(false);
  });

  test.each([
    ['[source]\nlink:a.html[x] more\nline2\n', 'VerbatimParagraph'],
    ['[literal]\n*x* more\nline2\n', 'VerbatimParagraph'],
    ['[comment]\nstem:[x] helo\n', 'CommentParagraph'],
  ])('a styled paragraph opening with inline markup in %j is a %s', (source, node) => {
    const tree = parseDocument(source);
    expect(hasNode(tree, node)).toBe(true);
    expect(hasNode(tree, 'Paragraph')).toBe(false);
  });

  test('a `!===` line in a literal cell is its text', () => {
    const tree = parseDocument('|===\nl|code\n!===\nmore\n|===\n\nAfter\n');
    expect(hasNode(tree, '⚠')).toBe(false);
    expect(collectNodes(tree, 'TableBlock')).toHaveLength(1);
    expect(collectNodes(tree, 'Paragraph')).toEqual([{ from: 28, to: 34 }]);
  });

  test.each(['!*a\n|b* c\n', '!link:x[a\n|b]\n', '!((a\n|b))\n', '!+a\n|b+ c\n'])('a span in a nested cell holding %j ends at the outer cell', (cells) => {
    const tree = parseDocument(`|===\na|\n!===\n${cells}|===\n`);
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    for (const node of ['Bold', 'InlineMacro', 'IndexTerm', 'Passthrough']) expect(collectNodes(tree, node)).toEqual([]);
  });

  test('a styled paragraph in an AsciiDoc cell ends with the cell', () => {
    const tree = parseDocument('|===\na|\n[source]\n*foo* bar\n|next\n|===\n');
    expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 17, to: 27 }]);
    expect(collectNodes(tree, 'TableCell')).toEqual([{ from: 27, to: 33 }]);
  });

  test('a title or an admonition right under a definition on its term line ends it', () => {
    for (const line of ['NOTE: y* c', '.Usage x* y']) {
      const tree = parseDocument(`Term:: a *b\n${line}\n`);
      expect(collectNodes(tree, 'Bold')).toEqual([]);
      expect(collectNodes(tree, 'DescriptionList')).toEqual([{ from: 0, to: 12 }]);
    }
  });

  test.each([
    ['* a\n+\nNOTE: n\n+\nlast\n', 'AdmonitionNoteParagraph', { from: 6, to: 14 }],
    ['* a\n+\n.T\nPara\n+\nlast\n', 'BlockTitle', { from: 6, to: 9 }],
  ])('the line after a `+` in %j starts a block, here a %s', (source, node, range) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, node)).toEqual([range]);
    expect(collectNodes(tree, 'AttachedContinuation')).toEqual([{ from: 14, to: 16 }]);
  });

  test.each(['* a\n* bcd\n----\nq\n----\n', '* a\n\n* bcd\n----\nq\n----\n', 'x:: y\n. bcd\n----\nq\n----\n'])(
    'an item over a fence of its length in %j is no two-line title', (source) => {
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'ListingBlock')).toEqual([{ from: source.indexOf('----'), to: source.length }]);
      expect(hasNode(tree, 'Heading1')).toBe(false);
    });

  test.each(['99999999*|a |b\n', '|a |b\n999999*|c\n', '999999*|a\n'])('the cell count in %j costs no more than a table does', (rows) => {
    const started = performance.now();
    parseDocument(`|===\n${rows}|===\n`);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test.each(['9999999999', '99999999*', '9999999*a,1'])('a table of `cols="%s"` parses', (cols) => {
    expect(hasNode(parseDocument(`[cols="${cols}"]\n|===\n|a\n|===\n`), 'TableBlock')).toBe(true);
  });

  test('a two-line title after a list still is one', () => {
    expect(hasNode(parseDocument('* a\n\nbcd\n----\n\nText\n'), 'Heading1')).toBe(true);
  });

  test.each(['quote', 'verse', 'abstract', 'example', 'sidebar'])('a label opens no admonition in a [%s] paragraph', (style) => {
    const tree = parseDocument(`[${style}]\nNOTE: n\n`);
    expect(hasNode(tree, 'AdmonitionNoteParagraph')).toBe(false);
    expect(hasNode(tree, 'Paragraph')).toBe(true);
  });

  test('a verse keeps lines that look like list items', () => {
    expect(hasNode(parseDocument('[verse, Me]\n- Hello\n- Goodbye\n'), 'UnorderedListItem')).toBe(false);
    expect(hasNode(parseDocument('[quote, Me]\n- Hello\n- Goodbye\n'), 'UnorderedListItem')).toBe(true);
  });

  test.each(['stem', 'latexmath', 'asciimath'])('a [%s] line makes no math of a plain paragraph', (style) => {
    const tree = parseDocument(`[${style}]\nSome *bold* text\n`);
    expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
    expect(hasNode(tree, 'Bold')).toBe(true);
  });

  test.each([['image::a.png[]', 'BlockMacro'], ["'''", 'ThematicBreak'], ['<<<', 'PageBreak']])(
    'the line %s is the text of a listing or a verse, and of no other style', (line, node) => {
      for (const style of ['source', 'verse']) expect(hasNode(parseDocument(`[${style}]\n${line}\n`), node)).toBe(false);
      for (const style of ['pass', 'comment', 'quote']) expect(hasNode(parseDocument(`[${style}]\n${line}\n`), node)).toBe(true);
    });

  test.each(['== Hi\n----\ncode\n----\n', '## Hi\n----\ncode\n----\n'])('the title in %j keeps its marker over a fence of its length', (source) => {
    const tree = parseDocument(source);
    expect(hasNode(tree, 'Heading1')).toBe(true);
    expect(collectNodes(tree, 'ListingBlock')).toEqual([{ from: 6, to: source.length }]);
  });

  test.each([["'''", 'ThematicBreak'], ['* * *', 'ThematicBreak'], ['---', 'ThematicBreak'], ['<<<', 'PageBreak'], ['> quote', 'QuoteParagraph']])(
    'the line %s right under a definition or a `+` is a block', (line, node) => {
      expect(hasNode(parseDocument(`Term:: text\n${line}\n`), node)).toBe(true);
      expect(hasNode(parseDocument(`* a\n+\n${line}\n`), node)).toBe(true);
      expect(hasNode(parseDocument(`* a\n${line === '* * *' ? 'b' : line}\n`), node)).toBe(false);
    });

  test.each(['== T\n', '## T\n', 'Title\n-----\n'])('a discrete title %j is a heading inside a block and a list item', (title) => {
    for (const style of ['discrete', 'float']) {
      for (const [open, close] of [['****\n', '****\n'], ['* a\n+\n', ''], ['|===\na|\n', '|===\n']]) {
        expect(hasNode(parseDocument(`${open}[${style}]\n${title}${close}`), 'Heading1')).toBe(true);
      }
    }
    expect(hasNode(parseDocument(`****\n${title}****\n`), 'Heading1')).toBe(false);
  });

  test('a block macro ends the first line of an item, and is text below a second', () => {
    for (const first of ['* a\n', 'x:: y\n', 'x::\n']) {
      expect(hasNode(parseDocument(`${first}image::a.png[]\n`), 'BlockMacro')).toBe(true);
      expect(hasNode(parseDocument(`${first}more\nimage::a.png[]\n`), 'BlockMacro')).toBe(false);
    }
    expect(hasNode(parseDocument('* a\nmore\n\nimage::a.png[]\n'), 'BlockMacro')).toBe(true);
  });

  test('an indented paragraph is literal unless a style says otherwise', () => {
    expect(hasNode(parseDocument('[quote]\n  text\n'), 'VerbatimParagraph')).toBe(false);
    expect(hasNode(parseDocument('[.lead]\n  text\n'), 'VerbatimParagraph')).toBe(true);
    expect(collectNodes(parseDocument('* a\n+\n  text\n* b\n'), 'VerbatimParagraph')).toEqual([{ from: 6, to: 17 }]);
  });

  test.each(['  text', 'NOTE: text', '.Text', 'text'])('the line %j below a bare term and a blank line is its definition', (line) => {
    const source = `Term::\n\n${line}\n+\nmore\n`;
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'Paragraph')[0]).toEqual({ from: 8, to: 9 + line.length });
    expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
    expect(hasNode(tree, 'AttachedContinuation')).toBe(true);
  });

  // Each case: a document, and the text of the paragraph a list item holds, as Asciidoctor cuts it.
  test.each([
    ['* a\n+\nNOTE: hi\n* b\n* c\n', 'AdmonitionNoteParagraph', 'NOTE: hi\n', 3],
    ['* a\n+\npara\n* b\n', 'Continuation', 'para\n', 2],
    ['* a\n+\n\npara\n  * b\n', 'Paragraph', 'para\n', 2],
    ['* a\n+\n.T\npara\n* b\n', 'Paragraph', 'para\n', 2],
    ['* a\n** b\n+\npara\n* c\n', 'Continuation', 'para\n', 3],
    ['* a\n+\n[source]\npara\n* b\n', 'VerbatimParagraph', 'para\n', 2],
    ['* a\n+\n----\nx\n----\n+\npara\n* b\n', 'Paragraph', 'para\n', 2],
    ['* a\n+\n----\nx\n----\ntext\n* b\n', 'Paragraph', 'text\n', 2],
  ])('the next item of an open list ends the paragraph in %j', (source, node, text, items) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, node).map(({ from, to }) => source.slice(from, to))).toEqual([text]);
    expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(items);
  });

  test.each(['. c', '1. c', '** c', '- c', 'x:: c', '<1> c'])(
    'a paragraph a `+` attached runs on over `%s`, whose list is not open', (line) => {
      for (const [opening, node] of [['NOTE: para', 'AdmonitionNoteParagraph'], ['para', 'UnorderedListItem']]) {
        const source = `* a\n+\n${opening}\n${line}\n`;
        const from = node === 'UnorderedListItem' ? 0 : 6;
        expect(collectNodes(parseDocument(source), node)).toEqual([{ from, to: source.length }]);
      }
    });

  // Each case: a document, the node of the indented or attributed block, and its text.
  test.each([
    ['a:: b\n+\n  t\nc:: d\n', 'VerbatimParagraph', '  t\n'],
    ['a:: b\n\n  t\nc:: d\n', 'VerbatimParagraph', '  t\n'],
    ['a:: b\n+\n  t\n* d\n', 'VerbatimParagraph', '  t\n* d\n'],
    ['* a\n+\n  t\n* b\n', 'VerbatimParagraph', '  t\n* b\n'],
    ['* a\n+\n....\nx\n....\n  t\n* b\n', 'VerbatimParagraph', '  t\n'],
    ['a:: b\n[NOTE]\nx\nc:: d\n', 'Paragraph', 'x\nc:: d\n'],
    ['a:: b\n[source]\nx\nc:: d\n', 'VerbatimParagraph', 'x\nc:: d\n'],
    ['a:: b\n[source]\nc:: d\n', 'VerbatimParagraph', 'c:: d\n'],
    ['a:: b\n+\n[NOTE]\nx\nc:: d\n', 'Paragraph', 'x\n'],
    ['* a\n[NOTE]\nx\n. c\n* b\n', 'Paragraph', 'x\n. c\n'],
    ['* a\n[.lead]\nx\n. c\n* b\n', 'Paragraph', 'x\n'],
    ['* a\nx:: b\n[NOTE]\ny\n* c\n', 'Paragraph', 'y\n'],
  ])('in %j the %s ends where Asciidoctor ends it', (source, node, text) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, node).map(({ from, to }) => source.slice(from, to))).toEqual([text]);
  });

  test('a list below attribute lines nests in the entry above', () => {
    expect(collectNodes(parseDocument('a:: b\n[loweralpha]\n. c\nd:: e\n'), 'DescriptionList')).toHaveLength(2);
  });

  test('the marker of a list outside an attached block is text inside it', () => {
    const source = '* a\n+\n====\n. x\n+\ny\n* z\n====\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'OrderedListItem').map(({ from, to }) => source.slice(from, to))).toEqual(['. x\n+\ny\n* z\n']);
    expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(1);
  });

  test.each([
    ['1. a\n+\npara\n2. b\n', 'OrderedListItem', 2],
    ['a. a\n+\npara\nb. b\n', 'OrderedListItem', 2],
    ['i) a\n+\npara\nii) b\n', 'OrderedListItem', 2],
    ['I) a\n+\npara\nii) b\n', 'OrderedListItem', 1],
    ['<1> a\n+\npara\n<2> b\n', 'CalloutListItem', 2],
    ['a:: b\n+\npara\nc:: d\n', 'DescriptionList', 2],
    ['a:: b\n+\npara\nc;; d\n', 'DescriptionList', 1],
    ['a:: b\nNOTE: hi\nc;; d\n', 'DescriptionList', 2],
  ])('%j holds, of %s, %i', (source, node, count) => {
    expect(collectNodes(parseDocument(source), node)).toHaveLength(count);
  });

  test.each(['  * cost:: 5\nNOTE: x\n', '<1> foo:: bar\nNOTE: x\n', '  * cost:: 5\n:a: 1\nmore\n'])(
    'the text of the item %j is no definition, whatever `::` it holds', (source) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, 'AdmonitionNoteParagraph')).toBe(false);
      expect(hasNode(tree, 'AttributeEntry')).toBe(false);
      expect(hasNode(tree, 'Continuation')).toBe(true);
    });

  test.each(['[caption="Use format=csv here"]', '[format=CSV]', "[title='a, format=csv']"])('%s leaves a table its `|` cells', (line) => {
    const tree = parseDocument(`${line}\n|===\n|a b |c d\n|===\n`);
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
  });

  test('a caption that names `cols` or `separator` sets neither', () => {
    const tree = parseDocument('[caption="x cols=1l separator=! y"]\n|===\n|a |b\n|===\n');
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    expect(hasNode(tree, 'LiteralTableCell')).toBe(false);
  });

  test('an attribute entry right under a definition on its term line is dropped from its text', () => {
    const tree = parseDocument('Term:: text *b\n:a: 1\n:b: 2* x\nmore\n');
    expect(collectNodes(tree, 'AttributeEntry')).toEqual([{ from: 15, to: 21 }, { from: 21, to: 30 }]);
    expect(collectNodes(tree, 'DescriptionList')).toEqual([{ from: 0, to: 35 }]);
    expect(collectNodes(tree, 'Bold')).toEqual([]);
    expect(hasNode(parseDocument('Term:: text\n:a: 1\nNOTE: n\n'), 'AdmonitionNoteParagraph')).toBe(true);
  });

  test.each([
    ['2+|wide', { from: 27, to: 35 }, 'TableCell'],
    ['a|next', { from: 27, to: 34 }, 'AsciidocTableCell'],
  ])('a styled paragraph in a cell leaves %j its specifier', (cell, range, node) => {
    const tree = parseDocument(`|===\na|\n[source]\ncode here\n${cell}\n|===\n`);
    expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 17, to: 27 }]);
    expect(collectNodes(tree, node)).toContainEqual(range);
  });

  test('once a definition runs on, or starts under its term, such a line is its text', () => {
    expect(collectNodes(parseDocument('Term::\na *b\nNOTE: y* c\n'), 'Bold')).toHaveLength(1);
    expect(collectNodes(parseDocument('Term:: a\nplain *b\nNOTE: y* c\n'), 'Bold')).toHaveLength(1);
    expect(collectNodes(parseDocument('Term:: a *b\n== c* d\n'), 'Bold')).toHaveLength(1);
  });

  test('an edit above a long list item leaves its continuation as a full parse reads it', () => {
    const filler = `====\n${'Example text here.\n'.repeat(50)}====\n\n`;
    const document = `${filler}* i\n${'more text of the item\n'.repeat(60)}\n+\n====\nx\n====\n\nEnd.\n`;
    const edited = document.slice(0, 10) + document.slice(12);
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(parser.parse(document)),
      [{ fromA: 10, toA: 12, fromB: 10, toB: 10 }]);
    expect(parser.parse(edited, fragments).toString()).toBe(parser.parse(edited).toString());
  });

  test('an index term never runs past its cell', () => {
    const tree = parseDocument('|===\n|a ((x\n|b)) c\n|===\n');
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    expect(hasNode(tree, 'IndexTerm')).toBe(false);
  });

  test('a cell of the outer table ends a nested table left open', () => {
    const tree = parseDocument('|===\na|\n!===\n!a\n|b\n|===\n\nAfter\n');
    expect(collectNodes(tree, 'TableBlock')).toHaveLength(2);
    expect(collectNodes(tree, 'TableCell')).toHaveLength(2);
    expect(collectNodes(tree, 'Paragraph')).toEqual([{ from: 25, to: 31 }]);
  });

  test('a span opened in a block inside a cell ends at the cell separator', () => {
    const tree = parseDocument('|===\na|\n====\ntext *open\n|next* cell\n|===\n');
    expect(collectNodes(tree, 'Bold')).toEqual([]);
    expect(collectNodes(tree, 'AsciidocTableCell').length + collectNodes(tree, 'TableCell').length).toBe(2);
  });

  test('a macro of a name Asciidoctor does not know closes only on its own line', () => {
    expect(collectNodes(parseDocument('a foo:bar[baz speling\nqux] end\n'), 'InlineMacro')).toEqual([]);
    expect(collectNodes(parseDocument('See image:a.png[a\nlabel] end\n'), 'InlineMacro')).toHaveLength(1);
  });

  test.each([
    '|===\na|link:x[label\n|next]\n|===\n',
    '|===\n|link:x[label\n|next]\n|===\n',
    '|===\na|footnote:[label\n|next]\n|===\n',
    '|===\n|a footnote:[label\n|next]\n|===\n',
    '|===\na|\nlink:x[label\n|next]\n|===\n',
    '|===\na|\nfootnote:[label\n|next]\n|===\n',
    '|===\n|first\nlink:x[label\n|next]\n|===\n',
  ])('a macro in %j never closes past its cell', (source) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'InlineMacro')).toEqual([]);
    expect(collectNodes(tree, 'Footnote')).toEqual([]);
    expect(collectNodes(tree, 'TableCell').length + collectNodes(tree, 'AsciidocTableCell').length).toBe(2);
  });

  test('a block title after a list continuation titles the attached block, not the item text', () => {
    const source = '* item\n+\n.Title\n----\ncode\n----\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'BlockTitle')).toEqual([{ from: 9, to: 16 }]);
    expect(collectNodes(tree, 'ListingBlock')).toEqual([{ from: 16, to: 31 }]);
  });

  test.each([
    ['* item\n+\n----\ncode\n----\n+\nAttached.\n', 24],
    ['* item\n+\n.T\n[source]\n====\nex\n====\n+\nAttached.\n', 34],
    ['* a\n+\n----\nx\n----\n+\n....\ny\n....\n+\nAttached.\n', 32],
    ['* item\n+\nPara one\n+\n----\nx\n----\n+\nAttached.\n', 32],
    ['* item\n+\n----\nx\n----\n+\nText\n+\nMore\n', 28],
    ['* item\n+\n----\nx\n----\nText\n+\nMore\n', 26],
    ['* item\n+\n----\nx\n----\n\n+\nText\n', 22],
    ['* item\n+\n----\nx\n----\nText\n\n+\nMore\n', 27],
    ['* a\n+\n[NOTE]\n====\nx\n====\n+\nz\n', 25],
    ['* a\n+\n[mermaid]\n----\nx\n----\n+\nz\n', 28],
    ['* a\n\n  $ cmd\n+\nText\n', 13],
    ['* a\n+\n----\nx\n----\n\n  $ cmd\n+\nText\n', 27],
    ['* item\n+\n----\nx\n----\n// c\n+\nsecond\n', 26],
    ['* item\n+\n:n: v\n----\ny\n----\n+\nlast\n', 27],
    ['* item\n+\n\nText\n+\nlast\n', 15],
    ['* a\n+\nimage::x[]\n.T\nimage::y[]\n+\nText\n', 31],
    ['* a\n+\n----\nc\n----\n[NOTE]\nPara\n+\nText\n', 30],
    ['* a\n\nifndef::x[]\n+\nText\nendif::[]\n', 17],
    ['* a\n+\n\n----\nc\n----\n+\nText\n', 19],
    ['* item\nifndef::x[]\n+\nsecond\nendif::[]\n', 19],
    ['* item\n+\nifndef::x[]\n----\nx\n----\nendif::[]\n+\nsecond\n', 43],
  ])('a `+` after a block attached to a list item in %j attaches the next one too', (source, from) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'AttachedContinuation').at(-1)).toEqual({ from, to: from + 2 });
    expect(hasNode(tree, '⚠')).toBe(false);
  });

  test.each([
    ['* item\n+\n', ''],
    ['* item\n+\n', 'item\n+\n'],
    ['item\n+\n', '* item\n+\n'],
  ])('an edit far above a `+` replacing %j by %j re-reads whether it continues a list item', (before, after) => {
    const filler = 'Lorem ipsum dolor sit amet.\n\n'.repeat(200);
    const document = `${filler}${before}----\n${'code line\n'.repeat(400)}----\n+\nText\n${filler}`;
    const from = filler.length;
    const edited = document.slice(0, from) + after + document.slice(from + before.length);
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(parser.parse(document)),
      [{ fromA: from, toA: from + before.length, fromB: from, toB: from + after.length }]);
    expect(collectNodes(parser.parse(edited, fragments), 'AttachedContinuation'))
      .toEqual(collectNodes(parser.parse(edited), 'AttachedContinuation'));
  });

  test('a `+` after a blank line under a list item still attaches the next block, as Asciidoctor reads it', () => {
    const source = '* item\n\n+\n----\nx\n----\n+\nText\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'AttachedContinuation')).toEqual([{ from: 8, to: 10 }, { from: 22, to: 24 }]);
    expect(collectNodes(tree, 'Paragraph')).toEqual([{ from: 24, to: source.length }]);
  });

  test.each([
    '----\ncode\n----\n+\nAttached.\n',
    'Para\n\n+\nAttached.\n',
    'Para\n+\nmore\n',
    'Para\n\n+\n----\nx\n----\n+\nText\n',
    '----\n* not a list\n----\nText\n+\nMore\n',
    '----\nkey:: value\n----\nText\n+\nMore\n',
    '* item\n+\n----\nx\n----\n....\ny\n....\n+\nText\n',
    '* item\n\nPara\n+\nmore\n',
    '* a\n\n// c\n+\nText\n',
    '* a\n\n[source]\ncmd\n+\nText\n',
    '* item\n+\n// c\n----\nx\n----\n+\nlast\n',
    '* item\n+\n\n\n----\nx\n----\n+\nlast\n',
    '* item\n+\n\n\nText\n+\nlast\n',
    '* item\n+\n.T\n// c\n----\ny\n----\n+\nlast\n',
    '* a\n+\n----\nc\n----\n\n// c\n+\nText\n',
    "* a\n+\n----\nx\n----\n'''\n\nPara\n\n+\nText\n",
  ])('a `+` line in %j that no list item owns is paragraph text', (source) => {
    expect(collectNodes(parseDocument(source), 'AttachedContinuation')).toEqual([]);
  });

  test('an index term shows its text, a concealed one is hidden', () => {
    const source = 'Index ((Big Cats)) and (((cats,lions))) Lions.\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'IndexTerm')).toEqual([{ from: 6, to: 18 }]);
    expect(collectNodes(tree, 'ConcealedIndexTerm')).toEqual([{ from: 23, to: 39 }]);
  });

  test('a cross reference label may hold commas', () => {
    const source = 'See <<sec,Installing, configuring>> now.\n';
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'XrefLabel')).toEqual([{ from: 10, to: 33 }]);
    expect(hasNode(tree, '⚠')).toBe(false);
  });

  test('a +++ passthrough may close on the next line of its paragraph', () => {
    expect(collectNodes(parseDocument('Start +++a\nb+++ end.\n'), 'Passthrough')).toEqual([{ from: 6, to: 15 }]);
  });

  describe('A bare URL', () => {
    test.each([
      ['Visit https://x.org/a. Then', 'https://x.org/a'],
      ['Then (https://x.org/b) and', 'https://x.org/b'],
      ['and https://x.org/c, ok', 'https://x.org/c'],
      ['so https://x.org/d?! ok', 'https://x.org/d'],
      ['see <https://x.org/e> ok', 'https://x.org/e'],
      ['open file:///tmp/x now', 'file:///tmp/x'],
    ])('in %j is %s', (line, url) => {
      const source = `${line}\n`;
      const tree = parseDocument(source);
      const from = source.indexOf(url);
      expect(collectNodes(tree, 'Link')).toEqual([{ from, to: from + url.length }]);
    });

    test('glued to a word or a colon is text', () => {
      expect(hasNode(parseDocument('xhttps://x.org y\n'), 'Link')).toBe(false);
      expect(hasNode(parseDocument('a:https://x.org y\n'), 'Link')).toBe(false);
    });

    test('in a table cell starts after the separator', () => {
      const tree = parseDocument('|===\n|https://x.org|b\n|===\n');
      expect(collectNodes(tree, 'Link')).toEqual([{ from: 6, to: 19 }]);
    });
  });

  describe('DescriptionList', () => {
    // Asciidoctor finds the term on the raw line, then renders it with the inline markup a
    // paragraph gets, so the term is inline text up to its separator.
    test.each([
      ['*Bold* term:: definition\n', 'Bold'],
      ['{product} name:: definition\n', 'AttributeReference'],
      ['<<install>>:: See install.\n', 'CrossReference'],
      ['<<install,Installing>>:: See install.\n', 'CrossReference'],
      ['https://example.org[Site]:: definition\n', 'InlineMacro'],
      ['footnote:[A note.] Term:: definition\n', 'Footnote'],
      ['link:a.html[A page]:: definition\n', 'InlineMacro'],
      ['`code`:: definition\n', 'Monospace'],
    ])('the term of %j holds a %s', (source, inner) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, 'DescriptionList')).toBe(true);
      expect(namesInside(tree, 'DescTerm')).toContain(inner);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('a bare URL in a term ends at the separator', () => {
      const tree = parseDocument('https://example.org:: The site\n');
      expect(collectNodes(tree, 'Link')).toEqual([{ from: 0, to: 19 }]);
      expect(collectNodes(tree, 'DescTerm')).toEqual([{ from: 0, to: 21 }]);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('the term ends at the first separator, and a longer colon run starts it further in', () => {
      const source = 'a::b c:: d\nx::::: y\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'DescTerm')).toEqual([{ from: 0, to: 8 }, { from: 11, to: 17 }]);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('recognises term:: definition standard description list', () => {
      const tree = parseDocument('CPU:: The central processing unit\n');
      expect(hasNode(tree, 'DescriptionList')).toBe(true);
    });

    test('recognises term::: triple-colon description list', () => {
      const tree = parseDocument('term::: definition\n');
      expect(hasNode(tree, 'DescriptionList')).toBe(true);
    });

    test('recognises `Term;; Detail` semicolon description list', () => {
      const tree = parseDocument('Term;; Detail\n');
      expect(hasNode(tree, 'DescriptionList')).toBe(true);
    });

    // Asciidoctor's term is any text before the first separator that a space or the line end follows.
    test.each([
      ['Term one::', 'Term one::'],
      ['What is it?:: answer', 'What is it?::'],
      ['`code`:: def', '`code`::'],
      ['Term with *bold*:: def', 'Term with *bold*::'],
      ['  Indented term:: def', '  Indented term::'],
      ['a::b c:: d', 'a::b c::'],
      ['Term:::: four', 'Term::::'],
      ['Term::::: five', 'Term:::::'],
      ['x ;; y', 'x ;;'],
    ])('%j is a description-list entry whose term is %j', (line, term) => {
      const source = `${line}\n`;
      const terms = collectNodes(parseDocument(source), 'DescTerm');
      expect(terms.map((node) => source.slice(node.from, node.to))).toEqual([term]);
    });

    test.each(['CPU::not a term', 'See image::a.png[] here', 'Para line'])('%j is not a description-list entry', (line) => {
      expect(hasNode(parseDocument(`${line}\n`), 'DescriptionList')).toBe(false);
    });

    test('a term-shaped line inside a paragraph is paragraph text', () => {
      expect(hasNode(parseDocument('Para\nTerm:: def\n'), 'DescriptionList')).toBe(false);
    });
  });

  // ── Tables ───────────────────────────────────────────────────────────────────

  describe('TableBlock', () => {
    test('recognises |=== delimited table', () => {
      const tree = parseDocument('|===\n| Col1 | Col2\n| a | b\n|===\n');
      expect(hasNode(tree, 'TableBlock')).toBe(true);
    });

    test('spans the full table when a blank line separates header from body rows', () => {
      // |===\n        offsets 0-4
      // |H1 |H2\n    offsets 5-12
      // \n            offset  13 (blank line — header/body separator)
      // |C1 |C2\n    offsets 14-21
      // |===\n        offsets 22-26
      const document = '|===\n|H1 |H2\n\n|C1 |C2\n|===\n';
      const tree = parseDocument(document);
      const blocks = collectNodes(tree, 'TableBlock');
      expect(blocks).toHaveLength(1);
      // Body row starts at offset 14; the TableBlock node must cover that position.
      expect(nodeAt(tree, 'TableBlock', 15)).toBe(true);
    });

    test('an empty cell is a row, not a parse error', () => {
      const tree = parseDocument('|===\n|Memory\n|2 GiB\n|\n\n|Disk\n|===\n');
      expect(hasNode(tree, '⚠')).toBe(false);
      expect(collectNodes(tree, 'TableBlock')).toHaveLength(1);
    });

    // A cell's text starts right after its `|` separator, so Asciidoctor reads a mark there as the
    // start of a constrained span exactly as at the start of a line.
    test.each([
      ['Monospace', '|`journal.retention_days` |c\n', 1],
      ['Monospace', '| a |`segment.size` and more\n', 5],
      ['Bold', '|*strong* |c\n', 1],
      ['Italic', '| a |_emphasis_\n', 5],
    ])('a %s span opening a cell right after its separator is recognised', (node, row, at) => {
      const tree = parseDocument(`|===\n${row}|===\n`);
      expect(nodeAt(tree, node, '|===\n'.length + at)).toBe(true);
    });
  });

  // `[[id]]` (or `[[id, reftext]]`) alone on a line is a block anchor: block metadata, like a
  // `[#id]` attribute line. Read as a paragraph, it absorbed the block title and the attribute line
  // below it, so `[cols=…]` and `.Title` reached the checker as prose.
  describe('BlockAnchor', () => {
    test('a block anchor above a titled table leaves the title and cols line to their own nodes', () => {
      const source = '[[settings-table]]\n.Common settings\n[cols="3,1,4",options="header"]\n|===\n|a |b\n|===\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'BlockAnchor')).toEqual([{ from: 0, to: '[[settings-table]]\n'.length }]);
      expect(hasNode(tree, 'BlockTitle')).toBe(true);
      expect(hasNode(tree, 'TableCols')).toBe(true);
      expect(hasNode(tree, 'TableBlock')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a block anchor with reference text above a heading', () => {
      const tree = parseDocument('[[install,Installing]]\n== Installation\n');
      expect(hasNode(tree, 'BlockAnchor')).toBe(true);
      expect(hasNode(tree, 'Heading1')).toBe(true);
    });

    test.each([
      ['an id starting with a non-ASCII letter', '[[Übersicht]]\n== Übersicht\n'],
      ['reference text holding brackets', '[[intro,The [first] part]]\n== Intro\n'],
    ])('a block anchor with %s', (_label, source) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, 'BlockAnchor')).toBe(true);
      expect(hasNode(tree, 'Heading1')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('an anchor followed by text on the same line is an inline anchor in a paragraph', () => {
      const tree = parseDocument('[[here]]Some text.\n');
      expect(hasNode(tree, 'BlockAnchor')).toBe(false);
      expect(hasNode(tree, 'InlineAnchor')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(true);
    });

    test('a bibliography anchor alone on a line is not a block anchor', () => {
      expect(hasNode(parseDocument('[[[ref1]]]\n'), 'BlockAnchor')).toBe(false);
    });

    test('an id that starts with a digit is not a block anchor', () => {
      expect(hasNode(parseDocument('[[1abc]]\n'), 'BlockAnchor')).toBe(false);
    });

    test('a block anchor under a paragraph ends the paragraph, as Asciidoctor reads it', () => {
      const tree = parseDocument('Some text.\n[[an-anchor]]\n');
      expect(hasNode(tree, 'BlockAnchor')).toBe(true);
      expect(hasNode(tree, 'ParagraphContinuation')).toBe(false);
    });

    test('a block anchor inside a listing block is verbatim', () => {
      const tree = parseDocument('----\n[[id]]\n----\n');
      expect(hasNode(tree, 'BlockAnchor')).toBe(false);
      expect(hasNode(tree, 'ListingBlock')).toBe(true);
    });
  });

  // ── Admonitions ──────────────────────────────────────────────────────────────

  describe('AdmonitionParagraph', () => {
    test('recognises NOTE: admonition paragraph', () => {
      const tree = parseDocument('NOTE: Pay attention here\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionNoteParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('recognises TIP: admonition paragraph', () => {
      const tree = parseDocument('TIP: A useful hint\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionTipParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('recognises WARNING: admonition paragraph', () => {
      const tree = parseDocument('WARNING: Be careful\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionWarningParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('recognises IMPORTANT: admonition paragraph', () => {
      const tree = parseDocument('IMPORTANT: Must do this\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionImportantParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('recognises CAUTION: admonition paragraph', () => {
      const tree = parseDocument('CAUTION: Watch out\n');
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') || hasNode(tree, 'AdmonitionCautionParagraph');
      expect(hasAdmon).toBe(true);
    });
  });

  describe('AdmonitionBlock', () => {
    test('recognises [NOTE] block-style admonition', () => {
      const tree = parseDocument('[NOTE]\n====\nThis is a note block\n====\n');
      const hasAdmon = hasNode(tree, 'AdmonitionBlock') || hasNode(tree, 'AdmonitionNoteBlock');
      expect(hasAdmon).toBe(true);
    });

    test('recognises [WARNING] block-style admonition', () => {
      const tree = parseDocument('[WARNING]\n====\nDanger!\n====\n');
      const hasAdmon = hasNode(tree, 'AdmonitionBlock') || hasNode(tree, 'AdmonitionWarningBlock');
      expect(hasAdmon).toBe(true);
    });
  });

  // ── Complex document ──────────────────────────────────────────────────────────

  describe('Complex document', () => {
    const complexDocument = `= My Document
:author: Jane Doe
:version: 1.0

== Introduction

This is *bold* and _italic_ and \`monospace\` text.

Version {version} was released.

See <<intro>> for details.

=== Lists

. First
. Second

* Bullet one
* Bullet two

* [ ] Todo item
* [x] Done item

CPU:: Processing unit

|===
| Name | Value
| CPU  | Fast
|===

NOTE: Pay attention here

// This is a comment

////
Block comment
////

----
code block
----

====
example block
====
`;

    test('complex document parses without throwing', () => {
      expect(() => parseDocument(complexDocument)).not.toThrow();
    });

    test('complex document contains DocumentTitle', () => {
      expect(hasNode(parseDocument(complexDocument), 'DocumentTitle')).toBe(true);
    });

    test('complex document contains AttributeEntry nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'AttributeEntry')).toBe(true);
    });

    test('complex document contains Heading1 nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'Heading1')).toBe(true);
    });

    test('complex document contains Bold nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'Bold')).toBe(true);
    });

    test('complex document contains Italic nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'Italic')).toBe(true);
    });

    test('complex document contains Monospace nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'Monospace')).toBe(true);
    });

    test('complex document contains AttributeReference nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'AttributeReference')).toBe(true);
    });

    test('complex document contains CrossReference nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'CrossReference')).toBe(true);
    });

    test('complex document contains OrderedListItem nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'OrderedListItem')).toBe(true);
    });

    test('complex document contains UnorderedListItem nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'UnorderedListItem')).toBe(true);
    });

    test('complex document contains CheckDoneItem or CheckTodoItem nodes', () => {
      const tree = parseDocument(complexDocument);
      expect(hasNode(tree, 'CheckDoneItem') || hasNode(tree, 'CheckTodoItem')).toBe(true);
    });

    test('complex document contains DescriptionList nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'DescriptionList')).toBe(true);
    });

    test('complex document contains TableBlock nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'TableBlock')).toBe(true);
    });

    test('complex document contains AdmonitionParagraph nodes', () => {
      const tree = parseDocument(complexDocument);
      const hasAdmon = hasNode(tree, 'AdmonitionParagraph') ||
        hasNode(tree, 'AdmonitionNoteParagraph') || hasNode(tree, 'AdmonitionTipParagraph') ||
        hasNode(tree, 'AdmonitionWarningParagraph') || hasNode(tree, 'AdmonitionImportantParagraph') ||
        hasNode(tree, 'AdmonitionCautionParagraph');
      expect(hasAdmon).toBe(true);
    });

    test('complex document contains CommentLine nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'CommentLine')).toBe(true);
    });

    test('complex document contains CommentBlock nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'CommentBlock')).toBe(true);
    });

    test('complex document contains ListingBlock nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'ListingBlock')).toBe(true);
    });

    test('complex document contains ExampleBlock nodes', () => {
      expect(hasNode(parseDocument(complexDocument), 'ExampleBlock')).toBe(true);
    });
  });

  // ── Checkbox markers ──────────────────────────────────────────────────────────
  describe('Checklist markers', () => {
    test.each([['* [ ] todo\n', 'CheckTodoItem'], ['* [x] done\n', 'CheckDoneItem'], ['* [X] done\n', 'CheckDoneItem'], ['* [*] done\n', 'CheckDoneItem']])(
      'recognises %j as a %s',
      (input, nodeName) => {
        expect(hasNode(parseDocument(input), nodeName)).toBe(true);
      },
    );

    test('the checked `[*]` marker does not open inline Bold', () => {
      const tree = parseDocument('* [*] some text\n');
      expect(hasNode(tree, 'CheckDoneItem')).toBe(true);
      expect(hasNode(tree, 'Bold')).toBe(false);
    });

    test('dash checklist `- [*] ` is recognised', () => {
      expect(hasNode(parseDocument('- [*] done\n'), 'CheckDoneItem')).toBe(true);
    });
  });

  // ── List / description continuation ────────────────────────────────────────────
  describe('Principal-text continuation', () => {
    test('a wrapped ordered list item absorbs the next line as Continuation', () => {
      const tree = parseDocument('. part of list\nstill part of list\n');
      expect(collectNodes(tree, 'Continuation').length).toBe(1);
      // The second line belongs to the OrderedListItem, not a standalone Paragraph.
      expect(nodeAt(tree, 'OrderedListItem', 20)).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a wrapped unordered list item absorbs the next line', () => {
      const tree = parseDocument('* part of list\nstill part of list\n');
      expect(nodeAt(tree, 'UnorderedListItem', 20)).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a wrapped checklist item absorbs the next line', () => {
      const tree = parseDocument('* [x] part\nstill part\n');
      expect(nodeAt(tree, 'CheckDoneItem', 13)).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a wrapped description list entry absorbs the next line', () => {
      const tree = parseDocument('Title:: part of description\nstill part of description\n');
      // Description continuations use a distinct node so they inherit the label colour.
      expect(collectNodes(tree, 'DescriptionContinuation').length).toBe(1);
      expect(nodeAt(tree, 'DescriptionList', 35)).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a blank line ends the continuation', () => {
      const tree = parseDocument('. item\ncontinued\n\nA new paragraph.\n');
      expect(collectNodes(tree, 'Continuation').length).toBe(1);
      // The text after the blank line is its own Paragraph, not part of the list item.
      expect(hasNode(tree, 'Paragraph')).toBe(true);
    });

    test('plain consecutive paragraph lines do NOT produce Continuation nodes', () => {
      const tree = parseDocument('Just a paragraph.\nSecond line.\n');
      expect(hasNode(tree, 'Continuation')).toBe(false);
    });
  });

  // ── Indented list markers ───────────────────────────────────────────────────────
  describe('Leading-whitespace list markers', () => {
    test.each([
      [' * indented unordered\n', 'UnorderedListItem'],
      ['  . indented ordered\n', 'OrderedListItem'],
      ['  1. indented numbered\n', 'OrderedListItem'],
    ])('recognises %j as %s', (input, nodeType) => {
      expect(hasNode(parseDocument(input), nodeType)).toBe(true);
    });

    test(String.raw`recognises "  * [x] indented checklist\n" as CheckDoneItem`, () => {
      expect(hasNode(parseDocument('  * [x] indented checklist\n'), 'CheckDoneItem')).toBe(true);
    });

    test('an indented list item still absorbs its continuation line', () => {
      const tree = parseDocument(' * part of list\nstill part of list\n');
      expect(nodeAt(tree, 'UnorderedListItem', 20)).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('indented plain text is not mistaken for a list', () => {
      expect(hasNode(parseDocument('   just indented text\n'), 'UnorderedListItem')).toBe(false);
    });
  });

  // ── Block constructs only at a block boundary ───────────────────────────────────
  describe('Mid-paragraph markers are plain text', () => {
    test('heading/list markers after a paragraph line are paragraph continuation, not blocks', () => {
      const tree = parseDocument('a line\n== This is not a title yet\nanother line\n. this is not a list yet\n');
      expect(hasNode(tree, 'Heading1')).toBe(false);
      expect(hasNode(tree, 'Heading2')).toBe(false);
      expect(hasNode(tree, 'OrderedListItem')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
      expect(collectNodes(tree, 'ParagraphContinuation').length).toBe(3);
    });

    test('a heading IS recognised at a block boundary (after a blank line)', () => {
      expect(hasNode(parseDocument('para\n\n== Real Title\n'), 'Heading1')).toBe(true);
    });

    test('a list item after a paragraph line stays paragraph text', () => {
      const tree = parseDocument('para\n* item\n');
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
      expect(nodeAt(tree, 'Paragraph', 8)).toBe(true);
    });

    test('consecutive list items are still siblings (the list started as a list)', () => {
      expect(collectNodes(parseDocument('* one\n* two\n'), 'UnorderedListItem').length).toBe(2);
    });
  });

  // ── Delimited-block bodies are verbatim ─────────────────────────────────────

  // A delimited block's body is verbatim: a line inside it that LOOKS like a block construct is
  // sample text, not a construct. The external tokenizer used to emit a block token there anyway,
  // handing the parser a token `blockBody` cannot shift. It error-recovered by closing the block at
  // the opening fence and re-reading the CLOSING fence as the opening of a NEW block that ran to EOF
  // — so every line after the block was swallowed as body text of a block that never closes and was
  // silently never spell/grammar checked. `acceptBlockToken` now gates each branch on
  // `Stack.canShift`, so these lines fall through to the grammar's `rawBodyLine` instead.
  describe('A verbatim style over a paragraph or open block makes it verbatim', () => {
    test.each([
      ['[source,bash]'], ['[listing]'], ['[literal]'], ['[pass]'],
    ])('%s over a paragraph', (line) => {
      const tree = parseDocument(`${line}\ntidectl flow list --sort lag\nsecond line\n\nProse below.\n`);
      expect(collectNodes(tree, 'VerbatimParagraph')).toHaveLength(1);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(1);
    });

    test('a style survives a title, an anchor and a blank line between it and the paragraph', () => {
      const tree = parseDocument('[source]\n.Title\n[[x]]\n\ncode here\n\nProse.\n');
      expect(collectNodes(tree, 'VerbatimParagraph')).toHaveLength(1);
      expect(hasNode(tree, 'BlockTitle')).toBe(true);
    });

    test('a verbatim style over an open block covers it to its closing fence', () => {
      const source = '[source,python]\n--\nprint(1)\n\nprint(2)\n--\n\nProse.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 16, to: source.indexOf('\n\nProse') + 1 }]);
      expect(hasNode(tree, 'OpenBlock')).toBe(false);
    });

    test('[comment] over a paragraph or open block is a comment', () => {
      expect(collectNodes(parseDocument('[comment]\nsome sectoin text\n\nProse.\n'), 'CommentParagraph')).toHaveLength(1);
      expect(collectNodes(parseDocument('[comment]\n--\nhidden\n--\n\nProse.\n'), 'CommentParagraph')).toHaveLength(1);
    });

    test('a prose style leaves the paragraph prose', () => {
      const tree = parseDocument('[verse]\nA line of verse.\n');
      expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
      expect(hasNode(tree, 'Paragraph')).toBe(true);
    });

    test.each([
      ['[source]'], ['[literal]'], ['[comment]'], ['[pass]'],
    ])('%s over a section title leaves the section title', (line) => {
      const tree = parseDocument(`${line}\n== Usage\n\nProse.\n`);
      expect(hasNode(tree, 'Heading1')).toBe(true);
      expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
      expect(hasNode(tree, 'CommentParagraph')).toBe(false);
    });

    test.each([
      ['* item'], ['. item'], ['1. item'], ['Term:: definition'], ['<1> callout'],
    ])('a verbatim style over %s keeps the lines verbatim', (body) => {
      const tree = parseDocument(`[source]\n${body}\n\nProse.\n`);
      expect(collectNodes(tree, 'VerbatimParagraph')).toHaveLength(1);
    });

    test.each([
      ['[comment]', '* item', 'UnorderedListItem'], ['[pass]', '. item', 'OrderedListItem'],
      ['[stem]', '* item', 'UnorderedListItem'], ['[comment]', 'Term:: definition', 'DescriptionList'],
      ['[pass]', '<1> callout', 'CalloutListItem'],
    ])('%s over a list (%s) leaves the list, which takes the style as a role', (line, body, node) => {
      const tree = parseDocument(`${line}\n${body}\n\nProse.\n`);
      expect(hasNode(tree, node)).toBe(true);
      expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
      expect(hasNode(tree, 'CommentParagraph')).toBe(false);
    });

    test.each(['[NOTE]\n', '====\n', '----\n', '// c\n'])('a listing paragraph runs on over the line %j, up to a blank line', (line) => {
      const source = `[source]\ncode here\n${line}more\n\nText\n`;
      expect(collectNodes(parseDocument(source), 'VerbatimParagraph')).toEqual([{ from: 9, to: source.indexOf('\nText') }]);
    });

    test('a listing paragraph ends with the block around it', () => {
      const source = '====\n[source]\ncode\n====\n\nText\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 14, to: 19 }]);
      expect(collectNodes(tree, 'ExampleBlock')).toEqual([{ from: 0, to: 24 }]);
    });

    test('a style reaches the paragraph below a comment block', () => {
      const tree = parseDocument('[source]\n////\nnote\n////\ncode\n');
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 24, to: 29 }]);
    });

    test('a [pass] paragraph ends at a block attribute line', () => {
      const tree = parseDocument('[pass]\nx^2\n[NOTE]\nA real note.\n');
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 7, to: 11 }]);
      expect(hasNode(tree, 'BlockAttributeLine')).toBe(true);
    });

    test.each(['[source]\n:a: 1\n', '[source]\nifdef::x[]\n'])('the style of %j reaches the paragraph below', (source) => {
      expect(collectNodes(parseDocument(`${source}code\n`), 'VerbatimParagraph')).toEqual([{ from: source.length, to: source.length + 5 }]);
    });

    test('a [source] listing fence keeps its listing block', () => {
      const tree = parseDocument('[source,ruby]\n----\nputs 1\n----\n');
      expect(hasNode(tree, 'ListingBlock')).toBe(true);
      expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
    });
  });

  describe('An indented paragraph is a literal paragraph', () => {
    test('indented lines at a block start are verbatim until the blank line', () => {
      const source = 'Intro.\n\n  $ cd dir\n  $ tidectl status --json\n\nProse.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([{ from: 8, to: source.indexOf('\n\nProse') + 1 }]);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(2);
    });

    test('after a list item and a blank line', () => {
      expect(hasNode(parseDocument('* item\n\n  $ cd dir\n'), 'VerbatimParagraph')).toBe(true);
    });

    test('a literal paragraph ends at a block attribute line or a block anchor', () => {
      const source = '  $ cd dir\n[NOTE]\nA real note.\n\n  $ ls\n[[next]]\nText.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'VerbatimParagraph')).toEqual([
        { from: 0, to: source.indexOf('[NOTE]') },
        { from: source.indexOf('  $ ls'), to: source.indexOf('[[next]]') },
      ]);
    });

    test('an indented line inside a paragraph or list item continues it', () => {
      expect(hasNode(parseDocument('Para\n  indented\n'), 'VerbatimParagraph')).toBe(false);
      expect(hasNode(parseDocument('* item\n  more text\n'), 'VerbatimParagraph')).toBe(false);
    });
  });

  // The Markdown forms Asciidoctor reads by default: fenced code, `#` titles, thematic breaks and
  // `>` quotes.
  describe('Markdown-compatible syntax', () => {
    test('a ``` fence is a listing up to a bare ``` line, and ends a paragraph above it', () => {
      const source = 'Intro.\n```js\nconst teh = 1;\n\n* not a list\n```ruby\n== not a heading\n```\n\nAfter.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'ListingBlock')).toEqual([{ from: 7, to: source.indexOf('\n\nAfter') + 1 }]);
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
      expect(hasNode(tree, 'Heading1')).toBe(false);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(2);
    });

    test('four backticks open no fence', () => {
      expect(hasNode(parseDocument('````\ncode\n````\n'), 'ListingBlock')).toBe(false);
    });

    test.each([
      ['# Part', 'DocumentTitle'], ['## Section', 'Heading1'], ['### Sub', 'Heading2'],
      ['#### Sub', 'Heading3'], ['##### Sub', 'Heading4'], ['###### Deep', 'Heading5'],
    ])('%j is a %s', (line, node) => {
      const tree = parseDocument(`Intro.\n\n${line}\n\nText.\n`);
      expect(hasNode(tree, node)).toBe(true);
    });

    test.each([['####### Too deep'], ['#NoSpace'], ['Para\n## absorbed']])('%j is no title', (line) => {
      const tree = parseDocument(`Intro.\n\n${line}\n`);
      expect(['DocumentTitle', 'Heading1', 'Heading5'].some((node) => hasNode(tree, node))).toBe(false);
    });

    test.each([['---'], ['***'], ['___'], ['- - -'], ['* * *'], ['*  *  *'], ['---  ']])('%j is a thematic break', (line) => {
      const tree = parseDocument(`Intro.\n\n${line}\n\nText.\n`);
      expect(hasNode(tree, 'ThematicBreak')).toBe(true);
      expect(hasNode(tree, 'UnorderedListItem')).toBe(false);
    });

    test.each([['* *  *'], ['Para\n***'], ['Para\n- - -']])('%j is no thematic break', (line) => {
      expect(hasNode(parseDocument(`Intro.\n\n${line}\n`), 'ThematicBreak')).toBe(false);
    });

    test('a > quote runs to the blank line, lazy lines included, its marks apart from its text', () => {
      const source = 'Intro.\n\n> quote *teh*\n> more\nlazy\n\nAfter.\n';
      const tree = parseDocument(source);
      expect(collectNodes(tree, 'QuoteParagraph')).toEqual([{ from: 8, to: source.indexOf('\n\nAfter') + 1 }]);
      expect(collectNodes(tree, 'QuoteMark')).toHaveLength(2);
      expect(namesInside(tree, 'QuoteParagraph')).toContain('Bold');
    });

    test('a > line inside a paragraph, or with no space, is text', () => {
      expect(hasNode(parseDocument('Para\n> q\n'), 'QuoteParagraph')).toBe(false);
      expect(hasNode(parseDocument('Intro.\n\n>quote\n'), 'QuoteParagraph')).toBe(false);
    });
  });

  // A two-line (setext) section title: a line holding a word char, not starting with `.`, under-
  // lined by one repeated `=`, `-`, `~`, `^` or `+` within one char of its length. Asciidoctor reads
  // it before any block, so the underline is never a listing or open-block fence.
  describe('A two-line section title', () => {
    test.each([
      ['Title\n-----\n\nafter text\n', 'Heading1'],
      ['Intro.\n\nTitle\n~~~~~\n\nafter\n', 'Heading2'],
      ['Intro.\n\nTitle\n^^^^\n\nafter\n', 'Heading3'],
      ['Intro.\n\nTitle\n++++++\n\nafter\n', 'Heading4'],
      ['Intro.\n\nHi\n--\n\nafter\n', 'Heading1'],
      ['Intro.\n\n* item\n------\n\nafter\n', 'Heading1'],
      ['Intro.\n\nSee below:\n----------\ncode\n', 'Heading1'],
      ['Title\n=====\n\nBody.\n', 'DocumentTitle'],
    ])('%j is a %s and the text after it is prose', (source, node) => {
      const tree = parseDocument(source);
      expect(hasNode(tree, node)).toBe(true);
      expect(hasNode(tree, 'ListingBlock')).toBe(false);
      expect(hasNode(tree, 'OpenBlock')).toBe(false);
      expect(hasNode(tree, 'PassthroughBlock')).toBe(false);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('the title text takes inline markup and the underline is its own node', () => {
      const tree = parseDocument('Configuring *now*\n-----------------\n\nText.\n');
      expect(namesInside(tree, 'Heading1')).toEqual(expect.arrayContaining(['Bold', 'SetextUnderline']));
      expect(collectNodes(tree, 'Heading1')).toEqual([{ from: 0, to: 36 }]);
    });

    test.each([
      ['Title\n-------\ncode\n-------\n', 'length differs by two'],
      ['.Title\n------\ncode\n------\n', 'a block title'],
      ['// c\n----\ncode\n----\n', 'a comment line'],
      [':a: b\n------\ncode\n------\n', 'an attribute entry'],
      ['Para\nTitle\n-----\ncode\n-----\n', 'inside a paragraph'],
      ['====\nTitle\n-----\ncode\n-----\n====\n', 'inside a delimited block'],
    ])('%j is no title (%s)', (source) => {
      expect(hasNode(parseDocument(source), 'SetextUnderline')).toBe(false);
    });

    test('a two-line document title is followed by the author line', () => {
      const tree = parseDocument('Title\n=====\nJane Doe\n\nBody.\n');
      expect(hasNode(tree, 'DocumentTitle')).toBe(true);
      expect(hasNode(tree, 'AuthorLine')).toBe(true);
    });
  });

  describe('Section and document titles take inline markup', () => {
    test('a section title holds code, attribute references and bold', () => {
      const tree = parseDocument('== Configuring `tidewaterd.conf` from {product} *now*\n\nText.\n');
      expect(namesInside(tree, 'Heading1')).toEqual(expect.arrayContaining(['Monospace', 'AttributeReference', 'Bold']));
      expect(collectNodes(tree, 'Heading1')).toEqual([{ from: 0, to: 54 }]);
    });

    test('the document title holds markup and the byline still follows it', () => {
      const tree = parseDocument('= The *Bold* Guide\nJane Doe <jane@example.com>\nv1.0\n\nText.\n');
      expect(namesInside(tree, 'DocumentTitle')).toContain('Bold');
      expect(hasNode(tree, 'AuthorLine')).toBe(true);
      expect(hasNode(tree, 'RevisionLine')).toBe(true);
    });

    test('a section title on the last line, without a newline, parses cleanly', () => {
      const tree = parseDocument('Text.\n\n=== Last *one*');
      expect(namesInside(tree, 'Heading2')).toContain('Bold');
      expect(hasNode(tree, '⚠')).toBe(false);
    });
  });

  describe('A verbatim block closes only on a fence of its own length', () => {
    test.each([
      ['ListingBlock', '-'],
      ['LiteralBlock', '.'],
      ['PassthroughBlock', '+'],
      ['CommentBlock', '/'],
    ])('a %s opened with six closes on six, not four', (blockName, fenceChar) => {
      const long = fenceChar.repeat(6);
      const short = fenceChar.repeat(4);
      const source = `${long}\ncode\n${short}\nx\n${long}\n\nProse below.\n`;
      const tree = parseDocument(source);
      const blocks = collectNodes(tree, blockName);
      expect(blocks).toEqual([{ from: 0, to: source.indexOf('\n\nProse') + 1 }]);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(1);
      expect(hasNode(tree, '⚠')).toBe(false);
    });

    test('a four-dash listing still closes on four', () => {
      const tree = parseDocument('----\ncode\n----\n\nProse.\n');
      expect(collectNodes(tree, 'ListingFence')).toHaveLength(2);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(1);
    });
  });

  describe('Delimited-block bodies do not break on construct-shaped lines', () => {
    // Each body line is a construct that previously split the block in two. The trailing paragraph is
    // the regression witness: it only exists when the block closed at its own fence.
    const constructLines: Array<[string, string]> = [
      ['attribute entry', ':name: value'],
      ['section heading', '== Heading'],
      ['block macro', 'image::a.png[]'],
      ['line comment', '// note'],
      ['list item', '* item'],
      ['ordered item', '. item'],
      ['conditional directive', 'ifdef::env[]'],
      ['block title', '.A title'],
      ['block attribute line', '[source,ruby]'],
      ['a DIFFERENT block delimiter', '===='],
      ['thematic break', "'''"],
      ['description list term', 'term:: definition'],
    ];

    test.each(constructLines)('a listing body containing %s stays one block', (_label, line) => {
      const tree = parseDocument(`----\n${line}\n----\n\nProse below.\n`);
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(collectNodes(tree, 'ListingFence').length).toBe(2);
      // The witness: trailing prose is a real Paragraph, so the checker sees it.
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test.each(constructLines)('a literal body containing %s stays one block', (_label, line) => {
      const tree = parseDocument(`....\n${line}\n....\n\nProse below.\n`);
      expect(collectNodes(tree, 'LiteralBlock').length).toBe(1);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('the exact header shape from the bug report leaves following prose checkable', () => {
      const tree = parseDocument('----\n:toc: left\n:sectnums:\n:product-name: AsciidoCollab\n----\n\nProse below.\n');
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(hasNode(tree, 'AttributeEntry')).toBe(false); // verbatim body, not attribute entries
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('an unterminated block still runs to EOF (unchanged)', () => {
      const tree = parseDocument('----\n:name: value\nstill inside\n');
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('the block still closes on its OWN delimiter', () => {
      const tree = parseDocument('----\ncode\n----\n\nAfter.\n');
      expect(collectNodes(tree, 'ListingFence').length).toBe(2);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    // The INLINE branches (emphasis marks, hard break) run before the line-start gate, so they fire on
    // body lines too and need the same `canShift` gate. A body line that merely BEGINS with a
    // constrained mark — a shell snippet, a Markdown bullet — otherwise emitted an inline token
    // `blockBody` cannot shift, splitting the block exactly like the block-start tokens did.
    test.each([
      ['bold', '*bold* text'],
      ['italic', '_italic_ text'],
      ['monospace', '`npm install` then run'],
      ['a Markdown bullet', '* list item in a snippet'],
      ['a hard break', 'trailing line +'],
    ])('a listing body whose line starts with %s stays one block', (_label, line) => {
      const tree = parseDocument(`----\n${line}\n----\n\nProse below.\n`);
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(collectNodes(tree, 'ListingFence').length).toBe(2);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    // …while the same marks in real prose are untouched: the gate declines only where the parser
    // could not attach the token, and a paragraph can shift every one of these.
    test('inline emphasis still parses in ordinary prose, at line start and mid-line', () => {
      expect(hasNode(parseDocument('*bold* opens the line\n'), 'Bold')).toBe(true);
      expect(hasNode(parseDocument('mid `mono` line\n'), 'Monospace')).toBe(true);
      expect(hasNode(parseDocument('_italic_ opens it\n'), 'Italic')).toBe(true);
    });

    // Asciidoctor spells an unset two ways and the shared `ATTR_ENTRY_LINE_RE` accepts both, but the
    // tokenizer recognised only `:name: value` — so an unset emitted no token, fell through to
    // paragraph text, and its name reached the spell checker as prose.
    test.each([
      ['bang after the name', ':sectnums!:'],
      ['bang before the name', ':!sectnums:'],
    ])('an unset attribute entry with the %s is recognised', (_label, line) => {
      const tree = parseDocument(`${line}\n`);
      expect(hasNode(tree, 'AttributeEntry')).toBe(true);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a bang with no name is not an attribute entry', () => {
      expect(hasNode(parseDocument(':!:\n'), 'AttributeEntry')).toBe(false);
      expect(hasNode(parseDocument(':!\n'), 'AttributeEntry')).toBe(false);
    });

    test('an unset inside a listing body stays verbatim', () => {
      const tree = parseDocument('----\n:sectnums!:\n----\n\nProse below.\n');
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(hasNode(tree, 'AttributeEntry')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    // At a real block boundary every construct above is still a construct — the gate only declines
    // where the parser could not attach the token, so ordinary documents parse exactly as before.
    test.each(constructLines)('%s is still recognised at a block boundary', (_label, line) => {
      const tree = parseDocument(`${line}\n`);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    // The document-header byline tokens are gated the same way: a listing body line that LOOKS like
    // an author or revision line is sample text. (`canShift` is false there for a second reason — the
    // grammar admits these tokens only under a DocumentTitle — but the block must stay intact either
    // way, so it is asserted explicitly.)
    test.each([
      ['author line', 'The AsciidoCollab Team <hello@asciidocollab.example>'],
      ['revision line', 'v1.0, 2026-07-18'],
    ])('a listing body containing an %s stays one block', (_label, line) => {
      const tree = parseDocument(`= Title\n\n----\n${line}\n----\n\nProse below.\n`);
      expect(collectNodes(tree, 'ListingBlock').length).toBe(1);
      expect(collectNodes(tree, 'ListingFence').length).toBe(2);
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(hasNode(tree, 'RevisionLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });
  });

  // ── Document header (title + author line + revision line) ───────────────────

  // An implicit author line and the revision line under it are metadata ONLY in the document header.
  // Because the tokenizer emitted neither, the author line opened a Paragraph — and an AsciiDoc
  // paragraph absorbs every following non-blank line — so the revision line AND the whole run of
  // `:name: value` attribute entries under it became ParagraphContinuation and never highlighted.
  // The tokenizer now emits both, gated on the parse CONTEXT (`asciidoc-block-context-logic.ts`), which
  // is what tells it where in Asciidoctor's header walk the parser is.
  describe('Document header byline', () => {
    // The exact header from the "Guided Tour" demo project that exposed the bug.
    const guidedTourHeader =
      '= AsciidoCollab: A Guided Tour\n' +
      'The AsciidoCollab Team <hello@asciidocollab.example>\n' +
      'v1.0, 2026-07-18\n' +
      ':toc: left\n' +
      ':toclevels: 3\n' +
      ':icons: font\n' +
      ':experimental:\n' +
      ':sectnums:\n' +
      ':sectnumlevels: 3\n' +
      ':stem:\n' +
      ':product-name: AsciidoCollab\n' +
      ':showcase-version: 1.0\n';

    test('parses the title, the author line, and the revision line as their own nodes', () => {
      const tree = parseDocument(guidedTourHeader);
      expect(collectNodes(tree, 'DocumentTitle').length).toBe(1);
      const authors = collectNodes(tree, 'AuthorLine');
      const revisions = collectNodes(tree, 'RevisionLine');
      expect(authors.length).toBe(1);
      expect(revisions.length).toBe(1);
      // Each node spans exactly its own line, newline included.
      const lines = guidedTourHeader.split('\n');
      const authorFrom = lines[0].length + 1;
      const revisionFrom = authorFrom + lines[1].length + 1;
      expect(authors[0]).toEqual({ from: authorFrom, to: revisionFrom });
      expect(revisions[0]).toEqual({ from: revisionFrom, to: revisionFrom + lines[2].length + 1 });
    });

    test('every attribute entry under the byline parses as AttributeEntry (the reported bug)', () => {
      const tree = parseDocument(guidedTourHeader);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(9);
      // The regression witness: nothing is absorbed into a paragraph any more.
      expect(hasNode(tree, 'Paragraph')).toBe(false);
      expect(hasNode(tree, 'ParagraphContinuation')).toBe(false);
    });

    test('the rest of the document after the header still parses normally', () => {
      const tree = parseDocument(`${guidedTourHeader}\n== First Section\n\nBody text.\n`);
      expect(hasNode(tree, 'Heading1')).toBe(true);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('a header with a title but NO author line still parses its attribute entries', () => {
      const tree = parseDocument('= Title\n:toc: left\n:sectnums:\n:product-name: X\n');
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(3);
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('an author line with no revision line under it leaves the attributes intact', () => {
      const tree = parseDocument('= Title\nJane Doe <jane@example.com>\n:toc: left\n:sectnums:\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(hasNode(tree, 'RevisionLine')).toBe(false);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(2);
    });

    test('multiple `;`-separated authors are one author line', () => {
      const tree = parseDocument('= Title\nJane Doe <jane@example.com>; John Roe <john@example.com>\nv2.0\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
    });

    test('an include directive under the title is resolved first, never the author line', () => {
      const tree = parseDocument('= Title\ninclude::authors.adoc[]\n\nText.\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    // ── The header context is what makes this safe ────────────────────────────

    test('an author-shaped line in ordinary body text stays a paragraph', () => {
      const tree = parseDocument('= Title\n\n== Section\n\nJane Doe <jane@example.com>\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('an author-shaped line at the very start of a document stays a paragraph', () => {
      const tree = parseDocument('Jane Doe <jane@example.com>\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('an author-shaped line under a SECTION heading stays a paragraph', () => {
      const tree = parseDocument('== Section\nJane Doe <jane@example.com>\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('a revision line NOT preceded by an author line stays a paragraph', () => {
      const tree = parseDocument('= Title\n\nv1.0, 2026-07-18\n');
      expect(hasNode(tree, 'RevisionLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('a revision-shaped line directly under the title (no author line) is the AUTHOR line', () => {
      // Asciidoctor reads the line under the title as the author line; a revision line only ever
      // follows an author line (Asciidoctor: author "v1.0, 2026-07-18", no revision).
      const tree = parseDocument('= Title\nv1.0, 2026-07-18\n:toc: left\n');
      expect(hasNode(tree, 'RevisionLine')).toBe(false);
      expect(collectNodes(tree, 'AuthorLine')).toHaveLength(1);
      expect(collectNodes(tree, 'AttributeEntry')).toHaveLength(1);
    });

    test('a prose sentence under the title is the author line, which Asciidoctor never renders as text', () => {
      const tree = parseDocument('= Title\nThis document explains how the editor works.\n\nMore.\n');
      expect(collectNodes(tree, 'AuthorLine')).toHaveLength(1);
      expect(collectNodes(tree, 'Paragraph')).toHaveLength(1);
    });

    test('an attribute entry directly under the title is an AttributeEntry, not an author line', () => {
      const tree = parseDocument('= Title\n:toc: left\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(1);
    });

    test('a quote-block fence directly under the title is the author line, as Asciidoctor reads it', () => {
      // Asciidoctor takes `____` as the author; the closing `____` then opens a quote block that runs to
      // the end of the file (`unterminated quote block`), with `After.` inside it.
      const text = '= Title\n____\nquoted\n____\n\nAfter.\n';
      const tree = parseDocument(text);
      expect(collectNodes(tree, 'AuthorLine')).toEqual([{ from: 8, to: 13 }]);
      expect(nodeAt(tree, 'QuoteBlock', text.indexOf('After.'))).toBe(true);
    });

    // ── Asciidoctor's header walk, which no grammar sequence could express ─────
    // `parse_header_metadata` consumes attribute entries (discarding comment lines) BEFORE the author
    // line, again BETWEEN the author and revision lines, and again after. Keying the byline off the
    // immediately preceding DocumentTitle node missed every one of these shapes: the byline reverted
    // to a paragraph that then absorbed the whole run of entries below it.

    test('attribute entries between the title and the author line do not break the byline', () => {
      const tree = parseDocument('= Title\n:toc: left\nJane Doe <jane@example.com>\nv1.0\n:sectnums:\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(2);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('a comment line between the title and the author line does not break the byline', () => {
      const tree = parseDocument('= Title\n// a note\nJane Doe\nv1.0\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('attribute entries between the author and revision lines do not break the revision line', () => {
      const tree = parseDocument('= Title\nJane Doe\n:toc:\n// note\nv1.0, 2026-07-18\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('entries and comments ABOVE the title still leave a real document header', () => {
      const tree = parseDocument('// Copyright 2026\n:doctype: book\n= Title\nJane Doe\nv1.0\n');
      expect(collectNodes(tree, 'DocumentTitle').length).toBe(1);
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
    });

    test('a blank line after the title ends the header, so no byline follows it', () => {
      const tree = parseDocument('= Title\n\nJane Doe\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('a level-0 title MID-DOCUMENT opens no byline', () => {
      // The sequence-based rule admitted a byline under ANY DocumentTitle, so this short sentence
      // became header metadata: highlighted as a name and silently dropped from spell/grammar checking.
      const tree = parseDocument('Intro paragraph.\n\n= Another Title\nDogs eat food\n\nMore.\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(3);
    });

    test('a second level-0 title after a real header opens no second byline', () => {
      const tree = parseDocument('= Real\nAda Zyxwv\n\nBody\n\n= Another Title\nDogs eat food\n\nMore.\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'Paragraph').length).toBe(3);
    });

    test('a leading blank line does not cost the document its header', () => {
      // A truly empty line is the grammar's `nl`, which has no exported term id, so the tracker saw an
      // unknown term and dropped straight to BODY: one stray newline at the top of a file and the whole
      // byline highlighted as prose, with every attribute entry under it absorbed into the paragraph.
      // Asciidoctor calls `reader.skip_blank_lines` before looking for the title.
      const tree = parseDocument('\n= Title\nJane Doe\nv1.0\n:toc: left\n\nBody.\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(1);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1); // only the body paragraph
    });

    test('several leading blank lines, empty and whitespace-only alike, are skipped', () => {
      const tree = parseDocument('\n \n\n= Title\nJane Doe\n\nBody.\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
    });

    test('a block-attribute line above the title does not cost the header either', () => {
      // `parse_block_metadata_lines` runs BEFORE the doctitle is looked for, so `[#custom]` attaches to
      // the document and the byline still follows.
      const tree = parseDocument('[#custom-id]\n= Title\nJane Doe\n\nBody.\n');
      expect(collectNodes(tree, 'BlockAttributeLine').length).toBe(1);
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
    });

    test('a block TITLE above the doctitle ends the header, as Asciidoctor does', () => {
      // Asciidoctor refuses a block title above the document title outright, so there is no header to
      // put a byline in. Deliberately not in the tracker's pre-title set.
      const tree = parseDocument('.Caption\n= Title\nJane Doe\n\nBody.\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
    });

    test('a paragraph before the title means there is no header at all', () => {
      const tree = parseDocument('Intro.\n= Title\nJane Doe\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
    });

    // ── What may sit ABOVE the title ─────────────────────────────────────────
    // `parse_document_header` opens with `reader.skip_blank_lines`, then `parse_block_metadata_lines`,
    // and only then looks for the doctitle. A file that begins with a stray newline or a licence
    // header therefore still HAS a header — and used to lose it entirely, because a truly empty line
    // reached the context tracker as the grammar's `nl` (which has no exported term id) and dropped
    // HEADER_START to BODY. The byline then highlighted as prose and every `:name: value` under it was
    // spell/grammar checked.

    test('a leading BLANK line does not destroy the header', () => {
      const tree = parseDocument('\n= Title\nJane Doe\nv1.0\n:toc: left\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
      expect(collectNodes(tree, 'AttributeEntry').length).toBe(1);
      expect(hasNode(tree, 'Paragraph')).toBe(false);
    });

    test('several leading blank lines are still skipped', () => {
      const tree = parseDocument('\n\n\n= Title\nJane Doe\n');
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
    });

    test('a whitespace-only leading line behaves identically to an empty one', () => {
      // The two spellings of "blank" reached the tracker as different terms, which is what made the
      // empty-line case fail while this one worked.
      expect(collectNodes(parseDocument(' \n= Title\nJane Doe\n'), 'AuthorLine').length).toBe(1);
      expect(collectNodes(parseDocument('\n= Title\nJane Doe\n'), 'AuthorLine').length).toBe(1);
    });

    test('a block-attribute line above the title does not destroy the header', () => {
      const tree = parseDocument('[#custom-id]\n= Title\nJane Doe\nv1.0\n');
      expect(hasNode(tree, 'BlockAttributeLine')).toBe(true);
      expect(collectNodes(tree, 'AuthorLine').length).toBe(1);
      expect(collectNodes(tree, 'RevisionLine').length).toBe(1);
    });

    test('a block TITLE above the document title leaves no header (Asciidoctor abandons it)', () => {
      // parser.rb: "block title is not allowed above document title" — the header is finalized before
      // any metadata is read, so the line under the title is ordinary prose.
      const tree = parseDocument('.Caption\n= Title\nJane Doe\n');
      expect(hasNode(tree, 'BlockTitle')).toBe(true);
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('a leading blank line does NOT manufacture a header where there is none', () => {
      const tree = parseDocument('\nJane Doe <jane@example.com>\n');
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
      expect(collectNodes(tree, 'Paragraph').length).toBe(1);
    });

    test('blank lines inside the body are unaffected', () => {
      const tree = parseDocument('= T\n\nOne.\n\n\nTwo.\n');
      expect(collectNodes(tree, 'Paragraph').length).toBe(2);
      expect(hasNode(tree, 'AuthorLine')).toBe(false);
    });
  });
});

/** The text of every cell of the tables in `source`. */
function cellTexts(source: string, node = 'TableCell'): string[] {
  return collectNodes(parseDocument(source), node).map(({ from, to }) => source.slice(from, to).trim());
}

describe('cell separators with no space before them', () => {
  test('split a row into its cells', () => {
    const source = '|===\n|Name|Default\n\n|port|80\nm|foo|bar\n|===\n';
    expect(cellTexts(source, 'HeaderTableCell')).toEqual(['|Name', '|Default']);
    expect(cellTexts(source)).toEqual(['|port', '|80', '|bar']);
    expect(cellTexts(source, 'MonospaceTableCell')).toEqual(['m|foo']);
  });

  test('split it at a separator the table names itself', () => {
    expect(cellTexts('[separator=¦]\n|===\n¦Name¦Default\nport¦80\n|===\n')).toEqual(['¦Name', '¦Default\nport', '¦80']);
  });

  test('are plain text outside a table', () => {
    const tree = parseDocument('Run a|b and *c|d* now.\n');
    expect(collectNodes(tree, '⚠')).toEqual([]);
    expect(collectNodes(tree, 'Bold')).toHaveLength(1);
  });
});

describe('a title under an attribute line right below an item', () => {
  test.each(['* a\n[[id]]\n== H\n', '* a\n[quote]\n== H\n', '* a\n[#id]\n## H\n'])('is the item\'s text in %j', (source) => {
    expect(hasNode(parseDocument(source), 'Heading1')).toBe(false);
  });

  test.each(['* a\n\n[[id]]\n== H\n', '* a\n[[id]]\n\n== H\n', 'x:: a\n[[id]]\n== H\n', '* a\n[discrete]\n== H\n'])('stands as a title in %j', (source) => {
    expect(hasNode(parseDocument(source), 'Heading1')).toBe(true);
  });
});

test('a quote fence right over a listing is no two-line title', () => {
  const tree = parseDocument('Intro.\n\n____\n----\ncode\n----\n____\n\nAfter.\n');
  expect(hasNode(tree, 'SetextUnderline')).toBe(false);
  expect(hasNode(tree, '⚠')).toBe(false);
  expect(collectNodes(tree, 'Paragraph')).toHaveLength(2);
});

describe('a table and what stands above it', () => {
  test('has no implicit header under a blank line', () => {
    expect(hasNode(parseDocument('[cols="1,m"]\n|===\n\n|Name |code\n\n|a |b\n|===\n'), 'HeaderTableCell')).toBe(false);
  });

  test('takes no columns from an attribute line that is an item\'s text', () => {
    const table = '[cols="1,m"]\n|===\n|a |b\n|===\n';
    expect(hasNode(parseDocument(`- one\n${table}`), 'MonospaceTableCell')).toBe(false);
    expect(hasNode(parseDocument(`x:: one\n${table}`), 'MonospaceTableCell')).toBe(true);
    expect(hasNode(parseDocument(`- one\n\n${table}`), 'MonospaceTableCell')).toBe(true);
    expect(hasNode(parseDocument(`- one\n+\n${table}`), 'MonospaceTableCell')).toBe(true);
  });
});

test.each(['- one\n[.role]\n    two\n- three\n', '- one\n// note\n[.role]\n    two\n- three\n'])('an indented line under an item\'s attribute line is its text in %j', (source) => {
  const tree = parseDocument(source);
  expect(hasNode(tree, 'VerbatimParagraph')).toBe(false);
  expect(collectNodes(tree, 'UnorderedListItem')).toHaveLength(2);
});

describe('columns and styles that a line above declares', () => {
  test.each([
    ['[%header,cols=",,"]\n|===\n|A\n|B\n|C\n|d\n|e\n|f\n|===\n', 'HeaderTableCell', 3],
    ['[cols=",l"]\n|===\n|a\n|b\n|===\n', 'LiteralTableCell', 1],
    ['[cols="3*;m"]\n|===\n|a\n|b\n|c\n|d\n|===\n', 'MonospaceTableCell', 1],
  ])('%j', (source, node, count) => {
    expect(collectNodes(parseDocument(source), node)).toHaveLength(count);
  });

  test('a style right under an item describes nothing past the blank line', () => {
    expect(hasNode(parseDocument('* one\n[source]\n\nprose\n'), 'VerbatimParagraph')).toBe(false);
    expect(hasNode(parseDocument('* one\n[source]\n  \nprose\n'), 'VerbatimParagraph')).toBe(false);
    expect(hasNode(parseDocument('x:: one\n[source]\n\nprose\n'), 'VerbatimParagraph')).toBe(true);
    expect(hasNode(parseDocument('* one\n\n[source]\n\nprose\n'), 'VerbatimParagraph')).toBe(true);
  });
});

/** The names of the document's top-level nodes, in order. */
const topNodes = (source: string): string[] => {
  const names: string[] = [];
  for (let node = parseDocument(source).topNode.firstChild; node !== null; node = node.nextSibling) names.push(node.name);
  return names;
};

describe('a line under an attribute line that stands straight under an item\'s text', () => {
  test.each(['---', "'''", '***', '<<<', '== Text', '## Text', 'NOTE: text', '.Text', '> text', '  text'])('is more of that text when it reads %j', (line) => {
    expect(topNodes(`* a\n[[id]]\n${line}\n`)).toEqual(['UnorderedListItem', 'BlockAnchor', 'Paragraph']);
  });

  test.each([
    ['a macro', '* a\n[.lead]\nimage::a.png[]\n', 'BlockMacro'],
    ['a discrete title', '* a\n[discrete]\n== D\n', 'Heading1'],
    ['a break past the first line of the text', '* a\nb\n[[id]]\n***\n', 'ThematicBreak'],
    ['a note past the first line of the text', '* a\nb\n[[id]]\nNOTE: n\n', 'AdmonitionNoteParagraph'],
    ['no section title past the first line of the text', '* a\nb\n[[id]]\n== D\n', 'Paragraph'],
    ['a break under a description', 'x:: y\n[[id]]\n***\n', 'ThematicBreak'],
    ['a break under a description and a comment', 'x:: y\n// c\n***\n', 'ThematicBreak'],
  ])('is %s', (_label, source, node) => {
    expect(topNodes(source).at(-1)).toBe(node);
  });

  test('leaves the style behind when it is a fence, which ends the item', () => {
    expect(hasNode(parseDocument('* a\n[source]\n--\no\n--\n'), 'VerbatimParagraph')).toBe(false);
    expect(hasNode(parseDocument('* a\n+\n[source]\n--\no\n--\n'), 'VerbatimParagraph')).toBe(true);
  });
});

test.each([
  ['. num\nimage::a.png[]\n## M\n', false],
  ['x:: y\n.Title\n== H\n', false],
  ['* item\n+\n[.r]\n## M\n', false],
  ['* item\n+\n\nThree\n-----\n', false],
  ['x:: y\n---\n=== Hh\n', false],
  ['x:: y\n* item\n[[id]]\n## M\n', true],
  ['* item\n\n## M\n', true],
])('a title in a list item is text, in %j', (source, isTitle) => {
  const tree = parseDocument(source);
  expect(['Heading1', 'Heading2'].some((name) => hasNode(tree, name))).toBe(isTitle);
});

describe('a comment line in a paragraph', () => {
  test.each(['a\n// c\nb\n', 'NOTE: a\n// c\nb\n', '> a\n// c\nb\n', '[quote]\na\n// c\nb\n'])('is a comment, and the paragraph goes on below it, in %j', (source) => {
    const tree = parseDocument(source);
    expect(collectNodes(tree, 'CommentLine')).toHaveLength(1);
    expect(topNodes(source).at(-1)).toMatch(/Paragraph$/);
    expect(['ParagraphContinuation', 'AdmonitionContinuation'].flatMap((name) => collectNodes(tree, name))).toHaveLength(1);
  });

  test('is text in a verse, and with a third slash', () => {
    expect(hasNode(parseDocument('[verse]\na\n// c\nb\n'), 'CommentLine')).toBe(false);
    expect(hasNode(parseDocument('a\n///c\nb\n'), 'CommentLine')).toBe(false);
  });
});

test.each([
  ['[verse]\na\n[foo]\n----\nb\n\npara\n', ['BlockAttributeLine', 'Paragraph', 'Paragraph']],
  ['[verse]\n\na\n----\nb\n', ['BlockAttributeLine', 'Paragraph']],
  ['[verse]\na\n\n----\nb\n----\n', ['BlockAttributeLine', 'Paragraph', 'ListingBlock']],
  ['====\n[verse]\na\n----\nb\n====\n\npara\n', ['ExampleBlock', 'Paragraph']],
  ['* i\n+\n[verse]\na\n----\nb\n----\n', ['UnorderedListItem', 'BlockAttributeLine', 'Paragraph', 'ListingBlock']],
])('a verse runs on over fences and attribute lines, in %j', (source, nodes) => {
  expect(topNodes(source).filter((name) => name !== '⚠')).toEqual(nodes);
});

test.each(['<<x>> c', '/usr/c', '[.r]#c# d', '[c] d', '+c+ d'])('a bold span runs on over a line that starts %j', (line) => {
  expect(hasNode(parseDocument(`a *b\n${line}* e\n`), 'Bold')).toBe(true);
});

test.each(['[c]\nd', '// c\nd', '+\nd'])('a bold span ends at the line %j', (line) => {
  expect(hasNode(parseDocument(`a *b\n${line}* e\n`), 'Bold')).toBe(false);
});

describe('what ends a table of delimited data', () => {
  test('is not the fence of another kind of table', () => {
    const tree = parseDocument(',===\na,b\n|===\nc,d\n,===\n\npara\n');
    expect(hasNode(tree, '⚠')).toBe(false);
    expect(collectNodes(tree, 'DataCell')).toHaveLength(5);
  });

  test.each(['a,b', 'a,"b'])('is the fence of the block around it, after %j', (row) => {
    expect(topNodes(`====\n,===\n${row}\n====\n\n== H\n`)).toEqual(['ExampleBlock', 'Heading1']);
  });
});

test('a separator in a comment line ends no listing in a table cell', () => {
  const tree = parseDocument('|===\na|\n----\ncode\n// c | d\nmore\n----\n|z\n|===\n');
  expect(collectNodes(tree, 'ListingFence')).toHaveLength(2);
  expect(collectNodes(tree, 'TableCell')).toHaveLength(1);
});

test.each([
  '<<x,label [y]>>', '[[id]]', '+b]+', '++b]++', '`+b]+`', 'link:a[b]',
])('a footnote runs on past %s in its text', (markup) => {
  const source = `A footnote:[see ${markup} now] b.\n`;
  const tree = parseDocument(source);
  const footnotes = collectNodes(tree, 'Footnote');
  expect(footnotes).toHaveLength(1);
  expect(nodeAt(tree, 'Footnote', source.indexOf(' now]') + 4)).toBe(true);
  expect(nodeAt(tree, 'Footnote', source.indexOf(' b.'))).toBe(false);
});

test.each([
  ['x:: y\n[.r]\n+\n\n== H\n', ['DescriptionList', 'BlockAttributeLine', 'Paragraph', 'Heading1']],
  ['x:: y\n+\n+\n\n== H\n', ['DescriptionList', 'Heading1']],
  ['x:: y\n+\npara\n[.r]\n== H\n', ['DescriptionList', 'BlockAttributeLine', 'Heading1']],
  ['* y\n+\npara\n[.r]\n== H\n', ['UnorderedListItem', 'BlockAttributeLine', 'Paragraph']],
  ['* y\n+\n.T\n+\nNOTE: n\n', ['UnorderedListItem', 'BlockTitle', 'AttachedContinuation', 'AdmonitionNoteParagraph']],
  ['x:: y\n[.r]\n- it\n-----\n', ['DescriptionList', 'BlockAttributeLine', 'UnorderedListItem', 'ListingBlock']],
  ['* item\n\n== Using std:: things\n', ['UnorderedListItem', 'DescriptionList']],
  ['* item\n\n## Using std:: things\n', ['UnorderedListItem', 'DescriptionList']],
  ['[verse]\n== Title\n[foo]\npara\n[foo]\nmore\n', ['BlockAttributeLine', 'Heading1', 'BlockAttributeLine', 'Paragraph', 'BlockAttributeLine', 'Paragraph']],
])('the blocks around a list or a title, in %j', (source, nodes) => {
  expect(topNodes(source).filter((name) => name !== '⚠')).toEqual(nodes);
});

describe('a preprocessor directive in a table', () => {
  test.each([
    ['[%header,format=csv]\n|===\ninclude::data/custmrs.csv[]\n|===\n', 'BlockMacro', []],
    ['[cols="1,l"]\n,===\nAnn,2\nifdef::x[]\nBob,3\nendif::[]\n,===\n', 'Conditional', ['DataCell', 'LiteralDataCell', 'DataCell', 'LiteralDataCell']],
    ['|===\ninclude::rows.adoc[]\n|a\n|===\n', 'BlockMacro', ['TableCell']],
    ['|===\n|a\nifdef::x[]\n|b\nendif::[]\n|===\n', 'Conditional', ['TableCell', 'TableCell']],
  ])('is no cell and no cell\'s text, in %j', (source, directive, cells) => {
    const tree = parseDocument(source);
    expect(hasNode(tree, directive)).toBe(true);
    expect(hasNode(tree, '⚠')).toBe(false);
    const names: string[] = [];
    for (let node = tree.topNode.lastChild?.firstChild ?? null; node !== null; node = node.nextSibling) {
      if (node.name.endsWith('Cell')) names.push(node.name);
    }
    expect(names).toEqual(cells);
  });
});

test('a footnote ends at its bracket when a shift operator in it opens no reference', () => {
  const tree = parseDocument('A.footnote:[Shift 1 << 2] Some prose.footnote:[See <<ref>> too] end.\n');
  expect(collectNodes(tree, 'Footnote')).toHaveLength(2);
});

test('many open marks in a footnote cost one scan', () => {
  const started = performance.now();
  parseDocument(`x footnote:[${'<<a '.repeat(8000)}\n`);
  expect(performance.now() - started).toBeLessThan(2000);
});

test('a block is attached past any number of attribute entries under the plus', () => {
  expect(hasNode(parseDocument('* item\n+\n:a: 1\n:b: 2\nNOTE: text\n'), 'AdmonitionNoteParagraph')).toBe(true);
  expect(hasNode(parseDocument('* item\n+\n:a: 1\n  literal\n'), 'VerbatimParagraph')).toBe(true);
});

test('a directive in a quoted cell closes no quote, and a conditional\'s own text is cells', () => {
  const quoted = parseDocument(',===\na,"one\nifeval::["{backend}" == "html5"]\ntwo, three"\nendif::[]\n,===\n');
  expect(collectNodes(quoted, 'DataCell')).toHaveLength(2);
  expect(collectNodes(parseDocument('|===\n|A |x\nifdef::pro[|B |y]\n|===\n'), 'TableCell')).toHaveLength(4);
});

test('a footnote ends at its bracket when double brackets in it hold no anchor', () => {
  const source = 'A footnote:[see m[[row one] here] and prose with [[anchor]] text [x] end.\n';
  expect(nodeAt(parseDocument(source), 'Footnote', source.indexOf('prose'))).toBe(false);
});

test('a block macro in a cell that holds no blocks is its text', () => {
  expect(hasNode(parseDocument('|===\n|a\nimage::a.png[]\n|===\n'), 'BlockMacro')).toBe(false);
  expect(hasNode(parseDocument('|===\na|\nimage::a.png[]\n|===\n'), 'BlockMacro')).toBe(true);
});

test.each(['include::[]', 'include:: x[]', 'ifdef::x y[]'])('%s is no directive but the text of its cell', (line) => {
  const tree = parseDocument(`|===\n|a\n${line}\n|b\n|===\n`);
  expect(hasNode(tree, 'BlockMacro')).toBe(false);
  expect(hasNode(tree, 'Conditional')).toBe(false);
  expect(collectNodes(parseDocument(`,===\na\n${line}\n,===\n`), 'DataCell')).toHaveLength(2);
});
