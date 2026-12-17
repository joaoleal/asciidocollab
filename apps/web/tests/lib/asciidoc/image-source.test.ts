import { encodeProjectPath, projectPathOfImageSource } from '@/lib/asciidoc/image-source';

describe('projectPathOfImageSource', () => {
  it.each([
    ['a%20b.png', 'a b.png'],
    ['50%.png', '50%.png'],
    ['a#b.png', 'a#b.png'],
    ['a?b.png', 'a?b.png'],
    ['x&amp;y.png', 'x&y.png'],
    ['./pics/Übersicht%20(1).png', 'pics/Übersicht (1).png'],
    ['%C3%9Cbersicht.png', 'Übersicht.png'],
    // `image::a 50%.png[]`: the target does not decode, so it names `a 50%.png`; only the space was escaped.
    ['a%2050%.png', 'a 50%.png'],
    ['shot%20%5B1].png', 'shot [1].png'],
  ])('reads %s back as the file %s', (source, path) => {
    expect(projectPathOfImageSource(source)).toBe(path);
  });

  it.each([
    // The editor and the PDF export refuse an escape that survives decoding, so the preview must too.
    'a%2520b.png',
    '%2e%2e/secret.png',
    '../outside.png',
  ])('refuses %s, as the PDF export does', (source) => {
    expect(projectPathOfImageSource(source)).toBeNull();
  });
});

describe('encodeProjectPath', () => {
  it.each(['a b.png', '50%.png', 'a%20b.png', 'a#b.png', 'a?b.png', 'pics/x&y [v2] @2x.png', 'Übersicht.png'])(
    'encodes %s so a single decode gives it back',
    (path) => {
      const encoded = encodeProjectPath(path);
      expect(encoded).not.toMatch(/[ #?]/);
      expect(encoded.split('/').map((segment) => decodeURIComponent(segment)).join('/')).toBe(path);
    },
  );

  it('keeps the slashes between folders', () => {
    expect(encodeProjectPath('New Folder/50%.png')).toBe('New%20Folder/50%25.png');
  });
});
