// Tests for assembleOutline (feature 032)
import { assembleOutline } from '@/lib/outline/assemble-outline';

function makeReader(files: Record<string, string>) {
  return (path: string): string | null => files[path] ?? null;
}

function makeFileIdForPath(map: Record<string, string>) {
  return (path: string): string => map[path] ?? path;
}

/** The titles the outline of a project of one file lists. */
const titlesOf = (content: string, scopePreference: 'full' | 'current') => assembleOutline({
  rootPath: 'main.adoc',
  openFilePath: 'main.adoc',
  openFileId: 'id-main',
  readFile: makeReader({ 'main.adoc': content }),
  fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
  scopePreference,
}).entries.map((entry) => entry.title);

describe('assembleOutline — scope=current (feature 032)', () => {
  test('returns current-file entries and scope=current when scopePreference is "current"', () => {
    const files = {
      'main.adoc': '= Doc\n\n== Section One\n\ninclude::ch.adoc[]\n',
      'ch.adoc': '== Section Two\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'current',
    });
    expect(result.scope).toBe('current');
    expect(result.entries.every((entry) => entry.sourceFileId === 'id-main')).toBe(true);
    // Should have titles from main.adoc only, not ch.adoc
    const titles = result.entries.map((entry) => entry.title);
    expect(titles).toContain('Doc');
    expect(titles).toContain('Section One');
    expect(titles).not.toContain('Section Two');
  });

  test('returns scope=current and no entries for an unreadable open file', () => {
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'open.adoc',
      openFileId: 'id-open',
      readFile: () => null,
      fileIdForPath: () => 'x',
      scopePreference: 'current',
    });
    expect(result.scope).toBe('current');
    expect(result.entries).toEqual([]);
  });
});

describe('assembleOutline — effective-scope fallbacks (feature 032)', () => {
  test('falls back to current when rootPath is null (no main document)', () => {
    const files = { 'open.adoc': '== Only This\n' };
    const result = assembleOutline({
      rootPath: null,
      openFilePath: 'open.adoc',
      openFileId: 'id-open',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'open.adoc': 'id-open' }),
      scopePreference: 'full',
    });
    expect(result.scope).toBe('current');
    expect(result.rootFileId).toBeNull();
    expect(result.entries.map((entry) => entry.title)).toContain('Only This');
  });

  test('falls back to current when open file is not reachable from root', () => {
    const files = {
      'main.adoc': '= Root\n\n== Root Section\n',
      'unrelated.adoc': '== Unrelated\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'unrelated.adoc',
      openFileId: 'id-unrelated',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'unrelated.adoc': 'id-unrelated' }),
      scopePreference: 'full',
    });
    expect(result.scope).toBe('current');
    expect(result.entries.map((entry) => entry.title)).toContain('Unrelated');
    expect(result.entries.map((entry) => entry.title)).not.toContain('Root Section');
  });
});

describe('assembleOutline — full scope with provenance (feature 032)', () => {
  test('full scope: entries contain provenance fields (sourceFileId, sourcePath, sourceLine)', () => {
    const files = {
      'main.adoc': '= Title\n\n== Main Section\n\ninclude::ch.adoc[]\n',
      'ch.adoc': '== Child Section\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'full',
    });
    expect(result.scope).toBe('full');
    const mainEntries = result.entries.filter((entry) => entry.sourceFileId === 'id-main');
    const childEntries = result.entries.filter((entry) => entry.sourceFileId === 'id-ch');
    expect(mainEntries.length).toBeGreaterThan(0);
    expect(childEntries.length).toBeGreaterThan(0);
    for (const entry of result.entries) {
      expect(entry.sourcePath).toBeDefined();
      expect(entry.sourceLine).toBeDefined();
      expect(typeof entry.sourceLine).toBe('number');
      expect(entry.sourceLine).toBeGreaterThanOrEqual(1);
    }
  });

  test('full scope: entries in assembled document order (seamless, no per-file grouping)', () => {
    const files = {
      'main.adoc': '= Title\n\n== First\n\ninclude::ch.adoc[]\n\n== Third\n',
      'ch.adoc': '== Second\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'full',
    });
    const titles = result.entries.map((entry) => entry.title);
    expect(titles.indexOf('First')).toBeLessThan(titles.indexOf('Second'));
    expect(titles.indexOf('Second')).toBeLessThan(titles.indexOf('Third'));
  });

  test('isOpenFile is true for entries from the open file, false for others', () => {
    const files = {
      'main.adoc': '= Title\n\n== Main Section\n\ninclude::ch.adoc[]\n',
      'ch.adoc': '== Child Section\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'full',
    });
    for (const entry of result.entries) {
      expect(entry.isOpenFile).toBe(entry.sourceFileId === 'id-main');
    }
  });

  test('sourceLine in provenance is the 1-based line within the source file (not the assembled line)', () => {
    const files = {
      // blank line before heading so the paragraph-absorption rule does not swallow it
      'main.adoc': '= Title\n\ninclude::ch.adoc[]\n',
      'ch.adoc': 'First line\n\n== Child Heading\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'full',
    });
    const childHeading = result.entries.find((entry) => entry.title === 'Child Heading');
    expect(childHeading).toBeDefined();
    // In ch.adoc, "== Child Heading" is on line 3 (after the blank line on line 2)
    expect(childHeading!.sourceLine).toBe(3);
    expect(childHeading!.sourceFileId).toBe('id-ch');
  });

  test('inactive-conditional headings are excluded from the assembled outline', () => {
    const files = {
      'main.adoc': 'ifdef::never[]\n== Hidden\nendif::[]\n\n== Visible\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    const titles = result.entries.map((entry) => entry.title);
    expect(titles).not.toContain('Hidden');
    expect(titles).toContain('Visible');
  });

  test('resolves a {attr} heading title against an earlier attribute definition', () => {
    const files = {
      'main.adoc': '= Book\n:productName: Acme\n\n== {productName} Guide\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    expect(result.entries.map((entry) => entry.title)).toContain('Acme Guide');
  });

  test('a :name: line inside a verbatim/listing block is NOT treated as an attribute definition', () => {
    const files = {
      // `:productName: Acme` sits inside a listing block, so per AsciiDoc it is literal text and must
      // not define `productName`; the later `{productName}` heading title stays unresolved.
      'main.adoc': '= Book\n\n----\n:productName: Acme\n----\n\n== {productName} Guide\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    const titles = result.entries.map((entry) => entry.title);
    expect(titles).toContain('{productName} Guide');
    expect(titles).not.toContain('Acme Guide');
  });

  test('a :name: line in the middle of a paragraph is text, and changes no title below it', () => {
    const files = { 'main.adoc': 'Text\n:product: Bar\n\n== About {product}\n\n:product: Foo\n\nText\n:product: Bar\n\n== More about {product}\n' };
    const result = assembleOutline({
      openFileId: 'f-main',
      openFilePath: 'main.adoc',
      rootPath: 'main.adoc',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'f-main' }),
      scopePreference: 'full',
    });
    expect(result.entries.map((entry) => entry.title)).toEqual(['About {product}', 'More about Foo']);
  });

  test.each(['full', 'current'] as const)('a title follows the attribute a conditional on one line sets above it, in the %s outline', (scopePreference) => {
    const files = { 'main.adoc': 'ifndef::product[:product: Foo]\nifndef::product[:product: Bar]\n\n== About {product}\n\nifdef::product[:product: Baz]\n\n== More about {product}\n' };
    const result = assembleOutline({
      openFileId: 'f-main',
      openFilePath: 'main.adoc',
      rootPath: 'main.adoc',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'f-main' }),
      resolvedScope: new Map([['product', 'Baz']]),
      scopePreference,
    });
    expect(result.entries.map((entry) => entry.title)).toEqual(['About Foo', 'More about Baz']);
  });

  test('unresolved includes are passed through in AssembledOutline.unresolved', () => {
    const files = {
      'main.adoc': '= Title\n\ninclude::missing.adoc[]\n\n== After\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    expect(result.unresolved.length).toBeGreaterThan(0);
    expect(result.unresolved[0].target).toBe('missing.adoc');
    // The rest of the outline should still be present (graceful degradation)
    expect(result.entries.map((entry) => entry.title)).toContain('After');
  });

  test('cycle-safe: cyclic includes terminate without hanging', () => {
    const files = {
      'a.adoc': '== A\ninclude::b.adoc[]\n',
      'b.adoc': '== B\ninclude::a.adoc[]\n',
    };
    const result = assembleOutline({
      rootPath: 'a.adoc',
      openFilePath: 'a.adoc',
      openFileId: 'id-a',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'a.adoc': 'id-a', 'b.adoc': 'id-b' }),
      scopePreference: 'full',
    });
    expect(result.unresolved.some((u) => u.reason === 'cycle')).toBe(true);
    expect(result.entries.length).toBeGreaterThan(0);
  });
});

describe('assembleOutline — attribute definitions in document order', () => {
  test('resolves a title against the value in effect at that point', () => {
    const files = {
      'main.adoc': '= Doc\n:product: Acme\n\n== {product} Guide\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
    });
    expect(result.entries.map((entry) => entry.title)).toContain('Acme Guide');
  });

  test('stops resolving a title once the attribute is unset', () => {
    const files = {
      'main.adoc': '= Doc\n:product: Acme\n\n== {product} One\n\n:product!:\n\n== {product} Two\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
    });
    const titles = result.entries.map((entry) => entry.title);
    expect(titles).toContain('Acme One');
    expect(titles).toContain('{product} Two');
  });

  test('treats a valueless attribute definition as an empty value', () => {
    const files = {
      'main.adoc': '= Doc\n:draft:\n\n== {draft}Notes\n',
    };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
    });
    expect(result.entries.map((entry) => entry.title)).toContain('Notes');
  });
});

/** Loads assembleOutline against a stubbed assembler returning exactly `result`. */
function loadOutlineWith(result: unknown) {
  jest.resetModules();
  jest.doMock('@/workers/assemble-includes', () => ({ assembleIncludes: () => result }));
  return require('@/lib/outline/assemble-outline').assembleOutline;
}

describe('assembleOutline — degraded assembly results', () => {
  afterEach(() => {
    jest.dontMock('@/workers/assemble-includes');
    jest.resetModules();
  });

  test('falls back to the current file when the assembler returns no source map', () => {
    const assemble = loadOutlineWith({ content: '= Doc\n\n== Section\n', unresolved: [] });
    const files = { 'main.adoc': '= Doc\n\n== Section\n' };
    const result = assemble({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    expect(result.scope).toBe('current');
    expect(result.rootFileId).toBeNull();
  });

  test('attributes a heading past the end of the source map to the open file', () => {
    const assemble = loadOutlineWith({
      content: '= Doc\n\n== Beyond The Map\n',
      unresolved: [],
      // Deliberately shorter than the assembled content: assembled line 3 has no provenance.
      sourceMap: { lineToSource: [{ path: 'main.adoc', sourceLine: 1 }] },
    });
    const files = { 'main.adoc': '= Doc\n\n== Beyond The Map\n' };
    const result = assemble({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'full',
    });
    expect(result.scope).toBe('full');
    const beyond = result.entries.find((entry: { title: string }) => entry.title === 'Beyond The Map');
    expect(beyond).toMatchObject({
      sourceFileId: 'id-main',
      sourcePath: 'main.adoc',
      sourceLine: 3,
      isOpenFile: true,
    });
  });
});

test('assembleOutline lists a two-line title and reads the entries under it, its underline being no fence', () => {
  const result = assembleOutline({
    rootPath: null,
    openFilePath: 'open.adoc',
    openFileId: 'id-open',
    readFile: makeReader({ 'open.adoc': 'Three\n-----\n\n:name: Tide\n\n## The {name}\n' }),
    fileIdForPath: makeFileIdForPath({ 'open.adoc': 'id-open' }),
    scopePreference: 'current',
  });
  expect(result.entries.map(({ title }) => title)).toEqual(['Three', 'The Tide']);
});

describe('assembleOutline levels headings by the regions it keeps them by', () => {
  test('a :leveloffset: in a region its scope closes moves no heading', () => {
    const files = { 'main.adoc': '= Doc\n\nifdef::print-only[]\n:leveloffset: +1\nendif::[]\n\n== After\n' };
    const result = assembleOutline({
      rootPath: null,
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
    });
    expect(result.entries.find((entry) => entry.title === 'After')?.level).toBe(1);
  });

  test.each([
    ['the HTML renderer opens', 'ifdef::backend-html5[]', undefined],
    ['the math default opens', 'ifdef::stem[]', undefined],
    ['a project render option opens', 'ifeval::["{doctype}" == "book"]', new Map([['backend-html5', ''], ['doctype', 'book']])],
  ])('a :leveloffset: in a region %s moves the headings below it, and its headings stay', (_case, opener, gatingAttributes) => {
    const files = { 'main.adoc': `= Doc\n\n${opener}\n:leveloffset: +1\n\n== Inside\nendif::[]\n\n== After\n` };
    const result = assembleOutline({
      rootPath: null,
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
      gatingAttributes,
    });
    expect(result.entries.map((entry) => [entry.title, entry.level])).toEqual([['Doc', 0], ['Inside', 2], ['After', 2]]);
  });

  test('a book doctype the file inherits keeps the book region\'s headings and drops the article region\'s', () => {
    const files = { 'main.adoc': '= Doc\n\nifdef::doctype-book[]\n== Part\nendif::[]\n\nifdef::doctype-article[]\n== Intro\nendif::[]\n' };
    const result = assembleOutline({
      rootPath: null,
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
      inheritedAttributes: new Map([['doctype', 'book']]),
    });
    expect(result.entries.map((entry) => entry.title)).toEqual(['Doc', 'Part']);
  });

  test.each([
    ['shows a chapter a region the HTML renderer opens includes', 'ifdef::backend-html5[]', ['Doc', 'Chapter']],
    ['leaves out a chapter a region the HTML renderer closes includes', 'ifndef::backend-html5[]', ['Doc']],
  ])('the full outline %s', (_case, opener, titles) => {
    const files = { 'main.adoc': `= Doc\n\n${opener}\ninclude::chapter.adoc[]\nendif::[]\n`, 'chapter.adoc': '== Chapter\n' };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'chapter.adoc': 'id-chapter' }),
      scopePreference: 'full',
    });
    expect(result.entries.map((entry) => entry.title)).toEqual(titles);
  });

  test('a region is decided where it opens, not by what the file sets below it', () => {
    const files = { 'main.adoc': '= Doc\n\nifndef::draft[]\n:leveloffset: +1\nendif::[]\n\n== A\n\n:draft:\n' };
    const result = assembleOutline({
      rootPath: null,
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main' }),
      scopePreference: 'current',
      resolvedScope: new Map([['draft', '']]),
    });
    expect(result.entries.map((entry) => [entry.title, entry.level])).toEqual([['Doc', 0], ['A', 2]]);
  });

  test.each(['full', 'current'] as const)('a listing opened once per output hides no title below it, in the %s outline', (scope) => {
    const listing = 'ifdef::backend-pdf[]\n[source]\n----\nendif::[]\nifndef::backend-pdf[]\n[source,ruby]\n----\nendif::[]\n:v: code\n----\n';
    expect(titlesOf(`= Doc\n\n:v: 1\n\n${listing}\n== A {v}\n\n:v: 2\n\n== B {v}\n`, scope)).toEqual(['Doc', 'A 1', 'B 2']);
  });

  test.each([
    ['a Markdown code block', '```adoc\n:v: 2\n```'],
    ['an open block styled as a comment', '[comment]\n--\n:v: 2\n--'],
    ['a paragraph styled as a comment', '[comment]\nNote\n:v: 2'],
    ['a listing', '----\n:v: 2\n----'],
  ])('an attribute entry in %s changes no title below it', (_which, block) => {
    expect(titlesOf(`= Doc\n\n:v: 1\n\n${block}\n\n== A {v}\n`, 'full')).toEqual(['Doc', 'A 1']);
  });

  test('the outline knows the attributes set below a two-line title right under a section title', () => {
    expect(titlesOf('== A\nTitle\n-----\n:name: x\n\n== In {name}\n', 'full')).toEqual(['A', 'Title', 'In x']);
  });

  test('the outline reads no directive in an open block styled as a comment', () => {
    expect(titlesOf('[comment]\n--\nifdef::nope[]\n--\n\nendif::[]\n\n== After\n', 'full')).toEqual(['After']);
  });

  test('a file that goes on with the header of the one above it sets what the header does', () => {
    const files = { 'main.adoc': '= Guide\ninclude::h.adoc[]\n', 'h.adoc': 'Jane Doe <jane@x.org>\n:flag: 1\n\nifdef::flag[]\n== With {flag}\nendif::[]\n' };
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'h.adoc',
      openFileId: 'id-h',
      readFile: makeReader(files),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'h.adoc': 'id-h' }),
      scopePreference: 'current',
    });
    expect(result.entries.map((entry) => entry.title)).toEqual(['With 1']);
  });

  test.each([
    ['= Book\nAna Rita\ninclude::ch.adoc[leveloffset=+1]\n', '= Chapter\n\n== Sub\n', [['Book', 0], ['Chapter', 1], ['Sub', 2]]],
    ['= Book\nAna Rita\nv1.0\ninclude::ch.adoc[]\n', '== Chapter\n', [['Book', 0], ['Chapter', 1]]],
    ['= Book\n\nText\ninclude::ch.adoc[]\n\n== After\n', '\n:leveloffset: +1\n', [['Book', 0], ['After', 2]]],
  ])('the full outline levels what an include brings right under the header or a paragraph, in %j', (main, chapter, expected) => {
    const result = assembleOutline({
      rootPath: 'main.adoc',
      openFilePath: 'main.adoc',
      openFileId: 'id-main',
      readFile: makeReader({ 'main.adoc': main, 'ch.adoc': chapter }),
      fileIdForPath: makeFileIdForPath({ 'main.adoc': 'id-main', 'ch.adoc': 'id-ch' }),
      scopePreference: 'full',
    });
    expect(result.entries.map(({ title, level }) => [title, level])).toEqual(expected);
  });

  test.each(['full', 'current'] as const)('the %s outline lists a heading its condition keeps on one line, without the directive', (scope) => {
    const content = '= Doc\n:draft:\n:v: 2\n\nifdef::draft[== Draft {v}]\n\nText\n\nifndef::draft[== Released]\n\nifdef::nope[]\nifdef::draft[== Skipped]\nendif::[]\n';
    expect(titlesOf(content, scope)).toEqual(['Doc', 'Draft 2']);
  });
});
