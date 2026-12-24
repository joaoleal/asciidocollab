import { apiAttributeSeed } from '@asciidocollab/asciidoc-core';
import { PDF_RENDER_INTRINSIC_ATTRIBUTES, RENDER_INTRINSIC_ATTRIBUTES } from '@/lib/asciidoc/render-intrinsics';
import {
  htmlIncludeSeed,
  htmlRenderAttributes,
  pdfIncludeSeed,
} from '@/lib/asciidoc/render-start-attributes';
import { buildProjectSnapshot } from '@/lib/pdf/build-project-snapshot';

describe('htmlRenderAttributes', () => {
  it('lets an inherited value replace a render option and the math default', () => {
    expect(htmlRenderAttributes({ lang: 'fr@' }, { lang: 'de@', stem: 'latexmath@' })).toEqual({
      lang: 'de@', stem: 'latexmath@', showtitle: '',
    });
  });

  it('shows the title whatever the project or an including file says', () => {
    expect(htmlRenderAttributes({ showtitle: 'no@' }, { showtitle: 'no@' })['showtitle']).toBe('');
  });
});

describe('htmlIncludeSeed', () => {
  it('puts a render option, without its marker, over what Asciidoctor sets', () => {
    const seed = htmlIncludeSeed(htmlRenderAttributes({ doctype: 'book@' }));
    expect(seed.get('doctype')).toBe('book');
    expect(seed.get('backend')).toBe('html5');
    expect(seed.get('stem')).toBe('');
  });
});

describe('what the walks of the include tree gate on', () => {
  it('names and values everything the HTML render sets by itself', () => {
    expect(new Map(RENDER_INTRINSIC_ATTRIBUTES)).toEqual(htmlIncludeSeed(htmlRenderAttributes()));
  });

  it('names and values everything the PDF render sets by itself', () => {
    expect(new Map(PDF_RENDER_INTRINSIC_ATTRIBUTES)).toEqual(pdfIncludeSeed(new Map()));
  });
});

describe('pdfIncludeSeed', () => {
  it('is what the PDF render reads from the snapshot of the same document', () => {
    const attributes = new Map([['doctype', 'book@'], ['edition', 'second']]);
    const { snapshot } = buildProjectSnapshot({ files: [], mainPath: 'main.adoc', openPath: 'main.adoc', attributes });
    expect(pdfIncludeSeed(attributes)).toEqual(apiAttributeSeed(snapshot.attributes));
    expect(pdfIncludeSeed(attributes).get('doctype')).toBe('book');
    expect(pdfIncludeSeed(attributes).get('backend')).toBe('pdf');
  });
});
