import { InMemoryCollaborativeDocumentService, fakeFollowingRange } from './in-memory-collaborative-document-service';
import { InMemoryClock } from '../time/in-memory-clock';
import type {
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsResult,
  LiveDocumentKey,
} from '../../../src/ports/storage/collaborative-document-service';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ApplyOutcomeUnknownError } from '../../../src/errors/content/apply-outcome-unknown';
import { DeadlineExceededError } from '../../../src/errors/content/deadline-exceeded';
import { CollaborativeDocumentUnavailableError } from '../../../src/errors/content/collaborative-document-unavailable';
import { AGENT_ACTIVITY_WINDOW_MS } from '../../../src/value-objects/live/journal-retention';
import { REGION_CLAIM_LIFETIME_MS } from '../../../src/value-objects/live/region-claim';

const document: LiveDocumentKey = {
  projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440001'),
  yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440002'),
};
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440003');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440004');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440006');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440005');

function setup() {
  const clock = new InMemoryClock();
  const service = new InMemoryCollaborativeDocumentService(clock);
  const base = service.seed(document, 'alpha\nbeta\ngamma');
  const request = (overrides: Partial<ApplyAnchoredEditsRequest> = {}): ApplyAnchoredEditsRequest => ({
    document,
    baseVersion: base,
    mode: 'atomic',
    deletionThreshold: null,
    hold: false,
    approved: false,
    attribution: { userId: USER, grantId: GRANT, agentName: 'Helper' },
    edits: [{ anchor: { kind: 'lines', from: 2, to: 2 }, expected: 'beta', replacement: 'BETA' }],
    deadline: new Date(clock.now().getTime() + 5000),
    ...overrides,
  });
  return { clock, service, base, request };
}

function evaluated(result: { success: boolean; value?: ApplyAnchoredEditsResult }) {
  if (!result.success || result.value?.kind !== 'evaluated') throw new Error('expected an evaluated batch');
  return result.value;
}

describe('InMemoryCollaborativeDocumentService', () => {
  it('reads content with a version that only increases', async () => {
    const { service, clock, base } = setup();
    expect(await service.readVersioned(document)).toEqual({ success: true, value: { content: 'alpha\nbeta\ngamma', version: base } });
    clock.advance(0);
    const next = service.type(document, { kind: 'user', userId: USER, grantId: null }, [{ from: 0, to: 0, insert: '>' }]);
    expect(next).toBeGreaterThan(base);
  });

  it('applies an anchored edit whose expected text still holds, attributed to the agent', async () => {
    const { service, request, base } = setup();
    const result = evaluated(await service.applyAnchoredEdits(request()));
    expect(result.outcomes).toEqual([{ index: 0, status: 'applied', range: fakeFollowingRange(6, 10) }]);
    expect(service.contentOf(document)).toBe('alpha\nBETA\ngamma');
    const changes = await service.changesSince(document, base, null);
    expect(changes).toMatchObject({ success: true, value: { kind: 'changes', changes: [{ by: { kind: 'agent', grantId: GRANT }, lines: { from: 2, to: 2 } }] } });
    expect(await service.changesSince(document, base, GRANT)).toMatchObject({ success: true, value: { changes: [] } });
  });

  it('carries an anchor over a person typing earlier in the document', async () => {
    const { service, request } = setup();
    service.type(document, { kind: 'user', userId: USER, grantId: null }, [{ from: 0, to: 0, insert: 'intro\n' }]);
    evaluated(await service.applyAnchoredEdits(request()));
    expect(service.contentOf(document)).toBe('intro\nalpha\nBETA\ngamma');
  });

  it('reports a changed region with the current text and applies nothing in atomic mode', async () => {
    const { service, request } = setup();
    const result = evaluated(await service.applyAnchoredEdits(request({
      edits: [
        { anchor: { kind: 'lines', from: 1, to: 1 }, expected: 'alpha', replacement: 'ALPHA' },
        { anchor: { kind: 'occurrence', text: 'gamma', n: 1 }, expected: 'delta', replacement: 'x' },
      ],
    })));
    expect(result.outcomes).toEqual([{ index: 1, status: 'changed', current: 'gamma' }]);
    expect(service.contentOf(document)).toBe('alpha\nbeta\ngamma');
  });

  it('applies the clean changes in partial mode', async () => {
    const { service, request } = setup();
    const result = evaluated(await service.applyAnchoredEdits(request({
      mode: 'partial',
      edits: [
        { anchor: { kind: 'lines', from: 1, to: 1 }, expected: 'alpha', replacement: 'ALPHA' },
        { anchor: { kind: 'section', id: '_missing' }, expected: 'x', replacement: 'y' },
      ],
    })));
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual(['applied', 'changed']);
    expect(service.contentOf(document)).toBe('ALPHA\nbeta\ngamma');
  });

  it('refuses a base version older than the journal', async () => {
    const { service, request } = setup();
    service.type(document, { kind: 'user', userId: USER, grantId: null }, [{ from: 0, to: 0, insert: '>' }]);
    service.forgetJournal(document);
    expect(await service.applyAnchoredEdits(request())).toMatchObject({ success: true, value: { kind: 'too_old' } });
  });

  it('refuses a batch over the deletion threshold whole', async () => {
    const { service, request } = setup();
    const result = await service.applyAnchoredEdits(request({
      deletionThreshold: { percent: 10, chars: 2000 },
      edits: [{ anchor: { kind: 'lines', from: 1, to: 3 }, expected: 'alpha\nbeta\ngamma', replacement: '' }],
    }));
    expect(result).toEqual({ success: true, value: { kind: 'held', overThreshold: true, held: [{ index: 0, anchor: expect.anything(), line: 1 }], refused: [], removedChars: 16, documentChars: 16 } });
    expect(service.contentOf(document)).toBe('alpha\nbeta\ngamma');
  });

  it("refuses an edit inside another grant's claim and lists a refused overlapping claim", async () => {
    const { service, request, clock, base } = setup();
    const until = new Date(clock.now().getTime() + REGION_CLAIM_LIFETIME_MS);
    const deadline = new Date(clock.now().getTime() + 1000);
    const taken = await service.updateAgentPresence({
      projectId: document.projectId,
      sessionId: 'other-session',
      touch: null,
      upsert: {
        grantId: OTHER_GRANT, files: [{ yjsStateId: document.yjsStateId, fileNodeId: FILE }], agentName: 'Other', onBehalfOf: 'Ana',
        activity: 'EDITING', claims: [{ yjsStateId: document.yjsStateId, baseVersion: base, from: 6, to: 10 }],
      },
      remove: false,
      deadline,
    });
    expect(taken).toEqual({ success: true, value: { refused: [] } });
    const result = evaluated(await service.applyAnchoredEdits(request()));
    expect(result.outcomes).toEqual([{ index: 0, status: 'claimed', heldBy: { agentName: 'Other', onBehalfOf: 'Ana', until } }]);
    const refused = await service.updateAgentPresence({
      projectId: document.projectId,
      sessionId: 'mine',
      touch: null,
      upsert: {
        grantId: GRANT, files: [{ yjsStateId: document.yjsStateId, fileNodeId: FILE }], agentName: 'Helper', onBehalfOf: 'Bo',
        activity: 'EDITING', claims: [{ yjsStateId: document.yjsStateId, baseVersion: base, from: 8, to: 12 }],
      },
      remove: false,
      deadline,
    });
    expect(refused).toMatchObject({ success: true, value: { refused: [{ from: 8, to: 12, heldBy: { agentName: 'Other' } }] } });
  });

  it('drops a write whose deadline passed, nothing applied', async () => {
    const { service, request, clock } = setup();
    const late = request({ deadline: new Date(clock.now().getTime() - 1) });
    const result = await service.applyAnchoredEdits(late);
    expect(result.success).toBe(false);
    expect(result.success ? null : result.error).toBeInstanceOf(DeadlineExceededError);
    expect(service.contentOf(document)).toBe('alpha\nbeta\ngamma');
  });

  it('reports an unknown outcome when the answer is lost after the apply', async () => {
    const { service, request } = setup();
    service.failNext('outcome_unknown_after_apply');
    const result = await service.applyAnchoredEdits(request());
    expect(result.success ? null : result.error).toBeInstanceOf(ApplyOutcomeUnknownError);
    expect(service.contentOf(document)).toBe('alpha\nbeta\ngamma'.replace('beta', 'BETA'));
  });

  it('reports a read failure as unavailable', async () => {
    const { service } = setup();
    service.failNext('unavailable');
    const result = await service.readVersioned(document);
    expect(result.success ? null : result.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
  });

  it('applies accepted suggestions that still match and reports the others with the current text', async () => {
    const { service, clock } = setup();
    const result = await service.applySuggestions({
      document,
      attribution: { userId: USER, grantId: null, agentName: null },
      items: [
        { id: 's1', anchor: fakeFollowingRange(0, 5), expected: 'alpha', replacement: 'one' },
        { id: 's2', anchor: fakeFollowingRange(6, 10), expected: 'BETA', replacement: 'two' },
      ],
      deadline: new Date(clock.now().getTime() + 1000),
    });
    expect(result).toMatchObject({
      success: true,
      value: { outcomes: [{ id: 's1', status: 'applied', replaced: 'alpha' }, { id: 's2', status: 'changed', current: 'beta' }] },
    });
    expect(service.contentOf(document)).toBe('one\nbeta\ngamma');
  });

  it('records a plain read touch without publishing presence', async () => {
    const { service, clock } = setup();
    const fileNodeId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440006');
    await service.updateAgentPresence({
      projectId: document.projectId,
      sessionId: null,
      touch: { grantId: GRANT, fileNodeId },
      upsert: null,
      remove: false,
      deadline: new Date(clock.now().getTime() + 1000),
    });
    expect(service.touches).toEqual([{ grantId: GRANT.value, fileNodeId: fileNodeId.value }]);
  });

  it('lists the agents whose touches fall in the activity window, and reports an unreachable live side', async () => {
    const { service, clock } = setup();
    const fileNodeId = FileNodeId.create('550e8400-e29b-41d4-a716-446655440006');
    await service.updateAgentPresence({
      projectId: document.projectId,
      sessionId: null,
      touch: { grantId: GRANT, fileNodeId },
      upsert: null,
      remove: false,
      deadline: new Date(clock.now().getTime() + 1000),
    });

    const listed = await service.activeAgents(document.projectId);
    expect(listed.success && listed.value.map((agent) => [agent.grantId.value, agent.fileNodeIds.map((id) => id.value)])).toEqual([
      [GRANT.value, [fileNodeId.value]],
    ]);
    clock.advance(AGENT_ACTIVITY_WINDOW_MS);
    expect(await service.activeAgents(document.projectId)).toEqual({ success: true, value: [] });
    service.failNext('unavailable');
    const failed = await service.activeAgents(document.projectId);
    expect(!failed.success && failed.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
  });
});
