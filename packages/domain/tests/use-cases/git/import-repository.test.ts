import { randomUUID } from 'crypto';
import { ImportRepositoryUseCase } from '../../../src/use-cases/git/import-repository';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { RemoteUrlHasCredentialsError } from '../../../src/errors/git/remote-url-has-credentials';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { ClonedRepository } from '../../../src/ports/git/git-command-runner';
import { Project } from '../../../src/entities/project';
import { GitRepository } from '../../../src/entities/git-repository';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryAssetRepository } from '../../ports/file-tree/in-memory-asset.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import type { Logger } from '../../../src/ports/observability/logger';

function makeLogger(): Logger & { warnCalls: { message: string; meta?: Record<string, unknown> }[] } {
  const warnCalls: { message: string; meta?: Record<string, unknown> }[] = [];
  return {
    warnCalls,
    warn(message: string, meta?: Record<string, unknown>) {
      warnCalls.push({ message, meta });
    },
  };
}

const OWNER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const ANOTHER_USER_ID = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const REMOTE_URL = 'https://github.com/example/handbook.git';
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';

const CLONED_REPOSITORY: ClonedRepository = {
  defaultBranch: 'main',
  headCommit: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
  entries: [
    { path: 'index.adoc', content: Buffer.from('= Handbook\n', 'utf8'), mimeType: 'text/asciidoc' },
    { path: 'chapters/intro.adoc', content: Buffer.from('== Intro\n', 'utf8'), mimeType: 'text/asciidoc' },
    { path: 'images/logo.png', content: Buffer.from([0x89, 0x50, 0x4E, 0x47]), mimeType: 'image/png' },
    // Internal/platform paths a (misbehaving) clone response might list — must never be imported.
    { path: '.git/config', content: Buffer.from('[core]\n', 'utf8'), mimeType: 'text/plain' },
    { path: '.collab/session.json', content: Buffer.from('{}', 'utf8'), mimeType: 'application/json' },
  ],
  skipped: [],
};

interface Harness {
  useCase: ImportRepositoryUseCase;
  projectRepo: InMemoryProjectRepository;
  fileNodeRepo: InMemoryFileNodeRepository;
  documentRepo: InMemoryDocumentRepository;
  assetRepo: InMemoryAssetRepository;
  fileStore: InMemoryProjectFileStore;
  gitRepositoryRepo: InMemoryGitRepositoryRepository;
  commandRunner: InMemoryGitCommandRunner;
  memberRepo: InMemoryProjectMemberRepository;
  auditRepo: InMemoryAuditLogRepository;
}

function buildHarness(logger?: Logger): Harness {
  const projectRepo = new InMemoryProjectRepository();
  const fileNodeRepo = new InMemoryFileNodeRepository();
  const documentRepo = new InMemoryDocumentRepository();
  const assetRepo = new InMemoryAssetRepository();
  const fileStore = new InMemoryProjectFileStore();
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const memberRepo = new InMemoryProjectMemberRepository();
  const auditRepo = new InMemoryAuditLogRepository();

  const useCase = new ImportRepositoryUseCase(
    projectRepo,
    fileNodeRepo,
    documentRepo,
    assetRepo,
    fileStore,
    gitRepositoryRepo,
    commandRunner,
    memberRepo,
    auditRepo,
    logger,
  );

  return {
    useCase,
    projectRepo,
    fileNodeRepo,
    documentRepo,
    assetRepo,
    fileStore,
    gitRepositoryRepo,
    commandRunner,
    memberRepo,
    auditRepo,
  };
}

/**
 * Seeds the fakes with exactly what a route allocating an import synchronously would have
 * written before ever enqueuing the operation this use case now runs: a memberless (and so
 * invisible) `Project` row, and its `GitRepository` link in its pre-import state — connected to
 * nothing yet, `DISCONNECTED` and with no observed branch/head.
 */
async function seedPendingImport(harness: Harness, projectId: ProjectId, actorId: UserId): Promise<void> {
  await harness.projectRepo.save(new Project(projectId, ProjectName.create('Handbook'), null, [], null));
  await harness.gitRepositoryRepo.save(
    new GitRepository(
      GitRepositoryId.create(randomUUID()),
      projectId,
      GitProvider.create('github'),
      REMOTE_URL,
      projectId.value,
      'main',
      'DISCONNECTED',
      null,
      null,
      null,
      new Date(),
      actorId,
    ),
  );
}

/**
 * Wraps `fileNodeRepo.save` to also record every id it is asked to save, without changing its
 * behavior — the only way, given the fakes' interface, to know afterward exactly which rows a run
 * wrote and so exactly which ids must have no trace left once cleanup has run.
 */
function captureFileNodeIds(harness: Harness): FileNodeId[] {
  const ids: FileNodeId[] = [];
  const originalSave = harness.fileNodeRepo.save.bind(harness.fileNodeRepo);
  jest.spyOn(harness.fileNodeRepo, 'save').mockImplementation(async (node) => {
    ids.push(node.id);
    await originalSave(node);
  });
  return ids;
}

/**
 * Asserts that none of `nodeIds` (and nothing else under the project) survives: no `FileNode`, and
 * for each, no `Document` or `Asset` keyed to it either.
 */
async function expectNoMaterializedTree(harness: Harness, projectId: ProjectId, nodeIds: readonly FileNodeId[]): Promise<void> {
  expect(await harness.fileNodeRepo.findByProjectId(projectId)).toHaveLength(0);
  for (const id of nodeIds) {
    expect(await harness.fileNodeRepo.findById(id)).toBeNull();
    expect(await harness.documentRepo.findByFileNodeId(id)).toBeNull();
    expect(await harness.assetRepo.findById(id)).toBeNull();
  }
}

/** Lets `steps` calls through any adapter wrapped with it, then refuses everything, as a dead process does. */
function lifeOf(steps: number) {
  let left = steps;
  return function mortal<T extends object>(adapter: T): T {
    return new Proxy(adapter, {
      get(target, property) {
        const member: unknown = Reflect.get(target, property, target);
        if (typeof member !== 'function') return member;
        return async (...parameters: unknown[]): Promise<unknown> => {
          if (left === 0) throw new Error('the worker died');
          left -= 1;
          return Reflect.apply(member, target, parameters);
        };
      },
    });
  };
}

function dyingAfter(harness: Harness, steps: number): ImportRepositoryUseCase {
  const mortal = lifeOf(steps);
  return new ImportRepositoryUseCase(
    mortal(harness.projectRepo),
    mortal(harness.fileNodeRepo),
    mortal(harness.documentRepo),
    mortal(harness.assetRepo),
    mortal(harness.fileStore),
    mortal(harness.gitRepositoryRepo),
    mortal(harness.commandRunner),
    mortal(harness.memberRepo),
    mortal(harness.auditRepo),
  );
}

describe('ImportRepositoryUseCase', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  test('runs a pre-allocated import: the actor becomes the project owner', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, ANOTHER_USER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    const result = await harness.useCase.execute({
      actorId: ANOTHER_USER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const { project, repository } = result.value;
    expect(project.id).toEqual(projectId);
    expect(repository.projectId).toEqual(project.id);
    expect(repository.provider.value).toBe('github');
    expect(repository.remoteUrl).toBe(REMOTE_URL);
    expect(repository.defaultBranch).toBe('main');
    expect(repository.lastKnownRemoteHead).toBe(CLONED_REPOSITORY.headCommit);
    expect(repository.syncStatus).toBe('UP_TO_DATE');
    // Carried over untouched from the row the route had already connected it under.
    expect(repository.connectedByUserId).toEqual(ANOTHER_USER_ID);

    // The project and its repository link already existed, memberless — this run's own
    // commit point is what grants the actor OWNER access, not either row's mere existence.
    const membership = await harness.memberRepo.findByCompositeKey(project.id, ANOTHER_USER_ID);
    expect(membership?.role.value).toBe('owner');

    const entries = await harness.auditRepo.findByProjectId(project.id);
    expect(entries.some((entry) => entry.action === 'git.operation_succeeded')).toBe(true);
  });

  test('imports files whose names hold any script, spaces, @, brackets, % and #', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    const names = ['Übersicht.adoc', 'images/logo@2x.png', 'notes (1).adoc', 'Kapitel [v2]/50% #3.adoc', '日本語.adoc'];
    harness.commandRunner.seedClone(REMOTE_URL, {
      ...CLONED_REPOSITORY,
      entries: [
        ...CLONED_REPOSITORY.entries,
        ...names.map((path) => ({ path, content: Buffer.from('x', 'utf8'), mimeType: path.endsWith('.png') ? 'image/png' : 'text/asciidoc' })),
      ],
    });

    const result = await harness.useCase.execute({ actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.leftOut).toEqual([]);
    const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
    const paths = nodes.map((node) => node.path.value);
    expect(paths).toEqual(expect.arrayContaining([...names.map((path) => `/${path}`), '/Kapitel [v2]']));
  });

  test('leaves out what a project can not hold, imports everything else, and names what was left out', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, {
      ...CLONED_REPOSITORY,
      entries: [
        ...CLONED_REPOSITORY.entries,
        { path: String.raw`drafts/back\slash.adoc`, content: Buffer.from('x', 'utf8'), mimeType: 'text/asciidoc' },
      ],
      skipped: [
        { path: 'vendor/theme', entry: 'submodule' },
        { path: 'latest.adoc', entry: 'symbolic_link' },
      ],
    });

    const result = await harness.useCase.execute({ actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.leftOut.map(({ path, kind, applied }) => ({ path, kind, applied }))).toEqual([
      { path: String.raw`drafts/back\slash.adoc`, kind: 'content_dropped_unsupported_name', applied: false },
      { path: 'vendor/theme', kind: 'entry_skipped_submodule', applied: false },
      { path: 'latest.adoc', kind: 'entry_skipped_symbolic_link', applied: false },
    ]);
    const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
    const paths = nodes.map((node) => node.path.value);
    expect(paths).toEqual(expect.arrayContaining(['/index.adoc', '/chapters/intro.adoc', '/images/logo.png']));
    expect(paths.some((value) => value.startsWith('/drafts'))).toBe(false);
  });

  test('records an imported binary file without a digest, so the next read computes it', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    const result = await harness.useCase.execute({ actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result.success).toBe(true);
    const imported = await harness.fileNodeRepo.findByProjectId(projectId);
    const logo = imported.find((node) => node.path.value === '/images/logo.png');
    expect(logo).toBeDefined();
    const asset = await harness.assetRepo.findById(logo!.id);
    expect(asset).not.toBeNull();
    expect(asset?.sha256).toBeNull();
  });

  test('builds the tree correctly: fresh ids, .git/.collab excluded', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
    const paths = nodes.map((node) => node.path.value).toSorted();
    expect(paths).toEqual(['/', '/chapters', '/chapters/intro.adoc', '/images', '/images/logo.png', '/index.adoc']);
    // Neither internal path was materialized as a node under any name.
    expect(nodes.some((node) => node.name === '.git' || node.name === '.collab')).toBe(false);

    const index = nodes.find((node) => node.path.value === '/index.adoc')!;
    const intro = nodes.find((node) => node.path.value === '/chapters/intro.adoc')!;
    const logo = nodes.find((node) => node.path.value === '/images/logo.png')!;

    const indexDocument = await harness.documentRepo.findByFileNodeId(index.id);
    const introDocument = await harness.documentRepo.findByFileNodeId(intro.id);
    expect(indexDocument).not.toBeNull();
    expect(introDocument).not.toBeNull();
    // Fresh, distinct ids — nothing here is copied from the remote or from one another.
    expect(indexDocument!.contentId.value).not.toBe(indexDocument!.yjsStateId.value);
    expect(indexDocument!.id.value).not.toBe(introDocument!.id.value);
    expect(indexDocument!.contentId.value).not.toBe(introDocument!.contentId.value);
    expect(indexDocument!.yjsStateId.value).not.toBe(introDocument!.yjsStateId.value);

    const logoAsset = await harness.assetRepo.findById(logo.id);
    expect(logoAsset).not.toBeNull();
    expect(logoAsset!.mimeType.value).toBe('image/png');
    expect(logoAsset!.sizeBytes).toBe(4n);

    expect(await harness.fileStore.read(projectId, FilePath.create('/index.adoc'))).toEqual(
      CLONED_REPOSITORY.entries[0].content,
    );
    expect(await harness.fileStore.read(projectId, FilePath.create('/images/logo.png'))).toEqual(
      CLONED_REPOSITORY.entries[2].content,
    );
  });

  test('imports every text file as an editable document and every binary file as an asset', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, {
      ...CLONED_REPOSITORY,
      entries: [
        { path: '.gitignore', content: Buffer.from('build/\n', 'utf8'), mimeType: 'application/octet-stream' },
        { path: 'README.md', content: Buffer.from('# Handbook\n', 'utf8'), mimeType: 'text/markdown' },
        { path: 'config/site.json', content: Buffer.from('{ "title": "x" }\n', 'utf8'), mimeType: 'application/json' },
        { path: 'images/logo.png', content: Buffer.from([0x89, 0x50, 0x4E, 0x47]), mimeType: 'image/png' },
        { path: 'manual.pdf', content: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xFF]), mimeType: 'application/pdf' },
      ],
    });

    const result = await harness.useCase.execute({ actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

    expect(result.success).toBe(true);
    const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
    const kindOf = async (path: string): Promise<string> => {
      const node = nodes.find((candidate) => candidate.path.value === path)!;
      const document = await harness.documentRepo.findByFileNodeId(node.id);
      const asset = await harness.assetRepo.findById(node.id);
      if (document !== null && asset === null) return `document ${document.mimeType.value}`;
      return asset !== null && document === null ? 'asset' : 'both or neither';
    };
    expect(await kindOf('/.gitignore')).toBe('document text/plain');
    expect(await kindOf('/README.md')).toBe('document text/markdown');
    expect(await kindOf('/config/site.json')).toBe('document text/plain');
    expect(await kindOf('/images/logo.png')).toBe('asset');
    expect(await kindOf('/manual.pdf')).toBe('asset');
  });

  test('clones the remote with the given credential and branch', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      branch: 'develop',
    });

    expect(harness.commandRunner.cloneCalls).toHaveLength(1);
    expect(harness.commandRunner.cloneCalls[0]).toEqual({
      projectId,
      remoteUrl: REMOTE_URL,
      token: TOKEN,
      username: 'x-access-token',
      branch: 'develop',
    });
  });

  test('clones a Bitbucket Data Center remote as the account a personal token belongs to, on the server the connection named', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    const dataCenterRemote = 'https://bitbucket.corp.example:7990/bb/scm/PROJ/repo.git';
    harness.commandRunner.seedClone(dataCenterRemote, CLONED_REPOSITORY);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'bitbucket-datacenter',
      remoteUrl: dataCenterRemote,
      token: TOKEN,
      accountUsername: 'jsmith',
    });

    expect(result.success).toBe(true);
    expect(harness.commandRunner.cloneCalls.map((call) => [call.username, call.serverUrl])).toEqual([
      ['jsmith', 'https://bitbucket.corp.example:7990/bb'],
    ]);
    const audited = await harness.auditRepo.findByProjectId(projectId);
    expect(audited.map((entry) => entry.metadata)).toContainEqual(
      expect.objectContaining({ kind: 'IMPORT', serverUrl: 'https://bitbucket.corp.example:7990/bb' }),
    );
  });

  test('refuses a Bitbucket Data Center import whose URL is not an /scm/ clone URL before cloning', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.corp.example/projects/PROJ/repos/repo',
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.cloneCalls).toHaveLength(0);
  });

  test('clones a Bitbucket Cloud remote with the x-token-auth token username', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'bitbucket',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(harness.commandRunner.cloneCalls.map((call) => call.username)).toEqual(['x-token-auth']);
  });

  describe('validation', () => {
    test('an invalid provider is rejected with ValidationError before any clone runs', async () => {
      const harness = buildHarness();

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId: ProjectId.create(randomUUID()),
        provider: 'not-a-real-provider',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      });

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
      expect(harness.commandRunner.cloneCalls).toHaveLength(0);
    });

    test('a malformed remote URL is rejected with ValidationError before any clone runs', async () => {
      const harness = buildHarness();

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId: ProjectId.create(randomUUID()),
        provider: 'github',
        remoteUrl: 'not a url; rm -rf /',
        token: TOKEN,
      });

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
      expect(harness.commandRunner.cloneCalls).toHaveLength(0);
    });

    test('a remote URL carrying a user name and token is refused before any clone runs, without repeating it', async () => {
      const harness = buildHarness();

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId: ProjectId.create(randomUUID()),
        provider: 'github',
        remoteUrl: 'https://octocat:ghp_inTheUrl@github.com/acme/handbook.git',
        token: TOKEN,
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(RemoteUrlHasCredentialsError);
        expect(result.error.message).not.toContain('ghp_inTheUrl');
      }
      expect(harness.commandRunner.cloneCalls).toHaveLength(0);
    });

    test('a remote that cannot be reached surfaces RepositoryUnreachableError, and nothing is left behind', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedCloneFailure(REMOTE_URL, new RepositoryUnreachableError());

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      });

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBeInstanceOf(RepositoryUnreachableError);
      expect(await harness.memberRepo.findByUserId(OWNER_ID)).toHaveLength(0);
    });
  });

  describe('all-or-nothing: a forced mid-import failure', () => {
    test('leaves no owner membership and no partial tree behind', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
      const removeProjectSpy = jest.spyOn(harness.fileStore, 'removeProject');
      const savedNodeIds = captureFileNodeIds(harness);
      // Let the tree start building, then force a failure partway through — proving a partially
      // materialized tree is rolled back entirely, not just one that never started.
      let documentSaves = 0;
      jest.spyOn(harness.documentRepo, 'save').mockImplementation(async () => {
        documentSaves += 1;
        if (documentSaves >= 1) throw new Error('document store unavailable');
      });

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      });

      expect(result.success).toBe(false);

      // The invisible project and its repository link persist (a route-created row this use
      // case never deletes), but no owner membership exists for it — unreachable both by the
      // composite key...
      expect(await harness.memberRepo.findByCompositeKey(projectId, OWNER_ID)).toBeNull();
      // ...and, equivalently, has no membership row for the actor who attempted the import.
      expect(await harness.memberRepo.findByUserId(OWNER_ID)).toHaveLength(0);

      await expectNoMaterializedTree(harness, projectId, savedNodeIds);
      expect(removeProjectSpy).toHaveBeenCalledWith(projectId);
    });

    test('reports the forced failure rather than throwing it', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
      jest.spyOn(harness.fileNodeRepo, 'save').mockRejectedValue(new Error('storage unavailable'));

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      });

      expect(result.success).toBe(false);
      expect(await harness.memberRepo.findByUserId(OWNER_ID)).toHaveLength(0);
    });

    test('cleans up the whole tree when the owner-membership row itself cannot be written', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
      const savedNodeIds = captureFileNodeIds(harness);
      jest.spyOn(harness.memberRepo, 'addMember').mockRejectedValue(new Error('deadlock detected'));

      const result = await harness.useCase.execute({
        actorId: OWNER_ID,
        projectId,
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: TOKEN,
      });

      // The membership row is the commit point, so an import that fails to write it — after
      // the whole tree and the repository link have already been built — is exactly the
      // residue nothing can ever surface: invisible to every read path, and so never found by
      // anything that walks visible projects. The project row itself legitimately persists;
      // what must not persist is the tree this run built on top of it.
      expect(result.success).toBe(false);
      expect(await harness.projectRepo.findById(projectId)).not.toBeNull();
      expect(await harness.memberRepo.findByUserId(OWNER_ID)).toHaveLength(0);
      await expectNoMaterializedTree(harness, projectId, savedNodeIds);
    });
  });

  test('a clone entry naming the internal root itself, or resolving to no path at all, is dropped', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, {
      defaultBranch: 'main',
      headCommit: CLONED_REPOSITORY.headCommit,
      entries: [
        { path: 'index.adoc', content: Buffer.from('= Handbook\n', 'utf8'), mimeType: 'text/asciidoc' },
        { path: '.git', content: Buffer.from('gitdir: elsewhere', 'utf8'), mimeType: 'text/plain' },
        { path: '.collab', content: Buffer.from('{}', 'utf8'), mimeType: 'application/json' },
        { path: '/', content: Buffer.from('', 'utf8'), mimeType: 'text/plain' },
      ],
    });

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(true);
    const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
    const paths = nodes.map((node) => node.path.value).toSorted();
    expect(paths).toEqual(['/', '/index.adoc']);
  });

  test('missing pre-allocated rows refuse with a GitCommandFailedError and no clone is attempted', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(GitCommandFailedError);
      expect(result.error.message).toContain(projectId.value);
    }
    expect(harness.commandRunner.cloneCalls).toHaveLength(0);
  });

  test('a domain failure raised mid-import is surfaced verbatim rather than flattened into a generic one', async () => {
    const harness = buildHarness();
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
    const raised = new ValidationError('the cloned tree could not be materialized');
    jest.spyOn(harness.documentRepo, 'save').mockRejectedValue(raised);

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBe(raised);
    expect(await harness.memberRepo.findByUserId(OWNER_ID)).toHaveLength(0);
  });

  test('a cleanup step that itself fails is logged and does not mask the import failure', async () => {
    const logger = makeLogger();
    const harness = buildHarness(logger);
    const projectId = ProjectId.create(randomUUID());
    await seedPendingImport(harness, projectId, OWNER_ID);
    harness.commandRunner.clone = async () => {
      jest.spyOn(harness.fileNodeRepo, 'findByProjectId').mockRejectedValue(new Error('tree read unavailable'));
      jest.spyOn(harness.fileStore, 'removeProject').mockRejectedValue('the file store went away');
      return { success: false, error: new RepositoryUnreachableError() };
    };

    const result = await harness.useCase.execute({
      actorId: OWNER_ID,
      projectId,
      provider: 'github',
      remoteUrl: REMOTE_URL,
      token: TOKEN,
    });

    // The clone's own refusal is what the caller sees, not either cleanup failure.
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryUnreachableError);
    expect(logger.warnCalls).toHaveLength(2);
    expect(logger.warnCalls[0].meta).toMatchObject({ error: 'tree read unavailable' });
    expect(logger.warnCalls[1].meta).toMatchObject({ error: 'the file store went away' });
  });

  describe('run again after the worker died', () => {
    it('ends in one complete project, at whatever moment that was', async () => {
      let died = true;
      for (let steps = 0; died; steps += 1) {
        const harness = buildHarness();
        const projectId = ProjectId.create(randomUUID());
        await seedPendingImport(harness, projectId, OWNER_ID);
        harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
        const input = { actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN };
        const first = await dyingAfter(harness, steps).execute(input).catch(() => null);
        died = first?.success !== true;

        const second = await harness.useCase.execute(input);

        expect(second.success).toBe(true);
        const nodes = await harness.fileNodeRepo.findByProjectId(projectId);
        expect(nodes.map((node) => node.path.value).toSorted()).toEqual([
          '/',
          '/chapters',
          '/chapters/intro.adoc',
          '/images',
          '/images/logo.png',
          '/index.adoc',
        ]);
        expect(await harness.memberRepo.findByProjectId(projectId)).toHaveLength(1);
      }
    });

    it('leaves what users have written since alone when the import had been committed', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
      const input = { actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN };
      await harness.useCase.execute(input);
      const written = Buffer.from('= Written since\n');
      await harness.fileStore.write(projectId, FilePath.create('/index.adoc'), written);
      const clone = jest.spyOn(harness.commandRunner, 'clone');

      const again = await harness.useCase.execute(input);

      expect(again.success).toBe(true);
      expect(clone).not.toHaveBeenCalled();
      expect(await harness.fileStore.read(projectId, FilePath.create('/index.adoc'))).toEqual(written);
    });

    it('does not take down a project whose commit went through although its answer was lost', async () => {
      const harness = buildHarness();
      const projectId = ProjectId.create(randomUUID());
      await seedPendingImport(harness, projectId, OWNER_ID);
      harness.commandRunner.seedClone(REMOTE_URL, CLONED_REPOSITORY);
      const addMember = harness.memberRepo.addMember.bind(harness.memberRepo);
      jest.spyOn(harness.memberRepo, 'addMember').mockImplementation(async (member) => {
        await addMember(member);
        throw new Error('the connection was lost');
      });

      await harness.useCase.execute({ actorId: OWNER_ID, projectId, provider: 'github', remoteUrl: REMOTE_URL, token: TOKEN });

      expect(await harness.fileNodeRepo.findByProjectId(projectId)).not.toHaveLength(0);
      expect(await harness.fileStore.read(projectId, FilePath.create('/index.adoc'))).not.toBeNull();
    });
  });
});
