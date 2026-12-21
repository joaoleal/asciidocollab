import { AcceptSuggestionsUseCase, FileNodeId, UndoAcceptedChangesForUserUseCase } from '../../../src';
import type { AcceptedChange } from '../../../src';
import { AUDIT_AGENT_ACCEPT_UNDONE } from '../../../src/audit-actions';
import { OTHER_PROJECT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { asSeen, decisionWorld, EDITOR, VIEWER } from './decision-world';

async function setUp() {
  const world = await decisionWorld();
  const one = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
  const two = await world.textFile(PROJECT, 'two.adoc', 'Some notes.', 510);
  const suggestions = [await world.suggest(one, 'old', 'new'), await world.suggest(two, 'Some', 'My')];
  const accepted = await new AcceptSuggestionsUseCase(world.decide).execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(...suggestions) });
  if (!accepted.success) throw accepted.error;
  const changes: AcceptedChange[] = accepted.value.accepted.map(({ fileNodeId, range, text, replaced }) => ({
    fileNodeId,
    range,
    expected: text,
    replacement: replaced,
  }));
  return { ...world, one, two, changes, useCase: new UndoAcceptedChangesForUserUseCase({ ...world.decide, fileNodes: world.fileNodes, documents: world.documents }) };
}

describe('UndoAcceptedChangesForUserUseCase', () => {
  it('puts the replaced text back in every file and records it', async () => {
    const world = await setUp();
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes: world.changes });
    expect(result).toEqual({ success: true, value: { undone: 2, left: [] } });
    expect(await world.text(world.one)).toBe('The old text.');
    expect(await world.text(world.two)).toBe('Some notes.');
    const entries = await world.audit.findAll();
    expect(entries.filter(({ action }) => action === AUDIT_AGENT_ACCEPT_UNDONE)).toMatchObject([
      { userId: EDITOR, resourceId: world.one.value, metadata: { undone: 1, left: 0 } },
      { userId: EDITOR, resourceId: world.two.value, metadata: { undone: 1, left: 0 } },
    ]);
  });

  it('leaves a change alone that somebody edited since, and says so', async () => {
    const world = await setUp();
    const document = await world.documents.findByFileNodeId(world.one);
    if (document === null) throw new Error('no document');
    world.collaboration.type({ projectId: PROJECT, yjsStateId: document.yjsStateId }, { kind: 'user', userId: USER, grantId: null }, [{ from: 4, to: 7, insert: 'odd' }]);
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes: world.changes });
    expect(result).toEqual({ success: true, value: { undone: 1, left: [{ index: 0, reason: 'changed' }] } });
    expect(await world.text(world.one)).toBe('The odd text.');
  });

  it('undoes the last changes of a very large accept first', async () => {
    const world = await setUp();
    const large = '"'.repeat(200_000);
    const changes = Array.from({ length: 12 }, (_, index) => ({ ...world.changes[0], expected: `${index}`, replacement: large }));
    const requests: string[][] = [];
    const useCase = new UndoAcceptedChangesForUserUseCase({
      ...world.decide,
      fileNodes: world.fileNodes,
      documents: world.documents,
      collaboration: {
        applySuggestions: async (request) => {
          requests.push(request.items.map(({ expected }) => expected));
          const outcomes = request.items.map(({ id, expected, anchor }) =>
            expected === '3' ? { id, status: 'changed' as const, current: null } : { id, status: 'applied' as const, range: anchor, replaced: expected },
          );
          return { success: true, value: { version: 1, outcomes } };
        },
      },
    });
    const result = await useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes });
    expect(result).toEqual({ success: true, value: { undone: 11, left: [{ index: 3, reason: 'changed' }] } });
    expect(requests.length).toBeGreaterThan(1);
    expect(requests[0]).toContain('11');
    expect(requests.at(-1)).toContain('0');
  });

  it('says when it is unknown how the undo of a file ended', async () => {
    const world = await setUp();
    world.collaboration.failNext('outcome_unknown');
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes: world.changes });
    expect(result).toEqual({ success: true, value: { undone: 1, left: [{ index: 0, reason: 'unknown' }] } });
  });

  it('changes nothing when one file is missing or another project’s', async () => {
    const world = await setUp();
    const elsewhere = await world.textFile(OTHER_PROJECT, 'three.adoc', 'The new text.', 520);
    for (const fileNodeId of [elsewhere, FileNodeId.create(uuid(900))]) {
      const changes = [world.changes[0], { ...world.changes[1], fileNodeId }];
      expect(await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes })).toMatchObject({
        success: false,
        error: { name: 'FileNodeNotFoundError' },
      });
    }
    expect(await world.text(world.one)).toBe('The new text.');
  });

  it('refuses viewers, and everyone while git changes the files', async () => {
    const world = await setUp();
    const { changes } = world;
    expect(await world.useCase.execute({ actorId: VIEWER, projectId: PROJECT, changes })).toMatchObject({ success: false, error: { name: 'PermissionDeniedError' } });
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    expect(await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, changes })).toMatchObject({ success: false, error: { name: 'GitOperationInProgressError' } });
    expect(await world.text(world.one)).toBe('The new text.');
  });
});
