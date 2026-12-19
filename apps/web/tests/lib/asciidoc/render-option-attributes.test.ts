import { resolveRenderAttributes } from '@asciidocollab/shared';
import { renderOptionAttributes } from '@/lib/asciidoc/render-option-attributes';

describe('renderOptionAttributes', () => {
  it('gives each render option its value without the soft-default marker', () => {
    const { attributes } = resolveRenderAttributes({ imagesdir: 'images', customAttributes: { Product: 'Kit' } });
    expect(renderOptionAttributes(attributes)).toEqual(new Map([['imagesdir', 'images'], ['product', 'Kit']]));
  });

  it('keeps a value that is itself empty', () => {
    expect(renderOptionAttributes({ toc: '@' })).toEqual(new Map([['toc', '']]));
  });
});
