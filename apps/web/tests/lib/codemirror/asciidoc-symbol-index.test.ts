import { PDF_RENDER_INTRINSIC_ATTRIBUTES } from '@/lib/asciidoc/render-intrinsics';
import {
  buildProjectSymbolIndex,
  makeIncludeResolver,
} from '@/lib/codemirror/asciidoc-symbol-index';

// projection over the shared asciidoc-model (does NOT re-test extraction).

const FILES: Record<string, { path: string; content: string }> = {
  main: {
    path: 'main.adoc',
    content: '= Book\n:author: Ada\n\n[[overview]]\n== Overview\n\ninclude::chapter1.adoc[]\n',
  },
  chapter1: {
    path: 'chapter1.adoc',
    content: '[[intro]]\n== Chapter One\n\nSee <<overview>>.\n\ninclude::../escape.adoc[]\n',
  },
};
const PATH_TO_ID: Record<string, string> = { 'main.adoc': 'main', 'chapter1.adoc': 'chapter1' };

const getContent = (id: string) => FILES[id]?.content ?? null;
const getMainContentOnly = (id: string) => (id === 'main' ? FILES.main.content : null);
const pathOf = (id: string) => FILES[id]?.path ?? null;
const resolveInclude = makeIncludeResolver(
  (id) => FILES[id]?.path ?? null,
  (path) => PATH_TO_ID[path] ?? null,
);

describe('buildProjectSymbolIndex', () => {
  test('aggregates symbols and references across the include tree', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    expect(index.tree.nodes.toSorted()).toEqual(['chapter1', 'main']);
    expect(index.symbols.some((s) => s.name === 'overview')).toBe(true);
    expect(index.symbols.some((s) => s.name === 'intro')).toBe(true);
    expect(index.references.some((r) => r.kind === 'xref' && r.target === 'overview')).toBe(true);
  });

  test('resolves a cross-file xref through the index', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    // chapter1 references <<overview>> which is defined in main.
    expect(index.resolveXref('overview')).not.toBe('unresolved');
    expect(index.resolveXref('does-not-exist')).toBe('unresolved');
  });

  test('resolves an xref to a heading that a conditional holds on its line', () => {
    const content = ':draft:\n\nSee <<_draft_notes>>.\n\nifdef::draft[== Draft notes]\n';
    const index = buildProjectSymbolIndex('main', (id) => (id === 'main' ? content : null), resolveInclude);
    expect(index.resolveXref('_draft_notes')).toMatchObject({ kind: 'section', range: { from: content.indexOf('== Draft') } });
  });

  test('resolves an attribute reference to its definition; unknown ⇒ unresolved', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    // main defines `:author: Ada`.
    expect(index.resolveAttribute('author')).not.toBe('unresolved');
    expect(index.resolveAttribute('nope')).toBe('unresolved');
  });

  test('inheritedOffset returns the accumulated level offset for a file', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    expect(typeof index.inheritedOffset('chapter1')).toBe('number');
  });

  test('memoizes inheritedOffset so a repeated call does not re-walk the include tree (hot-path perf)', () => {
    let reads = 0;
    const countingGetContent = (id: string) => {
      reads += 1;
      return FILES[id]?.content ?? null;
    };
    const index = buildProjectSymbolIndex('main', countingGetContent, resolveInclude);
    const first = index.inheritedOffset('chapter1');
    const readsAfterFirst = reads;
    const second = index.inheritedOffset('chapter1');
    expect(second).toBe(first);
    // The second call is served from the per-index cache — it re-reads no file content. Called on
    // every editor render, an unmemoized full-tree walk here is O(files × bytes) of main-thread work.
    expect(reads).toBe(readsAfterFirst);
  });

  test('a child inherits the attributes the parent defines above its include; the root none', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    // main defines `:author: Ada` before `include::chapter1.adoc[]`.
    expect(index.inheritedAttributes('chapter1').get('author')).toBe('Ada');
    expect(index.inheritedAttributes('main').size).toBe(0);
    expect(index.inheritedAttributes('unknown').size).toBe(0);
  });

  test('inheritedAttributes resolves nested references in inherited values (document order)', () => {
    const files: Record<string, string> = {
      m: ':first: Jane\n:full: {first} Doe\ninclude::c.adoc[]\n',
      c: '= C\n',
    };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc', c: 'c.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm', 'c.adoc': 'c' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve);
    expect(index.inheritedAttributes('c').get('full')).toBe('Jane Doe');
    expect(index.effectiveAttributes('c').get('full')).toBe('Jane Doe');
  });

  test('effectiveAttributes merges inherited parent attributes with the file own definitions (own wins)', () => {
    const files: Record<string, string> = { m: ':v: parent\ninclude::c.adoc[]\n', c: ':v: child\n' };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc', c: 'c.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm', 'c.adoc': 'c' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve);
    expect(index.inheritedAttributes('c').get('v')).toBe('parent');
    expect(index.effectiveAttributes('c').get('v')).toBe('child');
  });

  test('a default a file sets in a conditional on one line gives way to what the file starts from', () => {
    const files: Record<string, string> = {
      m: ':name: book\n\ninclude::c.adoc[]\n',
      c: ':folder: web\nifdef::backend-pdf[:folder: print]\nifndef::name[:name: ch]\nifndef::other[:other: ch]\nifndef::option[:option: ch]\nifndef::backend-html5[:print: yes]\n',
    };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc', c: 'c.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm', 'c.adoc': 'c' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve, 'm', () => null, () => new Map([['option', 'set']]));
    expect(Object.fromEntries(index.attributes)).toEqual({ name: 'book', folder: 'web', other: 'ch', option: 'set' });
    expect(Object.fromEntries(index.effectiveAttributes('c'))).toEqual({ name: 'book', folder: 'web', other: 'ch', option: 'set' });
    // The PDF reads such a line itself, but the value of another entry would hide it.
    expect(Object.fromEntries(index.effectiveAttributes('c', PDF_RENDER_INTRINSIC_ATTRIBUTES))).toEqual({ name: 'book', folder: 'print' });
    expect(index.resolveAttribute('print')).not.toBe('unresolved');
  });

  test.each([
    ['ifndef::name[:name: ch]\nifdef::backend-pdf[]\nifndef::name[:name: pdf]\nendif::[]\n', 'ch', undefined],
    [':name: a\nifdef::backend-pdf[:name: b]\nifdef::backend-html5[]\nifdef::name[:name: c]\nendif::[]', 'c', 'b'],
    [':name: a\nifdef::backend-pdf[:name!:]', 'a', undefined],
    [':name: a\nifdef::backend-pdf[{set:name!}]\n', 'a', undefined],
    ['ifndef::version[:version: 1]\nifdef::backend-pdf[:print: , print]\n:name: Guide {version}{print}\n', 'Guide 1{print}', 'Guide 1, print'],
  ])('a conditional on one line counts in the render that reads it: %j', (content, html, pdf) => {
    const index = buildProjectSymbolIndex('m', () => content, () => null);
    expect(index.attributes.get('name')).toBe(html);
    expect(index.effectiveAttributes('m').get('name')).toBe(html);
    expect(index.effectiveAttributes('m', PDF_RENDER_INTRINSIC_ATTRIBUTES).get('name')).toBe(pdf);
  });

  test('an attribute below a listing opened once per output is known in every render', () => {
    const content = 'ifdef::backend-html5[]\n[source,ruby]\n----\nendif::[]\nifdef::backend-pdf[]\n[source]\n----\nendif::[]\nputs 1\n----\n\n:name: a\nifndef::other[:other: b]\n';
    const index = buildProjectSymbolIndex('m', () => content, () => null);
    expect(Object.fromEntries(index.attributes)).toEqual({ name: 'a', other: 'b' });
    expect(index.effectiveAttributes('m', PDF_RENDER_INTRINSIC_ATTRIBUTES).get('name')).toBe('a');
  });

  test('what stands below a listing opened once per output is known to the files that refer to it', () => {
    const files = new Map([
      ['main.adoc', 'ifdef::backend-pdf[]\n[[pdf]]\n[source]\n----\n<<skipped>>\nendif::[]\nifndef::backend-pdf[]\n[source,ruby]\n----\nendif::[]\n<<shown>>\n----\n\n[[real]]\n== Real\n\n<<_part>>\n\ninclude::c.adoc[]\n'],
      ['c.adoc', '== Part\n\nSee <<real>> and <<pdf>>.\n'],
    ]);
    const index = buildProjectSymbolIndex('main.adoc', (id) => files.get(id) ?? null, (_from, target) => target);
    const targets = index.references.filter(({ kind }) => kind === 'xref').map(({ target }) => target);
    expect(targets).toEqual(['_part', 'real', 'pdf']);
    expect(targets.filter((target) => index.resolveXref(target) === 'unresolved')).toEqual([]);
    const real = index.symbols.find(({ kind, name }) => kind === 'anchor' && name === 'real');
    expect(files.get('main.adoc')?.slice(real?.range.from, real?.range.to)).toContain('[[real]]');
  });

  test('a listing of a skipped region still refers to what it includes, and a comment there to nothing', () => {
    const switched = 'ifdef::x[]\n----\nendif::[]\nifndef::x[]\n[source]\n----\nendif::[]\nputs 1\n----\n';
    const content = `ifdef::pdf[]\n----\ninclude::{code}/a.rb[]\n<<text>>\n----\n\n////\ninclude::b.rb[]\n////\nendif::[]\n\n${switched}`;
    const index = buildProjectSymbolIndex('m', (id) => (id === 'm' ? content : null), () => null);
    expect(index.references.map(({ kind, target }) => [kind, target])).toEqual([['include', '{code}/a.rb'], ['attributeRef', 'code']]);
  });

  test('an open block whose comment style the render skips defines its anchors', () => {
    const content = 'ifdef::draft[]\n[comment]\nendif::[]\n--\n[[in]]Text\n--\n';
    const index = buildProjectSymbolIndex('m', () => content, () => null);
    expect(index.symbols.map(({ name }) => name)).toEqual(['in']);
  });

  test('a comment that an attribute of an included file switches on defines nothing', () => {
    const fence = 'ifdef::draft[]\n////\nendif::[]\n';
    const files = new Map([
      ['main.adoc', `include::attributes.adoc[]\n\n${fence}\n[[hidden]]\n== Hidden\n\n${fence}\n[[after]]\n== After\n`],
      ['attributes.adoc', ':draft:\n'],
    ]);
    const anchors = () => buildProjectSymbolIndex('main.adoc', (id) => files.get(id) ?? null, (_from, target) => target)
      .symbols.filter(({ kind }) => kind === 'anchor').map(({ name }) => name);
    expect(anchors()).toEqual(['after']);
    files.set('attributes.adoc', ':final:\n');
    expect(anchors()).toEqual(['hidden', 'after']);
  });

  test('a name a file unsets below a conditional on one line is not known by the value it had', () => {
    const index = buildProjectSymbolIndex('m', () => 'ifndef::draft[:draft: yes]\nifndef::beta[:beta: yes]\n\nText\n\n:draft!:\nifdef::beta[:beta!:]\n', () => null);
    expect(index.attributes.size).toBe(0);
    expect(index.effectiveAttributes('m').size).toBe(0);
  });

  test('a render starts with the value of a conditional on one line only where another entry would hide it', () => {
    const files: Record<string, string> = {
      m: 'include::a.adoc[]\n:pdf-theme: main.yml\nifdef::draft[:pdf-theme: draft.yml]\n:imagesdir: images\nifdef::backend-pdf[:imagesdir: print]\nifndef::fonts[:fonts: main]\n:name: m\nifndef::name[:name: other]\n:skipped: print\nifdef::backend-html5[]\nifdef::skipped[:skipped: web]\n:web: 1\nendif::[]\n\ninclude::b.adoc[]\n',
      a: ':name: a\n',
      b: ':fonts: b\n:imagesdir: b\n',
    };
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, (_from, target) => target.replace('.adoc', ''));
    // The editor knows a name set below an include too.
    expect(index.attributes.get('fonts')).toBe('b');
    expect(index.effectiveAttributes('m').get('fonts')).toBe('main');
    expect(Object.fromEntries(index.effectiveAttributes('m', PDF_RENDER_INTRINSIC_ATTRIBUTES))).toEqual({ web: '1', skipped: 'print', 'pdf-theme': 'main.yml', imagesdir: 'print', name: 'm' });
  });

  test('an inline `{set:}` own definition is recognized in `attributes` and `effectiveAttributes`', () => {
    // Regression: a `{set:basedir:src/main}`-defined attribute was only honored for cross-file
    // INHERITANCE, never for the file's OWN project-wide/effective view, so the editor did not
    // recognize `{basedir}` as known nor fold it to its value. It must be first-class, like `:name:`.
    const files: Record<string, string> = { m: '{set:basedir:src/main}\nBuilt in {basedir}.\n' };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve);
    expect(index.attributes.get('basedir')).toBe('src/main');
    expect(index.effectiveAttributes('m').get('basedir')).toBe('src/main');
    expect(index.resolveAttribute('basedir')).not.toBe('unresolved');
  });

  test('a child inherits a parent `{set:}` attribute and the child folds/uses its value (consistency)', () => {
    // A `{set:}` defined in a parent ABOVE the include must reach the child exactly like a `:name:`
    // entry: present in the child's inherited + effective scope (so it folds in the child editor).
    const files: Record<string, string> = { m: '{set:env:prod}\ninclude::c.adoc[]\n', c: '= C\nMode {env}.\n' };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc', c: 'c.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm', 'c.adoc': 'c' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve);
    expect(index.inheritedAttributes('c').get('env')).toBe('prod');
    expect(index.effectiveAttributes('c').get('env')).toBe('prod');
  });

  test('project-wide `attributes` include definitions from INCLUDED files (known anywhere in the tree)', () => {
    // The root references {edition}, defined only in the file it includes. For known-vs-unknown
    // highlighting an attribute defined ANYWHERE in the include tree counts as known, so the
    // project-wide `attributes` view must surface the included file's definition to the parent.
    const files: Record<string, string> = { m: 'include::c.adoc[]\nRunning {edition} edition.\n', c: ':edition: Pro\n' };
    const resolve = makeIncludeResolver(
      (id) => ({ m: 'm.adoc', c: 'c.adoc' })[id] ?? null,
      (path) => ({ 'm.adoc': 'm', 'c.adoc': 'c' })[path] ?? null,
    );
    const index = buildProjectSymbolIndex('m', (id) => files[id] ?? null, resolve);
    expect(index.attributes.get('edition')).toBe('Pro');
    // ...but the position-aware effectiveAttributes for the ROOT does NOT (it has no ancestors and the
    // definition lives in a descendant), which is why highlighting must use the project-wide view.
    expect(index.effectiveAttributes('m').has('edition')).toBe(false);
  });

  test('skips files whose content is unavailable when aggregating', () => {
    // The include graph lists chapter1 as a node, but getContent only returns
    // content for main, exercising the `content === null` continue branch.
    const index = buildProjectSymbolIndex('main', getMainContentOnly, resolveInclude);
    expect(index.tree.nodes).toContain('chapter1');
    expect(index.symbols.every((s) => s.fileId === 'main')).toBe(true);
  });

  test('records an out-of-sandbox include as unresolved (Constitution IX)', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    // chapter1 includes ../escape.adoc which escapes the project root.
    expect(index.tree.unresolved.some((u) => u.target === '../escape.adoc')).toBe(true);
  });

  test('falls back to the open file when no main file (current-file scope)', () => {
    const index = buildProjectSymbolIndex('chapter1', getContent, resolveInclude);
    expect(index.tree.rootFileId).toBe('chapter1');
    expect(index.symbols.some((s) => s.name === 'intro')).toBe(true);
  });
});

describe('go-to-definition locators', () => {
  test('pathOf maps a file id to its project-relative path; unknown ⇒ null', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude, 'main', pathOf);
    expect(index.pathOf('chapter1')).toBe('chapter1.adoc');
    expect(index.pathOf('ghost')).toBeNull();
  });

  test('pathOf returns null when no path resolver is supplied', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude);
    expect(index.pathOf('chapter1')).toBeNull();
  });

  test('lineOf converts a character offset to a 1-based line within the file', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude, 'main', pathOf);
    // chapter1.adoc: '[[intro]]\n== Chapter One\n...': the '== Chapter One' heading starts on line 2.
    const heading = index.symbols.find((s) => s.kind === 'section' && s.fileId === 'chapter1');
    expect(heading).toBeDefined();
    expect(index.lineOf('chapter1', heading!.range.from)).toBe(2);
  });

  test('lineOf returns 1 when the file content is unavailable', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude, 'main', pathOf);
    expect(index.lineOf('ghost', 0)).toBe(1);
  });

  test('hands back a file’s raw text, and null for a file it cannot read', () => {
    // Consumers that re-parse a file (heading levels, include tracing) read it through the index
    // rather than holding their own reader, so the two never disagree about what a file contains.
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude, 'main', pathOf);
    expect(index.getContent('chapter1')).toBe(FILES.chapter1.content);
    expect(index.getContent('ghost')).toBeNull();
  });

  test('resolves an include target through the same sandboxed resolver the walk used', () => {
    const index = buildProjectSymbolIndex('main', getContent, resolveInclude, 'main', pathOf);
    expect(index.resolveInclude('main', 'chapter1.adoc')).toBe('chapter1');
    expect(index.resolveInclude('main', '../secret.adoc')).toBeNull();
  });
});

describe('makeIncludeResolver (Constitution IX sandbox)', () => {
  test('resolves a sibling include to its file id', () => {
    expect(resolveInclude('main', 'chapter1.adoc')).toBe('chapter1');
  });
  test('rejects traversal escaping the root', () => {
    expect(resolveInclude('main', '../secret.adoc')).toBeNull();
  });
  test('rejects remote targets', () => {
    expect(resolveInclude('main', 'https://evil.example/x.adoc')).toBeNull();
  });
  test('returns null when the referencing file has no known path', () => {
    expect(resolveInclude('ghost', 'chapter1.adoc')).toBeNull();
  });
});

describe('buildProjectSymbolIndex attribute scopes', () => {
  test('an imagesdir set by a file included in the header applies to the images below it', () => {
    const files: Record<string, string> = { main: '= T\ninclude::chapter1.adoc[]\n\nimage::x.png[]\n', chapter1: ':imagesdir: images\n' };
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf);

    const [scope] = index.attributeScopesAt('main', [files.main.indexOf('image::')]);
    expect(scope.get('imagesdir')).toBe('images');
  });

  test('reads and parses an included file once for every scope one index answers', () => {
    const files: Record<string, string> = { main: '= T\ninclude::chapter1.adoc[]\n\nimage::x.png[]\n', chapter1: ':imagesdir: images\n' };
    const reads: string[] = [];
    const index = buildProjectSymbolIndex('main', (id) => {
      reads.push(id);
      return files[id] ?? null;
    }, resolveInclude, 'main', pathOf);
    const position = files.main.indexOf('image::');
    reads.length = 0;

    for (let call = 0; call < 3; call += 1) {
      expect(index.attributeScopesAt('main', [position])[0].get('imagesdir')).toBe('images');
    }

    expect(reads.filter((id) => id === 'chapter1')).toHaveLength(1);
  });

  test('decides the include tree, the inherited attributes and offsets with the project\'s render options', () => {
    const files: Record<string, string> = {
      main: 'ifeval::["{doctype}" == "book"]\n:imagesdir: book-img\n:leveloffset: +1\ninclude::chapter1.adoc[]\nendif::[]\n',
      chapter1: 'image::x.png[]\n',
    };
    const options = new Map([['doctype', 'book']]);
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf, () => options);

    expect(index.tree.nodes).toEqual(['main', 'chapter1']);
    expect(index.inheritedAttributes('chapter1').get('imagesdir')).toBe('book-img');
    expect(index.inheritedOffset('chapter1')).toBe(1);
    expect(index.gatingAttributes().get('doctype')).toBe('book');
  });

  test.each(['stem', 'showtitle'])('indexes a chapter the HTML preview includes because it sets %s', (name) => {
    const files: Record<string, string> = {
      main: `:flavor: dark\nifdef::${name}[]\ninclude::chapter1.adoc[leveloffset=+1]\nendif::[]\n`,
      chapter1: '== One\n',
    };
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf);

    expect(index.tree.nodes).toEqual(['main', 'chapter1']);
    expect(index.inheritedAttributes('chapter1').get('flavor')).toBe('dark');
    expect(index.inheritedOffset('chapter1')).toBe(1);
    expect(index.gatingAttributes().has(name)).toBe(true);
    expect(index.regionStart('chapter1').has(name)).toBe(true);
  });

  test('starts a file\'s regions from what it inherits, with the render options its includers unset hidden', () => {
    const files: Record<string, string> = { main: ':draft!:\n:flavor: dark\ninclude::chapter1.adoc[]\n', chapter1: '== One\n' };
    const options = new Map([['draft', ''], ['doctype', 'book']]);
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf, () => options);

    const start = index.regionStart('chapter1');
    expect(start.has('draft')).toBe(false);
    expect(start.get('flavor')).toBe('dark');
    expect(start.has('doctype-book')).toBe(true);
    expect(start.has('backend-html5')).toBe(true);
  });

  test('the PDF render takes its own conditional branches', () => {
    const files: Record<string, string> = {
      main: 'ifdef::backend-html5[]\n:imagesdir: web\nendif::[]\nifdef::backend-pdf[]\ninclude::chapter1.adoc[]\nendif::[]\n\nimage::x.png[]\n',
      chapter1: ':imagesdir: print\n',
    };
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf);
    const position = files.main.indexOf('image::');

    expect(index.attributeScopesAt('main', [position])[0].get('imagesdir')).toBe('web');
    expect(index.attributeScopesAt('main', [position], undefined, PDF_RENDER_INTRINSIC_ATTRIBUTES)[0].get('imagesdir')).toBe('print');
  });

  test('a file included only under a render option inherits what its includer sets', () => {
    const files: Record<string, string> = {
      main: ':imagesdir: images\n\nifeval::["{doctype}" == "book"]\ninclude::chapter1.adoc[]\nendif::[]\n',
      chapter1: 'image::x.png[]\n',
    };
    const options = new Map([['doctype', 'book']]);
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf, () => options);

    expect(index.attributeScopesAt('chapter1', [0])[0].get('imagesdir')).toBe('images');
  });

  test('a file only the PDF render includes inherits what its includer sets', () => {
    const files: Record<string, string> = {
      main: ':imagesdir: images\n\nifdef::backend-pdf[]\ninclude::chapter1.adoc[]\nendif::[]\n',
      chapter1: 'image::x.png[]\n',
    };
    const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, resolveInclude, 'main', pathOf);

    expect(index.attributeScopesAt('chapter1', [0], undefined, PDF_RENDER_INTRINSIC_ATTRIBUTES)[0].get('imagesdir')).toBe('images');
  });

  test('an imagesdir the main file unsets above the include unsets the project render option too', () => {
    // Asciidoctor.js 4.0.8 with the render option `imagesdir=proj@` renders the chapter's
    // `image::x.png[]` as `src="x.png"` when main.adoc unsets imagesdir above the include.
    const files: Record<string, string> = { main: ':imagesdir!:\n\ninclude::chapter1.adoc[]\n', chapter1: 'image::x.png[]\n' };
    const index = buildProjectSymbolIndex(
      'main',
      (id) => files[id] ?? null,
      resolveInclude,
      'main',
      pathOf,
      () => new Map([['imagesdir', 'proj']]),
    );

    const [scope] = index.attributeScopesAt('chapter1', [0]);
    expect(scope.has('imagesdir')).toBe(false);
  });
});

describe('a file the document only shows in a listing', () => {
  const files: Record<string, string> = {
    main: '= T\n:dir: src\n\n----\ninclude::sample.adoc[]\ninclude::Code.java[tag=a]\n----\n',
    sample: ':own: 1\n\n[[fig]]\n== Sample\n\nSee <<nowhere>> and {unknown}.\n\ninclude::{dir}/part.adoc[]\n',
    Code: '// tag::a[]\n:own: 2\nString s = "{name} <<id>>";\n// end::a[]\n',
    part: '== Part\n',
    notes: 'include::src/part.adoc[]\n',
  };
  const ids: Record<string, string> = { 'sample.adoc': 'sample', 'Code.java': 'Code', 'src/part.adoc': 'part' };
  const index = buildProjectSymbolIndex('main', (id) => files[id] ?? null, (_from, target) => ids[target] ?? null, 'main', (id) => `${id}.x`);

  test('is named for every render but one it is part of', () => {
    expect(index.verbatimPaths('main', new Map())).toEqual(['sample.x', 'part.x', 'Code.x']);
    expect(index.verbatimPaths('notes', new Map())).toEqual(['sample.x', 'Code.x']);
    // On its own the sample knows no `dir`, so it does not include the part.
    expect(index.verbatimPaths('sample', new Map())).toEqual(['part.x', 'Code.x']);
  });

  test('is named when only the HTML render shows it, unless the other includes it as part of the document', () => {
    const conditional: Record<string, string> = {
      main: 'ifdef::backend-html5[]\n----\ninclude::code[]\ninclude::part[]\n----\nendif::[]\nifdef::backend-pdf[]\ninclude::part[]\nendif::[]\n',
      code: 'x\n',
      part: 'y\n',
    };
    const both = buildProjectSymbolIndex('main', (id) => conditional[id] ?? null, (_from, target) => target, 'main', (id) => id);
    expect(both.verbatimPaths('main', new Map([['backend-pdf', '']]))).toEqual(['code']);
  });

  test('is in the tree with what it includes, but defines nothing', () => {
    expect(index.tree.nodes).toEqual(['main', 'sample', 'part', 'Code']);
    expect(index.tree.verbatimNodes).toEqual(['sample', 'part', 'Code']);
    expect(index.symbols.filter((symbol) => symbol.fileId !== 'main')).toEqual([]);
    expect(index.attributes).toEqual(new Map([['dir', 'src']]));
    expect(index.references.filter((reference) => reference.fileId !== 'main')).toEqual([]);
    expect(index.inheritedAttributes('sample')).toEqual(new Map());
    expect(index.inheritedOffset('sample')).toBe(0);
  });
});
