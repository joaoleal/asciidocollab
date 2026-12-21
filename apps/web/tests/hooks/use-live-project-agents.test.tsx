import { act, renderHook, waitFor } from '@testing-library/react';
import type { ProjectAgentsSummaryDto } from '@asciidocollab/shared';
import { useLiveProjectAgents } from '@/hooks/use-live-project-agents';

/** The page's end of the worker connection. */
class FakePort extends EventTarget {
  readonly posted: unknown[] = [];

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  start(): void {
    // Messages are delivered by the test.
  }
}

const mockPort = new FakePort();
jest.mock('@/lib/api/base-url', () => ({ API_BASE_URL: 'http://api.test' }));
Object.assign(globalThis, { SharedWorker: jest.fn(() => ({ port: mockPort })) });

const OFF: ProjectAgentsSummaryDto = { policyMode: 'DISABLED', activeUntil: [] };
const ON: ProjectAgentsSummaryDto = { policyMode: 'SUGGEST_ONLY', activeUntil: [] };
const BUSY: ProjectAgentsSummaryDto = { policyMode: 'SUGGEST_ONLY', activeUntil: [null] };

/** A project as the list page holds it. */
interface Listed {
  id: string;
  name: string;
  agents?: ProjectAgentsSummaryDto;
}

const LISTED: Listed[] = [{ id: 'p1', name: 'Book', agents: OFF }, { id: 'p2', name: 'Articles', agents: ON }];

/** Delivers a worker message to the page. */
function deliver(data: unknown): void {
  act(() => {
    mockPort.dispatchEvent(new MessageEvent('message', { data }));
  });
}

/** Shows the listed projects with a stubbed re-read. */
function show(readAgain: () => Promise<Listed[]> = async () => LISTED) {
  return renderHook(() => useLiveProjectAgents(LISTED, readAgain));
}

beforeEach(() => {
  mockPort.posted.length = 0;
});

describe('useLiveProjectAgents', () => {
  it('listens once for every project, and stops when the page leaves', () => {
    const { result, unmount } = show();
    expect(result.current).toEqual(LISTED);
    expect(mockPort.posted).toEqual([{ type: 'subscribe-project-agents', apiBase: 'http://api.test' }]);
    unmount();
    expect(mockPort.posted.slice(1)).toEqual([{ type: 'unsubscribe-project-agents' }]);
  });

  it('shows a change on the project it names and leaves the others', () => {
    const { result } = show();
    deliver({ type: 'project-agents-event', event: { projectId: 'p1', agents: BUSY } });
    expect(result.current).toEqual([{ ...LISTED[0], agents: BUSY }, LISTED[1]]);
    expect(result.current[1]).toBe(LISTED[1]);
  });

  it('ignores the events of a single project, which share the connection', () => {
    const { result } = show();
    deliver({ type: 'project-event', projectId: 'p1', event: { type: 'agents-changed' } });
    expect(result.current).toEqual(LISTED);
  });

  it('reads the list again when the stream connects, since changes before then were missed', async () => {
    const { result } = show(async () => [{ ...LISTED[0], agents: ON }, { ...LISTED[1], agents: BUSY }]);
    deliver({ type: 'project-agents-connected' });
    await waitFor(() => expect(result.current.map((project) => project.agents)).toEqual([ON, BUSY]));
  });

  it('keeps a change that arrived while the list was being read again', async () => {
    const reading = Promise.withResolvers<Listed[]>();
    const { result } = show(() => reading.promise);
    deliver({ type: 'project-agents-connected' });
    deliver({ type: 'project-agents-event', event: { projectId: 'p1', agents: BUSY } });
    await act(async () => reading.resolve([{ ...LISTED[0], agents: OFF }, { ...LISTED[1], agents: BUSY }]));
    expect(result.current.map((project) => project.agents)).toEqual([BUSY, BUSY]);
  });

  it('takes the newer of two reads whichever answers last', async () => {
    const older = Promise.withResolvers<Listed[]>();
    const newer = Promise.withResolvers<Listed[]>();
    const readAgain = jest.fn<Promise<Listed[]>, []>().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result } = show(readAgain);
    deliver({ type: 'project-agents-connected' });
    deliver({ type: 'project-agents-connected' });
    await act(async () => newer.resolve([{ ...LISTED[0], agents: BUSY }]));
    await act(async () => older.resolve([{ ...LISTED[0], agents: ON }]));
    expect(result.current[0].agents).toEqual(BUSY);
  });

  it('keeps what it shows when the list cannot be read again, and still follows changes', async () => {
    const readAgain = jest.fn().mockRejectedValue(new Error('offline'));
    const { result } = show(readAgain);
    deliver({ type: 'project-agents-event', event: { projectId: 'p1', agents: BUSY } });
    deliver({ type: 'project-agents-connected' });
    await act(async () => undefined);
    expect(readAgain).toHaveBeenCalledTimes(1);
    expect(result.current[0].agents).toEqual(BUSY);
    deliver({ type: 'project-agents-event', event: { projectId: 'p1', agents: OFF } });
    expect(result.current[0].agents).toEqual(OFF);
  });
});
