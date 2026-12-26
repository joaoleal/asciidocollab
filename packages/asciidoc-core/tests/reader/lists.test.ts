import { idsOf, kindsOf, read, shownTextsOf, titlesOf } from './reading';

describe('lists', () => {
  it('hold terms with a line separator in their text, but not in the term, which can end in one below another', () => {
    expect(kindsOf('a:: b\u2028c\nd:: e')).toEqual(['term', 'term']);
    expect(kindsOf('a\u2028b:: c\nd:: e')).toEqual(['text', 'text']);
    expect(kindsOf('a:: b\nc:: d\u2028e\nf\u2028:: g')).toEqual(['term', 'term', 'term']);
    expect(titlesOf('a::\nb\u2028::\n\ntext\n----')).toEqual([]);
  });

  it('end above an indented line with a line separator in it', () => {
    expect(titlesOf('* a\n\n  b\u2028c\n--\n\n== Title')).toEqual([]);
    expect(titlesOf('* a\n\n  b\n--\n\n== Title')).toEqual(['section 1 Title']);
  });

  it.each(['* a\n* b', '- a\n- b', '. a\n. b', '1. a\n2. b', 'a. a\nb. b', '<1> a\n<2> b', '* a\n** b', '. a\n* b'])('hold the items of %j', (text) => {
    expect(kindsOf(text)).toEqual(['item', 'item']);
  });

  it('go on below blank lines and comments', () => {
    expect(kindsOf('* a\n\n\n* b\n// c\n* d\n\n// c\n\n* e')).toEqual(['item', 'blank', 'blank', 'item', 'comment', 'item', 'blank', 'comment', 'blank', 'item']);
  });

  it('take text below an item up to a blank line', () => {
    expect(kindsOf('* a\nb\n  c\n\nd')).toEqual(['item', 'text', 'text', 'blank', 'text']);
    expect(shownTextsOf('* a\nb\n\nc')).toEqual(['a', 'b', 'c']);
  });

  it('take an indented paragraph as code', () => {
    expect(kindsOf('* a\n\n  b\n  c\n\n* d')).toEqual(['item', 'blank', 'verbatim', 'verbatim', 'blank', 'item']);
  });

  it('take the block below a `+`', () => {
    expect(kindsOf('* a\n+\nb\n+\n----\n* c\n----\n* d')).toEqual(['item', 'joint', 'text', 'joint', 'fence', 'verbatim', 'fence', 'item']);
  });

  it('take what stands above that block with it', () => {
    expect(kindsOf('* a\n+\n[[id]]\n.Title\n:x: 1\nb')).toEqual(['item', 'joint', 'attributes', 'block-title', 'entry', 'text']);
    expect(idsOf('* a\n+\n[[id]]\nb')).toEqual(['id']);
  });

  it('take a second `+` for text', () => {
    expect(kindsOf('* a\n+\n+\nb')).toEqual(['item', 'joint', 'text', 'text']);
  });

  it('take a block for an item further up when a blank line stands before the `+`', () => {
    expect(kindsOf('* a\n** b\n\n+\nc\n\n* d')).toEqual(['item', 'item', 'blank', 'joint', 'text', 'blank', 'item']);
  });

  it('end above a block that is not joined and above a title', () => {
    expect(kindsOf('* item one\n----\n* b\n----')).toEqual(['item', 'fence', 'verbatim', 'fence']);
    expect(titlesOf('* a\n\n== One\n\n* b\n== Not one')).toEqual(['section 1 One']);
  });

  it('make an id above their text lead nowhere', () => {
    expect(read('* a\n[[id]]\nb').events).toMatchObject([{ type: 'anchor', id: 'id', isTarget: false }]);
  });

  it('can stand in each other in any mix', () => {
    expect(kindsOf('* a\n. b\n** c\nd:: e\n. f\n* g')).toEqual(['item', 'item', 'item', 'term', 'item', 'item']);
  });

  it('are one text with the lines below them', () => {
    expect(read('* a\nb\n+\nc\n* d:: e\nf').markup.map(({ lines }) => lines.map((line) => line.text))).toEqual([['a', 'b'], ['c'], ['d:: e', 'f']]);
    expect(read('a:: b\nc\nd::\ne\nf').markup.map(({ lines }) => lines.map((line) => line.text))).toEqual([['a'], ['b', 'c'], ['d'], ['e', 'f']]);
  });

  it('take the block below a joined nested list', () => {
    expect(kindsOf('* a\n+\n. b\n+\nc\n\n\n+\nd')).toEqual(['item', 'joint', 'item', 'joint', 'text', 'blank', 'blank', 'joint', 'text']);
  });

  it('may have an indented paragraph joined to them', () => {
    expect(kindsOf('* a\n+\n  b\n  // c\n+\nd')).toEqual(['item', 'joint', 'verbatim', 'verbatim', 'joint', 'text']);
    expect(kindsOf('a:: b\n+\n  c\nd:: e')).toEqual(['term', 'joint', 'verbatim', 'term']);
  });

  it('may end with a `+` that joins nothing', () => {
    expect(kindsOf('* a\n+')).toEqual(['item', 'joint']);
    expect(kindsOf('* a\n+\n\nb')).toEqual(['item', 'joint', 'blank', 'text']);
  });

  it('leave their own text alone when it is empty', () => {
    expect(kindsOf('*\n\n* {empty}\n+\nx')).toEqual(['text', 'blank', 'item', 'joint', 'text']);
  });

  it('take every other `+` in a row for text', () => {
    expect(kindsOf('* a\n+\n+\n+\nb')).toEqual(['item', 'joint', 'text', 'joint', 'text']);
    expect(shownTextsOf('* a\n+\n+\n+\nb')).toEqual(['a', '+', 'b']);
  });

  it('hold one of another kind below a blank line', () => {
    expect(kindsOf('* a\n\n. b\n\nc')).toEqual(['item', 'blank', 'item', 'blank', 'text']);
  });

  it('wait below a blank line for the text of a term in them', () => {
    expect(kindsOf('* a\nb::\n\n  c')).toEqual(['item', 'term', 'blank', 'text']);
    expect(kindsOf('* a\nb::\n\nc\n* d')).toEqual(['item', 'term', 'blank', 'text', 'item']);
  });

  it('end in blank lines with nothing but a region that is left out below it', () => {
    expect(kindsOf('* a\n\n\nifdef::x[]\nb\nendif::[]')).toEqual(['item', 'blank', 'blank', 'directive', 'skipped', 'directive']);
  });
});

describe('description lists', () => {
  it('have terms with text beside or below them', () => {
    expect(kindsOf('a:: b\nc::\nd\ne::\n\n  f\n\ng')).toEqual(['term', 'term', 'text', 'term', 'blank', 'text', 'blank', 'text']);
    expect(shownTextsOf('a:: b\nc::\n\nd')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('may have several terms for one text, and other marks for deeper ones', () => {
    expect(kindsOf('a::\nb:: c\nd::: e\nf;; g\nh:: i')).toEqual(['term', 'term', 'term', 'term', 'term']);
  });

  it('hold other lists', () => {
    expect(kindsOf('a::\n* b\n* c\n\nd::\n\n. e')).toEqual(['term', 'item', 'item', 'blank', 'term', 'blank', 'item']);
  });

  it('end below a text and a blank line', () => {
    expect(kindsOf('a:: b\n\nc\n\nd:: e')).toEqual(['term', 'blank', 'text', 'blank', 'term']);
  });

  it('end at a sibling below blank lines, whatever is left open above it', () => {
    expect(kindsOf('- a\n+\n\n\n- b\n\n== Below')).toEqual(['item', 'joint', 'blank', 'blank', 'item', 'blank', 'title']);
    expect(idsOf('- a\n[[id]]\n\n\n- b')).toEqual([]);
  });

  it('take indented lines that are joined to them up to the next blank line', () => {
    expect(kindsOf('* a\n+\n  b\n* c')).toEqual(['item', 'joint', 'verbatim', 'verbatim']);
    expect(kindsOf('* a\n+\n b\n....\n\n== Below')).toEqual(['item', 'joint', 'verbatim', 'fence', 'blank', 'title']);
    expect(titlesOf('a:: b\n+\n\t====\n====\n\n== Below')).toEqual(['section 1 Below']);
  });

  it('keep attributes below them only for a list', () => {
    expect(idsOf('a::\n[[id]]\n* b')).toEqual(['id']);
    expect(idsOf('a:: b\n[[id]]\nc')).toEqual(['id']);
    expect(kindsOf('a:: b\n[[id]]')).toEqual(['term', 'attributes']);
    expect(kindsOf('a:: b\n[[id]]\n----\nx\n----')).toEqual(['term', 'attributes', 'fence', 'verbatim', 'fence']);
    expect(kindsOf('a:: b\n[[id]]\n\nc:: d')).toEqual(['term', 'attributes', 'blank', 'term']);
  });

  it('lose the first character of attributes below them for the backslash of an escaped directive', () => {
    const escaped = String.raw`\ifdef::x[]`;
    expect(shownTextsOf(`a:: b\n[verse]\n${escaped}\n----\n\n== In`)).toEqual(['a', 'b', 'verse]', escaped]);
    expect(idsOf(`a:: b\n[[c]]\n[[d]]\n\n${escaped}`)).toEqual(['d']);
    expect(shownTextsOf(`a:: b\n[verse]\n${escaped} c:: d`)).toEqual(['a', 'b', String.raw`\ifdef::x[] c:: d`]);
    expect(shownTextsOf(`a:: b\n\n[verse]\n${escaped}`)).toEqual(['a', 'b', 'verse]', escaped]);
    expect(shownTextsOf(`* c\na:: b\n[verse]\n${escaped}`)).toEqual(['c', 'a', 'b', 'ifdef::x[]']);
    expect(shownTextsOf(`a:: b\n[verse]\nc`)).toEqual(['a', 'b', 'c']);
  });

  it('take a joined block', () => {
    expect(kindsOf('a:: b\n+\n====\nc:: d\n====\ne:: f')).toEqual(['term', 'joint', 'fence', 'term', 'fence', 'term']);
  });

  it('take a break or a macro under a term as its text', () => {
    expect(kindsOf("a::\n'''\n\nb::\nimage::x.png[]")).toEqual(['term', 'text', 'blank', 'term', 'macro']);
  });

  it('take a callout for one although its text ends like a term', () => {
    expect(titlesOf('<1> Calls foo::\n\n== Below')).toEqual(['section 1 Below']);
    expect(kindsOf('<1> Uses std:: to call\n<2> b;;')).toEqual(['item', 'item']);
  });

  it('take an indented rule with a tab for an item', () => {
    expect(kindsOf(' \t- - -\na')).toEqual(['item', 'text']);
    expect(kindsOf('\t* * *')).toEqual(['item']);
    expect(kindsOf('   - - -\na')).toEqual(['break', 'text']);
  });
});
