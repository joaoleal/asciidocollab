import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { ProjectAgentList } from '@/components/agents/project-agent-list';
import type { ActiveAgentsState } from '@/hooks/use-active-agents';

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

describe('ProjectAgentList', () => {
  it('shows nothing to open while no agent is active', () => {
    render(<ProjectAgentList projectId="p1" state={state([])} />);
    expect(screen.queryByRole('button', { name: /agents? active/ })).toBeNull();
  });

  it('counts the active agents and opens a list naming each agent, its member and what it is doing', async () => {
    render(
      <ProjectAgentList
        projectId="p1"
        state={state([
          agent(),
          agent({ grantId: 'g2', agentName: 'Spellbot', userName: 'Ana', activity: 'WAITING_APPROVAL', files: [] }),
          agent({ grantId: 'g3', agentName: 'Listener', userName: 'Rui', files: [], activeUntil: null, lastActivityAt: null }),
          agent({ grantId: 'g4', agentName: 'Lister', userName: 'Zoe', files: [] }),
        ])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /4 agents active/ }));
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
    render(<ProjectAgentList projectId="p1" state={state([agent()])} />);
    expect(screen.getByRole('button', { name: /1 agent active/ })).toBeInTheDocument();
  });

  it('offers only the actions the server allows the viewer on each agent', async () => {
    render(
      <ProjectAgentList
        projectId="p1"
        state={state([
          agent({ own: true, allowedActions: ['pause', 'disconnect', 'activity'] }),
          agent({ grantId: 'g2', agentName: 'Spellbot', userName: 'Ana', allowedActions: [] }),
        ])}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /2 agents active/ }));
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
    render(<ProjectAgentList projectId="p1" state={current} />);
    fireEvent.click(screen.getByRole('button', { name: /2 agents active/ }));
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
    render(<ProjectAgentList projectId="p1" state={state([agent({ allowedActions: ['disconnect'] })])} />);
    fireEvent.click(screen.getByRole('button', { name: /1 agent active/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Disconnect/ }));
    expect(await screen.findByText(/Writer for Eddie loses access to this project at once/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows why an action failed when the server refuses it', async () => {
    serve({ ok: false, status: 403, json: async () => ({ error: { code: 'FORBIDDEN', message: 'Permission denied' } }) });
    const current = state([agent({ allowedActions: ['disconnect'] })]);
    render(<ProjectAgentList projectId="p1" state={current} />);
    fireEvent.click(screen.getByRole('button', { name: /1 agent active/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Disconnect/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText(/could not disconnect Writer/i)).toBeInTheDocument();
    expect(current.reload).toHaveBeenCalled();
  });

  it('shows why an action failed when the network is down', async () => {
    serve(new Error('offline'));
    render(<ProjectAgentList projectId="p1" state={state([agent({ own: true, allowedActions: ['pause'] })])} />);
    fireEvent.click(screen.getByRole('button', { name: /1 agent active/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Pause/ }));
    expect(await within(screen.getByRole('dialog')).findByText(/could not pause Writer/i)).toBeInTheDocument();
  });

  it('says the active agents are unknown when they could not be read', () => {
    render(<ProjectAgentList projectId="p1" state={state([], { status: 'error' })} />);
    expect(screen.getByText('Active agents unknown')).toBeInTheDocument();
  });

  it('announces agents connecting and disconnecting politely, without moving focus', () => {
    const { rerender } = render(<ProjectAgentList projectId="p1" state={state([])} />);
    const status = screen.getByTestId('agent-announcements');
    expect(status).toHaveAttribute('aria-live', 'polite');
    const before = document.activeElement;
    rerender(<ProjectAgentList projectId="p1" state={state([agent()])} />);
    expect(status).toHaveTextContent('AI agent Writer for Eddie connected');
    rerender(<ProjectAgentList projectId="p1" state={state([])} />);
    expect(status).toHaveTextContent('AI agent Writer for Eddie disconnected');
    expect(document.activeElement).toBe(before);
  });

  it('announces no departure when the list could not be read, and none for those still there after it could', () => {
    const { rerender } = render(<ProjectAgentList projectId="p1" state={state([agent()])} />);
    rerender(<ProjectAgentList projectId="p1" state={state([], { status: 'error' })} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
    rerender(<ProjectAgentList projectId="p1" state={state([agent()])} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
  });

  it('announces nothing for the agents already active when the page opens', () => {
    const { rerender } = render(<ProjectAgentList projectId="p1" state={state([], { status: 'loading' })} />);
    rerender(<ProjectAgentList projectId="p1" state={state([agent()])} />);
    expect(screen.getByTestId('agent-announcements')).toHaveTextContent('');
  });
});
