import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentPolicySection, NO_UNDO_STATEMENT } from '@/components/agents/agent-policy-section';
import { pickOption } from '../../helpers/select';

const POLICY = {
  mode: 'ALLOWED',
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

const MINE = {
  id: 'g1',
  agentName: 'Writer',
  agentClientId: 'c1',
  userName: 'Olga',
  own: true,
  state: 'ACTIVE',
  pauseReason: null,
  scopes: ['files:read'],
  pathPatterns: [],
  expiresAt: '2027-03-01T00:00:00.000Z',
  lastUsedAt: '2027-01-02T10:00:00.000Z',
  allowedActions: ['disconnect'],
};
const THEIRS = { ...MINE, id: 'g2', agentName: 'Checker', agentClientId: 'c2', userName: 'Eddie', own: false, allowedActions: [] };

type Route = (url: URL, init?: RequestInit) => Promise<Partial<Response>>;

/**
 * Answers a JSON body with a status.
 *
 * @param body - The JSON body.
 * @param status - The HTTP status.
 * @returns The fake response.
 */
function json(body: unknown, status = 200): Partial<Response> {
  return { ok: status < 400, status, json: async () => body };
}

/**
 * Routes fetch calls by method and path.
 *
 * @param overrides - Replacement answers keyed `METHOD path`.
 * @returns The fetch mock.
 */
function serve(overrides: Record<string, Route> = {}): jest.Mock {
  const defaults: Record<string, Route> = {
    'GET /projects/p1/agent-policy': async () => json(POLICY),
    'GET /projects/p1/agent-policy/clients': async () => json({ clients: [{ id: 'c3', name: 'Newcomer' }, { id: 'c1', name: 'Writer' }] }),
    'PUT /projects/p1/agent-policy': async (_url, init) => json({ ...POLICY, ...JSON.parse(String(init?.body)), updatedAt: '2027-01-03T00:00:00.000Z' }),
    'GET /projects/p1/agents': async () => json({ data: [MINE, THEIRS], total: 2, nextCursor: null }),
    'DELETE /projects/p1/agents/g1': async () => json({ ok: true }),
  };
  const routes = { ...defaults, ...overrides };
  const fetchMock = jest.fn();
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    const route = routes[`${init?.method ?? 'GET'} ${url.pathname}`];
    if (route === undefined) throw new Error(`unexpected ${init?.method ?? 'GET'} ${url.pathname}`);
    return route(url, init);
  });
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/**
 * The calls made with a method to a path, in order.
 *
 * @param fetchMock - The fetch mock.
 * @param method - The HTTP method.
 * @param path - The path compared.
 * @returns Each matching call's init.
 */
function callsTo(fetchMock: jest.Mock, method: string, path: string): Array<RequestInit | undefined> {
  return fetchMock.mock.calls
    .filter(([input, init]: [string, RequestInit | undefined]) => (init?.method ?? 'GET') === method && new URL(input, 'http://localhost').pathname === path)
    .map(([, init]: [string, RequestInit | undefined]) => init);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('AgentPolicySection', () => {
  it('explains the mode and the default, and offers the switches of an allowing policy', async () => {
    serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    expect(await screen.findByText(/Agents may act within the choices below/)).toBeInTheDocument();
    expect(screen.getByText(/Off is the default/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Create files/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Commit to git/ })).not.toBeChecked();
    expect(screen.getByRole('spinbutton', { name: 'Share of a file' })).toHaveAttribute('aria-valuenow', '30');
  });

  it('keeps the choices applied without review unavailable, with the reason, while no git repository is connected', async () => {
    serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    const direct = await screen.findByRole('checkbox', { name: /Edit text directly/ });
    expect(screen.getByText((content) => content.includes(NO_UNDO_STATEMENT))).toBeInTheDocument();
    expect(direct).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByText('Unavailable: Connect a git repository first.').length).toBeGreaterThan(0);
    fireEvent.click(direct);
    expect(direct).not.toBeChecked();
  });

  it('offers direct edits once a git repository is connected', async () => {
    serve({ 'GET /projects/p1/agent-policy': async () => json({ ...POLICY, gitConnected: true }) });
    render(<AgentPolicySection projectId="p1" canEdit />);
    const direct = await screen.findByRole('checkbox', { name: /Edit text directly/ });
    expect(direct).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(direct);
    expect(direct).toBeChecked();
  });

  it('saves only what the owner changed', async () => {
    const fetchMock = serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Commit to git/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent policy' }));
    expect(await screen.findByText('Saved. Members were told.')).toBeInTheDocument();
    const [put] = callsTo(fetchMock, 'PUT', '/projects/p1/agent-policy');
    expect(JSON.parse(String(put?.body))).toEqual({ allowGitCommits: true });
  });

  it('offers every approved agent to choose from, connected or not', async () => {
    const fetchMock = serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    pickOption(await screen.findByRole('combobox', { name: 'Which agents may connect' }), 'Only the agents chosen here');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Newcomer' }));
    expect(screen.queryByRole('checkbox', { name: 'Checker' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent policy' }));
    await screen.findByText('Saved. Members were told.');
    const [put] = callsTo(fetchMock, 'PUT', '/projects/p1/agent-policy');
    expect(JSON.parse(String(put?.body))).toEqual({ allowedClientIds: ['c3'] });
  });

  it.each<[string, Route]>([
    ['the server answers with an error', async () => json({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500)],
    [
      'the network fails',
      async () => {
        throw new Error('offline');
      },
    ],
  ])('says so when %s, and keeps offering the agents already allowed', async (_case, answer) => {
    serve({
      'GET /projects/p1/agent-policy': async () => json({ ...POLICY, allowedClientIds: ['c9'] }),
      'GET /projects/p1/agent-policy/clients': answer,
    });
    render(<AgentPolicySection projectId="p1" canEdit />);
    expect(await screen.findByText(/Could not load the approved agents/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Agent c9' })).toBeChecked();
  });

  it('shows a refused save, keeping the owner’s choices', async () => {
    serve({
      'PUT /projects/p1/agent-policy': async () =>
        json({ error: { code: 'git_repository_required', message: 'Connect a git repository first' } }, 409),
    });
    render(<AgentPolicySection projectId="p1" canEdit />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Commit to git/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent policy' }));
    expect(await screen.findByText('Could not save the agent policy: Connect a git repository first')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Commit to git/ })).toBeChecked();
  });

  it('shows an error, not a stuck loading line, when the policy cannot be read', async () => {
    serve({ 'GET /projects/p1/agent-policy': async () => json({ error: { code: 'FORBIDDEN', message: 'Permission denied' } }, 403) });
    render(<AgentPolicySection projectId="p1" canEdit />);
    expect(await screen.findByText('Could not load the agent policy: Permission denied')).toBeInTheDocument();
    expect(screen.queryByText('Loading the agent policy…')).not.toBeInTheDocument();
  });

  it('shows an error when the network fails', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('offline'));
    globalThis.fetch = fetchMock;
    render(<AgentPolicySection projectId="p1" canEdit />);
    expect(await screen.findByText('Could not load the agent policy: offline')).toBeInTheDocument();
    expect(await screen.findByText('Could not load the connected agents: offline')).toBeInTheDocument();
    expect(screen.queryByText('Loading the connected agents…')).not.toBeInTheDocument();
  });

  it('lists the connected agents and offers disconnect only where the server allows it', async () => {
    serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    const mine = await screen.findByRole('listitem', { name: 'Writer, connected by Olga' });
    const theirs = screen.getByRole('listitem', { name: 'Checker, connected by Eddie' });
    expect(within(mine).getByRole('button', { name: /Disconnect/ })).toBeInTheDocument();
    expect(within(theirs).queryByRole('button', { name: /Disconnect/ })).not.toBeInTheDocument();
  });

  it('disconnects after confirming, naming the agent and its member, then reloads the list', async () => {
    const fetchMock = serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    const mine = await screen.findByRole('listitem', { name: 'Writer, connected by Olga' });
    fireEvent.click(within(mine).getByRole('button', { name: /Disconnect/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Writer, connected by you, loses access to this project/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(callsTo(fetchMock, 'DELETE', '/projects/p1/agents/g1')).toHaveLength(1));
    await waitFor(() => expect(callsTo(fetchMock, 'GET', '/projects/p1/agents').length).toBeGreaterThanOrEqual(2));
  });

  it('sends the search to the server', async () => {
    const fetchMock = serve();
    render(<AgentPolicySection projectId="p1" canEdit />);
    await screen.findByRole('listitem', { name: 'Writer, connected by Olga' });
    fireEvent.change(screen.getByLabelText('Search connected agents'), { target: { value: 'chk' } });
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map(([input]: [string]) => new URL(input, 'http://localhost'));
      expect(urls.some((url) => url.pathname === '/projects/p1/agents' && url.searchParams.get('q') === 'chk')).toBe(true);
    });
  });

  it('shows the agents of the search in the field when an earlier search answers last', async () => {
    const early = Promise.withResolvers<Partial<Response>>();
    const answers: Record<string, () => Promise<Partial<Response>>> = {
      w: () => early.promise,
      wr: async () => json({ data: [], total: 0, nextCursor: null }),
    };
    const fetchMock = serve({
      'GET /projects/p1/agents': async (url) => answers[url.searchParams.get('q') ?? '']?.() ?? json({ data: [MINE], total: 1, nextCursor: null }),
    });
    render(<AgentPolicySection projectId="p1" canEdit />);
    const search = await screen.findByLabelText('Search connected agents');
    fireEvent.change(search, { target: { value: 'w' } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]: [string]) => input.includes('q=w'))).toBe(true));
    fireEvent.change(search, { target: { value: 'wr' } });
    expect(await screen.findByText('No agent matches.')).toBeInTheDocument();
    await act(async () => early.resolve(json({ data: [MINE], total: 1, nextCursor: 'c1' })));
    expect(screen.getByText('No agent matches.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more agents' })).not.toBeInTheDocument();
  });

  it('shows a list error from the server, not a stuck loading line', async () => {
    serve({ 'GET /projects/p1/agents': async () => json({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500) });
    render(<AgentPolicySection projectId="p1" canEdit />);
    expect(await screen.findByText('Could not load the connected agents: boom')).toBeInTheDocument();
    expect(screen.queryByText('Loading the connected agents…')).not.toBeInTheDocument();
  });
});
