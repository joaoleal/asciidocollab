/**
 * Invented AsciiDoc documents for the comparison with Asciidoctor. They put pieces of the language next to each
 * other that rarely meet: a fence in a list item, an entry under a title, a conditional across a block. The seed and
 * the index of a document decide it, so one document of a run can be made again by itself.
 */

/** What a document is made of: plain blocks, or those with conditional regions, includes, or the parts of a book. */
export type DocumentKind = 'plain' | 'regions' | 'includes' | 'books';

export interface ComparisonDocument {
  readonly text: string;
  /** What the render sets from outside, which no entry of the document changes. */
  readonly attributes: Readonly<Record<string, string>>;
  /** The files it can include, by name. */
  readonly files: Readonly<Record<string, string>>;
}

/** Random whole numbers below a limit. */
type Dice = (limit: number) => number;

/** The attributes `k0`, `k1`, … a document may set, each named after the piece that sets it. */
export const ENTRY_NAMES: readonly string[] = [...Array.from({ length: 11 }, (_, index) => `k${index}`), 'ky', 'kz'];

const LISTING_STYLES = ['[source]', '[source,ruby]', '[listing]', '[literal]', '[verse]', '[source,text]', '[source%linenums,sql]', '["source",yaml]'];

const FIRST_LISTING_LINES = ['$ psql -x', 'foo bar baz', ' lead', '* st', '$ psql -x', 'usage::\n  foo', '1. first', '|a |b', '. dot', 'a::b [x]'];

const FENCES = ['----', '----', '-----', '....', '====', '--', '|===', '////', '****', '____', '++++', '```', '!===', ',===', '~~~~', '=====', '|====', '```js'];

const BLOCKS = [
  // Blank lines, the most common line of all.
  '', '', '', '', '', '\n', '\n', '\n',
  // Paragraphs, and what looks like something else in them.
  'foo', 'foo bar baz <<r#>>', 'text <<r#>> long line', 'See <<r#>>\n== Not', '== Not\n:k#: v', '-- Ada', 'Foo::bar does these', 'text ends +', '\u2022 odd', '  indented <<r#>>', 'NOTE: x <<r#>>', '{set:k#:v}', '..dot',
  '$ psql -x [[a#]]', 'std::cout << x; [[a#]]', '[[a#]]\nSee <<r#>>',
  // Titles.
  '== H#', '=== H#', '# H#', '== H# ==', '== [[a#]]H#', '== H# [[a#]]', 'Two\n----', 'foo\n---', '= Part\nIntro\n:k#: v\n', '[discrete]\n== D#', '[[a#]]\n== H#', '[#a#]\n=== H#',
  // Attribute entries.
  ':k#: v', ':k#: v', ':w: a \\\n  b', 'Text\n\n:k#: v\n\n////\nnote\n////', ':leveloffset: -1', ':leveloffset: +1', ':leveloffset!:', ':leveloffset: 1',
  // Lists.
  '* item <<r#>>', '** sub', '. one', '1. first', '- - -', '+', '* item\n+', '* one\n* two\n\n', '* item\n\n+\nText\n', '* item\n+\n====\nx\n====\n:k#: v', "* item\n+\n'''\n:k#: v", '* Linux\n-------', '<1> co', '<1> note', '[horizontal]',
  'term::', 'usage::', 'term:: def <<r#>>', 'Usage:: How to <<r#>>\n\n', 'term:: image:a.png[]', 'Name::\n\n:k#: v', 'Name::\n\n[[a#]]\nText\n', 'Name::\n\n.Title\nfoo <<r#>>', 'Name::\n\n// c\n\n[source]\nputs <<r#>>\n\n',
  'Term::\nDef\n[.lead]\nPara\n\n* First\n[source]\n$ psql\n----\n== Not\n----\n', 'Install::\n\n* Linux\n-------\napt update\n\nSee <<r#>>\n-------',
  // Tables.
  'a|', '|a <<r#>>', '|a |b <<r#>>', '|===\na|', '|===\n|a\n|===\n', '[cols="a"]', '[separator=!]', '[format=csv]',
  // Block attributes and titles, and blocks that take them.
  '[quote]', '[.lead]', '[[a#]]', '.Title', '[NOTE]', '[stem]', '[comment]', '[discrete]', '[subs=attributes]', '[subs=+macros]', '[source,subs="macros"]\n----\nsee <<r#>>\n----\n', '[[a#]]\n----\nx\n----\n',
  '[source]\n$ q <<r#>>\n----', '[source]\n$ q <<r#>>\n----\n42\n', '[source]\n$ q long\n----\n\n', '["source",yaml]\n- name: x <<r#>>', '[, yaml]\nfoo <<r#>>', '[style=source]\n* a <<r#>>',
  // Whole blocks, macros, comments and breaks.
  '----\ncode <<r#>>\n----\n', '====\nex <<r#>>\n====\n', '// note', 'image::x.png[]', "'''", '* * *', '-------',
  // A document header, which only the first piece can be.
  '= Doc\nAna B\n:w: a \\\n  b\n', '= Doc\n:long: a \\\n  b\n:z: c\n\n', '= Guide\n\n',
];

const REGIONS = [
  'ifndef::x[]\nTerm::\nendif::[]\n', 'ifdef::x[]\n:k#: v\nendif::[]\n', 'ifndef::x[]\nfoo <<r#>>\nendif::[]', 'ifdef::x[]\n\nendif::[]', 'ifdef::k1[]', ':k1: v', 'ifdef::k1[]\n== H#\nendif::[]\n', 'ifdef::x[]', 'ifndef::x[]',
  'endif::[]', 'endif::[]', 'ifdef::y[]', 'ifdef::x[== H#]', 'ifndef::y[text <<r#>>]', 'ifdef::x[]\n[source]\nfoo\nendif::[]', '// tag::q[]', '// end::q[]', 'ifdef::x[]\n|===\nendif::[]', 'ifeval::["{x}" == "1"]', 'ifdef::x,y[]', 'ifdef::x+y[]',
  'ifdef::x[]\n[source]\n----\nendif::[]\nifndef::x[]\n[source]\n----\nendif::[]\ncode <<r#>>\n----\n',
];

const BOOK_PARTS = [
  '= Part H#', '= Part H#\n\nIntro\n', '[partintro]\nText', '[colophon]\n= Colophon', '[colophon]\n== Colophon\n', '[appendix]\n== Appendix', '[appendix]\n= Appendix', '[preface]\n= Preface\n', '[preface]\n== Preface', '[dedication]\n= To you\n',
  '[glossary]\n== Glossary\n', '[index]\n== Index', '[bibliography]\n== Books\n', '[abstract]\n== Abstract', '[abstract]\nText', '[bibliography]\n* [[[a#]]] Text', '== Chapter H#', '==== H#', '[sect2]\n== H#', '[quote]\n== H#',
];

const HEADERS = [
  '= Book\n:doctype: book\n\n', '= Book\nAna B\n:doctype: book\n\n', '= Book\nAna B; Eva C\nv1, 2026-12-25\n:doctype: book\n\n', '// note\n= Book\n:doctype: book\n\n', '= Book\n:doctype: article\n\n', ':doctype: book\n\n', '= tool(1)\nAna B\n:doctype: manpage\n\n== NAME\n\ntool - does it\n\n== SYNOPSIS\n\n*tool*\n\n',
];

const FILES: Readonly<Record<string, string>> = {
  'text.adoc': 'child text',
  'entries.adoc': ':c1: v\n:x: 1',
  'blank.adoc': 'para\n\n',
  'empty.adoc': '',
  'term.adoc': 'term::',
  'item.adoc': '* item',
  'attached.adoc': '* item\n+',
  'fence.adoc': '----',
  'example.adoc': '====',
  'table.adoc': '|===\n|a',
  'style.adoc': '[source]',
  'command.adoc': '[source]\n$ psql -c\n-------\n42',
  'command-and-entries.adoc': '[source]\n$ psql -c\n-------\n42\n\nText\n:c2: v\n\n:c3: v',
  'section.adoc': '== Child\n\ntext <<cr>>',
  'listing.adoc': '----\ncode\n----',
  'wrapped-entry.adoc': ':c4: a \\',
  'open-listing.adoc': '[source]\n$ q long\n----\n\n:c5: v\n----\n\n:c6: v',
  'offset.adoc': ':leveloffset: +1',
  'region.adoc': 'ifdef::x[]\n== Child\nendif::[]',
  'open-region.adoc': 'ifdef::x[]',
  'code.rb': 'puts 1 # include::text.adoc[]\n== Not',
};

const WRAPPING_FENCES = ['=====', '****', '--', '|===', '////', '======', '____'];

/** What stands below the pieces in every other document, so that what they hide or swallow shows. */
const BELOW = '\n\n== Below\n\nSee <<rZ>>.\n\n[[aZ]]\nText\n:ky: v\n\n:kz: v\n\n';

/**
 * Random numbers of one document. Each document has its own, so that no document depends on those before it.
 *
 * @param seed - The seed of the run.
 * @param index - The place of the document in it.
 * @returns The dice.
 */
export function diceFor(seed: number, index: number): Dice {
  let state = (Math.imul(seed, 0x9E_37_79_B1) ^ Math.imul(index + 1, 0x85_EB_CA_77)) >>> 0;
  return (limit) => {
    state = (state + 0x6D_2B_79_F5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

function oneOf(dice: Dice, pieces: readonly string[]): string {
  return pieces[dice(pieces.length)] ?? '';
}

function includeLine(dice: Dice): string {
  const file = oneOf(dice, Object.keys(FILES));
  return `include::${file}[${oneOf(dice, ['', '', '', '', 'leveloffset=+1', 'leveloffset=1', 'lines=1', 'opts=optional'])}]`;
}

function piece(dice: Dice, kind: DocumentKind): string {
  const choice = dice(kind === 'plain' ? 10 : 13);
  if (choice < 3) return oneOf(dice, LISTING_STYLES) + (dice(3) === 0 ? '' : `\n${oneOf(dice, FIRST_LISTING_LINES)}`);
  if (choice < 6) return oneOf(dice, FENCES);
  if (choice < 10) return oneOf(dice, BLOCKS);
  if (kind === 'regions') return oneOf(dice, REGIONS);
  return kind === 'books' ? oneOf(dice, BOOK_PARTS) : includeLine(dice);
}

/** The piece with its number after each name, as in `r#`; the `#` that begins a title or an id stays as it is. */
function numbered(text: string, index: number): string {
  return text.replaceAll(/(?<=[A-Za-z])#/g, String(index));
}

/** Puts some of the pieces in a block of their own, with both its fences. */
function wrap(dice: Dice, pieces: string[]): void {
  const from = dice(pieces.length);
  const to = from + 1 + dice(pieces.length - from);
  const fence = oneOf(dice, WRAPPING_FENCES);
  const cell = fence === '|===' ? oneOf(dice, ['\n|x', '\na|', '']) : '';
  pieces.splice(from, 0, `${dice(2) === 0 ? '' : '\n'}${fence}${cell}`);
  pieces.splice(to + 1, 0, `${fence}${dice(2) === 0 ? '' : '\n'}`);
}

/** The last paragraph, which shows every attribute the render knows by then. */
const SHOWN_ENTRIES = `[normal]\nQQ${ENTRY_NAMES.map((name) => `${name}={${name}} `).join('')}{sp}QQ\n`;

/**
 * Makes one document of a run.
 *
 * @param kind - What it is made of.
 * @param seed - The seed of the run.
 * @param index - The place of the document in it.
 * @returns The document.
 */
export function makeDocument(kind: DocumentKind, seed: number, index: number): ComparisonDocument {
  const dice = diceFor(seed, index);
  const pieces = Array.from({ length: 2 + dice(9) }, (_, place) => numbered(piece(dice, kind), place));
  if (dice(3) === 0) wrap(dice, pieces);
  const header = kind === 'books' && dice(4) !== 0 ? oneOf(dice, HEADERS) : '';
  let text = `${header}${pieces.join('\n')}${index % 2 === 0 ? '\n\n' : BELOW}${SHOWN_ENTRIES}`;
  if (dice(16) === 0) text = text.replaceAll('\n', '\r\n');
  if (dice(32) === 0) text = `\u{FEFF}${text}`;
  return {
    text,
    attributes: kind !== 'plain' && dice(2) === 0 ? { x: '1' } : {},
    files: kind === 'includes' ? FILES : {},
  };
}
