import {
  AgentRefusedError,
  ApplyOutcomeUnknownError,
  BaseVersionRequiredError,
  CollaborativeDocumentUnavailableError,
  EditAgentFile,
  EditConflictError,
  FileNodeId,
  GitOperationInProgressError,
  ProjectMember,
  Role,
  StaleVersionError,
  SweepAgentEditsUseCase,
  TooManyPendingActionsError,
  UserId,
  ValidationError,
} from '../../../src';
import type { AgentEditInput, ApplyAnchoredEditsRequest, ProjectAgentPolicyChange } from '../../../src';
import { AUDIT_AGENT_EDITED, AUDIT_AGENT_PENDING_ACTION_REQUESTED, AUDIT_AGENT_READ } from '../../../src/audit-actions';
import { DEFAULTS, GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';
import { DIRECT_EDITS, editWorld, type EditWorld } from './agent-edit-world';

const REQUEST = { principal: { grantId: GRANT } };
const CHAPTER = '= Book\n\n== One\n\nThe old text.\n\nMore of it, which is quite a long line of words.\n\nThe last line.';
const HUMAN = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440002'), grantId: null } as const;

type Change = AgentEditInput['edits'][number];

interface ChapterWorld extends EditWorld {
  readonly file: FileNodeId;
  readonly version: number;
  /** What was handed to the live side, in order. */
  readonly sent: ApplyAnchoredEditsRequest[];
  edit(edits: readonly Change[], overrides?: Partial<AgentEditInput>): ReturnType<EditAgentFile['execute']>;
}

async function chapterWorld(setup: Parameters<typeof editWorld>[0] = {}): Promise<ChapterWorld> {
  const world = await editWorld(setup);
  const file = await world.textFile(PROJECT, 'chapters/one.adoc', CHAPTER, 500);
  const version = NOW.getTime();
  const sent: ApplyAnchoredEditsRequest[] = [];
  const apply = world.collaboration.applyAnchoredEdits.bind(world.collaboration);
  world.collaboration.applyAnchoredEdits = async (request) => {
    sent.push(request);
    return apply(request);
  };
  return {
    ...world,
    file,
    version,
    sent,
    edit: (edits, overrides = {}) =>
      new EditAgentFile(world.direct).execute(REQUEST, { projectId: PROJECT, fileNodeId: file, baseVersion: version, mode: 'atomic', edits, ...overrides }),
  };
}

const line = (number: number, expected: string, replacement: string): Change => ({
  anchor: { kind: 'lines', from: number, to: number },
  expected,
  replacement,
});
const OLD = line(5, 'The old text.', 'The new text.');
const LAST = line(9, 'The last line.', 'The final line.');

/** Changes a word a person sees, as typing in the editor would. */
async function personRewrites(world: ChapterWorld, from: string, to: string): Promise<void> {
  const document = await world.documents.findByFileNodeId(world.file);
  if (document === null) throw new Error('no document');
  const text = await world.text(world.file);
  const at = text.indexOf(from);
  world.clock.advance(1000);
  world.collaboration.type({ projectId: PROJECT, yjsStateId: document.yjsStateId }, HUMAN, [{ from: at, to: at + from.length, insert: to }]);
}

async function actions(world: EditWorld): Promise<string[]> {
  const entries = await world.audit.findAll();
  return entries.map(({ action }) => action);
}

/** What was recorded about the edit itself. */
async function editRecord(world: EditWorld) {
  const entries = await world.audit.findAll();
  return entries.find(({ action }) => action === AUDIT_AGENT_EDITED);
}

/** The error of a refused edit. */
async function errorOf(result: ReturnType<EditAgentFile['execute']>) {
  const settled = await result;
  if (settled.success) throw new Error('expected the edit to be refused');
  return settled.error;
}

async function reasonOf(result: ReturnType<EditAgentFile['execute']>): Promise<string> {
  const error = await errorOf(result);
  if (!(error instanceof AgentRefusedError)) throw error;
  return error.refusal.reason;
}

/** Runs the sweep that records abandoned edits. */
const sweep = ({ intents, clock, direct }: ChapterWorld): Promise<number> =>
  new SweepAgentEditsUseCase({ intents, clock, collabDeadlineMs: direct.collabDeadlineMs }).execute();

const policy = (change: Partial<ProjectAgentPolicyChange>) => ({ policy: { ...DIRECT_EDITS, ...change } });

/** Reads how many writes the agent's day has counted. */
const used = (world: EditWorld): Promise<number> => world.usage.usedOn(GRANT, '2026-12-10');

describe('EditAgentFile', () => {
  it('applies the changes, keeps what people typed meanwhile and says the new version', async () => {
    const world = await chapterWorld();
    await personRewrites(world, 'More of it', 'Much more of it');

    const result = await world.edit([OLD, LAST]);

    if (!result.success || result.value.kind !== 'applied') throw new Error('expected the edit to apply');
    expect(result.value).toMatchObject({ applied: [0, 1], conflicts: [] });
    expect(result.value.version).toBeGreaterThan(world.version);
    expect(await world.text(world.file)).toBe(
      CHAPTER.replace('The old text.', 'The new text.').replace('More of it', 'Much more of it').replace('The last line.', 'The final line.'),
    );
  });

  it('attributes the change in the document, in a mark on the text and in the audit log', async () => {
    const world = await chapterWorld();
    await world.edit([OLD]);

    expect(world.sent[0].attribution).toMatchObject({ userId: USER, grantId: GRANT, agentName: 'Writer' });
    expect(world.sent[0].deadline).toEqual(new Date(NOW.getTime() + 5000));
    const document = await world.documents.findByFileNodeId(world.file);
    const marks = document === null ? [] : await world.markers.listForDocument(document.id, 10);
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ agentName: 'Writer', appliedAt: NOW });
    const entry = await editRecord(world);
    expect(entry).toMatchObject({ resourceType: 'FileNode', resourceId: world.file.value });
    expect(entry?.metadata).toMatchObject({
      via: 'agent', grantId: GRANT.value, agentName: 'Writer', path: 'chapters/one.adoc', changes: 1, removedChars: 3, outcome: 'applied',
    });
  });

  it('neither marks nor counts a change whose text was there already', async () => {
    const world = await chapterWorld();
    const same = { ...LAST, replacement: LAST.expected };
    expect(await world.edit([OLD, same])).toMatchObject({ success: true, value: { kind: 'applied', applied: [0, 1], conflicts: [] } });
    const document = await world.documents.findByFileNodeId(world.file);
    expect(document === null ? [] : await world.markers.listForDocument(document.id, 10)).toHaveLength(1);
    const entry = await editRecord(world);
    expect(entry?.metadata).toMatchObject({ changes: 1, outcome: 'applied' });
  });

  it('records an edit that changed nothing as such, and leaves no mark', async () => {
    const world = await chapterWorld();
    await world.edit([{ ...LAST, replacement: LAST.expected }]);
    const document = await world.documents.findByFileNodeId(world.file);
    expect(document === null ? [] : await world.markers.listForDocument(document.id, 10)).toEqual([]);
    const entry = await editRecord(world);
    expect(entry?.metadata).toMatchObject({ changes: 0, outcome: 'unchanged' });
  });

  it('lets the change stand when its mark cannot be stored', async () => {
    const world = await chapterWorld();
    world.markers.saveAll = async () => {
      throw new Error('no marks today');
    };
    const result = await world.edit([OLD]);
    expect(result).toMatchObject({ success: true, value: { kind: 'applied', applied: [0] } });
    expect(await actions(world)).toContain(AUDIT_AGENT_EDITED);
  });

  it('refuses a change without the version it was made against, before any work', async () => {
    const world = await chapterWorld();
    expect(await errorOf(world.edit([OLD], { baseVersion: null }))).toBeInstanceOf(BaseVersionRequiredError);
    expect(world.sent).toEqual([]);
  });

  it('names the current version when the one given is no longer known', async () => {
    const world = await chapterWorld();
    await personRewrites(world, 'More of it', 'Much more of it');
    const document = await world.documents.findByFileNodeId(world.file);
    if (document === null) throw new Error('no document');
    world.collaboration.forgetJournal({ projectId: PROJECT, yjsStateId: document.yjsStateId });

    const error = await errorOf(world.edit([OLD]));
    expect(error).toBeInstanceOf(StaleVersionError);
    expect(error).toMatchObject({ currentVersion: world.version + 1000 });
    expect(await world.text(world.file)).toContain('The old text.');
  });

  it('changes nothing when a person rewrote one of the texts, and says what is there now', async () => {
    const world = await chapterWorld();
    await personRewrites(world, 'The old text.', 'A person wrote this.');

    const error = await errorOf(world.edit([OLD, LAST]));

    expect(error).toBeInstanceOf(EditConflictError);
    expect(error).toMatchObject({ conflicts: [{ index: 0, reason: 'changed', current: 'A person wrote this.' }] });
    expect(await world.text(world.file)).toContain('The last line.');
    expect(await actions(world)).toEqual([AUDIT_AGENT_READ]);
  });

  it('keeps the text to itself when the agent may not read files', async () => {
    const world = await chapterWorld({ grant: { scopes: ['files:write'] } });
    await personRewrites(world, 'The old text.', 'A person wrote this.');
    expect(await errorOf(world.edit([OLD]))).toMatchObject({ conflicts: [{ index: 0, reason: 'changed', current: null }] });
    expect(await actions(world)).toEqual([]);
  });

  it('applies what still fits when asked to, and reports the rest', async () => {
    const world = await chapterWorld();
    await personRewrites(world, 'The old text.', 'A person wrote this.');
    const result = await world.edit([OLD, LAST], { mode: 'partial' });
    expect(result).toMatchObject({
      success: true,
      value: { kind: 'applied', applied: [1], conflicts: [{ index: 0, reason: 'changed', current: 'A person wrote this.' }] },
    });
  });

  it('is a conflict when none of the changes fits, also when asked to apply what fits', async () => {
    const world = await chapterWorld();
    await personRewrites(world, 'The old text.', 'A person wrote this.');
    expect(await errorOf(world.edit([OLD], { mode: 'partial' }))).toBeInstanceOf(EditConflictError);
  });

  it('refuses a change inside text another agent works on, without a word of it', async () => {
    const world = await chapterWorld();
    const heldBy = { agentName: 'Editor bot', onBehalfOf: 'Ana', until: new Date(0) };
    world.collaboration.applyAnchoredEdits = async () => ({
      success: true,
      value: { kind: 'evaluated', version: 1, outcomes: [{ index: 0, status: 'claimed', heldBy }], removedChars: 0, documentChars: 10 },
    });
    expect(await errorOf(world.edit([OLD]))).toMatchObject({ conflicts: [{ index: 0, reason: 'claimed', current: null }] });
  });

  it('refuses changes that reach into the same text', async () => {
    const world = await chapterWorld();
    expect(await errorOf(world.edit([OLD, OLD]))).toBeInstanceOf(ValidationError);
    expect(await world.text(world.file)).toBe(CHAPTER);
  });

  describe('who may edit', () => {
    it.each([
      ['the project keeps agents to suggestions', policy({ mode: 'SUGGEST_ONLY' }), 'project_policy'],
      ['the project turned direct edits off', policy({ allowDirectEdits: false }), 'project_switch'],
      ['the grant cannot write files', { grant: { scopes: ['files:read', 'review:write'] as const } }, 'scope'],
      ['the user may only read the project', { role: 'viewer' }, 'role'],
      ['the file is outside the grant’s paths', { grant: { pathPatterns: ['notes/**'] } }, 'not_in_grant'],
      ['the grant is paused', { grant: { state: 'PAUSED', pauseReason: 'USER', pausedAt: new Date(0) } as const }, 'grant_state'],
    ])('refuses when %s, before any work', async (_case, setup, reason) => {
      const world = await chapterWorld(setup);
      expect(await reasonOf(world.edit([OLD], { baseVersion: null }))).toBe(reason);
      expect(world.sent).toEqual([]);
      expect(await world.usage.usedOn(GRANT, '2026-12-10')).toBe(0);
    });

    it('refuses once the project has no git repository any more, whatever the switch says', async () => {
      const world = await chapterWorld();
      world.gitRepositories.findByProjectId = async () => null;
      expect(await reasonOf(world.edit([OLD]))).toBe('project_switch');
    });

    it('answers a missing file, a file of another project and a binary file alike', async () => {
      const world = await chapterWorld();
      const elsewhere = await world.textFile(OTHER_PROJECT, 'other.adoc', 'x', 600);
      const image = await world.binaryFile(PROJECT, 'logo.png', Buffer.from('x'), 610);
      for (const fileNodeId of [FileNodeId.create(uuid(999)), elsewhere, image]) {
        expect(await reasonOf(world.edit([OLD], { fileNodeId }))).toBe('not_in_grant');
      }
    });

    it('asks again right before the change lands, so a role lost meanwhile stops it', async () => {
      const world = await chapterWorld();
      const reserve = world.usage.reserve.bind(world.usage);
      world.usage.reserve = async (...arguments_) => {
        await world.members.addMember(new ProjectMember(PROJECT, USER, Role.create('viewer')));
        return reserve(...arguments_);
      };
      expect(await reasonOf(world.edit([OLD]))).toBe('role');
      expect(world.sent).toEqual([]);
      expect(await world.text(world.file)).toBe(CHAPTER);
      expect(world.intents.storage.size).toBe(0);
    });
  });

  describe('when the server stops while an edit is made', () => {
    it('knows of the edit before the document changes, and only until it is recorded', async () => {
      const world = await chapterWorld();
      const kept: number[] = [];
      const apply = world.collaboration.applyAnchoredEdits.bind(world.collaboration);
      world.collaboration.applyAnchoredEdits = async (request) => {
        kept.push(world.intents.storage.size);
        return apply(request);
      };
      await world.edit([OLD]);
      expect(kept).toEqual([1]);
      expect(world.intents.storage.size).toBe(0);
      world.clock.advance(120_000);
      expect(await sweep(world)).toBe(0);
      const recorded = await actions(world);
      expect(recorded.filter((action) => action === AUDIT_AGENT_EDITED)).toHaveLength(1);
    });

    it('records the edit as one that may have been made, a minute after it could last have been', async () => {
      const world = await chapterWorld();
      const apply = world.collaboration.applyAnchoredEdits.bind(world.collaboration);
      world.collaboration.applyAnchoredEdits = async (request) => {
        await apply(request);
        throw new Error('the process died');
      };
      await expect(world.edit([OLD])).rejects.toThrow('the process died');
      world.clock.advance(64_999);
      expect(await sweep(world)).toBe(0);
      expect(await editRecord(world)).toBeUndefined();
      world.clock.advance(1);
      expect(await sweep(world)).toBe(1);
      const text = await world.text(world.file);
      expect(await editRecord(world)).toMatchObject({
        userId: USER,
        projectId: PROJECT,
        resourceId: world.file.value,
        timestamp: NOW,
        metadata: { outcome: 'unknown', path: 'chapters/one.adoc', grantId: GRANT.value, agentName: 'Writer' },
      });
      expect(await sweep(world)).toBe(0);
      expect(await world.text(world.file)).toBe(text);
    });

    it('leaves the edit to the sweep when its record cannot be stored', async () => {
      const world = await chapterWorld();
      const save = world.audit.save.bind(world.audit);
      world.audit.save = async (entry) => {
        if (entry.action === AUDIT_AGENT_EDITED) throw new Error('database away');
        return save(entry);
      };
      expect(await world.edit([OLD])).toMatchObject({ success: true });
      world.audit.save = save;
      world.clock.advance(65_000);
      expect(await sweep(world)).toBe(1);
    });

    it('keeps nothing of an edit that changed nothing', async () => {
      const world = await chapterWorld();
      await personRewrites(world, 'The old text.', 'My text.');
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(EditConflictError);
      world.collaboration.failNext('unavailable');
      await world.edit([LAST]);
      expect(await world.edit([OLD], { baseVersion: 1 })).toMatchObject({ success: false });
      expect(world.sent).toHaveLength(3);
      expect(world.intents.storage.size).toBe(0);
    });

    it('makes no edit it cannot keep that record of', async () => {
      const world = await chapterWorld();
      world.intents.begin = async () => {
        throw new Error('database away');
      };
      await expect(world.edit([OLD])).rejects.toThrow('database away');
      expect(world.sent).toEqual([]);
    });
  });

  describe('limits', () => {
    it('refuses more changes than a batch may hold, before any work', async () => {
      const world = await chapterWorld();
      const edits = Array.from({ length: DEFAULTS.batchMaxChanges + 1 }, () => OLD);
      expect(await reasonOf(world.edit(edits))).toBe('limit');
      expect(world.sent).toEqual([]);
      expect(await world.usage.usedOn(GRANT, '2026-12-10')).toBe(0);
    });

    it('counts the bytes of every text, not its characters', async () => {
      const world = await chapterWorld();
      const half = 'é'.repeat(DEFAULTS.batchMaxBytes / 4);
      expect(await reasonOf(world.edit([line(5, half, `${half}x`)]))).toBe('limit');
      expect(await errorOf(world.edit([line(5, half, half)]))).toBeInstanceOf(EditConflictError);
    });

    it('refuses an empty batch', async () => {
      const world = await chapterWorld();
      expect(await errorOf(world.edit([]))).toBeInstanceOf(ValidationError);
    });

    it('counts each batch against the day and refuses once it is used up', async () => {
      const world = await chapterWorld({ grant: { quotas: { editsPerDay: 1, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 } } });
      expect(await world.edit([OLD])).toMatchObject({ success: true });
      expect(await reasonOf(world.edit([LAST]))).toBe('quota');
      expect(await world.text(world.file)).toContain('The last line.');
    });
  });

  describe('the day’s quota', () => {
    const BIG = line(7, 'More of it, which is quite a long line of words.', '');

    it('is not used by a batch that applied nothing', async () => {
      const world = await chapterWorld({ grant: { quotas: { editsPerDay: 1, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 } } });
      expect(await errorOf(world.edit([OLD], { baseVersion: 1 }))).toBeInstanceOf(StaleVersionError);
      expect(await errorOf(world.edit([OLD, OLD]))).toBeInstanceOf(ValidationError);
      world.collaboration.failNext('unavailable');
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(CollaborativeDocumentUnavailableError);
      await personRewrites(world, 'The old text.', 'My text.');
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(EditConflictError);
      expect(await used(world)).toBe(0);
      expect(await world.grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });
      expect(await world.edit([LAST])).toMatchObject({ success: true });
      expect(await used(world)).toBe(1);
    });

    it('is not used by a batch refused when asked again right before it lands', async () => {
      const world = await chapterWorld();
      const reserve = world.usage.reserve.bind(world.usage);
      world.usage.reserve = async (...arguments_) => {
        await world.members.addMember(new ProjectMember(PROJECT, USER, Role.create('viewer')));
        return reserve(...arguments_);
      };
      expect(await reasonOf(world.edit([OLD]))).toBe('role');
      expect(await used(world)).toBe(0);
    });

    it('is not used by a batch held for a person, until it is approved', async () => {
      const world = await chapterWorld();
      const result = await world.edit([BIG]);
      expect(result.success && result.value.kind).toBe('pending');
      expect(await used(world)).toBe(0);
    });

    it('does not refuse a batch at the limit that the instance holds for approval, nor pause the grant', async () => {
      const world = await chapterWorld({ grant: { quotas: { editsPerDay: 1, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 } } });
      expect(await world.edit([OLD])).toMatchObject({ success: true, value: { kind: 'applied' } });
      await world.settings.setMode('approval_required');

      const result = await world.edit([LAST]);

      if (!result.success || result.value.kind !== 'pending') throw new Error('expected a pending action');
      expect(await world.pendingActions.findById(PROJECT, result.value.pendingActionId)).toMatchObject({ kind: 'DIRECT_WRITE' });
      expect(await used(world)).toBe(1);
      expect(await world.grants.findById(GRANT)).toMatchObject({ state: 'ACTIVE' });
      expect(await world.text(world.file)).not.toContain('The final line.');
    });

    it('still holds an uncharged batch when approval is no longer required by the time it lands', async () => {
      const world = await chapterWorld({ grant: { quotas: { editsPerDay: 1, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 } } });
      expect(await world.edit([OLD])).toMatchObject({ success: true, value: { kind: 'applied' } });
      await world.settings.setMode('approval_required');
      const begin = world.intents.begin.bind(world.intents);
      world.intents.begin = async (...arguments_) => {
        await world.settings.setMode('on');
        return begin(...arguments_);
      };

      const result = await world.edit([LAST]);

      if (!result.success || result.value.kind !== 'pending') throw new Error('expected a pending action');
      expect(await world.pendingActions.findById(PROJECT, result.value.pendingActionId)).toMatchObject({ kind: 'DIRECT_WRITE' });
      expect(await used(world)).toBe(1);
      expect(await world.text(world.file)).not.toContain('The final line.');
    });

    it('is used once by a batch that applied in part, and by one that may have applied', async () => {
      const world = await chapterWorld();
      await personRewrites(world, 'The last line.', 'A person wrote this.');
      expect(await world.edit([OLD, LAST], { mode: 'partial' })).toMatchObject({ success: true, value: { kind: 'applied' } });
      expect(await used(world)).toBe(1);
      world.collaboration.failNext('outcome_unknown_after_apply');
      expect(await errorOf(world.edit([line(1, '= Book', '= A Book')]))).toBeInstanceOf(ApplyOutcomeUnknownError);
      expect(await used(world)).toBe(2);
    });
  });

  describe('changes a person must approve', () => {
    const BIG = line(7, 'More of it, which is quite a long line of words.', '');

    it('holds a batch that removes too much of the file, with all it would do', async () => {
      const world = await chapterWorld();
      const result = await world.edit([BIG, LAST]);

      if (!result.success || result.value.kind !== 'pending') throw new Error('expected a pending action');
      const action = await world.pendingActions.findById(PROJECT, result.value.pendingActionId);
      expect(action).toMatchObject({ kind: 'OVERSIZE_EDIT', state: 'PENDING', requestedById: null });
      expect(action?.effects).toEqual([
        `Changes chapters/one.adoc in 2 places and removes 52 of its ${CHAPTER.length} characters.`,
        'Line 7: removes “More of it, which is quite a long line of words.”',
        'Line 9: replaces “The last line.” with “The final line.”',
      ]);
      expect(action?.payload).toMatchObject({ fileNodeId: world.file.value });
      expect(await world.text(world.file)).toBe(CHAPTER);
      const recorded = await actions(world);
      expect(recorded).toContain(AUDIT_AGENT_PENDING_ACTION_REQUESTED);
      expect(recorded).not.toContain(AUDIT_AGENT_EDITED);
    });

    it('changes and keeps nothing when the agent has too much waiting already', async () => {
      const world = await chapterWorld();
      world.pendingActions.create = async () => false;
      const result = await world.edit([BIG]);
      expect(result.success ? null : result.error).toBeInstanceOf(TooManyPendingActionsError);
      expect(result).toMatchObject({ error: { refusal: { reason: 'limit' } } });
      expect(await world.text(world.file)).toBe(CHAPTER);
    });

    it('holds every change while the instance requires approval', async () => {
      const world = await chapterWorld();
      await world.settings.setMode('approval_required');
      const result = await world.edit([line(1, '= Book', '= Book!')]);
      if (!result.success || result.value.kind !== 'pending') throw new Error('expected a pending action');
      const action = await world.pendingActions.findById(PROJECT, result.value.pendingActionId);
      expect(action).toMatchObject({ kind: 'DIRECT_WRITE' });
      expect(await world.text(world.file)).toBe(CHAPTER);
    });

    it('holds only what fits when asked to, and reports the rest', async () => {
      const world = await chapterWorld();
      await personRewrites(world, 'The last line.', 'A person wrote this.');
      const result = await world.edit([LAST, BIG], { mode: 'partial' });
      if (!result.success || result.value.kind !== 'pending') throw new Error('expected a pending action');
      expect(result.value.conflicts).toEqual([{ index: 0, reason: 'changed', current: 'A person wrote this.', heldBy: null }]);
      const action = await world.pendingActions.findById(PROJECT, result.value.pendingActionId);
      expect(action?.effects).toHaveLength(2);
      expect(action?.effects[0]).toContain('in 1 place ');
    });
  });

  describe('when it cannot be applied now', () => {
    it('refuses while git changes the project’s files, without using up the day', async () => {
      const world = await chapterWorld();
      await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(GitOperationInProgressError);
      expect(await world.usage.usedOn(GRANT, '2026-12-10')).toBe(0);
    });

    it('says when the live side is not there', async () => {
      const world = await chapterWorld();
      world.collaboration.failNext('unavailable');
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(CollaborativeDocumentUnavailableError);
      expect(await actions(world)).toEqual([]);
    });

    it('says when it cannot tell whether the change landed, and records that it may have', async () => {
      const world = await chapterWorld();
      world.collaboration.failNext('outcome_unknown_after_apply');
      expect(await errorOf(world.edit([OLD]))).toBeInstanceOf(ApplyOutcomeUnknownError);
      const entry = await editRecord(world);
      expect(entry?.metadata).toMatchObject({ outcome: 'unknown', path: 'chapters/one.adoc' });
    });
  });
});
