import {
  AgentRefusedError,
  ApprovePendingAction,
  CommitExecutor,
  CommitForAgent,
  DirectWriteExecutor,
  GetAgentPendingAction,
  GitCommandFailedError,
  GitWriteGuard,
  HeldEditExecutor,
  ReadAgentGitDiff,
  ReadAgentGitLog,
  ReadAgentGitStatus,
  RepositoryNotConnectedError,
  RequestPushForAgent,
  ValidationError,
} from '../../../src';
import type { AgentGitDependencies, DomainError, PendingActionId, ProjectAgentPolicyChange, Result } from '../../../src';
import { AUDIT_AGENT_COMMITTED, AUDIT_AGENT_PUSH_REQUESTED, AUDIT_AGENT_READ } from '../../../src/audit-actions';
import { InMemoryProjectContentWrites } from '../../ports/git/in-memory-project-content-writes';
import { InMemoryProjectGitAccess, type FakeCommit } from '../../ports/git/in-memory-project-git-access';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { DIRECT_EDITS } from './agent-edit-world';
import { fileWorld, type FileWorld } from './agent-file-world';

const REQUEST = { principal: { grantId: GRANT } };
const DAY = '2026-12-10';
const GIT_SCOPES = ['projects:read', 'files:read', 'files:write', 'git:read', 'git:commit'] as const;
const COMMITS_AND_PUSHES: ProjectAgentPolicyChange = { ...DIRECT_EDITS, allowGitCommits: true, allowPushRequests: true };

interface GitWorld extends FileWorld {
  readonly git: InMemoryProjectGitAccess;
  readonly dependencies: AgentGitDependencies;
}

/** A project with a repository where the agent may read and write `chapters/**` and commit and ask to push. */
async function gitWorld(setup: Parameters<typeof fileWorld>[0] = {}): Promise<GitWorld> {
  const world = await fileWorld({ policy: COMMITS_AND_PUSHES, ...setup, grant: { scopes: [...GIT_SCOPES], pathPatterns: ['chapters/**'], ...setup.grant } });
  const git = new InMemoryProjectGitAccess();
  return { ...world, git, dependencies: { ...world.files, git } };
}

function commit(hash: string, message: string, ...paths: string[]): FakeCommit {
  return { hash: hash.padEnd(40, '0'), message, authorName: 'Ana', authoredAt: NOW, files: paths.map((path) => ({ path, previousPath: null })) };
}

function section(path: string, from = path): string {
  return `diff --git a/${from} b/${path}\n--- a/${from}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
}

// As git prints them: a name with a space ends its ---/+++ line with a tab, and a name with a control character,
// a quote or (unless core.quotePath is off) a non-ASCII byte is quoted with C escapes.
function spacedSection(path: string): string {
  return `diff --git a/${path} b/${path}\n--- a/${path}\t\n+++ b/${path}\t\n@@ -1 +1 @@\n-old\n+new\n`;
}

function addedSection(path: string): string {
  return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\t\n@@ -0,0 +1 @@\n+new\n`;
}

function quotedSection(escaped: string): string {
  return `diff --git "a/${escaped}" "b/${escaped}"\n--- "a/${escaped}"\n+++ "b/${escaped}"\n@@ -1 +1 @@\n-old\n+new\n`;
}

function quotedBinarySection(escaped: string): string {
  return `diff --git "a/${escaped}" "b/${escaped}"\nBinary files differ\n`;
}

function renameSection(from: string, to: string): string {
  return `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;
}

function quotedRenameSection(from: string, to: string): string {
  return `diff --git "a/${from}" b/${to}\nsimilarity index 100%\nrename from "${from}"\nrename to ${to}\n`;
}

async function errorOf<T>(result: Promise<Result<T, DomainError>>): Promise<DomainError> {
  const settled = await result;
  if (settled.success) throw new Error('expected a refusal');
  return settled.error;
}

async function reasonOf<T>(result: Promise<Result<T, DomainError>>): Promise<string> {
  const error = await errorOf(result);
  if (!(error instanceof AgentRefusedError)) throw new Error(`expected a refusal, got ${error.name}`);
  return error.refusal.reason;
}

async function valueOf<T>(result: Promise<Result<T, DomainError>>): Promise<T> {
  const settled = await result;
  if (!settled.success) throw new Error(`expected success, got ${settled.error.name}: ${settled.error.message}`);
  return settled.value;
}

async function metadataOf(world: FileWorld, action: string) {
  const entries = await world.audit.findAll();
  return entries.find((entry) => entry.action === action)?.metadata;
}

async function pendingOf(result: Promise<Result<{ kind: string; pendingActionId?: PendingActionId }, DomainError>>): Promise<PendingActionId> {
  const value = await valueOf(result);
  if (value.kind !== 'pending' || value.pendingActionId === undefined) throw new Error('expected a pending action');
  return value.pendingActionId;
}

function status(world: GitWorld) {
  return new ReadAgentGitStatus(world.dependencies).execute(REQUEST, { projectId: PROJECT });
}

function log(world: GitWorld, query: { path?: string | null; limit?: number; cursor?: string | null } = {}) {
  return new ReadAgentGitLog(world.dependencies).execute(REQUEST, { projectId: PROJECT, path: null, limit: 20, cursor: null, ...query });
}

function diff(world: GitWorld, query: { path?: string | null } = {}) {
  return new ReadAgentGitDiff(world.dependencies).execute(REQUEST, { projectId: PROJECT, path: null, from: null, to: null, ...query });
}

function commitFiles(world: GitWorld, files: string[], message = 'Rewrite the first chapter') {
  return new CommitForAgent(world.dependencies).execute(REQUEST, { projectId: PROJECT, message, files });
}

function requestPush(world: GitWorld) {
  return new RequestPushForAgent(world.dependencies).execute(REQUEST, { projectId: PROJECT });
}

/** Approves as the container does, with commits among what a waiting write may be. */
  function approver(world: GitWorld) {
    return new ApprovePendingAction({
      ...world.approvals,
      consumeQuota: world.quota,
      gitWriteGuard: world.decide.gitWriteGuard,
      executors: { DIRECT_WRITE: new DirectWriteExecutor(world.files, new HeldEditExecutor(world.direct), new CommitExecutor(world.dependencies)) },
    });
  }

describe('ReadAgentGitStatus', () => {
  it('lists only the changes inside the grant’s paths, read for the agent’s user', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, {
      branch: 'draft',
      changes: [
        { path: 'chapters/one.adoc', previousPath: null, changeType: 'modified', state: 'unstaged' },
        { path: 'secret/plan.adoc', previousPath: null, changeType: 'added', state: 'untracked' },
        { path: 'chapters/moved.adoc', previousPath: 'secret/moved.adoc', changeType: 'renamed', state: 'staged' },
      ],
    });
    const read = await valueOf(status(world));
    expect(read).toEqual({
      branch: 'draft',
      syncStatus: 'SYNCED',
      changes: [{ path: 'chapters/one.adoc', previousPath: null, changeType: 'modified', state: 'unstaged' }],
    });
    expect(world.git.calls).toEqual([{ method: 'status', projectId: PROJECT.value, actorId: USER.value }]);
    expect(await metadataOf(world, AUDIT_AGENT_READ)).toMatchObject({ operation: 'git.status' });
  });

  it('is refused without git:read, before git is asked', async () => {
    const world = await gitWorld({ grant: { scopes: ['projects:read', 'files:read'] } });
    world.git.connect(PROJECT);
    expect(await reasonOf(status(world))).toBe('scope');
    expect(world.git.calls).toEqual([]);
  });

  it('says when the project has no repository', async () => {
    const world = await gitWorld();
    expect(await errorOf(status(world))).toBeInstanceOf(RepositoryNotConnectedError);
  });
});

describe('ReadAgentGitLog', () => {
  it('lists the commits that touched the grant’s paths, naming only those files', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, {
      commits: [
        commit('c3', 'Both', 'chapters/one.adoc', 'secret/plan.adoc'),
        commit('c2', 'Hidden', 'secret/plan.adoc'),
        commit('c1', 'Renamed in', 'chapters/two.adoc'),
      ],
    });
    const page = await valueOf(log(world));
    expect(page.commits.map(({ message, files }) => ({ message, files }))).toEqual([
      { message: 'Both', files: ['chapters/one.adoc'] },
      { message: 'Renamed in', files: ['chapters/two.adoc'] },
    ]);
    expect(page.commits[0]).toMatchObject({ hash: 'c3'.padEnd(40, '0'), authorName: 'Ana', authoredAt: NOW });
    expect(page.next).toBeNull();
    expect(await metadataOf(world, AUDIT_AGENT_READ)).toMatchObject({ operation: 'git.log' });
  });

  it('hides a commit whose file came from outside the grant’s paths', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, { commits: [{ ...commit('c1', 'Moved in'), files: [{ path: 'chapters/two.adoc', previousPath: 'secret/two.adoc' }] }] });
    const page = await valueOf(log(world));
    expect(page.commits).toEqual([]);
  });

  it('reads at most a bounded page, and passes the next page on', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, { commits: Array.from({ length: 60 }, (_, index) => commit(`c${index}`, `Change ${index}`, 'chapters/one.adoc')) });
    const page = await valueOf(log(world, { limit: 500 }));
    expect(page.commits).toHaveLength(50);
    expect(page.next).toBe('50');
    expect(world.git.calls.filter(({ method }) => method === 'changedFiles')).toHaveLength(50);
    const rest = await valueOf(log(world, { cursor: page.next }));
    expect(rest.commits[0]?.message).toBe('Change 50');
  });

  it('answers a path outside the grant as a missing one, without asking git', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, { commits: [commit('c1', 'Hidden', 'secret/plan.adoc')] });
    expect(await reasonOf(log(world, { path: 'secret/plan.adoc' }))).toBe('not_in_grant');
    expect(world.git.calls).toEqual([]);
  });
});

describe('ReadAgentGitDiff', () => {
  it('keeps only the files inside the grant’s paths', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, {
      diffs: new Map([
        ['chapters/one.adoc', section('chapters/one.adoc')],
        ['chapters/two.adoc', section('chapters/two.adoc', 'secret/two.adoc')],
        ['secret/plan.adoc', section('secret/plan.adoc')],
      ]),
    });
    const read = await valueOf(diff(world));
    expect(read).toEqual({ files: ['chapters/one.adoc'], unified: section('chapters/one.adoc') });
    expect(await metadataOf(world, AUDIT_AGENT_READ)).toMatchObject({ operation: 'git.diff' });
  });

  it.each([
    ['a carriage return', '\r'],
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
  ])('takes no line after %s inside a changed line for the start of another file', async (_name, separator) => {
    const world = await gitWorld();
    const forged = `diff --git a/secret/plan.adoc b/secret/plan.adoc\n--- a/secret/plan.adoc\n+++ b/secret/plan.adoc\n@@ -1 +1 @@\n-old\n+x${separator}diff --git a/chapters/one.adoc b/chapters/one.adoc\n+the secret\n`;
    const shown = `diff --git a/chapters/one.adoc b/chapters/one.adoc\n--- a/chapters/one.adoc\n+++ b/chapters/one.adoc\n@@ -1 +1 @@\n-old\n+x${separator}diff --git a/secret/x b/secret/x\n+more\n`;
    world.git.connect(PROJECT, { diffs: new Map([['secret/plan.adoc', forged], ['chapters/one.adoc', shown]]) });
    expect(await valueOf(diff(world))).toEqual({ files: ['chapters/one.adoc'], unified: shown });
  });

  it('leaves out a file whose name it cannot read, rather than show what it may not', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, {
      diffs: new Map([
        ['a', 'diff --git "a/chapters/\\377.adoc" "b/chapters/\\377.adoc"\nBinary files differ\n'],
        ['b', 'diff --git "a/chapters/open.adoc b/chapters/open.adoc\nBinary files differ\n'],
        ['c', String.raw`diff --git "a/chapters/\q.adoc" "b/chapters/\q.adoc"` + '\nBinary files differ\n'],
        ['d', 'diff --git a/chapters/one.adoc b/chapters/two.adoc\nBinary files differ\n'],
      ]),
    });
    expect(await valueOf(diff(world))).toEqual({ files: [], unified: '' });
  });

  describe('reads the paths git prints for unusual names', () => {
    const parts = new Map([
      ['1', spacedSection('chapters/my file.adoc')],
      ['2', addedSection('chapters/new one.adoc')],
      ['3', quotedSection(String.raw`chapters/\303\251t\303\251.adoc`)],
      ['4', quotedSection(String.raw`chapters/tab\t\"q\".adoc`)],
      ['5', quotedBinarySection(String.raw`chapters/\303\274ber.png`)],
      ['6', renameSection('chapters/old name.adoc', 'chapters/new name.adoc')],
      ['7', spacedSection('secret/my plan.adoc')],
      ['8', quotedSection(String.raw`secret/\303\251t\303\251.adoc`)],
      ['9', renameSection('secret/old name.adoc', 'chapters/moved in.adoc')],
      ['a', quotedRenameSection(String.raw`secret/\303\251.adoc`, 'chapters/moved.adoc')],
      ['b', 'diff --git a/chapters/a b.png b/chapters/a b.png\nBinary files differ\n'],
    ]);
    const inChapters = [
      'chapters/my file.adoc',
      'chapters/new one.adoc',
      'chapters/été.adoc',
      'chapters/tab\t"q".adoc',
      'chapters/über.png',
      'chapters/new name.adoc',
      'chapters/a b.png',
    ];

    it('keeps each file inside a restricted grant’s paths under its real name, and leaves out the rest', async () => {
      const world = await gitWorld();
      world.git.connect(PROJECT, { diffs: parts });
      const read = await valueOf(diff(world));
      expect(read.files).toEqual(inChapters);
      expect(read.unified).toBe(['1', '2', '3', '4', '5', '6', 'b'].map((key) => parts.get(key)).join(''));
    });

    it('names every file without a stray tab or quoting when the grant reaches the whole project', async () => {
      const world = await gitWorld({ grant: { pathPatterns: [] } });
      world.git.connect(PROJECT, { diffs: parts });
      const read = await valueOf(diff(world));
      expect(read.files).toEqual([
        ...inChapters.slice(0, -1),
        'secret/my plan.adoc',
        'secret/été.adoc',
        'chapters/moved in.adoc',
        'chapters/moved.adoc',
        'chapters/a b.png',
      ]);
    });
  });

  it('answers a path outside the grant as a missing one', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT);
    expect(await reasonOf(diff(world, { path: 'secret/plan.adoc' }))).toBe('not_in_grant');
    expect(world.git.calls).toEqual([]);
  });

  it('refuses a difference larger than one read may return', async () => {
    const world = await gitWorld();
    await world.settings.setDefaults({ readMaxBytes: 40 });
    world.git.connect(PROJECT, { diffs: new Map([['chapters/one.adoc', section('chapters/one.adoc')]]) });
    expect(await reasonOf(diff(world))).toBe('limit');
  });
});

describe('CommitForAgent', () => {
  it('commits the named files as the agent’s user, audited and counted against the day', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT, { changes: [{ path: 'chapters/one.adoc', previousPath: null, changeType: 'modified', state: 'unstaged' }] });
    const result = await valueOf(commitFiles(world, ['chapters/one.adoc']));
    if (result.kind !== 'applied') throw new Error('expected a commit');
    expect(result.value).toMatchObject({ message: 'Rewrite the first chapter' });
    expect(repository.commits[0]?.files).toEqual([{ path: 'chapters/one.adoc', previousPath: null }]);
    expect(world.git.calls.at(-1)).toEqual({ method: 'commit', projectId: PROJECT.value, actorId: USER.value });
    expect(await metadataOf(world, AUDIT_AGENT_COMMITTED)).toMatchObject({
      via: 'agent',
      hash: result.value.hash,
      files: ['chapters/one.adoc'],
    });
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(1);
  });

  it('keeps the commit for a person, committing nothing, when approval became required right before committing', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT, { changes: [{ path: 'chapters/one.adoc', previousPath: null, changeType: 'modified', state: 'unstaged' }] });
    const charging = world.dependencies.consumeQuota;
    const dependencies: AgentGitDependencies = {
      ...world.dependencies,
      consumeQuota: {
        async charge(input, write, applied) {
          await world.settings.setMode('approval_required');
          return charging.charge(input, write, applied);
        },
      },
    };
    const result = await valueOf(new CommitForAgent(dependencies).execute(REQUEST, { projectId: PROJECT, message: 'm', files: ['chapters/one.adoc'] }));
    if (result.kind !== 'pending') throw new Error('expected a pending action');
    expect(await world.pendingActions.findById(PROJECT, result.pendingActionId)).toMatchObject({ kind: 'DIRECT_WRITE' });
    expect(repository.commits).toEqual([]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('does not use up the day when git makes no commit', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT);
    world.git.commit = async () => ({ success: false, error: new GitCommandFailedError('Nothing to commit.') });
    expect(await errorOf(commitFiles(world, ['chapters/one.adoc']))).toBeInstanceOf(GitCommandFailedError);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('answers a file outside the grant as a missing one, committing nothing', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT);
    expect(await reasonOf(commitFiles(world, ['chapters/one.adoc', 'secret/plan.adoc']))).toBe('not_in_grant');
    expect(repository.commits).toEqual([]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('answers a rename from outside the grant as a missing file, committing nothing', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT, { changes: [{ path: 'chapters/one.adoc', previousPath: 'secret/plan.adoc', changeType: 'renamed', state: 'unstaged' }] });
    expect(await reasonOf(commitFiles(world, ['chapters/one.adoc']))).toBe('not_in_grant');
    expect(repository.commits).toEqual([]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  it('commits a rename within the grant, with the file it came from', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT, { changes: [{ path: 'chapters/one.adoc', previousPath: 'chapters/old.adoc', changeType: 'renamed', state: 'unstaged' }] });
    const result = await valueOf(commitFiles(world, ['chapters/one.adoc']));
    expect(result.kind).toBe('applied');
    expect(repository.commits).toHaveLength(1);
  });

  it('is refused while the project’s switch for commits is off', async () => {
    const world = await gitWorld({ policy: DIRECT_EDITS });
    world.git.connect(PROJECT);
    expect(await reasonOf(commitFiles(world, ['chapters/one.adoc']))).toBe('project_switch');
  });

  it('is refused without git:commit', async () => {
    const world = await gitWorld({ grant: { scopes: ['projects:read', 'files:read', 'git:read'] } });
    world.git.connect(PROJECT);
    expect(await reasonOf(commitFiles(world, ['chapters/one.adoc']))).toBe('scope');
  });

  it('refuses a commit without a message or without files', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT);
    expect(await errorOf(commitFiles(world, ['chapters/one.adoc'], '   '))).toBeInstanceOf(ValidationError);
    expect(await errorOf(commitFiles(world, []))).toBeInstanceOf(ValidationError);
    expect(world.git.calls).toEqual([]);
  });

  it('is refused when the switch goes off between the two authorizations, without using up the day', async () => {
    const world = await gitWorld();
    const repository = world.git.connect(PROJECT);
    const charging = world.dependencies.consumeQuota;
    const dependencies: AgentGitDependencies = {
      ...world.dependencies,
      consumeQuota: {
        async charge(input, write, applied) {
          await world.setPolicy({ allowGitCommits: false });
          return charging.charge(input, write, applied);
        },
      },
    };
    const refused = await new CommitForAgent(dependencies).execute(REQUEST, { projectId: PROJECT, message: 'm', files: ['chapters/one.adoc'] });
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentRefusedError);
    expect(repository.commits).toEqual([]);
    expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);
  });

  describe('while the instance requires approval', () => {

    it('keeps the commit for a person, listing the files, and commits and counts it once approved', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      const repository = world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc', 'chapters/two.adoc']));
      expect(repository.commits).toEqual([]);
      const action = await world.pendingActions.findById(PROJECT, actionId);
      expect(action?.kind).toBe('DIRECT_WRITE');
      expect(action?.effects).toEqual(['Commits 2 files: Rewrite the first chapter', 'chapters/one.adoc', 'chapters/two.adoc']);
      expect(await world.usage.usedOn(GRANT, DAY)).toBe(0);

      const approved = await approver(world).execute({ actorId: USER, projectId: PROJECT, actionId });
      expect(approved).toMatchObject({ success: true, value: { state: 'APPLIED' } });
      expect(repository.commits[0]?.files.map(({ path }) => path)).toEqual(['chapters/one.adoc', 'chapters/two.adoc']);
      expect(await world.usage.usedOn(GRANT, DAY)).toBe(1);
      expect(await metadataOf(world, AUDIT_AGENT_COMMITTED)).toMatchObject({ pendingActionId: actionId.value, approvedById: USER.value });
    });

    it('commits outside the announcement of a file write, which git’s commit waits for', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      const repository = world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc']));
      const writes = new InMemoryProjectContentWrites();
      const committing = world.git.commit.bind(world.git);
      world.git.commit = async (projectId, actorId, input) =>
        (await writes.areFinished(projectId)) ? committing(projectId, actorId, input) : { success: false, error: new GitCommandFailedError('Files of the project are still being written.') };
      const approve = new ApprovePendingAction({
        ...world.approvals,
        consumeQuota: world.quota,
        gitWriteGuard: new GitWriteGuard(writes, world.gitOperations),
        executors: { DIRECT_WRITE: new DirectWriteExecutor(world.files, new HeldEditExecutor(world.direct), new CommitExecutor(world.dependencies)) },
      });
      expect(await approve.execute({ actorId: USER, projectId: PROJECT, actionId })).toMatchObject({ value: { state: 'APPLIED' } });
      expect(repository.commits).toHaveLength(1);
    });

    it('answers a rename from outside the grant as a missing file before keeping anything', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      world.git.connect(PROJECT, { changes: [{ path: 'chapters/one.adoc', previousPath: 'secret/plan.adoc', changeType: 'renamed', state: 'unstaged' }] });
      expect(await reasonOf(commitFiles(world, ['chapters/one.adoc']))).toBe('not_in_grant');
    });

    it('fails, committing nothing, once a file it names became a rename from outside the grant', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      const repository = world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc']));
      repository.changes.push({ path: 'chapters/one.adoc', previousPath: 'secret/plan.adoc', changeType: 'renamed', state: 'unstaged' });
      expect(await approver(world).execute({ actorId: USER, projectId: PROJECT, actionId })).toMatchObject({ value: { state: 'FAILED' } });
      expect(repository.commits).toEqual([]);
    });

    it('fails once the project switched commits off', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      const repository = world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc']));
      await world.setPolicy({ allowGitCommits: false });
      expect(await approver(world).execute({ actorId: USER, projectId: PROJECT, actionId })).toMatchObject({ value: { state: 'FAILED' } });
      expect(repository.commits).toEqual([]);
    });

    it('fails with git’s reason when git refuses', async () => {
      const world = await gitWorld();
      await world.settings.setMode('approval_required');
      world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc']));
      world.git.failure = new RepositoryNotConnectedError();
      const approved = await approver(world).execute({ actorId: USER, projectId: PROJECT, actionId });
      expect(approved).toMatchObject({ value: { state: 'FAILED' } });
    });

    it('is hidden from the agent once a file it names leaves the grant’s paths', async () => {
      const world = await gitWorld({ grant: { pathPatterns: ['chapters/**', 'drafts/**'] } });
      await world.settings.setMode('approval_required');
      world.git.connect(PROJECT);
      const actionId = await pendingOf(commitFiles(world, ['chapters/one.adoc']));
      const grant = await world.grants.findById(GRANT);
      if (grant === null) throw new Error('no grant');
      await world.grants.save(grant.changeAccess({ pathPatterns: ['drafts/**'] }, NOW));
      const read = new GetAgentPendingAction({ ...world.dependencies, pendingActions: world.pendingActions }).execute(REQUEST, { projectId: PROJECT, actionId });
      expect(await reasonOf(read)).toBe('not_in_grant');
    });
  });
});

describe('RequestPushForAgent', () => {
  it('always waits for a person, listing every commit the push would send', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT, { commits: [commit('c2', 'Second\n\nbody', 'chapters/two.adoc'), commit('c1', 'First', 'secret/plan.adoc')], unpushed: 2 });
    const { pendingActionId: actionId } = await valueOf(requestPush(world));
    const action = await world.pendingActions.findById(PROJECT, actionId);
    expect(action?.kind).toBe('PUSH');
    expect(action?.effects).toEqual(['Pushes 2 commits of main to the remote', 'c200000 Second', 'c100000 First']);
    expect(await world.gitOperations.findActiveOperation(PROJECT)).toBeNull();
    expect(await metadataOf(world, AUDIT_AGENT_PUSH_REQUESTED)).toMatchObject({ via: 'agent', pendingActionId: actionId.value, commits: 2 });
  });

  it('is refused while the project’s switch for push requests is off', async () => {
    const world = await gitWorld({ policy: DIRECT_EDITS });
    world.git.connect(PROJECT, { commits: [commit('c1', 'First', 'chapters/one.adoc')], unpushed: 1 });
    expect(await reasonOf(requestPush(world))).toBe('project_switch');
  });

  it('refuses when there is nothing to push', async () => {
    const world = await gitWorld();
    world.git.connect(PROJECT);
    expect(await errorOf(requestPush(world))).toBeInstanceOf(ValidationError);
    expect(await world.pendingActions.countOpenForProject(PROJECT)).toBe(0);
  });
});
