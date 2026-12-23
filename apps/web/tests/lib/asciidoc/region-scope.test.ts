import { regionLines, withRenderGating } from '@/lib/asciidoc/region-scope';

describe('withRenderGating', () => {
  test('holds the HTML renderer\'s attributes when no project index gives any', () => {
    expect(withRenderGating(new Map()).has('backend-html5')).toBe(true);
  });

  test('puts the file\'s scope over the render options', () => {
    const scope = withRenderGating(new Map([['doctype', 'article']]), new Map([['doctype', 'book'], ['backend', 'html5']]));
    expect(scope.get('doctype')).toBe('article');
    expect(scope.get('backend')).toBe('html5');
  });

  test('moves the doctype flags to the doctype the file\'s scope sets', () => {
    const scope = withRenderGating(new Map([['doctype', 'book']]));
    expect(scope.has('doctype-book')).toBe(true);
    expect(scope.has('backend-html5-doctype-book')).toBe(true);
    expect(scope.has('doctype-article')).toBe(false);
    expect(scope.has('backend-html5-doctype-article')).toBe(false);
  });
});

describe('regionLines', () => {
  test('decides a region with what the file has set above it, not below', () => {
    const text = 'ifndef::draft[]\nshown\nendif::[]\n:draft:\nifndef::draft[]\nskipped\nendif::[]\n';
    const { inactive } = regionLines(text, new Map());
    expect(inactive[2]).toBe(false);
    expect(inactive[6]).toBe(true);
  });

  test('applies nothing a skipped region sets', () => {
    const text = 'ifdef::never[]\n:flag:\nendif::[]\nifdef::flag[]\nskipped\nendif::[]\n';
    expect(regionLines(text, new Map()).inactive[5]).toBe(true);
  });

  test('reads no directive or entry inside a verbatim block', () => {
    const text = '----\n:flag:\nifdef::never[]\n----\nifdef::flag[]\nskipped\nendif::[]\nshown\n';
    const { inactive } = regionLines(text, new Map());
    expect(inactive[6]).toBe(true);
    expect(inactive[8]).toBe(false);
  });

  test('marks the directive lines apart from the lines they guard', () => {
    const { directive } = regionLines('ifdef::x[]\nbody\nendif::[]\n', new Map());
    expect([directive[1], directive[2], directive[3]]).toEqual([true, false, true]);
  });

  test('moves the doctype flags when the file sets its doctype', () => {
    const text = ':doctype: book\nifdef::doctype-article[]\nskipped\nendif::[]\n';
    expect(regionLines(text, withRenderGating(new Map())).inactive[3]).toBe(true);
  });
});
