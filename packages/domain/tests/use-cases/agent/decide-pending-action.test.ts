import {
  AgentGrantId,
  AgentStateTransitionError,
  ApprovePendingAction,
  EditAgentFile,
  FileNodeId,
  GetAgentPendingAction,
  GitOperationInProgressError,
  HeldEditExecutor,
  PendingAction,
  PendingActionId,
  PendingActionNotFoundError,
  PermissionDeniedError,
  mayApprovePendingAction,
  mayRejectPendingAction,
  ProjectMember,
  RejectPendingAction,
  Role,
  SweepPendingActionsUseCase,
  UserId,
} from '../../../src';
import {
  AUDIT_AGENT_EDITED,
  AUDIT_AGENT_PENDING_ACTION_APPROVED,
  AUDIT_AGENT_PENDING_ACTION_EXPIRED,
  AUDIT_AGENT_PENDING_ACTION_REJECTED,
  AUDIT_AUTHZ_DENIED,
} from '../../../src/audit-actions';
import type { AgentEditInput } from '../../../src';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';
import { editWorld, OWNER, type EditWorld } from './agent-edit-world';
import { EDITOR, VIEWER } from '../review/decision-world';

const CHAPTER = '= Book\n\nThe old text, quite long.\n\nThe last line.';
const STRANGER = UserId.create('550e8400-e29b-41d4-a716-446655440009');
const HUMAN = { kind: 'user', userId: EDITOR, grantId: null } as const;

interface WaitingWorld extends EditWorld {
  readonly file: FileNodeId;
  readonly actionId: PendingActionId;
  approve(actorId?: UserId): ReturnType<ApprovePendingAction['execute']>;
  reject(actorId?: UserId): ReturnType<RejectPendingAction['execute']>;
  stored(): Promise<PendingAction>;
}

/** A world where an agent asked to remove a large part of a chapter. */
async function waitingWorld(setup: Parameters<typeof editWorld>[0] = {}, more: AgentEditInput['edits'] = []): Promise<WaitingWorld> {
  const world = await editWorld(setup);
  const file = await world.textFile(PROJECT, 'chapters/one.adoc', CHAPTER, 500);
  const asked = await new EditAgentFile(world.direct).execute(
    { principal: { grantId: GRANT } },
    {
      projectId: PROJECT,
      fileNodeId: file,
      baseVersion: NOW.getTime(),
      mode: 'atomic',
      edits: [{ anchor: { kind: 'lines', from: 3, to: 3 }, expected: 'The old text, quite long.', replacement: 'New.' }, ...more],
    },
  );
  if (!asked.success || asked.value.kind !== 'pending') throw new Error('expected a pending action');
  const actionId = asked.value.pendingActionId;
  const executor = new HeldEditExecutor(world.direct);
  const approve = new ApprovePendingAction({
    ...world.approvals,
    gitWriteGuard: world.decide.gitWriteGuard,
    consumeQuota: world.quota,
    executors: { OVERSIZE_EDIT: executor, DIRECT_WRITE: executor },
  });
  const reject = new RejectPendingAction(world.approvals);
  world.events.published.length = 0;
  return {
    ...world,
    file,
    actionId,
    approve: (actorId = USER) => approve.execute({ actorId, projectId: PROJECT, actionId }),
    reject: (actorId = USER) => reject.execute({ actorId, projectId: PROJECT, actionId }),
    async stored() {
      const action = await world.pendingActions.findById(PROJECT, actionId);
      if (action === null) throw new Error('no action');
      return action;
    },
  };
}

async function key(world: WaitingWorld) {
  const document = await world.documents.findByFileNodeId(world.file);
  if (document === null) throw new Error('no document');
  return { document, live: { projectId: PROJECT, yjsStateId: document.yjsStateId } };
}

async function entryOf(world: EditWorld, action: string) {
  const entries = await world.audit.findAll();
  return entries.find((entry) => entry.action === action);
}

const states = (world: EditWorld) => world.events.published.flatMap(({ event }) => (event.type === 'pending-action-changed' ? [event.state] : []));

describe('ApprovePendingAction', () => {
  it('makes exactly the change that was held, for the agent, and says who approved it', async () => {
    const world = await waitingWorld();
    const { document } = await key(world);
    const result = await world.approve();

    expect(result).toMatchObject({ success: true, value: { state: 'APPLIED', failureReason: null } });
    expect(await world.text(world.file)).toBe('= Book\n\nNew.\n\nThe last line.');
    expect(await world.stored()).toMatchObject({ state: 'APPLIED' });
    const stored = await world.stored();
    expect(stored.decidedById?.equals(USER)).toBe(true);
    expect(await world.markers.listForDocument(document.id, 10)).toHaveLength(1);
    expect(states(world)).toEqual(['APPLIED']);

    const decision = await entryOf(world, AUDIT_AGENT_PENDING_ACTION_APPROVED);
    expect(decision?.userId?.equals(USER)).toBe(true);
    expect(decision?.metadata).toMatchObject({ kind: 'OVERSIZE_EDIT', grantId: GRANT.value, outcome: 'APPLIED' });
    expect(await entryOf(world, AUDIT_AGENT_EDITED)).toMatchObject({ metadata: {
      via: 'agent', pendingActionId: world.actionId.value, approvedById: USER.value, outcome: 'applied',
    } });
  });

  it('counts the held change against the agent’s day only once it is approved and applied', async () => {
    const day = '2026-12-10';
    const applied = await waitingWorld();
    expect(await applied.usage.usedOn(GRANT, day)).toBe(0);
    await applied.approve();
    expect(await applied.usage.usedOn(GRANT, day)).toBe(1);

    const failed = await waitingWorld();
    const { live } = await key(failed);
    failed.collaboration.type(live, HUMAN, [{ from: 12, to: 15, insert: 'own' }]);
    expect(await failed.approve()).toMatchObject({ value: { state: 'FAILED' } });
    expect(await failed.usage.usedOn(GRANT, day)).toBe(0);

    const rejected = await waitingWorld();
    await rejected.reject();
    expect(await rejected.usage.usedOn(GRANT, day)).toBe(0);
  });

  it('works long after the document’s recent changes were forgotten', async () => {
    const world = await waitingWorld();
    const { live } = await key(world);
    world.clock.advance(60 * 60 * 1000);
    world.collaboration.type(live, HUMAN, [{ from: CHAPTER.length, to: CHAPTER.length, insert: '\nMore.' }]);
    world.collaboration.forgetJournal(live);

    expect(await world.approve()).toMatchObject({ value: { state: 'APPLIED' } });
    expect(await world.text(world.file)).toBe('= Book\n\nNew.\n\nThe last line.\nMore.');
  });

  it('lets a project owner approve as well, and nobody else', async () => {
    const world = await waitingWorld({ role: 'editor' });
    for (const actorId of [EDITOR, VIEWER, STRANGER]) {
      const refused = await world.approve(actorId);
      expect(refused.success ? null : refused.error).toBeInstanceOf(PermissionDeniedError);
    }
    expect(await world.stored()).toMatchObject({ state: 'PENDING' });
    const recorded = await world.audit.findAll();
    expect(recorded.filter(({ action }) => action === AUDIT_AUTHZ_DENIED)).toHaveLength(3);
    expect(await world.approve(OWNER)).toMatchObject({ value: { state: 'APPLIED' } });
  });

  it('refuses the agent’s user once they left the project', async () => {
    const world = await waitingWorld();
    await world.members.removeMember(PROJECT, USER);
    const refused = await world.approve();
    expect(refused.success ? null : refused.error).toBeInstanceOf(PermissionDeniedError);
  });

  it('does not find an action of another project', async () => {
    const world = await waitingWorld();
    const result = await new RejectPendingAction(world.approvals).execute({ actorId: USER, projectId: OTHER_PROJECT, actionId: world.actionId });
    expect(result.success ? null : result.error).toBeInstanceOf(PendingActionNotFoundError);
  });

  it('fails without a change when a person rewrote the text meanwhile', async () => {
    const world = await waitingWorld();
    const { live } = await key(world);
    world.collaboration.type(live, HUMAN, [{ from: 12, to: 15, insert: 'own' }]);
    const before = await world.text(world.file);

    const result = await world.approve();

    expect(result).toMatchObject({ success: true, value: { state: 'FAILED' } });
    expect(await world.stored()).toMatchObject({ failureReason: expect.stringContaining('was changed') });
    expect(await world.text(world.file)).toBe(before);
    expect(states(world)).toEqual(['FAILED']);
    expect(await entryOf(world, AUDIT_AGENT_EDITED)).toBeUndefined();
    expect(await entryOf(world, AUDIT_AGENT_PENDING_ACTION_APPROVED)).toMatchObject({ metadata: { outcome: 'FAILED' } });
  });

  it('makes all of the approved changes or none of them', async () => {
    const world = await waitingWorld({}, [{ anchor: { kind: 'lines', from: 5, to: 5 }, expected: 'The last line.', replacement: 'The end.' }]);
    const { live } = await key(world);
    world.collaboration.type(live, HUMAN, [{ from: CHAPTER.length - 5, to: CHAPTER.length - 1, insert: 'word' }]);
    expect(await world.approve()).toMatchObject({ value: { state: 'FAILED' } });
    expect(await world.text(world.file)).toBe('= Book\n\nThe old text, quite long.\n\nThe last word.');
  });

  it('is made although another agent claimed the place meanwhile, because a person decided', async () => {
    const world = await waitingWorld();
    const { live } = await key(world);
    const read = await world.collaboration.readVersioned(live);
    if (!read.success) throw read.error;
    await world.collaboration.updateAgentPresence({
      projectId: PROJECT,
      sessionId: 's1',
      touch: null,
      upsert: {
        grantId: AgentGrantId.create(uuid(32)),
        agentName: 'Codex',
        onBehalfOf: 'Rui',
        files: [{ yjsStateId: live.yjsStateId, fileNodeId: world.file }],
        activity: 'EDITING',
        claims: [{ yjsStateId: live.yjsStateId, baseVersion: read.value.version, from: 0, to: CHAPTER.length }],
      },
      remove: false,
      deadline: new Date(world.clock.now().getTime() + 5000),
    });
    expect(await world.approve()).toMatchObject({ value: { state: 'APPLIED', failureReason: null } });
    expect(await world.text(world.file)).not.toBe(CHAPTER);
  });

  it('is for nobody outside the project, whatever the grant says', () => {
    const grant = { userId: USER };
    expect(mayApprovePendingAction(USER, null, grant)).toBe(false);
    expect(mayRejectPendingAction(USER, null, grant)).toBe(false);
  });

  describe('checks the agent’s access again when it runs', () => {
    const lost: [string, (world: WaitingWorld) => Promise<void>][] = [
      ['the user is only a viewer now', async ({ members }) => { await members.addMember(new ProjectMember(PROJECT, USER, Role.create('viewer'))); }],
      ['the project lost its git repository', async ({ gitRepositories }) => { gitRepositories.findByProjectId = async () => null; }],
      ['the instance turned agents off', async ({ settings }) => { await settings.setMode('off'); }],
      ['the grant was revoked', async ({ grants, clock }) => {
        const grant = await grants.findById(GRANT);
        if (grant !== null) await grants.save(grant.revoke('USER', clock.now()));
      }],
    ];
    it.each(lost)('fails when %s', async (_case, loseAccess) => {
      const world = await waitingWorld();
      await loseAccess(world);
      expect(await world.approve(OWNER)).toMatchObject({ success: true, value: { state: 'FAILED' } });
      expect(await world.stored()).toMatchObject({ failureReason: expect.any(String) });
      expect(await world.text(world.file)).toBe(CHAPTER);
    });

    it('fails when the file is gone', async () => {
      const world = await waitingWorld();
      world.fileNodes.findById = async () => null;
      expect(await world.approve()).toMatchObject({ value: { state: 'FAILED', failureReason: 'The file does not exist any more.' } });
    });
  });

  it('waits on while git changes the project’s files', async () => {
    const world = await waitingWorld();
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    const refused = await world.approve();
    expect(refused.success ? null : refused.error).toBeInstanceOf(GitOperationInProgressError);
    expect(await world.stored()).toMatchObject({ state: 'PENDING' });
  });

  it('runs once when two people approve at the same moment', async () => {
    const world = await waitingWorld();
    const results = await Promise.all([world.approve(USER), world.approve(OWNER)]);
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    const loser = results.find(({ success }) => !success);
    expect(loser?.success === false ? loser.error : null).toBeInstanceOf(AgentStateTransitionError);
    expect(await world.text(world.file)).toBe('= Book\n\nNew.\n\nThe last line.');
  });

  it('is too late once the action expired', async () => {
    const world = await waitingWorld();
    world.clock.advance(24 * 60 * 60 * 1000);
    const late = await world.approve();
    expect(late.success ? null : late.error).toBeInstanceOf(AgentStateTransitionError);
    expect(await world.text(world.file)).toBe(CHAPTER);
  });

  it('says that the change may have been made when the answer is lost', async () => {
    const world = await waitingWorld();
    world.collaboration.failNext('outcome_unknown_after_apply');
    expect(await world.approve()).toMatchObject({ value: { state: 'FAILED' } });
    expect(await world.stored()).toMatchObject({ failureReason: expect.stringContaining('may have been made') });
    expect(await entryOf(world, AUDIT_AGENT_EDITED)).toMatchObject({ metadata: { outcome: 'unknown' } });
  });

  it('never leaves an approved action hanging when running it breaks', async () => {
    const world = await waitingWorld();
    world.collaboration.applyAnchoredEdits = async () => {
      throw new Error('storage broke');
    };
    await expect(world.approve()).rejects.toThrow('storage broke');
    expect(await world.stored()).toMatchObject({ state: 'FAILED' });
    expect(states(world)).toEqual(['FAILED']);
  });
});

describe('RejectPendingAction', () => {
  it('ends the action without a change and tells the agent', async () => {
    const world = await waitingWorld();
    expect(await world.reject(OWNER)).toMatchObject({ success: true, value: { state: 'REJECTED' } });
    expect(await world.text(world.file)).toBe(CHAPTER);
    expect(states(world)).toEqual(['REJECTED']);
    const entry = await entryOf(world, AUDIT_AGENT_PENDING_ACTION_REJECTED);
    expect(entry?.userId?.equals(OWNER)).toBe(true);
    expect(entry?.metadata).toMatchObject({ kind: 'OVERSIZE_EDIT', grantId: GRANT.value });
    const late = await world.approve();
    expect(late.success ? null : late.error).toBeInstanceOf(AgentStateTransitionError);
  });

  it('is for every editor, who may turn down everything an agent asked for as well', async () => {
    const world = await waitingWorld();
    expect(await world.reject(EDITOR)).toMatchObject({ success: true, value: { state: 'REJECTED' } });
  });

  it('is for the agent’s user even as a viewer, and for no other viewer or stranger', async () => {
    const world = await waitingWorld();
    for (const actorId of [VIEWER, STRANGER]) {
      const refused = await world.reject(actorId);
      expect(refused.success ? null : refused.error).toBeInstanceOf(PermissionDeniedError);
    }
    expect(await world.stored()).toMatchObject({ state: 'PENDING' });
    await world.members.addMember(new ProjectMember(PROJECT, USER, Role.create('viewer')));
    expect(await world.reject(USER)).toMatchObject({ success: true, value: { state: 'REJECTED' } });
  });
});

describe('SweepPendingActionsUseCase', () => {
  it('expires what nobody decided within a day, once', async () => {
    const world = await waitingWorld();
    const sweep = new SweepPendingActionsUseCase({ ...world.approvals, collabDeadlineMs: 5000 });
    expect(await sweep.execute()).toEqual({ expired: 0, unsettled: 0 });
    world.clock.advance(24 * 60 * 60 * 1000);

    expect(await sweep.execute()).toEqual({ expired: 1, unsettled: 0 });
    expect(await sweep.execute()).toEqual({ expired: 0, unsettled: 0 });
    expect(await world.stored()).toMatchObject({ state: 'EXPIRED' });
    expect(states(world)).toEqual(['EXPIRED']);
    const entry = await entryOf(world, AUDIT_AGENT_PENDING_ACTION_EXPIRED);
    expect(entry).toMatchObject({ userId: null, resourceId: world.actionId.value });
  });
});

/** Approves, and loses everything after the live side was asked: nothing is stored about how it ended. */
async function crashed(landed: boolean) {
  const world = await waitingWorld();
  const apply = world.collaboration.applyAnchoredEdits.bind(world.collaboration);
  let calls = 0;
  const asked = new Promise<void>((reached) => {
    world.collaboration.applyAnchoredEdits = async (request) => {
      calls += 1;
      if (landed) await apply(request);
      reached();
      return new Promise(() => {});
    };
  });
  void world.approve(OWNER);
  await asked;
  const sweep = new SweepPendingActionsUseCase({ ...world.approvals, collabDeadlineMs: 5000 });
  return { world, sweep, calls: () => calls };
}

describe('an approval whose process ended before the change was confirmed', () => {
  it.each([[true], [false]])('ends as not confirmed, without making the change again (it had landed: %s)', async (landed) => {
    const { world, sweep, calls } = await crashed(landed);
    const text = await world.text(world.file);
    world.clock.advance(5000 + 60_000 - 1);
    expect(await sweep.execute()).toEqual({ expired: 0, unsettled: 0 });
    expect(await world.stored()).toMatchObject({ state: 'APPROVED' });

    world.clock.advance(1);
    expect(await sweep.execute()).toEqual({ expired: 0, unsettled: 1 });
    expect(await sweep.execute()).toEqual({ expired: 0, unsettled: 0 });

    expect(await world.stored()).toMatchObject({ state: 'FAILED', failureReason: expect.stringContaining('may have been made') });
    expect(calls()).toBe(1);
    expect(await world.text(world.file)).toBe(text);
    expect(states(world)).toEqual(['FAILED']);
    const entry = await entryOf(world, AUDIT_AGENT_PENDING_ACTION_APPROVED);
    expect(entry?.userId?.equals(OWNER)).toBe(true);
    expect(entry?.metadata).toMatchObject({ outcome: 'FAILED', grantId: GRANT.value, reason: expect.stringContaining('may have been made') });
    const late = await world.approve();
    expect(late.success ? null : late.error).toBeInstanceOf(AgentStateTransitionError);
  });
});

const readBack = (world: WaitingWorld, actionId = world.actionId) =>
  new GetAgentPendingAction({ ...world.dependencies, pendingActions: world.pendingActions }).execute({ principal: { grantId: GRANT } }, { projectId: PROJECT, actionId });
const reasonOf = async (result: ReturnType<typeof readBack>) => {
  const settled = await result;
  return settled.success ? null : settled.error.refusal.reason;
};

describe('GetAgentPendingAction', () => {
  it('tells the agent where its request stands, whatever its scopes are', async () => {
    const world = await waitingWorld({ grant: { scopes: ['files:write'] } });
    expect(await readBack(world)).toMatchObject({ success: true, value: { state: 'PENDING', kind: 'OVERSIZE_EDIT' } });
    await world.reject();
    expect(await readBack(world)).toMatchObject({ value: { state: 'REJECTED' } });
  });

  it('answers a missing action, one of another agent and one on a file outside its paths alike', async () => {
    const world = await waitingWorld();
    expect(await reasonOf(readBack(world, PendingActionId.create(uuid(998))))).toBe('not_in_grant');
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    await world.grants.save(grant.changeAccess({ pathPatterns: ['notes/**'] }, NOW));
    expect(await reasonOf(readBack(world))).toBe('not_in_grant');
  });
});
