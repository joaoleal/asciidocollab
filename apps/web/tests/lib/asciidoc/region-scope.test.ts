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

  test('reads no entry inside a verbatim block', () => {
    const text = '----\n:flag:\n----\nifdef::flag[]\nskipped\nendif::[]\nshown\n';
    const { inactive } = regionLines(text, new Map());
    expect(inactive[5]).toBe(true);
    expect(inactive[7]).toBe(false);
  });

  test('reads no entry in the middle of a paragraph, where it is text', () => {
    const text = 'Intro\n\nText\n:flag:\n\nifdef::flag[]\nskipped\nendif::[]\n';
    expect(regionLines(text, new Map()).inactive[7]).toBe(true);
  });

  test('reads the content of a conditional on one line when its condition holds', () => {
    const text = 'ifndef::draft[:draft:]\nifndef::draft[:final:]\nifdef::draft[]\nshown\nendif::[]\nifdef::final[]\nskipped\nendif::[]\n';
    const { inactive, read } = regionLines(text, new Map());
    expect([inactive[4], inactive[7]]).toEqual([false, true]);
    expect(read.slice(1, 8)).toEqual([':draft:', null, null, 'shown', null, null, null]);
  });

  test('follows directives inside a verbatim block, as the preprocessor does', () => {
    const text = '----\nifdef::backend-pdf[]\npdf only\nendif::[]\nboth\n----\n';
    const { inactive, directive } = regionLines(text, withRenderGating(new Map()));
    expect([inactive[3], inactive[5]]).toEqual([true, false]);
    expect([directive[2], directive[4]]).toEqual([true, true]);
  });

  test('reads no directive inside a comment block, which the preprocessor skips', () => {
    const { inactive, directive } = regionLines('////\nifdef::nope[]\n////\nshown\n', new Map());
    expect([directive[2], inactive[4]]).toEqual([false, false]);
  });

  test('marks the directive lines apart from the lines they guard', () => {
    const { directive } = regionLines('ifdef::x[]\nbody\nendif::[]\n', new Map());
    expect([directive[1], directive[2], directive[3]]).toEqual([true, false, true]);
  });

  test('moves the doctype flags when the file sets its doctype', () => {
    const text = ':doctype: book\nifdef::doctype-article[]\nskipped\nendif::[]\n';
    expect(regionLines(text, withRenderGating(new Map())).inactive[3]).toBe(true);
  });

  test('reads no fence in a region it skips, so the lines below stand where the render has them', () => {
    const listing = 'ifdef::x[]\n----\nendif::[]\nifndef::x[]\n....\nendif::[]\n:code:\n....\n:flag:\nifndef::flag[]\nskipped\nendif::[]\nifndef::code[]\nshown\nendif::[]\n';
    const { inactive } = regionLines(listing, new Map());
    expect([inactive[11], inactive[14]]).toEqual([true, false]);
  });

  test('skips no line below a comment block that is switched off', () => {
    const switched = 'ifdef::x[]\n////\nendif::[]\nshown\nifdef::x[]\n////\nendif::[]\nshown\n';
    const off = regionLines(switched, new Map());
    expect([off.inactive[2], off.inactive[4], off.inactive[6], off.inactive[8]]).toEqual([true, false, true, false]);
    expect(off.directive[3]).toBe(true);
    expect(regionLines(`:x:\n${switched}`, new Map()).directive[4]).toBe(false);
  });

  test('tells the lines in a listing, a Markdown code block or a comment from the others', () => {
    const text = '```adoc\ncode\n```\ntext\n// note\n[comment]\n--\nnote\n--\ntext\n';
    expect(regionLines(text, new Map()).literal.slice(1, 11)).toEqual([true, true, true, false, true, false, true, true, true, false]);
  });
});
