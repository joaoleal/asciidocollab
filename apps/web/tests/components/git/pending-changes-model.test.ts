import type { GitStatusDto } from '@asciidocollab/shared';
import {
  buildChangeTree,
  CHANGE_KIND_STYLES,
  distinguishingFolders,
  FILE_STATUS_STYLES,
  folderSelection,
  pathsUnder,
  toChangeEntries,
  treeOrder,
  visibleRows,
  type ChangeEntry,
  type FileListEntry,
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

  test('orders numbered files by number, the way the lists show them', () => {
    const entries = toChangeEntries(
      status({
        unstaged: [
          { path: 'page-1000.adoc', changeType: 'modified' },
          { path: 'page-10.adoc', changeType: 'modified' },
        ],
        untracked: [{ path: 'page-2.adoc', changeType: 'added' }],
      }),
    );

    expect(entries.map((entry) => entry.path)).toEqual(['page-2.adoc', 'page-10.adoc', 'page-1000.adoc']);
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
    expect(CHANGE_KIND_STYLES.untracked.letter).toBe('N');
  });

  test('colours come from design tokens only', () => {
    for (const style of Object.values(CHANGE_KIND_STYLES)) {
      expect(style.className).toMatch(/var\(--[a-z-]+\)|text-accent-foreground|text-muted-foreground/);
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

describe('a whole-folder entry (a path ending in /)', () => {
  const IGNORED: FileListEntry[] = [
    { path: 'node_modules/', kind: 'ignored' },
    { path: 'docs/build/', kind: 'ignored' },
    { path: 'docs/notes.log', kind: 'ignored' },
  ];

  test('is one leaf in the tree, under its parent folder, never expanded into its contents', () => {
    const tree = buildChangeTree(IGNORED);
    const rows = visibleRows(tree, new Set()).map((row) => `${row.depth}:${row.node.name}:${row.node.path}`);

    expect(rows).toEqual(['0:docs:docs', '1:build:docs/build/', '1:notes.log:docs/notes.log', '0:node_modules:node_modules/']);
    const nodeModules = tree.find((node) => node.path === 'node_modules/');
    expect(nodeModules?.type === 'file' && nodeModules.directory).toBe(true);
    const documents = tree[0];
    expect(documents.type === 'folder' && documents.fileCount).toBe(2);
  });

  test('sorts beside the folders of its level', () => {
    const tree = buildChangeTree<FileListEntry>([
      { path: 'a.log', kind: 'ignored' },
      { path: 'build/', kind: 'ignored' },
    ]);

    expect(tree.map((node) => node.name)).toEqual(['build', 'a.log']);
  });
});

describe('FILE_STATUS_STYLES', () => {
  test('covers every change kind plus ignored, conflicted and resolved, each with its own letter', () => {
    const letters = Object.values(FILE_STATUS_STYLES).map((style) => style.letter);
    expect(new Set(letters).size).toBe(letters.length);
    expect(FILE_STATUS_STYLES.modified).toBe(CHANGE_KIND_STYLES.modified);
    expect(FILE_STATUS_STYLES.ignored.label).toBe('Ignored');
    expect(FILE_STATUS_STYLES.conflicted.label).toBe('Conflicted');
    expect(FILE_STATUS_STYLES.resolved).toEqual({ letter: '✓', label: 'Resolved', className: 'text-[hsl(var(--success))]' });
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

describe('treeOrder', () => {
  test('orders the entries as the folder tree shows them: depth-first, folders before files, by name', () => {
    const entries: FileListEntry[] = [
      { path: 'z.adoc', kind: 'conflicted' },
      { path: 'docs/b.adoc', kind: 'conflicted' },
      { path: 'a.adoc', kind: 'resolved' },
      { path: 'docs/a/x.adoc', kind: 'conflicted' },
      { path: 'docs/a.adoc', kind: 'conflicted' },
    ];
    expect(treeOrder(entries)).toEqual([
      entries[3],
      entries[4],
      entries[1],
      entries[2],
      entries[0],
    ]);
  });
});

/** The hint of every listed path that gets one. */
const hintsFor = (...paths: string[]) => Object.fromEntries(distinguishingFolders(paths.map((path) => ({ path }))));

describe('distinguishingFolders', () => {
  test('says nothing for a name that occurs once', () => {
    expect(hintsFor('docs/a.adoc', 'docs/b.adoc', 'c.adoc')).toEqual({});
  });

  test('shows the nearest folder when that tells namesakes apart', () => {
    expect(hintsFor('docs/en/index.adoc', 'docs/de/index.adoc')).toEqual({ 'docs/en/index.adoc': 'en', 'docs/de/index.adoc': 'de' });
  });

  test('goes up only as far as each file needs', () => {
    expect(hintsFor('en/intro/index.adoc', 'de/intro/index.adoc', 'de/usage/index.adoc')).toEqual({
      'en/intro/index.adoc': 'en/intro',
      'de/intro/index.adoc': 'de/intro',
      'de/usage/index.adoc': 'usage',
    });
  });

  test('names the top folder, and a folder that is the end of a longer one', () => {
    expect(hintsFor('index.adoc', 'intro/index.adoc', 'de/intro/index.adoc')).toEqual({
      'index.adoc': 'top folder',
      'intro/index.adoc': 'intro',
      'de/intro/index.adoc': 'de/intro',
    });
  });

  test('tells whole-folder entries of the same name apart too', () => {
    expect(hintsFor('web/node_modules/', 'api/node_modules/')).toEqual({ 'web/node_modules/': 'web', 'api/node_modules/': 'api' });
  });

  test('stays quick for thousands of files of one name', () => {
    const paths = Array.from({ length: 5000 }, (_, index) => `book/part-${index}/text/index.adoc`);
    expect(Object.keys(hintsFor(...paths))).toHaveLength(5000);
    expect(hintsFor(...paths)['book/part-7/text/index.adoc']).toBe('part-7/text');
  });
});
