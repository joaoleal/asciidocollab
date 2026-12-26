import { eventsOf, idsOf, kindsOf, read, shownTextsOf, titlesOf } from './reading';

describe('titles of sections', () => {
  it('have the level of their marker or underline', () => {
    expect(titlesOf('== One\n\n=== Two\n\nThree\n~~~~~\n\n### Four\n\n====== Five')).toEqual(['section 1 One', 'section 2 Two', 'section 2 Three', 'section 2 Four', 'section 5 Five']);
  });

  it('need no blank line below, but one above when text stands there', () => {
    expect(kindsOf('== One\ntext\n== Not one')).toEqual(['title', 'text', 'text']);
  });

  it('move with the level offset, which counts on from the one before', () => {
    expect(titlesOf(':leveloffset: 1\n\n== One\n\n:leveloffset: +1\n\n== Two\n\n:leveloffset: -2\n\n== Three\n\n:leveloffset!:\n\n== Four')).toEqual(['section 2 One', 'section 3 Two', 'section 1 Three', 'section 1 Four']);
  });

  it('move by nothing with an offset that has no number', () => {
    expect(titlesOf(':leveloffset: 1\n:leveloffset: +\n\n== One')).toEqual(['section 2 One']);
  });

  it('take their id from above, or else from their end', () => {
    expect(eventsOf('heading', '== One [[a]]\n\n[[b]]\n== Two [[c]]\n\n[#d.role]\n== Three').map(({ title, id }) => [title, id])).toEqual([['One', 'a'], ['Two [[c]]', 'b'], ['Three', 'd']]);
    expect(idsOf('== One [[a]]\n\n[[b]]\n== Two [[c]]')).toEqual(['a', 'b']);
  });

  it('take the block title above them to the block below', () => {
    expect(shownTextsOf('.For the text\n== One\n\ntext')).toEqual(['One', 'For the text', 'text']);
  });

  it('that are discrete belong to no section', () => {
    expect(titlesOf('[discrete]\n== One\n\n[float#a]\nTwo\n---\n\n[discrete]\ntext')).toEqual(['discrete 1 One', 'discrete 1 Two']);
    expect(kindsOf('[discrete]\ntext')).toEqual(['attributes', 'text']);
  });

  it('are none in a block, a list item or a table', () => {
    expect(titlesOf('====\n== In a block\n====\n\n* item\n+\n== In an item\n\n|===\n|== In a cell\n|===')).toEqual([]);
  });

  it('that are discrete can stand in a block', () => {
    expect(titlesOf('====\n[discrete]\n== In a block\n====')).toEqual(['discrete 1 In a block']);
  });

  it('are text or nothing below a comment style', () => {
    expect(titlesOf('[comment]\n== Still one\n\ntext')).toEqual(['section 1 Still one']);
  });
});

describe('the parts of a book', () => {
  const BOOK = '= Guide\n:doctype: book\n\n';

  it('have level 0, and special sections among them level 1', () => {
    expect(titlesOf(`${BOOK}= Part\n\n== Chapter\n\n[appendix]\n= Extra\n\n[colophon]\n= Made by\n\n[dedication]\n== To you`)).toEqual(['document 0 Guide', 'section 0 Part', 'section 1 Chapter', 'section 1 Extra', 'section 1 Made by', 'section 1 To you']);
  });

  it('stay level 0 in an article', () => {
    expect(titlesOf('= Guide\n\n[appendix]\n= Extra')).toEqual(['document 0 Guide', 'section 0 Extra']);
  });

  it('keep the doctype of the header', () => {
    expect(titlesOf('= Guide\n\n:doctype: book\n\n[appendix]\n= Extra')).toEqual(['document 0 Guide', 'section 0 Extra']);
  });

  it('show an introduction only at their start', () => {
    expect(shownTextsOf(`${BOOK}= Part\n\n[partintro]\nshown\n\n== Chapter\n\n[partintro]\nleft out`)).toEqual(['Guide', 'Part', 'shown', 'Chapter']);
    expect(shownTextsOf(`${BOOK}= Part\n\n--\nshown\n--\n\n[partintro]\nshown too`)).toEqual(['Guide', 'Part', 'shown', 'shown too']);
    expect(shownTextsOf(`${BOOK}= Part\n\ntext\n\n[partintro]\nleft out {set:a:b}\n\nseen {a}`)).toEqual(['Guide', 'Part', 'text', 'seen {a}']);
  });

  it('leave out an abstract that starts a book without a title', () => {
    expect(shownTextsOf('[abstract]\nleft out', { attributes: { doctype: 'book' } })).toEqual([]);
    expect(shownTextsOf('[abstract]\nshown')).toEqual(['shown']);
  });

  it('leave out the same in a cell that is a book', () => {
    expect(shownTextsOf('|===\na|:doctype: book\n[abstract]\nleft out\n|===')).toEqual([]);
    expect(shownTextsOf('|===\na|:doctype: book\n\na\n\n= Part\n\n[partintro]\nshown\n|===')).toEqual(['a', 'Part', 'shown']);
  });
});

/** The level the render gives each title, and the one it is written with. */
const levels = (text: string): Array<readonly [number, number]> => eventsOf('heading', text).map(({ level, writtenLevel }) => [level, writtenLevel]);

describe('the level a title is written with', () => {
  it('is that of its marks, whatever level the render gives it', () => {
    expect(levels('= A\n\n== B\n\n:leveloffset: +1\n\n== C\n\n[discrete]\n#### D')).toEqual([[0, 0], [1, 1], [2, 1], [4, 3]]);
    expect(levels(':leveloffset: 1\n\nOne\n---\n\nTwo\n^^^')).toEqual([[2, 1], [4, 3]]);
    expect(levels('= A\n:doctype: book\n\n[appendix]\n= B')).toEqual([[0, 0], [1, 0]]);
  });
});

describe('a chapter that others include, read alone', () => {
  it('has a first title that is a section, and no author', () => {
    const chapter = '= Chapter\nfirst line\n\n== Below';
    expect(titlesOf(chapter, { start: 'chapter' })).toEqual(['section 0 Chapter', 'section 1 Below']);
    expect(read(chapter, { start: 'chapter' }).lines.get('main.adoc')).toEqual(['title', 'text', 'blank', 'title']);
    expect(kindsOf(chapter)).toEqual(['title', 'author', 'blank', 'title']);
  });

  it('starts with the attributes of the document around it', () => {
    expect(titlesOf('= Chapter\n\nifdef::a[== Seen]', { start: 'chapter', attributes: { a: '', leveloffset: '1' } })).toEqual(['section 1 Chapter', 'section 2 Seen']);
  });
});
