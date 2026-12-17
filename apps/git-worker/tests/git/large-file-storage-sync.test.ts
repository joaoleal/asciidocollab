import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GitOperationId, ProjectId } from '@asciidocollab/domain';
import { RealGitCommandRunner } from '../../src/git/git-command-runner.js';
import type { HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { configureGitCaBundle } from '../../src/git/run-git-command.js';
import { createBitbucketServerProbe } from '../../src/git/bitbucket-server-probe.js';
import { createPinnedHttpsTransport, loadTrustedCertificates } from '../../src/git/pinned-https.js';
import type { UserDataCenterServerPolicy } from '../../src/git/remote-egress-guard.js';
import {
  createPushedLfsRepoPair,
  createTemporaryStorageRootWithUninitializedProject,
  pushLfsCommit,
  type PushedLfsRepoPair,
} from '../helpers/temporary-git-repo.js';
import { startGitHttpServer, type GitHttpServer } from '../helpers/git-http-server.js';
import { createTestCertificateAuthority, type TestCertificateAuthority } from '../helpers/test-certificate-authority.js';
import { COMMIT_AUTHOR } from '../helpers/commit-author.js';
import { createTestTemporaryDirectory } from '../helpers/temporary-directory.js';

const execFile = promisify(execFileCallback);

const USERNAME = 'x-access-token';
const TOKEN = 'lfs-sync-token-DO-NOT-LEAK-27ab';
const LOOPBACK_HOST = '127.0.0.1';
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440061');

/** Not in any DNS: git and git-lfs can reach the server under this name ONLY through the worker's pin. */
const DATACENTER_HOST = 'bitbucket.test';
const DATACENTER_USERNAME = 'x-token-auth';
const BITBUCKET_ANSWER = {
  status: 200,
  body: JSON.stringify({ version: '9.4.2', buildNumber: '9004002', buildDate: '1712345678901', displayName: 'Bitbucket' }),
};

/** Admits the loopback-bound test server through the egress gate (see attach-to-remote.test.ts). */
const resolveToPublicAddress: HostAddressResolver = async () => [{ address: '93.184.216.34' }];

const SECOND_PATH = 'assets/second.bin';
const SECOND_CONTENT = Buffer.from(`a second diagram ${'\u0000þ'.repeat(48)}\n`, 'latin1');

/** Plain `git` without the developer's own config, so no LFS filter of theirs runs. */
async function plainGit(cwd: string, arguments_: string[]): Promise<string> {
  const result = await execFile('git', arguments_, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  return result.stdout.trim();
}

/** How many requests a server received on its LFS API (batch or lock verification). */
function lfsApiRequests(server: GitHttpServer): number {
  return server.requestPathsSeen.filter((requestPath) => requestPath.includes('/info/lfs/')).length;
}

interface AttachedProject {
  readonly fixture: PushedLfsRepoPair;
  readonly runner: RealGitCommandRunner;
  readonly server: GitHttpServer;
  readonly remoteUrl: string;
  readonly serverUrl: string | undefined;
  readonly username: string;
  readonly cwd: string;
}

interface AttachOptions {
  /** Reach the remote as a user-named Data Center server instead of an allowlisted host. */
  readonly dataCenter?: { readonly authority: TestCertificateAuthority; readonly resolveHost: HostAddressResolver };
}

/**
 * A project attached to an LFS remote's `main`, its files equal to the branch's (so nothing reads
 * as changed but the managed `.gitignore`).
 */
async function attachedLfsProject(servers: GitHttpServer[], options: AttachOptions = {}): Promise<AttachedProject> {
  const fixture = await createPushedLfsRepoPair();
  const dataCenter = options.dataCenter;
  const username = dataCenter ? DATACENTER_USERNAME : USERNAME;
  const server = await startGitHttpServer({
    projectRoot: fixture.remoteProjectRoot,
    requireAuth: { username, password: TOKEN },
    lfsObjects: fixture.lfsObjects,
    ...(dataCenter
      ? {
          tls: { key: dataCenter.authority.serverKey, cert: dataCenter.authority.serverCertificate },
          urlHost: DATACENTER_HOST,
          stripPathPrefix: '/scm/DOCS',
          applicationProperties: BITBUCKET_ANSWER,
        }
      : {}),
  });
  servers.push(server);
  const storageRoot = await createTemporaryStorageRootWithUninitializedProject(PROJECT_ID.value, async (tree) => {
    await writeFile(path.join(tree, 'index.adoc'), '= Handbook\n');
    await writeFile(path.join(tree, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    await mkdir(path.join(tree, 'assets'), { recursive: true });
    await writeFile(path.join(tree, fixture.lfsPath), fixture.content);
  });

  let runner: RealGitCommandRunner;
  if (dataCenter) {
    const policy: UserDataCenterServerPolicy = {
      enabled: true,
      denyCidrs: [],
      probe: createBitbucketServerProbe({
        transport: createPinnedHttpsTransport(await loadTrustedCertificates(dataCenter.authority.caPath)),
      }),
      trustedCertificates: await loadTrustedCertificates(dataCenter.authority.caPath),
    };
    runner = new RealGitCommandRunner(
      storageRoot, [], dataCenter.resolveHost, undefined, 500, 10_485_760, undefined, [DATACENTER_HOST], policy,
    );
  } else {
    runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);
  }

  const remoteUrl = dataCenter ? `${server.url}/scm/DOCS/repo.git` : `${server.url}/repo.git`;
  const serverUrl = dataCenter ? server.url : undefined;
  const attached = await runner.attachToRemote(PROJECT_ID, {
    remoteUrl,
    token: TOKEN,
    username,
    branch: 'main',
    ...(serverUrl === undefined ? {} : { serverUrl }),
  });
  expect(attached.success).toBe(true);
  return { fixture, runner, server, remoteUrl, serverUrl, username, cwd: path.join(storageRoot, PROJECT_ID.value) };
}

/** Runs a pull the way `PullChangesUseCase` does: fetch the branch, then merge it. */
async function pull(project: AttachedProject) {
  const fetched = await project.runner.fetch(PROJECT_ID, {
    remoteUrl: project.remoteUrl,
    token: TOKEN,
    username: project.username,
    branch: 'main',
    ...(project.serverUrl === undefined ? {} : { serverUrl: project.serverUrl }),
  });
  expect(fetched.success).toBe(true);
  return project.runner.merge(PROJECT_ID, { author: COMMIT_AUTHOR, branch: 'main', flush: [], operationId: GitOperationId.create(randomUUID()) });
}

/**
 * Gives the project a local `feature` branch the way a remote branch reaches it, straight from the
 * bare remote and without any LFS transfer — so its objects are NOT in the local store.
 */
async function createLocalFeatureBranch(project: AttachedProject): Promise<void> {
  await plainGit(project.cwd, ['fetch', '-q', project.fixture.remotePath, 'refs/heads/feature:refs/heads/feature']);
}

/** Runs a branch switch the way the switch handler does: the large files first, then the checkout. */
async function switchToFeature(project: AttachedProject) {
  const fetched = await project.runner.fetchLargeFilesForBranch(PROJECT_ID, {
    remoteUrl: project.remoteUrl,
    token: TOKEN,
    username: project.username,
    branch: 'feature',
    ...(project.serverUrl === undefined ? {} : { serverUrl: project.serverUrl }),
  });
  expect(fetched.success).toBe(true);
  return project.runner.checkout(PROJECT_ID, {
    branch: 'feature',
    flush: [],
    stashLocal: true,
    operationId: GitOperationId.create(randomUUID()),
  });
}

describe('Large File Storage objects a pull or a branch switch brings in (real git-lfs)', () => {
  const servers: GitHttpServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('an import writes an LFS file with its real content, not its pointer', async () => {
    const fixture = await createPushedLfsRepoPair();
    const server = await startGitHttpServer({
      projectRoot: fixture.remoteProjectRoot,
      requireAuth: { username: USERNAME, password: TOKEN },
      lfsObjects: fixture.lfsObjects,
    });
    servers.push(server);
    const storageRoot = await createTestTemporaryDirectory('git-worker-test-lfs-clone-');
    const runner = new RealGitCommandRunner(storageRoot, [LOOPBACK_HOST], resolveToPublicAddress);

    const cloned = await runner.clone({
      projectId: PROJECT_ID,
      remoteUrl: `${server.url}/repo.git`,
      token: TOKEN,
      username: USERNAME,
    });

    expect(cloned.success).toBe(true);
    const onDisk = await readFile(path.join(storageRoot, PROJECT_ID.value, fixture.lfsPath));
    expect(onDisk.equals(fixture.content)).toBe(true);
  });

  it('a pull writes a newly tracked LFS file with its real content, not its pointer', async () => {
    const project = await attachedLfsProject(servers);
    const oid = await pushLfsCommit(project.fixture, 'main', SECOND_PATH, SECOND_CONTENT);

    const merged = await pull(project);

    expect(merged.success).toBe(true);
    const onDisk = await readFile(path.join(project.cwd, SECOND_PATH));
    expect(onDisk.equals(SECOND_CONTENT)).toBe(true);
    expect(project.server.lfsObjectsServed).toContain(oid);
  });

  it('a pull that changes an LFS file lands the new content', async () => {
    const project = await attachedLfsProject(servers);
    await pushLfsCommit(project.fixture, 'main', project.fixture.lfsPath, SECOND_CONTENT);

    const merged = await pull(project);

    expect(merged.success).toBe(true);
    const onDisk = await readFile(path.join(project.cwd, project.fixture.lfsPath));
    expect(onDisk.equals(SECOND_CONTENT)).toBe(true);
  });

  it('a branch switch writes the target branch’s LFS file with its real content', async () => {
    const project = await attachedLfsProject(servers);
    const oid = await pushLfsCommit(project.fixture, 'feature', SECOND_PATH, SECOND_CONTENT);
    await createLocalFeatureBranch(project);

    const switched = await switchToFeature(project);

    expect(switched.success).toBe(true);
    const onDisk = await readFile(path.join(project.cwd, SECOND_PATH));
    expect(onDisk.equals(SECOND_CONTENT)).toBe(true);
    expect(project.server.lfsObjectsServed).toContain(oid);
  });

  it('downloads nothing for a branch that tracks no new LFS content', async () => {
    const project = await attachedLfsProject(servers);
    await createLocalFeatureBranchWithoutLfs(project);
    const before = lfsApiRequests(project.server);

    const fetched = await project.runner.fetchLargeFilesForBranch(PROJECT_ID, {
      remoteUrl: project.remoteUrl,
      token: TOKEN,
      username: project.username,
      branch: 'plain',
    });

    expect(fetched.success).toBe(true);
    // The branch's LFS objects are all in the local store already, so the server is not asked again.
    expect(project.server.lfsObjectsServed).toEqual([...project.fixture.lfsObjects.keys()]);
    expect(lfsApiRequests(project.server)).toBe(before);
  });

  it('a checkout never contacts the LFS server itself: a missing object fails the switch instead', async () => {
    const project = await attachedLfsProject(servers);
    const oid = await pushLfsCommit(project.fixture, 'feature', SECOND_PATH, SECOND_CONTENT);
    await createLocalFeatureBranch(project);
    const lfsRequestsBefore = lfsApiRequests(project.server);

    const switched = await project.runner.checkout(PROJECT_ID, {
      branch: 'feature',
      flush: [],
      stashLocal: true,
      operationId: GitOperationId.create(randomUUID()),
    });

    expect(switched.success).toBe(false);
    expect(lfsApiRequests(project.server)).toBe(lfsRequestsBefore);
    expect(project.server.lfsObjectsServed).not.toContain(oid);
    expect(await plainGit(project.cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
  });
});

/** A local branch `plain` at `main`, whose LFS objects the attach already downloaded. */
async function createLocalFeatureBranchWithoutLfs(project: AttachedProject): Promise<void> {
  await plainGit(project.cwd, ['branch', 'plain', 'main']);
}

/** Answers the vetted loopback address, recording every lookup the worker made. */
function countingResolver(): { resolveHost: HostAddressResolver; lookups: string[] } {
  const lookups: string[] = [];
  return {
    lookups,
    resolveHost: async (host) => {
      lookups.push(host);
      return [{ address: '127.0.0.1' }];
    },
  };
}

/**
 * The same through a user-named Data Center server: git-lfs ignores git's `http.curloptResolve`, and
 * the server's name resolves nowhere, so a transfer that resolved it again (instead of going through
 * the pinned proxy) would fail — and against a real server could be steered elsewhere.
 */
describe('Large File Storage objects a pull or a switch brings in from a user-named Data Center server', () => {
  const servers: GitHttpServer[] = [];
  let authority: TestCertificateAuthority;

  beforeAll(async () => {
    authority = await createTestCertificateAuthority(DATACENTER_HOST);
    configureGitCaBundle(authority.caPath);
  });

  afterAll(() => {
    configureGitCaBundle(null);
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('a pull smudges the new LFS file through the pin, resolving the name only when admitting', async () => {
    const { resolveHost, lookups } = countingResolver();
    const project = await attachedLfsProject(servers, { dataCenter: { authority, resolveHost } });
    const oid = await pushLfsCommit(project.fixture, 'main', SECOND_PATH, SECOND_CONTENT);

    const merged = await pull(project);

    expect(merged.success).toBe(true);
    const onDisk = await readFile(path.join(project.cwd, SECOND_PATH));
    expect(onDisk.equals(SECOND_CONTENT)).toBe(true);
    expect(project.server.lfsObjectsServed).toContain(oid);
    // One admission for the attach, one for the pull's fetch — git-lfs never resolved it itself.
    expect(lookups).toEqual([DATACENTER_HOST, DATACENTER_HOST]);
  });

  it('a branch switch smudges the target branch’s LFS file through the pin', async () => {
    const { resolveHost, lookups } = countingResolver();
    const project = await attachedLfsProject(servers, { dataCenter: { authority, resolveHost } });
    const oid = await pushLfsCommit(project.fixture, 'feature', SECOND_PATH, SECOND_CONTENT);
    await createLocalFeatureBranch(project);

    const switched = await switchToFeature(project);

    expect(switched.success).toBe(true);
    const onDisk = await readFile(path.join(project.cwd, SECOND_PATH));
    expect(onDisk.equals(SECOND_CONTENT)).toBe(true);
    expect(project.server.lfsObjectsServed).toContain(oid);
    expect(lookups).toEqual([DATACENTER_HOST, DATACENTER_HOST]);
  });
});

describe('the LFS upload a push makes (real git-lfs)', () => {
  const servers: GitHttpServer[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('goes to the remote’s own LFS endpoint even when the repository’s .lfsconfig names another host', async () => {
    const project = await attachedLfsProject(servers);
    const elsewhere = await startGitHttpServer({ projectRoot: project.fixture.remoteProjectRoot, lfsObjects: new Map() });
    servers.push(elsewhere);
    const redirected = `${elsewhere.url}/repo.git/info/lfs`;
    await writeFile(
      path.join(project.cwd, '.lfsconfig'),
      [
        '[lfs]',
        `\turl = ${redirected}`,
        `\tpushurl = ${redirected}`,
        `[lfs "${project.remoteUrl}/info/lfs"]`,
        '\taccess = none',
        '[remote "origin"]',
        `\tlfsurl = ${redirected}`,
        `\tlfspushurl = ${redirected}`,
        '',
      ].join('\n'),
    );
    await writeFile(path.join(project.cwd, project.fixture.lfsPath), SECOND_CONTENT);
    const oid = createHash('sha256').update(SECOND_CONTENT).digest('hex');
    await project.runner.stage(PROJECT_ID, ['.lfsconfig', project.fixture.lfsPath]);
    const committed = await project.runner.commit(PROJECT_ID, {
      message: 'Redraw the diagram',
      author: { name: 'Ada Editor', email: 'ada@example.com' },
      flush: [],
    });
    expect(committed.success).toBe(true);

    const pushed = await project.runner.push(PROJECT_ID, {
      remoteUrl: project.remoteUrl,
      token: TOKEN,
      username: project.username,
      branch: 'main',
    });

    expect(pushed.success).toBe(true);
    expect(project.server.lfsObjectsReceived).toEqual([oid]);
    expect(elsewhere.requestPathsSeen).toEqual([]);
  });
});
