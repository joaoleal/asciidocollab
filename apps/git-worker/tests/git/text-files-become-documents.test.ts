// Every text file a repository brings is an editable document, whatever its name: a `.gitignore`, a
// README, a JSON file. Only AsciiDoc documents and PDF themes used to be, so an imported `.gitignore`
// opened as "Preview not available for binary files" while the same file created in the app was
// editable. Binary files (pictures, PDFs) stay assets.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  GitOperation,
  GitOperationId,
  GitProvider,
  GitRepository,
  GitRepositoryId,
  Project,
  ProjectId,
  ProjectName,
  UserId,
} from '@asciidocollab/domain';
import type { FileNode } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { createImportHandler } from '../../src/dispatch/import-handler.js';
import { LiveProject } from '../helpers/live-project.js';
import { PULL, SWITCH, run } from '../helpers/conflict-scenarios.js';
import { commitAll, createTemporaryBareRemote, createTemporaryWorkingTree, pushToOrigin } from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';
import { InMemoryProjectRepository } from '../helpers/in-memory-project-repository.js';
import { InMemoryProjectMemberRepository } from '../helpers/in-memory-project-member-repository.js';
import { InMemoryGitRepositoryRepository } from '../helpers/in-memory-git-repository-repository.js';
import { InMemoryFileNodeRepository } from '../helpers/in-memory-file-node-repository.js';
import { InMemoryDocumentRepository } from '../helpers/in-memory-document-repository.js';
import { InMemoryAssetRepository } from '../helpers/in-memory-asset-repository.js';
import { InMemoryProjectFileStore } from '../helpers/in-memory-project-file-store.js';
import { InMemoryAuditLogRepository } from '../helpers/in-memory-audit-log-repository.js';
import { FakeImportCredentialSource } from '../helpers/fake-import-credential-source.js';

const USERNAME = 'x-access-token';
const TOKEN = 'text-files-token-DO-NOT-LEAK-7c40';
const LOOPBACK_HOST = '127.0.0.1';
const ACTOR_ID = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** A PNG signature and the start of a header: not text. */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]);
/** A PDF with a binary comment line, as PDF writers put one: not text. */
const PDF_BYTES = Buffer.concat([Buffer.from('%PDF-1.7\n%'), Buffer.from([0xE2, 0xE3, 0xCF, 0xD3, 0x00]), Buffer.from('\n')]);

/** What the repository brings: text files of several kinds, a picture and a PDF. */
const FILES: ReadonlyArray<readonly [string, Buffer]> = [
  ['.gitignore', Buffer.from('build/\n*.log\n')],
  ['docs/notes.md', Buffer.from('# Notes\n\nPlain Markdown.\n')],
  ['config/site.json', Buffer.from('{ "title": "Handbook" }\n')],
  ['images/logo.png', PNG_BYTES],
  ['manual.pdf', PDF_BYTES],
];

const EXPECTED_KINDS = {
  '.gitignore': 'document',
  'config/site.json': 'document',
  'docs/notes.md': 'document',
  'images/logo.png': 'asset',
  'manual.pdf': 'asset',
};

/** Writes every file of {@link FILES} below `tree`. */
async function writeFiles(tree: string): Promise<void> {
  for (const [file, content] of FILES) {
    await mkdir(path.dirname(path.join(tree, file)), { recursive: true });
    await writeFile(path.join(tree, file), content);
  }
}

/** What each file of {@link FILES} is stored as: exactly one of a document and an asset. */
async function kindsOf(
  nodes: readonly FileNode[],
  documents: InMemoryDocumentRepository,
  assets: InMemoryAssetRepository,
): Promise<Record<string, string>> {
  const kinds: Record<string, string> = {};
  for (const [file] of FILES) {
    const node = nodes.find((candidate) => candidate.path.value === `/${file}`);
    if (!node) {
      kinds[file] = 'missing';
      continue;
    }
    const document = await documents.findByFileNodeId(node.id);
    const asset = await assets.findById(node.id);
    if (document !== null && asset === null) kinds[file] = 'document';
    else if (asset !== null && document === null) kinds[file] = 'asset';
    else kinds[file] = 'both or neither';
  }
  return kinds;
}

describe.each([
  ['pull', PULL],
  ['branch switch', SWITCH],
] as const)('a %s that brings text and binary files', (_name, scenario) => {
  it('lands every text file as an editable document and every binary file as an asset', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await scenario.prepare(project, writeFiles);

    expect(await run(scenario, project)).toBe(scenario.clean);

    const nodes = await project.files.findByProjectId(project.projectId);
    expect(await kindsOf(nodes, project.documents, project.assets)).toEqual(EXPECTED_KINDS);
    expect(project.landedAnomalies).toEqual([]);
  });
});

describe('importing a repository with text and binary files', () => {
  let server: GitHttpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it('makes every text file an editable document and every binary file an asset', async () => {
    const bare = await createTemporaryBareRemote();
    const tree = await createTemporaryWorkingTree();
    await writeFile(path.join(tree, 'index.adoc'), '= Handbook\n');
    await writeFiles(tree);
    await commitAll(tree, 'text and binary files');
    await pushToOrigin(tree, bare);
    server = await startGitHttpServer({ projectRoot: path.join(bare, '..'), requireAuth: { username: USERNAME, password: TOKEN } });
    const remoteUrl = `${server.url}/repo.git`;

    const storageRoot = await createTestTemporaryDirectory('git-worker-test-text-import-');
    const projectId = ProjectId.create(randomUUID());
    const projects = new InMemoryProjectRepository();
    const repositories = new InMemoryGitRepositoryRepository();
    const files = new InMemoryFileNodeRepository();
    const documents = new InMemoryDocumentRepository();
    const assets = new InMemoryAssetRepository();
    const credentials = new FakeImportCredentialSource();
    await projects.save(new Project(projectId, ProjectName.create('Handbook'), null, [], null));
    await repositories.save(
      new GitRepository(
        GitRepositoryId.create(randomUUID()),
        projectId,
        GitProvider.create('github'),
        remoteUrl,
        projectId.value,
        'main',
        'DISCONNECTED',
        null,
        null,
        null,
        new Date(),
        ACTOR_ID,
      ),
    );
    credentials.seed(projectId, TOKEN);
    const handler = createImportHandler({
      projectRepository: projects,
      fileNodeRepository: files,
      documentRepository: documents,
      assetRepository: assets,
      fileStore: new InMemoryProjectFileStore(),
      gitRepositoryRepository: repositories,
      commandRunner: new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress),
      projectMemberRepository: new InMemoryProjectMemberRepository(),
      auditLogRepository: new InMemoryAuditLogRepository(),
      credentialSource: credentials,
    });

    const outcome = await handler(new GitOperation(GitOperationId.create(randomUUID()), projectId, 'IMPORT', 'RUNNING', ACTOR_ID, null));

    expect(outcome).toEqual({ kind: 'succeeded' });
    expect(await kindsOf(await files.findByProjectId(projectId), documents, assets)).toEqual(EXPECTED_KINDS);
  });
});
