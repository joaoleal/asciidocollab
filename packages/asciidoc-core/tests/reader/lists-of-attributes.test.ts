import { readAttributeList } from '../../src/reader/attribute-list';
import { readsCrossReferences, type Substitution } from '../../src/reader';
import { resolveSubstitutions } from '../../src/reader/substitutions';
import { kindsOf, read, shownTextsOf } from './reading';

/** What a list sets, by name. */
const listed = (text: string): Record<string, string | null> => Object.fromEntries([...readAttributeList(text)].map(([name, value]) => [name, value.text]));

describe('a list of attributes', () => {
  it.each([
    ['', {}],
    ['source,ruby', { 1: 'source', 2: 'ruby' }],
    ['source , ruby', { 1: 'source', 2: 'ruby' }],
    ['quote,Ada L.,"A, b"', { 1: 'quote', 2: 'Ada L.', 3: 'A, b' }],
    [',ruby', { 1: null, 2: 'ruby' }],
    ['a,', { 1: 'a', 2: null }],
    ['id=x,title="T, u",role=\'r\'', { id: 'x', title: 'T, u', role: 'r' }],
    [String.raw`title="a \" b"`, { title: 'a " b' }],
    ['title="open,x', { title: '"open', 2: 'x' }],
    ['a = b', { a: 'b' }],
    ['a=', { a: '' }],
    ['a=None', {}],
    ['opts="header, footer"', { 'header-option': '', 'footer-option': '' }],
    ['options=header', { 'header-option': '' }],
    ['%header,cols=2*', { 1: '%header', cols: '2*' }],
    ['"a" b', { 1: 'a', 2: 'b' }],
    ['two words', { 1: 'two words' }],
    ['a=b \t,c=d\u{A0} , e\f', { a: 'b', c: 'd\u{A0}', 3: 'e\f' }],
  ])('reads %j', (text, expected) => {
    expect(listed(text)).toEqual(expected);
  });

  it('knows where the values stand', () => {
    expect([...readAttributeList('a, id="x", b=y').values()].map(({ start }) => start)).toEqual([0, 7, 13]);
  });

  it('ends in blanks behind a quoted value', () => {
    expect(listed('"verse" ')).toEqual({ 1: 'verse' });
    expect(kindsOf('["verse" ]\n* a')).toEqual(['attributes', 'verbatim']);
  });

  it('takes no option from an empty place, and none from the word for no value', () => {
    expect(listed('opts=",header"')).toEqual({ 'header-option': '' });
    expect(listed('opts=None,title=None')).toEqual({});
  });

  it('gives a block macro the id and the title its references stand for', () => {
    const { events, markup } = read('image::a.png[id={y},title={t}]', { attributes: { y: 'k', t: 'T' } });
    expect(events).toMatchObject([{ type: 'anchor', id: 'k', place: { line: 1, from: 0 } }]);
    expect(markup.map(({ lines }) => lines[0]?.text)).toEqual(['T']);
  });

  it('takes the title away with an empty one', () => {
    expect(shownTextsOf('.Above\n[title=""]\na')).toEqual(['a']);
  });
});

describe('the steps a text goes through', () => {
  const usual: readonly Substitution[] = ['specialcharacters', 'callouts'];

  it.each<[string | undefined, readonly Substitution[]]>([
    [undefined, usual], ['', usual], ['none', []], ['quotes, macros', ['quotes', 'macros']], ['+quotes', ['specialcharacters', 'callouts', 'quotes']], ['quotes+', ['quotes', 'specialcharacters', 'callouts']],
    ['-callouts', ['specialcharacters']], ['nope', []], ['verbatim,specialchars', ['specialcharacters', 'callouts']], ['normal', ['specialcharacters', 'quotes', 'attributes', 'replacements', 'macros', 'post_replacements']],
  ])('are those that `subs` asks for with %j', (written, expected) => {
    expect(resolveSubstitutions(written, usual)).toEqual(expected);
  });

  it('have letters inside a line', () => {
    expect(resolveSubstitutions('q,a', [], 'inline')).toEqual(['quotes', 'attributes']);
    expect(resolveSubstitutions('v', [], 'inline')).toEqual(['specialcharacters']);
    expect(resolveSubstitutions('q', [])).toEqual([]);
  });

  it('find a cross reference only once its brackets are escaped', () => {
    expect(readsCrossReferences(['specialcharacters', 'macros'])).toBe(true);
    expect(readsCrossReferences(['macros', 'specialcharacters'])).toBe(false);
    expect(readsCrossReferences(['macros'])).toBe(false);
  });
});
