import { collectReferencedAssetPaths, imageTargetAliases } from '@/lib/pdf/collect-referenced-assets';
import { resolveImageTarget } from '@/lib/asciidoc/include-path';
import { resolveRenderedAttributeScopesAt } from '@asciidocollab/asciidoc-core';

const attributes = (entries: Record<string, string> = {}): ReadonlyMap<string, string> =>
  new Map(Object.entries(entries));

describe('collectReferencedAssetPaths', () => {
  describe('image enumeration', () => {
    it('collects block and inline image macro targets, de-duplicated and sorted', () => {
      const paths = collectReferencedAssetPaths({
        files: {
          'main.adoc': '= T\n\nimage::diagrams/flow.png[]\n\nText with an image:icons/logo.svg[Logo] inline.',
          'ch/one.adoc': 'image::diagrams/flow.png[]', // duplicate of the block macro above
        },
        attributes: attributes(),
      });
      expect(paths).toEqual(['diagrams/flow.png', 'icons/logo.svg']);
    });

    it('asks for no picture named in a file the document only shows as it is', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': '----\ninclude::card.js[]\n----\n', 'card.js': 'const card = { image: photos[0] };\n' },
        verbatimPaths: ['card.js'],
        attributes: attributes(),
      });
      expect(paths).toEqual([]);
    });

    it('resolves each target under the imagesdir in effect at its macro', () => {
      // Asciidoctor.js 4.0.8 renders main.adoc (`:imagesdir: a`, include ch.adoc) with ch.adoc
      // (`image::x.png[]`, `:imagesdir: c`, `image::y.png[]`) as a/x.png then c/y.png.
      const inherited: Record<string, ReadonlyMap<string, string>> = { 'ch.adoc': attributes({ imagesdir: 'a' }) };
      const paths = collectReferencedAssetPaths({
        files: {
          'main.adoc': ':imagesdir: a\n\ninclude::ch.adoc[]\n',
          'ch.adoc': 'image::x.png[]\n\n:imagesdir: c\n\nimage::y.png[]\n',
        },
        attributes: attributes({ imagesdir: 'a' }),
        attributesAt: (path, content, positions) =>
          resolveRenderedAttributeScopesAt(content, positions, {
            projectDefaults: attributes({ imagesdir: 'proj' }),
            inherited: inherited[path] ?? attributes(),
          }),
      });
      expect(paths).toEqual(['a/x.png', 'c/y.png']);
    });

    it('resolves a title-page image under the imagesdir the finished header sets', () => {
      // Asciidoctor-PDF reads `:title-logo-image:` when it draws the title page, so an `imagesdir` set
      // further down the header applies to it.
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': '= T\n:title-logo-image: image:logo.svg[]\n:imagesdir: images\n\nText.\n' },
        attributes: attributes(),
        attributesAt: (_path, content, positions) =>
          resolveRenderedAttributeScopesAt(content, positions, { projectDefaults: attributes(), inherited: attributes() }),
      });
      expect(paths).toEqual(['images/logo.svg']);
    });

    it('resolves a title-page image in a header that runs to the end of the file', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': '= T\n:title-logo-image: image:logo.svg[]\n:imagesdir: images' },
        attributes: attributes(),
        attributesAt: (_path, content, positions) =>
          resolveRenderedAttributeScopesAt(content, positions, { projectDefaults: attributes(), inherited: attributes() }),
      });
      expect(paths).toEqual(['images/logo.svg']);
    });

    it.each([
      ['no per-position scope is given', undefined],
      ['the include tree is not known yet', () => undefined],
    ])('reads a render option without its soft-default marker when %s', (_case, attributesAt) => {
      const paths = collectReferencedAssetPaths({
        files: {
          'main.adoc': 'image::pic.png[]\n',
          'book-theme.yml': 'font:\n  catalog:\n    Book:\n      normal: fonts/book.ttf\n',
          'house-theme.yml': 'font:\n  catalog:\n    House:\n      normal: fonts/house.ttf\n',
        },
        attributes: attributes({ imagesdir: 'images@', 'pdf-theme': 'house-theme.yml@' }),
        ...(attributesAt === undefined ? {} : { attributesAt }),
      });
      expect(paths).toEqual(['fonts/house.ttf', 'images/pic.png']);
      expect(imageTargetAliases({
        files: { 'main.adoc': 'image::a%20b.png[]\n' },
        attributes: attributes({ imagesdir: 'images@' }),
        ...(attributesAt === undefined ? {} : { attributesAt }),
      })).toEqual(new Map([['images/a%20b.png', 'images/a b.png']]));
    });

    it('resolves a target through :imagesdir: exactly as the engine will', () => {
      const attributeMap = attributes({ imagesdir: 'assets/img' });
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': 'image::pic.png[]' },
        attributes: attributeMap,
      });
      const resolved = resolveImageTarget('pic.png', attributeMap);
      expect(resolved.ok).toBe(true);
      expect(paths).toEqual([resolved.ok ? resolved.path : '']);
      expect(paths).toEqual(['assets/img/pic.png']);
    });

    // The exact scenario in the bug report: a space-bearing path must round-trip and match the key
    // the render engine resolves the macro to (proved against resolveImageTarget).
    it('preserves a space-bearing image path and matches resolveImageTarget', () => {
      const target = 'New Folder/Screenshot_20260608_164409.png';
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': `image::${target}[]` },
        attributes: attributes(),
      });
      const resolved = resolveImageTarget(target, attributes());
      expect(paths).toEqual([resolved.ok ? resolved.path : '']);
      expect(paths).toEqual([target]);
    });

    it('never returns a remote, data-URI, or traversal target (no-egress)', () => {
      const paths = collectReferencedAssetPaths({
        files: {
          'main.adoc': [
            'image::https://cdn.example.com/remote.png[]',
            'image::data:image/png;base64,AAAA[]',
            'image::../../etc/passwd.png[]',
            'image::local/ok.png[]',
          ].join('\n'),
        },
        attributes: attributes(),
      });
      expect(paths).toEqual(['local/ok.png']);
    });

    it('ignores an image: substring that is part of a larger word', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': 'the word preimage:not-a-macro[] is prose' },
        attributes: attributes(),
      });
      expect(paths).toEqual([]);
    });

    it('skips a whitespace-only image target', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': 'image::   [Blank]' },
        attributes: attributes(),
      });
      expect(paths).toEqual([]);
    });
  });

  it('takes a picture a theme names from the theme\'s own folder, and none from a bibliography', () => {
    const paths = collectReferencedAssetPaths({
      files: {
        'main.adoc': 'image::cover.png[]\n',
        'themes/house-theme.yml': 'title-page:\n  background-image: image:bg.png[]\n  logo-image: image:https://example.com/logo.png[]\nfooter:\n  image: image:{brand}.png[]\n',
        'refs.bib': '@misc{a, note = {image:x.png[]}}\n',
      },
      attributes: new Map([['imagesdir', 'images'], ['pdf-theme', 'themes/house-theme.yml']]),
    });
    expect(paths).toEqual(['images/cover.png', 'themes/bg.png']);
  });

  describe('theme font enumeration', () => {
    it('collects fonts a *-theme.yml catalog names, resolved relative to the theme directory', () => {
      const paths = collectReferencedAssetPaths({
        files: {
          'main.adoc': '= T',
          'themes/brand-theme.yml': [
            'font:',
            '  catalog:',
            '    Brand:',
            '      normal: fonts/brand-regular.ttf',
            '      bold: fonts/brand-bold.otf',
          ].join('\n'),
        },
        attributes: attributes(),
      });
      expect(paths).toEqual(['themes/fonts/brand-bold.otf', 'themes/fonts/brand-regular.ttf']);
    });

    it('honours an explicit :pdf-theme: attribute for font discovery', () => {
      const paths = collectReferencedAssetPaths({
        files: {
          'custom.yml': "font:\n  catalog:\n    Body:\n      normal: 'body.woff2'",
        },
        attributes: attributes({ 'pdf-theme': 'custom.yml' }),
      });
      expect(paths).toEqual(['body.woff2']);
    });

    it('returns nothing when no theme is present', () => {
      const paths = collectReferencedAssetPaths({ files: { 'main.adoc': '= T' }, attributes: attributes() });
      expect(paths).toEqual([]);
    });

    it('ignores an explicit :pdf-theme: that names a file not in the snapshot', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': '= T' },
        attributes: attributes({ 'pdf-theme': 'themes/absent-theme.yml' }),
      });
      expect(paths).toEqual([]);
    });

    it('ignores an escaping :pdf-theme: without throwing', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'main.adoc': '= T' },
        attributes: attributes({ 'pdf-theme': '../../etc/theme.yml' }),
      });
      expect(paths).toEqual([]);
    });

    it('skips a theme font token that escapes the sandbox', () => {
      const paths = collectReferencedAssetPaths({
        files: { 'brand-theme.yml': 'font:\n  catalog:\n    B:\n      normal: ../../secret/font.ttf' },
        attributes: attributes(),
      });
      expect(paths).toEqual([]);
    });
  });
});

describe('fonts the renderer supplies itself', () => {
  it('does not ask the project for a GEM_FONTS_DIR font', () => {
    // `GEM_FONTS_DIR/x.ttf` is a placeholder the renderer expands into its own bundle. It looks
    // like a project-relative path, so it passed the sandbox check and was reported as missing —
    // and the default theme (which every new theme is a copy of) names eight of them, so an author
    // met eight warnings about fonts that were being applied correctly.
    const paths = collectReferencedAssetPaths({
      files: {
        'theme.yml': [
          'font:',
          '  catalog:',
          '    Noto Serif:',
          '      normal: GEM_FONTS_DIR/notoserif-regular-subset.ttf',
          '    Brand:',
          '      normal: fonts/brand.ttf',
        ].join('\n'),
      },
      attributes: new Map([['pdf-theme', 'theme.yml']]),
    });
    // The project's own font is still collected — only the renderer-internal one is skipped.
    expect(paths).toEqual(['fonts/brand.ttf']);
  });
});
