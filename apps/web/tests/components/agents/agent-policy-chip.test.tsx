import { act, render, screen, waitFor } from '@testing-library/react';
import { AgentPolicyChip } from '@/components/agents/agent-policy-chip';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
  },
}));

const POLICY = {
  mode: 'SUGGEST_ONLY',
  allowDirectEdits: false,
  allowNewFiles: true,
  allowGitCommits: false,
  allowPushRequests: false,
  deleteMove: 'WITH_APPROVAL',
  deletionThresholdPercent: 30,
  deletionThresholdChars: 4000,
  allowedClientIds: null,
  gitConnected: false,
  updatedAt: null,
};

/**
 * Answers fetch with one JSON body per call, in order.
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

describe('AgentPolicyChip', () => {
  it('names the project’s agent policy in text', async () => {
    const fetchMock = serve({ ok: true, status: 200, json: async () => POLICY });
    render(<AgentPolicyChip projectId="p1" />);
    expect(await screen.findByText('Agents: suggest only')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/agent-policy');
  });

  it('reads the policy again when an owner changes it', async () => {
    serve({ ok: true, status: 200, json: async () => POLICY }, { ok: true, status: 200, json: async () => ({ ...POLICY, mode: 'DISABLED' }) });
    render(<AgentPolicyChip projectId="p1" />);
    await screen.findByText('Agents: suggest only');
    act(() => eventHandlers.onAgentPolicyChanged?.());
    expect(await screen.findByText('Agents: off')).toBeInTheDocument();
  });

  it('says the policy is unknown when the server answers an error', async () => {
    serve({ ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) });
    render(<AgentPolicyChip projectId="p1" />);
    expect(await screen.findByText('Agents: unknown')).toBeInTheDocument();
    expect(screen.queryByText(/Loading/)).not.toBeInTheDocument();
  });

  it('says the policy is unknown when the network fails', async () => {
    serve(new Error('offline'));
    render(<AgentPolicyChip projectId="p1" />);
    await waitFor(() => expect(screen.getByText('Agents: unknown')).toBeInTheDocument());
  });
});
