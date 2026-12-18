import { readsAsUri, startsLikeUriScheme } from '../src/uri-target';

describe('readsAsUri', () => {
  it.each([
    'https://example.org/a.png',
    'data:image/png;base64,AAAA',
    'fig:1.png',
    'Note: x.png',
    'ch:one.adoc',
    'été:1.png',
    'a1.b+c-d:x',
  ])('takes %s for a URL, as Asciidoctor does', (target) => {
    expect(readsAsUri(target)).toBe(true);
  });

  it.each([
    'a:1.png',
    'C:/images/a.png',
    '1fig:1.png',
    './fig:1.png',
    'images/fig:1.png',
    'fig%3A1.png',
    '-x:y.png',
    'plain.png',
    '',
  ])('takes %s for a path, as Asciidoctor does', (target) => {
    expect(readsAsUri(target)).toBe(false);
  });
});

describe('startsLikeUriScheme', () => {
  it('also counts the one-letter schemes a browser reads in an address', () => {
    expect(startsLikeUriScheme('a:1.png')).toBe(true);
    expect(startsLikeUriScheme('fig:1.png')).toBe(true);
    expect(startsLikeUriScheme('./a:1.png')).toBe(false);
    expect(startsLikeUriScheme('1a:1.png')).toBe(false);
  });
});
