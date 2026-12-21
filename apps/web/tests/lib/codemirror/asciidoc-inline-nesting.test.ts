import { highlightTree } from '@lezer/highlight';
import { asciidocLanguage } from '@/lib/codemirror/asciidoc-language';
import { spanTextRange } from '@/lib/codemirror/asciidoc-inline-nesting';
import { asciidocHighlightStyle } from '@/lib/codemirror/asciidoc-theme';
import { extractProseSegments } from '@/lib/codemirror/prose-segments';

/** The names of the nodes around `needle` in `source`, innermost first. */
function nodesAt(source: string, needle: string): string[] {
  const names: string[] = [];
  let node: { name: string; parent: typeof node } | null =
    asciidocLanguage.parser.parse(source).resolveInner(source.indexOf(needle) + 1, 1);
  for (; node !== null; node = node.parent) names.push(node.name);
  return names;
}

/** The highlight classes on the first char of `needle` in `source`. */
function classesAt(source: string, needle: string): string[] {
  const position = source.indexOf(needle);
  let found = '';
  highlightTree(asciidocLanguage.parser.parse(source), asciidocHighlightStyle, (from, to, classes) => {
    if (from <= position && to > position) found = classes;
  });
  return found.split(' ');
}

/** What the spell and grammar checkers read in `source`. */
function prose(source: string): string[] {
  return extractProseSegments(asciidocLanguage.parser.parse(source), source).map(({ text }) => text);
}

describe('markup nested in a formatting span', () => {
  test.each([
    ['A *see _this_ now* b.\n', '_this_', 'Italic', 'Bold'],
    ['A _see *this* now_ b.\n', '*this*', 'Bold', 'Italic'],
    ['A *see link:a.html[page]* b.\n', 'link:', 'InlineMacro', 'Bold'],
    ['A *see\nlink:a.html[page]* b.\n', 'link:', 'InlineMacro', 'Bold'],
    ['A *[.big]#one\ntwo# three* b.\n', 'one', 'RoleSpan', 'Bold'],
    ['A *.NET _core\nruntime_ x* b.\n', '_core', 'Italic', 'Bold'],
    ['A `{name}` b.\n', '{name}', 'AttributeReference', 'Monospace'],
    ['A [.big]#see <<x>># b.\n', '<<x>>', 'CrossReference', 'RoleSpan'],
    ['* a *b `c`* d\n', '`c`', 'Monospace', 'Bold'],
    ['|===\n|a *b `c`* |d\n|===\n', '`c`', 'Monospace', 'Bold'],
  ])('%j holds, at %s, a %s in a %s', (source, needle, inner, outer) => {
    const names = nodesAt(source, needle);
    expect(names).toContain(inner);
    expect(names.indexOf(outer)).toBeGreaterThan(names.indexOf(inner));
  });

  test('nests to any depth', () => {
    const names = nodesAt('A *b _c `d {e}` f_ g* h.\n', '{e}');
    expect(names.filter((name) => ['AttributeReference', 'Monospace', 'Italic', 'Bold'].includes(name)))
      .toEqual(['AttributeReference', 'Monospace', 'Italic', 'Bold']);
  });

  test.each(['x _*a*_ y\n', 'x _*a* b_ y\n', 'x _b *a*_ y\n', 'x __*a*__ y\n', 'x _`a`_ y\n', 'x [.r]_*a*_ y\n', 'x *b _`a`_* y\n'])(
    'the underscore keeps the marks against it in %j plain text', (source) => {
      const names = nodesAt(source, 'a');
      expect(names).toContain('Italic');
      expect(names.indexOf('Italic')).toBe(names.indexOf('InlineText') + 1);
    });

  test.each([['x _#a#_ y\n', 'Highlight'], ['x _**a**_ y\n', 'Bold'], ['x *_a_* y\n', 'Italic'], ['x `*a*` y\n', 'Bold']])(
    'other marks against each other in %j nest', (source, inner) => {
      expect(nodesAt(source, 'a').slice(0, 2)).toContain(inner);
    });

  test.each([
    ['x **bold*** y\n', '**bold**'], ['x __init___ y\n', '__init__'], ['x **b *c* d*** y\n', '**b *c* d**'],
    ['x **see *that*** y\n', '**see *that***'],
  ])('a third mark in %j belongs to the span only when it closes one inside', (source, span) => {
    const tree = asciidocLanguage.parser.parse(source);
    const node = tree.resolveInner(3, 1);
    let outer = node;
    while (outer.parent !== null && outer.name !== 'Bold' && outer.name !== 'Italic') outer = outer.parent;
    expect(source.slice(outer.from, outer.to)).toBe(span);
  });

  test('keeps the style of the span around it', () => {
    const source = 'A *see _this_ now* b _it_.\n';
    const [bold] = classesAt(source, 'see');
    const [italic] = classesAt(source, '_it_');
    expect(bold).not.toBe('');
    expect(classesAt(source, '_this_')).toEqual(expect.arrayContaining([bold, italic]));
  });

  test.each([
    ['A *see _the_ link:a.html[guide page] here*.\n', 'A see the guide page here.'],
    ['A _see <<setup,the setup section>> first_.\n', 'A see the setup section first.'],
    ['A #marked `code` text# here.\n', 'A marked Code text here.'],
    ['A [.big]#large *bold* text# here.\n', 'A large bold text here.'],
    ['A **see _this_ and *that***.\n', 'A see this and that.'],
    ['See link:u[`daemon` docs] and <<a,the `foo` *bar*>>.\n', 'See Code docs and the Code bar.'],
    ['See https://x.y[the {product} guide].\n', 'See the Code guide.'],
    ['Ask mailto:a@b.c[the team,Subj hre,Body hre].\n', 'Ask the team.'],
    ['A *plain* word.\n', 'A plain word.'],
  ])('reaches the checkers as %j reads', (source, text) => {
    expect(prose(source)).toEqual([text]);
  });

  test.each([
    ['Bold', '*a*', { from: 1, to: 2 }],
    ['Bold', '**a**', { from: 2, to: 3 }],
    ['Italic', '[.r]__a__', { from: 6, to: 7 }],
    ['Subscript', '~a~', { from: 1, to: 2 }],
    ['Link', 'http://a', null],
  ])('the text of a %s %s lies between its marks', (name, span, range) => {
    expect(spanTextRange(name, span)).toEqual(range);
  });
});

describe('a macro glued to the word before it', () => {
  test.each([
    ['A claimfootnote:[The source.] here.\n', 'footnote:', 'Footnote', 'A claim here.'],
    ['claimfootnote:[The source.] here.\n', 'footnote:', 'Footnote', 'claim here.'],
    ['* claimfootnote:[The source.]\n', 'footnote:', 'Footnote', 'claim'],
    ['詳細はlink:foo[ここ]を参照\n', 'link:', 'InlineMacro', '詳細はここを参照'],
    ['|===\n|claimfootnote:[a] |b\n|===\n', 'footnote:', 'Footnote', 'claim'],
  ])('is read in %j', (source, needle, node, text) => {
    expect(nodesAt(source, needle)[0]).toBe(node);
    expect(prose(source)[0]).toBe(text);
  });

  test('needs a macro after the word', () => {
    expect(prose('A footnote: the hyperlink: x, a claimfootnote:[open\n\nmore\n')[0]).toBe('A footnote: the hyperlink: x, a claimfootnote:[open');
  });
});

describe('a link whose brackets open with a named attribute', () => {
  test.each(['https://example.org[window=_blank]', 'xref:a.adoc[role=foo]', 'link:a.html[role=x,window=_blank]', 'link:a.html[a = b]'])('shows no label: %s', (link) => {
    expect(prose(`See ${link} now.\n`)[0]).not.toMatch(/=|role|window/);
  });

  test('keeps a label that merely holds an equals sign', () => {
    expect(prose('See link:a.html[Set x=1] now.\n')[0]).toContain('Set x=1');
  });
});

describe('a link whose target is wrapped in a passthrough', () => {
  test.each([
    'link:++https://a.b/my file.pdf++[Get it]', 'link:+++a b[c].pdf+++[Get it]', 'link:pass:[a b.pdf][Get it]', 'link:$$a b$$[Get it]',
  ])('is one link that shows its label: %s', (link) => {
    const source = `See ${link} now.\n`;
    expect(nodesAt(source, 'link:')).toContain('InlineMacro');
    expect(prose(source)).toEqual(['See Get it now.']);
  });

  test('is none under another macro', () => {
    expect(nodesAt('See foo:++a b++[z] now.\n', 'foo:')).not.toContain('InlineMacro');
  });
});
