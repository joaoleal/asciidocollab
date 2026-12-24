import { createHash } from 'node:crypto';
import {
  ApprovePendingAction,
  BinaryReplaceExecutor,
  CreateAgentFile,
  DeleteAgentFile,
  DeleteFileExecutor,
  DirectWriteExecutor,
  HeldEditExecutor,
  MimeType,
  MoveAgentFile,
  MoveFileExecutor,
  PushExecutor,
  ReauthenticationRequiredError,
  RejectPendingAction,
  ReplaceAgentBinary,
  AgentUploadAsset,
  StagedAssetId,
  SweepPendingActionsUseCase,
} from '../../../src';
import type { AgentFileWriteResult, DomainError, EnqueueGitOperationInput, GitOperation, JsonObject, PendingAction, PendingActionId, ProjectAgentPolicyChange, Result } from '../../../src';
import { AUDIT_AGENT_FILE_CREATED, AUDIT_AGENT_FILE_DELETED, AUDIT_AGENT_FILE_REPLACED, AUDIT_AGENT_FILE_UPLOADED } from '../../../src/audit-actions';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { OWNER } from './agent-edit-world';
import { fileWorld, type FileWorld } from './agent-file-world';
import { stageBytes } from '../../../src/use-cases/agent/agent-file-support';
import { InMemoryProjectGitAccess, type FakeCommit } from '../../ports/git/in-memory-project-git-access';

const REQUEST = { principal: { grantId: GRANT } };
const PNG = Buffer.from('a picture');
const NEW_PNG = Buffer.from('another picture');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** The commits a push would send, newest first, when the agent asked for it. */
const OUTGOING = ['b'.repeat(40), 'a'.repeat(40)];

/** A push request as the agent's request keeps it: the branch and the commits it listed. */
const LISTED_PUSH: JsonObject = { branch: 'main', commits: [...OUTGOING] };

function commitOf(hash: string): FakeCommit {
  return { hash, message: `commit ${hash.slice(0, 7)}`, authorName: 'Writer', authoredAt: NOW, files: [] };
}

const ALLOW_PUSH: ProjectAgentPolicyChange = {
  mode: 'ALLOWED',
  allowDirectEdits: true,
  allowNewFiles: true,
  allowGitCommits: true,
  allowPushRequests: true,
  deleteMove: 'WITH_APPROVAL',
};

interface ExecutorWorld extends FileWorld {
  /** Every push queued, as handed to the queue. */
  readonly queued: EnqueueGitOperationInput[];
  /** The project's repository, as the process that runs git would answer about it. */
  readonly git: InMemoryProjectGitAccess;
  approve(actionId: PendingActionId, options?: { actorId?: typeof USER; reauthenticatedAt?: Date | null }): ReturnType<ApprovePendingAction['execute']>;
  reject(actionId: PendingActionId): ReturnType<RejectPendingAction['execute']>;
  action(actionId: PendingActionId): Promise<PendingAction>;
}

async function executorWorld(setup: Parameters<typeof fileWorld>[0] = {}): Promise<ExecutorWorld> {
  const world = await fileWorld({ grant: { scopes: ['projects:read', 'files:read', 'files:write', 'files:create', 'files:delete', 'review:write', 'git:commit'] }, ...setup });
  const queued: EnqueueGitOperationInput[] = [];
  const git = new InMemoryProjectGitAccess();
  git.connect(PROJECT, { branch: 'main', commits: OUTGOING.map(commitOf), unpushed: OUTGOING.length });
  const gitOperations = {
    async enqueue(input: EnqueueGitOperationInput): Promise<GitOperation> {
      queued.push(input);
      return world.gitOperations.enqueue(input);
    },
  };
  const staged = { assets: world.stagedAssets, store: world.stagedStore };
  const approve = new ApprovePendingAction({
    ...world.approvals,
    consumeQuota: world.quota,
    gitWriteGuard: world.decide.gitWriteGuard,
    executors: {
      DELETE: new DeleteFileExecutor(world.files),
      MOVE: new MoveFileExecutor(world.files),
      BINARY_REPLACE: new BinaryReplaceExecutor(world.files),
      DIRECT_WRITE: new DirectWriteExecutor(world.files, new HeldEditExecutor(world.direct)),
      PUSH: new PushExecutor({ ...world.files, members: world.members, gitOperations, git }),
    },
  });
  const reject = new RejectPendingAction({ ...world.approvals, staged });
  return {
    ...world,
    queued,
    git,
    approve: (actionId, { actorId = USER, reauthenticatedAt } = {}) =>
      approve.execute({ actorId, projectId: PROJECT, actionId, ...(reauthenticatedAt === undefined ? {} : { reauthenticatedAt }) }),
    reject: (actionId) => reject.execute({ actorId: USER, projectId: PROJECT, actionId }),
    async action(actionId) {
      const action = await world.pendingActions.findById(PROJECT, actionId);
      if (action === null) throw new Error('no action');
      return action;
    },
  };
}

async function pending(result: Promise<Result<AgentFileWriteResult<unknown>, DomainError>>): Promise<PendingActionId> {
  const settled = await result;
  if (!settled.success || settled.value.kind !== 'pending') throw new Error('expected a pending action');
  return settled.value.pendingActionId;
}

async function entryOf(world: FileWorld, action: string) {
  const entries = await world.audit.findAll();
  return entries.find((entry) => entry.action === action);
}

function agentEvents(world: FileWorld) {
  return world.events.published.flatMap(({ event }) => (event.type === 'agent-file-changed' ? [event] : []));
}

async function replaceWaits(world: ExecutorWorld) {
  const file = await world.binaryFile(PROJECT, 'cover.png', PNG, 800);
  const actionId = await pending(
    new ReplaceAgentBinary(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, ifMatch: `sha256:${digest(PNG)}`, mediaType: 'image/png', bytes: NEW_PNG }),
  );
  return { file, actionId };
}

async function pushWaits(world: ExecutorWorld, payload: JsonObject = LISTED_PUSH) {
  const grant = await world.grants.findById(GRANT);
  if (grant === null) throw new Error('no grant');
  const kept = await world.createPendingAction.execute({ grant, agentName: 'Writer', projectId: PROJECT, kind: 'PUSH', requestedById: null, payload, effects: ['Pushes main'] });
  if (!kept.success) throw new Error('not kept');
  return kept.value.id;
}

describe('approving a delete', () => {
  it('deletes the file through the people’s delete, as the agent’s, and says who approved it', async () => {
    const world = await executorWorld();
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const actionId = await pending(new DeleteAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file }));
    const approved = await world.approve(actionId, { actorId: OWNER });
    expect(approved).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(await world.nodeAt('old.adoc')).toBeUndefined();
    const entry = await entryOf(world, AUDIT_AGENT_FILE_DELETED);
    expect(entry?.metadata).toMatchObject({ via: 'agent', path: 'old.adoc', pendingActionId: actionId.value, approvedById: OWNER.value });
    expect(agentEvents(world)).toEqual([{ type: 'agent-file-changed', change: 'deleted', fileNodeId: file.value, grantId: GRANT.value, approved: true }]);
  });

  it('fails, changing nothing, when the file was moved since the agent asked', async () => {
    const world = await executorWorld();
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const actionId = await pending(new DeleteAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file }));
    await world.files.fileTree.rename.execute(USER, file, 'renamed.adoc', PROJECT);
    const approved = await world.approve(actionId);
    expect(approved).toMatchObject({ success: true, value: { state: 'FAILED' } });
    const action = await world.action(actionId);
    expect(action.failureReason).toContain('moved');
    expect(await world.nodeAt('renamed.adoc')).toBeDefined();
  });

  it('fails, deleting nothing, when people wrote in the file since the agent asked', async () => {
    const world = await executorWorld();
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const actionId = await pending(new DeleteAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file }));
    const document = await world.files.documents.findByFileNodeId(file);
    if (document === null) throw new Error('no document');
    world.collaboration.seed({ projectId: PROJECT, yjsStateId: document.yjsStateId }, 'text, and a chapter written since');
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    const action = await world.action(actionId);
    expect(action.failureReason).toContain('changed after the agent asked');
    expect(await world.nodeAt('old.adoc')).toBeDefined();
  });

  it('deletes a binary file that is as it was, and not one replaced since the agent asked', async () => {
    const world = await executorWorld();
    const same = await world.binaryFile(PROJECT, 'same.png', PNG, 800);
    const replaced = await world.binaryFile(PROJECT, 'replaced.png', PNG, 810);
    const ask = (fileNodeId: typeof same) => pending(new DeleteAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId }));
    const [first, second] = [await ask(same), await ask(replaced)];
    await world.files.fileTree.uploads.replaceContent(USER, PROJECT, replaced, MimeType.create('image/png'), NEW_PNG, digest(PNG));
    expect(await world.approve(first)).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(await world.approve(second)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.nodeAt('same.png')).toBeUndefined();
    expect(await world.nodeAt('replaced.png')).toBeDefined();
  });

  it('fails when the project stopped letting agents delete', async () => {
    const world = await executorWorld();
    const file = await world.textFile(PROJECT, 'old.adoc', 'text', 800);
    const actionId = await pending(new DeleteAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file }));
    await world.setPolicy({ deleteMove: 'NEVER' });
    const approved = await world.approve(actionId);
    expect(approved).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.nodeAt('old.adoc')).toBeDefined();
  });
});

describe('approving a move', () => {
  it('moves the file where the agent asked', async () => {
    const world = await executorWorld();
    await world.folder('chapters', 700);
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const actionId = await pending(new MoveAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, newPath: 'chapters/one.adoc' }));
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(await world.nodeAt('chapters/one.adoc')).toBeDefined();
  });

  it('fails when a file took the destination since', async () => {
    const world = await executorWorld();
    const file = await world.textFile(PROJECT, 'draft.adoc', 'text', 800);
    const actionId = await pending(new MoveAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, newPath: 'final.adoc' }));
    await world.textFile(PROJECT, 'final.adoc', 'other', 810);
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.nodeAt('draft.adoc')).toBeDefined();
  });

  it('fails when the destination left the agent’s paths since', async () => {
    const world = await executorWorld({ grant: { pathPatterns: ['chapters/**', 'drafts/**'], scopes: ['files:read', 'files:delete'] } });
    await world.folder('chapters', 700);
    await world.folder('drafts', 701);
    const file = await world.textFile(PROJECT, 'chapters/a.adoc', 'text', 800);
    const actionId = await pending(new MoveAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, newPath: 'drafts/a.adoc' }));
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    await world.grants.save(grant.changeAccess({ pathPatterns: ['chapters/**'] }, NOW));
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.nodeAt('chapters/a.adoc')).toBeDefined();
  });
});

describe('approving a binary replacement', () => {
  it('writes the staged bytes and lets them go', async () => {
    const world = await executorWorld();
    const { file, actionId } = await replaceWaits(world);
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(await world.stored('cover.png')).toEqual(NEW_PNG);
    const asset = await world.assets.findById(file);
    expect(asset?.sha256).toBe(digest(NEW_PNG));
    expect(await entryOf(world, AUDIT_AGENT_FILE_REPLACED)).toBeDefined();
    expect(world.stagedAssets.records.size).toBe(0);
    expect(world.stagedStore.files.size).toBe(0);
  });

  it('fails, changing nothing, when the file changed since the agent read it', async () => {
    const world = await executorWorld();
    const { file, actionId } = await replaceWaits(world);
    const asset = await world.assets.findById(file);
    if (asset === null) throw new Error('no asset');
    await world.files.fileTree.uploads.replaceContent(USER, PROJECT, file, asset.mimeType, Buffer.from('a person’s picture'), asset.sha256 ?? '');
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    const stored = await world.stored('cover.png');
    expect(stored?.toString()).toBe('a person’s picture');
    expect(world.stagedAssets.records.size).toBe(0);
  });

  it('checks the staged bytes again, as an upload would be', async () => {
    const world = await executorWorld();
    const { actionId } = await replaceWaits(world);
    world.sniffer.refuseBytes(NEW_PNG.toString());
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.stored('cover.png')).toEqual(PNG);
  });

  it('lets the staged bytes go when nobody decided within the day', async () => {
    const world = await executorWorld();
    await replaceWaits(world);
    world.clock.advance(24 * 60 * 60 * 1000 + 1);
    const sweep = new SweepPendingActionsUseCase({ ...world.approvals, collabDeadlineMs: 5000, staged: { assets: world.stagedAssets, store: world.stagedStore } });
    expect(await sweep.execute()).toMatchObject({ expired: 1 });
    expect(world.stagedAssets.records.size).toBe(0);
    expect(world.stagedStore.files.size).toBe(0);
  });

  it('lets the staged bytes go when the replacement is turned down', async () => {
    const world = await executorWorld();
    const { actionId } = await replaceWaits(world);
    await world.reject(actionId);
    expect(world.stagedAssets.records.size).toBe(0);
    expect(world.stagedStore.files.size).toBe(0);
  });
});

describe('approving a write that waited for the instance', () => {
  it('creates the new text file', async () => {
    const world = await executorWorld();
    await world.settings.setMode('approval_required');
    const actionId = await pending(new CreateAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, path: 'new.adoc', content: '= New\n' }));
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    const stored = await world.stored('new.adoc');
    expect(stored?.toString()).toBe('= New\n');
    expect(await entryOf(world, AUDIT_AGENT_FILE_CREATED)).toBeDefined();
  });

  it('uploads the staged file, checked again, and lets the bytes go', async () => {
    const world = await executorWorld();
    await world.settings.setMode('approval_required');
    const actionId = await pending(new AgentUploadAsset(world.files).execute(REQUEST, { projectId: PROJECT, path: 'cover.png', mediaType: 'image/png', bytes: PNG }));
    const { payload } = await world.action(actionId);
    const staged = payload.stagedAssetId;
    expect(typeof staged).toBe('string');
    world.sniffer.asked.length = 0;
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(world.sniffer.asked).toContain('image/png');
    expect(await world.stored('cover.png')).toEqual(PNG);
    expect(await entryOf(world, AUDIT_AGENT_FILE_UPLOADED)).toBeDefined();
    expect(await world.stagedAssets.findById(PROJECT, StagedAssetId.create(String(staged)))).toBeNull();
  });

  it('fails, storing nothing, when the staged text is declared as a type a browser runs as a page', async () => {
    const world = await executorWorld();
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    const page = Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></html>');
    const staged = await stageBytes(world.files, { projectId: PROJECT, grantId: grant.id }, 'text/xml', page);
    const kept = await world.createPendingAction.execute({
      grant,
      agentName: 'Writer',
      projectId: PROJECT,
      kind: 'DIRECT_WRITE',
      requestedById: null,
      payload: { form: 'upload', path: 'notes.txt', stagedAssetId: staged.id.value },
      effects: ['Uploads notes.txt'],
    });
    if (!kept.success) throw new Error('not kept');
    expect(await world.approve(kept.value.id)).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.nodeAt('notes.txt')).toBeUndefined();
    expect(await entryOf(world, AUDIT_AGENT_FILE_UPLOADED)).toBeUndefined();
  });

  it('fails when a file took the path since', async () => {
    const world = await executorWorld();
    await world.settings.setMode('approval_required');
    const actionId = await pending(new CreateAgentFile(world.files).execute(REQUEST, { projectId: PROJECT, path: 'new.adoc', content: '= New\n' }));
    await world.textFile(PROJECT, 'new.adoc', 'a person’s', 810);
    expect(await world.approve(actionId)).toMatchObject({ success: true, value: { state: 'FAILED' } });
  });
});

describe('approving a push', () => {
  it('needs the approver’s password from the last five minutes, and the action keeps waiting until then', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    const never = await world.approve(actionId);
    expect(!never.success && never.error).toBeInstanceOf(ReauthenticationRequiredError);
    const stale = await world.approve(actionId, { reauthenticatedAt: new Date(NOW.getTime() - 5 * 60 * 1000 - 1) });
    expect(!stale.success && stale.error).toBeInstanceOf(ReauthenticationRequiredError);
    const action = await world.action(actionId);
    expect(action.state).toBe('PENDING');
    expect(world.queued).toEqual([]);
  });

  it('queues the push as the approver, through the same queue a person’s push uses, held to the branch and commits listed', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    const approved = await world.approve(actionId, { actorId: OWNER, reauthenticatedAt: new Date(NOW.getTime() - 60_000) });
    expect(approved).toMatchObject({ success: true, value: { state: 'APPLIED' } });
    expect(world.queued).toEqual([{ projectId: PROJECT, kind: 'PUSH', triggeredByUserId: OWNER, branch: 'main', expectedCommits: OUTGOING }]);
  });

  it('never forces, whatever the request says', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world, { force: true, branch: 'main', commits: [...OUTGOING] });
    await world.approve(actionId, { reauthenticatedAt: NOW });
    expect(world.queued).toEqual([{ projectId: PROJECT, kind: 'PUSH', triggeredByUserId: USER, branch: 'main', expectedCommits: OUTGOING }]);
  });

  it('fails, pushing nothing, when a commit was made since the agent asked', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    const repository = world.git.repositories.get(PROJECT.value);
    if (repository === undefined) throw new Error('no repository');
    repository.commits.unshift(commitOf('c'.repeat(40)));
    repository.unpushed += 1;
    const approved = await world.approve(actionId, { reauthenticatedAt: NOW });
    expect(approved).toMatchObject({ success: true, value: { state: 'FAILED', failureReason: expect.stringContaining('Nothing was pushed') } });
    expect(world.queued).toEqual([]);
  });

  it('fails, pushing nothing, when another branch is checked out since', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    const repository = world.git.repositories.get(PROJECT.value);
    if (repository === undefined) throw new Error('no repository');
    repository.branch = 'release';
    expect(await world.approve(actionId, { reauthenticatedAt: NOW })).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(world.queued).toEqual([]);
  });

  it('fails, pushing nothing, when the request names no branch and commits', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world, { force: true, branch: '+main' });
    expect(await world.approve(actionId, { reauthenticatedAt: NOW })).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(world.queued).toEqual([]);
  });

  it('fails when the project stopped taking push requests', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    await world.setPolicy({ allowPushRequests: false });
    expect(await world.approve(actionId, { reauthenticatedAt: NOW })).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(world.queued).toEqual([]);
  });

  it('fails when another git operation holds the project', async () => {
    const world = await executorWorld({ policy: ALLOW_PUSH });
    const actionId = await pushWaits(world);
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'FETCH', triggeredByUserId: USER });
    const approved = await world.approve(actionId, { reauthenticatedAt: NOW });
    expect(approved).toMatchObject({ success: true, value: { state: 'FAILED' } });
  });
});
