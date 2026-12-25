import {
  attributeEntryLineRanges,
  IncludedPartsCache,
  extractReferences,
  extractSymbols,
  extractAttributeDefinitions,
  extractOwnAttributes,
  resolveReference,
  buildIncludeGraph,
  buildIncludeGraphWithInheritance,
  inheritedLevelOffset,
  effectiveLevelOffset,
  resolveAttributeReferences,
  resolveAttributeScope,
  resolveRenderedAttributeScopesAt,
  resolveRenderedPositionsAt,
  parseIncludeTags,
  parseIncludeLines,
  headingToId,
  parseIncludeLevelOffset,
  type ProjectSymbol,
  type Reference,
} from '../src/index';
import path from 'node:path';

/** An in-memory `readContent` fake: maps a file id to its content, or null when absent. */
const read = (files: Record<string, string>) => (id: string) => files[id] ?? null;
/** Resolves every include target to its own id (content availability is decided separately by the reader). */
const resolveToSelfId = (_from: string, target: string): string | null => target;

/** The targets of every reference in `content`, in order. */
const targets = (content: string): string[] => extractReferences('f1', content).map((reference) => reference.target);

describe('extractReferences', () => {
  test.each([
    ['an example block', '====\nIntro.\n\nRun:\n----\n{x} <<foo>>\n----\n====\n'],
    ['a sidebar', '****\nRun:\n----\n{x} <<foo>>\n----\n****\n'],
    ['a table cell', '|===\na|\n\nRun:\n----\n{x} <<foo>>\n----\n|===\n'],
    ['a list', '* one\n\n* two\n-----\n{x} <<foo>>\n-----\n'],
    ['a marked title', '== Hi\n----\n{x} <<foo>>\n----\n'],
  ])('a listing under a line of its length in %s hides its own references alone', (_where, block) => {
    expect(targets(`${block}\nSee <<real>> and {name}.\n`).toSorted()).toEqual(['name', 'real']);
  });

  test('a two-line title after a closed block still is one', () => {
    expect(targets('====\nIn.\n====\n\nTitle\n-----\n\nSee <<real>>.\n')).toEqual(['real']);
  });

  test.each(['speed:: +5 {unit}\nrange:: 3+\n', '<1> +5 {unit}\n<2> 3+\n', 'a. +5 {unit}\nb. 3+\n', 'i) +5 {unit}\nii) 3+\n'])(
    'a plus in one item of %j pairs with none in the next', (content) => {
      expect(targets(content)).toEqual(['unit']);
    });

  test('extracts xref, include, image, and attributeRef', () => {
    const content = 'See <<intro>> and xref:other[].\ninclude::part.adoc[]\nimage::pic.png[]\nVersion {ver}.\n';
    const kinds = extractReferences('f1', content).map((r) => `${r.kind}:${r.target}`);
    expect(kinds).toContain('xref:intro');
    expect(kinds).toContain('xref:other');
    expect(kinds).toContain('include:part.adoc');
    expect(kinds).toContain('image:pic.png');
    expect(kinds).toContain('attributeRef:ver');
  });

  test('reference ranges map back to the source text', () => {
    const content = 'x <<a>> y';
    const [reference] = extractReferences('f1', content);
    expect(content.slice(reference.range.from, reference.range.to)).toBe('<<a>>');
  });

  test('ignores references inside verbatim/comment blocks (so rename/find-references skip code samples)', () => {
    const content = [
      'Real <<intro>>.',
      '----',
      'puts "<<notreal>> {undefinedAttr}"',
      'image::not-real.png[]',
      '----',
      '////',
      'comment <<commentxref>> include::ghost.adoc[]',
      '////',
      '// line <<linexref>>',
    ].join('\n');
    const targets = extractReferences('f1', content).map((r) => r.target);
    expect(targets).toContain('intro');
    expect(targets).not.toContain('notreal');
    expect(targets).not.toContain('undefinedAttr');
    expect(targets).not.toContain('not-real.png');
    expect(targets).not.toContain('commentxref');
    expect(targets).not.toContain('ghost.adoc');
    expect(targets).not.toContain('linexref');
  });

  test('references inside non-verbatim delimited blocks (example/sidebar) are still real', () => {
    const targets = extractReferences('f1', '====\n<<inExample>>\n====').map((r) => r.target);
    expect(targets).toContain('inExample');
  });

  test('an INDENTED fence is content, not a delimiter — references after it are not dropped from rename/find', () => {
    // A column-0 requirement matters here: the domain extractor backs find-references and rename, so
    // over-masking would silently leave references un-rewritten and dangling after a rename.
    const targets = extractReferences('f1', '* item\n  ----\n  x\n\nReal <<keep>>.\n').map((r) => r.target);
    expect(targets).toContain('keep');
  });
});

describe('extractSymbols', () => {
  test('extracts sections (auto-id), anchors, and attributes', () => {
    const content = '== My Section\n\n[[anchor-one]]\nText.\n\n:author: Jane\n';
    const symbols = extractSymbols('f1', content);
    expect(symbols).toContainEqual(expect.objectContaining({ kind: 'section', name: '_my_section' }));
    expect(symbols).toContainEqual(expect.objectContaining({ kind: 'anchor', name: 'anchor-one' }));
    expect(symbols).toContainEqual(expect.objectContaining({ kind: 'attribute', name: 'author' }));
  });

  test('an unset attribute (:name!:) is not a definition', () => {
    expect(extractSymbols('f1', ':toc!:\n').filter((s) => s.kind === 'attribute')).toHaveLength(0);
  });

  test('an explicit id above a heading overrides the section auto-id (anchor itself remains)', () => {
    const symbols = extractSymbols('f1', '[#install-guide]\n====== Install\n');
    expect(symbols).toContainEqual(expect.objectContaining({ kind: 'section', name: 'install-guide' }));
    expect(symbols.some((s) => s.name === '_install')).toBe(false);
    expect(symbols.some((s) => s.kind === 'anchor' && s.name === 'install-guide')).toBe(true);
  });

  test('same-text headings with distinct explicit ids yield distinct section ids', () => {
    const symbols = extractSymbols('f1', '====== Dup\n\n[#install-guide]\n====== Dup\n');
    expect(symbols.filter((s) => s.kind === 'section').map((s) => s.name)).toEqual(['_dup', 'install-guide']);
  });

  test('a heading glued under prose is paragraph text, not a section (block-boundary rule)', () => {
    const symbols = extractSymbols('f1', 'Some prose text\n== Section Foo\n');
    expect(symbols.filter((s) => s.kind === 'section')).toHaveLength(0);
  });

  test('a heading after a closed delimited block (no blank line) is still a section', () => {
    const symbols = extractSymbols('f1', '****\nSidebar block\n****\n== Section Foo\n');
    expect(symbols).toContainEqual(expect.objectContaining({ kind: 'section', name: '_section_foo' }));
  });

  test('headings inside a verbatim block are not sections, but the one after is', () => {
    const symbols = extractSymbols('f1', '== Real\n\n----\n== Not a heading\n----\n\n== Also Real\n');
    expect(symbols.filter((s) => s.kind === 'section').map((s) => s.name)).toEqual(['_real', '_also_real']);
  });

  test('anchors and attribute definitions inside verbatim/comment blocks are not symbols', () => {
    const content = [
      '[[real-anchor]]',
      '----',
      '[[fake-anchor]]',
      ':fakeattr: x',
      '----',
      '////',
      'anchor:commentanchor[]',
      '////',
    ].join('\n');
    const named = extractSymbols('f1', content).map((s) => `${s.kind}:${s.name}`);
    expect(named).toContain('anchor:real-anchor');
    expect(named).not.toContain('anchor:fake-anchor');
    expect(named).not.toContain('attribute:fakeattr');
    expect(named).not.toContain('anchor:commentanchor');
  });
});

describe('extractAttributeDefinitions', () => {
  test('captures name→value pairs, downcased, skipping unset definitions', () => {
    const defs = extractAttributeDefinitions(':PartsDir: shared/parts\n:empty:\n:draft!:\nbody\n');
    expect(defs).toEqual([
      { name: 'partsdir', value: 'shared/parts' },
      { name: 'empty', value: '' },
    ]);
  });
});

describe('extractOwnAttributes', () => {
  test('captures `:name:` entries and inline `{set:}` assignments alike, downcased, document order', () => {
    const own = extractOwnAttributes(':Author: Ada\n{set:basedir:src/main}\n:draft!:\n');
    expect(Object.fromEntries(own)).toEqual({ author: 'Ada', basedir: 'src/main' });
  });

  test('an inline `{set:name!}` unset removes a previously set attribute', () => {
    const own = extractOwnAttributes(':x: 1\n{set:x!}\n');
    expect(own.has('x')).toBe(false);
  });
});

describe('extractSymbols inline `{set:}`', () => {
  test('an inline `{set:name:value}` defines an `attribute` symbol; `{set:name!}` does not', () => {
    const named = extractSymbols('f1', '{set:basedir:src}\n{set:gone!}\n')
      .filter((s) => s.kind === 'attribute')
      .map((s) => s.name);
    expect(named).toEqual(['basedir']);
  });

  test('a `{set:}` that is value text of a `:name: value` entry is not a phantom attribute symbol (#4)', () => {
    const named = extractSymbols('f1', ':greeting: hi {set:secret:x}\n').map((s) => `${s.kind}:${s.name}`);
    expect(named).toContain('attribute:greeting');
    expect(named).not.toContain('attribute:secret');
  });
});

// A simple relative-path include resolver for the fixtures. The extraction engine takes
// `resolveInclude` as an injected callback (path sandboxing is the CALLER's responsibility, exercised
// in the domain/web layers), so the pure engine's tests only need target → fileId resolution.
const resolveInclude = (files: Record<string, string>) => (from: string, target: string) => {
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), target));
  return files[resolved] === undefined ? null : resolved;
};

describe('buildIncludeGraph attribute substitution', () => {
  test('resolves an include whose target uses an attribute reference', () => {
    const files: Record<string, string> = {
      'main.adoc': ':partsdir: parts\n\ninclude::{partsdir}/intro.adoc[]\n',
      'parts/intro.adoc': '== Intro\n',
    };
    const tree = buildIncludeGraph('main.adoc', (id) => files[id] ?? null, resolveInclude(files));
    expect(tree.nodes).toContain('parts/intro.adoc');
    expect(tree.unresolved).toHaveLength(0);
  });

  test('reports the raw (unsubstituted) target when an attribute is undefined', () => {
    const files: Record<string, string> = { 'main.adoc': 'include::{missing}/intro.adoc[]\n' };
    const tree = buildIncludeGraph('main.adoc', (id) => files[id] ?? null, resolveInclude(files));
    expect(tree.unresolved).toEqual([
      expect.objectContaining({ fromFile: 'main.adoc', target: '{missing}/intro.adoc' }),
    ]);
  });

  test('resolves an include whose target uses a nested attribute reference', () => {
    const files: Record<string, string> = {
      'main.adoc': ':root: parts\n:dir: {root}/sub\n\ninclude::{dir}/intro.adoc[]\n',
      'parts/sub/intro.adoc': '== Intro\n',
    };
    const tree = buildIncludeGraph('main.adoc', (id) => files[id] ?? null, resolveInclude(files));
    expect(tree.nodes).toContain('parts/sub/intro.adoc');
    expect(tree.unresolved).toHaveLength(0);
  });

  test('does not substitute an attribute defined after the include (document order)', () => {
    const files: Record<string, string> = {
      'main.adoc': 'include::{partsdir}/intro.adoc[]\n\n:partsdir: parts\n',
      'parts/intro.adoc': '== Intro\n',
    };
    const tree = buildIncludeGraph('main.adoc', (id) => files[id] ?? null, resolveInclude(files));
    expect(tree.nodes).not.toContain('parts/intro.adoc');
    expect(tree.unresolved.some((u) => u.target === '{partsdir}/intro.adoc')).toBe(true);
  });
});

describe('headingToId / parseIncludeLevelOffset', () => {
  test('auto-id mirrors Asciidoctor', () => {
    expect(headingToId('Getting Started!')).toBe('_getting_started');
  });

  test('honours a custom idprefix/idseparator', () => {
    expect(headingToId('Getting Started!', { idprefix: 'id_', idseparator: '-' })).toBe('id_getting-started');
    expect(headingToId('Getting Started!', { idprefix: '', idseparator: '' })).toBe('gettingstarted');
  });

  test('extractSymbols honours idprefix/idseparator, sectids, an inherited seed, and line order', () => {
    const withCustom = extractSymbols('f', ':idprefix: sect_\n:idseparator: -\n\n== My Section\n')
      .filter((s) => s.kind === 'section')
      .map((s) => s.name);
    expect(withCustom).toEqual(['sect_my-section']);
    const sectidsOff = extractSymbols('f', ':sectids!:\n\n== No Id\n\n[[keep]]\n== Explicit\n')
      .filter((s) => s.kind === 'section')
      .map((s) => s.name);
    expect(sectidsOff).toEqual(['keep']);
    // An inherited seed (from an including document) applies; the file's own entry wins over it.
    const inherited = extractSymbols('f', '== My Section\n', new Map([['idprefix', 'inh_'], ['idseparator', '-']]))
      .filter((s) => s.kind === 'section')
      .map((s) => s.name);
    expect(inherited).toEqual(['inh_my-section']);
    // Line-aware: a mid-file `:idprefix:` only affects headings BELOW it, not the ones above.
    const lineAware = extractSymbols('f', '== Before\n\n:idprefix: late_\n\n== After\n')
      .filter((s) => s.kind === 'section')
      .map((s) => s.name);
    expect(lineAware).toEqual(['_before', 'late_after']);
  });

  test('parses include leveloffset', () => {
    expect(parseIncludeLevelOffset('leveloffset=+2')).toBe(2);
    expect(parseIncludeLevelOffset('leveloffset=-1')).toBe(-1);
    expect(parseIncludeLevelOffset('')).toBe(0);
  });
});

describe('resolveReference', () => {
  const symbols = extractSymbols('f1', '[[intro]]\n:ver: 1\n');
  test('resolves a known xref / attributeRef', () => {
    expect(resolveReference({ kind: 'xref', target: 'intro', fileId: 'f1', range: { from: 0, to: 0 } }, symbols)).not.toBe('unresolved');
    expect(resolveReference({ kind: 'attributeRef', target: 'ver', fileId: 'f1', range: { from: 0, to: 0 } }, symbols)).not.toBe('unresolved');
  });
  test('reports unknown targets as unresolved', () => {
    expect(resolveReference({ kind: 'xref', target: 'missing', fileId: 'f1', range: { from: 0, to: 0 } }, symbols)).toBe('unresolved');
  });

  test('resolves an attributeRef case-insensitively (AsciiDoc attribute names are case-insensitive)', () => {
    const caseSymbols = extractSymbols('f1', ':Foo: bar\n');
    expect(resolveReference({ kind: 'attributeRef', target: 'foo', fileId: 'f1', range: { from: 0, to: 0 } }, caseSymbols)).not.toBe('unresolved');
    expect(resolveReference({ kind: 'attributeRef', target: 'FOO', fileId: 'f1', range: { from: 0, to: 0 } }, caseSymbols)).not.toBe('unresolved');
  });

  test('resolves a cross-file xref by its fragment (file.adoc#frag) — review fix', () => {
    expect(resolveReference({ kind: 'xref', target: 'chap.adoc#intro', fileId: 'f1', range: { from: 0, to: 0 } }, symbols)).not.toBe('unresolved');
    expect(resolveReference({ kind: 'xref', target: '#intro', fileId: 'f1', range: { from: 0, to: 0 } }, symbols)).not.toBe('unresolved');
  });
});

describe('buildIncludeGraph', () => {
  const files: Record<string, string> = {
    main: 'include::a.adoc[]\ninclude::b.adoc[leveloffset=+1]\n',
    a: 'include::missing.adoc[]\n',
    b: 'include::a.adoc[]\n', // a already visited → no infinite loop
  };
  const read = (id: string) => files[id] ?? null;
  const resolve = (_from: string, target: string) => {
    const id = target.replace('.adoc', '');
    return id in files ? id : null;
  };

  test('builds transitive nodes/edges, cycle-guarded', () => {
    const tree = buildIncludeGraph('main', read, resolve);
    expect(tree.nodes.toSorted()).toEqual(['a', 'b', 'main']);
    expect(tree.edges).toHaveLength(3); // main→a, main→b, b→a
  });

  test('records unresolved includes', () => {
    const tree = buildIncludeGraph('main', read, resolve);
    expect(tree.unresolved).toContainEqual(expect.objectContaining({ fromFile: 'a', target: 'missing.adoc' }));
  });

  test('edges carry the include leveloffset', () => {
    const tree = buildIncludeGraph('main', read, resolve);
    const edgeToB = tree.edges.find((edge) => edge.to === 'b');
    expect(edgeToB?.leveloffset).toBe(1);
  });
});

describe('inheritedLevelOffset', () => {
  const files: Record<string, string> = {
    main: 'include::a.adoc[leveloffset=+1]\n',
    a: 'include::b.adoc[leveloffset=+1]\n',
    b: '',
  };
  const tree = buildIncludeGraph(
    'main',
    (id) => files[id] ?? null,
    (_f, t) => t.replace('.adoc', ''),
  );

  test('root has offset 0', () => {
    expect(inheritedLevelOffset(tree, 'main')).toBe(0);
  });
  test('accumulates offsets along the include path', () => {
    expect(inheritedLevelOffset(tree, 'a')).toBe(1);
    expect(inheritedLevelOffset(tree, 'b')).toBe(2);
  });
  test('unreachable file → 0', () => {
    expect(inheritedLevelOffset(tree, 'orphan')).toBe(0);
  });
});

describe('effectiveLevelOffset (continuation-join parity with the web copy)', () => {
  test('a `\\`-continued attribute value whose continuation line looks like an include is NOT walked', () => {
    // The continuation line is value TEXT of `:caption:`, not a directive — joining it (as
    // documentOrderEvents and the assembler do) keeps child.adoc unreachable instead of synthesizing
    // a phantom include/offset (#3).
    const files = {
      'main.adoc': ':caption: see \\\ninclude::child.adoc[leveloffset=+3]\n',
      'child.adoc': '== Heading\n',
    };
    expect(
      effectiveLevelOffset({
        rootFileId: 'main.adoc',
        fileId: 'child.adoc',
        readContent: read(files),
        resolveInclude: resolveInclude(files),
      }),
    ).toBe(0);
  });
});

describe('extractReferences (xref/include/image/attributeRef parity)', () => {
  test('extracts both <<>> and xref: forms, include, image, and attribute refs', () => {
    const content = [
      'See <<intro>> and <<sec,label>>.',
      'Also xref:other.adoc#part[Part].',
      'include::chapter.adoc[leveloffset=+1]',
      'image::diagram.png[Diagram]',
      'Version {version} here.',
    ].join('\n');
    const references = extractReferences('f1', content);
    const kinds = references.map((reference) => `${reference.kind}:${reference.target}`);
    expect(kinds).toContain('xref:intro');
    expect(kinds).toContain('xref:sec');
    expect(kinds).toContain('xref:other.adoc#part');
    expect(kinds).toContain('include:chapter.adoc');
    expect(kinds).toContain('image:diagram.png');
    expect(kinds).toContain('attributeRef:version');
    expect(references.every((reference) => reference.fileId === 'f1')).toBe(true);
  });

  test('an empty xref target is skipped', () => {
    expect(extractReferences('f', 'a <<>> b\n').filter((reference) => reference.kind === 'xref')).toHaveLength(0);
  });

  test('a reference range spans the matched text', () => {
    const [reference] = extractReferences('f', '<<intro>>');
    expect(reference.range).toEqual({ from: 0, to: '<<intro>>'.length });
  });

  test('references inside literal/passthrough blocks are not extracted', () => {
    const content = [
      'Real <<intro>> here.',
      '',
      '....',
      'literal <<alsonotreal>>',
      '....',
      '',
      '++++',
      'passthrough {ptattr}',
      '++++',
    ].join('\n');
    const targets = extractReferences('f', content).map((reference) => reference.target);
    expect(targets).toContain('intro');
    expect(targets).not.toContain('alsonotreal');
    expect(targets).not.toContain('ptattr');
  });

  test('references inside non-verbatim delimited blocks (example/sidebar/quote) are still extracted', () => {
    const content = '====\nSee <<inExample>>\n====\n\n****\n<<inSidebar>>\n****';
    const targets = extractReferences('f', content).map((reference) => reference.target);
    expect(targets).toContain('inExample');
    expect(targets).toContain('inSidebar');
  });
});

describe('extractSymbols (anchor forms + auto-id parity)', () => {
  test('extracts section, anchor (all three forms), and attribute definitions', () => {
    const content = [
      '== A Section',
      '[[anchor-one]]',
      '[#anchor-two]',
      'anchor:anchor-three[]',
      ':myattr: value',
    ].join('\n');
    const named = extractSymbols('f', content).map((symbol) => `${symbol.kind}:${symbol.name}`);
    expect(named).toContain('section:_a_section');
    expect(named).toContain('anchor:anchor-one');
    expect(named).toContain('anchor:anchor-two');
    expect(named).toContain('anchor:anchor-three');
    expect(named).toContain('attribute:myattr');
  });

  test('an explicit id above a heading suppresses the auto-id but keeps the anchor (both forms)', () => {
    for (const anchor of ['[#install-guide]', '[[install-guide]]']) {
      const named = extractSymbols('f', `${anchor}\n====== Install\n`).map((s) => `${s.kind}:${s.name}`);
      expect(named).toContain('section:install-guide');
      expect(named).not.toContain('section:_install');
      expect(named).toContain('anchor:install-guide');
    }
  });

  test('a bibliography anchor defines its id, with or without reference text', () => {
    const content = '[bibliography]\n== References\n\n* [[[okafor2021,1]]] C. Okafor.\n* [[[haldane2019]]] R. Haldane.\n';
    const anchors = extractSymbols('f', content).filter((symbol) => symbol.kind === 'anchor');
    expect(anchors.map((symbol) => symbol.name)).toEqual(['okafor2021', 'haldane2019']);
    expect(content.slice(anchors[0].range.from, anchors[0].range.to)).toBe('[[[okafor2021,1]]]');
  });

  test('an anchor with reference text defines its id', () => {
    const named = extractSymbols('f', 'Text [[install,Installing]] more.\n').map((s) => `${s.kind}:${s.name}`);
    expect(named).toContain('anchor:install');
  });

  test('an anchor with reference text above a heading names the section', () => {
    const named = extractSymbols('f', '[[install,Installing]]\n== Install it\n').map((s) => `${s.kind}:${s.name}`);
    expect(named).toContain('section:install');
    expect(named).not.toContain('section:_install_it');
  });

  test('a cross-reference to a bibliography entry in another file resolves', () => {
    const guide = '[bibliography]\n== References\n\n* [[[okafor2021,1]]] C. Okafor.\n';
    const chapter = 'As <<okafor2021>> shows.\n';
    const symbols = [...extractSymbols('guide', guide), ...extractSymbols('chapter', chapter)];
    const [xref] = extractReferences('chapter', chapter);
    expect(resolveReference(xref, symbols)).not.toBe('unresolved');
  });

  test('an inline `{set:}` on a prose line is still a first-class attribute symbol', () => {
    const named = extractSymbols('f', 'body {set:flag:on}\n').map((s) => `${s.kind}:${s.name}`);
    expect(named).toContain('attribute:flag');
  });
});

describe('extractOwnAttributes (set/unset/override/expansion parity)', () => {
  test('captures `:name: value` entries downcased, skipping unset definitions', () => {
    const own = extractOwnAttributes(':PartsDir: shared/parts\n:empty:\n:draft!:\nbody\n');
    expect(Object.fromEntries(own)).toEqual({ partsdir: 'shared/parts', empty: '' });
  });

  test('includes an inline `{set:name:value}` assignment as a first-class own definition', () => {
    const own = extractOwnAttributes('{set:basedir:src/main}\nbody\n');
    expect(own.get('basedir')).toBe('src/main');
  });

  test('a later definition overrides an earlier one (document order)', () => {
    const own = extractOwnAttributes(':v: one\n{set:v:two}\n');
    expect(own.get('v')).toBe('two');
  });

  test('expands a nested `{ref}` in a set value against the attributes defined so far', () => {
    const own = extractOwnAttributes(':first: Jane\n:full: {first} Doe\n');
    expect(own.get('full')).toBe('Jane Doe');
  });

  test('does NOT treat attribute entries / inline {set:} inside a verbatim block as real definitions', () => {
    const content = [':real: yes', '', '----', ':fake: nope', '{set:alsofake:nope}', '----', ''].join('\n');
    const own = extractOwnAttributes(content);
    expect(own.get('real')).toBe('yes');
    expect(own.has('fake')).toBe(false);
    expect(own.has('alsofake')).toBe(false);
  });
});

describe('parseIncludeTags', () => {
  test('returns null when no tag selector is present', () => {
    expect(parseIncludeTags('lines=1..5')).toBeNull();
    expect(parseIncludeTags('')).toBeNull();
  });

  test('splits a single-tag selector', () => {
    expect(parseIncludeTags('tag=foo')).toEqual(['foo']);
  });

  test('splits an unquoted selector on `;`, trimming and dropping empties', () => {
    expect(parseIncludeTags('tags=a;!b;**')).toEqual(['a', '!b', '**']);
    expect(parseIncludeTags('tags=a; b ;')).toEqual(['a', 'b']);
  });

  test('splits a quoted selector on `;` or `,` (comma only separates inside quotes)', () => {
    expect(parseIncludeTags('tags="a, b ,"')).toEqual(['a', 'b']);
  });

  test('accepts a quoted selector value', () => {
    expect(parseIncludeTags('tags="a;b"')).toEqual(['a', 'b']);
  });
});

describe('parseIncludeLines', () => {
  test('returns null when no line selector is present', () => {
    expect(parseIncludeLines('tags=foo')).toBeNull();
    expect(parseIncludeLines('')).toBeNull();
  });

  test('a single line becomes a [n, n] range', () => {
    expect(parseIncludeLines('lines=2')).toEqual([[2, 2]]);
  });

  test('a closed range parses both endpoints', () => {
    expect(parseIncludeLines('lines=2..4')).toEqual([[2, 4]]);
  });

  test('multiple ranges separated by `;` or `,`', () => {
    expect(parseIncludeLines('lines=1;3..4')).toEqual([
      [1, 1],
      [3, 4],
    ]);
    expect(parseIncludeLines('lines="1,3..4"')).toEqual([
      [1, 1],
      [3, 4],
    ]);
  });

  test('an open-ended range (`5..`, `5..-1`) reaches end of file (null end)', () => {
    expect(parseIncludeLines('lines=5..')).toEqual([[5, null]]);
    expect(parseIncludeLines('lines=5..-1')).toEqual([[5, null]]);
  });

  test('skips tokens with a non-numeric start and ignores blanks', () => {
    expect(parseIncludeLines('lines=x..4; ;6')).toEqual([[6, 6]]);
  });
});

describe('resolveReference (cross-file / case-insensitive parity)', () => {
  const symbols: ProjectSymbol[] = [
    { kind: 'anchor', name: 'intro', fileId: 'f', range: { from: 0, to: 1 } },
    { kind: 'section', name: '_part', fileId: 'f', range: { from: 0, to: 1 } },
    { kind: 'attribute', name: 'Version', fileId: 'f', range: { from: 0, to: 1 } },
  ];

  test('resolves a cross-file xref by its #fragment', () => {
    const reference: Reference = { kind: 'xref', target: 'other.adoc#_part', fileId: 'f', range: { from: 0, to: 1 } };
    expect(resolveReference(reference, symbols)).toMatchObject({ name: '_part' });
  });

  test('resolves an attribute reference case-insensitively', () => {
    const reference: Reference = { kind: 'attributeRef', target: 'version', fileId: 'f', range: { from: 0, to: 1 } };
    expect(resolveReference(reference, symbols)).toMatchObject({ name: 'Version' });
  });

  test('returns "unresolved" for a non-resolvable kind (include)', () => {
    const include: Reference = { kind: 'include', target: 'x.adoc', fileId: 'f', range: { from: 0, to: 1 } };
    expect(resolveReference(include, symbols)).toBe('unresolved');
  });
});

describe('buildIncludeGraph attribute substitution', () => {
  test('resolves an include whose target uses an attribute reference', () => {
    const files: Record<string, string> = {
      'main.adoc': ':partsdir: parts\n\ninclude::{partsdir}/intro.adoc[]\n',
      'parts/intro.adoc': '== Intro\n',
    };
    const tree = buildIncludeGraph('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toContain('parts/intro.adoc');
    expect(tree.unresolved).toHaveLength(0);
  });

  test('reports the raw target when the attribute is undefined', () => {
    const files: Record<string, string> = { 'main.adoc': 'include::{missing}/intro.adoc[]\n' };
    const tree = buildIncludeGraph('main.adoc', read(files), resolveInclude(files));
    expect(tree.unresolved).toEqual([expect.objectContaining({ fromFile: 'main.adoc', target: '{missing}/intro.adoc' })]);
  });

  test('an include is not resolved by an attribute defined after it (document order)', () => {
    const files = {
      'main.adoc': 'include::{dir}/x.adoc[]\n\n:dir: parts\n',
      'parts/x.adoc': '= X\n',
    };
    const tree = buildIncludeGraph('main.adoc', read(files), resolveInclude(files));
    expect(tree.unresolved.some((u) => u.target === '{dir}/x.adoc')).toBe(true);
    expect(tree.nodes).not.toContain('parts/x.adoc');
  });
});

describe('buildIncludeGraphWithInheritance (parent → child attribute scope)', () => {
  test('a child inherits parent attributes defined above its include, not below', () => {
    const files = {
      'main.adoc': ':before: B\n\ninclude::child.adoc[]\n\n:after: A\n',
      'child.adoc': '= Child\n',
    };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    const inherited = inheritedAttributes.get('child.adoc');
    expect(inherited?.get('before')).toBe('B');
    expect(inherited?.has('after')).toBe(false);
    expect(inheritedAttributes.get('main.adoc')?.size).toBe(0);
  });

  test('a `\\`-continued attribute value containing an include:: line creates NO spurious include edge', () => {
    const files = {
      'main.adoc': ':k: a \\\ninclude::child.adoc[]\nBody {k}.\n',
      'child.adoc': '= Child\n',
    };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.edges.some((edge) => edge.to === 'child.adoc')).toBe(false);
  });

  test('resolves nested attribute references in inherited values (document order)', () => {
    const files = {
      'main.adoc': ':first: Jane\n:full: {first} Doe\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(inheritedAttributes.get('child.adoc')?.get('full')).toBe('Jane Doe');
  });

  test('leaves a forward reference in an inherited value unresolved (document order)', () => {
    const files = {
      'main.adoc': ':full: {first} Doe\n:first: Jane\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(inheritedAttributes.get('child.adoc')?.get('full')).toBe('{first} Doe');
  });

  test('a child inherits the parent :imagesdir: defined above the include', () => {
    const files = {
      'main.adoc': ':imagesdir: assets\n\ninclude::child.adoc[]\n',
      'child.adoc': 'image::logo.png[]\n',
    };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(inheritedAttributes.get('child.adoc')?.get('imagesdir')).toBe('assets');
  });

  test('a recursive include (a → b → a) terminates and records first-visit inheritance', () => {
    const files = {
      'a.adoc': ':froma: 1\n\ninclude::b.adoc[]\n',
      'b.adoc': ':fromb: 2\n\ninclude::a.adoc[]\n',
    };
    const { tree, inheritedAttributes } = buildIncludeGraphWithInheritance('a.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toEqual(['a.adoc', 'b.adoc']);
    expect(inheritedAttributes.get('a.adoc')?.size).toBe(0);
    expect(inheritedAttributes.get('b.adoc')?.get('froma')).toBe('1');
  });

  test('does NOT walk an include gated off by an inactive conditional region', () => {
    const files = {
      'main.adoc': 'ifdef::pdf[]\ninclude::child.adoc[]\nendif::[]\n',
      'child.adoc': ':childattr: x\n= Child\n',
    };
    const { tree, inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).not.toContain('child.adoc');
    expect(tree.edges).toHaveLength(0);
    expect(inheritedAttributes.has('child.adoc')).toBe(false);
  });

  test('DOES walk an include gated ON by an active conditional region', () => {
    const files = {
      'main.adoc': ':pdf:\n\nifdef::pdf[]\ninclude::child.adoc[]\nendif::[]\n',
      'child.adoc': '= Child\n',
    };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toContain('child.adoc');
  });

  test('gates includes against the render-intrinsic seed so an ifdef::backend-html5[] include is walked', () => {
    const files = {
      'main.adoc': 'ifdef::backend-html5[]\ninclude::child.adoc[]\nendif::[]\n',
      'child.adoc': '= Child\n',
    };
    const seed = new Map([['backend-html5', '']]);
    const gated = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    const seeded = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files), seed);
    expect(gated.tree.nodes).not.toContain('child.adoc');
    expect(seeded.tree.nodes).toContain('child.adoc');
  });

  test.each([
    ['listing', '----'],
    ['literal', '....'],
    ['passthrough', '++++'],
    ['Markdown code', '```'],
  ])('an include:: inside a %s block reaches its file, as the preprocessor expands it', (_block, fence) => {
    const files = {
      'main.adoc': `${fence}\ninclude::child.adoc[]\n${fence}\n`,
      'child.adoc': '= Child\n',
    };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toEqual(['main.adoc', 'child.adoc']);
    expect(tree.verbatimNodes).toEqual(['child.adoc']);
    expect(tree.edges).toEqual([
      expect.objectContaining({ from: 'main.adoc', to: 'child.adoc', verbatim: true }),
    ]);
  });

  test.each([
    ['escaped', '----\n\\include::child.adoc[]\n----\n'],
    ['indented', '----\n  include::child.adoc[]\n----\n'],
    ['inside a comment block', '////\ninclude::child.adoc[]\n////\n'],
    ['in a region the render skips', '----\nifdef::nope[]\ninclude::child.adoc[]\nendif::[]\n----\n'],
  ])('an include:: that is %s stays text', (_where, main) => {
    const files = { 'main.adoc': main, 'child.adoc': '= Child\n' };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree).toEqual({ rootFileId: 'main.adoc', nodes: ['main.adoc'], verbatimNodes: [], edges: [], unresolved: [] });
  });

  test('reads no directive in source code a listing shows, as the preprocessor reads none', () => {
    const files = {
      'main.adoc': '----\ninclude::spec.rb[]\n----\n',
      'spec.rb': 'doc = <<~EOS\ninclude::child.adoc[]\ninclude::gone.adoc[]\nEOS\n',
      'child.adoc': '= Child\n',
    };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toEqual(['main.adoc', 'spec.rb']);
    expect(tree.verbatimNodes).toEqual(['spec.rb']);
    expect(tree.unresolved).toEqual([]);
  });

  test('a file shown in a listing sets nothing for the document, but what it includes is followed', () => {
    const files = {
      'main.adoc': ':dir: src\n\n----\ninclude::sample.adoc[]\n----\n\ninclude::{dir}/chapter.adoc[]\n',
      'sample.adoc': ':dir: other\n:leveloffset: 2\n////\ninclude::{dir}/part.adoc[]\n////\ninclude::gone.adoc[]\n',
      'src/part.adoc': 'Part\n',
      'src/chapter.adoc': '== Chapter\n',
    };
    const result = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(result.tree.nodes).toEqual(['main.adoc', 'src/chapter.adoc', 'sample.adoc', 'src/part.adoc']);
    expect(result.tree.verbatimNodes).toEqual(['sample.adoc', 'src/part.adoc']);
    expect(result.tree.unresolved).toEqual([
      expect.objectContaining({ fromFile: 'sample.adoc', target: 'gone.adoc', verbatim: true }),
    ]);
    expect(result.inheritedAttributes.get('src/chapter.adoc')).toEqual(new Map([['dir', 'src']]));
    expect(result.inheritedAttributes.has('sample.adoc')).toBe(false);
    const offsetOf = (fileId: string) => effectiveLevelOffset({
      rootFileId: 'main.adoc', fileId, readContent: read(files), resolveInclude: resolveInclude(files),
    });
    expect(offsetOf('src/chapter.adoc')).toBe(0);
    expect(offsetOf('sample.adoc')).toBe(0);
  });

  test('a file shown in a listing and included as text keeps the scope of its text occurrence', () => {
    const files = {
      'main.adoc': '----\ninclude::child.adoc[leveloffset=+3]\n----\n\n:name: late\n\ninclude::child.adoc[leveloffset=+1]\n',
      'child.adoc': '== Child\n\ninclude::gone.adoc[]\n',
    };
    const result = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(result.tree.nodes).toEqual(['main.adoc', 'child.adoc']);
    expect(result.tree.verbatimNodes).toEqual([]);
    expect(result.tree.unresolved).toEqual([{ fromFile: 'child.adoc', target: 'gone.adoc', range: { from: 10, to: 30 } }]);
    expect(result.inheritedAttributes.get('child.adoc')).toEqual(new Map([['name', 'late']]));
    expect(inheritedLevelOffset(result.tree, 'child.adoc')).toBe(1);
    expect(effectiveLevelOffset({
      rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files),
    })).toBe(1);
  });

  test('a file reached both ways reports each of its directives once, as the document reads it', () => {
    const files = {
      'main.adoc': '----\ninclude::child.adoc[]\n----\n\ninclude::child.adoc[]\n',
      'child.adoc': ':dir: src\n\ninclude::{dir}/part.adoc[]\n\n----\ninclude::code.rb[]\ninclude::gone.rb[]\n----\n',
      'src/part.adoc': 'Part\n',
      'code.rb': 'puts 1\n',
    };
    const { tree } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.nodes).toEqual(['main.adoc', 'child.adoc', 'src/part.adoc', 'code.rb']);
    expect(tree.verbatimNodes).toEqual(['code.rb']);
    expect(tree.edges.map(({ from, to }) => `${from} > ${to}`)).toEqual([
      'main.adoc > child.adoc', 'main.adoc > child.adoc', 'child.adoc > src/part.adoc', 'child.adoc > code.rb',
    ]);
    expect(tree.unresolved.map(({ target }) => target)).toEqual(['gone.rb']);
  });

  test('files that show each other in listings are walked once, and count against the limits', () => {
    const files = {
      'main.adoc': '----\ninclude::a.adoc[]\n----\n',
      'a.adoc': 'include::b.adoc[]\ninclude::main.adoc[]\n',
      'b.adoc': 'include::a.adoc[]\n',
      'big.adoc': 'x'.repeat(9 * 1024 * 1024),
      'large.adoc': '----\ninclude::big.adoc[]\ninclude::big.adoc[]\n----\n',
      'tagged.adoc': '----\ninclude::big.adoc[lines=2]\ninclude::big.adoc[lines=2]\n----\n',
    };
    const graphOf = (root: string) => buildIncludeGraphWithInheritance(root, read(files), resolveInclude(files));
    expect(graphOf('main.adoc').tree.nodes).toEqual(['main.adoc', 'a.adoc', 'b.adoc']);
    expect(graphOf('main.adoc').withinIncludeLimits).toBe(true);
    expect(graphOf('large.adoc').withinIncludeLimits).toBe(false);
    expect(graphOf('tagged.adoc').withinIncludeLimits).toBe(true);
  });

  test('an included part sets nothing for the lines below its listing', () => {
    const main = '----\ninclude::dirs.adoc[]\n----\n\nimage::x.png[]\n';
    const files = { 'main.adoc': main, 'dirs.adoc': ':imagesdir: img\n' };
    const [scope] = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::')], {
      includes: { fileId: 'main.adoc', readContent: read(files), resolveInclude: resolveInclude(files) },
    });
    expect(scope.has('imagesdir')).toBe(false);
  });

  test('buildIncludeGraph returns just the tree of the inheritance-aware walk', () => {
    const files = { 'main.adoc': ':x: 1\ninclude::child.adoc[]\n', 'child.adoc': '= Child\n' };
    const tree = buildIncludeGraph('main.adoc', read(files), resolveInclude(files));
    const result = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree).toEqual(result.tree);
  });
});

describe('resolveAttributeScope', () => {
  test("standalone (rootFileId=null) resolves only the file's own attributes", () => {
    const files = { 'lone.adoc': ':own: yes\n:another: 2\nbody {own}\n' };
    const scope = resolveAttributeScope({
      rootFileId: null,
      fileId: 'lone.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.origin).toBe('standalone');
    expect(scope.values.get('own')).toBe('yes');
    expect(scope.values.get('another')).toBe('2');
  });

  test('root scope (fileId === rootFileId) has origin "root" and its own attrs', () => {
    const files = { 'main.adoc': ':title: Manual\n\ninclude::child.adoc[]\n', 'child.adoc': '= Child\n' };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'main.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.origin).toBe('root');
    expect(scope.values.get('title')).toBe('Manual');
  });

  test('a child inherits the parent attributes defined above its include, plus its own', () => {
    const files = {
      'main.adoc': ':env: prod\n\ninclude::child.adoc[]\n\n:after: late\n',
      'child.adoc': '= Child\n:local: x\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.origin).toBe('inherited');
    expect(scope.values.get('env')).toBe('prod');
    expect(scope.values.has('after')).toBe(false);
    expect(scope.values.get('local')).toBe('x');
  });

  test('a `{set:}` that is value text of an attribute definition does not leak into the scope', () => {
    const files = {
      'main.adoc': ':greeting: hi {set:secret:x}\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('greeting')).toBe('hi {set:secret:x}');
    expect(scope.values.has('secret')).toBe(false);
  });

  test('first-include inheritance: a child reached via two paths keeps its FIRST-visit scope', () => {
    const files = {
      'main.adoc': ':flag: one\n\ninclude::child.adoc[]\n\n:flag: two\n\ninclude::child.adoc[]\n',
      'child.adoc': 'uses {flag}\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('flag')).toBe('one');
  });

  test('unset (:!name:) before an include removes the attribute for the child', () => {
    const files = {
      'main.adoc': ':env: prod\n:!env:\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.has('env')).toBe(false);
  });

  test('inline {set:name:value} sets, and {set:name!} unsets, in reading order', () => {
    const files = {
      'main.adoc': '{set:dyn:on}\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('dyn')).toBe('on');

    const unsetFiles = {
      'main.adoc': ':dyn: on\n{set:dyn!}\n\ninclude::child.adoc[]\n',
      'child.adoc': '= Child\n',
    };
    const unsetScope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(unsetFiles),
      resolveInclude: resolveInclude(unsetFiles),
    });
    expect(unsetScope.values.has('dyn')).toBe(false);
  });

  test(String.raw`wrapping (trailing \) joins a multi-line attribute value`, () => {
    const files = { 'lone.adoc': ':msg: first line \\\nsecond line\n' };
    const scope = resolveAttributeScope({
      rootFileId: null,
      fileId: 'lone.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('msg')).toBe('first line second line');
  });

  test('a soft-set (value@) does not override an attribute already in scope; a later hard set does', () => {
    const files = { 'lone.adoc': ':theme: dark\n:theme: light@\n:other: a@\n' };
    const scope = resolveAttributeScope({
      rootFileId: null,
      fileId: 'lone.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('theme')).toBe('dark');
    expect(scope.values.get('other')).toBe('a');
  });

  test('a later in-document definition is NOT applied over a soft default for the same name', () => {
    const files = { 'lone.adoc': ':v: locked\n:v: open@\n' };
    const scope = resolveAttributeScope({
      rootFileId: null,
      fileId: 'lone.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('v')).toBe('locked');
  });

  test('a recursive include (a -> b -> a) terminates safely', () => {
    const files = {
      'a.adoc': ':x: 1\n\ninclude::b.adoc[]\n',
      'b.adoc': ':y: 2\n\ninclude::a.adoc[]\n',
    };
    const scope = resolveAttributeScope({
      rootFileId: 'a.adoc',
      fileId: 'b.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.get('x')).toBe('1');
  });

  test('a file unreachable from the root inherits nothing but keeps its own attributes', () => {
    const files = { 'main.adoc': '= Main\n', 'orphan.adoc': ':o: 1\n' };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'orphan.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.origin).toBe('inherited');
    expect(scope.values.get('o')).toBe('1');
    expect(scope.values.size).toBe(1);
  });
});

describe('effectiveLevelOffset (attribute-form :leveloffset: + include offsets, include-scoped)', () => {
  test('standalone (rootFileId=null) is 0 — the file has no inherited offset', () => {
    const files = { 'lone.adoc': ':leveloffset: +1\n\n== A\n' };
    expect(
      effectiveLevelOffset({ rootFileId: null, fileId: 'lone.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('the root file itself has 0 inherited offset', () => {
    const files = { 'main.adoc': ':leveloffset: +2\n\ninclude::child.adoc[]\n', 'child.adoc': '== C\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'main.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('a :leveloffset: inside a region the render skips moves nothing', () => {
    const files = { 'main.adoc': 'ifdef::backend-pdf[]\n:leveloffset: +1\nendif::[]\ninclude::child.adoc[]\n', 'child.adoc': '== C\n' };
    expect(
      effectiveLevelOffset({
        rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files),
        seedAttributes: new Map([['backend-html5', '']]),
      }),
    ).toBe(0);
  });

  test('a child included with leveloffset=+1 inherits offset +1', () => {
    const files = { 'main.adoc': 'include::child.adoc[leveloffset=+1]\n', 'child.adoc': '= Child Title\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });

  test('a parent attribute-form :leveloffset: above the include is inherited by the child', () => {
    const files = { 'main.adoc': ':leveloffset: +2\n\ninclude::child.adoc[]\n', 'child.adoc': '== Heading\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(2);
  });

  test('attribute-form and include-option offsets compose at the include point', () => {
    const files = { 'main.adoc': ':leveloffset: +1\n\ninclude::child.adoc[leveloffset=+2]\n', 'child.adoc': '== Heading\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(3);
  });

  test('a parent attribute-form :leveloffset: AFTER the include does not reach the child', () => {
    const files = { 'main.adoc': 'include::child.adoc[]\n\n:leveloffset: +5\n', 'child.adoc': '== Heading\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('attribute-form :leveloffset: inside one child persists into a sibling (AsciiDoc semantics)', () => {
    // Asciidoctor semantics: `:leveloffset: +1` SET INSIDE an included file (attribute form) persists
    // after the include ends — only the `leveloffset=` OPTION on the include directive is scoped.
    const files = {
      'main.adoc': 'include::first.adoc[]\n\ninclude::second.adoc[]\n',
      'first.adoc': ':leveloffset: +1\n\n== In First\n',
      'second.adoc': '== In Second\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'second.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });

  test('first-include-point wins for a child reached via two paths', () => {
    const files = {
      'main.adoc': 'include::child.adoc[leveloffset=+1]\n\ninclude::child.adoc[leveloffset=+3]\n',
      'child.adoc': '== Heading\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });

  test('a recursive include (a -> b -> a) terminates safely', () => {
    const files = {
      'a.adoc': 'include::b.adoc[leveloffset=+1]\n',
      'b.adoc': 'include::a.adoc[leveloffset=+1]\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'a.adoc', fileId: 'b.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });

  test('a file unreachable from the root has 0 inherited offset', () => {
    const files = { 'main.adoc': '= Main\n', 'orphan.adoc': ':leveloffset: +4\n\n== O\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'orphan.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('an include inside an INACTIVE conditional branch is not walked (no inherited offset)', () => {
    const files = {
      'main.adoc': 'ifdef::draft[]\ninclude::child.adoc[leveloffset=+2]\nendif::[]\n',
      'child.adoc': '== Heading\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('an include inside an ACTIVE conditional branch is walked normally', () => {
    const files = {
      'main.adoc': ':draft:\n\nifdef::draft[]\ninclude::child.adoc[leveloffset=+2]\nendif::[]\n',
      'child.adoc': '== Heading\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(2);
  });

  test('seedAttributes make an intrinsic-guarded include active (matches the seeded preview)', () => {
    const files = {
      'main.adoc': 'ifdef::backend-html5[]\ninclude::child.adoc[leveloffset=+1]\nendif::[]\n',
      'child.adoc': '== Heading\n',
    };
    expect(
      effectiveLevelOffset({
        rootFileId: 'main.adoc',
        fileId: 'child.adoc',
        readContent: read(files),
        resolveInclude: resolveInclude(files),
        seedAttributes: new Map([['backend-html5', '']]),
      }),
    ).toBe(1);
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('a persisting :leveloffset: from a file included via TWO sibling paths accumulates per occurrence', () => {
    // Ground truth (real Asciidoctor): main→a→shared AND main→b→shared, where shared sets a persisting
    // attribute-form `:leveloffset: +1`. Asciidoctor EXPANDS each include occurrence, so the shift is
    // applied twice (once per path) — it does NOT dedup a diamond. A later sibling therefore inherits
    // +2, not +1. The offset walk mirrors the assembler's per-occurrence expansion (path-stack guard,
    // not a permanent visited set), so it agrees with the render.
    const files = {
      'main.adoc': 'include::a.adoc[]\ninclude::b.adoc[]\ninclude::tail.adoc[]\n',
      'a.adoc': 'include::shared.adoc[]\n',
      'b.adoc': 'include::shared.adoc[]\n',
      'shared.adoc': ':leveloffset: +1\n',
      'tail.adoc': '== Tail\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'tail.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(2);
  });

  test('a long run of NOT-FOUND includes does not deplete the budget and gate off a later valid include', () => {
    // Parity with the assembler, which charges its expansion budget only for a resolved+found include
    // (cycle/depth/not-found rejections precede `expansions += 1`). Here MANY includes RESOLVE to an id
    // but have no content (not-found); they must NOT consume the budget, or the trailing valid chapter
    // would be gated off (offset 0) while the preview still expands it — an R2 break. `ghostN` resolve
    // but read null; `chapter.adoc` is the real target at `leveloffset=+2`.
    const ghosts = Array.from({ length: 10_001 }, (_unused, index) => `include::ghost${index}.adoc[]`).join('\n');
    const files: Record<string, string> = {
      'main.adoc': `${ghosts}\ninclude::chapter.adoc[leveloffset=+2]\n`,
      'chapter.adoc': '== Chapter\n',
    };
    // Every target resolves to its own id; only chapter.adoc has content (ghosts are not-found).
    const readNullable = (id: string): string | null => files[id] ?? null;
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'chapter.adoc', readContent: readNullable, resolveInclude: resolveToSelfId }),
    ).toBe(2);
  });

  test('a doubling include fan-out terminates within the expansion budget (no hang)', () => {
    // Each level includes the next level TWICE, so without a global budget the walk is 2^depth — an
    // attacker-authored graph that would pin the worker. The expansion budget (mirroring the assembler's
    // `maxExpansions`) bounds total work, so the walk returns a finite value promptly instead of hanging.
    const files: Record<string, string> = { 'leaf.adoc': '== Leaf\n' };
    for (let level = 0; level < 40; level += 1) {
      const next = level === 39 ? 'leaf.adoc' : `l${level + 1}.adoc`;
      files[`l${level}.adoc`] = `include::${next}[]\ninclude::${next}[]\n`;
    }
    const result = effectiveLevelOffset({ rootFileId: 'l0.adoc', fileId: 'leaf.adoc', readContent: read(files), resolveInclude: resolveInclude(files) });
    expect(Number.isFinite(result)).toBe(true);
  });
});

describe('leveloffset is engine-reserved (never leaks into an attribute map)', () => {
  // `:leveloffset:` is position-dependent and cumulative — the raw last-written string held in an
  // attribute map is meaningless as a resolved offset. It must be resolved ONLY through
  // `effectiveLevelOffset`, so the shared engine strips it from every accumulated attribute map.
  test("resolveAttributeScope().values omits a file's own :leveloffset:", () => {
    const files = { 'main.adoc': ':leveloffset: +1\n\ninclude::child.adoc[]\n', 'child.adoc': '== A\n:leveloffset: +10\n' };
    const scope = resolveAttributeScope({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
    });
    expect(scope.values.has('leveloffset')).toBe(false);
  });

  test('buildIncludeGraphWithInheritance().inheritedAttributes omits leveloffset', () => {
    const files = { 'main.adoc': ':leveloffset: +1\n\ninclude::child.adoc[]\n', 'child.adoc': '== A\n' };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(inheritedAttributes.get('child.adoc')?.has('leveloffset')).toBe(false);
  });

  test('extractOwnAttributes omits leveloffset', () => {
    expect(extractOwnAttributes(':leveloffset: +3\n:author: X\n').has('leveloffset')).toBe(false);
    expect(extractOwnAttributes(':leveloffset: +3\n:author: X\n').get('author')).toBe('X');
  });

  // leveloffset is stripped from the VALUE maps consumers read, but it is still a real Asciidoctor
  // document attribute for CONDITIONAL gating: `ifdef::leveloffset[]` is active when it is set. Ground
  // truth (real Asciidoctor S4): with `:leveloffset: +1` set, an `ifdef::leveloffset[]`-guarded
  // `include::child[leveloffset=+2]` IS expanded, so the child inherits 1 + 2 = 3.
  test('ifdef::leveloffset[] gating sees leveloffset when it is set (matches Asciidoctor)', () => {
    const files = {
      'main.adoc': ':leveloffset: +1\n\nifdef::leveloffset[]\ninclude::child.adoc[leveloffset=+2]\nendif::[]\n',
      'child.adoc': '== H\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(3);
  });

  test('ifndef::leveloffset[] gates an include OFF when leveloffset is set', () => {
    const files = {
      'main.adoc': ':leveloffset: +1\n\nifndef::leveloffset[]\ninclude::child.adoc[leveloffset=+2]\nendif::[]\n',
      'child.adoc': '== H\n',
    };
    // leveloffset IS set, so ifndef is inactive → the include is gated off → child unreachable → 0.
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  // The core invariant: the offset AUTHORITY (effectiveLevelOffset) is the include-point value, even
  // when the child's own trailing entry would poison a naive attribute-map read. This is the exact
  // repro (parent :leveloffset: +1 above the include; child ends with :leveloffset: +10).
  test('effectiveLevelOffset is the include-point offset, not the file end-state', () => {
    const files = {
      'main.adoc': ':leveloffset: +1\n\ninclude::child.adoc[]\n',
      'child.adoc': '== A\n\n== B\n\n:leveloffset: +10\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });

  // R1: relatives accumulate (would be `+1` last-wins if routed through an attribute map).
  test('R1 — two successive :leveloffset: +1 entries accumulate to +2 (persisted into a sibling)', () => {
    const files = {
      'main.adoc': 'include::a.adoc[]\n\ninclude::b.adoc[]\n',
      'a.adoc': ':leveloffset: +1\n:leveloffset: +1\n',
      'b.adoc': '== B\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'b.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(2);
  });

  test('a pathologically deep include chain terminates (depth-capped, no stack overflow)', () => {
    // A long linear chain of DISTINCT files (the cycle guard does not bound recursion depth). The walk
    // must stop at the same nesting the include assembler caps at (64), so a file deeper than the cap is
    // treated as not expanded (offset 0) and the recursion cannot overflow the stack.
    const files: Record<string, string> = { 'c0.adoc': 'include::c1.adoc[leveloffset=+1]\n' };
    for (let index = 1; index < 200; index += 1) {
      files[`c${index}.adoc`] = `include::c${index + 1}.adoc[leveloffset=+1]\n`;
    }
    files['c200.adoc'] = '== Deep\n';
    // Reachable within the cap: c40 is at depth 40 → offset 40.
    expect(
      effectiveLevelOffset({ rootFileId: 'c0.adoc', fileId: 'c40.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(40);
    // Beyond the cap: c200 is never expanded → offset 0, and the call returns without throwing.
    expect(() =>
      effectiveLevelOffset({ rootFileId: 'c0.adoc', fileId: 'c200.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).not.toThrow();
    expect(
      effectiveLevelOffset({ rootFileId: 'c0.adoc', fileId: 'c200.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  test('R1 — :leveloffset: +1 then -1 nets to 0', () => {
    const files = {
      'main.adoc': 'include::a.adoc[]\n\ninclude::b.adoc[]\n',
      'a.adoc': ':leveloffset: +1\n:leveloffset: -1\n',
      'b.adoc': '== B\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'b.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(0);
  });

  // `:leveloffset:` may also be an EXACT (absolute) value, not just a relative `+N`/`-N`.
  test('an absolute :leveloffset: N above the include is inherited as N (not added to the base)', () => {
    const files = { 'main.adoc': ':leveloffset: +1\n\n:leveloffset: 3\n\ninclude::child.adoc[]\n', 'child.adoc': '== A\n' };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(3);
  });

  test('an absolute :leveloffset: overrides a preceding relative inside the same file (persisted)', () => {
    const files = {
      'main.adoc': 'include::a.adoc[]\n\ninclude::b.adoc[]\n',
      'a.adoc': ':leveloffset: +2\n:leveloffset: 1\n',
      'b.adoc': '== B\n',
    };
    expect(
      effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'b.adoc', readContent: read(files), resolveInclude: resolveInclude(files) }),
    ).toBe(1);
  });
});

describe('inheritedLevelOffset with a file included more than once', () => {
  test('the first include edge in document order decides the inherited offset', () => {
    const files: Record<string, string> = {
      main: 'include::shared.adoc[leveloffset=+1]\ninclude::shared.adoc[leveloffset=+3]\n',
      shared: '',
    };
    const tree = buildIncludeGraph('main', (id) => files[id] ?? null, (_from, target) => target.replace('.adoc', ''));
    expect(inheritedLevelOffset(tree, 'shared')).toBe(1);
  });
});

describe('effectiveLevelOffset over an unresolvable include', () => {
  test('an include whose target does not resolve contributes no offset to later content', () => {
    const files = {
      'main.adoc': 'include::missing.adoc[leveloffset=+4]\n\ninclude::child.adoc[]\n',
      'child.adoc': '== Child\n',
    };
    expect(
      effectiveLevelOffset({
        rootFileId: 'main.adoc',
        fileId: 'child.adoc',
        readContent: read(files),
        resolveInclude: resolveInclude(files),
      }),
    ).toBe(0);
  });
});

describe('extractReferences over verbatim and empty targets', () => {
  test.each([String.raw`\image::a.png[]`, String.raw`An \image:a.png[] macro`, String.raw`Write \<<intro>> here`, String.raw`Write \xref:a.adoc#intro[] here`])(
    'an escaped macro is text: %s',
    (content) => {
      expect(extractReferences('f', content)).toEqual([]);
    },
  );

  test('an include directive inside a listing block is a reference, with the attributes in its target', () => {
    const content = '----\ninclude::{dir}/part.adoc[]\nputs "{name} <<id>>"\n----\n';
    const references = extractReferences('f1', content);
    expect(references.map(({ kind, target }) => [kind, target])).toEqual([['include', '{dir}/part.adoc'], ['attributeRef', 'dir']]);
  });

  test.each([
    ['escaped', '----\n\\include::part.adoc[]\n----\n'],
    ['indented', '----\n  include::part.adoc[]\n----\n'],
    ['inside a comment block', '////\ninclude::part.adoc[]\n////\n'],
  ])('an include directive in a sample that is %s is no reference', (_where, content) => {
    expect(extractReferences('f1', content)).toEqual([]);
  });

  // Asciidoctor applies no attribute substitution to an inline formula or a passthrough, so a brace
  // group there is formula or literal text, never a reference to an attribute.
  test.each([
    ['an inline stem formula', 'The mean stem:[\\bar{t}] grows.\n'],
    ['an inline latexmath formula', 'The mean latexmath:[\\bar{t}] grows.\n'],
    ['an inline asciimath formula', 'The mean asciimath:[bar{t}] grows.\n'],
    ['a literal monospace passthrough', 'Write `+{date}+` in the template.\n'],
    ['a constrained passthrough', 'Write +{date}+ in the template.\n'],
    ['an unconstrained passthrough', 'Write ++{date}++ in the template.\n'],
    ['a triple-plus passthrough', 'Write +++{date}+++ in the template.\n'],
    ['a pass macro', 'Write pass:[{date}] in the template.\n'],
    ['an escaped reference', 'Write \\{date} in the template.\n'],
  ])('a brace group in %s is not an attribute reference', (_label, content) => {
    expect(extractReferences('f1', content).filter((reference) => reference.kind === 'attributeRef')).toEqual([]);
  });

  // Asciidoctor closes a `++` or `+++` passthrough at the first matching mark, even one followed by
  // another `+`, and the `+` left over opens a constrained passthrough: `x ++a+++b {v}+ y` renders
  // `x ab {v} y`.
  test.each([
    ['a double-plus passthrough', 'x ++a+++b {date}+ y\n'],
    ['a triple-plus passthrough', 'x +++a++++b {date}+ y\n'],
  ])('the plus left over after %s opens another passthrough', (_label, content) => {
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef')).toEqual([]);
  });

  // Asciidoctor closes an empty `pass:[]` at once; an inline formula needs at least one character.
  test('an empty pass macro hides nothing after it', () => {
    const references = extractReferences('f1', 'pass:[] Use {product} and <<install>>, then link:x[y].\n');
    expect(references.filter((r) => r.kind !== 'include').map((r) => r.target)).toEqual(['install', 'product']);
  });

  // Asciidoctor substitutes each list item, title, heading and table cell on its own, so a plus mark
  // in one never pairs with a plus mark in the next.
  test.each([
    ['list items', '* Build with g++\n* Set {cc} and run g++\n'],
    ['a block title and its paragraph', '.Using g++\nSet {cc} and run g++\n'],
    ['a heading and its paragraph', '== Using g++\nSet {cc} and run g++\n'],
    ['table cells', '|===\n|g++ |{cc} and g++\n|===\n'],
    ['the cells of a table with a longer fence', '|====\n|g++ |{cc} and g++\n|====\n'],
    ['the cells of a table that holds a shorter fence', '|====\n|===\n|g++ |{cc} and g++\n|====\n'],
    ['the cells of a table fenced with exclamation marks', '!===\n|g++ |{cc} and g++\n!===\n'],
  ])('a plus pair split across %s is no passthrough', (_label, content) => {
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef').map((r) => r.target)).toEqual(['cc']);
  });

  test.each([
    ['a double-dollar passthrough', 'Type ' + '$$' + '{date}' + '$$' + ' literally.\n'],
    ['a pass macro with subs that leave out attributes', 'Type pass:q[{date} *now*] literally.\n'],
    ['a formula with subs that leave out attributes', 'Type stem:q[{date}] literally.\n'],
  ])('a brace group in %s is not an attribute reference', (_label, content) => {
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef')).toEqual([]);
  });

  test.each([
    ['a pass macro', 'Type pass:a[{date}] here.\n'],
    ['a pass macro with several subs', 'Type pass:c,attributes[{date}] here.\n'],
    ['a formula', 'Type stem:a[{date}] here.\n'],
  ])('a brace group in %s whose subs include attributes is a reference', (_label, content) => {
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef').map((r) => r.target)).toEqual(['date']);
  });

  // Inside a paragraph, a line shaped like a list item, title, heading or attribute line is paragraph
  // text, as in Asciidoctor, so a passthrough reaches across it.
  test.each([
    ['a list-item line', 'Para g++ text\n* Set {cc} and g++\n'],
    ['a title line', 'Para g++ text\n.Set {cc} and g++\n'],
    ['a heading line', 'Para g++ text\n== Set {cc} and g++\n'],
    ['an attribute-shaped line', 'The stem:[\\bar{t} +\n[x] b] holds.\n'],
  ])('a passthrough in a paragraph reaches across %s', (_label, content) => {
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef')).toEqual([]);
  });

  test('a passthrough reaches across a pipe below a table that holds another', () => {
    const content = '|====\na|\n!===\n!a\n!===\n|====\n\nType `+{a|b}+` or stem:[x|{t}] here.\n';
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef')).toEqual([]);
  });

  test.each(['|===', '|====', '!==='])('an escaped pipe starts no cell in a table fenced with %s', (fence) => {
    const content = `${fence}\n|stem:[P(a\\|{t})] |{v}\n${fence}\n`;
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef').map((r) => r.target)).toEqual(['v']);
  });

  test('a table fence shown inside a listing does not split later passthroughs at each pipe', () => {
    const content = '----\n|===\n----\n\nType `+{a|b}+` or stem:[x|{t}] here.\n';
    expect(extractReferences('f1', content).filter((r) => r.kind === 'attributeRef')).toEqual([]);
  });

  test('a plus inside a listing does not pair with a plus after it', () => {
    const references = extractReferences('f1', '----\ni++;\n----\nSee <<setup>> in C++.\n');
    expect(references.filter((r) => r.kind === 'xref').map((r) => r.target)).toEqual(['setup']);
  });

  test('a plus in one attribute entry does not pair with a plus in the next', () => {
    const references = extractReferences('f1', ':cpp: C++\n:tool: {cpp} kit\n:std: C++20\n');
    expect(references.filter((r) => r.kind === 'attributeRef').map((r) => r.target)).toEqual(['cpp']);
  });

  test('a plus in an attribute entry does not hide an anchor after it', () => {
    const symbols = extractSymbols('f1', ':cpp: C++\n[[setup]]Setup in C++ terms.\n');
    expect(symbols.filter((s) => s.kind === 'anchor').map((s) => s.name)).toEqual(['setup']);
  });

  test('a reference beside a passthrough or formula is still a reference', () => {
    const content = 'The {product} mean stem:[\\bar{t}] and `+{date}+` for {daemon}.\n';
    const targets = extractReferences('f1', content).filter((r) => r.kind === 'attributeRef').map((r) => r.target);
    expect(targets).toEqual(['product', 'daemon']);
  });

  test.each([
    ['a formula containing brackets', String.raw`The range stem:[\bar{x} \in [0,1]] holds.` + '\n'],
    ['a formula spanning two lines', 'The mean stem:[\\bar{x} +\n\\bar{y}] holds.\n'],
    ['a triple-plus passthrough containing a plus', 'Write +++a+{date}+++ here.\n'],
    ['a double-plus passthrough containing a plus', 'Write ++a+{date}++ here.\n'],
    ['a constrained passthrough spanning two lines', 'Write +{date}\nand {time}+ here.\n'],
    // Asciidoctor renders this sentence with both `++` removed and the text between them literal.
    ['a double-plus pair glued to words', 'Needs a C++ compiler and {cpp} for C++ builds.\n'],
  ])('a brace group in %s is not an attribute reference', (_label, content) => {
    expect(extractReferences('f1', content).filter((reference) => reference.kind === 'attributeRef')).toEqual([]);
  });

  test('a formula ends at its first unescaped closing bracket, as in Asciidoctor', () => {
    const targets = extractReferences('f1', String.raw`stem:[a \] b] then {after}.` + '\n').map((r) => r.target);
    expect(targets).toEqual(['after']);
  });

  test('a passthrough does not reach across a blank line', () => {
    const targets = extractReferences('f1', 'A +{one}\n\n{two}+ b.\n').map((r) => r.target);
    expect(targets).toEqual(['one', 'two']);
  });

  test('scanning many unclosed openers stays fast', () => {
    const content = 'stem:['.repeat(20_000) + '+++'.repeat(20_000) + ' +x'.repeat(20_000) + '{tail}\n';
    const started = performance.now();
    const targets = extractReferences('f1', content).map((r) => r.target);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(targets).toEqual(['tail']); // no opener closes, so the trailing reference stands
  });

  test('a plus pair whose closing plus follows a space is not a passthrough', () => {
    const targets = extractReferences('f1', 'Sum +{a} + b.\n').map((r) => r.target);
    expect(targets).toEqual(['a']);
  });

  test('a pass macro with substitutions still substitutes attributes', () => {
    const targets = extractReferences('f1', 'Write pass:a[{date}] here.\n').map((r) => r.target);
    expect(targets).toEqual(['date']);
  });

  test('an xref whose target is only whitespace yields no reference', () => {
    expect(extractReferences('f1', 'See <<   >> here.\n')).toEqual([]);
  });
});

describe('extractSymbols with an inherited sectids seed', () => {
  test('a seeded sectids value is kept, so headings still get auto-generated ids', () => {
    const symbols = extractSymbols('f1', '== Intro\n', new Map([['sectids', '']]));
    expect(symbols).toEqual([expect.objectContaining({ kind: 'section', name: '_intro' })]);
  });
});

describe('resolveReference for an unknown attribute', () => {
  test('an attributeRef with no matching attribute symbol is unresolved', () => {
    const reference: Reference = { kind: 'attributeRef', target: 'missing', fileId: 'f1', range: { from: 0, to: 9 } };
    const symbols: ProjectSymbol[] = [{ kind: 'anchor', name: 'missing', fileId: 'f1', range: { from: 0, to: 1 } }];
    expect(resolveReference(reference, symbols)).toBe('unresolved');
  });
});

describe('parseIncludeLines with a non-numeric single token', () => {
  test('a token that is not a number and not a range is skipped', () => {
    expect(parseIncludeLines('lines=abc;6')).toEqual([[6, 6]]);
  });
});

describe('anchor ids beyond ASCII letters', () => {
  test.each([
    ['a block anchor', '[[Übersicht]]\n== Übersicht\n', 'Übersicht'],
    ['an inline anchor', 'See [[_intro]]here.\n', '_intro'],
    ['an id attribute', '[#Überblick]\n== Überblick\n', 'Überblick'],
    ['an anchor macro', 'anchor:größe[] Größe.\n', 'größe'],
  ])('%s may start with any letter or an underscore, as in Asciidoctor', (_label, content, id) => {
    expect(extractSymbols('f1', content).filter((s) => s.kind === 'anchor').map((s) => s.name)).toEqual([id]);
  });
});

test('an anchor whose reference text holds brackets is defined, as in Asciidoctor', () => {
  const symbols = extractSymbols('f1', '[[fig,Figure [1]]] A chart.\n\n[[tbl,Table [2]]]\n== Results\n');
  expect(symbols.filter((s) => s.kind === 'anchor' || s.kind === 'section').map((s) => s.name)).toEqual(expect.arrayContaining(['fig', 'tbl']));
});

test('a block id whose reference text ends in a bracket names the heading below it, as in Asciidoctor', () => {
  const symbols = extractSymbols('f1', '[[fig,Figure [1]]]\n== Results\n');
  expect(symbols.filter((s) => s.kind === 'section').map((s) => s.name)).toEqual(['fig']);
});

test('scanning many unclosed anchors with reference text stays fast', () => {
  const content = '[[a,x ['.repeat(20_000) + '[[tail]]\n';
  const started = performance.now();
  const names = extractSymbols('f1', content).filter((s) => s.kind === 'anchor').map((s) => s.name);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(names).toEqual(['tail']);
});

describe('markup a pass macro substitutes', () => {
  test.each([
    ['pass:n[<<old>>]', ['old']],
    ['pass:c,m[<<old>>]', ['old']],
    // Asciidoctor matches the angle brackets escaped, which the macros sub alone does not do.
    ['pass:m[<<old>>]', []],
    [String.raw`pass:m[xref:old[t\]]`, ['old']],
    [String.raw`pass:macros[image:a.png[\]]`, ['a.png']],
    [String.raw`pass:a[xref:old[t\] {date}]`, ['date']],
    ['pass:m[{date}]', []],
    [String.raw`pass:q[xref:old[t\]]`, []],
  ])('%s', (macro, expected) => {
    expect(targets(`See ${macro} here.\n`)).toEqual(expected);
  });
});

describe('block attributes directly under a paragraph', () => {
  test('end it, so a plus in it pairs with none below', () => {
    const content = 'The tool is written in C++.\n[[build]]\n== Build the C++ code\n\nSee <<build>>.\n';
    expect(extractSymbols('f1', content).map(({ kind, name }) => `${kind} ${name}`)).toEqual(['section build', 'anchor build']);
  });

  test('let a two-line title follow', () => {
    expect(targets('Text.\n[[x]]\nTitle\n-----\n\nSee <<x>>.\n')).toEqual(['x']);
  });

  test('are text in a list item, and so is a bracketed line that names none', () => {
    expect(extractSymbols('f1', '* item\n[[x]]\n== Title\n').filter((symbol) => symbol.kind === 'section')).toEqual([]);
    expect(extractSymbols('f1', 'Text\n[-x]\n== Title\n').filter((symbol) => symbol.kind === 'section')).toEqual([]);
  });
});

test('a reference after a quote that holds a listing is found', () => {
  expect(targets('____\n----\ncode\n----\n____\n\nSee <<x>>.\n')).toEqual(['x']);
});

/** The ids of the sections in `content`, in order. */
const sections = (content: string): string[] =>
  extractSymbols('f1', content).filter(({ kind }) => kind === 'section').map(({ name }) => name);

describe('the ids of Markdown and two-line titles', () => {
  test.each([
    ['## Md\n\ntext\n\nTwo words\n---------\n\n== Real\n', ['_md', '_two_words', '_real']],
    ['[[x]]\nThree\n-----\n', ['x']],
    ['para\nTwo\n---\n', []],
    ['* i\n\nTwo\n---\n', ['_two']],
    ['* i\n\n* two\n-----\n', []],
    ['====\nTwo\n---\n\n## In\n====\n', []],
    ['Two\n---\n\n----\n## code\n----\n\n## After\n', ['_two', '_after']],
  ])('%j', (content, expected) => {
    expect(sections(content)).toEqual(expected);
  });

  test('span the title line alone', () => {
    expect(extractSymbols('f1', 'P\n\nTwo\n---\n')[0].range).toEqual({ from: 3, to: 6 });
  });
});

test.each([
  ['A text line\n----\n== c\n----\n== H\n', ['_h']],
  ['* item\n====\n\n== in\n\n====\n', []],
  ['```ruby\n## k\n```\n## M\n', ['_m']],
  ['x:: y\n[.r]\n## M\n', ['_m']],
])('the sections around fences and terms of %j', (content, expected) => {
  expect(sections(content)).toEqual(expected);
});

// Asciidoctor closes a table only on the line that opened it.
test.each(['|===', '|====', '|========', ',===', ',====', ':===', ':====', '!===', '!===='])('the sections around a table fenced with %s', (fence) => {
  expect(sections(`== A\n\n${fence}\n|a |b\n\n== in\n${fence}\n== B\n`)).toEqual(['_a', '_b']);
  expect(sections(`${fence}\n|a\n\n${fence}=\n\n== in\n${fence}\n== B\n`)).toEqual(['_b']);
  // The table ends the paragraph above it.
  expect(sections(`text\n${fence}\n|a\n${fence}\nTwo\n---\n`)).toEqual(['_two']);
});

test('a plus in an item pairs with none in the block attached to it', () => {
  expect(targets('* Use C++ and {wa} or <<wb>>\n+\nThen C++ again.\n')).toEqual(['wb', 'wa']);
});

test.each([
  ['. num\nimage::a.png[]\n## M\n', []],
  ['x:: y\n.Title\n== H\n', []],
  ['* item\n+\n[.r]\n## M\n', []],
  ['* item\n+\n\nThree\n-----\n', []],
  ['* item\n+\n|===\n|a\n|===\nThree\n-----\n', []],
  ['x::\n\n== H\n', []],
  ['* item\n[discrete]\n== D\n=== Hh\n', ['_d']],
  ['x:: y\n* item\n[[id]]\n## M\n', ['id']],
  ['x:: y\n[.r]\n\n## M\n', ['_m']],
  ['* item\n\n  more\n== H\n\n== I\n', ['_i']],
  ['* item\n\nifdef::x[]\nendif::[]\n== H\n', ['_h']],
  ['* item\n+\n\n\n== H\n', ['_h']],
  ['* item\n----\ncode\n----\n== H\n', ['_h']],
])('no section stands in a list item, in %j', (content, expected) => {
  expect(sections(content)).toEqual(expected);
});

test.each([
  ['x::\n// c\n\n== H\n', ['_h']],
  ['x::\n\n// c\n== H\n', []],
  ['x:: y\n[.r]\n+\n\n== H\n', ['_h']],
  ['x:: y\n+\n+\n\n== H\n', ['_h']],
  ['* y\n+\n.T\n+\n\n== H\n', []],
  ['* item\n[discrete]\n[[id]]\n== D\n', ['id']],
  ['* item\n[discrete]\nimage::a.png[]\n== D\n', []],
  ['* item\n\n== Using std:: things\n', []],
])('the titles outside the items of a list, in %j', (content, expected) => {
  expect(sections(content)).toEqual(expected);
});

test.each([
  ['= Doc\n:ns: std::\n\n== Section\n', ['_doc', '_section']],
  ['[source,cpp]\nusing std::\n\n== Three\n', ['_three']],
  ['[verse]\nusing std::\n\n== Three\n', ['_three']],
  ['image::x.png[a:: b]\n== Two\n', ['_two']],
  ['.Using std::\nimage::x.png[]\n\n== Two\n', ['_two']],
  ['[quote]\nusing std::\n\n== Text\n', []],
  ['* item\n\n[source,cpp]\nusing std::\n\n== Three\n', ['_three']],
  ['x:: y\n[source,cpp]\nusing std::\n\n== Three\n', ['_three']],
  ['x:: y\n[.r]\nusing std::\n\n== Text\n', []],
  ['[verse]\n== Title\n\nterm::\n\n== Text\n', ['_title']],
  ['x:: y\n[source]\n* item\n\n[.lead]\nterm::\n\n== Text\n', []],
  ['[source]\n[quote]\nusing std::\n\n== Text\n', []],
  ['[source]\n[.lead]\nusing std::\n\n== Three\n', ['_three']],
  ['foo::x[a:: b]\n== Text\n', []],
])('a line that only looks like a list term opens no list, in %j', (content, expected) => {
  expect(sections(content)).toEqual(expected);
});

describe('effectiveLevelOffset decides doctype regions by the document\'s doctype', () => {
  test('a header doctype turns the seeded article flag off', () => {
    const files = {
      'main.adoc': '= Book\n:doctype: book\n\nifdef::doctype-article[]\ninclude::shift.adoc[]\nendif::[]\ninclude::child.adoc[]\n',
      'shift.adoc': ':leveloffset: +2\n',
      'child.adoc': '== Heading\n',
    };
    expect(effectiveLevelOffset({
      rootFileId: 'main.adoc',
      fileId: 'child.adoc',
      readContent: read(files),
      resolveInclude: resolveInclude(files),
      seedAttributes: new Map([['doctype', 'article'], ['doctype-article', '']]),
    })).toBe(0);
  });
});

/** The files a main document includes that sets a name, holds `block`, and then includes the chapter of that name. */
const includedAround = (block: string): string[] => {
  const files = {
    'main.adoc': `:dir: a\n\n${block}\n\ninclude::{dir}.adoc[]\n`,
    'a.adoc': '== A\n',
    'b.adoc': '== B\n',
    'extra.adoc': 'Extra\n',
  };
  return buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).edges.map((edge) => edge.to);
};

describe('an attribute entry in the middle of a paragraph', () => {
  test.each([
    ['a paragraph', 'Text\n:dir: b'],
    ['a list item', '* item\n:dir: b'],
    ['a paragraph in an example', '====\nText\n:dir: b\n===='],
    ['a paragraph below a region', 'ifdef::x[]\nOther\nendif::[]\n\nText\n:dir: b'],
  ])('is text in %s: it sets nothing for the include below', (_where, block) => {
    expect(includedAround(block)).toEqual(['a.adoc']);
  });

  test.each([
    ['a section title', '== Section\n:dir: b'],
    ['a description', 'term:: text\n:dir: b'],
    ['a region that may hold the paragraph above', 'ifdef::x[]\nText\nendif::[]\n:dir: b'],
    ['a region that may end the paragraph above', 'Text\nifdef::x[]\n\nendif::[]\n:dir: b'],
    ['a conditional on one line', 'ifdef::x[Text]\n:dir: b'],
  ])('counts under %s', (_where, block) => {
    expect(includedAround(block)).toEqual(['b.adoc']);
  });

  test.each([
    ['a file that starts with a byte order mark', '\uFEFF= Guide\n:dir: b\n\ninclude::{dir}.adoc[]', {}],
    ['the author line of an included header', '= Guide\ninclude::author.adoc[]\n\ninclude::{dir}.adoc[]', { 'author.adoc': 'Ana Rita <ana@example.org>\nv1.0\n:dir: b' }],
  ])('counts under %s', (_where, main, more) => {
    const files = { 'main.adoc': main, 'b.adoc': '== B\n', ...more };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).toContain('b.adoc');
  });

  test.each([
    ['the first paragraph of the main document', 'Text\n:dir: b\n\ninclude::{dir}.adoc[]', {}],
    ['a file included under a paragraph line', ':dir: a\n\nSome words\ninclude::v.adoc[]\n\ninclude::{dir}.adoc[]', { 'v.adoc': ':dir: b\n' }],
    ['a file included further down there', ':dir: a\n\nSome words\ninclude::w.adoc[]\n\ninclude::{dir}.adoc[]', { 'w.adoc': 'include::v.adoc[]', 'v.adoc': ':dir: b\n' }],
  ])('is text in %s', (_where, main, more) => {
    const files = { 'main.adoc': main, 'a.adoc': '== A\n', 'b.adoc': '== B\n', ...more };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).not.toContain('b.adoc');
  });

  test('shifts no heading, and sets nothing for a position below, in a file included under a paragraph line', () => {
    const files = { 'main.adoc': 'Words\ninclude::v.adoc[]\n\ninclude::b.adoc[]\n', 'v.adoc': ':leveloffset: 1\n:dir: b\n', 'b.adoc': '== B\n' };
    const project = { readContent: read(files), resolveInclude: resolveInclude(files) };
    expect(effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'b.adoc', ...project })).toBe(0);
    const main = files['main.adoc'];
    const [scope] = resolveRenderedAttributeScopesAt(`\n${main}`, [main.length], { includes: { fileId: 'main.adoc', ...project } });
    expect(scope.has('dir')).toBe(false);
  });

  test('counts in a file included again where a block may start, whose includes stay listed once', () => {
    const files = {
      'main.adoc': 'Words\ninclude::v.adoc[]\n\ninclude::v.adoc[]\n\ninclude::v.adoc[]\n\ninclude::{dir}.adoc[]\n',
      'v.adoc': ':dir: b\n\ninclude::a.adoc[]\n\ninclude::missing.adoc[]\n',
      'a.adoc': '== A\n',
      'b.adoc': '== B\n',
    };
    const { tree, inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.edges.filter((edge) => edge.from === 'v.adoc')).toHaveLength(1);
    expect(tree.unresolved).toHaveLength(1);
    expect(tree.nodes).toEqual(['main.adoc', 'v.adoc', 'a.adoc', 'b.adoc']);
    expect(inheritedAttributes.get('b.adoc')?.get('dir')).toBe('b');
  });

  test('leaves what a file read twice includes at its first place listed too', () => {
    const files = {
      'main.adoc': ':dir: a\n\nWords\ninclude::v.adoc[]\n\n:dir: b\n\ninclude::v.adoc[]\n',
      'v.adoc': 'more\n\ninclude::{dir}.adoc[]\n',
      'a.adoc': '== A\n',
      'b.adoc': '== B\n',
    };
    const { tree, inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(tree.edges.filter((edge) => edge.from === 'v.adoc').map((edge) => edge.to)).toEqual(['a.adoc', 'b.adoc']);
    expect(inheritedAttributes.get('v.adoc')?.get('dir')).toBe('a');
  });

  test('counts in a file included again, with what the files it includes set', () => {
    const files = {
      'main.adoc': 'Words\ninclude::v.adoc[]\n\ninclude::v.adoc[]\n\ninclude::{dir}.adoc[]\n',
      'v.adoc': ':flag:\n\n:dir: a\n\ninclude::w.adoc[]\n',
      'w.adoc': ':dir: b\n\nifdef::flag[]\ninclude::extra.adoc[]\nendif::[]\n',
      'b.adoc': '== B\n',
      'extra.adoc': 'Extra\n',
    };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).toEqual(['main.adoc', 'v.adoc', 'w.adoc', 'extra.adoc', 'b.adoc']);
  });

  test('an include option right under a paragraph line shifts no heading, as its entry is text', () => {
    const files = { 'main.adoc': 'Words\ninclude::a.adoc[leveloffset=+1]\n', 'a.adoc': 'include::b.adoc[leveloffset=+1]\n', 'b.adoc': '== B\n' };
    const offsetOf = (fileId: string) => effectiveLevelOffset({ rootFileId: 'main.adoc', fileId, readContent: read(files), resolveInclude: resolveInclude(files) });
    expect([offsetOf('a.adoc'), offsetOf('b.adoc')]).toEqual([0, 1]);
    expect(inheritedLevelOffset(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)), 'b.adoc')).toBe(1);
  });

  test('counts in a file whose first two places are both under a paragraph line', () => {
    const files = {
      'main.adoc': 'Words\ninclude::x.adoc[]\n\ninclude::x.adoc[]\n\ninclude::y.adoc[]\n\ninclude::{dir}.adoc[]\n',
      'x.adoc': 'more\ninclude::y.adoc[]\n',
      'y.adoc': ':dir: b\n',
      'b.adoc': '== B\n',
    };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).toContain('b.adoc');
  });

  test('counts at the start of a tagged part, which an include may take without the text above', () => {
    const files = {
      'main.adoc': 'include::v.adoc[tag=names]\n\ninclude::{dir}.adoc[]\n',
      'v.adoc': 'Intro\n\nShared names.\n// tag::names[]\n:dir: b\n// end::names[]\n',
      'b.adoc': '== B\n',
    };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).toContain('b.adoc');
    expect(extractSymbols('v', files['v.adoc']).map((symbol) => symbol.name)).toEqual(['dir']);
  });

  test('counts in a file included with a heading level, which a blank line sets apart from the paragraph', () => {
    const files = { 'main.adoc': 'Words\ninclude::v.adoc[leveloffset=+1]\n\ninclude::{dir}.adoc[]\n', 'v.adoc': ':dir: b\n', 'b.adoc': '== B\n' };
    expect(buildIncludeGraph('main.adoc', read(files), resolveInclude(files)).nodes).toContain('b.adoc');
  });

  test('counts under an include, which may end where a block starts', () => {
    expect(includedAround('Text\ninclude::extra.adoc[]\n:dir: b')).toEqual(['extra.adoc', 'b.adoc']);
  });

  test('is text in a paragraph right below a listing that includes code', () => {
    expect(includedAround('----\ninclude::extra.adoc[]\n----\nText\n:dir: b')).toEqual(['extra.adoc', 'a.adoc']);
  });

  test('lets an include on the line below what looks like a wrapped value count', () => {
    expect(includedAround('Text\n:dir: b \\\ninclude::extra.adoc[]')).toEqual(['extra.adoc', 'a.adoc']);
  });

  test('is no entry, no definition and no level offset', () => {
    const content = '\nText\n:dir: b {name}\n:leveloffset: 1\n';
    const project = { 'main.adoc': `${content}\ninclude::a.adoc[]\n`, 'a.adoc': '== A\n' };
    expect(attributeEntryLineRanges(content)).toEqual([]);
    expect(extractSymbols('f', content)).toEqual([]);
    expect(extractOwnAttributes(content).size).toBe(0);
    expect(resolveAttributeReferences(content, new Map([['name', 'x']]))).toHaveLength(1);
    expect(effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'a.adoc', readContent: read(project), resolveInclude: resolveInclude(project) })).toBe(0);
  });
});

/** The graph of `main`, which may include a chapter `child.adoc`. */
function graph(main: string, more: Record<string, string> = {}) {
  const files = { 'main.adoc': main, 'child.adoc': '== Child\n', ...more };
  return buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
}

describe('an include in a conditional on one line', () => {
  test('is an edge of the tree where the condition holds, with its own place in the file', () => {
    const main = ':x:\n\nifdef::x[include::child.adoc[leveloffset=+1]]\n';
    const { tree } = graph(main);
    expect(tree.nodes).toEqual(['main.adoc', 'child.adoc']);
    expect(tree.edges).toEqual([{ from: 'main.adoc', to: 'child.adoc', leveloffset: 1, includeDirectiveRange: expect.anything() }]);
    const { from, to } = tree.edges[0].includeDirectiveRange;
    expect(main.slice(from, to)).toBe('include::child.adoc[leveloffset=+1]');
  });

  test('passes on what stands above it, and what it brings to the lines below', () => {
    const { inheritedAttributes } = graph(':x: 1\n\nifdef::x[include::child.adoc[]]\n\ninclude::{next}.adoc[]\n', {
      'child.adoc': ':next: b\n', 'b.adoc': 'Text\n',
    });
    expect(inheritedAttributes.get('child.adoc')).toEqual(new Map([['x', '1']]));
    expect(inheritedAttributes.get('b.adoc')?.get('next')).toBe('b');
  });

  test('reports a file that is missing only where the condition holds', () => {
    const main = ':x:\n\nifdef::x[include::gone.adoc[]]\nifndef::x[include::other.adoc[]]\n';
    const { unresolved } = graph(main).tree;
    expect(unresolved.map(({ target, range }) => [target, main.slice(range.from, range.to)])).toEqual([['gone.adoc', 'include::gone.adoc[]']]);
  });

  test('brings text in a listing', () => {
    const { tree } = graph(':x:\n\n----\nifdef::x[include::child.adoc[]]\n----\n');
    expect(tree.verbatimNodes).toEqual(['child.adoc']);
  });

  test.each([
    ['whose condition does not hold', 'ifdef::x[include::child.adoc[]]'],
    ['in a comment block', '////\nifndef::x[include::child.adoc[]]\n////'],
    ['that is indented in the brackets', 'ifndef::x[ include::child.adoc[]]'],
    ['that is escaped', String.raw`ifndef::x[\include::child.adoc[]]`],
    ['in a value that goes on', ':k: a \\\nifndef::x[include::child.adoc[]]'],
  ])('is not followed, %s', (_which, main) => {
    expect(graph(`${main}\n`).tree.nodes).toEqual(['main.adoc']);
  });

  test('moves the headings of the file it brings, and leaves those of the next', () => {
    const files = { 'main.adoc': 'ifndef::x[include::child.adoc[leveloffset=+1]]\n\ninclude::b.adoc[]\n', 'child.adoc': '== A\n', 'b.adoc': '== B\n' };
    const offset = (fileId: string) => effectiveLevelOffset({ rootFileId: 'main.adoc', fileId, readContent: read(files), resolveInclude: resolveInclude(files) });
    expect([offset('child.adoc'), offset('b.adoc')]).toEqual([1, 0]);
  });

  test('is a reference whether or not the condition holds, in document order, with the names in its target', () => {
    const content = 'include::a.adoc[]\nifdef::x[include::{dir}/b.adoc[]]\n\n----\nifndef::x[include::{dir}/c.adoc[]]\n----\n\ninclude::d.adoc[]\n';
    const references = extractReferences('f', content);
    const written = (kind: string) => references.filter((reference) => reference.kind === kind).map(({ range }) => content.slice(range.from, range.to));
    expect(written('include')).toEqual(['include::a.adoc[]', 'include::{dir}/b.adoc[]', 'include::{dir}/c.adoc[]', 'include::d.adoc[]']);
    expect(written('attributeRef')).toEqual(['{dir}', '{dir}']);
  });
});

describe('an attribute set in a conditional on one line', () => {
  test.each([
    ['whose condition holds', 'ifdef::dir[:dir: b]'],
    ['under a title', '== Section\nifndef::x[:dir: b]'],
    ['right under another one', 'ifndef::x[:x: 1]\nifdef::x[:dir: b]'],
    ['as an inline assignment', 'ifdef::dir[{set:dir:b}]'],
  ])('counts for the include below, %s', (_which, block) => {
    expect(includedAround(block)).toEqual(['b.adoc']);
  });

  test.each([
    ['whose condition does not hold', 'ifndef::dir[:dir: b]'],
    ['as an inline assignment that is skipped', 'ifndef::dir[{set:dir:b}]'],
    ['in the middle of a paragraph', 'Text\nifdef::dir[:dir: b]'],
    ['in the middle of a paragraph, under another one', 'Text\nifdef::x[more]\nifdef::dir[:dir: b]'],
    ['in a listing', '----\nifdef::dir[:dir: b]\n----'],
    ['in a comment block', '////\nifdef::dir[:dir: b]\n////'],
    ['in a region the render skips', 'ifdef::x[]\nifdef::dir[:dir: b]\nendif::[]'],
    ['that is indented', ' ifdef::dir[:dir: b]'],
  ])('sets nothing for the include below, %s', (_which, block) => {
    expect(includedAround(block)).toEqual(['a.adoc']);
  });

  test('takes the rest of its value from the next line', () => {
    expect(extractOwnAttributes('ifndef::x[:name: one \\]\ntwo\n').get('name')).toBe('one two');
  });

  test.each([
    ['', 'images'],
    [':imagesdir: pictures\n\n', 'pictures'],
  ])('is inherited by the chapters included below it, and gives way to a value set above it, after %j', (above, expected) => {
    const files = { 'main.adoc': `${above}ifndef::imagesdir[:imagesdir: images]\n\ninclude::a.adoc[]\n`, 'a.adoc': 'Text\n' };
    const { inheritedAttributes } = buildIncludeGraphWithInheritance('main.adoc', read(files), resolveInclude(files));
    expect(inheritedAttributes.get('a.adoc')?.get('imagesdir')).toBe(expected);
  });

  test('moves the headings of the chapters below it', () => {
    const files = { 'main.adoc': 'ifndef::x[:leveloffset: 1]\n\ninclude::a.adoc[]\n', 'a.adoc': '== A\n' };
    expect(effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'a.adoc', readContent: read(files), resolveInclude: resolveInclude(files) })).toBe(1);
  });

  test('counts among the attributes of a file when what the file starts from meets the condition', () => {
    const content = 'ifndef::name[:name: ch]\nifdef::name[:more: yes]\nifdef::backend-html5[:web: yes]\nifndef::backend-html5[:print: yes]\n';
    expect(Object.fromEntries(extractOwnAttributes(content, new Map([['name', 'x'], ['backend-html5', '']])))).toEqual({ more: 'yes', web: 'yes' });
    expect(extractOwnAttributes(content).get('name')).toBe('ch');
  });

  test.each([
    ['in a region the render skips', 'ifdef::print[]\nifndef::name[:name: a]\nendif::[]\nifndef::name[:name: b]\n', 'b'],
    ['whose condition names what a skipped region sets', ':name: a\n\nifdef::print[]\n:paper:\nendif::[]\nifdef::paper[:name: b]\n', 'a'],
    ['below another value a skipped region sets', 'ifdef::print[]\n:name: a\nendif::[]\nifndef::name[:name: b]\n', 'b'],
    ['below an include, which may set the name', 'include::names.adoc[]\n\nifndef::name[:name: a]\n', undefined],
    ['below an include on such a line, which may set the name', ':x:\n\nifdef::x[include::names.adoc[]]\n\nifndef::name[:name: a]\n', undefined],
    ['below an include on such a line the render skips', 'ifdef::print[include::names.adoc[]]\n\nifndef::name[:name: a]\n', 'a'],
    ['below an include the render skips', 'ifdef::print[]\ninclude::names.adoc[]\nendif::[]\nifndef::name[:name: a]\n', 'a'],
    ['below code a listing includes', '----\ninclude::names.rb[]\n----\n\nifndef::name[:name: a]\n', 'a'],
  ])('counts among the attributes of a file only where it is certain, %s', (_where, content, value) => {
    expect(extractOwnAttributes(content).get('name')).toBe(value);
    expect(resolveAttributeReferences(`${content}\n{name}\n`).map((reference) => reference.value)).toEqual(value === undefined ? [] : [value]);
  });

  test('is left out of the values a chapter is previewed with, which would decide its own condition', () => {
    const files = {
      'main.adoc': 'ifndef::up[:up: 1]\n\ninclude::a.adoc[]\n',
      'a.adoc': 'ifndef::name[:name: ch]\n\n:own: 1\n:up: 2\nifdef::up[:up: 3]\n:both: 1\nifdef::web[:both: 2]\n',
    };
    const { values } = resolveAttributeScope({ rootFileId: 'main.adoc', fileId: 'a.adoc', readContent: read(files), resolveInclude: resolveInclude(files) });
    expect(Object.fromEntries(values)).toEqual({ up: '2', own: '1', both: '1' });
  });

  test('counts right under a conditional that may include a document title', () => {
    expect(includedAround('ifdef::x[include::extra.adoc[]]\nJane Doe\n:dir: b')).toEqual(['b.adoc']);
  });

  test('a conditional between a short line and a listing leaves the listing one', () => {
    expect(includedAround('Run:\nifdef::x[in the shell]\n----\nnpm install\n----\n\nText\n:dir: b')).toEqual(['a.adoc']);
  });

  test('gives a reference below it its value, and a reference in its own value none', () => {
    const content = 'ifndef::name[:name: {base}/x]\n\nSee {name}.\n';
    const valuesWith = (seed: Record<string, string>, start: Record<string, string> = {}) =>
      resolveAttributeReferences(content, new Map(Object.entries(seed)), new Map(Object.entries(start))).map(({ value }) => value);
    expect(valuesWith({ base: 'b' })).toEqual(['b/x']);
    expect(valuesWith({ base: 'b', name: 'n' })).toEqual(['n']);
    expect(valuesWith({ base: 'b' }, { name: 'n' })).toEqual([]);
  });

  test('applies at the positions below it, while an image in a skipped one is not shown', () => {
    const content = 'ifndef::imagesdir[:imagesdir: images]\n\nimage::a.png[]\n\nifdef::print[image::b.png[]]\n';
    const includes = { fileId: 'f', readContent: () => null, resolveInclude: () => null };
    const positions = [{}, { includes }].flatMap((start) =>
      resolveRenderedPositionsAt(content, [content.indexOf('image::a'), content.indexOf('image::b')], start));
    expect(positions.map(({ scope, rendered }) => [scope.get('imagesdir'), rendered]))
      .toEqual([['images', true], ['images', false], ['images', true], ['images', false]]);
  });

  test('is a definition at its own place in the line, whether its condition holds or not', () => {
    const content = 'ifndef::name[:Name: ch {base}]\nifdef::name[:gone!:]\n\nText\nifndef::name[:shown: text]\n';
    expect(extractSymbols('f', content).map(({ name, range }) => [name, content.slice(range.from, range.to)])).toEqual([['Name', ':Name:']]);
    expect(attributeEntryLineRanges(content).map(({ from, to }) => content.slice(from, to))).toEqual([':Name: ch {base}', ':gone!:']);
  });

  test('decides how the ids of the headings below it are made', () => {
    const defaults = 'ifndef::idprefix[:idprefix: sec-]\n\n== One\n';
    expect(sections(defaults)).toEqual(['sec-one']);
    expect(sections(`:idprefix: x-\n${defaults}`)).toEqual(['x-one']);
  });
});

/** A listing whose opening lines a file writes once per output, and lines below it. */
const switchedListing = (below: string): string =>
  `ifdef::backend-pdf[]\n[source]\n----\nendif::[]\nifndef::backend-pdf[]\n[source,ruby]\n----\nendif::[]\nputs 1\n----\n\n${below}`;

/** What a file sets itself, in a render that sets `seed` and may read the other `files`. */
const ownAttributesOf = (content: string, seed: Record<string, string> = {}, files: Record<string, string> = {}): Record<string, string> => {
  const includes = { fileId: 'main.adoc', readContent: read(files), resolveInclude: resolveInclude(files), seedAttributes: new Map(Object.entries(seed)) };
  return Object.fromEntries(extractOwnAttributes(content, null, { includes }));
};

describe('a block fence in a region the render skips', () => {
  test.each([
    ['a listing opened once per output', switchedListing('include::child.adoc[]\n')],
    ['a comment block switched off', 'ifdef::x[]\n////\nendif::[]\nshown\nifdef::x[]\n////\nendif::[]\n\ninclude::child.adoc[]\n'],
    ['a comment block opened and never closed', 'ifdef::x[]\n////\nendif::[]\n\ninclude::child.adoc[]\n'],
    ['a fence on one line per output', 'ifdef::x[----]\nifndef::x[....]\ncode\n....\n\ninclude::child.adoc[]\n'],
  ])('hides no include below %s', (_which, main) => {
    const { tree } = graph(main);
    expect(tree.nodes).toEqual(['main.adoc', 'child.adoc']);
    expect(tree.verbatimNodes).toEqual([]);
  });

  test('leaves an include in the block that is read a line of it', () => {
    expect(graph(`${switchedListing('').trimEnd().replace('puts 1', 'include::child.adoc[]')}\n`).tree.verbatimNodes).toEqual(['child.adoc']);
    expect(graph('----\nifdef::x[]\n----\nendif::[]\ninclude::child.adoc[]\n----\n').tree.verbatimNodes).toEqual(['child.adoc']);
  });

  test('leaves the attributes below it in force, for the files included there too', () => {
    const { inheritedAttributes } = graph(switchedListing(':a: 1\n\ninclude::child.adoc[]\n'));
    expect(inheritedAttributes.get('child.adoc')).toEqual(new Map([['a', '1']]));
    expect(ownAttributesOf(switchedListing(':a: 1\n'))).toEqual({ a: '1' });
    expect(ownAttributesOf(switchedListing(':a: 1\n').replace('puts 1', ':code: 1'))).toEqual({ a: '1' });
  });

  test('is none for a file whose fence would be the underline of a title', () => {
    for (const above of ['', '// note\n[#id]\n']) {
      expect(ownAttributesOf(`ifdef::x[]\nDraft\nendif::[]\n${above}Overview\n--------\n\n:a: 1\n`)).toEqual({ a: '1' });
    }
  });

  test('is decided by what an included file sets', () => {
    const fence = 'ifdef::release[]\n////\nendif::[]\n';
    const content = `include::settings.adoc[]\n\n${fence}:note: draft\n${fence}`;
    expect(ownAttributesOf(content, {}, { 'settings.adoc': ':release:\n' })).toEqual({});
    expect(ownAttributesOf(content, {}, { 'settings.adoc': ':other:\n' })).toEqual({ note: 'draft' });
  });

  test('counts for a reader that knows nothing of the render', () => {
    expect(extractOwnAttributes('ifdef::x[]\n----\nendif::[]\n:a: 1\nifdef::x[]\n----\nendif::[]\n:b: 1\n')).toEqual(new Map([['b', '1']]));
  });

  test('moves no heading of a file included below it', () => {
    const files = { 'main.adoc': switchedListing(':leveloffset: +1\n\ninclude::child.adoc[]\n'), 'child.adoc': '== A\n' };
    expect(effectiveLevelOffset({ rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files) })).toBe(1);
  });

  test('leaves a paragraph below it a paragraph, whose lines set nothing', () => {
    const main = 'ifdef::x[]\n----\nendif::[]\n\nText\n:a: 1\n\ninclude::child.adoc[]\n';
    expect(graph(main).inheritedAttributes.get('child.adoc')).toEqual(new Map());
  });

  test('is a fence for each render as that render decides, in a file included more than once', () => {
    const files: Record<string, string> = {
      'part.adoc': 'ifdef::x[]\n----\nendif::[]\n:a: {k}\nifdef::x[]\n----\nendif::[]\n:b: {k}\n',
      'main.adoc': ':k: 1\ninclude::part.adoc[]\nimage::one.png[]\n\n:x:\n:k: 2\ninclude::part.adoc[]\n\nimage::two.png[]\n',
    };
    const main = files['main.adoc'];
    const scopes = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::one'), main.indexOf('image::two')], {
      includes: { fileId: 'main.adoc', readContent: read(files), resolveInclude: resolveInclude(files) },
    });
    expect(scopes.map((scope) => [scope.get('a'), scope.get('b')])).toEqual([['1', '1'], ['1', '2']]);
  });

  test.each([
    ['a draft above a two-line title', 'ifdef::x[]\nDraft\nendif::[]\n== Section\nTitle\n-----\n\n:z: 9\n', '9'],
    ['a list item above a comment', 'ifdef::x[]\n* item\nendif::[]\n[comment]\n--\n:z: 9\n--\n', undefined],
    ['a document title above a comment', '\nifdef::x[]\n= Guide\nendif::[]\n[comment]\n--\n:z: 9\n--\n', undefined],
    ['a paragraph that ends', 'ifdef::x[]\nDraft\nendif::[]\nText\n\nTitle\n-----\n\n:z: 9\n', '9'],
  ])('knows what is set below a skipped region with %s', (_what, part, expected) => {
    const own = resolveAttributeScope({
      rootFileId: null, fileId: 'part.adoc', readContent: read({ 'part.adoc': part }), resolveInclude: (_from, target) => target,
    });
    expect(own.values.get('z')).toBe(expected);
    const main = 'include::part.adoc[]\n\nimage::one.png[]\n';
    const [scope] = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::')], {
      includes: { fileId: 'main.adoc', readContent: read({ 'part.adoc': part }), resolveInclude: (_from, target) => target },
    });
    expect(scope.get('z')).toBe(expected);
  });

  test('is parsed again only for a decision no include met before, which the shared work budget pays for', () => {
    const part = `ifdef::x[]\n----\nendif::[]\n${'Text\n'.repeat(96)}:a: 1\n`;
    const position = (repeats: number, budget: number) => {
      const main = `${'include::part.adoc[]\n'.repeat(repeats)}\n:x:\n\ninclude::part.adoc[]\n\nimage::one.png[]\n`;
      return resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
        includes: { fileId: 'main.adoc', readContent: read({ 'part.adoc': part }), resolveInclude: (_from, target) => target, parsedParts: new IncludedPartsCache(budget) },
      })[0];
    };
    // A hundred lines to read it, about as many for the other decision, and a few events for every include.
    expect(position(1, 230)).toMatchObject({ complete: true, scope: new Map([['x', ''], ['a', '1']]) });
    expect(position(30, 330)).toMatchObject({ complete: true });
    expect(position(1, 150)).toMatchObject({ complete: false });
  });

  test('gives each include what its own decisions make of the file, in any order', () => {
    const part = 'ifdef::x[]\n----\nendif::[]\n:a: {k}\nifdef::x[]\n----\nendif::[]\nifdef::y[]\n////\nendif::[]\n:b: {k}\nifdef::y[]\n////\nendif::[]\n:c: {k}\n';
    const flags = [[], ['x'], ['y'], ['x', 'y'], ['x'], [], ['y']];
    const main = flags.map((names, index) =>
      `:x!:\n:y!:\n${names.map((name) => `:${name}:\n`).join('')}:k: ${index}\n\ninclude::part.adoc[]\n\nimage::a.png[]\n`).join('\n');
    const positions = [...main.matchAll(/image::/g)].map(({ index }) => index);
    const scopes = resolveRenderedAttributeScopesAt(main, positions, {
      includes: { fileId: 'main.adoc', readContent: read({ 'part.adoc': part }), resolveInclude: (_from, target) => target },
    });
    expect(scopes.map((scope) => [scope.get('a'), scope.get('b'), scope.get('c')].join(' '))).toEqual(['0 0 0', '0 1 1', '2 1 2', '2 1 3', '2 4 4', '5 5 5', '6 5 6']);
  });

  test('leaves the attributes of a long book known to its end', () => {
    const chapter = `${switchedListing('')}${'Text.\n'.repeat(1000)}\n:last: {n}\n`;
    const main = `${Array.from({ length: 110 }, (_, index) => `:n: ${index}\n\ninclude::ch.adoc[]\n`).join('\n')}\nimage::a.png[]\n`;
    const [{ scope, complete }] = resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
      includes: { fileId: 'main.adoc', readContent: read({ 'ch.adoc': chapter }), resolveInclude: (_from, target) => target },
    });
    expect([scope.get('last'), complete]).toEqual(['109', true]);
  });

  test('is a line of the region to a position inside it', () => {
    const content = 'ifdef::x[]\n:a: 1\n----\n:b: 1\n----\nimage::a.png[]\nendif::[]\n';
    const includes = { fileId: 'f', readContent: () => null, resolveInclude: () => null };
    const [{ scope, rendered }] = resolveRenderedPositionsAt(content, [content.indexOf('image::')], { includes });
    expect([[...scope], rendered]).toEqual([[['a', '1']], false]);
  });
});

test.each([
  ['', '[comment]\n--\n:a: 1\ninclude::child.adoc[]\n--\n'],
  ['with a title and a role', '[comment.note]\n.Why\n\n--\n:a: 1\ninclude::child.adoc[]\n--\n'],
])('an open block styled as a comment sets and includes nothing %s', (_which, main) => {
  expect(graph(main).tree.nodes).toEqual(['main.adoc']);
  expect(extractOwnAttributes(main).size).toBe(0);
});

test.each([
  ['another style replaces the one of a comment', '[comment]\n[abstract]\n--\n:a: 1\n--\n'],
  ['the comment is a paragraph above it', '[comment]\nNote\n\n--\n:a: 1\n--\n'],
  ['the block stands in another one', '====\n[comment]\n--\n:a: 1\n--\n====\n'],
  ['the block is an example', '[comment]\n====\n:a: 1\n====\n'],
])('an entry in a block counts where %s', (_which, content) => {
  expect(extractOwnAttributes(content)).toEqual(new Map([['a', '1']]));
});

test.each([
  ['a Markdown code block, whose first line underlines no title', '```js\ncode\n```\n----\n:a: 2\n----\n:a: 1\n'],
  ['an open block that ends under a comment style', '--\ntext\n\n[comment]\n--\n\n:a: 1\n'],
])('the lines below %s are read', (_which, content) => {
  expect(extractOwnAttributes(content)).toEqual(new Map([['a', '1']]));
  expect(graph(`${content}\ninclude::child.adoc[]\n`).tree.verbatimNodes).toEqual([]);
});

test('a listing that shows the fence of an example goes on to its own, for a reader that counts every region', () => {
  const example = 'ifdef::x[]\n[NOTE]\n====\nendif::[]\nifndef::x[]\n[TIP]\n====\nendif::[]\nSome text.\n====\n';
  expect(extractSymbols('f', `${example}\n----\n====\nputs 1\n====\n----\n\n[[real]]\nText\n`).map(({ name }) => name)).toEqual(['real']);
});

test.each([
  ['the author line', '= Guide\n[comment]'],
  ['text of a list item', '* item\n[comment]'],
  ['a line of a sample', '[source,asciidoc]\nText\n[comment]'],
  ['the style of a paragraph above', '[source]\nputs 1\n[comment]\nNote\n'],
])('an open block below a comment style that is %s is one the document reads', (_which, above) => {
  const { tree } = graph(`${above}\n--\ninclude::child.adoc[]\n--\n`);
  expect([tree.nodes, tree.verbatimNodes]).toEqual([['main.adoc', 'child.adoc'], []]);
});


test('a scope decides the fences of a file with what the render sets', () => {
  const content = 'ifdef::backend-html5[]\n[source,ruby]\n----\nendif::[]\nifdef::backend-pdf[]\n[source]\n----\nendif::[]\nputs 1\n----\n\n:a: 1\n';
  const seedAttributes = new Map([['backend-html5', '']]);
  const { values } = resolveAttributeScope({ rootFileId: null, fileId: 'f', readContent: () => content, resolveInclude: () => null, seedAttributes });
  expect(values).toEqual(new Map([['a', '1']]));
  expect(ownAttributesOf(content, { 'backend-html5': '' })).toEqual({ a: '1' });
});

test('a scope decides the fences of a file without what the files that include it unset', () => {
  const fence = 'ifndef::draft[]\n----\nendif::[]\n';
  const files = { 'main.adoc': ':draft!:\n\ninclude::child.adoc[]\n', 'child.adoc': `${fence}:a: 1\n${fence}` };
  const { values } = resolveAttributeScope({
    rootFileId: 'main.adoc', fileId: 'child.adoc', readContent: read(files), resolveInclude: resolveInclude(files), seedAttributes: new Map([['draft', '']]),
  });
  expect(values).toEqual(new Map());
});

/** The ids of the sections of `content`, each with the text its range covers. */
const sectionTexts = (content: string): string[][] => extractSymbols('f', content)
  .filter(({ kind }) => kind === 'section')
  .map(({ name, range }) => [name, content.slice(range.from, range.to)]);

describe('a heading that a conditional holds on its line', () => {
  test('is a section whose range is the title in the brackets', () => {
    const content = ':draft:\n\nSee <<_draft_notes>>.\n\nifdef::draft[== Draft notes]\n\nText.\n';
    expect(sectionTexts(content)).toEqual([['_draft_notes', '== Draft notes']]);
  });

  test('counts whether or not the condition holds, as one in a region does', () => {
    expect(sectionTexts('ifdef::draft[== Draft]\nifndef::draft[== Released ==]\n\nText.\n')).toEqual([
      ['_draft', '== Draft'], ['_released', '== Released =='],
    ]);
  });

  test('has the id on the line above and the prefix set above it', () => {
    expect(sectionTexts('[[notes]]\nifdef::draft[== Draft]\n\n:idprefix: s-\n\nifdef::draft[== Later]\n')).toEqual([
      ['notes', '== Draft'], ['s-later', '== Later'],
    ]);
  });

  test('ends a list a blank line above it, and is text in a paragraph, an item or a block', () => {
    expect(sectionTexts('* item\n\nifdef::draft[== After]\n')).toEqual([['_after', '== After']]);
    expect(sectionTexts('Text\nifdef::draft[== No]\n\n* item\nifdef::draft[== No]\n\n----\nifdef::draft[== No]\n----\n')).toEqual([]);
  });

  test('hides no heading below other text a condition may leave out', () => {
    expect(sectionTexts('ifdef::draft[Draft version.]\n== One\n\nifdef::draft[----]\n\n== Two\n').map(([name]) => name)).toEqual(['_one', '_two']);
  });
});

describe('a section title right under other lines', () => {
  test.each([
    ['an entry that unsets', 'Text\n\n:!sectnums:\n== First\n'],
    ['an entry whose name starts with an underscore', ':_x: 1\n== First\n'],
    ['an entry whose name is not ASCII', ':é: 1\n== First\n'],
    ['a value that goes on over lines', 'Text\n\n:description: one \\\ntwo \\\nthree\n== First\n'],
    ['a value that goes on over a fence', ':a: b \\\n----\n== First\n'],
  ])('is one below %s', (_what, content) => {
    expect(sectionTexts(content).map(([name]) => name)).toEqual(['_first']);
  });

  test.each([
    ['= Guide\nAna Rita\nv1.0\n'],
    ['= Guide\n:!toc:\nAna Rita\n// note\nv1.0\n:toc:\n'],
    ['Guide\n=====\nAna Rita\n:a: b \\\nc\nv1.0\n'],
    ['[[top]]\n= Guide\n////\nnote\n////\nAna Rita\nv1.0\n'],
    ['ifdef::draft[= Draft guide]\nifndef::draft[= Guide]\nAna Rita\nv1.0\n'],
  ])('is one below the author and the revision, in %j', (header) => {
    expect(sectionTexts(`${header}== First\n`).map(([name]) => name)).toContain('_first');
  });

  test.each([
    ['= Guide\nAna Rita\n'],
    ['= Guide\nAna Rita\n:toc:\n'],
    ['= Guide\n:!toc:\n'],
    ['= Guide\n:a: b \\\nc\n'],
    ['= Guide\nAna Rita\nv1.0\nText\n'],
    ['Intro\n\n= Part\nOne line\nv1.0\n'],
    ['[preface]\n= Part\nOne line\nv1.0\n'],
  ])('is none where it stands for the author or the revision, or in a paragraph, in %j', (above) => {
    expect(sectionTexts(`${above}== First\n`).map(([name]) => name)).not.toContain('_first');
  });

  test.each([
    ['prose', 'The following\ncommands start\nthe server:\n-----------\nnpm start\n-----------\n'],
    ['a list', '* one\n* two\n== Not\n'],
  ])('is none in %s right under a chapter title, which hides nothing below', (_what, text) => {
    expect(sectionTexts(`= Chapter\n${text}\n== Next\n`).map(([name]) => name)).toEqual(['_chapter', '_next']);
  });

  test('is one right below the title of a file, which an include may move down', () => {
    expect(sectionTexts('= Chapter\n:toc:\n== First\n').map(([name]) => name)).toEqual(['_chapter', '_first']);
  });
});
