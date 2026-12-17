import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ChangesOutdatedError,
  DiscardChangesUseCase,
  GitCommandFailedError,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  PreviewDiscardUseCase,
  ProjectId,
  ProjectMember,
  Role,
  UserId,
  type CollaborativeWritebackFlusher,
  type DiscardPlan,
  type FileChangeReconciler,
} from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { InMemoryAuditLogRepository } from '../helpers/in-memory-audit-log-repository.js';
import { InMemoryGitOperationRepository } from '../helpers/in-memory-git-operation-repository.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';
import { InMemoryProjectMemberRepository } from '../helpers/in-memory-project-member-repository.js';
import { commitAll, createTemporaryStorageRootWithProject } from '../helpers/temporary-git-repo.js';

// Discarding is irreversible, so it may only ever throw away what the user was shown. These tests run
// the two use cases — list the changes, then discard them — over real git and a real working tree,
// changing the tree in between exactly as another member's edit, upload or delete would.

const execFile = promisify(execFileCallback);

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440801');
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440802');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440803');

async function git(cwd: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execFile('git', arguments_, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

async function write(cwd: string, file: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await writeFile(path.join(cwd, file), content);
}

async function exists(cwd: string, file: string): Promise<boolean> {
  return access(path.join(cwd, file)).then(() => true, () => false);
}

interface Harness {
  cwd: string;
  runner: RealGitCommandRunner;
  /** What the next flush writes, standing in for an open editor whose text has not been saved yet. */
  onFlush: { run: () => Promise<void> };
  preview: () => Promise<DiscardPlan>;
  previewRestore: (file: string, fromCommit: string) => Promise<DiscardPlan>;
  discard: (plan: DiscardPlan, paths?: readonly string[]) => ReturnType<DiscardChangesUseCase['execute']>;
  restore: (plan: DiscardPlan, file: string, fromCommit: string) => ReturnType<DiscardChangesUseCase['execute']>;
}

async function setUp(files: Record<string, string>): Promise<Harness> {
  const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
  const cwd = path.join(storageRoot, PROJECT_ID.value);
  await git(cwd, ['config', 'commit.gpgsign', 'false']);
  await Promise.all(Object.entries(files).map(([file, content]) => write(cwd, file, content)));
  await commitAll(cwd, 'initial');

  const members = new InMemoryProjectMemberRepository();
  await members.addMember(new ProjectMember(PROJECT_ID, ACTOR_ID, Role.create('editor')));
  const audit = new InMemoryAuditLogRepository();
  const repositories = new InMemoryGitRepositoryRepository();
  await repositories.save(
    new GitRepository(REPOSITORY_ID, PROJECT_ID, GitProvider.create('github'), 'https://github.com/example/repo.git', PROJECT_ID.value),
  );
  const runner = new RealGitCommandRunner(storageRoot, []);
  const onFlush = { run: async () => undefined };
  const flusher: CollaborativeWritebackFlusher = {
    flushPendingWritebacks: async () => {
      await onFlush.run();
      return { success: true, value: undefined };
    },
  };
  const reconciler: FileChangeReconciler = {
    apply: async (_projectId, changes) => ({
      success: true,
      value: { changedPaths: changes.map((change) => (change.type === 'renamed' ? change.toPath : change.path)), anomalies: [] },
    }),
  };
  const previewUseCase = new PreviewDiscardUseCase(members, audit, repositories, runner, flusher);
  const discardUseCase = new DiscardChangesUseCase(
    members, audit, repositories, new InMemoryGitOperationRepository(), runner, reconciler, flusher,
  );
  const actor = { actorId: ACTOR_ID, projectId: PROJECT_ID };
  const list = async (restore?: { path: string; fromCommit: string }) => {
    const listed = await previewUseCase.execute({ ...actor, ...(restore === undefined ? {} : { restore }) });
    if (!listed.success) throw listed.error;
    return listed.value;
  };
  return {
    cwd,
    runner,
    onFlush,
    preview: () => list(),
    previewRestore: (file, fromCommit) => list({ path: file, fromCommit }),
    discard: (plan, paths) =>
      discardUseCase.execute({
        ...actor,
        paths: paths ?? plan.changes.map((change) => change.path),
        fingerprint: plan.fingerprint,
      }),
    restore: (plan, file, fromCommit) =>
      discardUseCase.execute({ ...actor, paths: [file], fromCommit, fingerprint: plan.fingerprint }),
  };
}

/** Asserts a refusal that named the changes as outdated. */
function expectOutdated(result: Awaited<ReturnType<Harness['discard']>>): void {
  expect(result.success).toBe(false);
  if (!result.success) expect(result.error).toBeInstanceOf(ChangesOutdatedError);
}

const BASE = { 'guide.adoc': 'guide\n', 'intro.adoc': 'intro\n', 'docs/a.adoc': 'a\n', 'docs/b.adoc': 'b\n' };

describe('discarding only the changes that were reviewed (real git)', () => {
  it('discards exactly the reviewed edits, deletions and new files', async () => {
    const harness = await setUp(BASE);
    await write(harness.cwd, 'guide.adoc', 'edited\n');
    await rm(path.join(harness.cwd, 'docs'), { recursive: true });
    await write(harness.cwd, 'new [draft].adoc', 'new\n');

    const plan = await harness.preview();
    const result = await harness.discard(plan);

    expect(plan.changes).toEqual([
      { path: 'docs/a.adoc', changeType: 'removed', untracked: false },
      { path: 'docs/b.adoc', changeType: 'removed', untracked: false },
      { path: 'guide.adoc', changeType: 'modified', untracked: false },
      { path: 'new [draft].adoc', changeType: 'added', untracked: true },
    ]);
    expect(result.success).toBe(true);
    expect(await git(harness.cwd, ['status', '--porcelain'])).toBe('');
  });

  it('refuses when a reviewed file was edited again, keeping the newer text', async () => {
    const harness = await setUp(BASE);
    await write(harness.cwd, 'guide.adoc', 'edit 1\n');
    const plan = await harness.preview();
    // Same length, so nothing but the content tells the two apart.
    await write(harness.cwd, 'guide.adoc', 'edit 2\n');

    expectOutdated(await harness.discard(plan));
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('edit 2\n');
  });

  it('refuses when a file was deleted after the review', async () => {
    const harness = await setUp(BASE);
    await write(harness.cwd, 'guide.adoc', 'edited\n');
    const plan = await harness.preview();
    await rm(path.join(harness.cwd, 'intro.adoc'));

    expectOutdated(await harness.discard(plan));
    expect(await exists(harness.cwd, 'intro.adoc')).toBe(false);
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('edited\n');
  });

  it('refuses when a file was added after the review, keeping it', async () => {
    const harness = await setUp(BASE);
    await write(harness.cwd, 'guide.adoc', 'edited\n');
    const plan = await harness.preview();
    await write(harness.cwd, 'notes/new.adoc', 'somebody else just wrote this\n');

    expectOutdated(await harness.discard(plan));
    expect(await exists(harness.cwd, 'notes/new.adoc')).toBe(true);
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('edited\n');
  });

  it('refuses when the changes were committed in the meantime', async () => {
    const harness = await setUp(BASE);
    await write(harness.cwd, 'guide.adoc', 'edited\n');
    await write(harness.cwd, 'intro.adoc', 'edited\n');
    const plan = await harness.preview();
    await git(harness.cwd, ['commit', '-q', '-m', 'one of them', '--', 'guide.adoc']);

    expectOutdated(await harness.discard(plan));
    expect(await readFile(path.join(harness.cwd, 'intro.adoc'), 'utf8')).toBe('edited\n');
  });

  it('lists an edit still held by an open editor, and refuses when one lands only at the last moment', async () => {
    const harness = await setUp(BASE);
    harness.onFlush.run = () => write(harness.cwd, 'guide.adoc', 'typed a second ago\n');
    const plan = await harness.preview();
    expect(plan.changes.map((change) => change.path)).toEqual(['guide.adoc']);

    harness.onFlush.run = () => write(harness.cwd, 'guide.adoc', 'and kept typing\n');
    expectOutdated(await harness.discard(plan));
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('and kept typing\n');
  });

  it('never deletes a file that is not a pending change, such as an ignored one', async () => {
    const harness = await setUp({ ...BASE, '.gitignore': 'build/\n' });
    await write(harness.cwd, 'build/out.log', 'ignored\n');
    await write(harness.cwd, 'guide.adoc', 'edited\n');
    const plan = await harness.preview();

    expectOutdated(await harness.discard(plan, ['guide.adoc', 'build/out.log']));
    expect(await exists(harness.cwd, 'build/out.log')).toBe(true);
  });

  it('brings a moved file back to where it was', async () => {
    const text = Array.from({ length: 20 }, (_, index) => `Paragraph ${index} of a chapter that moved.`).join('\n');
    const harness = await setUp({ ...BASE, 'chapter.adoc': text });
    await rm(path.join(harness.cwd, 'chapter.adoc'));
    await write(harness.cwd, 'moved/chapter.adoc', text);

    const plan = await harness.preview();
    const result = await harness.discard(plan);

    expect(plan.changes).toEqual([
      { path: 'moved/chapter.adoc', previousPath: 'chapter.adoc', changeType: 'renamed', untracked: expect.any(Boolean) },
    ]);
    expect(result.success).toBe(true);
    expect(await readFile(path.join(harness.cwd, 'chapter.adoc'), 'utf8')).toBe(text);
    expect(await exists(harness.cwd, 'moved/chapter.adoc')).toBe(false);
  });

  it('discards new files before the first commit', async () => {
    const storageRoot = await createTemporaryStorageRootWithProject(PROJECT_ID.value);
    const cwd = path.join(storageRoot, PROJECT_ID.value);
    await write(cwd, 'draft.adoc', 'draft\n');
    const runner = new RealGitCommandRunner(storageRoot, []);

    const state = await runner.readContentState(PROJECT_ID, ['draft.adoc', 'absent.adoc']);
    const result = await runner.discardChanges(PROJECT_ID, { paths: ['draft.adoc'] });

    expect(state.success && state.value.headCommit).toBeNull();
    expect(state.success && state.value.digests.get('absent.adoc')).toBeNull();
    expect(result).toEqual({ success: true, value: [{ type: 'removed', path: 'draft.adoc', base: Buffer.from('draft\n') }] });
  });

  it('restoring a file shows its uncommitted edits first, and refuses once it was edited again', async () => {
    const harness = await setUp(BASE);
    const head = await git(harness.cwd, ['rev-parse', 'HEAD']);
    const first = head.trim();
    await write(harness.cwd, 'guide.adoc', 'second version\n');
    await commitAll(harness.cwd, 'second');
    await write(harness.cwd, 'guide.adoc', 'uncommitted\n');
    await write(harness.cwd, 'intro.adoc', 'unrelated\n');

    const plan = await harness.previewRestore('guide.adoc', first);
    expect(plan.changes.map((change) => change.path)).toEqual(['guide.adoc']);
    await write(harness.cwd, 'guide.adoc', 'uncommitted, edited again\n');
    expectOutdated(await harness.restore(plan, 'guide.adoc', first));

    const reviewedAgain = await harness.previewRestore('guide.adoc', first);
    const result = await harness.restore(reviewedAgain, 'guide.adoc', first);
    expect(result.success).toBe(true);
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('guide\n');
    expect(await readFile(path.join(harness.cwd, 'intro.adoc'), 'utf8')).toBe('unrelated\n');
  });

  it('a commit the repository does not have fails the restore instead of deleting the file', async () => {
    const harness = await setUp(BASE);
    const result = await harness.runner.discardChanges(PROJECT_ID, { paths: ['guide.adoc'], fromCommit: 'deadbeefdeadbeef' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
    expect(await readFile(path.join(harness.cwd, 'guide.adoc'), 'utf8')).toBe('guide\n');
  });

  it('refuses to digest a path outside the working tree', async () => {
    const harness = await setUp(BASE);
    const result = await harness.runner.readContentState(PROJECT_ID, ['../elsewhere']);
    expect(result.success).toBe(false);
  });

  it('lists and discards a deleted folder of 1,500 files plus 1,500 new ones without a git process per file', async () => {
    const pages = Array.from({ length: 1500 }, (_, index) => `reference/page-${String(index).padStart(4, '0')}.adoc`);
    const harness = await setUp({ ...BASE, ...Object.fromEntries(pages.map((page) => [page, `= ${page}\n`])) });
    await rm(path.join(harness.cwd, 'reference'), { recursive: true });
    await Promise.all(pages.map((page) => write(harness.cwd, `new/${page}`, `unrelated text ${page.length}\n`)));

    const startedAt = performance.now();
    const plan = await harness.preview();
    const listedAt = performance.now();
    const result = await harness.discard(plan);
    const discardedAt = performance.now();

    expect(plan.changes).toHaveLength(3000);
    expect(result.success).toBe(true);
    expect(await git(harness.cwd, ['status', '--porcelain'])).toBe('');
    // A process per path took over ten seconds; generous enough for a loaded machine.
    expect(listedAt - startedAt).toBeLessThan(5000);
    expect(discardedAt - listedAt).toBeLessThan(8000);
  }, 60_000);
});
