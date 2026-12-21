import fs from 'node:fs';
import path from 'node:path';
import { buildParser } from '@lezer/generator';
import type { LRParser } from '@lezer/lr';
import {
  computeBlockMarkerRanges,
  BLOCK_TITLE_MARKER_CLASS,
  TABLE_SEP_CLASS,
  TABLE_HEADER_CELL_CLASS,
  TABLE_STRONG_CELL_CLASS,
  TABLE_EMPHASIS_CELL_CLASS,
  TABLE_MONO_CELL_CLASS,
  STEM_PREFIX_CLASS,
  STEM_BODY_CLASS,
} from '@/lib/codemirror/asciidoc-block-decorations';
import { asciidocHighlightTags } from '@/lib/codemirror/asciidoc-highlight-tags';
import { createTestBlockTokenizer, createTestBlockContext } from '../../helpers/asciidoc-test-tokenizer';

/**
 * Block-marker decoration tests (feature 030). The leading `.` of a block title recedes,
 * table `|` separators recede, and header-row cells go bold — cues the grammar cannot carry by token
 * tag alone because only PART of the node changes while its body stays readable.
 */

const grammarPath = path.resolve(__dirname, '../../../src/lib/codemirror/asciidoc.grammar');
const grammarSource = fs.readFileSync(grammarPath, 'utf8');
const parser = buildParser(grammarSource, {
  externalTokenizer: (_name: string, terms: Record<string, number>) => createTestBlockTokenizer(terms),
  contextTracker: (terms: Record<string, number>) => createTestBlockContext(terms),
}).configure({ props: [asciidocHighlightTags] }) as LRParser;

function markers(source: string) {
  return computeBlockMarkerRanges(parser.parse(source), source).map((r) => ({
    text: source.slice(r.from, r.to),
    cls: r.cls,
  }));
}

describe('block-title marker', () => {
  test('the leading `.` of a block title is marked, the title text is not', () => {
    const found = markers('.Pythagorean theorem\n');
    expect(found).toEqual([{ text: '.', cls: BLOCK_TITLE_MARKER_CLASS }]);
  });

  test('a block title above a delimited block is marked', () => {
    const found = markers('.Setup options\n====\nbody\n====\n');
    expect(found.some((m) => m.text === '.' && m.cls === BLOCK_TITLE_MARKER_CLASS)).toBe(true);
  });
});

describe('cells of a delimited-data table', () => {
  test('the quotes around a cell recede and its text takes its column style', () => {
    const found = markers('[%header,cols="s,e,m"]\n,===\nA,"B",C\nd," e ",f\n,===\n');
    expect(found).toEqual([
      { text: 'A', cls: TABLE_HEADER_CELL_CLASS },
      { text: '"', cls: TABLE_SEP_CLASS }, { text: 'B', cls: TABLE_HEADER_CELL_CLASS }, { text: '"', cls: TABLE_SEP_CLASS },
      { text: 'C', cls: TABLE_HEADER_CELL_CLASS },
      { text: 'd', cls: TABLE_STRONG_CELL_CLASS },
      { text: '" ', cls: TABLE_SEP_CLASS }, { text: 'e', cls: TABLE_EMPHASIS_CELL_CLASS }, { text: ' "', cls: TABLE_SEP_CLASS },
      { text: 'f', cls: TABLE_MONO_CELL_CLASS },
    ]);
  });
});

describe('table separators and header cells', () => {
  const HEADER_TABLE =
    '[cols="2,1",options="header"]\n|===\n| Feature | Status\n| Live preview | Stable\n|===\n';

  test('every `|` cell separator is receded to markup', () => {
    const seps = markers(HEADER_TABLE).filter((m) => m.cls === TABLE_SEP_CLASS);
    // 2 pipes on the header row + 2 on the body row = 4.
    expect(seps).toHaveLength(4);
    expect(seps.every((m) => m.text === '|')).toBe(true);
  });

  test('header-row cells go bold; body-row cells do not', () => {
    const headerCells = markers(HEADER_TABLE).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['Feature', 'Status']);
  });

  test('implicit header (first row followed by a blank line) is bolded', () => {
    const found = markers('|===\n| A | B\n\n| 1 | 2\n|===\n');
    const headerCells = found.filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['A', 'B']);
  });

  test('a table with no header option and no blank line bolds nothing', () => {
    const found = markers('|===\n| A | B\n| 1 | 2\n|===\n');
    expect(found.some((m) => m.cls === TABLE_HEADER_CELL_CLASS)).toBe(false);
    // …but separators still recede.
    expect(found.some((m) => m.cls === TABLE_SEP_CLASS)).toBe(true);
  });

  test('a `%header` shorthand marks the first row as a header', () => {
    const found = markers('[%header]\n|===\n| A | B\n| 1 | 2\n|===\n');
    expect(found.filter((m) => m.cls === TABLE_HEADER_CELL_CLASS).map((m) => m.text)).toEqual(['A', 'B']);
  });

  test('a header row split across physical lines (cols="2,1") bolds ALL its cells', () => {
    // The 2-column header occupies two physical lines (one cell each); both must be bold, and the
    // body cells below must not be.
    const source = '[cols="2,1",options="header"]\n|===\n| Feature\n| Status\n| Live preview | Stable\n| Math | Beta\n|===\n';
    const headerCells = markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['Feature', 'Status']);
  });

  test('a bare `cols=3` header spanning three physical lines bolds all three cells', () => {
    const source = '[cols=3,options="header"]\n|===\n| A\n| B\n| C\n| 1 | 2 | 3\n|===\n';
    const headerCells = markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['A', 'B', 'C']);
  });

  test('a first row spread over two lines is no implicit header, as in Asciidoctor', () => {
    // The implicit header is the first LINE followed by a blank line; here that line holds one of two cells.
    const source = '[cols="2,1"]\n|===\n| Feature\n| Status\n\n| Live preview | Stable\n|===\n';
    expect(markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS)).toEqual([]);
  });

  test('`%noheader` keeps a first line over a blank line in the body', () => {
    const source = '[%noheader]\n|===\n|A |B\n\n|c |d\n|===\n';
    expect(markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS)).toEqual([]);
  });

  test('a cell mark recedes with its specifier, and an escaped separator is cell text', () => {
    const source = '|===\n|a 2+|b\n|c \\| d\n|===\n';
    expect(markers(source).filter((m) => m.cls === TABLE_SEP_CLASS).map((m) => m.text)).toEqual(['|', '2+|', '|']);
  });

  test('column styles from `cols` style the body cells, never the header row', () => {
    const source = '[cols="s,e,m,h",options="header"]\n|===\n|S |E |M |H\n|bold |stressed |code |head\n|===\n';
    const found = markers(source).filter((m) => m.cls !== TABLE_SEP_CLASS).map((m) => [m.cls, m.text]);
    expect(found).toEqual([
      [TABLE_HEADER_CELL_CLASS, 'S'], [TABLE_HEADER_CELL_CLASS, 'E'], [TABLE_HEADER_CELL_CLASS, 'M'], [TABLE_HEADER_CELL_CLASS, 'H'],
      [TABLE_STRONG_CELL_CLASS, 'bold'], [TABLE_EMPHASIS_CELL_CLASS, 'stressed'], [TABLE_MONO_CELL_CLASS, 'code'],
      [TABLE_HEADER_CELL_CLASS, 'head'],
    ]);
  });

  test('a cell takes the style of the column its place in the row names, spans aside, as in Asciidoctor', () => {
    // `y` sits under the row span in the second column but is its row's first cell, so it takes the
    // first column's style; `b` follows a cell spanning two columns but is its row's second cell.
    const rows = '[cols="1,m"]\n|===\n.2+|span |x\n|y\n|z |w\n|===\n';
    expect(markers(rows).filter((m) => m.cls === TABLE_MONO_CELL_CLASS).map((m) => m.text)).toEqual(['x', 'w']);
    const columns = '[cols="1,m,1"]\n|===\n2+|a |b\n|===\n';
    expect(markers(columns).filter((m) => m.cls === TABLE_MONO_CELL_CLASS).map((m) => m.text)).toEqual(['b']);
    const copies = '[cols="m,1"]\n|===\n2*|a\n|b |c\n|===\n';
    expect(markers(copies).filter((m) => m.cls === TABLE_MONO_CELL_CLASS).map((m) => m.text)).toEqual(['a', 'b']);
  });

  test('a table whose closing fence ends the document still recedes its separators', () => {
    // With no trailing newline the block's last physical line is unterminated; splitting it off is
    // what keeps the row above it — and its separators — inside the block.
    const found = markers('[options="header"]\n|===\n| A | B\n|===');
    expect(found.filter((m) => m.cls === TABLE_SEP_CLASS)).toHaveLength(2);
    expect(found.filter((m) => m.cls === TABLE_HEADER_CELL_CLASS).map((m) => m.text)).toEqual([
      'A',
      'B',
    ]);
  });

  test('an empty table marks nothing', () => {
    expect(markers('|===\n|===\n')).toEqual([]);
  });

  test('a table of nothing but separators bolds no header', () => {
    // Every cell is empty, so there is no header row to find and nothing to emphasise — but the
    // separators themselves still recede.
    const found = markers('|===\n||\n|===\n');
    expect(found.some((m) => m.cls === TABLE_HEADER_CELL_CLASS)).toBe(false);
    expect(found.filter((m) => m.cls === TABLE_SEP_CLASS)).toHaveLength(2);
  });

  test('an empty cell recedes its separators without producing a zero-width cell range', () => {
    const found = markers('[options="header"]\n|===\n| A | B\n| 1 || 3\n|===\n');
    // Two pipes on the header row, three on the body row — the empty cell between two of them is
    // still a cell boundary.
    expect(found.filter((m) => m.cls === TABLE_SEP_CLASS)).toHaveLength(5);
    expect(found.filter((m) => m.cls === TABLE_HEADER_CELL_CLASS).map((m) => m.text)).toEqual([
      'A',
      'B',
    ]);
  });

  test('a `cols="3*"` repeat factor counts as three columns', () => {
    const source = '[cols="3*",options="header"]\n|===\n| A\n| B\n| C\n| 1 | 2 | 3\n|===\n';
    const headerCells = markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['A', 'B', 'C']);
  });

  test('a cols spec that declares no columns falls back to the first row’s cell count', () => {
    // `0*` is a spec that counts to nothing. Trusting it would bold zero cells; falling back to what
    // the first row actually contains keeps the header visible.
    const source = '[cols="0*",options="header"]\n|===\n| A | B\n| 1 | 2\n|===\n';
    const headerCells = markers(source).filter((m) => m.cls === TABLE_HEADER_CELL_CLASS);
    expect(headerCells.map((m) => m.text)).toEqual(['A', 'B']);
  });
});

describe('inline stem prefix and math body', () => {
  test('`stem:[…]` splits into a bold prefix and a chip-backed formula body', () => {
    const found = markers('Euler: stem:[sqrt(4) = 2] inline.\n');
    const prefix = found.find((m) => m.cls === STEM_PREFIX_CLASS);
    const body = found.find((m) => m.cls === STEM_BODY_CLASS);
    expect(prefix?.text).toBe('stem:');
    expect(body?.text).toBe('[sqrt(4) = 2]');
  });

  test('`latexmath:[…]` also splits prefix from body', () => {
    const found = markers('x latexmath:[a^2] y\n');
    expect(found.find((m) => m.cls === STEM_PREFIX_CLASS)?.text).toBe('latexmath:');
    expect(found.find((m) => m.cls === STEM_BODY_CLASS)?.text).toBe('[a^2]');
  });
});
