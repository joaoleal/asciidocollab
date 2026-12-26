import type { EditorView } from '@codemirror/view';
import { readStructure } from '@asciidocollab/asciidoc-core';
import { asciidocDiagnosticsSource, computeDiagnostics } from '@/lib/codemirror/asciidoc-diagnostics';
import { buildProjectSymbolIndex, makeIncludeResolver } from '@/lib/codemirror/asciidoc-symbol-index';
import { readOptionsFor } from '@/lib/codemirror/read-options';

function indexFor(files: Record<string, { path: string; content: string }>, root: string) {
  const pathToId = Object.fromEntries(Object.entries(files).map(([id, f]) => [f.path, id]));
  return buildProjectSymbolIndex(
    root,
    (id) => files[id]?.content ?? null,
    makeIncludeResolver((id) => files[id]?.path ?? null, (p) => pathToId[p] ?? null),
  );
}

/** The blocks reported as never closed, each as `LINE FENCE`. */
function unclosedIn(content: string, others: Record<string, { path: string; content: string }> = {}, file = 'a', root = 'a'): string[] {
  const index = indexFor({ ...others, [file]: { path: `${file}.adoc`, content } }, root);
  return computeDiagnostics(index, file, content)
    .filter(({ code }) => code === 'unterminated-block')
    .map(({ message, range }) => {
      const fence = content.slice(range.from, range.to);
      expect(message).toBe(`Unterminated block: ${fence}`);
      return `${content.slice(0, range.from).split('\n').length} ${fence}`;
    });
}

/** A main file that sets some attributes and includes `ch.adoc`. */
const mainFileWith = (entries: string) => ({ main: { path: 'main.adoc', content: `= Book\n${entries}\ninclude::ch.adoc[]\n` } });
const including = (options: string) => ({ main: { path: 'main.adoc', content: `= Book\n\ninclude::ch.adoc[${options}]\n` } });

describe('computeDiagnostics', () => {
  test('flags an unknown xref', () => {
    const content = 'See <<missing>>.\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    const codes = computeDiagnostics(index, 'a', content).map((d) => d.code);
    expect(codes).toContain('unknown-xref');
  });

  test('does not flag a resolvable xref', () => {
    const content = '[[here]]\n== Here\n\nSee <<here>>.\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'unknown-xref')).toBe(false);
  });

  test('an xref in a chapter resolves to a bibliography entry in the main file', () => {
    const chapter = 'As <<okafor2021>> and <<haldane2019>> show.\n';
    const files = {
      guide: {
        path: 'guide.adoc',
        content: '= Guide\n\ninclude::chapters/one.adoc[]\n\n[bibliography]\n== References\n\n* [[[okafor2021,1]]] C. Okafor.\n* [[[haldane2019,2]]] R. Haldane.\n',
      },
      one: { path: 'chapters/one.adoc', content: chapter },
    };
    const index = indexFor(files, 'guide');
    expect(computeDiagnostics(index, 'one', chapter).filter((d) => d.code === 'unknown-xref')).toEqual([]);
  });

  test('a brace group in an inline formula or a passthrough is not an undefined attribute', () => {
    const content = 'The mean stem:[\\bar{t}] is kept, and `+{date}+` is written as is.\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).filter((d) => d.code === 'undefined-attribute')).toEqual([]);
  });

  test('flags an undefined attribute but allows built-ins', () => {
    const content = 'Value {nope} and {toc}.\n:defined: x\nUse {defined}.\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    const flagged = computeDiagnostics(index, 'a', content)
      .filter((d) => d.code === 'undefined-attribute')
      .map((d) => d.message.replace('Undefined attribute: ', ''));
    expect(flagged).toContain('nope');
    expect(flagged).not.toContain('toc'); // built-in
    expect(flagged).not.toContain('defined'); // defined earlier in the doc
  });

  test('flags a duplicate id', () => {
    const content = '[[dup]]\nA\n\n[[dup]]\nB\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'duplicate-id')).toBe(true);
  });

  test('does not flag a heading that a conditional on its line may leave out', () => {
    const content = 'ifdef::book[== Install]\nifndef::book[=== Install]\n\nRun.\n\n== Use\n\n== Use\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).filter((d) => d.code === 'duplicate-id').map((d) => d.message)).toEqual([
      'Duplicate id: _use', 'Duplicate id: _use',
    ]);
  });

  test('does not flag same-text headings when an explicit id disambiguates them', () => {
    const content = '====== Section 2.222\n\n== Section 3\n\n[#install-guide]\n====== Section 2.222\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'duplicate-id')).toBe(false);
  });

  test('flags an unresolved include', () => {
    const content = 'include::nope.adoc[]\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'unresolved-include')).toBe(true);
  });

  test('an unresolved include in a listing says how to show the directive itself', () => {
    const content = '----\ninclude::part.adoc[]\n----\n\n----\n\\include::part.adoc[]\n----\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).map(({ message }) => message)).toEqual([
      String.raw`Unresolved include: part.adoc. To show the directive itself, write \include::.`,
    ]);
  });

  test('resolves an include whose target uses an attribute reference', () => {
    const files = {
      a: { path: 'a.adoc', content: ':partsdir: parts\n\ninclude::{partsdir}/intro.adoc[]\n' },
      b: { path: 'parts/intro.adoc', content: '== Intro\n' },
    };
    const index = indexFor(files, 'a');
    expect(computeDiagnostics(index, 'a', files.a.content).some((d) => d.code === 'unresolved-include')).toBe(false);
  });

  test('flags an include whose attribute is undefined', () => {
    const content = 'include::{missing}/intro.adoc[]\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'unresolved-include')).toBe(true);
  });

  test('flags an unterminated block', () => {
    const content = '----\ncode without a closing fence\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'unterminated-block')).toBe(true);
  });

  test('a balanced block is not flagged', () => {
    const content = '----\ncode\n----\n';
    const index = indexFor({ a: { path: 'a.adoc', content } }, 'a');
    expect(computeDiagnostics(index, 'a', content).some((d) => d.code === 'unterminated-block')).toBe(false);
  });

  test.each([
    ['a longer line of dashes in a listing', '----\nname\n-------\nAda\n----\n'],
    ['a line of dashes in a source paragraph', '[source]\nname\n-------\nAda\n\nText\n'],
    ['fences in a comment block', '////\n----\n====\n////\n'],
    ['a title underlined with dashes', 'Title\n-----\n\nText\n'],
    ['a fence below a cell, which the table ends', '|===\n|a\n\n....\n|===\n'],
    ['a listing whose first fence depends on a condition', 'ifdef::x[]\n[source,ruby]\n----\nendif::[]\nifndef::x[]\n[source]\n----\nendif::[]\ncode\n----\n'],
    ['a block that opens and closes under the same condition', 'ifdef::x[]\n====\nendif::[]\ntext\nifdef::x[]\n====\nendif::[]\n'],
  ])('does not flag %s', (_, content) => {
    expect(unclosedIn(content)).toEqual([]);
  });

  test.each([
    ['----\ncode\n', ['1 ----']], ['text\n\n|===\n|a\n', ['3 |===']], ['```ruby\nputs 1\n', ['1 ```ruby']], ['--\na\n', ['1 --']], ['====\n----\nx\n====\n', ['2 ----']],
    ['* a\n+\n----\nx\n', ['3 ----']], ['|===\na|b\n\n----\nc\n|===\n', ['4 ----']],
  ])('flags each block of %j that is never closed', (content, expected) => {
    expect(unclosedIn(content)).toEqual(expected);
  });

  test('flags a block that is never closed in a region the preview leaves out', () => {
    expect(unclosedIn('ifdef::backend-pdf[]\n----\ncode\nendif::[]\n\nText\n')).toEqual(['2 ----']);
  });

  test('knows a block that an included file closes', () => {
    const others = { b: { path: 'b.adoc', content: 'code\n----\n' }, c: { path: 'c.adoc', content: '----\ncode\n' } };
    expect(unclosedIn('----\ninclude::b.adoc[]\n\nText\n', others)).toEqual([]);
    // The one in the included file is flagged there.
    expect(unclosedIn('include::c.adoc[]\n\nText\n', others)).toEqual([]);
  });

  test('reads a chapter with the attributes the main file gives it', () => {
    const chapter = 'ifdef::code[]\n----\nendif::[]\ncode\nifdef::print[]\n----\nendif::[]\n';
    expect(unclosedIn(chapter, mainFileWith(':code:\n'), 'ch', 'main')).toEqual(['2 ----']);
    expect(unclosedIn(chapter, mainFileWith(':code:\n:print:\n'), 'ch', 'main')).toEqual([]);
  });

  test.each([
    ['a default the main file has unset', ':figure-caption!:\n', '', 'ifndef::figure-caption[]'],
    ['the title the preview always shows', '', ':showtitle!:\n:notitle:\n\n', 'ifdef::showtitle[]'],
    ['the page the preview puts nowhere', '', '', 'ifdef::embedded[]'],
  ])('decides a condition of a chapter by %s', (_, entries, start, condition) => {
    expect(unclosedIn(`${start}----\ncode\n${condition}\n----\nendif::[]\n`, mainFileWith(entries), 'ch', 'main')).toEqual([]);
  });

  test('takes no fence below an author line for unclosed in a document the main file shows in a listing', () => {
    const article = '= Article\nAna Rita\n:draft:\n\n----\ncode\nifdef::draft[]\n----\nendif::[]\n';
    expect(unclosedIn(article, { main: { path: 'main.adoc', content: '----\ninclude::article.adoc[]\n----\n' } }, 'article', 'main')).toEqual([]);
  });

  test('takes no fence below an author line for unclosed in a document the main file does not include', () => {
    const article = '= Article\nAna Rita\n:draft:\n\n----\ncode\nifdef::draft[]\n----\nendif::[]\n';
    expect(unclosedIn(article, mainFileWith(''), 'article', 'main')).toEqual([]);
  });

  test('reads the lines below the title of a chapter as its preview does', () => {
    const chapter = '= Installing\nAna Rita\n:draft:\n\n----\nsome code\nifdef::draft[]\n----\nendif::[]\n';
    expect(unclosedIn(chapter, including(''), 'ch', 'main')).toEqual([]);
    // Below a section the third line is text, so the entry in it sets nothing.
    expect(unclosedIn(chapter, including('leveloffset=1'), 'ch', 'main')).toEqual(['5 ----']);
  });

  test('does not go round files that include each other', () => {
    const others = { b: { path: 'b.adoc', content: 'include::a.adoc[]\ninclude::a.adoc[]\n' } };
    const content = 'include::b.adoc[]\ninclude::b.adoc[]\n\n----\ncode\n';
    const { file, resolveInclude } = readOptionsFor(indexFor({ ...others, a: { path: 'a.adoc', content } }, 'a'), 'a');
    const { events } = readStructure(content, { file, resolveInclude });
    expect(events.filter((event) => event.type === 'include').map(({ outcome }) => outcome)).toEqual(['read', 'missing', 'missing', 'read', 'missing', 'missing']);
    expect(unclosedIn(content, others)).toEqual(['4 ----']);
  });

  test('a duplicate id defined across two files is only flagged in the linted file', () => {
    // The same anchor id is defined in both files; computeDiagnostics for `a`
    // reports only `a`'s occurrence (the other file's duplicate is filtered out).
    const files = {
      a: { path: 'a.adoc', content: '[[dup]]\nA\ninclude::b.adoc[]\n' },
      b: { path: 'b.adoc', content: '[[dup]]\nB\n' },
    };
    const index = indexFor(files, 'a');
    const dupA = computeDiagnostics(index, 'a', files.a.content).filter((d) => d.code === 'duplicate-id');
    const dupB = computeDiagnostics(index, 'b', files.b.content).filter((d) => d.code === 'duplicate-id');
    expect(dupA).toHaveLength(1);
    expect(dupB).toHaveLength(1);
  });

  test('an unresolved include in another file is not attributed to the linted file', () => {
    // The root file `a` has the bad include; linting child `b` must not surface it.
    const files = {
      a: { path: 'a.adoc', content: 'include::ghost.adoc[]\ninclude::b.adoc[]\n' },
      b: { path: 'b.adoc', content: 'plain body\n' },
    };
    const index = indexFor(files, 'a');
    expect(computeDiagnostics(index, 'b', files.b.content).some((d) => d.code === 'unresolved-include')).toBe(false);
    expect(computeDiagnostics(index, 'a', files.a.content).some((d) => d.code === 'unresolved-include')).toBe(true);
  });
});

describe('readOptionsFor', () => {
  test('gives the text of an included file, and says where it is not there or not loaded yet', () => {
    const texts: Record<string, string> = { main: 'include::code.adoc[]\n', 'code.adoc': 'run\n' };
    const index = buildProjectSymbolIndex('main', (id) => texts[id] ?? null, (_from, target) => (target === 'gone.adoc' ? null : target));
    const resolve = readOptionsFor(index, 'main').resolveInclude;
    const open = new Set(['main']);
    expect(['code.adoc', 'gone.adoc', 'late.adoc', 'main'].map((target) => resolve?.(target, 'main', open))).toEqual([{ file: 'code.adoc', content: 'run\n' }, 'missing', 'unavailable', 'missing']);
  });
});

describe('buildProjectSymbolIndex activeFileId', () => {
  test('defaults activeFileId to the root file', () => {
    const index = indexFor({ a: { path: 'a.adoc', content: 'x\n' } }, 'a');
    expect(index.activeFileId).toBe('a');
  });

  test('records an explicit activeFileId distinct from the root', () => {
    const files = {
      main: { path: 'main.adoc', content: 'include::chapter.adoc[]\n' },
      chapter: { path: 'chapter.adoc', content: 'See <<ghost>>.\n' },
    };
    const pathToId = Object.fromEntries(Object.entries(files).map(([id, f]) => [f.path, id]));
    const index = buildProjectSymbolIndex(
      'main',
      (id) => files[id as keyof typeof files]?.content ?? null,
      makeIncludeResolver(
        (id) => files[id as keyof typeof files]?.path ?? null,
        (p) => pathToId[p] ?? null,
      ),
      'chapter',
    );
    expect(index.activeFileId).toBe('chapter');
  });
});

function fakeView(content: string): EditorView {
  return { state: { doc: { toString: () => content } } } as unknown as EditorView;
}

describe('asciidocDiagnosticsSource (open-file scope)', () => {
  test('lints the open file, not the configured main-file root', () => {
    // main.adoc (root) is valid; the open chapter.adoc has an unknown xref.
    const files = {
      main: { path: 'main.adoc', content: '[[intro]]\n== Intro\n\nSee <<intro>>.\ninclude::chapter.adoc[]\n' },
      chapter: { path: 'chapter.adoc', content: 'See <<ghost>>.\n' },
    };
    const pathToId = Object.fromEntries(Object.entries(files).map(([id, f]) => [f.path, id]));
    const index = buildProjectSymbolIndex(
      'main',
      (id) => files[id as keyof typeof files]?.content ?? null,
      makeIncludeResolver(
        (id) => files[id as keyof typeof files]?.path ?? null,
        (p) => pathToId[p] ?? null,
      ),
      'chapter',
    );
    const source = asciidocDiagnosticsSource(() => index);
    const messages = source(fakeView(files.chapter.content)).map((d) => d.message);
    expect(messages).toContain('Unknown cross-reference: ghost');
  });
});

describe('asciidocDiagnosticsSource current-file fallback', () => {
  test('with no cross-file index getter, lints the open document alone', () => {
    // The default getIndex returns null, so the source builds a current-file-only
    // index from the open buffer and still flags same-file issues.
    const source = asciidocDiagnosticsSource();
    const content = 'See <<ghost>>.\nUse {undef}.\n----\nunterminated\n';
    const messages = source(fakeView(content)).map((d) => d.message);
    expect(messages).toContain('Unknown cross-reference: ghost');
    expect(messages).toContain('Undefined attribute: undef');
    expect(messages.some((m) => m.startsWith('Unterminated block:'))).toBe(true);
  });

  test('says of no block that it is not closed where an include nobody has read yet could decide that', () => {
    const source = asciidocDiagnosticsSource();
    expect(source(fakeView('include::attributes.adoc[]\n\n----\ncode\nifdef::print[]\n----\nendif::[]\n')).map((d) => d.message)).not.toContain('Unterminated block: ----');
    expect(source(fakeView('include::attributes.adoc[]\n\n----\ncode\n')).map((d) => d.message)).toContain('Unterminated block: ----');
  });

  test('an explicit null-returning getter also uses the current-file fallback', () => {
    const source = asciidocDiagnosticsSource(() => null);
    const content = '[[a]]\nA\n\n[[a]]\nB\n';
    const codes = source(fakeView(content)).map((d) => d.severity);
    // duplicate-id is an error severity in the mapped lint diagnostic.
    expect(codes).toContain('error');
  });

  test('current-file fallback produces no diagnostics for a clean document', () => {
    const source = asciidocDiagnosticsSource();
    const content = '[[here]]\n== Here\n\nSee <<here>>.\n';
    expect(source(fakeView(content))).toEqual([]);
  });
});
