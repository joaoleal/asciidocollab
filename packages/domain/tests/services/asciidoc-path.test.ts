import {
  substitutePathAttributes,
  imagesDirectory,
  resolveIncludeTarget,
  resolveImageTarget,
  imageTargetFor,
} from '../../src/services/asciidoc-path';

const attributes = (entries: Record<string, string>): ReadonlyMap<string, string> =>
  new Map(Object.entries(entries));

describe('substitutePathAttributes', () => {
  it('substitutes a known attribute, case-insensitively', () => {
    expect(substitutePathAttributes('{partsdir}/intro.adoc', attributes({ partsdir: 'shared/parts' }))).toBe(
      'shared/parts/intro.adoc',
    );
    expect(substitutePathAttributes('{PartsDir}/intro.adoc', attributes({ partsdir: 'shared/parts' }))).toBe(
      'shared/parts/intro.adoc',
    );
  });

  it('leaves an unknown attribute reference intact', () => {
    expect(substitutePathAttributes('{nope}/x.adoc', new Map())).toBe('{nope}/x.adoc');
  });

  it('resolves nested attribute references', () => {
    expect(substitutePathAttributes('{partsdir}/i.adoc', attributes({ root: 'base', partsdir: '{root}/parts' }))).toBe(
      'base/parts/i.adoc',
    );
  });

  it('does not loop forever on a self-referential attribute', () => {
    expect(substitutePathAttributes('{a}', attributes({ a: '{a}' }))).toBe('{a}');
  });
});

describe('resolveIncludeTarget', () => {
  it('substitutes attributes then resolves relative to the including file', () => {
    const result = resolveIncludeTarget('book/main.adoc', '{partsdir}/intro.adoc', attributes({ partsdir: 'shared' }));
    expect(result.ok && result.path).toBe('book/shared/intro.adoc');
  });

  it('names no file for a target Asciidoctor reads as a URL, and the file when it is written from the folder', () => {
    expect(resolveIncludeTarget('book/main.adoc', 'ch:one.adoc', new Map())).toEqual({ ok: false, reason: 'remote' });
    expect(resolveIncludeTarget('book/main.adoc', '{part}.adoc', attributes({ part: 'ch:one' }))).toEqual({ ok: false, reason: 'remote' });
    expect(resolveIncludeTarget('book/main.adoc', './ch:one.adoc', new Map())).toEqual({ ok: true, path: 'book/ch:one.adoc' });
    expect(resolveIncludeTarget('book/main.adoc', 'parts/ch:one.adoc', new Map())).toEqual({ ok: true, path: 'book/parts/ch:one.adoc' });
  });
});

describe('resolveImageTarget / imagesDirectory', () => {
  it('resolves relative to the project root, with imagesdir prepended', () => {
    const result = resolveImageTarget('logo.png', attributes({ imagesdir: 'img' }));
    expect(result.ok && result.path).toBe('img/logo.png');
  });

  it('uses the target as a project-root-relative path when imagesdir is not defined', () => {
    const result = resolveImageTarget('New Folder/pic.png', new Map());
    expect(result.ok && result.path).toBe('New Folder/pic.png');
  });

  it('substitutes attributes inside both imagesdir and the target', () => {
    const result = resolveImageTarget('{name}.png', attributes({ base: 'assets', imagesdir: '{base}/img', name: 'logo' }));
    expect(result.ok && result.path).toBe('assets/img/logo.png');
  });

  it('rejects an imagesdir that escapes the project root', () => {
    expect(resolveImageTarget('logo.png', attributes({ imagesdir: '../assets' })).ok).toBe(false);
  });

  it('ignores imagesdir for a remote image (which the sandbox then rejects)', () => {
    expect(resolveImageTarget('https://cdn.example.com/x.png', attributes({ imagesdir: 'img' })).ok).toBe(false);
  });

  it.each([
    ['fig:1.png', {}],
    ['fig:1.png', { imagesdir: 'imgs' }],
    ['Note: x.png', { imagesdir: 'imgs' }],
    ['été:1.png', { imagesdir: 'imgs' }],
    ['data:image/png;base64,AAAA', { imagesdir: 'imgs' }],
    ['pic.png', { imagesdir: 'cdn:images' }],
  ])('names no file for %s under %j, which Asciidoctor reads as a URL', (target, entries) => {
    expect(resolveImageTarget(target, attributes(entries))).toEqual({ ok: false, reason: 'remote' });
  });

  it.each([
    ['./fig:1.png', { imagesdir: 'imgs' }, 'imgs/fig:1.png'],
    ['./fig:1.png', {}, 'fig:1.png'],
    ['a:1.png', { imagesdir: 'imgs' }, 'imgs/a:1.png'],
    ['1fig:1.png', {}, '1fig:1.png'],
  ])('resolves %s under %j as the path Asciidoctor joins to imagesdir', (target, entries, path) => {
    expect(resolveImageTarget(target, attributes(entries))).toEqual({ ok: true, path });
  });

  it('imagesDirectory is empty when unset and trailing-slash-free when set', () => {
    expect(imagesDirectory(new Map())).toBe('');
    expect(imagesDirectory(attributes({ imagesdir: 'assets/' }))).toBe('assets');
  });
});

describe('imageTargetFor', () => {
  test.each([
    ['no imagesdir', {}, 'art/pic.png', 'art/pic.png'],
    ['an image inside imagesdir', { imagesdir: 'images/' }, 'images/sub/pic.png', 'sub/pic.png'],
    ['an image outside imagesdir', { imagesdir: './images' }, 'art/pic.png', '../art/pic.png'],
    ['an imagesdir naming the root', { imagesdir: '.' }, 'pic.png', 'pic.png'],
  ])('writes the target that resolves back to the image, for %s', (_case, entries, targetPath, expected) => {
    const scope = attributes(entries);
    expect(imageTargetFor(targetPath, scope)).toBe(expected);
    const back = resolveImageTarget(expected, scope);
    expect(back.ok && back.path).toBe(targetPath);
  });

  test.each([
    ['a URL', 'https://cdn.example.com/img'],
    ['an absolute path', '/srv/images'],
    ['a folder outside the project', '../shared'],
    ['a URL to Asciidoctor', 'cdn:images'],
  ])('gives no target when imagesdir is %s', (_case, imagesdir) => {
    expect(imageTargetFor('pic.png', attributes({ imagesdir }))).toBeNull();
  });
});
