import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InstanceAgentsAdmin } from '@/components/agents/instance-agents-admin';

const DEFAULTS = {
  readMaxBytes: 1_048_576,
  batchMaxChanges: 50,
  batchMaxBytes: 1_048_576,
  searchMaxResults: 100,
  editsPerDay: 200,
  openSuggestionsPerProject: 100,
  suggestionsPerProposal: 50,
  maxGrantLifetimeDays: 90,
  idleRevokeDays: 30,
  deletionThresholdPercent: 30,
  deletionThresholdChars: 4000,
};
const SETTINGS = { mode: 'off', clientSelfRegistration: false, defaults: DEFAULTS };
const WRITER = {
  id: 'c1',
  clientId: 'writer-agent',
  name: 'Writer',
  state: 'APPROVED',
  redirectUris: [],
  grantTypes: ['urn:ietf:params:oauth:grant-type:device_code'],
  confidential: false,
  createdVia: 'ADMIN',
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-02T00:00:00.000Z',
  grantCount: 3,
};
const PENDING = { ...WRITER, id: 'c2', clientId: 'checker', name: 'Checker', state: 'PENDING', grantCount: 0 };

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
    'GET /admin/agents/settings': async () => json(SETTINGS),
    'PATCH /admin/agents/settings': async (_url, init) => json({ ...SETTINGS, ...JSON.parse(String(init?.body)) }),
    'GET /admin/agents/clients': async () => json({ items: [WRITER, PENDING], nextCursor: null }),
    'POST /admin/agents/clients/c1/suspend': async () => json({ client: { ...WRITER, state: 'SUSPENDED' } }),
    'POST /admin/agents/clients/c2/approve': async () => json({ client: { ...PENDING, state: 'APPROVED' } }),
    'POST /admin/agents/clients/c1/remove': async () => json({ client: WRITER }),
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
 * The bodies sent with a method to a path, in order.
 *
 * @param fetchMock - The fetch mock.
 * @param method - The HTTP method.
 * @param path - The path compared.
 * @returns Each matching call's parsed body.
 */
function bodiesTo(fetchMock: jest.Mock, method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]: [string, RequestInit | undefined]) => (init?.method ?? 'GET') === method && new URL(input, 'http://localhost').pathname === path)
    .map(([, init]: [string, RequestInit | undefined]) => (init?.body === undefined ? undefined : JSON.parse(String(init.body))));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('InstanceAgentsAdmin', () => {
  it('shows the mode with what it means, the switch and every limit', async () => {
    serve();
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByText(/Every agent is refused/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Let agents register themselves/ })).not.toBeChecked();
    expect(screen.getByLabelText('Default edits per agent and day')).toHaveValue('200');
    expect(screen.getByLabelText('Longest grant a person may give (days)')).toHaveValue('90');
  });

  it('saves only what changed', async () => {
    const fetchMock = serve();
    render(<InstanceAgentsAdmin />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Let agents register themselves/ }));
    fireEvent.change(screen.getByLabelText('Default edits per agent and day'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent settings' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(bodiesTo(fetchMock, 'PATCH', '/admin/agents/settings')).toEqual([{ clientSelfRegistration: true, defaults: { editsPerDay: 50 } }]);
  });

  it('holds the save back, saying which limit, while a limit is not a whole number', async () => {
    const fetchMock = serve();
    render(<InstanceAgentsAdmin />);
    fireEvent.change(await screen.findByLabelText('Default edits per agent and day'), { target: { value: '5.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent settings' }));
    expect(bodiesTo(fetchMock, 'PATCH', '/admin/agents/settings')).toEqual([]);
  });

  it('shows an error, not a stuck loading line, when the settings cannot be read', async () => {
    serve({ 'GET /admin/agents/settings': async () => json({ error: { code: 'FORBIDDEN', message: 'Administrator access required' } }, 403) });
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByText('Could not load the agent settings: Administrator access required')).toBeInTheDocument();
    expect(screen.queryByText('Loading the agent settings…')).not.toBeInTheDocument();
  });

  it('shows errors when the network fails', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByText('Could not load the agent settings: offline')).toBeInTheDocument();
    expect(await screen.findByText('Could not load the agents: offline')).toBeInTheDocument();
    expect(screen.queryByText('Loading the agents…')).not.toBeInTheDocument();
  });

  it('shows a refused save', async () => {
    serve({ 'PATCH /admin/agents/settings': async () => json({ error: { code: 'VALIDATION_ERROR', message: 'Out of range' } }, 400) });
    render(<InstanceAgentsAdmin />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Let agents register themselves/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent settings' }));
    expect(await screen.findByText('Could not save the agent settings: Out of range')).toBeInTheDocument();
  });

  it('lists the agents with approve or suspend by state', async () => {
    serve();
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    expect(within(writer).getByText('3 grants')).toBeInTheDocument();
    fireEvent.click(within(writer).getByRole('button', { name: 'Suspend' }));
    expect(await within(writer).findByText('Suspended')).toBeInTheDocument();
    const checker = screen.getByRole('listitem', { name: 'Checker' });
    fireEvent.click(within(checker).getByRole('button', { name: 'Approve' }));
    expect(await within(checker).findByText('Approved')).toBeInTheDocument();
  });

  it('removes an agent after confirming, sending the grant count and version shown', async () => {
    const fetchMock = serve();
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: /Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/revokes its 3 grants, as listed/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c1/remove')).toEqual([{ updatedAt: WRITER.updatedAt, grantCount: 3 }]),
    );
  });

  it('shows the server’s refusal when the agent changed since it was listed', async () => {
    serve({
      'POST /admin/agents/clients/c1/remove': async () =>
        json({ error: { code: 'CLIENT_CHANGED', message: 'The agent changed since it was listed' } }, 409),
    });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: /Remove/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/Could not remove it; reload the list and check it again: The agent changed/)).toBeInTheDocument();
  });

  it('shows the agents of the search in the field when an earlier search answers last', async () => {
    const early = Promise.withResolvers<Partial<Response>>();
    const answers: Record<string, () => Promise<Partial<Response>>> = {
      w: () => early.promise,
      wr: async () => json({ items: [], nextCursor: null }),
    };
    const fetchMock = serve({
      'GET /admin/agents/clients': async (url) => answers[url.searchParams.get('q') ?? '']?.() ?? json({ items: [WRITER], nextCursor: null }),
    });
    render(<InstanceAgentsAdmin />);
    const search = await screen.findByLabelText('Search agents');
    fireEvent.change(search, { target: { value: 'w' } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]: [string]) => input.includes('q=w'))).toBe(true));
    fireEvent.change(search, { target: { value: 'wr' } });
    expect(await screen.findByText('No agent matches.')).toBeInTheDocument();
    await act(async () => early.resolve(json({ items: [WRITER], nextCursor: 'c1' })));
    expect(screen.getByText('No agent matches.')).toBeInTheDocument();
  });

  it('shows a list error from the server, not a stuck loading line', async () => {
    serve({ 'GET /admin/agents/clients': async () => json({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500) });
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByText('Could not load the agents: boom')).toBeInTheDocument();
    expect(screen.queryByText('Loading the agents…')).not.toBeInTheDocument();
  });
});
