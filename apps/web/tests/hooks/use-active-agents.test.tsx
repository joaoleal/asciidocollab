import { act, renderHook, waitFor } from '@testing-library/react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { useActiveAgents } from '@/hooks/use-active-agents';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
  },
}));

const NOW = Date.parse('2026-12-20T12:00:00.000Z');

/**
 * Builds an active agent row.
 *
 * @param overrides - The fields that differ from a reading agent active for five more minutes.
 * @returns The row.
 */
function agent(overrides: Partial<ActiveProjectAgentDto> = {}): ActiveProjectAgentDto {
  return {
    grantId: 'g1',
    agentName: 'Writer',
    userName: 'Eddie',
    own: false,
    state: 'ACTIVE',
    activity: 'READING',
    files: [{ fileNodeId: 'f1', path: 'install.adoc' }],
    lastActivityAt: new Date(NOW - 5 * 60_000).toISOString(),
    activeUntil: new Date(NOW + 5 * 60_000).toISOString(),
    allowedActions: [],
    ...overrides,
  };
}

/**
 * Answers fetch with one response per call, in order.
 *
 * @param answers - The responses, or errors to throw.
 * @returns The fetch mock.
 */
function serve(...answers: Array<Partial<Response> | Error>): jest.Mock {
  const fetchMock = jest.fn();
  for (const answer of answers) {
    if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer);
    else fetchMock.mockResolvedValueOnce(answer);
  }
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/**
 * A successful answer listing agents.
 *
 * @param agents - The rows.
 * @returns The response.
 */
function listing(agents: ActiveProjectAgentDto[]): Partial<Response> {
  return { ok: true, status: 200, json: async () => ({ data: agents, complete: true }) };
}

beforeEach(() => {
  eventHandlers = {};
  jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask', 'nextTick'] });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useActiveAgents', () => {
  it('reads the agents active in the project', async () => {
    const fetchMock = serve(listing([agent()]));
    const { result } = renderHook(() => useActiveAgents('p1'));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.agents.map((row) => row.agentName)).toEqual(['Writer']);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/agents?active=true');
  });

  it('says so when the server answers an error, without staying on loading', async () => {
    serve({ ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) });
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.agents).toEqual([]);
  });

  it('says so when the network fails, without staying on loading', async () => {
    serve(new Error('offline'));
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('reads again when the project says its active agents changed, and once the event stream connects', async () => {
    const fetchMock = serve(listing([]), listing([agent()]), listing([]));
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => eventHandlers.onAgentsChanged?.());
    await waitFor(() => expect(result.current.agents).toHaveLength(1));
    act(() => eventHandlers.onConnected?.());
    await waitFor(() => expect(result.current.agents).toHaveLength(0));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('coalesces a burst of changes into one more read after the one in flight', async () => {
    let release: ((value: Partial<Response>) => void) | null = null;
    const fetchMock = jest.fn().mockResolvedValueOnce(listing([]));
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    fetchMock.mockResolvedValueOnce(listing([agent()]));
    globalThis.fetch = fetchMock;
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => eventHandlers.onAgentsChanged?.());
    act(() => eventHandlers.onAgentsChanged?.());
    act(() => eventHandlers.onAgentsChanged?.());
    await act(async () => release?.(listing([])));
    await waitFor(() => expect(result.current.agents).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('shows only the new project after a change of project, however late the old answer comes', async () => {
    let release: ((value: Partial<Response>) => void) | null = null;
    const fetchMock = jest.fn().mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    fetchMock.mockResolvedValueOnce(listing([agent({ grantId: 'g2', agentName: 'Other' })]));
    globalThis.fetch = fetchMock;
    const { result, rerender } = renderHook(({ projectId }) => useActiveAgents(projectId), { initialProps: { projectId: 'p1' } });
    rerender({ projectId: 'p2' });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await act(async () => release?.(listing([agent()])));
    expect(result.current.agents.map((row) => row.agentName)).toEqual(['Other']);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/projects/p2/');
  });

  it('drops an agent once its active window ends, keeping one that holds a stream', async () => {
    serve(listing([agent(), agent({ grantId: 'g2', agentName: 'Listener', activeUntil: null, lastActivityAt: null, files: [] })]));
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.agents).toHaveLength(2));
    act(() => jest.advanceTimersByTime(5 * 60_000));
    expect(result.current.agents.map((row) => row.agentName)).toEqual(['Listener']);
  });

  it('never lists an agent whose window had already ended when the answer came', async () => {
    serve(listing([agent({ activeUntil: new Date(NOW - 1).toISOString() })]));
    const { result } = renderHook(() => useActiveAgents('p1'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.agents).toEqual([]);
  });
});
