import { withRenderGating } from '@/lib/asciidoc/region-scope';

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
