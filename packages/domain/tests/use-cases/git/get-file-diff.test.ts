import { FILE_DIFF_MAX_CONTENT_BYTES, GetFileDiffUseCase } from '../../../src/use-cases/git/get-file-diff';
import { RepositoryNotConnectedError } from '../../../src/errors/git/repository-not-connected';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { GitRepository } from '../../../src/entities/git-repository';
import { FileNode } from '../../../src/entities/file-node';
import { Document } from '../../../src/entities/document';
import { GitRepositoryId } from '../../../src/value-objects/ids/git-repository-id';
import { GitProvider } from '../../../src/value-objects/project/git-provider';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import type { CollaborativeContentReader } from '../../../src/ports/storage/collaborative-content-reader';
import type { GitFileVersions } from '../../../src/ports/git/git-command-runner';
import { InMemoryGitRepositoryRepository } from '../../ports/project/in-memory-git-repository.repository';
import { InMemoryGitCommandRunner } from '../../ports/git/in-memory-git-command-runner';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryCollaborationSessionRepository } from '../../ports/project/in-memory-collaboration-session-repository';

const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440020');
const ROOT_NODE_ID = FileNodeId.create('550e8400-e29b-41d4-a716-446655440030');
const COMMIT = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
const OPEN_PATH = 'chapters/intro.adoc';
const DORMANT_PATH = 'chapters/appendix.adoc';
const LIVE_TEXT = '= Introduction\nTyped a moment ago';

function makeFile(gitPath: string, suffix: string): { node: FileNode; document: Document } {
  const node = new FileNode(
    FileNodeId.create(`550e8400-e29b-41d4-a716-4466554${suffix}0`),
    PROJECT_ID,
    ROOT_NODE_ID,
    gitPath.split('/').at(-1) ?? gitPath,
    FileNodeType.create('file'),
    FilePath.create('/' + gitPath),
  );
  const document = new Document(
    DocumentId.create(`550e8400-e29b-41d4-a716-4466554${suffix}1`),
    node.id,
    ContentId.create(`550e8400-e29b-41d4-a716-4466554${suffix}2`),
    YjsStateId.create(`550e8400-e29b-41d4-a716-4466554${suffix}3`),
    MimeType.create('text/asciidoc'),
  );
  return { node, document };
}

const openFile = makeFile(OPEN_PATH, '6001');
const dormantFile = makeFile(DORMANT_PATH, '6002');

type ReadResult = { success: true; value: string | null } | { success: false; error: Error };

async function buildHarness(options: { connected?: boolean; live?: ReadResult } = {}) {
  const { connected = true, live = { success: true, value: LIVE_TEXT } } = options;
  const gitRepositoryRepo = new InMemoryGitRepositoryRepository();
  const commandRunner = new InMemoryGitCommandRunner();
  const fileNodeRepo = new InMemoryFileNodeRepository();
  const documentRepo = new InMemoryDocumentRepository();
  const collaborationSessionRepo = new InMemoryCollaborationSessionRepository();
  const readContent = jest.fn(async () => live);
  const reader: CollaborativeContentReader = { readContent };

  for (const { node, document } of [openFile, dormantFile]) {
    await fileNodeRepo.save(node);
    await documentRepo.save(document);
  }
  await collaborationSessionRepo.open(PROJECT_ID, openFile.document.id);

  if (connected) {
    await gitRepositoryRepo.save(
      new GitRepository(
        GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440098'),
        PROJECT_ID,
        GitProvider.create('github'),
        'https://github.com/example/repo.git',
        PROJECT_ID.value,
      ),
    );
  }

  const useCase = new GetFileDiffUseCase(
    gitRepositoryRepo,
    commandRunner,
    fileNodeRepo,
    documentRepo,
    collaborationSessionRepo,
    reader,
  );
  return { useCase, commandRunner, readContent };
}

function seed(harness: { commandRunner: InMemoryGitCommandRunner }, versions: GitFileVersions): void {
  harness.commandRunner.seedFileVersions(PROJECT_ID, versions);
}

describe('GetFileDiffUseCase', () => {
  test("returns both full texts of a commit's modified file, asking for the size cap", async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'text', content: 'old\n' }, new: { kind: 'text', content: 'new\n' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: OPEN_PATH, commit: COMMIT });

    expect(result).toEqual({
      success: true,
      value: {
        path: OPEN_PATH,
        status: 'modified',
        oldContent: 'old\n',
        newContent: 'new\n',
        isBinary: false,
        tooLarge: false,
      },
    });
    expect(harness.commandRunner.readFileVersionsCalls).toEqual([
      {
        projectId: PROJECT_ID,
        input: { commit: COMMIT, path: OPEN_PATH, maxBytes: FILE_DIFF_MAX_CONTENT_BYTES },
      },
    ]);
    // A commit's content is history: an open editor's live text has nothing to do with it.
    expect(harness.readContent).not.toHaveBeenCalled();
  });

  test('reports a file with no old side as added and one with no new side as removed', async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'absent' }, new: { kind: 'text', content: 'hello' } });
    const added = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'a.adoc', commit: COMMIT });
    expect(added.success && added.value).toMatchObject({ status: 'added', oldContent: '', newContent: 'hello' });

    seed(harness, { old: { kind: 'text', content: 'bye' }, new: { kind: 'absent' } });
    const removed = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'a.adoc', commit: COMMIT });
    expect(removed.success && removed.value).toMatchObject({ status: 'removed', oldContent: 'bye', newContent: '' });
  });

  test('reports a file read from a different previous path as renamed, carrying that path', async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'text', content: 'same' }, new: { kind: 'text', content: 'same' } });

    const result = await harness.useCase.execute({
      projectId: PROJECT_ID,
      path: '/new.adoc',
      oldPath: '/old.adoc',
      commit: COMMIT,
    });

    expect(result.success && result.value).toMatchObject({ path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' });
    expect(harness.commandRunner.readFileVersionsCalls[0].input).toMatchObject({ path: 'new.adoc', oldPath: 'old.adoc' });
  });

  test('sends no text for a binary side and flags the file', async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'text', content: 'was text' }, new: { kind: 'binary' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'logo.png', commit: COMMIT });

    expect(result.success && result.value).toMatchObject({
      oldContent: '',
      newContent: '',
      isBinary: true,
      tooLarge: false,
    });
  });

  test('sends no text for a side over the size cap and flags the file', async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'tooLarge' }, new: { kind: 'text', content: 'small' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'big.adoc', commit: COMMIT });

    expect(result.success && result.value).toMatchObject({
      oldContent: '',
      newContent: '',
      isBinary: false,
      tooLarge: true,
    });
  });

  test("uses an open file's live editor text as the working tree's new side", async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'text', content: '= Introduction\n' }, new: { kind: 'text', content: 'stale disk copy' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: '/' + OPEN_PATH });

    expect(result.success && result.value).toMatchObject({ oldContent: '= Introduction\n', newContent: LIVE_TEXT });
    expect(harness.commandRunner.readFileVersionsCalls[0].input).toEqual({
      path: OPEN_PATH,
      maxBytes: FILE_DIFF_MAX_CONTENT_BYTES,
    });
  });

  test("flags an open file whose live text exceeds the size cap instead of sending it", async () => {
    const harness = await buildHarness({ live: { success: true, value: 'x'.repeat(FILE_DIFF_MAX_CONTENT_BYTES + 1) } });
    seed(harness, { old: { kind: 'text', content: 'x' }, new: { kind: 'text', content: 'x' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: OPEN_PATH });

    expect(result.success && result.value).toMatchObject({ newContent: '', oldContent: '', tooLarge: true });
  });

  test("refuses rather than show stale text when an open file's live text cannot be read", async () => {
    const harness = await buildHarness({ live: { success: false, error: new Error('collab down') } });
    seed(harness, { old: { kind: 'text', content: 'x' }, new: { kind: 'text', content: 'stale' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: OPEN_PATH });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(GitCommandFailedError);
  });

  test('reads a working-tree file nobody has open from disk', async () => {
    const harness = await buildHarness();
    seed(harness, { old: { kind: 'text', content: 'a' }, new: { kind: 'text', content: 'b' } });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: DORMANT_PATH });

    expect(result.success && result.value).toMatchObject({ oldContent: 'a', newContent: 'b' });
    expect(harness.readContent).not.toHaveBeenCalled();
  });

  test('refuses a file that exists on neither side of the change', async () => {
    const harness = await buildHarness();

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'nowhere.adoc', commit: COMMIT });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
  });

  test.each([
    ['a path that climbs out of the repository', { path: 'a/../../x.adoc' }],
    ['a previous path that climbs out of the repository', { path: 'x.adoc', oldPath: '../x.adoc' }],
    ['an empty path', { path: '/' }],
    ['a commit that is not a bare hash', { path: 'x.adoc', commit: 'main' }],
  ])('refuses %s without reading the repository', async (_label, fields) => {
    const harness = await buildHarness();

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, ...fields });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(harness.commandRunner.readFileVersionsCalls).toHaveLength(0);
  });

  test('refuses a project with no connected repository', async () => {
    const harness = await buildHarness({ connected: false });

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'x.adoc', commit: COMMIT });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryNotConnectedError);
  });

  test('passes through the failure the read itself fails with', async () => {
    const harness = await buildHarness();
    const failure = new GitCommandFailedError('The file versions could not be read.');
    harness.commandRunner.seedFileVersionsFailure(PROJECT_ID, failure);

    const result = await harness.useCase.execute({ projectId: PROJECT_ID, path: 'x.adoc', commit: COMMIT });

    expect(result).toEqual({ success: false, error: failure });
  });
});
