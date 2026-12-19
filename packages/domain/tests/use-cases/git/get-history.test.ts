import {
  GetHistoryUseCase,
  HISTORY_FILTER_MAX_LENGTH,
  HISTORY_PAGE_SIZE_DEFAULT,
  HISTORY_PAGE_SIZE_MAX,
} from '../../../src/use-cases/git/get-history';
import { HistoryCursor } from '../../../src/value-objects/git/history-cursor';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { GitLogEntry } from '../../../src/ports/git/git-command-runner';
import { GitRepository } from '../../../src/entities/git-repository';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { User } from '../../../src/entities/user';
import { Email } from '../../../src/value-objects/identity/email';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440010');
const REMOTE_URL = 'https://github.com/example/repo.git';

async function connectedRepo(): Promise<InMemoryGitRepositoryRepository> {
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  await gitRepositoryRepo.save(
    new GitRepository(
      GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099'),
      PROJECT_ID,
      GitProvider.create('github'),
      REMOTE_URL,
      PROJECT_ID.value,
    ),
  );
  return gitRepositoryRepo;
}

function entry(overrides: Partial<GitLogEntry> = {}): GitLogEntry {
  return {
    hash: '0'.repeat(40),
    message: 'a commit',
    authorEmail: 'author@example.com',
    authorName: 'Ann Author',
    authoredAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('GetHistoryUseCase', () => {
  test('a connected project returns the runner\'s newest-first commits in the same order', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const entries: GitLogEntry[] = [
      entry({ hash: 'c3', message: 'third', authoredAt: new Date('2026-01-03T00:00:00.000Z') }),
      entry({ hash: 'c2', message: 'second', authoredAt: new Date('2026-01-02T00:00:00.000Z') }),
      entry({ hash: 'c1', message: 'first', authoredAt: new Date('2026-01-01T00:00:00.000Z') }),
    ];
    commandRunner.seedLog(PROJECT_ID, entries);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits.map((c) => c.hash)).toEqual(['c3', 'c2', 'c1']);
    expect(result.value.commits.map((c) => c.message)).toEqual(['third', 'second', 'first']);
    expect(result.value.commits.map((c) => c.authoredAt)).toEqual([
      new Date('2026-01-03T00:00:00.000Z'),
      new Date('2026-01-02T00:00:00.000Z'),
      new Date('2026-01-01T00:00:00.000Z'),
    ]);
  });

  test('a requested path is passed straight through to the runner\'s log call', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    await useCase.execute({ projectId: PROJECT_ID, path: 'chapters/intro.adoc' });

    expect(commandRunner.logCalls).toHaveLength(1);
    expect(commandRunner.logCalls[0].options.path).toBe('chapters/intro.adoc');
  });

  test("a file-tree path's leading slash is stripped before the runner's log call", async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    await useCase.execute({ projectId: PROJECT_ID, path: '/chapters/intro.adoc' });

    expect(commandRunner.logCalls.map((call) => call.options.path)).toEqual(['chapters/intro.adoc']);
  });

  test('a path that climbs out of the repository is refused with ValidationError, and log is never called', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID, path: '../outside.adoc' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.logCalls).toHaveLength(0);
  });

  test('a requested page size asks the runner for one extra commit, to learn whether another page follows', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    await useCase.execute({ projectId: PROJECT_ID, limit: 20 });

    expect(commandRunner.logCalls).toHaveLength(1);
    expect(commandRunner.logCalls[0]).toEqual({
      projectId: PROJECT_ID,
      options: { limit: 21, skip: 0 },
    });
  });

  test('a commit whose author email maps to a platform user carries that user\'s id', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    const authorId = UserId.create('550e8400-e29b-41d4-a716-446655440002');
    await userRepo.save(
      new User(authorId, Email.create('mapped@example.com'), 'Mapped Author', 'hash', [], null, null),
    );

    commandRunner.seedLog(PROJECT_ID, [entry({ hash: 'c1', authorEmail: 'mapped@example.com' })]);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits[0].authorUserId).toEqual(authorId);
  });

  test('a commit whose author email maps to nobody has no authorUserId', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    commandRunner.seedLog(PROJECT_ID, [entry({ hash: 'c1', authorEmail: 'unmapped@example.com' })]);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits[0].authorUserId).toBeUndefined();
  });

  test('keeps the author name git recorded, so an author who is not a user can still be named', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    commandRunner.seedLog(PROJECT_ID, [entry({ hash: 'c1', authorEmail: 'unmapped@example.com', authorName: 'Omar Reviewer' })]);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits[0].authorUserId).toBeUndefined();
    expect(result.value.commits[0].authorName).toBe('Omar Reviewer');
  });

  test('two commits sharing the same author email resolve the user once and share the id', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();
    const findByEmailSpy = jest.spyOn(userRepo, 'findByEmail');

    const authorId = UserId.create('550e8400-e29b-41d4-a716-446655440003');
    await userRepo.save(
      new User(authorId, Email.create('repeat@example.com'), 'Repeat Author', 'hash', [], null, null),
    );

    commandRunner.seedLog(PROJECT_ID, [
      entry({ hash: 'c2', authorEmail: 'repeat@example.com' }),
      entry({ hash: 'c1', authorEmail: 'repeat@example.com' }),
    ]);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(findByEmailSpy).toHaveBeenCalledTimes(1);
    expect(result.value.commits[0].authorUserId).toEqual(authorId);
    expect(result.value.commits[1].authorUserId).toEqual(authorId);
  });

  test('a malformed author email leaves that commit unmapped without failing the rest of the history', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();

    commandRunner.seedLog(PROJECT_ID, [
      entry({ hash: 'bad', authorEmail: 'not-an-email' }),
      entry({ hash: 'good', authorEmail: 'unmapped@example.com' }),
    ]);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits).toHaveLength(2);
    expect(result.value.commits[0].authorUserId).toBeUndefined();
    expect(result.value.commits[1].authorUserId).toBeUndefined();
  });

  test('a project with no repository link is refused with RepositoryNotConnectedError, and log is never called', async () => {
    const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();
    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);

    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
    expect(commandRunner.logCalls).toHaveLength(0);
  });

  test('a runner failure propagates unchanged', async () => {
    const gitRepositoryRepo = await connectedRepo();
    const commandRunner = new InMemoryGitCommandRunner();
    const userRepo = new InMemoryUserRepository();
    const failure = new GitCommandFailedError('working tree is not initialized');
    commandRunner.seedLogFailure(PROJECT_ID, failure);

    const useCase = new GetHistoryUseCase(gitRepositoryRepo, commandRunner, userRepo);
    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result).toEqual({ success: false, error: failure });
  });
});

/** A full 40-hex commit hash whose digits encode `n`, so a generated history has distinct, valid hashes. */
function hashFor(n: number): string {
  return n.toString(16).padStart(40, '0');
}

/** `count` entries, newest first, each with a distinct valid hash. */
function generatedHistory(count: number): GitLogEntry[] {
  return Array.from({ length: count }, (_unused, index) =>
    entry({ hash: hashFor(count - index), message: `commit ${count - index}` }),
  );
}

describe('GetHistoryUseCase pagination', () => {
  test('a first page with no requested size reads the default page size', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    await useCase.execute({ projectId: PROJECT_ID });

    expect(commandRunner.logCalls[0].options).toEqual({ limit: HISTORY_PAGE_SIZE_DEFAULT + 1, skip: 0 });
  });

  test('a page size above the ceiling is capped, never passed through', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedLog(PROJECT_ID, generatedHistory(HISTORY_PAGE_SIZE_MAX + 50));
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, limit: 100_000 });

    expect(commandRunner.logCalls[0].options.limit).toBe(HISTORY_PAGE_SIZE_MAX + 1);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits).toHaveLength(HISTORY_PAGE_SIZE_MAX);
  });

  test.each([0, -3, 2.5, Number.NaN])('a page size of %p is refused with ValidationError, and log is never called', async (limit) => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, limit });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.logCalls).toHaveLength(0);
  });

  test('a page followed by more commits returns exactly the page and a cursor anchored at the walk start', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const history = generatedHistory(12);
    commandRunner.seedLog(PROJECT_ID, history);
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, limit: 5 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits.map((commit) => commit.hash)).toEqual(history.slice(0, 5).map((logEntry) => logEntry.hash));
    expect(result.value.nextCursor).toBe(HistoryCursor.create(history[0].hash, 5).value);
  });

  test('a page that exactly exhausts the history has no next cursor', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedLog(PROJECT_ID, generatedHistory(5));
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, limit: 5 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.commits).toHaveLength(5);
    expect(result.value.nextCursor).toBeNull();
  });

  test('an empty repository has no commits and no next cursor', async () => {
    const useCase = new GetHistoryUseCase(await connectedRepo(), new InMemoryGitCommandRunner(), new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID });

    expect(result).toEqual({ success: true, value: { commits: [], nextCursor: null } });
  });

  test('a cursor resumes the walk from its anchor, past the commits already returned', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const anchor = hashFor(99);
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    await useCase.execute({ projectId: PROJECT_ID, limit: 10, cursor: HistoryCursor.create(anchor, 30).value });

    expect(commandRunner.logCalls[0].options).toEqual({ limit: 11, skip: 30, anchor });
  });

  test('following every cursor returns the whole history once, in order, with no duplicates', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const history = generatedHistory(123);
    commandRunner.seedLog(PROJECT_ID, history);
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await useCase.execute({ projectId: PROJECT_ID, limit: 10, ...(cursor === undefined ? {} : { cursor }) });
      if (!result.success) throw result.error;
      seen.push(...result.value.commits.map((commit) => commit.hash));
      cursor = result.value.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);

    expect(pages).toBe(13);
    expect(seen).toEqual(history.map((logEntry) => logEntry.hash));
  });

  test.each([
    ['an option-shaped token', '--all'],
    ['an abbreviated anchor', 'abc1234.10'],
    ['garbage', 'not a cursor'],
  ])('%s as a cursor is refused with ValidationError, and log is never called', async (_label, cursor) => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, cursor });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.logCalls).toHaveLength(0);
  });

  test('an anchor the runner reports in a shape no cursor can carry fails the read instead of throwing', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    commandRunner.seedLog(PROJECT_ID, [entry({ hash: 'short2' }), entry({ hash: 'short1' })]);
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, limit: 1 });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });
});

describe('GetHistoryUseCase text filters', () => {
  test('message and author filters are trimmed and passed to the runner', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    await useCase.execute({ projectId: PROJECT_ID, messageFilter: '  fix typo ', authorFilter: ' alice ' });

    expect(commandRunner.logCalls[0].options).toEqual({
      limit: HISTORY_PAGE_SIZE_DEFAULT + 1,
      skip: 0,
      messageFilter: 'fix typo',
      authorFilter: 'alice',
    });
  });

  test('a blank filter is the same as no filter', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    await useCase.execute({ projectId: PROJECT_ID, messageFilter: '   ', authorFilter: '' });

    expect(commandRunner.logCalls[0].options).toEqual({ limit: HISTORY_PAGE_SIZE_DEFAULT + 1, skip: 0 });
  });

  test.each([
    ['message', { messageFilter: 'x'.repeat(HISTORY_FILTER_MAX_LENGTH + 1) }],
    ['author', { authorFilter: 'x'.repeat(HISTORY_FILTER_MAX_LENGTH + 1) }],
    ['message', { messageFilter: 'line one\nline two' }],
    ['author', { authorFilter: 'nul\u0000byte' }],
  ])('an over-long or control-character %s filter is refused with ValidationError', async (_field, filters) => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, ...filters });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(commandRunner.logCalls).toHaveLength(0);
  });

  test('a filter at exactly the length ceiling is accepted', async () => {
    const commandRunner = new InMemoryGitCommandRunner();
    const useCase = new GetHistoryUseCase(await connectedRepo(), commandRunner, new InMemoryUserRepository());

    const result = await useCase.execute({ projectId: PROJECT_ID, messageFilter: 'x'.repeat(HISTORY_FILTER_MAX_LENGTH) });

    expect(result.success).toBe(true);
  });
});
