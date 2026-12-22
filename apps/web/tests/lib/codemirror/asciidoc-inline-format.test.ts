import { activeInlineFormats, inlineFormatAt, toggleInlineFormatChange, type InlineFormat } from '@/lib/codemirror/asciidoc-inline-format';
import { asciidocState } from './helpers/asciidoc-test-language';

/** The document and selected text after toggling `format` with the cursor or selection marked by `‸`. */
function toggle(source: string, format: InlineFormat): { doc: string; selected: string } {
  const state = asciidocState(source);
  const change = toggleInlineFormatChange(state, format);
  if (change === null) throw new Error(`toggling ${format} changed nothing in ${source}`);
  const next = state.update(change).state;
  const { from, to } = next.selection.main;
  return { doc: next.doc.toString(), selected: next.sliceDoc(from, to) };
}

function active(source: string): InlineFormat[] {
  return [...activeInlineFormats(asciidocState(source))].toSorted();
}

describe('activeInlineFormats', () => {
  test.each([
    ['bold', 'some *bo‸ld* text'],
    ['bold', 'some **bo‸ld**text'],
    ['italic', 'some _ita‸lic_ text'],
    ['monospace', 'some `co‸de` text'],
    ['monospace', 'x``co‸de``x'],
    ['highlight', 'some #mar‸ked# text'],
    ['highlight', 'some ##mar‸ked## text'],
    ['subscript', 'H~2‸~O'],
    ['superscript', 'E=mc^2‸^'],
  ] as const)('finds %s in %s', (format, source) => {
    expect(active(source)).toEqual([format]);
  });

  test.each([
    ['a paragraph continuation line', 'First line\nsecond *bo‸ld* line'],
    ['an example block body', '====\nbody *bo‸ld* text\n===='],
    ['a table cell', '|===\n| a *bo‸ld* | c\n|==='],
    ['a section title', '== Title *bo‸ld*'],
    ['a block title', '.Title *bo‸ld*'],
    ['a list item', '* item *bo‸ld*'],
    ['a checklist item', '* [x] item *bo‸ld*'],
    ['an admonition paragraph', 'NOTE: see *bo‸ld*'],
    ['an indented paragraph continuation line', 'First line\n  second *bo‸ld* line'],
    ['an indented list item text line', '* item\n  more *bo‸ld* text'],
    ['a description-list term', '*Bo‸ld* term:: definition'],
  ])('finds bold on %s', (_where, source) => {
    expect(active(source)).toEqual(['bold']);
  });

  test('finds both styles when one is nested in another', () => {
    expect(active('_*bo‸th*_')).toEqual(['bold', 'italic']);
    expect(active('*_bo‸th_*')).toEqual(['bold', 'italic']);
  });

  test.each([
    ['outside the span', 'some‸ *bold* text'],
    ['right after the closing mark', 'some *bold*‸ text'],
    ['right before the opening mark', 'some ‸*bold* text'],
    ['in a word that is not styled', 'Some*no‸t*bold'],
    ['inside a listing block', '----\n*bo‸ld*\n----'],
    ['inside a comment block', '////\n*bo‸ld*\n////'],
    ['inside a STEM block', '[stem]\n++++\n*x‸*\n++++'],
    ['inside a literal paragraph', 'Intro.\n\n  $ run *x‸*'],
    ['between two issue numbers', 'see issue #12 and‸ #13 today'],
    ['between two home-relative paths', 'cd ~/a and‸ ~/b'],
    ['between two spaced carets', 'x ^ y and‸ ^ z'],
  ])('finds nothing %s', (_where, source) => {
    expect(active(source)).toEqual([]);
  });

  test('does not read a role span as highlight: Asciidoctor renders it as a styled span, not a mark', () => {
    expect(active('a [.role]#te‸xt# b')).toEqual([]);
    expect(active('a[.role]##te‸xt##b')).toEqual([]);
    expect(active('a [#anchor]#te‸xt# b')).toEqual([]);
  });

  test.each([
    ['a comment line', '[.role]#// see *b‸*#'],
    ['an attribute entry', '_:x: see *b‸*_'],
    ['a heading', '_= see *b‸*_'],
  ])('reads the text inside a style as inline text even when it looks like %s', (_what, source) => {
    expect(active(source)).toContain('bold');
  });

  test('finds the styles written inside a role span', () => {
    expect(active('[.role]#a *b‸* c#')).toEqual(['bold']);
    expect(active('a [.role]#te##‸x##t# b')).toEqual(['highlight']);
  });

  test('needs the selection wholly inside the styled text', () => {
    expect(active('some *‸bold‸* text')).toEqual(['bold']);
    expect(active('so‸me *bold‸* text')).toEqual([]);
  });

  test('reports the span with its marker length', () => {
    const state = asciidocState('a **bo‸ld** b');
    expect(inlineFormatAt(state, 'bold')).toEqual({ from: 2, to: 10, markerLength: 2 });
  });
});

describe('toggleInlineFormatChange', () => {
  test('removes the markers around the cursor and keeps the cursor on the same letter', () => {
    const result = toggle('some *bo‸ld* text', 'bold');
    expect(result.doc).toBe('some bold text');
    const state = asciidocState('some *bo‸ld* text');
    const next = state.update(toggleInlineFormatChange(state, 'bold') ?? {}).state;
    expect(next.selection.main.head).toBe(7);
  });

  test('removes a role-prefixed bold with its role, which would otherwise show as text', () => {
    expect(toggle('a [.role]*‸x‸* b', 'bold')).toEqual({ doc: 'a x b', selected: 'x' });
  });

  test('removes a highlight already written inside a role span, keeping the span', () => {
    expect(toggle('a [.role]#te##‸x‸##t# b', 'highlight')).toEqual({ doc: 'a [.role]#text# b', selected: 'x' });
  });

  // Any mark written there would pair with the span's own `#`, or with another `##` on the line.
  test.each([
    ['in the middle of a role span', 'a [.role]#te‸xt# b'],
    ['over text in a role span', 'a [.role]#te‸x‸t# b'],
    ['at the start of a role span', 'a [.role]#‸text# b'],
    ['at the end of a role span', 'a [.role]#text‸# b'],
    ['over the whole text of a role span', 'a [.role]#‸text‸# b'],
    ['over a role span’s marks and text', 'a [.role]‸#text#‸ b'],
    ['over a whole role span', 'a ‸[.role]#text#‸ b'],
    ['in a role span’s attribute list', 'a [.ro‸le]#text# b'],
    ['right after a role span', 'a [.role]#text#‸ b'],
    ['inside an unconstrained role span', 'a[.role]##te‸xt##b'],
    ['inside a role span nested in an unconstrained one', '[.a]##x [.b]#y ‸z# w##'],
    ['inside a role span after a lone ##', 'x ## y [.role]#te‸xt#'],
    ['over a bold that holds a role span', '‸a *b [.r]#c# d*‸ e'],
    ['from inside a role span to the next line', 'a [.role]#te‸xt# b\nne‸xt'],
    ['from a list marker over a role span', '‸* [.role]#x#‸ b'],
  ])('writes no highlight %s', (_where, source) => {
    expect(toggleInlineFormatChange(asciidocState(source), 'highlight')).toBeNull();
  });

  test('still removes other styles inside a role span, and the role stays', () => {
    expect(toggle('[.role]#a *b‸* c#', 'bold').doc).toBe('[.role]#a b c#');
  });

  test('leaves text between two lone marks alone and wraps at the cursor instead', () => {
    expect(toggle('see issue #12 and‸ #13 today', 'highlight').doc).toBe('see issue #12 and#highlight# #13 today');
    expect(toggle('cd ~/a and‸ ~/b', 'subscript').doc).toBe('cd ~/a and~sub~ ~/b');
  });

  test('removes unconstrained markers and keeps a selection on the same text', () => {
    expect(toggle('a ##‸mark‸## b', 'highlight')).toEqual({ doc: 'a mark b', selected: 'mark' });
  });

  test('removes only the style asked for when two are nested', () => {
    expect(toggle('_*bo‸th*_', 'bold').doc).toBe('_both_');
    expect(toggle('_*bo‸th*_', 'italic').doc).toBe('*both*');
  });

  test('wraps a selection that is not styled, selecting the wrapped text', () => {
    expect(toggle('some ‸word‸ here', 'bold')).toEqual({ doc: 'some *word* here', selected: 'word' });
  });

  test('inserts a selected placeholder at a bare cursor', () => {
    expect(toggle('a ‸b', 'superscript')).toEqual({ doc: 'a ^sup^b', selected: 'sup' });
    expect(toggle('‸', 'monospace')).toEqual({ doc: '`code`', selected: 'code' });
  });

  test('wraps inside a listing block, where markup is literal', () => {
    expect(toggle('----\n*bo‸ld*\n----', 'bold').doc).toBe('----\n*bo*bold*ld*\n----');
  });
});

describe('a selection of a styled text with its marks', () => {
  it('counts as inside the style, so the toggle removes the marks', () => {
    expect(active('a ‸*bold*‸ b')).toContain('bold');
    expect(toggle('a ‸*bold*‸ b', 'bold').doc).toBe('a bold b');
  });

  it('counts at the start of the line after a closed listing block, which is no longer verbatim', () => {
    expect(active('----\ncode\n----\n‸*bold*‸ text')).toContain('bold');
    expect(toggle('----\ncode\n----\n‸*bold*‸ text', 'bold').doc).toBe('----\ncode\n----\nbold text');
  });
});
