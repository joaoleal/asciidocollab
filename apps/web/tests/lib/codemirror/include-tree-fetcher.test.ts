import { fetchReachableContent } from '@/lib/codemirror/include-tree-fetcher';
import { resolveSandboxedPath } from '@/lib/asciidoc/sandbox-path';

/** An in-memory `resolveInclude` that sandboxes targets, mirroring the production wiring. */
const resolveInclude = (files: Record<string, string>) => (from: string, target: string) => {
  const resolved = resolveSandboxedPath(from, target);
  return resolved.ok && files[resolved.path] !== undefined ? resolved.path : null;
};

describe('fetchReachableContent', () => {
  test.each(['backend-html5', 'stem', 'showtitle'])('fetches an include gated only by %s, which the HTML preview sets itself', async (name) => {
    // The render assembler, symbol index, and effective-offset walk all seed the render intrinsics, so
    // the attribute is in effect and this include IS rendered. The fetcher must therefore fetch the
    // child too, or every downstream consumer reads null for it (missing symbols/attributes/render).
    const sources: Record<string, string> = {
      'main.adoc': `ifdef::${name}[]\ninclude::child.adoc[]\nendif::[]\n`,
      'child.adoc': '== Child\n',
    };
    // The overlay (open) file is already known; seed the cache with it.
    const cache = new Map<string, string | null>([['main.adoc', sources['main.adoc']]]);
    const fetched: string[] = [];

    const completed = await fetchReachableContent({
      rootFileId: 'main.adoc',
      readContent: (id) => cache.get(id) ?? null,
      resolveInclude: resolveInclude(sources),
      fetchContent: async (id) => {
        fetched.push(id);
        return sources[id] ?? '';
      },
      cache,
      overlayFileId: 'main.adoc',
      isCancelled: () => false,
    });

    expect(completed).toBe(true);
    expect(fetched).toContain('child.adoc');
  });

  test('fetches the files a listing shows, and what an AsciiDoc one includes', async () => {
    const sources: Record<string, string> = {
      'main.adoc': '----\ninclude::app.rb[tag=main]\ninclude::sample.adoc[]\n----\n',
      'app.rb': '# tag::main[]\ninclude::other.rb[]\n# end::main[]\n',
      'sample.adoc': 'include::lib.rb[]\n',
      'lib.rb': 'puts 1\n',
      'other.rb': 'puts 2\n',
    };
    const cache = new Map<string, string | null>([['main.adoc', sources['main.adoc']]]);

    await fetchReachableContent({
      rootFileId: 'main.adoc',
      readContent: (id) => cache.get(id) ?? null,
      resolveInclude: resolveInclude(sources),
      fetchContent: async (id) => sources[id] ?? '',
      cache,
      overlayFileId: 'main.adoc',
      isCancelled: () => false,
    });

    expect([...cache.keys()]).toEqual(['main.adoc', 'app.rb', 'sample.adoc', 'lib.rb']);
  });

  test('fetches what any render reaches, each deciding its regions with its own attributes', async () => {
    const sources: Record<string, string> = {
      'main.adoc': 'ifdef::backend-pdf[]\ninclude::print.adoc[]\nendif::[]\nifeval::["{doctype}" == "book"]\ninclude::book.adoc[]\nendif::[]\n',
      'print.adoc': ':imagesdir: print\n',
      'book.adoc': ':imagesdir: book\n',
    };
    const cache = new Map<string, string | null>([['main.adoc', sources['main.adoc']]]);
    const fetched: string[] = [];

    await fetchReachableContent({
      rootFileId: 'main.adoc',
      readContent: (id) => cache.get(id) ?? null,
      resolveInclude: resolveInclude(sources),
      fetchContent: async (id) => {
        fetched.push(id);
        return sources[id] ?? '';
      },
      cache,
      overlayFileId: 'main.adoc',
      isCancelled: () => false,
      gatingSeeds: [new Map([['backend-html5', ''], ['doctype', 'book']]), new Map([['backend-pdf', '']])],
    });

    expect(fetched.toSorted()).toEqual(['book.adoc', 'print.adoc']);
  });
});
