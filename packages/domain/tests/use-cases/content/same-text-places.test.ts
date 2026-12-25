import { computeEdits, extractSymbols, nameMatcher } from '../../../src/use-cases/content/rename-symbol-rewrite';
import { applyEdits } from '../../../src/use-cases/content/rewrite-file';
import { editsOfSameText } from '../../../src/use-cases/content/same-text-places';

/** Renames `old` to `new` in what the scan finds, and where the same text may be read as well. */
function rename(kind: 'attribute' | 'anchor', content: string): string {
  const edits = computeEdits(kind, 'old', 'new', content, extractSymbols('', content), nameMatcher(kind, 'old'));
  return applyEdits(content, [...edits, ...editsOfSameText(content, { edits })]);
}

const HEAD = ':old: x\n\n{old}\n\n';
const NEW_HEAD = ':new: x\n\n{new}\n\n';

/** What a rename makes of a text below a definition and a use of the attribute. */
function below(content: string): string {
  const renamed = rename('attribute', HEAD + content);
  expect(renamed.startsWith(NEW_HEAD)).toBe(true);
  return renamed.slice(NEW_HEAD.length);
}

const SAMPLE = '----\n${old} :old:\n----\n';
const CHANGED_SAMPLE = '----\n${new} :new:\n----\n';

describe('editsOfSameText', () => {
  it.each([
    '',
    '[source,ruby]\n',
    '[subs=quotes]\n',
    '[subs="+quotes,-attributes"]\n',
    '.Title of {product}\n',
    '[subs=attributes]\nText.\n\n',
    `[subs=attributes]\n....\nx\n....\n\n`,
    '====\nx\n====\n\n',
    'Title\n=====\n\n====\nx\n====\n\n----\n====\n----\n\n',
    '[square]\n* item\n// note\n+\n',
    'Some longer text.\n',
    '. Install g++\n+\n[source]\n',
    '[[a]]\n[.lead]\n[#b,role=x]\nSome longer text.\n',
    'install::\n\n----\na\n----\n\n',
    '////\nifdef::x[]\n////\n\n',
    '[[a]]\n== Title\n[source]\n',
    '[[a]]\nTitle\n~~~~~\n',
    '[[a]]\nimage::x.png[]\n',
    'ifdef::x[]\n[NOTE]\n====\nText.\n====\nendif::[]\n\n',
    'ifdef::x[]\n[[a]]\nSome text.\n\nendif::[]\n',
    'term::\n\n',
    'term:: text\n\n\n',
    '```ruby\nx\n```\n\n',
    'Some text\n[source]\n',
    'ifdef::x[]\n----\ny\n----\nendif::[]\n\n',
    '----\n====\nifdef::x[]\ny\nendif::[]\n----\n\n',
  ])('leaves a code sample alone below %j', (above) => {
    expect(below(`${above}${SAMPLE}Run g++\n`)).toBe(`${above}${SAMPLE}Run g++\n`);
  });

  it.each([
    '[subs=attributes]\n',
    '[source,xml,subs="attributes+"]\n',
    "[subs='+macros']\n.Title\n// note\n",
    '[subs=normal]\n\n',
    '[subs=attributes]\n////\nnote\n////\n',
    '[subs="{code-subs}"]\n',
    '[verse]\n',
    '[source,{code-options}]\n',
    'ifdef::x[[subs=attributes]]\n',
    'Some text\n[subs=attributes]\n\n',
    '[subs=attributes]\n:y: Long \\\nvalue\n\n',
    '[subs=attributes]\nifdef::x[Text.]\n\n',
    'Some text\n:y: no entry \\\n[subs=attributes]\n',
    'ifdef::x[]\n[subs=attributes]\nendif::[]\n',
    '[subs=attributes]\nifdef::x[]\nText.\nendif::[]\n',
  ])('renames in a code sample that may be read by its attributes, below %j', (above) => {
    expect(below(above + SAMPLE)).toBe(above + CHANGED_SAMPLE);
  });

  it.each([
    ['a paragraph that reads no macros', '[source,subs=attributes]\ncurl +{old}+\n\n'],
    ['a paragraph with a `pass:[]`', 'See pass:[{old} and\n{old}].\n\n'],
    ['an attribute value with what looks like a comment', ':y: https: \\\n//{old}/lib\n\n'],
    ['a paragraph with a `pass:[]` around a `+`', 'See pass:[x\n+\n{old} y].\n\n'],
    ['a formula with a pass macro', 'stem:[f pass:a[{old}]]\n\n'],
    ['a wrapped list item with what looks like a comment', 'term:: text\n more\n// {old}\n\n'],
    ['a block in a list item with what looks like a title', '. x\n[source,subs=attributes]\n== Sec\n// {old}\n\n'],
    ['a block macro with attributes in a list', '* item\n[subs="+attributes"]\nimage::{old}.png[]\n{old} +++x+++\n\n'],
    ['a paragraph with a plus before a passthrough', 'Adds +5\nto {old}. See +++<b>raw</b>+++ {old}.\n\n'],
    ['lines with a plus that go on into a passthrough', 'C++\n{old}\n* a ++x++ {old}\n\n'],
    ['an attribute value around a condition', ':y: https: \\\nifdef::x[]\n//{old}/lib\nendif::[]\n{set:old:y}\n\n'],
    ['an attribute value below text that the render may skip', 'ifdef::x[]\nText\nendif::[]\n:y: a \\\n{set:old:y}\n\n'],
    ['an attribute value and a paragraph right below it', ':y: v \\\n// {old}\npass:[{old}]\n\n'],
    ['a verse', '[verse]\nRoses\n// {old}\n\n'],
    ['a verse with what looks like a sample', '[verse]\n____\n....\n{old}\n....\n____\n\n'],
    ['an open block with the style of a sample', '[source,subs=attributes]\n--\n+{old}+\n// {old}\n--\n\n'],
  ])('renames all of %s, and no sample below it', (_what, text) => {
    expect(below(text + SAMPLE)).toBe(text.replaceAll('old', 'new') + SAMPLE);
  });

  it('leaves a literal alone beside a plus within a word or between two parts of a list item', () => {
    const text = '* Press Ctrl+C.\n+\nWrite `+{old}+` or +++{old}+++.\n';
    expect(below(text)).toBe(text);
  });

  it('leaves an escaped reference alone there', () => {
    expect(below('[subs=attributes]\n----\n\\{old}\n----\n')).toBe('[subs=attributes]\n----\n\\{old}\n----\n');
  });

  it('renames an anchor in such a sample too', () => {
    expect(rename('anchor', '[[old]]\n<<old>>\n\n[subs=macros]\n----\n<<old>>\n----\n\n----\n<<old>>\n----\n'))
      .toBe('[[new]]\n<<new>>\n\n[subs=macros]\n----\n<<new>>\n----\n\n----\n<<old>>\n----\n');
  });

  it.each([
    ['a block around it that ends first', '====\n----\ncode\n====\n'],
    ['a region the render may skip', 'ifdef::x[]\n----\nendif::[]\n'],
    ['a line the render may skip', 'ifdef::x[----]\n'],
    ['what looks like a comment in a region the render may skip', 'ifdef::x[]\n////\nendif::[]\n{x}\n////\n'],
    ['a region that ends in a sample', 'ifdef::x[]\n----\nendif::[]\nifdef::x[]\ncode\n----\nendif::[]\n'],
    ['what is the underline of a title', ':note: Long \\\nvalue\nTitle\n-----\nText.\n\n'],
    ['a paragraph with a style that goes on below what looks like a title', '[source]\nx\nTitle\n~~~~~\n----\ncode\n'],
    ['an attribute value that goes on with it', ':y: Long \\\n----\n'],
    ['a title whose text depends on a condition', 'ifdef::x[]\nTitle A\nendif::[]\nifndef::x[]\nTitle\nendif::[]\n-----\n'],
    ['a title in a conditional', 'ifdef::x[Title]\n-----\n'],
    ['a sample two lines below a term, which ends at a blank line', 'term::\n\n\n----\ncode\n\n{x}\n----\n'],
    ['a paragraph with a style', '[source]\nsome text\n----\ncode\n'],
    ['a paragraph with a style, for a block around others', '[quote]\nsome text\n====\n\n----\nx\n====\ny\n'],
    ['a paragraph with a style and what looks like attributes', '[source]\n+\n[NOTE]\n----\ncode\n'],
    ['a block that ends in what looks like a table', '--\n|===\n--\n|x\n|===\n----\nx\n----\n'],
    ['a table cell', '|===\na|----\ncode\n----\n|===\n'],
  ])('renames below the fence of %s, which the scan may take for another', (_what, above) => {
    expect(below(`${above}\n${SAMPLE}\n{old}\n`)).toBe(`${above}\n${CHANGED_SAMPLE}\n{new}\n`);
  });

  it.each(['|===', '|====', '!===', ',===', ':==='])('renames in a table between %s, up to its end', (fence) => {
    const cells = (name: string) => `${fence}\n|x a|y ! stem:[{${name}}]\n----\nls | {${name}}\n----\n${fence}\n\n`;
    expect(below(cells('old') + SAMPLE)).toBe(cells('new') + SAMPLE);
  });

  it('renames in a sample that has no end yet', () => {
    expect(below('----\n{old}\n')).toBe('----\n{new}\n');
    expect(below('----\n{old}\n----')).toBe('----\n{old}\n----');
  });

  it('renames down to the end of a file in a table that is not closed, or starts in two regions', () => {
    expect(below(`|===\n|\n${SAMPLE}`)).toBe(`|===\n|\n${CHANGED_SAMPLE}`);
    const starts = 'ifdef::x[]\n|===\nendif::[]\nifndef::x[]\n|===\nendif::[]\n|\n';
    expect(below(`${starts}${SAMPLE}|===\n`)).toBe(`${starts}${CHANGED_SAMPLE}|===\n`);
  });

  it.each(['ifdef', 'ifndef'])('renames an %s in a code sample, which decides the line all the same', (condition) => {
    const sample = `${condition}::old[:old: y]\nx ${condition}::old[:old: y]`;
    expect(rename('attribute', `${condition}::old[:old: y]\n\n----\n${sample}\n----\n`))
      .toBe(`${condition}::new[:new: y]\n\n----\n${condition}::new[:new: y]\nx ${condition}::old[:old: y]\n----\n`);
  });

  it('renames in a comparison in a code sample, which decides the lines below it', () => {
    expect(below('----\nifeval::["{old}" == "x"]\n{old}\nendif::[]\n----\n')).toBe('----\nifeval::["{new}" == "x"]\n{old}\nendif::[]\n----\n');
  });

  it('finds another include of the same path with every name in it, and takes no name in it for a reference', () => {
    const table = '|===\n|x a|include::{old}/{old}.adoc[]\n|===\n\n[subs=attributes]\n----\n{old} include::{old}/{old}.adoc[]\n----\n';
    const content = `:old: x\n\ninclude::{old}/{old}.adoc[]\n\n${table}`;
    // In the table the scan finds each name by itself.
    expect(rename('attribute', content)).toBe(content.replaceAll('old', 'new'));
    const noReference = ':old: x\n\ninclude::{old}/a.adoc[]\n\n[subs=attributes]\n----\n{old}\n----\n';
    expect(rename('attribute', noReference)).toBe(':new: x\n\ninclude::{new}/a.adoc[]\n\n[subs=attributes]\n----\n{old}\n----\n');
  });

  it('is sure of nothing below a table that may end in a region the render skips', () => {
    const table = '|===\n|x\nifndef::y[]\n|===\nendif::[]\n|===\n';
    expect(below(`${table}|y\n${SAMPLE}`)).toBe(`${table}|y\n${CHANGED_SAMPLE}`);
  });

  it('takes the first change found for a text that is changed in two ways', () => {
    const image = 'image::a.png[]\n';
    const content = `${image}\n[subs=macros]\n----\n${image}----\n\n${image}`;
    const edits = [[0, 'b.png'], [content.lastIndexOf(image), 'c.png']].map(([from, insert]) =>
      ({ from: Number(from) + 7, to: Number(from) + 12, insert: String(insert), place: { from: Number(from), to: Number(from) + 14 } }));
    expect(applyEdits(content, [...edits, ...editsOfSameText(content, { edits })]))
      .toBe('image::b.png[]\n\n[subs=macros]\n----\nimage::b.png[]\n----\n\nimage::c.png[]\n');
  });

  it('looks through a long run of comment lines, or a long file below an unsure fence, once', () => {
    const search = jest.spyOn(String.prototype, 'indexOf');
    try {
      for (const long of ['// note\n'.repeat(5000), `|===\n|----\nx\n----\n|===\n${'text\n'.repeat(5000)}`]) {
        search.mockClear();
        const content = HEAD + long;
        editsOfSameText(content, { edits: [{ from: 10, to: 13, insert: 'new', place: { from: 9, to: 14 } }] });
        expect(search.mock.calls.length).toBeLessThan(10);
      }
    } finally {
      search.mockRestore();
    }
  });
});
