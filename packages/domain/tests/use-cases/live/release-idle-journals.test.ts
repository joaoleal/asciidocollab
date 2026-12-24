import { ReleaseIdleJournalsUseCase } from '../../../src/use-cases/live/release-idle-journals';
import type { LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { DOCUMENT, GRANT, PROJECT, liveWorld } from './live-world';

const MINUTE = 60_000;
const AGENT_DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440054') };
const IDLE_DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440055') };

describe('ReleaseIdleJournalsUseCase', () => {
  it('keeps journals of loaded rooms and of files agents used lately, and drops the rest', async () => {
    const world = liveWorld();
    const now = world.clock.now();
    for (const document of [DOCUMENT, AGENT_DOCUMENT, IDLE_DOCUMENT]) await world.journal.current(document, now);
    world.gateway.seed(DOCUMENT, 'open in an editor');
    await world.activity.touch(
      { projectId: PROJECT, grantId: GRANT, fileNodeId: FileNodeId.create('550e8400-e29b-41d4-a716-446655440056'), document: AGENT_DOCUMENT },
      now,
    );
    world.clock.advance(9 * MINUTE);
    const release = new ReleaseIdleJournalsUseCase(world);
    expect(await release.execute()).toEqual({ journals: 1, activity: 0 });
    const kept = await world.journal.journaled();
    expect(kept.map((document) => document.yjsStateId.value)).toEqual([
      DOCUMENT.yjsStateId.value,
      AGENT_DOCUMENT.yjsStateId.value,
    ]);
  });

  it('keeps the journal of a file an agent has an edit session on, whatever file it used last', async () => {
    const world = liveWorld();
    for (const document of [AGENT_DOCUMENT, IDLE_DOCUMENT]) await world.journal.current(document, world.clock.now());
    const files = [{ yjsStateId: AGENT_DOCUMENT.yjsStateId, fileNodeId: FileNodeId.create('550e8400-e29b-41d4-a716-446655440056') }];
    const names = { agentName: 'Claude', onBehalfOf: 'Alice', activity: 'EDITING' as const };
    await world.publisher.publish({ sessionId: 's', projectId: PROJECT, grantId: GRANT, files, ...names, claims: [], cursor: null, lastRequestAt: world.clock.now() });
    expect(await new ReleaseIdleJournalsUseCase(world).execute()).toEqual({ journals: 1, activity: 0 });
    expect(await world.journal.journaled()).toEqual([AGENT_DOCUMENT]);
  });

  it('drops the journal and the activity of a file ten minutes after the agent left it', async () => {
    const world = liveWorld();
    const now = world.clock.now();
    await world.journal.current(AGENT_DOCUMENT, now);
    await world.activity.touch(
      { projectId: PROJECT, grantId: GRANT, fileNodeId: FileNodeId.create('550e8400-e29b-41d4-a716-446655440056'), document: AGENT_DOCUMENT },
      now,
    );
    world.clock.advance(10 * MINUTE + 1);
    const release = new ReleaseIdleJournalsUseCase(world);
    expect(await release.execute()).toEqual({ journals: 1, activity: 1 });
    expect(await world.journal.journaled()).toEqual([]);
  });
});
