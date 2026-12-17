// `.git` and `.collab` hold the platform's own metadata beside a project's files. A repository that has a
// file inside either (or a file of either name, in any letter case) was written straight into them by an
// import or pull, which broke saving collaboration state and, once such a file showed as changed,
// refused every discard. Now it is refused before anything is written.
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ProjectId, RepositoryHasReservedNamesError } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { LiveProject } from '../helpers/live-project.js';
import { PULL, SWITCH, run } from '../helpers/conflict-scenarios.js';
import {
  commitAll,
  createTemporaryBareRemote,
  createTemporaryStorageRootWithUninitializedProject,
  createTemporaryWorkingTree,
  pushToOrigin,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const USERNAME = 'x-access-token';
const TOKEN = 'reserved-names-token-DO-NOT-LEAK-5d21';
const LOOPBACK_HOST = '127.0.0.1';
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

const RESERVED_FILES = ['.collab/fresh', '.Collab/x', '.collab'];

/** Writes a file at `file` below `tree`, creating its folders. */
async function writeTreeFile(tree: string, file: string): Promise<void> {
  await mkdir(path.dirname(path.join(tree, file)), { recursive: true });
  await writeFile(path.join(tree, file), 'planted\n');
}

describe.each([
  ['pull', PULL],
  ['branch switch', SWITCH],
] as const)('a %s bringing a file inside the platform metadata', (_name, scenario) => {
  it.each(RESERVED_FILES)('is refused before anything is written: %s', async (file) => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await scenario.prepare(project, async (tree) => {
      await writeTreeFile(tree, 'chapter.adoc');
      await writeTreeFile(tree, file);
    });
    await project.write('index.adoc', 'my edit\n');
    const before = await project.state();

    expect(await run(scenario, project)).toBe('RepositoryHasReservedNamesError');

    expect(await project.state()).toEqual(before);
  });
});

describe('cloning or connecting a repository with a file inside the platform metadata', () => {
  let server: GitHttpServer | null = null;

  afterEach(async () => {
    await server?.close();
    server = null;
  });

  async function servedRemoteWith(file: string): Promise<string> {
    const bare = await createTemporaryBareRemote();
    const tree = await createTemporaryWorkingTree();
    await writeTreeFile(tree, 'index.adoc');
    await writeTreeFile(tree, file);
    await commitAll(tree, 'planted');
    await pushToOrigin(tree, bare);
    server = await startGitHttpServer({ projectRoot: path.join(bare, '..'), requireAuth: { username: USERNAME, password: TOKEN } });
    return `${server.url}/repo.git`;
  }

  it.each(RESERVED_FILES)('refuses an import before the project gets a working tree: %s', async (file) => {
    const remoteUrl = await servedRemoteWith(file);
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-reserved-clone-');
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440741');
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.clone({ projectId, remoteUrl, token: TOKEN, username: USERNAME });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryHasReservedNamesError);
    await expect(stat(path.join(storageRoot, projectId.value))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a connect, leaving the project without a repository', async () => {
    const remoteUrl = await servedRemoteWith('.collab/fresh');
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440742');
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(projectId.value, async (tree) => {
      await writeFile(path.join(tree, 'index.adoc'), 'mine\n');
    });
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const result = await runner.attachToRemote(projectId, { remoteUrl, token: TOKEN, username: USERNAME, branch: 'main' });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(RepositoryHasReservedNamesError);
    await expect(stat(path.join(storageRoot, projectId.value, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(storageRoot, projectId.value, '.collab', 'fresh'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
