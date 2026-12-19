import { parseIgnoredStatus, parsePorcelainStatus } from '../../src/git/output-parsers.js';

/** Joins porcelain v2 `-z` records the way git emits them: each one NUL-terminated. */
function z(...records: string[]): string {
  return records.map((record) => `${record}\0`).join('');
}

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

/**
 * Unit tests for {@link parsePorcelainStatus} against SYNTHETIC `git status --porcelain=v2 -z`
 * output. The real-git integration test (`working-tree-status.test.ts`) exercises the parser against
 * what `git status` actually prints; this file targets shapes that are hard or impossible to make a
 * real repository produce — a missing `# branch.head` header, an ignored (`!`) record, an unmerged
 * (`u`) conflict record, paths holding characters the line-based format would have quoted — so
 * those branches still have real coverage instead of being silently dead code.
 */
describe('parsePorcelainStatus', () => {
  it('returns null when the mandatory branch.head header is missing', () => {
    expect(parsePorcelainStatus(z('# branch.oid deadbeef'))).toBeNull();
  });

  it('returns null for empty output', () => {
    expect(parsePorcelainStatus('')).toBeNull();
  });

  it('ignores a `!` (ignored file) record', () => {
    const status = parsePorcelainStatus(z('# branch.head main', '! build/output.bin'));

    expect(status).toEqual({ currentBranch: 'main', changes: [] });
  });

  it('maps an unmerged (`u`) conflict record to state "conflicted"', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', 'u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflicted.adoc'),
    );

    expect(status).toEqual({
      currentBranch: 'main',
      changes: [{ path: 'conflicted.adoc', changeType: 'modified', state: 'conflicted' }],
    });
  });

  it('maps a type-change code (T) to "modified"', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `1 T. N... 120000 100644 100644 ${HASH_A} ${HASH_B} link-turned-file`),
    );

    expect(status).toEqual({
      currentBranch: 'main',
      changes: [{ path: 'link-turned-file', changeType: 'modified', state: 'staged' }],
    });
  });

  it('maps an untracked (`?`) record to state "untracked" (not "unstaged")', () => {
    const status = parsePorcelainStatus(z('# branch.head main', '? brand-new.adoc'));

    expect(status).toEqual({
      currentBranch: 'main',
      changes: [{ path: 'brand-new.adoc', changeType: 'added', state: 'untracked' }],
    });
  });

  it('reports both sides of a file staged AND unstaged as two separate entries', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `1 MM N... 100644 100644 100644 ${HASH_A} ${HASH_B} both.adoc`),
    );

    expect(status).toEqual({
      currentBranch: 'main',
      changes: expect.arrayContaining([
        { path: 'both.adoc', changeType: 'modified', state: 'staged' },
        { path: 'both.adoc', changeType: 'modified', state: 'unstaged' },
      ]),
    });
    expect(status?.changes).toHaveLength(2);
  });

  it('reports a staged rename at its new path, carrying the path it came from', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `2 R. N... 100644 100644 100644 ${HASH_A} ${HASH_A} R100 new name.adoc`, 'old name.adoc'),
    );

    expect(status?.changes).toEqual([
      { path: 'new name.adoc', previousPath: 'old name.adoc', changeType: 'renamed', state: 'staged' },
    ]);
  });

  it('reports a staged copy, carrying the path it was copied from', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `2 C. N... 100644 100644 100644 ${HASH_A} ${HASH_A} C075 copy.adoc`, 'source.adoc'),
    );

    expect(status?.changes).toEqual([
      { path: 'copy.adoc', previousPath: 'source.adoc', changeType: 'copied', state: 'staged' },
    ]);
  });

  it('keeps the rename on the staged side and reports a later edit to the renamed file as unstaged', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `2 RM N... 100644 100644 100644 ${HASH_A} ${HASH_A} R100 moved.adoc`, 'original.adoc'),
    );

    expect(status?.changes).toEqual([
      { path: 'moved.adoc', previousPath: 'original.adoc', changeType: 'renamed', state: 'staged' },
      { path: 'moved.adoc', changeType: 'modified', state: 'unstaged' },
    ]);
  });

  it('does not mistake the record after a rename for its original path', () => {
    const status = parsePorcelainStatus(
      z(
        '# branch.head main',
        `2 R. N... 100644 100644 100644 ${HASH_A} ${HASH_A} R100 b.adoc`,
        'a.adoc',
        '? c.adoc',
      ),
    );

    expect(status?.changes).toEqual([
      { path: 'b.adoc', previousPath: 'a.adoc', changeType: 'renamed', state: 'staged' },
      { path: 'c.adoc', changeType: 'added', state: 'untracked' },
    ]);
  });

  it('takes paths verbatim — spaces, non-ASCII, quotes, tabs and newlines included', () => {
    const awkward = 'chapter one/ünïcødé "quoted"\tand\nnewline.adoc';
    const status = parsePorcelainStatus(
      z('# branch.head main', `1 .M N... 100644 100644 100644 ${HASH_A} ${HASH_A} ${awkward}`, `? ${awkward}2`),
    );

    expect(status?.changes).toEqual([
      { path: awkward, changeType: 'modified', state: 'unstaged' },
      { path: `${awkward}2`, changeType: 'added', state: 'untracked' },
    ]);
  });

  it('reports a staged deletion as "removed"', () => {
    const status = parsePorcelainStatus(
      z('# branch.head main', `1 D. N... 100644 000000 000000 ${HASH_A} ${'0'.repeat(40)} gone.adoc`),
    );

    expect(status?.changes).toEqual([{ path: 'gone.adoc', changeType: 'removed', state: 'staged' }]);
  });
});

describe('parseIgnoredStatus', () => {
  it('lists every ignored record, keeping a whole ignored directory as one entry', () => {
    expect(parseIgnoredStatus(z('! build/', '? new.adoc', '! notes.log', '! ünïcødé file.tmp'), 10)).toEqual({
      paths: ['build/', 'notes.log', 'ünïcødé file.tmp'],
      truncated: false,
      totalCount: 3,
    });
  });

  it('cuts the listing off at the cap, says so, and still counts every entry', () => {
    expect(parseIgnoredStatus(z('! a.log', '! b.log', '! c.log'), 2)).toEqual({
      paths: ['a.log', 'b.log'],
      truncated: true,
      totalCount: 3,
    });
  });

  it('reports an empty listing for empty output', () => {
    expect(parseIgnoredStatus('', 10)).toEqual({ paths: [], truncated: false, totalCount: 0 });
  });
});
