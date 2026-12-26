import { eventsOf, idsOf, kindsOf, read, shownTextsOf } from './reading';

describe('delimited blocks', () => {
  it.each([
    ['----', 'verbatim'], ['....', 'verbatim'], ['```', 'verbatim'], ['++++', 'passthrough'], ['====', 'text'], ['****', 'text'], ['____', 'text'], ['--', 'text'], ['|===', 'table'],
  ])('hold lines of their own kind between %s', (fence, kind) => {
    expect(kindsOf(`${fence}\nx\n\ny\n${fence}\nz`)).toEqual(['fence', kind, 'blank', kind, 'fence', 'text']);
  });

  it('are left out as comments', () => {
    expect(kindsOf('////\n== x\ninclude::a.adoc[]\n////\ny')).toEqual(['comment', 'comment', 'comment', 'comment', 'text']);
    expect(kindsOf('[comment]\n--\n== x\n--\ny')).toEqual(['attributes', 'comment', 'comment', 'comment', 'text']);
  });

  it('close only with the fence that opened them', () => {
    expect(kindsOf('======\n====\nx\n====\n======')).toEqual(['fence', 'fence', 'text', 'fence', 'fence']);
    expect(kindsOf('-----\n----\n-----')).toEqual(['fence', 'verbatim', 'fence']);
  });

  it('end a paragraph', () => {
    expect(kindsOf('some text\n----\nx\n----')).toEqual(['text', 'fence', 'verbatim', 'fence']);
  });

  it('take all below them when they are never closed, which is noted', () => {
    expect(kindsOf('----\nx\n\n== y')).toEqual(['fence', 'verbatim', 'blank', 'verbatim']);
    expect(eventsOf('unclosed', 'a\n\n----\nx\n\n== y')).toEqual([{ type: 'unclosed', context: 'listing', place: { file: 'main.adoc', line: 3, from: 3, to: 7 } }]);
    expect(eventsOf('unclosed', '////\nx').map((event) => event.context)).toEqual(['comment']);
    expect(eventsOf('unclosed', '* a\n+\n====\nx').map((event) => event.context)).toEqual(['example']);
    expect(eventsOf('unclosed', '====\n----\n====\n\n----\nx\n----').map((event) => event.context)).toEqual(['listing']);
  });

  it('are of another kind by the style above them', () => {
    expect(kindsOf('[verse]\n____\n== x\n____')).toEqual(['attributes', 'fence', 'verbatim', 'fence']);
    expect(kindsOf('[stem]\n++++\nx\n++++')).toEqual(['attributes', 'fence', 'passthrough', 'fence']);
    expect(kindsOf('[source]\n--\n* x\n--')).toEqual(['attributes', 'fence', 'verbatim', 'fence']);
    expect(kindsOf('[NOTE]\n====\n* x\n====')).toEqual(['attributes', 'fence', 'item', 'fence']);
    expect(kindsOf('[unknown]\n----\n* x\n----')).toEqual(['attributes', 'fence', 'verbatim', 'fence']);
  });

  it('show markup as their kind and `subs` say', () => {
    expect(shownTextsOf('----\nx\n----\n\n[subs=macros]\n----\ny\n----\n\n++++\nz\n++++\n\n[subs=+quotes]\n++++\nw\n++++\n\n[verse]\n____\nv\n____')).toEqual(['y', 'w', 'v']);
    expect(read('[subs="attributes,+quotes"]\n----\nx\n----').markup[0]?.substitutions).toEqual(['attributes', 'quotes']);
  });
});

describe('paragraphs', () => {
  it('are code with an indent', () => {
    expect(kindsOf(' code\nmore\n\ntext\n indented')).toEqual(['verbatim', 'verbatim', 'blank', 'text', 'text']);
    expect(kindsOf('[normal]\n text')).toEqual(['attributes', 'text']);
  });

  it('are of another kind by their style, for as far as such a paragraph goes', () => {
    expect(kindsOf('[source]\nx\n----\n// c\n[[a]]\n\ntext')).toEqual(['attributes', 'verbatim', 'verbatim', 'verbatim', 'verbatim', 'blank', 'text']);
    expect(kindsOf('[quote]\nx\n// c\ny')).toEqual(['attributes', 'text', 'comment', 'text']);
    expect(kindsOf('[pass]\n<b>x</b>')).toEqual(['attributes', 'passthrough']);
    expect(kindsOf('[comment]\n== x\ny\n\nz')).toEqual(['attributes', 'title', 'text', 'blank', 'text']);
    expect(kindsOf('[comment]\nx\ny\n\nz')).toEqual(['attributes', 'comment', 'comment', 'blank', 'text']);
  });

  it('end a comment paragraph in another block too', () => {
    expect(idsOf('====\n[comment]\nx\n[[a]]\ny\n====')).toEqual(['a']);
  });

  it('hold their lines as one text', () => {
    expect(read('a\n// c\nb\n\nd').markup.map(({ lines }) => lines.map(({ text, place }) => [text, place.line]))).toEqual([[['a', 1], ['b', 3]], [['d', 5]]]);
  });

  it('leave out line comments', () => {
    expect(kindsOf('x\n// c\ny')).toEqual(['text', 'comment', 'text']);
    expect(shownTextsOf('x\n// c\ny')).toEqual(['x', 'y']);
  });

  it('end above an attribute line, but not above a block title or an entry', () => {
    expect(idsOf('x\n[[a]]\ny')).toEqual(['a']);
    for (const text of ['[[a,An example] ]', '[[a,An example]\u{3000}]', '[ [a]]']) expect([text, kindsOf(`x\n\n${text}`).at(-1), idsOf(`x\n\n${text}`)]).toEqual([text, 'text', []]);
    expect(kindsOf('x\n.y\n:a: 1')).toEqual(['text', 'text', 'text']);
  });

  it('are admonitions by their label, which is no text of theirs', () => {
    expect(shownTextsOf('NOTE: look\nhere')).toEqual(['look', 'here']);
    expect(shownTextsOf('Note: look')).toEqual(['Note: look']);
  });

  it('are quotes as Markdown writes them', () => {
    expect(kindsOf('> * x\n> [[a]]\n> y\n>\n> z\n-- Ada')).toEqual(['item', 'attributes', 'text', 'text', 'text', 'text']);
    expect(shownTextsOf('> x\ny\n> -- Ada {set:a:1}')).toEqual(['x', 'y', 'Ada {set:a:1}']);
    expect(read('> x\n> -- Ada {set:a:1}').attributes.get('a')).toBe('1');
  });

  it('are quotes in quotation marks with a name below', () => {
    expect(shownTextsOf('"x\ny"\n-- Ada')).toEqual(['x', 'y', 'Ada']);
    expect(shownTextsOf('"x"')).toEqual(['"x"']);
  });
});

describe('what stands alone on a line', () => {
  it('is a break or a macro', () => {
    expect(kindsOf("'''\n\n<<<\n\n***\n\nimage::a.png[]\n\ntoc::[]\n\nvideo::a.mp4[]")).toEqual(['break', 'blank', 'break', 'blank', 'break', 'blank', 'macro', 'blank', 'macro', 'blank', 'macro']);
  });

  it('is text in a paragraph', () => {
    expect(kindsOf('x\nimage::a.png[]')).toEqual(['text', 'text']);
  });

  it('can have an id and a title', () => {
    expect(idsOf('image::a.png[id=a]\n\n[[b]]\n<<<')).toEqual(['a', 'b']);
    expect(shownTextsOf('.One\nimage::a.png[]\n\nimage::a.png[title="Two"]')).toEqual(['One', 'Two']);
  });

  it('is dropped with a target that cannot be told', () => {
    expect(idsOf('[[a]]\nimage::{nope}[]')).toEqual(['a']);
    expect(idsOf(':attribute-missing: drop-line\n\n[[a]]\nimage::{nope}[]\n\n[[b]]\ntext')).toEqual(['b']);
  });
});

describe('the lines above a block', () => {
  it('may have blank lines and comments between them', () => {
    expect(kindsOf('[[a]]\n\n// c\n\n////\nx\n////\n.Title\n\ntext')).toEqual(['attributes', 'blank', 'comment', 'blank', 'comment', 'comment', 'comment', 'block-title', 'blank', 'text']);
    expect(idsOf('[[a]]\n\n// c\n\n////\nx\n////\n.Title\n\ntext')).toEqual(['a']);
  });

  it('give it the last id they name, in any way to write one', () => {
    expect(idsOf('[[a]]\n[#b]\ntext')).toEqual(['b']);
    expect(idsOf('[[a,Label]]\ntext\n\n[quote#b.r%o]\ntext\n\n[id=c]\ntext\n\n[id="d"]\ntext\n\n[#e,Label]\ntext')).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(idsOf('[[a]]\n[id=""]\ntext')).toEqual([]);
  });

  it('belong to nothing at the end of the text or above a comment block', () => {
    expect(idsOf('[[a]]')).toEqual([]);
    expect(idsOf('[comment#a]\n--\nx\n--\ntext')).toEqual([]);
  });

  it('keep a style when a later list has none', () => {
    expect(kindsOf('[source]\n[.role]\n* x')).toEqual(['attributes', 'attributes', 'verbatim']);
    expect(kindsOf('[source]\n[normal]\n* x')).toEqual(['attributes', 'attributes', 'item']);
  });

  it('can refer to attributes, whose id then stands on the whole line', () => {
    expect(eventsOf('anchor', ':name: a\n\n[#{name}]\ntext')).toEqual([{ type: 'anchor', id: 'a', place: { file: 'main.adoc', line: 3, from: 10, to: 19 }, isTarget: true, isNested: false }]);
  });

  it('show who is quoted, with its markup where it stands in single quotes', () => {
    for (const [text, shown] of [
      ["[quote,A,'B <<r1>>']\nx", ['B <<r1>>', 'x']], ["[verse,'A <<r1>>','B']\nx", ['A <<r1>>', 'B', 'x']], ["[quote,\"A <<r1>>\",B <<r2>>]\nx", ['x']], ["[,'A <<r1>>']\n____\nx\n____", ['A <<r1>>', 'x']],
      ["[quote,A,attribution='B <<r1>>',citetitle='C <<r2>>']\n____\nx\n____", ['C <<r2>>', 'x']], ["[attribution='A <<r1>>']\n> x", ['x', 'A <<r1>>']], ["[,'A <<r1>>']\n> x", ['x']], ["[attribution='A <<r1>>']\n> x\n> -- B", ['x', 'B']], ["[quote,'A <<r1>>']\n[quote,B]\nx", ['x']],
      ["[sidebar,'A <<r1>>']\nx", ['x']], [":n: N\n\n[quote,'{n} <<r1>>']\nx", ['N <<r1>>', 'x']],
    ] as const) expect([text, shownTextsOf(text)]).toEqual([text, shown]);
    expect(read("[quote, 'A <<r1>>']\nx").markup[0]?.lines[0]?.place).toMatchObject({ from: 9, to: 17 });
  });

  it('are no comments with three slashes', () => {
    expect(kindsOf('[NOTE]\n///\n* a')).toEqual(['attributes', 'text', 'text']);
    expect(kindsOf('a::\n///\nb')).toEqual(['term', 'text', 'text']);
  });
});
