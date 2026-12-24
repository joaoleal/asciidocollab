import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { ProjectAgents } from '@/components/agents/project-agents';
import type { ActiveAgentsState } from '@/hooks/use-active-agents';
import type { KnownPolicyMode } from '@/hooks/use-project-agent-policy-mode';
import type { ReviewQueueTotal } from '@/hooks/use-review-queue-total';

// What is read from the server for these two has suites of its own.
let mockMode: KnownPolicyMode | null = 'SUGGEST_ONLY';
let mockWaiting: ReviewQueueTotal = 0;
jest.mock('@/hooks/use-project-agent-policy-mode', () => ({ useProjectAgentPolicyMode: () => mockMode }));
jest.mock('@/hooks/use-review-queue-total', () => ({ useReviewQueueTotal: () => mockWaiting }));
jest.mock('@/components/agents/review-queue-dialog', () => ({
  ReviewQueueDialog: ({ onClose }: { onClose: () => void }) => <button type="button" onClick={onClose}>the review list</button>,
}));

/**
 * Builds an active agent row.
 *
 * @param overrides - The fields that differ from another member's agent reading one file.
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
    lastActivityAt: '2026-12-20T12:00:00.000Z',
    activeUntil: '2099-12-20T12:10:00.000Z',
    allowedActions: [],
    ...overrides,
  };
}

/**
 * Builds the list's state as the hook would give it.
 *
 * @param agents - The active agents.
 * @param overrides - Anything else that differs.
 * @returns The state.
 */
function state(agents: ActiveProjectAgentDto[], overrides: Partial<ActiveAgentsState> = {}): ActiveAgentsState {
  return { agents, status: 'ready', complete: true, reload: jest.fn(), ...overrides };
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

const OK = { ok: true, status: 200, json: async () => ({ ok: true }) };

describe('ProjectAgents', () => {
  beforeEach(() => {
    mockMode = 'SUGGEST_ONLY';
    mockWaiting = 0;
  });

  it.each([
    ['SUGGEST_ONLY', 'Agents: suggest only', 'Agents may read, and suggest changes'],
    ['ALLOWED', 'Agents: allowed', 'Agents may read and edit this project'],
    ['DISABLED', 'Agents: off', 'Agents are off in this project'],
    ['unknown', 'Agents: policy unknown', 'What agents may do here could not be read'],
    [null, 'Agents: reading the policy', 'Reading what agents may do here'],
  ] as const)('names the policy %s and explains it in the panel', (mode, name, sentence) => {
    mockMode = mode;
    render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    fireEvent.click(screen.getByRole('button', { name }));
    const panel = screen.getByRole('dialog', { name: 'AI agents in this project' });
    expect(panel).toHaveTextContent(sentence);
    expect(panel).toHaveTextContent('No agent is active in this project now.');
    expect(panel).toHaveTextContent('An owner of the project can change this.');
  });

  it('says in plain sight that agents are off', () => {
    mockMode = 'DISABLED';
    render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    expect(screen.getByRole('button', { name: 'Agents: off' })).toHaveTextContent('Agents off');
  });

  it('takes a person who may change the policy to its settings', () => {
    render(<ProjectAgents projectId="p1" canManage state={state([])} />);
    fireEvent.click(screen.getByRole('button', { name: /^Agents: / }));
    expect(screen.getByRole('link', { name: 'Change in the project settings' })).toHaveAttribute('href', '/dashboard/projects/p1/settings?section=agents');
  });

  it('shows the way to the review list only while something waits', () => {
    const { rerender } = render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    expect(screen.queryByRole('button', { name: /Waiting for review/ })).toBeNull();
    mockWaiting = 3;
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    expect(screen.getByRole('button', { name: 'Waiting for review: 3' })).toHaveTextContent('3 to review');
  });

  it('opens the review list from the panel, which closes and leaves the focus on its button', () => {
    mockWaiting = 3;
    render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    const button = screen.getByRole('button', { name: /^Agents: / });
    fireEvent.click(button);
    expect(screen.getByRole('dialog')).toHaveTextContent('3 waiting for review');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Review' }));
    expect(screen.getByRole('button', { name: 'the review list' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('counts nothing while no agent is active', () => {
    render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    expect(screen.getByRole('button', { name: /^Agents: / })).not.toHaveAccessibleName(/active/);
  });

  it('counts the active agents and opens a list naming each agent, its member and what it is doing', async () => {
    render(
      <ProjectAgents
        projectId="p1"
        canManage={false}
        state={state([
          agent(),
          agent({ grantId: 'g2', agentName: 'Spellbot', userName: 'Ana', activity: 'WAITING_APPROVAL', files: [] }),
          agent({ grantId: 'g3', agentName: 'Listener', userName: 'Rui', files: [], activeUntil: null, lastActivityAt: null }),
          agent({ grantId: 'g4', agentName: 'Lister', userName: 'Zoe', files: [] }),
        ])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*4 active$/ }));
    const dialog = await screen.findByRole('dialog');
    const rows = within(dialog).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Writer for Eddie'),
      expect.stringContaining('Spellbot for Ana'),
      expect.stringContaining('Listener for Rui'),
      expect.stringContaining('Lister for Zoe'),
    ]);
    expect(rows[0]).toHaveTextContent('reading install.adoc');
    expect(rows[1]).toHaveTextContent('waiting for approval');
    expect(rows[2]).toHaveTextContent('listening for changes');
    expect(rows[3]).toHaveTextContent('reading');
    expect(rows[3]).not.toHaveTextContent('listening');
  });

  it('says one agent in the singular', () => {
    render(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    expect(screen.getByRole('button', { name: /^Agents: .*1 active$/ })).toBeInTheDocument();
  });

  it('offers only the actions the server allows the viewer on each agent', async () => {
    render(
      <ProjectAgents
        projectId="p1"
        canManage={false}
        state={state([
          agent({ own: true, allowedActions: ['pause', 'disconnect', 'activity'] }),
          agent({ grantId: 'g2', agentName: 'Spellbot', userName: 'Ana', allowedActions: [] }),
        ])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*2 active$/ }));
    const [own, other] = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    expect(within(own).getByRole('button', { name: /Pause/ })).toBeInTheDocument();
    expect(within(own).getByRole('button', { name: /Disconnect/ })).toBeInTheDocument();
    expect(within(own).getByRole('link', { name: /Activity/ })).toHaveAttribute('href', '/dashboard/account?section=agents');
    expect(within(other).queryByRole('button')).toBeNull();
    expect(within(other).queryByRole('link')).toBeNull();
  });

  it('pauses, resumes and disconnects through the server and reads the list again', async () => {
    const fetchMock = serve(OK, OK, OK);
    const current = state([
      agent({ own: true, allowedActions: ['pause', 'disconnect', 'activity'] }),
      agent({ grantId: 'g2', own: true, state: 'PAUSED', allowedActions: ['resume', 'disconnect', 'activity'] }),
    ]);
    render(<ProjectAgents projectId="p1" canManage={false} state={current} />);
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*2 active$/ }));
    const [first, second] = within(await screen.findByRole('dialog')).getAllByRole('listitem');
    fireEvent.click(within(first).getByRole('button', { name: /Pause/ }));
    fireEvent.click(within(second).getByRole('button', { name: /Resume/ }));
    fireEvent.click(within(second).getByRole('button', { name: /Disconnect/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(current.reload).toHaveBeenCalledTimes(3));
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url), init?.method]);
    expect(calls).toEqual([
      [expect.stringContaining('/auth/me/agents/g1/pause'), 'POST'],
      [expect.stringContaining('/auth/me/agents/g2/resume'), 'POST'],
      [expect.stringContaining('/projects/p1/agents/g2'), 'DELETE'],
    ]);
  });

  it('disconnects nothing until the person confirms, naming the agent and the member it acts for', async () => {
    const fetchMock = serve(OK);
    render(<ProjectAgents projectId="p1" canManage={false} state={state([agent({ allowedActions: ['disconnect'] })])} />);
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*1 active$/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Disconnect/ }));
    expect(await screen.findByText(/Writer for Eddie loses access to this project at once/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows why an action failed when the server refuses it', async () => {
    serve({ ok: false, status: 403, json: async () => ({ error: { code: 'FORBIDDEN', message: 'Permission denied' } }) });
    const current = state([agent({ allowedActions: ['disconnect'] })]);
    render(<ProjectAgents projectId="p1" canManage={false} state={current} />);
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*1 active$/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Disconnect/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/could not disconnect Writer/i)).toBeInTheDocument();
    expect(current.reload).toHaveBeenCalled();
  });

  it('shows why an action failed when the network is down', async () => {
    serve(new Error('offline'));
    render(<ProjectAgents projectId="p1" canManage={false} state={state([agent({ own: true, allowedActions: ['pause'] })])} />);
    fireEvent.click(screen.getByRole('button', { name: /^Agents: .*1 active$/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Pause/ }));
    expect(await within(screen.getByRole('dialog')).findByText(/could not pause Writer/i)).toBeInTheDocument();
  });

  it('says the active agents are unknown when they could not be read', () => {
    render(<ProjectAgents projectId="p1" canManage={false} state={state([], { status: 'error' })} />);
    const button = screen.getByRole('button', { name: /active agents unknown$/ });
    fireEvent.click(button);
    expect(screen.getByText('The active agents could not be read.')).toBeInTheDocument();
  });

  it('announces agents connecting and disconnecting politely, without moving focus', () => {
    const { rerender } = render(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    const status = screen.getByTestId('agent-announcements');
    expect(status).toHaveAttribute('aria-live', 'polite');
    const before = document.activeElement;
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    expect(status).toHaveTextContent('AI agent Writer for Eddie connected');
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([])} />);
    expect(status).toHaveTextContent('AI agent Writer for Eddie disconnected');
    expect(document.activeElement).toBe(before);
  });

  it('announces no departure when the list could not be read, and none for those still there after it could', () => {
    const { rerender } = render(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([], { status: 'error' })} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
  });

  it('announces nothing for the agents already active when the page opens', () => {
    const { rerender } = render(<ProjectAgents projectId="p1" canManage={false} state={state([], { status: 'loading' })} />);
    rerender(<ProjectAgents projectId="p1" canManage={false} state={state([agent()])} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
  });
});
