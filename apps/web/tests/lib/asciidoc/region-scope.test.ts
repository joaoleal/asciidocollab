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
});
