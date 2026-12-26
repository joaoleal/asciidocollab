import {
  hasIncludeLevelOffsetOption,
  applyLevelOffsetEntry,
  applyLineAttributes,
  attributeEntryLineRanges,
  resolveAttributeReferences,
  resolveAttributeScope,
  IncludedPartsCache,
  renderGatingAttributes,
  MAX_INCLUDED_EVENTS,
  RENDER_INTRINSIC_ATTRIBUTES,
  PDF_RENDER_INTRINSIC_ATTRIBUTES,
  resolveRenderedAttributeScopesAt,
  resolveRenderedPositionsAt,
  buildIncludeGraphWithInheritance,
  extractSymbols,
  definitionSymbols,
  tracePersistedLevelOffset,
  verbatimRanges,
  setextTitleLevel,
} from '../src/index';
import { MAX_INCLUDE_DEPTH, MAX_INCLUDE_EXPANSIONS, MAX_INCLUDED_CHARACTERS } from '../src/extraction/include-selectors';

// Direct coverage for the public helpers the domain/editor callers use but the higher-level extraction
// tests exercise only indirectly (the include assembler's offset/attribute tracking and the editor's
// `{attr}` fold), so the single-source engine tests own all of its exported surface.

describe('hasIncludeLevelOffsetOption', () => {
  test.each([
    ['leveloffset=+1', true],
    ['leveloffset=-2', true],
    ['leveloffset = 3', true],
    ['tags=body', false],
    ['', false],
    ['lines=1..3', false],
  ])('returns %s for %j', (attributeList, expected) => {
    expect(hasIncludeLevelOffsetOption(attributeList)).toBe(expected);
  });
});

describe('applyLevelOffsetEntry', () => {
  test('a relative +N/-N shifts the current offset', () => {
    expect(applyLevelOffsetEntry(':leveloffset: +2', 1, 0)).toBe(3);
    expect(applyLevelOffsetEntry(':leveloffset: -1', 3, 0)).toBe(2);
  });

  test('an absolute N replaces the current offset', () => {
    expect(applyLevelOffsetEntry(':leveloffset: 4', 1, 0)).toBe(4);
  });

  test('an unset (suffix or prefix) or empty value returns to the base', () => {
    expect(applyLevelOffsetEntry(':leveloffset!:', 3, 1)).toBe(1);
    expect(applyLevelOffsetEntry(':!leveloffset:', 3, 1)).toBe(1);
    expect(applyLevelOffsetEntry(':leveloffset:', 3, 1)).toBe(1);
  });

  test('a non-`:leveloffset:` line leaves the offset unchanged', () => {
    expect(applyLevelOffsetEntry('== Heading', 3, 0)).toBe(3);
  });

  test('a non-numeric value — relative-looking or absolute-looking — returns to the base', () => {
    expect(applyLevelOffsetEntry(':leveloffset: +x', 3, 1)).toBe(1);
    expect(applyLevelOffsetEntry(':leveloffset: two', 3, 1)).toBe(1);
  });
});

/** The shared per-walk state a caller threads across sibling traces, fresh for one trace. */
const walkState = () => ({
  attributes: new Map<string, string>(),
  stack: new Set<string>(),
  budget: { expansions: 0 },
});

describe('tracePersistedLevelOffset', () => {
  test('an attribute-form `:leveloffset:` inside the traced file persists into the result', () => {
    const { offset } = tracePersistedLevelOffset({
      fileId: 'child.adoc',
      baseOffset: 1,
      readContent: (id) => (id === 'child.adoc' ? ':leveloffset: +2\n== Section\n' : null),
      resolveInclude: () => null,
      ...walkState(),
    });
    expect(offset).toBe(3);
  });

  test('a nested include whose target does not resolve leaves the offset at the include point', () => {
    const { offset } = tracePersistedLevelOffset({
      fileId: 'child.adoc',
      baseOffset: 2,
      readContent: (id) => (id === 'child.adoc' ? 'include::missing.adoc[leveloffset=+5]\n' : null),
      resolveInclude: () => null,
      ...walkState(),
    });
    expect(offset).toBe(2);
  });

  test.each([
    ['prose', 'more\n', '', 'text'],
    ['no line at all', '', '', 'text'],
    ['a blank line', 'more\n\n', '', 'start'],
    ['an entry past a blank line', '\n:x: y', '', 'start'],
    ['the entry Asciidoctor adds for an option', 'more\n', 'leveloffset=+1', 'start'],
    ['a line of the part it takes', 'more\n\n== A\n', 'lines=1', 'text'],
    ['no line of the part it takes', 'more\n', 'lines=7', 'text'],
    ['a file that ends in a blank line', 'more\ninclude::nested.adoc[]\n', '', 'start'],
    ['a file that does not exist', 'more\ninclude::missing.adoc[]\n', '', 'unknown'],
  ])('an include in a paragraph that ends in %s tells where the line below it stands', (_label, child, attributeList, place) => {
    const files: Record<string, string> = { 'child.adoc': child, 'nested.adoc': 'x\n\n' };
    const end = tracePersistedLevelOffset({
      fileId: 'child.adoc',
      baseOffset: 0,
      readContent: (id) => files[id] ?? null,
      resolveInclude: (_from, target) => target,
      ...walkState(),
      start: 'text',
      attributeList,
    });
    expect(end.place).toBe(place);
  });
});

test('a value goes on over the next line past a space and a backslash, not where a path ends in one', () => {
  expect(attributeEntryLineRanges(':a: b \\\n  c\n')).toEqual([{ from: 0, to: 12 }]);
  expect(attributeEntryLineRanges(':dir: C:\\temp\\\ntext\n')).toEqual([{ from: 0, to: 15 }]);
});

describe('verbatimRanges', () => {
  test('an unterminated block extends to the end of the document', () => {
    const content = '----\ncode sample\n';
    expect(verbatimRanges(content)).toEqual([{ from: 0, to: content.length }]);
  });

  test('Markdown fenced code is verbatim up to a bare ``` line', () => {
    const content = '====\n```js\nconst teh = 1;\n```ruby\n```\n====\n';
    expect(verbatimRanges(content)).toEqual([{ from: 5, to: content.indexOf('\n====', 5) }]);
  });

  test('the underline of a two-line section title is no fence', () => {
    expect(verbatimRanges('Intro.\n\nSee below\n---------\nThe code runs.\n')).toEqual([]);
    expect(verbatimRanges('Title\n++++++\nText.\n')).toEqual([]);
    const after = '----\ncode\n----\nTitle\n-----\nText.\n';
    expect(verbatimRanges(after)).toEqual([{ from: 0, to: 14 }]);
  });

  test('a fence under a paragraph line, or not matching its length, is a fence', () => {
    const glued = 'Para\nTitle\n-----\ncode\n-----\n';
    expect(verbatimRanges(glued)).toEqual([{ from: 11, to: glued.length - 1 }]);
    const longer = 'Title\n-------\ncode\n-------\n';
    expect(verbatimRanges(longer)).toEqual([{ from: 6, to: longer.length - 1 }]);
  });
});

describe('applyLineAttributes', () => {
  test('applies a set entry, an unset, and an inline `{set:}` in document order', () => {
    const attributes = new Map<string, string>();
    applyLineAttributes(':author: Ada', attributes);
    expect(attributes.get('author')).toBe('Ada');

    applyLineAttributes('body {set:feature:on} more', attributes);
    expect(attributes.get('feature')).toBe('on');

    applyLineAttributes(':author!:', attributes);
    expect(attributes.has('author')).toBe(false);

    applyLineAttributes(':!feature:', attributes);
    expect(attributes.has('feature')).toBe(false);
  });
});

/** The exact text each attribute-entry span covers, so a range is asserted as what a consumer masks. */
function spanned(content: string): string[] {
  return attributeEntryLineRanges(content).map(({ from, to }) => content.slice(from, to));
}

describe('attributeEntryLineRanges', () => {
  test('covers the whole entry — name and value — for every set form', () => {
    const content = ':toc: left\n:toclevels: 3\n:product-name: AsciidoCollab\n';
    expect(spanned(content)).toEqual([':toc: left\n', ':toclevels: 3\n', ':product-name: AsciidoCollab\n']);
  });

  test('covers a valueless entry (`:experimental:`) and both unset forms', () => {
    expect(spanned(':experimental:\n:sectnums!:\n:!toc:\n')).toEqual([
      ':experimental:\n',
      ':sectnums!:\n',
      ':!toc:\n',
    ]);
  });

  test('covers every `\\`-continuation line of a wrapped value as one span', () => {
    const content = ':description: first part \\\nsecond part\n\nBody.\n';
    expect(spanned(content)).toEqual([':description: first part \\\nsecond part\n']);
  });

  test('excludes an attribute-looking line inside a verbatim block or a `//` comment', () => {
    expect(attributeEntryLineRanges('----\n:toc: left\n----\n')).toEqual([]);
    expect(attributeEntryLineRanges('////\n:toc: left\n////\n')).toEqual([]);
    expect(attributeEntryLineRanges('// :toc: left\n')).toEqual([]);
  });

  test('excludes an INDENTED entry — Asciidoctor recognizes no indented attribute entry', () => {
    expect(attributeEntryLineRanges('  :toc: left\n')).toEqual([]);
  });

  test('excludes a body line that merely contains a colon', () => {
    expect(attributeEntryLineRanges('Note: this line is prose.\nSee section 2: the details.\n')).toEqual([]);
  });

  test('is the superset of the value view: the unset entries it adds carry no value span', () => {
    // The two views agree on set entries; only unsets (no value to resolve against) differ.
    const content = ':a: 1\n:b!:\n:c: 3\n';
    expect(spanned(content)).toEqual([':a: 1\n', ':b!:\n', ':c: 3\n']);
    expect(resolveAttributeReferences(':a: 1\n:b!:\n:c: {a}\n')).toEqual([]);
  });
});

describe('resolveAttributeReferences', () => {
  test('resolves a reference to an attribute defined on an earlier line', () => {
    expect(resolveAttributeReferences(':v: 1.2.3\n\nRelease {v}.\n')).toEqual([
      { from: expect.any(Number), to: expect.any(Number), value: '1.2.3' },
    ]);
  });

  test('leaves forward and unknown references unresolved', () => {
    expect(resolveAttributeReferences('See {v}.\n\n:v: 9\n')).toEqual([]);
    expect(resolveAttributeReferences('Use {missing}.\n')).toEqual([]);
  });

  test('does not resolve a definition or reference inside a verbatim block', () => {
    expect(resolveAttributeReferences('----\n:v: hidden\n----\n\n{v}\n')).toEqual([]);
    expect(resolveAttributeReferences(':v: 1\n\n----\n{v}\n----\n')).toEqual([]);
  });

  test('resolves against an inherited seed, case-insensitively', () => {
    const [resolved] = resolveAttributeReferences('{Product}\n', new Map([['product', 'Acme']]));
    expect(resolved.value).toBe('Acme');
  });

  test('resolves an inline `{set:}` to the LEFT of a same-line reference (column order)', () => {
    const [resolved] = resolveAttributeReferences('{set:x:on} then {x}\n');
    expect(resolved.value).toBe('on');
  });

  test('a `{ref}` inside an attribute entry value span is not folded standalone', () => {
    // `{a}` is part of `:b:`'s value (expanded into it), not a foldable reference of its own.
    expect(resolveAttributeReferences(':a: 1\n:b: {a}\n')).toEqual([]);
  });
});

describe('definitionSymbols', () => {
  // A heading carrying an explicit `[[intro]]` emits BOTH a section (id `intro`) and an anchor
  // `intro`; a plain heading emits an auto-id section; `:attr:` an attribute.
  const content = '[[intro]]\n== Introduction\n\n== Auto Heading\n\n:attr: val\n';

  test('anchor family keeps anchors + auto sections but drops a section an explicit anchor declares', () => {
    const result = definitionSymbols(extractSymbols('', content), 'anchor');
    const names = result.map((symbol) => `${symbol.kind}:${symbol.name}`).toSorted();
    expect(names).toEqual(['anchor:intro', 'section:_auto_heading']);
    // The section named `intro` is the double-report that must be dropped.
    expect(result.some((symbol) => symbol.kind === 'section' && symbol.name === 'intro')).toBe(false);
  });

  test('attribute family returns only attribute definitions', () => {
    const result = definitionSymbols(extractSymbols('', content), 'attribute');
    expect(result).toEqual([expect.objectContaining({ kind: 'attribute', name: 'attr' })]);
  });

  test('omitting the family returns both families, de-duped', () => {
    const names = definitionSymbols(extractSymbols('', content)).map((symbol) => `${symbol.kind}:${symbol.name}`).toSorted();
    expect(names).toEqual(['anchor:intro', 'attribute:attr', 'section:_auto_heading']);
  });
});

const noContent = (): null => null;
const noInclude = (): null => null;

describe('resolveAttributeScope with missing content', () => {
  test('resolveAttributeScope of a missing standalone file is an empty standalone scope', () => {
    const scope = resolveAttributeScope({ rootFileId: null, fileId: 'x', readContent: noContent, resolveInclude: noInclude });
    expect(scope.origin).toBe('standalone');
    expect(scope.values.size).toBe(0);
  });
});

describe('the attributes at positions of one file', () => {
  const content = ':imagesdir: images\n\nimage::a.png[]\n\n:imagesdir: other\n\nimage::b.png[]\n';
  const first = content.indexOf('image::a.png');
  const second = content.indexOf('image::b.png');

  test('gives each position the value defined above it, in the order the positions were asked', () => {
    const [atSecond, atFirst] = resolveRenderedAttributeScopesAt(content, [second, first], {});
    expect(atFirst.get('imagesdir')).toBe('images');
    expect(atSecond.get('imagesdir')).toBe('other');
  });

  test('starts from the seed, which a definition in the file replaces', () => {
    const [atStart, atFirst] = resolveRenderedAttributeScopesAt(content, [0, first], { inherited: new Map([['ImagesDir', 'project']]) });
    expect(atStart.get('imagesdir')).toBe('project');
    expect(atFirst.get('imagesdir')).toBe('images');
  });

  test('ignores a definition inside a verbatim block and an unset removes the value', () => {
    const text = '----\n:imagesdir: hidden\n----\n:imagesdir!:\nimage::a.png[]\n';
    const [scope] = resolveRenderedAttributeScopesAt(text, [text.indexOf('image::')], { inherited: new Map([['imagesdir', 'seeded']]) });
    expect(scope.has('imagesdir')).toBe(false);
    const verbatimOnly = '----\n:imagesdir: hidden\n----\nx\n';
    const [kept] = resolveRenderedAttributeScopesAt(verbatimOnly, [verbatimOnly.indexOf('x')], { inherited: new Map([['imagesdir', 'seeded']]) });
    expect(kept.get('imagesdir')).toBe('seeded');
  });
});

/** The `imagesdir` in effect at the image of `main.adoc`, following its includes through `files`. */
function scopeAfter(files: Record<string, string>): string | undefined {
  const main = files['main.adoc'];
  const [scope] = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::x.png')], {
    projectDefaults: new Map([['imagesdir', 'proj']]),
    includes: {
      fileId: 'main.adoc',
      readContent: (id) => files[id] ?? null,
      resolveInclude: (_from, target) => (target in files ? target : null),
      seedAttributes: new Map([['backend-html5', '']]),
    },
  });
  return scope.get('imagesdir');
}

describe('resolveRenderedAttributeScopesAt', () => {
  // Asciidoctor.js 4.0.8, render option `imagesdir=proj@`, main.adoc `:imagesdir: a`, include of
  // ch.adoc, which holds `image::x.png[]`, `:imagesdir: c`, `image::y.png[]`: the sources are
  // `a/x.png` then `c/y.png`; with no `:imagesdir:` in main.adoc they are `proj/x.png` then `c/y.png`.
  const chapter = 'image::x.png[]\n\n:imagesdir: c\n\nimage::y.png[]\n';
  const positions = [chapter.indexOf('image::x'), chapter.indexOf('image::y')];
  const projectDefaults = new Map([['imagesdir', 'proj']]);

  test('an includer above the include point replaces the project render option', () => {
    const scopes = resolveRenderedAttributeScopesAt(chapter, positions, {
      projectDefaults,
      inherited: new Map([['imagesdir', 'a']]),
    });
    expect(scopes.map((scope) => scope.get('imagesdir'))).toEqual(['a', 'c']);
  });

  test('the project render option applies where nothing in the document sets the value', () => {
    const scopes = resolveRenderedAttributeScopesAt(chapter, positions, { projectDefaults });
    expect(scopes.map((scope) => scope.get('imagesdir'))).toEqual(['proj', 'c']);
  });

  test.each([
    // Asciidoctor.js 4.0.8, render option `imagesdir=proj@`, main.adoc then include of ch.adoc holding
    // `image::x.png[]`: the source is the one each case names.
    [':imagesdir!:\n\ninclude::ch.adoc[]\n', undefined],
    ['= T\n:imagesdir!:\n\ninclude::ch.adoc[]\n', undefined],
    ['include::ch.adoc[]\n\n:imagesdir!:\n', 'proj'],
    [':imagesdir!:\n:imagesdir: a\n\ninclude::ch.adoc[]\n', 'a'],
  ])('an includer that holds %j leaves the included image under %s', (main, expected) => {
    const files = new Map([['main.adoc', main], ['ch.adoc', 'image::x.png[]\n']]);
    const graph = buildIncludeGraphWithInheritance('main.adoc', (id) => files.get(id) ?? null, (_from, target) => (files.has(target) ? target : null));
    const [scope] = resolveRenderedAttributeScopesAt('image::x.png[]\n', [0], {
      projectDefaults,
      inherited: graph.inheritedAttributes.get('ch.adoc'),
      inheritedUnsets: graph.inheritedUnsets.get('ch.adoc'),
    });
    expect(scope.get('imagesdir')).toBe(expected);
  });

  describe('with the files the document includes', () => {
    test('a value set by a file included above the position applies', () => {
      expect(scopeAfter({
        'main.adoc': '= T\ninclude::settings.adoc[]\n\nimage::x.png[]\n',
        'settings.adoc': 'include::deeper.adoc[]\n',
        'deeper.adoc': ':imagesdir: images\n',
      })).toBe('images');
    });

    test('a file included below the position does not apply', () => {
      expect(scopeAfter({
        'main.adoc': 'image::x.png[]\n\ninclude::settings.adoc[]\n',
        'settings.adoc': ':imagesdir: images\n',
      })).toBe('proj');
    });

    test('the include target may use an attribute set above it', () => {
      expect(scopeAfter({
        'main.adoc': ':part: settings\ninclude::{part}.adoc[]\n\nimage::x.png[]\n',
        'settings.adoc': ':imagesdir: images\n',
      })).toBe('images');
    });

    test('an include in an inactive conditional region does not apply', () => {
      expect(scopeAfter({
        'main.adoc': 'ifdef::draft[]\ninclude::a.adoc[]\nendif::[]\nifdef::backend-html5[]\ninclude::b.adoc[]\nendif::[]\nimage::x.png[]\n',
        'a.adoc': ':part: a\n:imagesdir: wrong\n',
        'b.adoc': ':imagesdir: {part}images\n',
      })).toBe('{part}images');
    });

    test('an inactive region of an included file contributes nothing', () => {
      expect(scopeAfter({
        'main.adoc': 'include::settings.adoc[]\n\nimage::x.png[]\n',
        'settings.adoc': 'ifdef::print[]\n:imagesdir: print\nendif::[]\n',
      })).toBe('proj');
    });

    test('a region the render leaves out applies inside itself, includes too, and not after its end', () => {
      const main = 'ifdef::backend-pdf[]\ninclude::print.adoc[]\nimage::in.png[]\nendif::[]\nimage::after.png[]\n';
      const files: Record<string, string> = { 'main.adoc': main, 'print.adoc': ':imagesdir: print\n' };
      const scopes = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::in'), main.indexOf('image::after')], {
        projectDefaults: new Map([['imagesdir', 'proj']]),
        includes: {
          fileId: 'main.adoc',
          readContent: (id) => files[id] ?? null,
          resolveInclude: (_from, target) => (target in files ? target : null),
          seedAttributes: new Map([['backend-html5', '']]),
        },
      });
      expect(scopes.map((scope) => scope.get('imagesdir'))).toEqual(['print', 'proj']);
    });

    test('the file\'s own lines count whatever region holds them', () => {
      expect(scopeAfter({ 'main.adoc': 'ifdef::backend-pdf[]\n:imagesdir: print\n\nimage::x.png[]\nendif::[]\n' })).toBe('print');
    });

    test('walks that share parsed files read each file once, and each walk applies it', () => {
      const parsedParts = new IncludedPartsCache();
      const files = new Map([['main.adoc', 'include::a.adoc[]\n\nimage::x.png[]\n'], ['a.adoc', ':imagesdir: images\n']]);
      const reads: string[] = [];
      const scopeWith = () => resolveRenderedAttributeScopesAt(files.get('main.adoc') ?? '', [20], {
        includes: {
          fileId: 'main.adoc',
          readContent: (id) => { reads.push(id); return files.get(id) ?? null; },
          resolveInclude: (_from, target) => target,
          parsedParts,
        },
      })[0].get('imagesdir');
      expect([scopeWith(), scopeWith()]).toEqual(['images', 'images']);
      expect(reads).toEqual(['a.adoc']);
    });

    test('regions the render leaves out, nested across an include, leave nothing behind', () => {
      expect(scopeAfter({
        'main.adoc': 'ifdef::backend-pdf[]\ninclude::p.adoc[]\n:imagesdir: mid\nendif::[]\n\nimage::x.png[]\n',
        'p.adoc': ':imagesdir: p\nifdef::print[]\n:imagesdir: q\n:extra: 1\nendif::[]\n',
      })).toBe('proj');
    });

    test('a walk expands no include past its share of included lines', () => {
      const big = ':a: 1\n'.repeat(1000);
      const repeats = MAX_INCLUDED_EVENTS / 1000;
      expect(scopeAfter({
        'main.adoc': `${'include::big.adoc[]\n'.repeat(repeats)}include::last.adoc[]\n\nimage::x.png[]\n`,
        'big.adoc': big,
        'last.adoc': ':imagesdir: last\n',
      })).toBe('proj');
      expect(scopeAfter({
        'main.adoc': `${'include::big.adoc[]\n'.repeat(repeats - 1)}include::last.adoc[]\n\nimage::x.png[]\n`,
        'big.adoc': big,
        'last.adoc': ':imagesdir: last\n',
      })).toBe('last');
    });

    test('walks that share a work budget stop expanding includes once it is spent', () => {
      // Exactly one walk's worth: reading a.adoc's one line, then replaying its one event.
      const parsedParts = new IncludedPartsCache(2);
      const files = new Map([['main.adoc', 'include::a.adoc[]\n\nimage::x.png[]\n'], ['a.adoc', ':imagesdir: images\n']]);
      const scopeWith = () => resolveRenderedAttributeScopesAt(files.get('main.adoc') ?? '', [20], {
        includes: {
          fileId: 'main.adoc',
          readContent: (id) => files.get(id) ?? null,
          resolveInclude: (_from, target) => target,
          parsedParts,
        },
      })[0].get('imagesdir');
      expect([scopeWith(), scopeWith()]).toEqual(['images', undefined]);
    });

    test('reading a part counts against the shared work budget, however few attributes it sets', () => {
      const files = new Map([['main.adoc', 'include::a.adoc[]\n\nimage::x.png[]\n'], ['a.adoc', `${'Text.\n'.repeat(50)}:imagesdir: images\n`]]);
      const positionWith = (budget: number) => resolveRenderedPositionsAt(files.get('main.adoc') ?? '', [20], {
        includes: {
          fileId: 'main.adoc',
          readContent: (id) => files.get(id) ?? null,
          resolveInclude: (_from, target) => target,
          parsedParts: new IncludedPartsCache(budget),
        },
      })[0];

      expect(positionWith(10)).toMatchObject({ complete: false });
      expect(positionWith(10).scope.get('imagesdir')).toBeUndefined();
      expect(positionWith(52)).toMatchObject({ complete: true });
      expect(positionWith(52).scope.get('imagesdir')).toBe('images');
    });

    test('a file the shared budget could not cover is not read again, for any part of it', () => {
      const files = new Map([['main.adoc', 'include::a.adoc[]\ninclude::a.adoc[lines=1..5]\n\nimage::x.png[]\n'], ['a.adoc', `${'Text.\n'.repeat(50)}:imagesdir: images\n`]]);
      const parsedParts = new IncludedPartsCache(10);
      const reads: string[] = [];
      const main = files.get('main.adoc') ?? '';
      const walk = () => resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
        includes: {
          fileId: 'main.adoc',
          readContent: (id) => { reads.push(id); return files.get(id) ?? null; },
          resolveInclude: (_from, target) => target,
          parsedParts,
        },
      })[0];

      expect([walk().complete, walk().complete, walk().complete]).toEqual([false, false, false]);
      expect(reads).toEqual(['a.adoc']);
    });

    test('a file included again applies again', () => {
      expect(scopeAfter({
        'main.adoc': 'include::reset.adoc[]\ninclude::two.adoc[]\ninclude::reset.adoc[]\n\nimage::x.png[]\n',
        'reset.adoc': ':imagesdir: images\n',
        'two.adoc': ':imagesdir: two\n',
      })).toBe('images');
    });

    test.each(['tag=intro', 'lines=1..3'])('an include with %s applies only the part it takes', (selector) => {
      expect(scopeAfter({
        'main.adoc': `include::shared.adoc[${selector}]\n\nimage::x.png[]\n`,
        'shared.adoc': '// tag::intro[]\nText.\n// end::intro[]\n:imagesdir: other\n',
      })).toBe('proj');
    });

    test('files that include each other many times over end the walk', () => {
      const files: Record<string, string> = { 'main.adoc': 'include::f0.adoc[]\n\nimage::x.png[]\n' };
      for (let level = 0; level < 30; level += 1) {
        files[`f${level}.adoc`] = `:imagesdir: images\ninclude::f${level + 1}.adoc[]\ninclude::f${level + 1}.adoc[]\n`;
      }
      expect(scopeAfter(files)).toBe('images');
    });

    test('files that include each other, and an unknown file, end the walk', () => {
      expect(scopeAfter({
        'main.adoc': 'include::gone.adoc[]\ninclude::a.adoc[]\n\nimage::x.png[]\n',
        'a.adoc': ':imagesdir: images\ninclude::main.adoc[]\ninclude::a.adoc[]\n',
      })).toBe('images');
    });
  });

  test('names are matched without regard to case', () => {
    const [scope] = resolveRenderedAttributeScopesAt('image::x.png[]\n', [0], {
      projectDefaults: new Map([['ImagesDir', 'proj']]),
      inherited: new Map([['IMAGESDIR', 'a']]),
    });
    expect([...scope]).toEqual([['imagesdir', 'a']]);
  });
});

describe('setextTitleLevel', () => {
  test.each([
    ['Title', '=====', 0], ['Title', '-----', 1], ['Title', '~~~~', 2], ['Title', '^^^^^^', 3], ['Title', '+++++', 4],
    ['Hi', '--', 1], ['A', '-', 1], ['(Title)', '-------', 1], ['* item', '------', 1], ['Title ', '-----', 1],
  ])('%j over %j is level %i', (title, underline, level) => {
    expect(setextTitleLevel(title, underline)).toBe(level);
  });

  test.each([
    ['Title', '-------'], ['Title', '---'], ['.Title', '------'], ['// c', '----'], [':a: b', '------'],
    ['[x]', '---'], ['[[id]]', '------'], ['ifdef::x[]', '----------'], ['include::a[]', '------------'],
    ['----', '----'], ['Title', '-=-=-'], ['Title', '#####'], ['', '--'],
  ])('%j over %j is no title', (title, underline) => {
    expect(setextTitleLevel(title, underline)).toBeNull();
  });
});

describe('renderGatingAttributes', () => {
  test('a doctype option moves the flags derived from the doctype', () => {
    const gating = renderGatingAttributes(RENDER_INTRINSIC_ATTRIBUTES, new Map([['doctype', 'book']]));
    expect(gating.get('doctype')).toBe('book');
    expect(gating.has('doctype-book')).toBe(true);
    expect(gating.has('backend-html5-doctype-book')).toBe(true);
    expect(gating.has('basebackend-html-doctype-book')).toBe(true);
    expect(gating.has('doctype-article')).toBe(false);
    expect(gating.has('backend-html5-doctype-article')).toBe(false);
  });

  test('without a doctype option the renderer\'s own flags stay', () => {
    expect(renderGatingAttributes(RENDER_INTRINSIC_ATTRIBUTES, new Map([['print', '']]))).toEqual(
      new Map([...RENDER_INTRINSIC_ATTRIBUTES, ['print', '']]),
    );
  });

  test('an option does not replace what the HTML render sets over it, and does decide the PDF render', () => {
    const options = new Map([['stem', 'latexmath']]);
    expect(renderGatingAttributes(RENDER_INTRINSIC_ATTRIBUTES, options).get('stem')).toBe('');
    expect(renderGatingAttributes(PDF_RENDER_INTRINSIC_ATTRIBUTES, options).get('stem')).toBe('latexmath');
    expect(renderGatingAttributes(PDF_RENDER_INTRINSIC_ATTRIBUTES, options).has('showtitle')).toBe(false);
  });

  test('a PDF render that no option gives a doctype is gated as the article it renders', () => {
    const gating = renderGatingAttributes(PDF_RENDER_INTRINSIC_ATTRIBUTES, new Map([['print', '']]));
    expect(gating.get('doctype')).toBe('article');
    expect(gating.has('doctype-article')).toBe(true);
    expect(gating.has('backend-pdf-doctype-article')).toBe(true);
    expect(gating.has('basebackend-pdf-doctype-article')).toBe(true);
    expect(gating.get('print')).toBe('');
  });
});

describe('conditions read what the document itself declares over the render seed', () => {
  const pdfSeed = renderGatingAttributes(PDF_RENDER_INTRINSIC_ATTRIBUTES, new Map([['sectnums', '']]));

  /** The `imagesdir` at the image of `main.adoc`, gated as the PDF render with `sectnums` on. */
  function imagesdirAtImage(files: Record<string, string>): string | undefined {
    const main = files['main.adoc'];
    const [scope] = resolveRenderedAttributeScopesAt(main, [main.indexOf('image::x.png')], {
      projectDefaults: new Map([['imagesdir', 'proj'], ['sectnums', '']]),
      includes: {
        fileId: 'main.adoc',
        readContent: (id) => files[id] ?? null,
        resolveInclude: (_from, target) => (target in files ? target : null),
        seedAttributes: pdfSeed,
      },
    });
    return scope.get('imagesdir');
  }

  /** The files the include graph reaches from `main.adoc`, gated the same way. */
  function reached(files: Record<string, string>): string[] {
    return buildIncludeGraphWithInheritance(
      'main.adoc', (id) => files[id] ?? null, (_from, target) => (target in files ? target : null), pdfSeed,
    ).tree.nodes;
  }

  const doctypeBook = {
    'main.adoc': '= Book\n:doctype: book\n\nifdef::doctype-article[]\ninclude::front.adoc[]\nendif::[]\n\nimage::x.png[]\n',
    'front.adoc': ':imagesdir: art\n',
  };
  const sectnumsOff = {
    'main.adoc': ':sectnums!:\n\nifdef::sectnums[]\ninclude::front.adoc[]\nendif::[]\n\nimage::x.png[]\n',
    'front.adoc': ':imagesdir: art\n',
  };

  test.each([['a header doctype moves the flags derived from it', doctypeBook], ['an unset option is unset', sectnumsOff]])(
    'in a document\'s scopes, %s',
    (_case, files) => {
      expect(imagesdirAtImage(files)).toBe('proj');
    },
  );

  test.each([['a header doctype moves the flags derived from it', doctypeBook], ['an unset option is unset', sectnumsOff]])(
    'in the include graph, %s',
    (_case, files) => {
      expect(reached(files)).toEqual(['main.adoc']);
    },
  );
});

describe('what a region the render skips sets or unsets, in the include graph', () => {
  const htmlSeed = renderGatingAttributes(RENDER_INTRINSIC_ATTRIBUTES, new Map());

  /** What `ch.adoc` inherits in the HTML render's include graph. */
  function inherited(main: string): { attributes: ReadonlyMap<string, string> | undefined; unsets: ReadonlySet<string> | undefined } {
    const files: Record<string, string> = { 'main.adoc': main, 'ch.adoc': 'image::a.png[]\n' };
    const graph = buildIncludeGraphWithInheritance(
      'main.adoc', (id) => files[id] ?? null, (_from, target) => (target in files ? target : null), htmlSeed,
    );
    return { attributes: graph.inheritedAttributes.get('ch.adoc'), unsets: graph.inheritedUnsets.get('ch.adoc') };
  }

  test('reaches no file included after the region', () => {
    const { attributes } = inherited('ifdef::backend-pdf[]\n:imagesdir: pdfimg\n{set:extra:1}\nendif::[]\ninclude::ch.adoc[]\n');

    expect(attributes?.has('imagesdir')).toBe(false);
    expect(attributes?.has('extra')).toBe(false);
  });

  test('leaves what was set above the region in place', () => {
    const { attributes, unsets } = inherited(':imagesdir: web\nifdef::backend-pdf[]\n:imagesdir!:\nendif::[]\ninclude::ch.adoc[]\n');

    expect(attributes?.get('imagesdir')).toBe('web');
    expect(unsets?.has('imagesdir')).toBe(false);
  });
});

describe('resolveRenderedPositionsAt', () => {
  test('tells which positions the render shows, with or without the files the document includes', () => {
    const main = 'ifdef::backend-pdf[]\nimage::pdf.png[]\nendif::[]\nimage::both.png[]\n';
    const positions = [main.indexOf('image::pdf'), main.indexOf('image::both')];
    const seedAttributes = new Map([['backend-html5', '']]);
    const withIncludes = resolveRenderedPositionsAt(main, positions, {
      includes: { fileId: 'main.adoc', readContent: () => null, resolveInclude: () => null, seedAttributes },
    });
    expect(withIncludes.map(({ rendered }) => rendered)).toEqual([false, true]);
    expect(resolveRenderedPositionsAt(main, positions, {}).map(({ rendered }) => rendered)).toEqual([false, true]);
  });
});

describe('resolveRenderedPositionsAt behind a region the render skips that includes a lot', () => {
  test('still follows the includes the render expands after it', () => {
    // 101 × 100 expansions inside a PDF-only region: more than the render's own limit, none of them rendered.
    const files = new Map([
      ['fan.adoc', 'include::leaf.adoc[]\n'.repeat(100)],
      ['leaf.adoc', 'Text.\n'],
      ['settings.adoc', ':imagesdir: img\n'],
    ]);
    const main = `ifdef::backend-pdf[]\n${'include::fan.adoc[]\n'.repeat(101)}endif::[]\ninclude::settings.adoc[]\n\nimage::x.png[]\n`;
    const [position] = resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
      includes: {
        fileId: 'main.adoc',
        readContent: (id) => files.get(id) ?? null,
        resolveInclude: (_from, target) => target,
        seedAttributes: new Map([['backend-html5', '']]),
      },
    });
    expect(position.scope.get('imagesdir')).toBe('img');
    expect(position.complete).toBe(true);
  });

  test('is incomplete inside that region, below the include it could not follow', () => {
    const files = new Map([['fan.adoc', 'include::leaf.adoc[]\n'.repeat(100)], ['leaf.adoc', 'Text.\n']]);
    const main = `ifdef::backend-pdf[]\n${'include::fan.adoc[]\n'.repeat(101)}\nimage::inside.png[]\nendif::[]\n`;
    const [position] = resolveRenderedPositionsAt(main, [main.indexOf('image::inside')], {
      includes: {
        fileId: 'main.adoc',
        readContent: (id) => files.get(id) ?? null,
        resolveInclude: (_from, target) => target,
        seedAttributes: new Map([['backend-html5', '']]),
      },
    });
    expect(position.complete).toBe(false);
  });
});

describe('resolveRenderedPositionsAt after an included file leaves a skipped region open', () => {
  test('ends the region with the file, so nothing it set reaches the includer', () => {
    const files = new Map([
      ['chapter.adoc', 'ifdef::backend-pdf[]\n:imagesdir: pdf-img\n'],
    ]);
    const main = 'include::chapter.adoc[]\n\nimage::a.png[]\n';
    const [position] = resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
      includes: {
        fileId: 'main.adoc',
        readContent: (id) => files.get(id) ?? null,
        resolveInclude: (_from, target) => target,
        seedAttributes: new Map([['backend-html5', '']]),
      },
    });
    expect(position.scope.has('imagesdir')).toBe(false);
    expect(position.complete).toBe(true);
  });
});

describe('resolveRenderedPositionsAt when the work budget runs out', () => {
  test('marks the positions after an include it could not afford as incomplete', () => {
    const main = 'image::before.png[]\ninclude::a.adoc[]\nimage::after.png[]\n';
    const files = new Map([['a.adoc', ':imagesdir: a\n']]);
    const positions = resolveRenderedPositionsAt(main, [main.indexOf('image::before'), main.indexOf('image::after')], {
      includes: {
        fileId: 'main.adoc',
        readContent: (id) => files.get(id) ?? null,
        resolveInclude: (_from, target) => target,
        parsedParts: new IncludedPartsCache(0),
      },
    });
    expect(positions.map(({ complete }) => complete)).toEqual([true, false]);
  });
});

describe('resolveRenderedPositionsAt in a file the render may reach past its include limits', () => {
  const main = 'include::dirs.adoc[]\nimage::x.png[]\n';
  const files = new Map([['dirs.adoc', ':imagesdir: pics\n']]);
  const walk = (renderMayDropIncludes: boolean) => resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
    includes: {
      fileId: 'ch.adoc',
      readContent: (id) => files.get(id) ?? null,
      resolveInclude: (_from, target) => target,
      renderMayDropIncludes,
    },
  })[0];

  test('marks a position below an include the render shows as incomplete', () => {
    const position = walk(true);
    expect(position.scope.get('imagesdir')).toBe('pics');
    expect(position.complete).toBe(false);
  });

  test('keeps a position below an include of a missing file complete, as the render expands none', () => {
    const text = 'include::missing.adoc[]\nimage::x.png[]\n';
    const [position] = resolveRenderedPositionsAt(text, [text.indexOf('image::')], {
      includes: { fileId: 'ch.adoc', readContent: () => null, resolveInclude: (_from, target) => target, renderMayDropIncludes: true },
    });
    expect(position.complete).toBe(true);
  });

  test('keeps it complete when the render keeps every include', () => {
    expect(walk(false).complete).toBe(true);
  });
});

/**
 * The include graph from `main.adoc`, every target named by its file id.
 *
 * @param files - File id → content.
 * @returns The graph, with whether the render stays within its include limits.
 */
function graphOf(files: Map<string, string>): ReturnType<typeof buildIncludeGraphWithInheritance> {
  return buildIncludeGraphWithInheritance('main.adoc', (id) => files.get(id) ?? null, (_from, target) => (files.has(target) ? target : null));
}

describe('buildIncludeGraphWithInheritance tells whether the render stays within its include limits', () => {

  test('a small project stays within them', () => {
    expect(graphOf(new Map([['main.adoc', 'include::a.adoc[]\ninclude::a.adoc[]\n'], ['a.adoc', 'A\n']])).withinIncludeLimits).toBe(true);
  });

  test('a part included more often than the render expands does not', () => {
    const main = 'include::p.adoc[]\n'.repeat(MAX_INCLUDE_EXPANSIONS + 1);
    expect(graphOf(new Map([['main.adoc', main], ['p.adoc', 'P\n']])).withinIncludeLimits).toBe(false);
  });

  test('a part the graph walks once still counts every time it is included, with what it includes', () => {
    // Each of the two hundred includes of `p.adoc` expands it and its fifty includes of `q.adoc`.
    const files = new Map([
      ['main.adoc', 'include::p.adoc[]\n'.repeat(200)],
      ['p.adoc', 'include::q.adoc[]\n'.repeat(50)],
      ['q.adoc', 'Q\n'],
    ]);
    expect(graphOf(files).withinIncludeLimits).toBe(false);
  });

  test('includes that take more characters between them than the render does not', () => {
    const files = new Map([['main.adoc', 'include::big.adoc[]\n'.repeat(3)], ['big.adoc', 'x'.repeat(MAX_INCLUDED_CHARACTERS / 2)]]);
    expect(graphOf(files).withinIncludeLimits).toBe(false);
  });

  test('a file a cycle cut short counts in full when another path reaches it', () => {
    // The render reaches `x.adoc` twice, through main and through `b.adoc`, and includes `c.adoc` both
    // times; inside `x.adoc`, `b.adoc` stops at the cycle back to it, which a path from main does not.
    const files = new Map([
      ['main.adoc', 'include::x.adoc[]\ninclude::b.adoc[]\n'],
      ['x.adoc', 'include::b.adoc[]\ninclude::c.adoc[]\n'],
      ['b.adoc', 'include::x.adoc[]\n'],
      ['c.adoc', 'c'.repeat(MAX_INCLUDED_CHARACTERS / 2 + 10)],
    ]);
    expect(graphOf(files).withinIncludeLimits).toBe(false);
  });

  test('an include the render refuses as a cycle costs nothing', () => {
    // Each file is longer than half the limit, so counting the cycle back to `main.adoc` would pass it.
    const files = new Map([
      ['main.adoc', `include::a.adoc[]\n${'m'.repeat(MAX_INCLUDED_CHARACTERS / 2)}`],
      ['a.adoc', `include::main.adoc[]\n${'a'.repeat(MAX_INCLUDED_CHARACTERS / 2 + 10)}`],
    ]);
    expect(graphOf(files).withinIncludeLimits).toBe(true);
  });

  test('includes count the part they take, not the whole file', () => {
    const big = `// tag::snippet[]\nputs 1\n// end::snippet[]\n${'x'.repeat(MAX_INCLUDED_CHARACTERS / 2)}\n`;
    const files = new Map([['main.adoc', 'include::big.adoc[tag=snippet]\n'.repeat(3)], ['big.adoc', big]]);
    expect(graphOf(files).withinIncludeLimits).toBe(true);
  });

  test('includes nested deeper than the render follows do not', () => {
    const files = new Map(Array.from({ length: MAX_INCLUDE_DEPTH + 2 }, (_, index) => [
      index === 0 ? 'main.adoc' : `f${String(index)}.adoc`,
      `include::f${String(index + 1)}.adoc[]\n`,
    ]));
    expect(graphOf(files).withinIncludeLimits).toBe(false);
  });
});

describe('resolveRenderedPositionsAt past the characters the render includes', () => {
  test('applies nothing from an include the render refuses for its size, as the render does', () => {
    const main = 'include::big.adoc[]\ninclude::big.adoc[]\ninclude::dirs.adoc[]\nimage::x.png[]\n';
    const files = new Map([['big.adoc', 'x'.repeat(MAX_INCLUDED_CHARACTERS / 2)], ['dirs.adoc', ':imagesdir: img\n']]);
    const [position] = resolveRenderedPositionsAt(main, [main.indexOf('image::')], {
      includes: { fileId: 'main.adoc', readContent: (id) => files.get(id) ?? null, resolveInclude: (_from, target) => target },
    });
    expect(position.scope.has('imagesdir')).toBe(false);
    expect(position.complete).toBe(true);
  });
});

/**
 * The files the include graph reaches from a main file that may include `a.adoc`.
 *
 * @param main - The main file's text.
 * @returns The reached file ids, in walk order.
 */
function reachedFrom(main: string): string[] {
  const files = new Map([['main.adoc', main], ['a.adoc', 'A\n']]);
  return buildIncludeGraphWithInheritance('main.adoc', (id) => files.get(id) ?? null, (_from, target) => target).tree.nodes;
}

describe('the include graph reads directives where the preprocessor does', () => {

  test('a region a listing block opens gates the include below it', () => {
    expect(reachedFrom('----\nifdef::nope[]\n----\ninclude::a.adoc[]\nendif::[]\n')).toEqual(['main.adoc']);
  });

  test('a directive inside a comment block opens nothing', () => {
    expect(reachedFrom('////\nifdef::nope[]\n////\ninclude::a.adoc[]\n')).toEqual(['main.adoc', 'a.adoc']);
  });
});
