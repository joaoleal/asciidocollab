import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { pickOption } from '../../helpers/select';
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
  clientId: 'https://writer.example.com/client.json',
  name: 'Writer',
  state: 'APPROVED',
  createdVia: 'PRECONFIGURED',
  identity: 'verified',
  idPageHost: 'writer.example.com',
  redirectUris: ['http://localhost/callback'],
  reviewedAt: null,
  changedSinceReview: false,
  requestedBy: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-02T00:00:00.000Z',
  grantCount: 3,
};
const CHECKER = {
  ...WRITER,
  id: 'c2',
  clientId: 'ac_checker',
  name: 'Checker',
  state: 'PENDING',
  createdVia: 'ADMIN',
  identity: 'claimed',
  idPageHost: null,
  grantCount: 0,
};
const REQUESTED = {
  ...WRITER,
  id: 'c3',
  clientId: 'https://tool.example.org/id.json',
  name: 'tool.example.org',
  state: 'PENDING',
  createdVia: 'METADATA_DOCUMENT',
  idPageHost: 'tool.example.org',
  redirectUris: [],
  requestedBy: { id: 'u1', displayName: 'Ada' },
  grantCount: 0,
};
const REVIEWED = {
  ...REQUESTED,
  name: 'Tool',
  redirectUris: ['https://tool.example.org/callback'],
  reviewedAt: '2027-01-03T00:00:00.000Z',
  updatedAt: '2027-01-03T00:00:00.000Z',
};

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
 * One last page of the programs.
 *
 * @param data - The programs on it.
 * @param total - How many match in all.
 * @returns The page as the server answers it.
 */
function page(data: unknown[], total = data.length) {
  return { data, total, nextCursor: null };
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
    'GET /admin/agents/clients': async (url) => {
      if (url.searchParams.get('state') === 'PENDING') return json(page([REQUESTED], 2));
      return json(page([REQUESTED, CHECKER, WRITER]));
    },
    'POST /admin/agents/clients/c1/suspend': async () => json({ client: { ...WRITER, state: 'SUSPENDED' } }),
    'POST /admin/agents/clients/c2/approve': async () => json({ client: { ...CHECKER, state: 'APPROVED' } }),
    'POST /admin/agents/clients/c3/review': async () => json({ client: REVIEWED }),
    'POST /admin/agents/clients/c3/approve': async () => json({ client: { ...REVIEWED, state: 'APPROVED' } }),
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
    const fold = screen.getByRole('button', { name: /^Limits and defaults/ });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByLabelText('Default edits per agent and day')).not.toBeVisible();
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Default edits per agent and day')).toBeVisible();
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
    expect(await screen.findByText('Could not load the programs: offline')).toBeInTheDocument();
    expect(screen.queryByText('Loading the programs…')).not.toBeInTheDocument();
  });

  it('shows a refused save', async () => {
    serve({ 'PATCH /admin/agents/settings': async () => json({ error: { code: 'VALIDATION_ERROR', message: 'Out of range' } }, 400) });
    render(<InstanceAgentsAdmin />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Let agents register themselves/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save the agent settings' }));
    expect(await screen.findByText('Could not save the agent settings: Out of range')).toBeInTheDocument();
  });

  it('lists what waits for approval first, with a count, then the rest', async () => {
    serve();
    render(<InstanceAgentsAdmin />);
    const waiting = await screen.findByRole('list', { name: 'Waiting for approval' });
    expect(within(waiting).getAllByRole('listitem').map((row) => row.getAttribute('aria-label')).filter((label) => label !== null)).toEqual([
      'tool.example.org',
      'Checker',
    ]);
    expect(within(screen.getByRole('list', { name: 'Approved and suspended' })).getByRole('listitem', { name: 'Writer' })).toBeInTheDocument();
    expect(await screen.findByText('2 waiting for approval')).toBeInTheDocument();
  });

  it('shows who each program is, where it returns to and who asked for it', async () => {
    serve();
    render(<InstanceAgentsAdmin />);
    const writer = within(await screen.findByRole('listitem', { name: 'Writer' }));
    expect(writer.getByText('Preconfigured')).toBeInTheDocument();
    expect(writer.getByText('Verified by its ID page on writer.example.com.')).toBeInTheDocument();
    expect(writer.getByText('3 connections')).toBeInTheDocument();
    expect(writer.queryByText('http://localhost/callback')).not.toBeInTheDocument();
    fireEvent.click(writer.getByRole('button', { name: 'Details' }));
    expect(writer.getByText('http://localhost/callback')).toBeInTheDocument();
    expect(writer.getByText(WRITER.clientId)).toBeInTheDocument();
    const checker = within(screen.getByRole('listitem', { name: 'Checker' }));
    expect(checker.getByText(/^Name not verified/)).toBeInTheDocument();
    expect(checker.getByText('http://localhost/callback')).toBeInTheDocument();
    const requested = within(screen.getByRole('listitem', { name: 'tool.example.org' }));
    expect(requested.getByText(/ID page on tool.example.org has not been read yet/)).toBeInTheDocument();
    expect(requested.getByText('Ada')).toBeInTheDocument();
  });

  it('approves a requested program only after a review, with the version the review showed', async () => {
    const fetchMock = serve();
    render(<InstanceAgentsAdmin />);
    const requested = await screen.findByRole('listitem', { name: 'tool.example.org' });
    fireEvent.click(within(requested).getByRole('button', { name: 'Approve' }));
    expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c3/approve')).toEqual([]);
    fireEvent.click(within(requested).getByRole('button', { name: 'Review' }));
    const reviewed = await screen.findByRole('listitem', { name: 'Tool' });
    expect(within(reviewed).getByText('https://tool.example.org/callback')).toBeInTheDocument();
    fireEvent.click(within(reviewed).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c3/approve')).toEqual([{ updatedAt: REVIEWED.updatedAt }]));
    expect(await within(screen.getByRole('list', { name: 'Approved and suspended' })).findByRole('listitem', { name: 'Tool' })).toBeInTheDocument();
  });

  it.each([
    ['a page that cannot be used', async () => json({ error: { code: 'client_page_refused', message: 'The page did not answer in time.' } }, 422), 'Could not review it: The page did not answer in time.'],
    ['a network failure', async () => { throw new Error('offline'); }, 'Could not review it: offline'],
  ])('shows why a review failed and keeps Approve off: %s', async (_case, answer, message) => {
    const fetchMock = serve({ 'POST /admin/agents/clients/c3/review': answer });
    render(<InstanceAgentsAdmin />);
    const requested = await screen.findByRole('listitem', { name: 'tool.example.org' });
    fireEvent.click(within(requested).getByRole('button', { name: 'Review' }));
    expect(await within(requested).findByRole('alert')).toHaveTextContent(message);
    fireEvent.click(within(requested).getByRole('button', { name: 'Approve' }));
    expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c3/approve')).toEqual([]);
  });

  it('says so when a program changed since its review, and lets it be reviewed again', async () => {
    const changed = { ...WRITER, changedSinceReview: true, reviewedAt: '2027-01-02T00:00:00.000Z' };
    serve({
      'GET /admin/agents/clients': async () => json(page([changed])),
      'POST /admin/agents/clients/c1/review': async () => json({ client: { ...changed, changedSinceReview: false } }),
    });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    expect(within(writer).getByText(/Changed since its last review/)).toBeInTheDocument();
    expect(within(writer).getByText('http://localhost/callback')).toBeInTheDocument();
    fireEvent.click(within(writer).getByRole('button', { name: 'Review again' }));
    await waitFor(() => expect(within(writer).queryByText(/Changed since its last review/)).not.toBeInTheDocument());
    expect(within(writer).getByText('http://localhost/callback')).toBeInTheDocument();
  });

  it('shows removed programs in their own group when asked for, and offers nothing on them', async () => {
    const removed = { ...REQUESTED, id: 'c9', name: 'Old tool', state: 'REMOVED', changedSinceReview: true };
    const fetchMock = serve({
      'GET /admin/agents/clients': async (url) => json(page(url.searchParams.get('state') === 'REMOVED' ? [removed] : [WRITER])),
    });
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByRole('listitem', { name: 'Writer' })).toBeInTheDocument();
    pickOption(screen.getByRole('combobox', { name: 'State' }), 'Removed');
    const row = within(await within(await screen.findByRole('list', { name: 'Removed' })).findByRole('listitem', { name: 'Old tool' }));
    expect(row.queryByRole('button')).not.toBeInTheDocument();
    expect(row.queryByText(/Review it|Changed since/)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]: [string]) => input.includes('state=REMOVED'))).toBe(true);
    expect(screen.queryByRole('listitem', { name: 'Writer' })).not.toBeInTheDocument();
  });

  it('says what the ID of a second way in is for', async () => {
    const fixed = { ...CHECKER, state: 'APPROVED', createdVia: 'PRECONFIGURED', clientId: 'asciidocollab-copilot-cli', name: 'Copilot' };
    serve({ 'GET /admin/agents/clients': async () => json(page([fixed])) });
    render(<InstanceAgentsAdmin />);
    const row = await screen.findByRole('listitem', { name: 'Copilot' });
    expect(within(row).getByText(/ID people put in the program's settings when its own way to sign in does not work/)).toBeInTheDocument();
  });

  it('shows the server’s refusal to reinstate a program that changed since it was listed', async () => {
    serve({
      'GET /admin/agents/clients': async () => json(page([{ ...WRITER, state: 'SUSPENDED' }])),
      'POST /admin/agents/clients/c1/reinstate': async () => json({ error: { code: 'CLIENT_CHANGED', message: 'The program changed' } }, 409),
    });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Reinstate' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent('Could not reinstate it; reload the list and check it again: The program changed');
  });

  it('suspends an approved program and reinstates it, with the version shown', async () => {
    const fetchMock = serve({ 'POST /admin/agents/clients/c1/reinstate': async () => json({ client: WRITER }) });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Suspend' }));
    expect(await within(writer).findByText('Suspended')).toBeInTheDocument();
    fireEvent.click(within(writer).getByRole('button', { name: 'Reinstate' }));
    expect(await within(writer).findByText('Approved')).toBeInTheDocument();
    expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c1/reinstate')).toEqual([{ updatedAt: WRITER.updatedAt }]);
  });

  it('shows the server’s refusal to approve a program that changed since it was listed', async () => {
    serve({ 'POST /admin/agents/clients/c2/approve': async () => json({ error: { code: 'CLIENT_CHANGED', message: 'The program changed' } }, 409) });
    render(<InstanceAgentsAdmin />);
    const checker = await screen.findByRole('listitem', { name: 'Checker' });
    fireEvent.click(within(checker).getByRole('button', { name: 'Approve' }));
    expect(await within(checker).findByRole('alert')).toHaveTextContent('Could not approve it; reload the list and check it again: The program changed');
  });

  it('leaves the count out when it cannot be read', async () => {
    serve({
      'GET /admin/agents/clients': async (url) => (url.searchParams.get('state') === 'PENDING' ? json({}, 500) : json(page([CHECKER]))),
    });
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByRole('listitem', { name: 'Checker' })).toBeInTheDocument();
    expect(screen.queryByText(/\d+ waiting for approval/)).not.toBeInTheDocument();
  });

  it('adds a program by hand and shows its client ID and secret once', async () => {
    const fetchMock = serve({
      'POST /admin/agents/clients': async () => json({ client: { ...CHECKER, name: 'House writer', clientId: 'ac_new' }, clientSecret: 's3cret' }, 201),
    });
    render(<InstanceAgentsAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: /Add a program/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients')).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: ' House writer ' } });
    fireEvent.change(within(dialog).getByLabelText(/Return addresses/), { target: { value: 'https://a.example/cb\n\n http://localhost/cb ' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /can keep a secret/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('s3cret')).toBeInTheDocument();
    expect(screen.getByText('ac_new')).toBeInTheDocument();
    expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients')).toEqual([
      { name: 'House writer', redirectUris: ['https://a.example/cb', 'http://localhost/cb'], confidential: true },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('s3cret')).not.toBeInTheDocument());
  });

  it.each([
    ['refused', async () => json({ error: { code: 'INVALID_CLIENT_METADATA', message: 'Not a usable address' } }, 400), 'Could not add it: Not a usable address'],
    ['cut off by the network', async () => { throw new Error('offline'); }, 'Could not add it: offline'],
  ])('keeps what was typed when adding is %s', async (_case, answer, message) => {
    serve({ 'POST /admin/agents/clients': answer });
    render(<InstanceAgentsAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: /Add a program/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'House writer' } });
    fireEvent.change(within(dialog).getByLabelText(/Return addresses/), { target: { value: 'ftp://a.example' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    expect(within(dialog).getByLabelText('Name')).toHaveValue('House writer');
  });

  it('removes an agent after confirming, sending the grant count and version shown, and reads the list again', async () => {
    let removed = false;
    const fetchMock = serve({
      'GET /admin/agents/clients': async () => json(page(removed ? [CHECKER] : [CHECKER, WRITER])),
      'POST /admin/agents/clients/c1/remove': async () => {
        removed = true;
        return json({ client: { ...WRITER, state: 'REMOVED' } });
      },
    });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: /Remove/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/ends its 3 connections, as listed/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(bodiesTo(fetchMock, 'POST', '/admin/agents/clients/c1/remove')).toEqual([{ updatedAt: WRITER.updatedAt, grantCount: 3 }]),
    );
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Writer' })).not.toBeInTheDocument());
    expect(await screen.findByRole('listitem', { name: 'Checker' })).toBeInTheDocument();
  });

  it('shows the server’s refusal when the agent changed since it was listed', async () => {
    serve({
      'POST /admin/agents/clients/c1/remove': async () =>
        json({ error: { code: 'CLIENT_CHANGED', message: 'The program changed since it was listed' } }, 409),
    });
    render(<InstanceAgentsAdmin />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: /Remove/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(/Could not remove it; reload the list and check it again: The program changed/)).toBeInTheDocument();
  });

  it('shows the agents of the search in the field when an earlier search answers last', async () => {
    const early = Promise.withResolvers<Partial<Response>>();
    const answers: Record<string, () => Promise<Partial<Response>>> = {
      w: () => early.promise,
      wr: async () => json(page([])),
    };
    const fetchMock = serve({
      'GET /admin/agents/clients': async (url) => answers[url.searchParams.get('q') ?? '']?.() ?? json(page([WRITER])),
    });
    render(<InstanceAgentsAdmin />);
    const search = await screen.findByLabelText('Search programs');
    fireEvent.change(search, { target: { value: 'w' } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]: [string]) => input.includes('q=w'))).toBe(true));
    fireEvent.change(search, { target: { value: 'wr' } });
    expect(await screen.findByText('No program matches.')).toBeInTheDocument();
    await act(async () => early.resolve(json({ items: [WRITER], nextCursor: 'c1' })));
    expect(screen.getByText('No program matches.')).toBeInTheDocument();
  });

  it('shows a list error from the server, not a stuck loading line', async () => {
    serve({ 'GET /admin/agents/clients': async () => json({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500) });
    render(<InstanceAgentsAdmin />);
    expect(await screen.findByText('Could not load the programs: boom')).toBeInTheDocument();
    expect(screen.queryByText('Loading the programs…')).not.toBeInTheDocument();
  });
});
