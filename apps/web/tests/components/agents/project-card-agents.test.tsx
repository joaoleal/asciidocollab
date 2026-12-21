import { act, render, screen, waitFor } from '@testing-library/react';
import type { ProjectAgentsSummaryDto } from '@asciidocollab/shared';
import { ProjectCardAgents } from '@/components/agents/project-card-agents';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

const mockSubscribed = new Set<ProjectEventHandlers>();
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    const react = jest.requireActual<typeof import('react')>('react');
    react.useEffect(() => {
      mockSubscribed.add(handlers);
      return () => {
        mockSubscribed.delete(handlers);
      };
    });
  },
}));

/** What the stubbed API answers for the active agents and for the policy; null fails the request. */
let answers: { active: number | null; mode: string | null };
let failure: 'http' | 'network';

/**
 * Answers the two reads a card makes.
 *
 * @param url - The address asked.
 * @returns The response.
 */
async function answer(url: string): Promise<Partial<Response>> {
  const asksAgents = url.includes('/agents?active=true');
  if ((asksAgents ? answers.active : answers.mode) === null) {
    if (failure === 'network') throw new Error('offline');
    return { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) };
  }
  if (!asksAgents) return { ok: true, status: 200, json: async () => ({ mode: answers.mode }) };
  const rows = Array.from({ length: answers.active ?? 0 }, (_unused, index) => ({
    grantId: `g${index}`, agentName: 'Writer', userName: 'Eddie', own: false, state: 'ACTIVE', activity: 'READING',
    files: [], lastActivityAt: null, activeUntil: null, allowedActions: [],
  }));
  return { ok: true, status: 200, json: async () => ({ data: rows, complete: true }) };
}

const fetchMock = jest.fn((url: string) => answer(url));

/**
 * Renders the card's agent line.
 *
 * @param overrides - What the project list said, over a suggest-only project without active agents.
 */
function show(overrides: Partial<ProjectAgentsSummaryDto> = {}): void {
  render(<ProjectCardAgents projectId="p1" summary={{ policyMode: 'SUGGEST_ONLY', activeNow: 0, ...overrides }} />);
}

/**
 * Delivers a project event to everything listening.
 *
 * @param deliver - Calls the handler the event reaches.
 */
function emit(deliver: (handlers: ProjectEventHandlers) => void): void {
  act(() => {
    for (const handlers of mockSubscribed) deliver(handlers);
  });
}

beforeEach(() => {
  answers = { active: 0, mode: 'SUGGEST_ONLY' };
  failure = 'http';
  fetchMock.mockClear();
  Object.assign(globalThis, { fetch: fetchMock });
});

describe('ProjectCardAgents', () => {
  it('shows what the project list said before anything else is read', async () => {
    answers.active = 2;
    show({ activeNow: 2 });
    expect(screen.getByText('Agents: suggest only')).toBeInTheDocument();
    expect(screen.getByText('2 active now')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByText('2 active now')).toBeInTheDocument();
  });

  it('shows an agent becoming active, and leaving, as the project says so', async () => {
    show();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/active now/)).toBeNull();
    answers.active = 1;
    emit((handlers) => handlers.onAgentsChanged?.());
    expect(await screen.findByText('1 active now')).toBeInTheDocument();
    answers.active = 0;
    emit((handlers) => handlers.onAgentsChanged?.());
    await waitFor(() => expect(screen.queryByText(/active now/)).toBeNull());
  });

  it('shows a policy change at once, without agents once the project turns them off', async () => {
    answers.active = 1;
    show({ activeNow: 1 });
    answers.mode = 'DISABLED';
    emit((handlers) => handlers.onAgentPolicyChanged?.());
    expect(await screen.findByText('Agents: off')).toBeInTheDocument();
    expect(screen.queryByText(/active now/)).toBeNull();
  });

  it('neither reads nor listens while the project has agents off, which holds a connection per project', () => {
    show({ policyMode: 'DISABLED' });
    expect(screen.getByText('Agents: off')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockSubscribed.size).toBe(0);
  });

  it.each(['http', 'network'] as const)('keeps what the project list said on a failed read (%s)', async (kind) => {
    failure = kind;
    answers = { active: null, mode: null };
    show({ activeNow: 1 });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    emit((handlers) => handlers.onAgentPolicyChanged?.());
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/agent-policy'))).toBe(true));
    expect(screen.getByText('Agents: suggest only')).toBeInTheDocument();
    expect(screen.getByText('1 active now')).toBeInTheDocument();
  });
});
