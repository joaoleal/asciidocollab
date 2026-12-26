import { readStructure, unsureLines } from '../../src/reader';
import { eventsOf, idsOf, kindsOf, read, shownTextsOf, titlesOf } from './reading';

/** By file, the lines an include whose text is not known makes doubtful. */
const doubtful = (text: string, files: Readonly<Record<string, string>> = {}) =>
  [...readStructure(text, { file: 'main.adoc', resolveInclude: (target) => (files[target] === undefined ? 'unavailable' : { file: target, content: files[target] }) }).doubtfulLines].map(([file, lines]) => [file, [...lines]]);

describe('text no author would write', () => {
  it.each([
    ['colons', ':'.repeat(20_000)], ['brackets', '['.repeat(20_000)], ['anchors', '[['.repeat(10_000)], ['braces', '{a'.repeat(10_000)], ['quotes', '"'.repeat(20_000)],
    ['dashes', '- '.repeat(10_000)], ['bars', `|===\n${'|'.repeat(20_000)}\n|===`], ['a title', `== ${'= '.repeat(10_000)}x`], ['directives', `ifndef::a[${'ifndef::a['.repeat(2000)}`],
    ['a wrapped value', `:x: ${'a \\\n'.repeat(5000)}`], ['angle brackets', `= T\n:author: ${'<'.repeat(20_000)}`], ['commas', `= T\nA\n${','.repeat(20_000)}`],
  ])('is read to its end: many %s', (_, text) => {
    expect(kindsOf(text).length).toBe(text.split('\n').length);
  });

  it.each([
    ['joined to a list item', `* a\n+\n----\n${'x\n'.repeat(130_000)}----`], ['indented in a list item', `* a\n\n x\n${'y\n'.repeat(130_000)}`],
    ['of comments in a list item', `* a\n${'// c\n'.repeat(130_000)}b`], ['of comments below the title', `= T\n////\n${'x\n'.repeat(130_000)}////`], ['of attributes below a term', `a::\n${'[b]\n'.repeat(130_000)}c`],
  ])('is read to its end: many lines %s', (_, text) => {
    expect(kindsOf(text).length).toBeGreaterThan(130_000);
  });

  it('is read to its end: many lines of an include with an indent', () => {
    expect(kindsOf('include::a.adoc[indent=0]', { files: { 'a.adoc': ' x\n'.repeat(130_000) } })).toEqual(['include']);
  });

  it.each([
    ['escaped separators', `|===\n|${String.raw`\|`.repeat(50_000)}\n|===`], ['quotes', `[format=csv,cols=1a]\n|===\n"${'""'.repeat(50_000)}"\n|===`],
    ['repeated cells', `|===\n${'1000*|a\n'.repeat(40_000)}|===`], ['separators in a cell', `|===\na|${String.raw`\!`.repeat(20_000)}\n!===\n${String.raw`!\|`.repeat(20_000)}\n!===\n|===`],
  ])('takes no more time than its length asks for: a table with many %s', (_, text) => {
    const start = performance.now();
    kindsOf(text);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it.each([
    ['lines that end with a return', 'x\r'.repeat(600_000), 600_001], ['lines below a single return', `x\r${'y\n'.repeat(600_000)}`, 600_002], ['lines above a single return', `${'y\n'.repeat(600_000)}x\r`, 600_002],
    ['lines of one value', `:x: ${'a \\\n'.repeat(130_000)}`, 130_001], ['lines of one value that keeps its line breaks', `:x: ${'a + \\\n'.repeat(130_000)}`, 130_001],
  ])('takes no more time than its length asks for: many %s', (_, text, count) => {
    const start = performance.now();
    expect(kindsOf(text)).toHaveLength(count);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('counts on from the last character there is', () => {
    expect(read(':a: \u{10FFFF}\n\n{counter:a}').shownAttributes.get('a')).toBe('\u{10FFFF}');
  });

  it('takes no more time than its length asks for: many counts of a long value', () => {
    const start = performance.now();
    expect(read(`:a: ${'x '.repeat(30_000)}\n\n${'{counter:a}\n'.repeat(20_000)}`).shownAttributes.get('a')).toHaveLength(59_999);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('does not let references fill the memory', () => {
    const start = `:a: ${'x'.repeat(65_000)}\n`;
    expect(read(`${start}:b: ${'{a}'.repeat(9000)}`).attributes.get('b')?.length).toBeLessThan(100_000);
    expect(kindsOf(`${start}\n${'{a}'.repeat(9000)}`)).toEqual(['entry', 'blank', 'text']);
  });

  it('does not let the lines of one value fill the memory', () => {
    const start = `:a: ${'x'.repeat(65_000)}\n`;
    expect(read(`${start}:b: ${'{a} + \\\n'.repeat(9000)}`).attributes.get('b')?.length).toBeLessThan(100_000);
  });

  it('does not let the indent of an include fill the memory', () => {
    const { markup } = read('x\ninclude::a.adoc[indent=1000]\ninclude::a.adoc[indent=1000]', { files: { 'a.adoc': 'x\n'.repeat(200_000) } });
    expect(markup.flatMap((text) => text.lines).reduce((sum, line) => sum + line.text.length, 0)).toBeLessThan(30_000_000);
  });

  it('is not read deeper than 200 blocks in each other', () => {
    const items = Array.from({ length: 300 }, (_, index) => `${'*'.repeat(index + 1)} x`).join('\n');
    const kinds = kindsOf(`${items}\n\n== Below`);
    expect(kinds.filter((kind) => kind === 'too-deep').length).toBeGreaterThan(90);
    expect(kinds.at(-1)).toBe('title');
    expect(kinds.slice(0, 150).every((kind) => kind === 'item')).toBe(true);
  });

  it('ends where a file includes itself', () => {
    const files = { 'a.adoc': 'x\n\ninclude::a.adoc[]\n\ninclude::a.adoc[]\n' };
    expect(titlesOf('include::a.adoc[]\n\n== Below', { files })).toEqual(['section 1 Below']);
    expect(new Set(eventsOf('include', 'include::a.adoc[]', { files }).map((event) => event.outcome))).toEqual(new Set(['read', 'text', 'unavailable']));
  });

  it('does not let entries that double each other fill the memory', () => {
    const entries = Array.from({ length: 60 }, (_, index) => `:a${index + 1}: {a${index}}{a${index}}`).join('\n');
    expect(read(`:a0: xx\n${entries}`).attributes.get('a60')?.length).toBeLessThan(100_000);
  });

  it('counts huge numbers in tables and indents as large ones', () => {
    expect(kindsOf('[cols="99999999*"]\n|===\n9999999*|a\n9999999.9999999+|b\n|===')).toHaveLength(5);
    expect(titlesOf('include::a.adoc[indent=99999999]\n\n== Below', { files: { 'a.adoc': 'x' } })).toEqual(['section 1 Below']);
  });
});

const unsure = (text: string, files?: Record<string, string>): number[] => unsureLines(read(text, { files }), 'main.adoc');

describe('the lines a reading cannot vouch for', () => {
  it('are none when all is known', () => {
    expect(unsure('a\n\ninclude::b.adoc[]\n\nc', { 'b.adoc': 'b' })).toEqual([]);
    expect(unsure('a\n\ninclude::b.adoc[]\n\nc', {})).toEqual([]);
  });

  it('are those a condition leaves out', () => {
    expect(unsure('a\nifdef::x[]\nb\nendif::[]\nc')).toEqual([3]);
  });

  it('are all below an include whose text is not known', () => {
    expect(unsure('a\n\ninclude::b.adoc[]\n\nc')).toEqual([4, 5]);
    const known = readStructure('a\ninclude::b.adoc[]\nc', { file: 'main.adoc', resolveInclude: (target) => (target === 'b.adoc' ? { file: target, content: 'x\ninclude::c.adoc[]\ny' } : 'unavailable') });
    expect([unsureLines(known, 'main.adoc'), unsureLines(known, 'b.adoc'), unsureLines(known, 'nowhere')]).toEqual([[3], [1, 3], []]);
  });

  it('are all of a file that is read below such an include', () => {
    const structure = readStructure('include::a.adoc[]\n\ninclude::nope.adoc[]\n\ninclude::b.adoc[]', {
      file: 'main.adoc', resolveInclude: (target) => (target === 'nope.adoc' ? 'unavailable' : { file: target, content: target === 'a.adoc' ? 'include::c.adoc[]\n\nx' : 'x' }),
    });
    expect(['a.adoc', 'b.adoc', 'c.adoc', 'main.adoc'].map((file) => unsureLines(structure, file))).toEqual([[], [1], [], [4, 5]]);
  });

  it('are those below such an include in a cell too, although another stands below it', () => {
    expect(unsure('|===\na|include::x[]\n== H\n\ninclude::y[]\n|===\n\nb')).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  it('are a comment or a joint right above such an include, which can be text for what comes below', () => {
    expect(unsure('* a\n+\ninclude::b.adoc[]')).toEqual([2]);
    expect(unsure('* a\n/// x\ninclude::b.adoc[]')).toEqual([2]);
    expect(unsure('// x\ninclude::b.adoc[]')).toEqual([]);
    expect(unsure('* a\n+\nb\n\ninclude::b.adoc[]')).toEqual([]);
  });

  it('are the rows of a table above such an include, which can make titles of the first ones or complete the last', () => {
    expect(unsure('a\n\n|===\n|b\n|c\ninclude::b.adoc[]\n|===')).toEqual([4, 5, 7]);
    expect(unsure('* a\n+\n|===\n|b\ninclude::b.adoc[]\n|===')).toEqual([4, 6]);
    expect(unsure('|===\n|b\n|===\n\ninclude::b.adoc[]')).toEqual([]);
    const text = '|===\ninclude::a.adoc[]\n|===';
    const structure = readStructure(text, { file: 'main.adoc', resolveInclude: (target) => (target === 'a.adoc' ? { file: target, content: '|b\ninclude::b.adoc[]\n|c' } : 'unavailable') });
    expect([unsureLines(structure, 'a.adoc'), unsureLines(structure, 'main.adoc')]).toEqual([[1, 3], [3]]);
  });

  it('are none for an id right above such an include, which belongs to what it holds', () => {
    for (const text of ['[[q]]\ninclude::b.adoc[]', '== H\n\n[#q]\n.T <<x>>\n\ninclude::b.adoc[]', '* a\n+\n[[q]]\ninclude::b.adoc[]']) expect([text, idsOf(text)]).toEqual([text, ['q']]);
    expect(shownTextsOf('[#q]\n.T <<x>>\ninclude::b.adoc[]')).toEqual(['T <<x>>']);
    expect(idsOf('[[q]]')).toEqual([]);
    expect(idsOf('[[q]]\ninclude::b.adoc[]', { files: {} })).toEqual(['q']);
    expect(idsOf('[[q]]\ninclude::b.adoc[]', { files: { 'b.adoc': '' } })).toEqual([]);
  });

  it('are those that are nested too deep', () => {
    const items = Array.from({ length: 250 }, (_, index) => `${'*'.repeat(index + 1)} x`).join('\n');
    expect(unsure(items).length).toBeGreaterThan(40);
  });

  it('is read in time where many cells stand in a document with many attributes', () => {
    const entries = Array.from({ length: 6000 }, (_, index) => `:n${index}: v`).join('\n');
    const start = performance.now();
    read(`${entries}\n\n|===\n${'a|{counter:x}\n'.repeat(10_000)}|===`);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('reads the copies of cells no more often than it can afford', () => {
    const start = performance.now();
    read(`|===\n${`1000*a|{counter:x}\n${'x\n\n'.repeat(200)}`.repeat(20)}|===`);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('are the line of text above such an include too, which may be a title', () => {
    expect(unsure('a\ninclude::b.adoc[]')).toEqual([1]);
    expect(unsure('a\nifndef::x[]\ninclude::b.adoc[]\nendif::[]')).toEqual([1, 4]);
    for (const line of ['* a', 'a:: b', ' a', 'image::a.png[]', '```js']) expect([line, unsure(`${line}\ninclude::b.adoc[]`)]).toEqual([line, [1]]);
    for (const line of ['----', '== a', '.a', ':a: b', '// a', '[a]']) expect([line, unsure(`${line}\ninclude::b.adoc[]`)]).toEqual([line, []]);
    const known = readStructure('a\ninclude::b.adoc[]', { file: 'main.adoc', resolveInclude: (target) => (target === 'b.adoc' ? { file: target, content: 'include::c.adoc[]' } : 'unavailable') });
    expect(unsureLines(known, 'main.adoc')).toEqual([1]);
  });

  it('are a title that only such an include can part from the line that underlines it', () => {
    expect(unsure('foo\ninclude::b.adoc[]\n---')).toEqual([1, 3]);
    expect(unsure('foo\n---\ninclude::b.adoc[]\n\nbar\n---')).toEqual([4, 5, 6]);
    expect(unsure('[pass]\nfoo\ninclude::b.adoc[]')).toEqual([2]);
  });

  it('are that line too when something without a line of its own stands between', () => {
    expect(unsure('a\nifdef::x[]\nb\nendif::[]\ninclude::b.adoc[]')).toEqual([1, 3]);
    const files: Record<string, string> = { empty: '', blank: 'b\n\n', full: 'x\ny' };
    const below = (name: string) => readStructure(`a\ninclude::${name}[]\ninclude::u[]`, { file: 'main.adoc', resolveInclude: (target) => (files[target] === undefined ? 'unavailable' : { file: target, content: files[target] }) });
    expect(unsureLines(below('empty'), 'main.adoc')).toEqual([1]);
    expect(unsureLines(below('blank'), 'main.adoc')).toEqual([]);
    expect(unsureLines(below('full'), 'main.adoc')).toEqual([]);
    expect(unsureLines(below('full'), 'full')).toEqual([2]);
  });

  it('are the rows of a table only where such an include stands among them', () => {
    expect(doubtful('include::u[]\n\n|===\n|a\n|===')).toEqual([]);
    expect(doubtful('|===\n|a\n|===\n\ninclude::u[]\n\n|===\n|b\n|===')).toEqual([]);
    expect(doubtful('|===\n|a\ninclude::u[]\n|===')).toEqual([['main.adoc', [2]]]);
    expect(doubtful('include::u[]\n\n|===\ninclude::b[]\n|===', { b: '|a\n|b' })).toEqual([]);
    expect(doubtful('|===\n|a\ninclude::b[leveloffset=1]\ninclude::u[]\n|===', { b: '|b' })).toEqual([['main.adoc', [2]], ['b', [1]]]);
  });
});
