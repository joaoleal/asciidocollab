// Regresses the owner-configured git-ignore patterns never reaching the working tree's `.gitignore`.
// `PUT /api/projects/:id/git-ignore-patterns` persists `project.gitIgnorePatterns` precisely so the
// worker merges them into the managed `.gitignore` — but `initializeAndPublish` hardcoded `null` for
// the user patterns, so an owner's `build/` was echoed back by the GET endpoint while the publish
// committed and pushed the very directory they had excluded. Worse, `null` ALSO meant "the project
// has none", so a re-initialize of a project whose `.gitignore` already carried a user block rewrote
// that block EMPTY, dropping patterns that were already there.
//
// Both halves are pinned down here against a real git working tree and a real served remote: the
// persisted patterns must appear in the file (and keep the matching paths out of the published
// commit), and a caller that cannot know the patterns must preserve the block already present rather
// than emptying it.
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Project, ProjectId, ProjectName } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import { type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { buildManagedGitignore } from '../../src/git/managed-gitignore.js';
import {
  createTemporaryBareRemote,
  createTemporaryStorageRootWithUninitializedProject,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { InMemoryProjectRepository } from '../helpers/in-memory-project-repository.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';

const execFile = promisify(execFileCallback);

/** The out-of-band credential the served remote demands (its username is git-worker's fixed one). */
const USERNAME = 'x-access-token';
const TOKEN = 'super-secret-gitignore-token-DO-NOT-LEAK-4f19';

/** The loopback host the test git-HTTP server binds to; allowlisted so the egress gate admits it. */
const LOOPBACK_HOST = '127.0.0.1';

/**
 * A {@link HostAddressResolver} that answers every lookup with a fixed public IP literal, so the
 * egress gate admits the loopback-bound test server (see `initialize-and-publish.test.ts`, which uses
 * the identical seam).
 */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

/** Every path `git ls-files` reports as tracked in the working tree. */
async function listTrackedPaths(cwd: string): Promise<string[]> {
  const { stdout } = await execFile('git', ['ls-files'], { cwd });
  return stdout.split('\n').filter((line) => line.length > 0);
}

/** A project entity carrying `patterns` as its persisted maintainer-editable ignore patterns. */
function projectWithPatterns(projectId: ProjectId, patterns: string | null): Project {
  return new Project(projectId, ProjectName.create('Handbook'), null, [], null, undefined, null, null, null, patterns);
}

describe('RealGitCommandRunner.initializeAndPublish (managed .gitignore user patterns)', () => {
  let server: GitHttpServer;

  afterEach(async () => {
    await server.close();
  });

  it('writes the project’s persisted patterns into the managed .gitignore, keeping the matching paths out of the published commit', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440701');
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(
      projectId.value,
      async (workingTree) => {
        await writeFile(path.join(workingTree, 'document.adoc'), '= Title\n\nBody.\n');
        // The owner's `build/` output: present in the working tree, and must never be published.
        await mkdir(path.join(workingTree, 'build'), { recursive: true });
        await writeFile(path.join(workingTree, 'build', 'output.html'), '<html></html>\n');
      },
    );
    const cwd = path.join(storageRoot, projectId.value);

    // The persisted patterns the owner set through the owner-gated route.
    const projectRepository = new InMemoryProjectRepository();
    await projectRepository.save(projectWithPatterns(projectId, 'build/\n*.log'));

    const bareRemote = await createTemporaryBareRemote();
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });

    const runner = new RealGitCommandRunner(
      storageRoot,
      [LOOPBACK_HOST],
      resolveToPublicAddress,
      undefined,
      undefined,
      undefined,
      projectRepository,
    );
    const result = await runner.initializeAndPublish(projectId, {
      author: COMMIT_AUTHOR,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN, username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);

    // The regression: the owner's patterns really are in the file the publish wrote...
    const written = await readFile(path.join(cwd, '.gitignore'), 'utf8');
    expect(written).toContain('build/');
    expect(written).toContain('*.log');
    // ...alongside the internal managed entries, which are never traded away for them.
    expect(written).toContain('.collab/');

    // ...and they took effect: `git add -A` never staged the excluded output, so the published commit
    // carries the document (and the .gitignore itself) but not `build/`.
    const tracked = await listTrackedPaths(cwd);
    expect(tracked).toContain('document.adoc');
    expect(tracked).toContain('.gitignore');
    expect(tracked).not.toContain('build/output.html');
  });

  it('never empties a user block already in the .gitignore when the patterns cannot be read', async () => {
    const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440702');
    // A project that was published before and torn back down: `initializeAndPublish`'s all-or-nothing
    // cleanup removes `.git` but never the project's files, so a retry starts from a working tree
    // whose `.gitignore` still carries the user block the previous generation wrote.
    const previousGeneration = buildManagedGitignore(null, 'legacy/\n*.bak');
    const storageRoot = await createTemporaryStorageRootWithUninitializedProject(
      projectId.value,
      async (workingTree) => {
        await writeFile(path.join(workingTree, 'document.adoc'), '= Title\n\nBody.\n');
        await writeFile(path.join(workingTree, '.gitignore'), previousGeneration);
        await mkdir(path.join(workingTree, 'legacy'), { recursive: true });
        await writeFile(path.join(workingTree, 'legacy', 'old.html'), '<html></html>\n');
      },
    );
    const cwd = path.join(storageRoot, projectId.value);

    const bareRemote = await createTemporaryBareRemote();
    server = await startGitHttpServer({
      projectRoot: path.join(bareRemote, '..'),
      requireAuth: { username: USERNAME, password: TOKEN },
    });

    // NO project repository: the runner cannot read the project's patterns, which is exactly the
    // "unknown" state the hardcoded `null` used to be indistinguishable from.
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
    const result = await runner.initializeAndPublish(projectId, {
      author: COMMIT_AUTHOR,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN, username: USERNAME,
      branch: 'main',
    });

    expect(result.success).toBe(true);

    // The pre-existing user block SURVIVES the regeneration rather than being rewritten empty...
    const written = await readFile(path.join(cwd, '.gitignore'), 'utf8');
    expect(written).toContain('legacy/');
    expect(written).toContain('*.bak');
    expect(written).toContain('.collab/');

    // ...so the paths it excluded stay excluded from the published commit.
    const tracked = await listTrackedPaths(cwd);
    expect(tracked).toContain('document.adoc');
    expect(tracked).not.toContain('legacy/old.html');
  });

  /** Every path the published branch holds on the served remote. */
  async function listPublishedPaths(bareRemote: string): Promise<string[]> {
    const { stdout } = await execFile('git', ['ls-tree', '-r', '--name-only', 'main'], { cwd: bareRemote });
    return stdout.split('\n').filter((line) => line.length > 0);
  }

  it.each([
    ['a saved project pattern', '!.collab/', null],
    ['a line of the .gitignore outside the managed blocks', null, '!.collab/\n!*.tmp\n'],
  ])(
    'never publishes the collaboration state or a temporary file when %s re-includes them',
    async (_source, patterns, ownGitignore) => {
      const projectId = ProjectId.create('550e8400-e29b-41d4-a716-446655440703');
      const storageRoot = await createTemporaryStorageRootWithUninitializedProject(
        projectId.value,
        async (workingTree) => {
          await writeFile(path.join(workingTree, 'document.adoc'), '= Title\n\nBody.\n');
          if (ownGitignore !== null) await writeFile(path.join(workingTree, '.gitignore'), ownGitignore);
          await mkdir(path.join(workingTree, '.collab'), { recursive: true });
          await writeFile(path.join(workingTree, '.collab', 'yjs-state.bin'), 'yjs-blob');
          await writeFile(path.join(workingTree, 'document.adoc.tmp'), 'partial atomic write');
        },
      );

      const projectRepository = new InMemoryProjectRepository();
      await projectRepository.save(projectWithPatterns(projectId, patterns));

      const bareRemote = await createTemporaryBareRemote();
      server = await startGitHttpServer({
        projectRoot: path.join(bareRemote, '..'),
        requireAuth: { username: USERNAME, password: TOKEN },
      });

      const runner = new RealGitCommandRunner(
        storageRoot,
        [LOOPBACK_HOST],
        resolveToPublicAddress,
        undefined,
        undefined,
        undefined,
        projectRepository,
      );
      const result = await runner.initializeAndPublish(projectId, {
        author: COMMIT_AUTHOR,
        remoteUrl: `${server.url}/repo.git`,
        token: TOKEN,
        username: USERNAME,
        branch: 'main',
      });

      expect(result.success).toBe(true);
      const published = await listPublishedPaths(bareRemote);
      expect(published).toContain('document.adoc');
      expect(published.filter((entry) => entry.startsWith('.collab/') || entry.endsWith('.tmp'))).toEqual([]);
    },
  );
});
