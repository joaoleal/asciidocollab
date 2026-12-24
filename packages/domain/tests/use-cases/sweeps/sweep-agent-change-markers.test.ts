import { randomUUID } from 'node:crypto';
import { AgentChangeMarker, AgentChangeMarkerId, AgentGrantId, DocumentId, SweepAgentChangeMarkersUseCase, UserId } from '../../../src';
import { InMemoryAgentChangeMarkerRepository } from '../../ports/agent/in-memory-agent-change-marker.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

const DAY_MS = 86_400_000;

it('deletes the marks of changes older than they are kept', async () => {
  const clock = new InMemoryClock();
  const markers = new InMemoryAgentChangeMarkerRepository();
  const documentId = DocumentId.create(randomUUID());
  const appliedAt = clock.now();
  await markers.saveAll([
    AgentChangeMarker.create({
      id: AgentChangeMarkerId.create(randomUUID()),
      documentId,
      anchorRelPos: new Uint8Array([1]),
      grantId: AgentGrantId.create(randomUUID()),
      agentName: 'Claude',
      userId: UserId.create(randomUUID()),
      appliedAt,
    }),
  ]);
  const sweep = new SweepAgentChangeMarkersUseCase({ markers, days: 5, clock });
  clock.advance(5 * DAY_MS);
  expect(await sweep.execute()).toBe(0);
  expect(await markers.listForDocument(documentId, 10)).toHaveLength(1);
  clock.advance(1);
  expect(await sweep.execute()).toBe(1);
  expect(await markers.listForDocument(documentId, 10)).toEqual([]);
});

it.each([1_000_000, Number.MAX_SAFE_INTEGER])('keeps every mark when marks are kept for %d days', async (days) => {
  const markers = new InMemoryAgentChangeMarkerRepository();
  const expireBefore = jest.spyOn(markers, 'expireBefore');
  await new SweepAgentChangeMarkersUseCase({ markers, days, clock: new InMemoryClock() }).execute();
  expect(expireBefore).toHaveBeenCalledWith(new Date(0));
});
