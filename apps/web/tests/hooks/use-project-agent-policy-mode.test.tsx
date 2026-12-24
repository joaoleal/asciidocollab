import { act, renderHook, waitFor } from '@testing-library/react';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import { useProjectAgentPolicyMode } from '@/hooks/use-project-agent-policy-mode';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
  },
}));

/** Answers fetch with one response per call, in order. */
function serve(...answers: Array<Partial<Response> | Error>): jest.Mock {
  const fetchMock = jest.fn();
  for (const answer of answers) {
    if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer);
    else fetchMock.mockResolvedValueOnce(answer);
  }
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/** A policy answer with one mode. */
function policy(mode: string): Partial<Response> {
  return { ok: true, status: 200, json: async () => ({ mode }) };
}

describe('useProjectAgentPolicyMode', () => {
  it('reads the project’s policy, and again when an owner changes it', async () => {
    const fetchMock = serve(policy('SUGGEST_ONLY'), policy('DISABLED'));
    const { result } = renderHook(() => useProjectAgentPolicyMode('p1'));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toBe('SUGGEST_ONLY'));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/agent-policy');
    act(() => eventHandlers.onAgentPolicyChanged?.());
    await waitFor(() => expect(result.current).toBe('DISABLED'));
  });

  it.each([
    ['the server answers an error', { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) }],
    ['the network fails', new Error('offline')],
  ])('says the policy is unknown when %s', async (_case, answer) => {
    serve(answer);
    const { result } = renderHook(() => useProjectAgentPolicyMode('p1'));
    await waitFor(() => expect(result.current).toBe('unknown'));
  });
});
