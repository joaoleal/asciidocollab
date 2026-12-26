import { eventsOf, kindsOf, read, shownTextsOf, titlesOf } from './reading';

/** What each region the document leaves out needs, where `a` is set. */
const needsOf = (directive: string): Array<ReadonlyArray<readonly [string, boolean]>> => read(`${directive}\nx\nendif::[]`, { attributes: { a: '' } }).skippedRegions.map(({ needs }) => [...needs]);

describe('conditional directives', () => {
  it('leave out the lines of a region whose condition is not met', () => {
    expect(kindsOf('ifdef::x[]\n== a\n\nendif::[]\nb')).toEqual(['directive', 'skipped', 'skipped', 'directive', 'text']);
    expect(kindsOf('ifndef::x[]\na\nendif::[]\nb')).toEqual(['directive', 'text', 'directive', 'text']);
  });

  it.each([
    ['ifdef::a[]', true], ['ifdef::b[]', false], ['ifdef::a,b[]', true], ['ifdef::a+b[]', false], ['ifdef::A[]', true],
    ['ifndef::a[]', false], ['ifndef::b[]', true], ['ifndef::a,b[]', false], ['ifndef::a+b[]', true],
    ['ifeval::["{a}" == "1"]', true], ['ifeval::[{a} > 0]', true], ['ifeval::[{a} >= 1.5]', false], ['ifeval::[{a} < 2]', true], ['ifeval::[{a} <= 0]', false], ['ifeval::[{a} != 1]', false],
    ['ifeval::["1"\t== "1"]', false], ['ifeval::["1" ==\t"1"]', false], ['ifeval::["1"  ==  "1"]', true],
    ["ifeval::['x' < 'y']", true], ['ifeval::["{b}" == ""]', true], ['ifeval::[{b} == 1]', false], ['ifeval::[true == true]', true], ['ifeval::[true == 1]', false], ['ifeval::[{sp} == {sp}]', true], ['ifeval::[{sp} == 1]', false],
  ])('decide %s', (directive, isMet) => {
    expect(shownTextsOf(`${directive}\ntext\nendif::[]`, { attributes: { a: '1' } })).toEqual(isMet ? ['text'] : []);
  });

  it('know the attributes Asciidoctor sets itself', () => {
    expect(shownTextsOf('ifdef::asciidoctor[a]\nifdef::sectids[b]\nifdef::doctype-article[c]\nifdef::doctype-book[d]')).toEqual(['a', 'b', 'c']);
  });

  it('can hold their text on the same line, which is a line like any other', () => {
    expect(titlesOf('ifndef::x[== One]\n\nifdef::x[== Two]')).toEqual(['section 1 One']);
    expect(kindsOf('ifndef::x[== One]\n\nifdef::x[== Two]')).toEqual(['title', 'blank', 'skipped']);
    expect(eventsOf('heading', 'ifndef::x[== One]')[0]?.place).toEqual({ file: 'main.adoc', line: 1, from: 13, to: 16 });
    expect(kindsOf('ifndef::x[ifndef::y[a]]')).toEqual(['text']);
  });

  it('stand in each other', () => {
    expect(kindsOf('ifdef::x[]\nifndef::x[]\na\nendif::[]\nb\nendif::[]\nc')).toEqual(['directive', 'skipped', 'skipped', 'skipped', 'skipped', 'directive', 'text']);
  });

  it('end with an `endif` that names the same attributes or none', () => {
    expect(kindsOf('ifdef::x[]\na\nendif::y[]\nb\nendif::X[]\nc')).toEqual(['directive', 'skipped', 'skipped', 'skipped', 'directive', 'text']);
    expect(kindsOf('endif::[]\na')).toEqual(['directive', 'text']);
  });

  it('open nothing when they are not well formed', () => {
    expect(kindsOf('ifdef::[]\na\nifeval::[x]\nb\nifeval::x[1 == 2]\nc')).toEqual(['directive', 'text', 'directive', 'text', 'directive', 'text']);
  });

  it('are text behind a backslash', () => {
    expect(shownTextsOf(String.raw`\ifdef::x[]`)).toEqual(['ifdef::x[]']);
  });

  it('count in code, but not in comment blocks', () => {
    expect(kindsOf('----\nifdef::x[]\na\nendif::[]\n----')).toEqual(['fence', 'directive', 'skipped', 'directive', 'fence']);
    expect(kindsOf('////\nifdef::x[]\n////\na')).toEqual(['comment', 'comment', 'comment', 'text']);
  });

  it('see an entry as soon as its line is read', () => {
    expect(titlesOf(':x: 1\nifdef::x[]\n:y: 1\nendif::[]\n\nifdef::y[== One]')).toEqual(['section 1 One']);
    expect(titlesOf('text\n:x: 1\n\nifdef::x[== One]')).toEqual([]);
    expect(titlesOf(':x: 1\n:x!:\n\nifdef::x[== One]')).toEqual([]);
  });

  it('are named by what they would have to find', () => {
    expect(['ifdef::a+b[]', 'ifdef::b,c[]', 'ifndef::a,b[]', 'ifndef::a[]'].map((directive) => needsOf(directive))).toEqual([[[['b', true]]], [[['b', true], ['c', true]]], [[['a', false]]], [[['a', false]]]]);
  });

  it('are named with the regions they leave out', () => {
    expect(read('ifdef::a+b[]\nx\nendif::[]\nifeval::[1 == 2]\ny\nendif::[]').skippedRegions).toEqual([
      { needs: new Map([['a', true], ['b', true]]), place: { file: 'main.adoc', line: 1, from: 0, to: 12 }, files: new Set(['main.adoc']), end: { file: 'main.adoc', line: 3, from: 15, to: 24 } },
      { needs: new Map([['1 == 2', true]]), place: { file: 'main.adoc', line: 4, from: 25, to: 41 }, files: new Set(['main.adoc']), end: { file: 'main.adoc', line: 6, from: 44, to: 53 } },
    ]);
  });

  it('are text with a line separator between the brackets', () => {
    expect(kindsOf('ifdef::x[a\u2028b]\n\nifdef::x[c]')).toEqual(['text', 'blank', 'skipped']);
  });
});
