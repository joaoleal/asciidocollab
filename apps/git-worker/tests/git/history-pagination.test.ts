import { execFile as execFileCallback, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { readdir, rm } from 'node:fs/promises';
import { GitCommandFailedError, ProjectId, type GitLogOptions } from '@asciidocollab/domain';
import { LocalReadOps } from '../../src/git/local-read-ops.js';
import { createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440077');

/** Mainline commits in the generated repository (side-branch merge commits come on top). */
const MAINLINE_COMMITS = 3000;
/** Every this-many mainline commits, a side-branch commit is made and merged back. */
const MERGE_EVERY = 250;
/** Every this-many mainline commits also touch the chapter file the path-scoped walk follows. */
const CHAPTER_EVERY = 7;
const CHAPTER_PATH = 'docs/chapter.adoc';

const AUTHORS = [
  { name: 'Alice Example', email: 'alice@example.com' },
  { name: 'Bob Example', email: 'bob@example.com' },
  { name: 'Carol Example', email: 'carol@example.com' },
];

/** One `data` block of a fast-import stream: the exact byte count, then the payload. */
function dataBlock(text: string): string {
  return `data ${Buffer.byteLength(text)}\n${text}\n`;
}

/**
 * Builds a fast-import stream for a repository of {@link MAINLINE_COMMITS} commits plus a merged
 * side branch every {@link MERGE_EVERY} — a history with real merges, so paging is checked over
 * a non-linear walk rather than a simple chain.
 */
function buildFastImportStream(): string {
  const parts: string[] = [];
  let mark = 0;
  let previousMainline = 0;
  const baseTime = 1_700_000_000;
  for (let index = 1; index <= MAINLINE_COMMITS; index += 1) {
    const author = AUTHORS[index % AUTHORS.length];
    const when = `${baseTime + index * 60} +0000`;
    let sideMark = 0;
    if (index % MERGE_EVERY === 0) {
      mark += 1;
      sideMark = mark;
      parts.push(
        'commit refs/heads/side\n',
        `mark :${sideMark}\n`,
        `author ${author.name} <${author.email}> ${baseTime + index * 60 - 30} +0000\n`,
        `committer ${author.name} <${author.email}> ${baseTime + index * 60 - 30} +0000\n`,
        dataBlock(`Side work ${index}`),
        `from :${previousMainline}\n`,
        `M 644 inline side-${index}.txt\n`,
        dataBlock(`side ${index}`),
        '\n',
      );
    }
    mark += 1;
    const message = index % 100 === 0 ? `Release milestone ${index}` : `Commit number ${index}`;
    parts.push(
      'commit refs/heads/main\n',
      `mark :${mark}\n`,
      `author ${author.name} <${author.email}> ${when}\n`,
      `committer ${author.name} <${author.email}> ${when}\n`,
      dataBlock(message),
    );
    if (previousMainline !== 0) parts.push(`from :${previousMainline}\n`);
    if (sideMark !== 0) parts.push(`merge :${sideMark}\n`);
    parts.push('M 644 inline log.txt\n', dataBlock(`entry ${index}`));
    if (index % CHAPTER_EVERY === 0) parts.push(`M 644 inline ${CHAPTER_PATH}\n`, dataBlock(`chapter revision ${index}`));
    parts.push('\n');
    previousMainline = mark;
  }
  return parts.join('');
}

/** Pipes a fast-import stream into the repository at `cwd`. */
async function fastImport(cwd: string, stream: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('git', ['fast-import', '--quiet'], { cwd, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`fast-import exited ${code}: ${stderr}`))));
    child.stdin.end(stream);
  });
}

/** Lists a revision walk with plain git (test oracle — not the code under test). */
async function revList(cwd: string, extra: string[] = []): Promise<string[]> {
  const { stdout } = await execFile('git', ['rev-list', 'HEAD', ...extra], { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\n').filter((line) => line.length > 0);
}

/** Pages through `log` until no further page is reported, collecting every hash in order. */
async function collectAllPages(
  reader: LocalReadOps,
  pageSize: number,
  narrowing: Omit<GitLogOptions, 'limit' | 'anchor' | 'skip'> = {},
): Promise<{ hashes: string[]; pages: number }> {
  const hashes: string[] = [];
  let anchor: string | undefined;
  let pages = 0;
  for (;;) {
    const result = await reader.log(PROJECT_ID, {
      ...narrowing,
      limit: pageSize + 1,
      skip: hashes.length,
      ...(anchor === undefined ? {} : { anchor }),
    });
    if (!result.success) throw result.error;
    pages += 1;
    anchor ??= result.value.anchor ?? undefined;
    const page = result.value.entries.slice(0, pageSize);
    hashes.push(...page.map((entry) => entry.hash));
    if (result.value.entries.length <= pageSize) return { hashes, pages };
  }
}

let storageRoot: string;
let workingTree: string;
let reader: LocalReadOps;

beforeAll(async () => {
  storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  workingTree = path.join(storageRoot, PROJECT_ID.value);
  await fastImport(workingTree, buildFastImportStream());
  reader = new LocalReadOps(storageRoot, [], undefined);
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true });
});

describe('LocalReadOps.log over a generated repository of thousands of commits', () => {
  test('paging the whole history returns every commit exactly once, in git order', async () => {
    const expected = await revList(workingTree);
    expect(expected).toHaveLength(MAINLINE_COMMITS + MAINLINE_COMMITS / MERGE_EVERY);

    const { hashes, pages } = await collectAllPages(reader, 200);

    expect(new Set(hashes).size).toBe(hashes.length);
    expect(hashes).toEqual(expected);
    expect(pages).toBe(Math.ceil(expected.length / 200));
  });

  test('a first page reports the HEAD commit as its anchor and holds no more than the limit', async () => {
    const [head] = await revList(workingTree, ['--max-count=1']);

    const result = await reader.log(PROJECT_ID, { limit: 51 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.anchor).toBe(head);
    expect(result.value.entries).toHaveLength(51);
    expect(result.value.entries[0]).toEqual({
      hash: head,
      message: `Release milestone ${MAINLINE_COMMITS}`,
      authorEmail: AUTHORS[MAINLINE_COMMITS % AUTHORS.length].email,
      authorName: AUTHORS[MAINLINE_COMMITS % AUTHORS.length].name,
      authoredAt: new Date((1_700_000_000 + MAINLINE_COMMITS * 60) * 1000),
    });
  });

  test('paging one file\'s history returns exactly the commits that touched it, each once', async () => {
    const expected = await revList(workingTree, ['--', CHAPTER_PATH]);
    expect(expected).toHaveLength(Math.floor(MAINLINE_COMMITS / CHAPTER_EVERY));

    const { hashes } = await collectAllPages(reader, 50, { path: CHAPTER_PATH });

    expect(new Set(hashes).size).toBe(hashes.length);
    expect(hashes).toEqual(expected);
  });

  test('a message filter pages through only the matching commits, ignoring case', async () => {
    const { hashes } = await collectAllPages(reader, 7, { messageFilter: 'RELEASE milestone' });

    expect(hashes).toEqual(await revList(workingTree, ['--grep=Release milestone']));
    expect(hashes).toHaveLength(MAINLINE_COMMITS / 100);
  });

  test('an author filter matches the author name or email as a literal, ignoring case', async () => {
    const byEmail = await collectAllPages(reader, 200, { authorFilter: 'CAROL@example' });
    const byName = await collectAllPages(reader, 200, { authorFilter: 'carol example' });
    const expected = await revList(workingTree, ['--author=carol@example.com']);

    expect(byEmail.hashes).toEqual(expected);
    expect(byName.hashes).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
  });

  test('regular-expression syntax in a filter is matched literally', async () => {
    const result = await reader.log(PROJECT_ID, { limit: 10, messageFilter: 'Commit.number' });

    expect(result).toEqual({ success: true, value: { entries: [], anchor: expect.any(String) } });
  });

  test('option-shaped filter text is never read as a git option', async () => {
    const scratch = await createTestTemporaryDirectory('history-filter-injection-');
    const target = path.join(scratch, 'written-by-git');

    const asMessage = await reader.log(PROJECT_ID, { limit: 5, messageFilter: `--output=${target}` });
    const asAuthor = await reader.log(PROJECT_ID, { limit: 5, authorFilter: `--output=${target}` });

    expect(asMessage).toEqual({ success: true, value: { entries: [], anchor: expect.any(String) } });
    expect(asAuthor).toEqual({ success: true, value: { entries: [], anchor: expect.any(String) } });
    expect(await readdir(scratch)).toEqual([]);
    await rm(scratch, { recursive: true, force: true });
  });

  test('a commit made between two page reads neither shifts nor repeats the pages pinned to the first anchor', async () => {
    const storage = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const tree = path.join(storage, PROJECT_ID.value);
    const ops = new LocalReadOps(storage, [], undefined);
    for (let index = 1; index <= 6; index += 1) {
      await execFile('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', `c${index}`], { cwd: tree });
    }

    const first = await ops.log(PROJECT_ID, { limit: 4 });
    if (!first.success) throw first.error;
    await execFile('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'made while paging'], { cwd: tree });
    const anchor = first.value.anchor ?? undefined;
    const second = await ops.log(PROJECT_ID, { limit: 4, skip: 3, ...(anchor === undefined ? {} : { anchor }) });
    if (!second.success) throw second.error;

    const messages = [...first.value.entries.slice(0, 3), ...second.value.entries].map((entry) => entry.message);
    expect(messages).toEqual(['c6', 'c5', 'c4', 'c3', 'c2', 'c1']);
    await rm(storage, { recursive: true, force: true });
  });
});

describe('LocalReadOps.log edge cases', () => {
  test('a repository with no commits yet is an empty page with no anchor', async () => {
    const storage = await createTemporaryStorageRootWithProject(PROJECT_ID.value);

    const result = await new LocalReadOps(storage, [], undefined).log(PROJECT_ID, { limit: 51 });

    expect(result).toEqual({ success: true, value: { entries: [], anchor: null } });
    await rm(storage, { recursive: true, force: true });
  });

  test('a working tree that is not a repository fails with GitCommandFailedError', async () => {
    const storage = await createTestTemporaryDirectory('history-no-repo-');

    const result = await new LocalReadOps(storage, [], undefined).log(PROJECT_ID, { limit: 51 });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    await rm(storage, { recursive: true, force: true });
  });

  test('an anchor naming no commit in the repository fails with GitCommandFailedError', async () => {
    const result = await reader.log(PROJECT_ID, { limit: 10, anchor: 'f'.repeat(40) });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  test('a skip past the end of the history is an empty page, not an error', async () => {
    const result = await reader.log(PROJECT_ID, { limit: 10, skip: 1_000_000 });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.entries).toEqual([]);
  });

  test('a path no commit touched is an empty page, not an error', async () => {
    const result = await reader.log(PROJECT_ID, { limit: 10, path: 'never/touched.adoc' });

    expect(result.success).toBe(true);
    if (result.success) expect(result.value.entries).toEqual([]);
  });
});
