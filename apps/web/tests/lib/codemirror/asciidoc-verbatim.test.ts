import { isVerbatimAt } from '@/lib/codemirror/asciidoc-verbatim';
import { asciidocState } from './helpers/asciidoc-test-language';

function verbatimAtCursor(source: string): boolean {
  const state = asciidocState(source);
  return isVerbatimAt(state, state.selection.main.head);
}

describe('isVerbatimAt', () => {
  test.each([
    ['a listing block', '----\n*b‸old*\n----'],
    ['a literal block', '....\n*b‸old*\n....'],
    ['a passthrough block', '++++\n*b‸old*\n++++'],
    ['a comment block', '////\n*b‸old*\n////'],
  ])('is true inside %s', (_kind, source) => {
    expect(verbatimAtCursor(source)).toBe(true);
  });

  test.each([
    ['a paragraph', 'some *b‸old* text'],
    ['an example block', '====\n*b‸old*\n===='],
    ['a table cell', '|===\n| a *b‸* | c\n|==='],
  ])('is false in %s, where inline markup applies', (_kind, source) => {
    expect(verbatimAtCursor(source)).toBe(false);
  });
});
