import { encodeProjectPath, projectPathOfImageSource, unambiguousImageTarget } from '@/lib/asciidoc/image-source';
import { resolveImageTarget } from '@/lib/asciidoc/include-path';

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
    ['the%20%22best%22%20shot.png', 'the "best" shot.png'],
    ['./fig:1.png', 'fig:1.png'],
    ['a:1.png', 'a:1.png'],
  ])('reads %s back as the file %s', (source, path) => {
    expect(projectPathOfImageSource(source)).toBe(path);
  });

  it.each([
    // The editor and the PDF export refuse an escape that survives decoding, so the preview must too.
    'a%2520b.png',
    '%2e%2e/secret.png',
    '../outside.png',
    // Asciidoctor took it for a URL and left it unjoined, as the editor and the PDF export read it.
    'fig:1.png',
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

describe('unambiguousImageTarget', () => {
  it.each([
    ['a b.png', null, null],
    ['a%20b.png', 'pics', null],
    ['50% off%20.png', null, '50%25 off%2520.png'],
    ['50% off .png', 'pics', 'pics/50%25 off .png'],
    ['a%20b.png', '50% pics', '50%25 pics/a%2520b.png'],
    ['https://example.com/50%.png', null, null],
    ['data:image/png;base64,%%', null, null],
    ['/abs/50%.png', null, null],
    ['50%.png', 'https://cdn.example.com/img', null],
    ['the "best" shot.png', null, 'the %22best%22 shot.png'],
    ['a<b>.png', 'pics', 'pics/a%3Cb%3E.png'],
    ['50% "x".png', null, '50%25 %22x%22.png'],
    ['fig:"1".png', 'pics', null],
    ['50%.png', 'cdn:img', null],
  ])('hands Asciidoctor %j under imagesdir %j as %j', (target, directory, expected) => {
    expect(unambiguousImageTarget(target, directory)).toBe(expected);
  });

  // Asciidoctor writes an image address as the folder and the target joined, spaces encoded as `%20`,
  // nothing else escaped (Asciidoctor.js 4.0.8, `PathResolver#webPath`). Given the unambiguous target,
  // that address reads back to the file the editor and the PDF export resolve the target to, or to
  // nothing where they refuse it.
  const targets = ['50% off%20.png', '50% off .png', 'x%zz%20y.png', 'x%zz y.png', '50%%20.png', '50%.png', 'a b.png',
    'a%20b.png', '100%25.png', '%C3%9Cbersicht.png', 'sub/../50% off%20.png', 'a#b.png', 'the "best" shot.png', 'a<b>.png',
    '50% "x"%20.png', './fig:1.png', 'a:1.png'];
  const directories = [null, 'pics', 'my pics', '50% pics'];
  const cases: Array<[string, string | null]> = directories.flatMap((directory) =>
    targets.map((target): [string, string | null] => [target, directory]));
  it.each(cases)(
    'the preview shows for %j under imagesdir %j what the editor and the PDF export resolve',
    (target, directory) => {
      const joined = directory === null ? target : `${directory}/${target}`;
      const address = (unambiguousImageTarget(target, directory) ?? joined).replaceAll(' ', '%20');
      const editor = resolveImageTarget(target, new Map(directory === null ? [] : [['imagesdir', directory]]));
      expect(projectPathOfImageSource(address)).toBe(editor.ok ? editor.path : null);
    },
  );
});

