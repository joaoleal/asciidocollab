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
  ])('reads %s back as the file %s', (source, path) => {
    expect(projectPathOfImageSource(source)).toBe(path);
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
