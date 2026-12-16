import type { GitStatusDto } from '@asciidocollab/shared';
import {
  buildChangeTree,
  CHANGE_KIND_STYLES,
  folderSelection,
  pathsUnder,
  toChangeEntries,
  visibleRows,
  type ChangeEntry,
} from '@/components/git/pending-changes-model';

function status(overrides: Partial<GitStatusDto>): GitStatusDto {
  return {
    branch: 'main',
    syncStatus: 'UP_TO_DATE',
    ahead: 0,
    behind: 0,
    lastSyncAt: null,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
    ...overrides,
  };
}

describe('toChangeEntries', () => {
  test('classifies every bucket into one kind per path, sorted by path', () => {
    const entries = toChangeEntries(
      status({
        staged: [
          { path: 'b.adoc', changeType: 'added' },
          { path: 'new.adoc', previousPath: 'old.adoc', changeType: 'renamed' },
          { path: 'copy.adoc', previousPath: 'source.adoc', changeType: 'copied' },
          { path: 'gone.adoc', changeType: 'removed' },
        ],
        unstaged: [{ path: 'a.adoc', changeType: 'modified' }],
        untracked: [{ path: 'notes.adoc', changeType: 'added' }],
        conflicted: [{ path: 'clash.adoc', changeType: 'modified' }],
      }),
    );

    expect(entries).toEqual([
      { path: 'a.adoc', kind: 'modified' },
      { path: 'b.adoc', kind: 'added' },
      { path: 'copy.adoc', previousPath: 'source.adoc', kind: 'copied' },
      { path: 'gone.adoc', kind: 'deleted' },
      { path: 'new.adoc', previousPath: 'old.adoc', kind: 'renamed' },
      { path: 'notes.adoc', kind: 'untracked' },
    ]);
  });

  test('a file staged and then edited again is listed once, by what it is relative to the last commit', () => {
    const entries = toChangeEntries(
      status({
        staged: [{ path: 'fresh.adoc', changeType: 'added' }],
        unstaged: [{ path: 'fresh.adoc', changeType: 'modified' }],
      }),
    );

    expect(entries).toEqual([{ path: 'fresh.adoc', kind: 'added' }]);
  });
});

describe('CHANGE_KIND_STYLES', () => {
  test('gives every kind a distinct letter, so colour is never the only cue', () => {
    const letters = Object.values(CHANGE_KIND_STYLES).map((style) => style.letter);
    expect(new Set(letters).size).toBe(letters.length);
    expect(CHANGE_KIND_STYLES.added.letter).toBe('A');
    expect(CHANGE_KIND_STYLES.modified.letter).toBe('M');
    expect(CHANGE_KIND_STYLES.deleted.letter).toBe('D');
    expect(CHANGE_KIND_STYLES.renamed.letter).toBe('R');
    expect(CHANGE_KIND_STYLES.copied.letter).toBe('C');
    expect(CHANGE_KIND_STYLES.untracked.letter).toBe('U');
  });

  test('colours come from design tokens only', () => {
    for (const style of Object.values(CHANGE_KIND_STYLES)) {
      expect(style.className).toMatch(/var\(--[a-z-]+\)|text-destructive|text-primary|text-muted-foreground/);
      expect(style.className).not.toMatch(/#[0-9a-f]{3,6}|rgb\(|-(red|green|blue|amber|violet|emerald)-\d/);
    }
  });
});

const ENTRIES: ChangeEntry[] = [
  { path: 'book/ch1/intro.adoc', kind: 'modified' },
  { path: 'book/ch1/images/fig.png', kind: 'added' },
  { path: 'book/ch2.adoc', kind: 'untracked' },
  { path: 'README.adoc', kind: 'deleted' },
];

describe('buildChangeTree', () => {
  test('nests files under their folders, folders first, each folder counting the files beneath it', () => {
    const tree = buildChangeTree(ENTRIES);

    expect(tree.map((node) => node.name)).toEqual(['book', 'README.adoc']);
    const book = tree[0];
    expect(book.type === 'folder' && book.fileCount).toBe(3);
    expect(book.type === 'folder' && book.children.map((node) => node.name)).toEqual(['ch1', 'ch2.adoc']);
  });

  test('builds a tree of 20000 files quickly (no quadratic pass over the entries)', () => {
    const many: ChangeEntry[] = Array.from({ length: 20_000 }, (_, index) => ({
      path: `dir${index % 50}/sub${index % 7}/file-${index}.adoc`,
      kind: 'modified',
    }));
    const started = performance.now();
    const tree = buildChangeTree(many);
    const elapsed = performance.now() - started;

    expect(tree).toHaveLength(50);
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('visibleRows', () => {
  test('lists folders and files depth-first, skipping the contents of a collapsed folder', () => {
    const tree = buildChangeTree(ENTRIES);

    expect(visibleRows(tree, new Set()).map((row) => `${row.depth}:${row.node.name}`)).toEqual([
      '0:book',
      '1:ch1',
      '2:images',
      '3:fig.png',
      '2:intro.adoc',
      '1:ch2.adoc',
      '0:README.adoc',
    ]);
    expect(visibleRows(tree, new Set(['book/ch1'])).map((row) => row.node.name)).toEqual([
      'book',
      'ch1',
      'ch2.adoc',
      'README.adoc',
    ]);
  });
});

describe('folder selection', () => {
  test('a folder is checked, unchecked or mixed by the files beneath it', () => {
    const tree = buildChangeTree(ENTRIES);
    const book = tree[0];
    if (book.type !== 'folder') throw new Error('expected a folder');

    expect(folderSelection(book, new Set(pathsUnder(book)))).toBe('all');
    expect(folderSelection(book, new Set())).toBe('none');
    expect(folderSelection(book, new Set(['book/ch2.adoc']))).toBe('some');
    expect(pathsUnder(book).toSorted()).toEqual(['book/ch1/images/fig.png', 'book/ch1/intro.adoc', 'book/ch2.adoc']);
  });
});
