import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConnectedAgentsSection } from '@/components/agents/connected-agents-section';
import { tooltipOf } from '../../helpers/tooltip';
import { pickOption } from '../../helpers/select';

const GRANT = {
  id: 'g1',
  agentName: 'Writer',
  state: 'ACTIVE',
  pauseReason: null,
  scopes: ['files:read', 'review:write'],
  pathPatterns: ['docs/**'],
  expiresAt: '2027-03-01T00:00:00.000Z',
  lastUsedAt: '2027-01-02T10:00:00.000Z',
  allowRequestsFromEditors: false,
  updatedAt: '2027-01-02T10:00:00.000Z',
  quotas: { editsPerDay: 2000, openSuggestionsPerProject: 500, suggestionsPerProposal: 200 },
  projectCount: 2,
  editsToday: 7,
};

const PAUSED = { ...GRANT, id: 'g2', agentName: 'Checker', state: 'PAUSED', pauseReason: 'USER' };

/** How many of the user's agents are connected, and revoked. */
const COUNTS = { connected: 2, revoked: 1 };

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
 * Routes fetch calls by exact path: the grant list, a grant's projects, its changes and revoke all.
 *
 * @param overrides - Replacement answers by path.
 * @returns The fetch mock.
 */
function serve(overrides: Record<string, Route> = {}): jest.Mock {
  const defaults: Record<string, Route> = {
    '/auth/me/agents': async () => json({ data: [GRANT, PAUSED], total: 2, nextCursor: null, counts: COUNTS }),
    '/auth/me/agents/g1/projects': async () =>
      json({ data: [{ id: 'p1', name: 'Book', removedAt: null }], total: 1, nextCursor: null }),
    '/auth/me/agents/g1/pause': async () => json({ data: { ...GRANT, state: 'PAUSED', pauseReason: 'USER' } }),
    '/auth/me/agents/g2/resume': async () => json({ data: { ...PAUSED, state: 'ACTIVE', pauseReason: null } }),
    '/auth/me/agents/g1/revoke': async () => json({ data: { ...GRANT, state: 'REVOKED' } }),
    '/auth/me/agents/revoke-all': async () => json({ data: { revoked: 2 } }),
  };
  const routes = { ...defaults, ...overrides };
  const fetchMock = jest.fn();
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    const route = routes[url.pathname];
    if (route === undefined) throw new Error(`unexpected ${url.pathname}`);
    return route(url, init);
  });
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/**
 * The URLs fetched under a path, in order.
 *
 * @param fetchMock - The fetch mock.
 * @param path - The path compared.
 * @returns Each matching call's URL.
 */
function callsTo(fetchMock: jest.Mock, path: string): URL[] {
  return fetchMock.mock.calls
    .map(([input]: [string]) => new URL(input, 'http://localhost'))
    .filter((url) => url.pathname === path);
}

/**
 * A fetch answer the test settles when it chooses, to answer requests out of order.
 *
 * @returns The pending answer and the function that settles it.
 */
function later(): { answer: Promise<Partial<Response>>; settle: (response: Partial<Response>) => void } {
  const { promise, resolve } = Promise.withResolvers<Partial<Response>>();
  return { answer: promise, settle: resolve };
}

/** Opens or closes an agent's row. */
function toggle(row: HTMLElement): void {
  const opener = within(row).getAllByRole('button').find((button) => button.hasAttribute('aria-expanded'));
  if (opener === undefined) throw new Error('The row has nothing to open it with');
  fireEvent.click(opener);
}

/** Opens an agent's row on one of its tabs. */
function openTab(row: HTMLElement, name: string | RegExp): void {
  toggle(row);
  fireEvent.click(within(row).getByRole('tab', { name }));
}

/** The value beside a fact's name in an opened row. */
function fact(row: HTMLElement, name: string): HTMLElement {
  const value = within(row).getByText(name, { selector: 'dt' }).nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`${name} has no value`);
  return value;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ConnectedAgentsSection', () => {
  it('links to the instructions for connecting an assistant', () => {
    serve();
    render(<ConnectedAgentsSection />);
    expect(screen.getByRole('link', { name: 'Connect an assistant' })).toHaveAttribute('href', '/dashboard/account/agents/connect');
  });

  it('gives each agent one row, with how far its access goes and only what is out of the ordinary', async () => {
    const day = 86_400_000;
    const soon = { ...GRANT, id: 'g3', agentName: 'Ending', expiresAt: new Date(Date.now() + 2.5 * day).toISOString() };
    const later = { ...GRANT, expiresAt: new Date(Date.now() + 90 * day).toISOString(), lastUsedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() };
    const limited = { ...PAUSED, id: 'g4', agentName: 'Busy', pauseReason: 'QUOTA' };
    const ended = { ...GRANT, id: 'g5', agentName: 'Over', expiresAt: new Date(Date.now() - day).toISOString() };
    serve({ '/auth/me/agents': async () => json({ data: [later, PAUSED, soon, limited, ended], total: 5, nextCursor: null, counts: { connected: 5, revoked: 0 } }) });
    const writer = await writerRow();
    expect(writer).toHaveTextContent(/^WriterReads and suggests · 2 projects · used 2h agoPause$/);
    const row = (name: string) => screen.getByRole('listitem', { name });
    expect(within(row('Checker')).getByText('Paused')).toBeInTheDocument();
    expect(within(row('Checker')).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(row('Ending')).getByText('Ends in 3 days')).toBeInTheDocument();
    expect(within(row('Busy')).getByText('Paused (limit reached)')).toBeInTheDocument();
    expect(within(row('Over')).getByText('Access ended')).toBeInTheDocument();
    expect(screen.getByText('5 of 5 shown')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('opens a row to what the agent may do, where and until when, one row at a time', async () => {
    serve();
    const writer = await writerRow();
    toggle(writer);
    expect(fact(writer, 'May')).toHaveTextContent('Read files, suggest changes and comment');
    expect(fact(writer, 'May not')).toHaveTextContent('See which projects it can work in, read comments and suggestions, see git history, edit files directly, create and upload files, delete and move files, commit, and ask for pushes');
    expect(fact(writer, 'Paths')).toHaveTextContent('docs/**');
    expect(fact(writer, 'Edits today')).toHaveTextContent('7 of 2000');
    const checker = screen.getByRole('listitem', { name: 'Checker' });
    toggle(checker);
    expect(within(writer).queryByRole('tab')).toBeNull();
    expect(within(checker).getByRole('tab', { name: 'Access' })).toHaveAttribute('aria-selected', 'true');
    toggle(checker);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('starts with the connected agents and keeps the revoked ones apart, with the number of each', async () => {
    const revoked = { ...GRANT, id: 'g9', agentName: 'Former', state: 'REVOKED' };
    const fetchMock = serve({
      '/auth/me/agents': async (url) =>
        json({ data: url.searchParams.get('state') === 'REVOKED' ? [revoked] : [GRANT, PAUSED], total: 2, nextCursor: null, counts: COUNTS }),
    });
    await writerRow();
    expect(callsTo(fetchMock, '/auth/me/agents')[0].searchParams.get('state')).toBe('CONNECTED');
    expect(screen.getByRole('button', { name: 'Connected (2)' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Revoked (1)' }));
    const former = await screen.findByRole('listitem', { name: 'Former' });
    expect(within(former).queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke all' })).toBeNull();
  });

  it('sends the search and filters to the server', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection />);
    await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.change(screen.getByLabelText('Search agents'), { target: { value: 'wri' } });
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents').at(-1)?.searchParams.get('q')).toBe('wri'));
  });

  it('pages the list and keeps what was shown', async () => {
    const fetchMock = serve({
      '/auth/me/agents': async (url) =>
        url.searchParams.get('cursor') === 'g1'
          ? json({ data: [PAUSED], total: 2, nextCursor: null, counts: COUNTS })
          : json({ data: [GRANT], total: 2, nextCursor: 'g1', counts: COUNTS }),
    });
    render(<ConnectedAgentsSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more agents' }));
    expect(await screen.findByRole('listitem', { name: 'Checker' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Writer' })).toBeInTheDocument();
    expect(callsTo(fetchMock, '/auth/me/agents')).toHaveLength(2);
  });

  it('shows the agents of the latest search when an earlier search answers last, and revokes only that list', async () => {
    const searchingW = later();
    const fetchMock = serve({
      '/auth/me/agents': async (url) => (url.searchParams.get('q') === 'w' ? searchingW.answer : json({ data: [GRANT, PAUSED], total: 2, nextCursor: null, counts: COUNTS })),
    });
    render(<ConnectedAgentsSection />);
    await screen.findByRole('listitem', { name: 'Checker' });
    const search = screen.getByLabelText('Search agents');
    fireEvent.change(search, { target: { value: 'w' } });
    fireEvent.change(search, { target: { value: '' } });
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents')).toHaveLength(3));
    await screen.findByRole('listitem', { name: 'Checker' });
    await act(async () => searchingW.settle(json({ data: [GRANT], total: 1, nextCursor: null, counts: COUNTS })));
    expect(screen.getByRole('listitem', { name: 'Checker' })).toBeInTheDocument();
    expect(screen.getByText('2 of 2 shown')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke all' }));
    expect(within(await screen.findByRole('dialog')).getByText(/Writer, Checker/)).toBeInTheDocument();
  });

  it('drops a further page of agents asked for under a search that has since changed', async () => {
    const more = later();
    serve({
      '/auth/me/agents': async (url) => {
        if (url.searchParams.get('cursor') === 'g1') return more.answer;
        if (url.searchParams.get('q') === 'wri') return json({ data: [GRANT], total: 1, nextCursor: null, counts: COUNTS });
        return json({ data: [GRANT], total: 2, nextCursor: 'g1', counts: COUNTS });
      },
    });
    render(<ConnectedAgentsSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more agents' }));
    fireEvent.change(screen.getByLabelText('Search agents'), { target: { value: 'wri' } });
    expect(await screen.findByText('1 of 1 shown')).toBeInTheDocument();
    await act(async () => more.settle(json({ data: [PAUSED], total: 2, nextCursor: null, counts: COUNTS })));
    expect(screen.queryByRole('listitem', { name: 'Checker' })).not.toBeInTheDocument();
    expect(screen.getByText('1 of 1 shown')).toBeInTheDocument();
  });

  it('shows the projects of a grant’s latest search, dropping a late answer and a stale further page', async () => {
    const searchingB = later();
    const more = later();
    serve({
      '/auth/me/agents/g1/projects': async (url) => {
        if (url.searchParams.get('cursor') === 'p1') return more.answer;
        if (url.searchParams.get('q') === 'b') return searchingB.answer;
        if (url.searchParams.get('q') === 'bo') return json({ data: [{ id: 'p1', name: 'Book', removedAt: null }], total: 1, nextCursor: null });
        return json({ data: [{ id: 'p1', name: 'Book', removedAt: null }], total: 2, nextCursor: 'p1' });
      },
    });
    const writer = await writerRow();
    openTab(writer, /^Projects/);
    fireEvent.click(await within(writer).findByRole('button', { name: 'Show more of its projects' }));
    const search = within(writer).getByLabelText('Search its projects');
    fireEvent.change(search, { target: { value: 'b' } });
    fireEvent.change(search, { target: { value: 'bo' } });
    expect(await within(writer).findByText('1 project found')).toBeInTheDocument();
    await act(async () => more.settle(json({ data: [{ id: 'p2', name: 'Articles', removedAt: null }], total: 2, nextCursor: null })));
    await act(async () => searchingB.settle(json({ data: [{ id: 'p3', name: 'Bible', removedAt: null }], total: 9, nextCursor: null })));
    expect(within(writer).getByText('Book')).toBeInTheDocument();
    expect(within(writer).queryByText('Articles')).not.toBeInTheDocument();
    expect(within(writer).queryByText('Bible')).not.toBeInTheDocument();
    expect(within(writer).getByText('1 project found')).toBeInTheDocument();
  });

  it('pauses, resumes and revokes after confirming', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Pause' }));
    expect(await within(writer).findByText('Paused')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Checker' })).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents/g2/resume')).toHaveLength(1));
    toggle(writer);
    fireEvent.click(within(writer).getByRole('button', { name: 'Revoke' }));
    const listed = callsTo(fetchMock, '/auth/me/agents').length;
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    const notice = await screen.findByText(/^Writer no longer has access/);
    await waitFor(() => expect(notice).toHaveFocus());
    expect(callsTo(fetchMock, '/auth/me/agents/g1/revoke')).toHaveLength(1);
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents')).toHaveLength(listed + 1));
  });

  it('shows a refused change on the grant', async () => {
    serve({ '/auth/me/agents/g1/pause': async () => json({ error: 'Not found' }, 404) });
    render(<ConnectedAgentsSection />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Pause' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not pause this agent/);
  });

  it('keeps revoke all disabled while filtered or while more pages remain', async () => {
    serve({
      '/auth/me/agents': async (url) =>
        url.searchParams.get('cursor') === 'g1'
          ? json({ data: [PAUSED], total: 2, nextCursor: null, counts: COUNTS })
          : json({ data: [GRANT], total: 2, nextCursor: 'g1', counts: COUNTS }),
    });
    render(<ConnectedAgentsSection />);
    await screen.findByRole('listitem', { name: 'Writer' });
    expect(screen.getByRole('button', { name: 'Revoke all' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Show more agents' }));
    await screen.findByRole('listitem', { name: 'Checker' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revoke all' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.change(screen.getByLabelText('Search agents'), { target: { value: 'wri' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revoke all' })).toHaveAttribute('aria-disabled', 'true'));
  });

  it('revokes all by sending exactly the grants shown', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection />);
    await screen.findByRole('listitem', { name: 'Checker' });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke all' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Writer, Checker/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke all' }));
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents/revoke-all')).toHaveLength(1));
    const [, init] = fetchMock.mock.calls.find(([input]: [string]) => input.endsWith('/revoke-all'));
    expect(JSON.parse(String(init.body))).toEqual({
      grants: [
        { id: 'g1', updatedAt: GRANT.updatedAt },
        { id: 'g2', updatedAt: PAUSED.updatedAt },
      ],
    });
  });

  it('says so when the server refuses revoke all because the list changed', async () => {
    serve({ '/auth/me/agents/revoke-all': async () => json({ error: 'The list changed', code: 'AGENT_GRANTS_CHANGED' }, 409) });
    render(<ConnectedAgentsSection />);
    await screen.findByRole('listitem', { name: 'Checker' });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke all' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke all' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Could not revoke them/);
  });

  it('shows an error, not a stuck loading line, when the list answers an HTTP error', async () => {
    serve({ '/auth/me/agents': async () => json({ error: 'Server error' }, 500) });
    render(<ConnectedAgentsSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load your connected agents/);
    expect(screen.queryByText(/Loading your connected agents/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke all' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows an error, not a stuck loading line, when the network fails', async () => {
    serve({
      '/auth/me/agents': async () => {
        throw new Error('offline');
      },
    });
    render(<ConnectedAgentsSection />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.queryByText(/Loading your connected agents/)).not.toBeInTheDocument();
  });

  it('lists a grant’s projects with search and coverage filter, and reports their failures', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    openTab(writer, /^Projects/);
    expect(await within(writer).findByText('Book')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/auth/me/agents/g1/projects')[0].searchParams.get('coverage')).toBe('all');
    fireEvent.change(within(writer).getByLabelText('Search its projects'), { target: { value: 'bo' } });
    await waitFor(() =>
      expect(callsTo(fetchMock, '/auth/me/agents/g1/projects').at(-1)?.searchParams.get('q')).toBe('bo'),
    );
  });

  it('shows a project list HTTP error and a network failure without a stuck loading line', async () => {
    serve({ '/auth/me/agents/g1/projects': async () => json({ error: 'Not found' }, 404) });
    const { unmount } = render(<ConnectedAgentsSection />);
    let writer = await screen.findByRole('listitem', { name: 'Writer' });
    openTab(writer, /^Projects/);
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not load its projects/);
    expect(within(writer).queryByText(/Loading its projects/)).not.toBeInTheDocument();
    unmount();

    serve({
      '/auth/me/agents/g1/projects': async () => {
        throw new Error('offline');
      },
    });
    render(<ConnectedAgentsSection />);
    writer = await screen.findByRole('listitem', { name: 'Writer' });
    openTab(writer, /^Projects/);
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/offline/);
  });
});

/** What a request to a path carried. */
function bodyTo(fetchMock: jest.Mock, path: string): unknown {
  const call = fetchMock.mock.calls.find(([input, init]: [string, RequestInit?]) => input.includes(path) && init?.body !== undefined);
  return JSON.parse(String(call?.[1].body));
}

/** Renders the section and finds the first agent's row. */
async function writerRow(): Promise<HTMLElement> {
  render(<ConnectedAgentsSection />);
  return screen.findByRole('listitem', { name: 'Writer' });
}

/** One recorded action, as the server lists it. */
function entry(id: string, more: object = {}) {
  return {
  id,
  action: 'agent.proposed',
  at: '2027-01-02T10:00:00.000Z',
  by: 'agent',
  projectName: 'Book',
  operation: null,
  path: 'docs/intro.adoc',
  request: null,
  reason: null,
  ...more,
  };
}

/** Two projects, one on each page. */
const projects: Route = async (url) =>
  url.searchParams.get('cursor') === 'p1'
    ? json({ data: [{ id: 'p2', name: 'Articles', removedAt: null }], total: 2, nextCursor: null })
    : json({ data: [{ id: 'p1', name: 'Book', removedAt: null }], total: 2, nextCursor: 'p1' });

/** What the first agent may be given: a project it has, another it has, and one it lacks. */
const available: Route = async () =>
  json({
    data: ['Articles', 'Book', 'Handbook'].map((name) => ({
      id: { Articles: 'p2', Book: 'p1' }[name] ?? 'p3',
      name,
      role: 'owner',
      policyMode: 'ALLOWED',
      unavailable: null,
    })),
    total: 3,
    nextCursor: null,
    latestExpiry: '2027-06-01T00:00:00.000Z',
  });

/** One project the agent has, whose owner turned agents off since. */
const closedProject: Route = async () =>
  json({
    data: [{ id: 'p1', name: 'Book', role: 'editor', policyMode: 'DISABLED', unavailable: 'project_policy' }],
    total: 1,
    nextCursor: null,
    latestExpiry: '2027-06-01T00:00:00.000Z',
  });

/** What the dialog reads as it opens. */
const ACCESS_ROUTES = { '/auth/me/agents/g1/projects': projects, '/auth/me/agents/g1/available-projects': available };

/** Opens the dialog that changes the first agent's access, with its projects read. */
async function openAccess(): Promise<HTMLElement> {
  const writer = await writerRow();
  toggle(writer);
  fireEvent.click(within(writer).getByRole('button', { name: /^Change access/ }));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('checkbox', { name: 'Handbook' });
  return dialog;
}

/** The button that saves the change. */
const saveIn = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole('button', { name: 'Change access' });

/** Ticks or clears boxes of the dialog. */
function flip(dialog: HTMLElement, ...names: string[]): void {
  for (const name of names) fireEvent.click(within(dialog).getByRole('checkbox', { name }));
}

/** Opens the dialog that declines everything the first agent proposed. */
async function openDeclining(): Promise<HTMLElement> {
  const writer = await writerRow();
  toggle(writer);
  const opener = within(writer).getByRole('button', { name: 'Decline all it proposed' });
  // A press focuses the button in a browser; a fired click does not.
  opener.focus();
  fireEvent.click(opener);
  return screen.findByRole('dialog');
}

/** Noon some days ago, on the clock of whoever runs the test. */
function noon(daysAgo: number): string {
  const day = new Date();
  day.setHours(12, 0, 0, 0);
  day.setDate(day.getDate() - daysAgo);
  return day.toISOString();
}

describe('an agent’s activity', () => {
  const PATH = '/auth/me/agents/g1/activity';
  const PAGE = {
    data: [entry('e1'), entry('e2', { action: 'agent.grant_paused', by: 'user', projectName: null, path: null, reason: 'USER' })],
    total: 3,
    nextCursor: '2_5',
    now: [
      {
        projectName: 'Book',
        agent: { grantId: 'g1', agentName: 'Writer', userName: 'Ada', own: true, state: 'ACTIVE', activity: 'READING', files: [{ fileNodeId: 'f1', path: 'docs/intro.adoc' }], lastActivityAt: '2027-01-02T10:00:00.000Z', activeUntil: null, allowedActions: [] },
      },
    ],
    mostOpenSuggestions: { projectName: 'Book', count: 12 },
  };

  it('shows what it does now, its use of each limit and what it did, a page at a time', async () => {
    serve({
      [PATH]: async (url) =>
        url.searchParams.get('cursor') === '2_5'
          ? json({ data: [entry('e3', { action: 'agent.read', operation: 'search', path: null })], total: 3, nextCursor: null, now: [], mostOpenSuggestions: null })
          : json(PAGE),
    });
    const writer = await writerRow();
    openTab(writer, 'Activity');
    expect(await within(writer).findByText('Now reading docs/intro.adoc in Book')).toBeInTheDocument();
    expect(within(writer).getByText('12 of 500 (Book)')).toBeInTheDocument();
    expect(within(writer).getByText('at most 200')).toBeInTheDocument();
    const table = within(writer).getByRole('table', { name: 'What it did' });
    const rows = () => within(table).getAllByRole('button').map((button) => button.closest('tr')?.textContent ?? '');
    expect(rows()[0]).toMatch(/Proposed changesintro\.adocBook · docs$/);
    expect(rows()[1]).toMatch(/Pausedby you—$/);
    expect(within(writer).getByText('Newest 2 of 3')).toBeInTheDocument();
    fireEvent.click(within(writer).getByRole('button', { name: 'Show older activity' }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[2]).toMatch(/SearchedBook$/);
    expect(within(writer).getByText('3 recorded')).toBeInTheDocument();
    expect(within(writer).getByText('Now reading docs/intro.adoc in Book')).toBeInTheDocument();
  });

  const only = (more: object) => json({ ...PAGE, data: [entry('e9', more)], total: 1, nextCursor: null });

  it('starts with changes and decisions, and shows reads and sign-ins on request', async () => {
    const shown: (string | null)[] = [];
    serve({
      [PATH]: async (url) => {
        shown.push(url.searchParams.get('show'));
        return url.searchParams.get('show') === 'all'
          ? only({ action: 'agent.read', operation: 'file' })
          : only({ action: 'agent.suggestion_rejected', by: 'user', operation: 'REPLACE', reason: 'It depends on Ada.' });
      },
    });
    const writer = await writerRow();
    openTab(writer, 'Activity');
    expect(await within(writer).findByText('Suggestion rejected')).toBeInTheDocument();
    expect(within(writer).getByText('by you: It depends on Ada.')).toBeInTheDocument();
    expect(within(writer).queryByText(/REPLACE/)).toBeNull();
    pickOption(within(writer).getByRole('combobox', { name: 'What to show' }), 'Everything, also reads and sign-ins');
    expect(await within(writer).findByText('Read file')).toBeInTheDocument();
    expect(shown).toEqual(['changes', 'all']);
  });

  it('opens a row to show a long path and a long reason whole', async () => {
    const path = `${'installation-and-configuration/'.repeat(6)}troubleshooting.adoc`;
    const reason = `First line.\n${'Because it repeats the chapter before. '.repeat(20)}end`;
    serve({ [PATH]: async () => only({ action: 'agent.suggestion_rejected', by: 'user', path, reason }) });
    const writer = await writerRow();
    openTab(writer, 'Activity');
    const row = await within(writer).findByRole('button', { name: /^Suggestion rejected/ });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(within(writer).getByText('troubleshooting.adoc')).toBeInTheDocument();
    expect(within(writer).queryByText(path)).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(fact(writer, 'File')).toHaveTextContent(path);
    expect(fact(writer, 'Reason').textContent).toBe(reason);
    expect(fact(writer, 'Who')).toHaveTextContent('You');
    fireEvent.click(row);
    expect(within(writer).queryByText(path)).toBeNull();
  });

  it('lists the newest day first, each under its own heading, and says what a request asked for', async () => {
    const data = [
      entry('e1', { at: noon(0), action: 'agent.pending_action_rejected', by: 'user', path: null, request: 'Deletes old-notes.adoc' }),
      entry('e2', { at: noon(0) }),
      entry('e3', { at: noon(1), by: 'system' }),
      entry('e4', { at: '2019-03-04T12:00:00.000Z' }),
    ];
    serve({ [PATH]: async () => json({ ...PAGE, data, total: 4, nextCursor: null }) });
    const writer = await writerRow();
    openTab(writer, 'Activity');
    expect(await within(writer).findByText('Deletes old-notes.adoc')).toBeInTheDocument();
    expect(within(writer).getAllByRole('rowheader').map(({ textContent }) => textContent)).toEqual(['Today', 'Yesterday', expect.stringContaining('2019')]);
    expect(within(writer).getByText('automatically')).toBeInTheDocument();
  });

  it.each<[string, Route]>([
    ['the server answers an error', async () => json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } }, 404)],
    ['the network fails', async () => {
        throw new Error('offline');
      }],
  ])('says so when %s, not stuck on loading', async (_case, route) => {
    serve({ [PATH]: route });
    const writer = await writerRow();
    openTab(writer, 'Activity');
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not load its activity/);
    expect(within(writer).queryByText(/Loading its activity/)).toBeNull();
  });
});

describe('changing what an agent may do', () => {
  const PATH = '/auth/me/agents/g1';
  const PASSWORD_NEEDED = { error: { code: 'reauth_required', message: 'Enter your password again to give this agent more access' } };

  it('offers every permission and project, with what the agent has ticked', async () => {
    serve(ACCESS_ROUTES);
    const dialog = await openAccess();
    const ticked = within(dialog).getAllByRole('checkbox', { checked: true }).map((box) => box.getAttribute('id'));
    expect(ticked).toHaveLength(4);
    for (const name of ['Read files', 'Suggest changes and comment', 'Book', 'Articles']) {
      expect(within(dialog).getByRole('checkbox', { name })).toBeChecked();
    }
    for (const name of ['Edit files directly', 'Delete and move files', 'Handbook']) {
      expect(within(dialog).getByRole('checkbox', { name })).not.toBeChecked();
    }
    expect(within(dialog).getByLabelText('Only these paths')).toHaveValue('docs/**');
    expect(tooltipOf(saveIn(dialog))).toMatch(/Change something first/);
  });

  it('takes away at once, sending only what changed, without asking for a password', async () => {
    const fetchMock = serve({
      ...ACCESS_ROUTES,
      [PATH]: async () => json({ data: { ...GRANT, scopes: ['files:read'] } }),
    });
    const dialog = await openAccess();
    flip(dialog, 'Suggest changes and comment', 'Articles');
    expect(within(dialog).queryByRole('region', { name: 'What you are adding' })).toBeNull();
    fireEvent.click(saveIn(dialog));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyTo(fetchMock, PATH)).toEqual({ removeScopes: ['review:write'], removeProjects: ['p2'] });
    const changed = screen.getByRole('listitem', { name: 'Writer' });
    expect(changed).toHaveTextContent(/Only reads · 1 project/);
    expect(fact(changed, 'May not')).toHaveTextContent('suggest changes and comment');
  });

  it('lists what is added, asks for the password, then gives it', async () => {
    let confirmed = false;
    const fetchMock = serve({
      ...ACCESS_ROUTES,
      [PATH]: async () => (confirmed ? json({ data: { ...GRANT, scopes: [...GRANT.scopes, 'files:write'] } }) : json(PASSWORD_NEEDED, 401)),
      '/auth/reauthenticate': async () => {
        confirmed = true;
        return json({ reauthenticatedAt: '2027-01-02T10:00:00.000Z' });
      },
    });
    const dialog = await openAccess();
    flip(dialog, 'Edit files directly', 'Handbook');
    fireEvent.change(within(dialog).getByLabelText('Only these paths'), { target: { value: 'docs/**\n\n images/** ' } });
    fireEvent.change(within(dialog).getByLabelText('Access ends on'), { target: { value: '2027-04-15' } });
    const adding = within(dialog).getByRole('region', { name: 'What you are adding' });
    expect(within(adding).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Edit files directly',
      'Project Handbook',
      'Paths: images/**',
      expect.stringMatching(/^Access until /),
    ]);
    expect(adding).toHaveTextContent('This needs your password.');

    fireEvent.click(saveIn(dialog));
    const password = await screen.findByLabelText('Password');
    fireEvent.change(password, { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm password' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsTo(fetchMock, PATH)).toHaveLength(2);
    expect(bodyTo(fetchMock, PATH)).toEqual({
      addScopes: ['files:write'],
      addProjects: ['p3'],
      paths: ['docs/**', 'images/**'],
      expiresAt: expect.stringMatching(/^2027-04-1[56]T/),
    });
    expect(screen.getByRole('listitem', { name: 'Writer' })).toHaveTextContent(/Makes changes itself · 3 projects/);
  });

  it.each([
    ['whole projects instead of some paths', '', 'Whole projects, not only docs/**'],
    ['a folder inside one it has', 'docs/api/**', null],
  ])('tells apart more paths from fewer: %s', async (_case, paths, words) => {
    serve(ACCESS_ROUTES);
    const dialog = await openAccess();
    fireEvent.change(within(dialog).getByLabelText('Only these paths'), { target: { value: paths } });
    const adding = within(dialog).queryByRole('region', { name: 'What you are adding' });
    if (words === null) expect(adding).toBeNull();
    else expect(adding).toHaveTextContent(words);
    expect(saveIn(dialog)).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('changes nothing when the password step is cancelled, and keeps what was ticked', async () => {
    serve({ ...ACCESS_ROUTES, [PATH]: async () => json(PASSWORD_NEEDED, 401) });
    const dialog = await openAccess();
    flip(dialog, 'Edit files directly');
    fireEvent.click(saveIn(dialog));
    const asked = await screen.findByTestId('reauthenticate-dialog');
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('reauthenticate-dialog')).toBeNull());
    expect(within(dialog).getByRole('checkbox', { name: 'Edit files directly' })).toBeChecked();
  });

  it('does not let every permission or project go', async () => {
    serve(ACCESS_ROUTES);
    const dialog = await openAccess();
    flip(dialog, 'Book', 'Articles');
    expect(tooltipOf(saveIn(dialog))).toMatch(/Leave at least one project/);
    flip(dialog, 'Read files', 'Suggest changes and comment');
    expect(tooltipOf(saveIn(dialog))).toMatch(/Leave at least one permission/);
  });

  it('lets a project go whose owner turned agents off since', async () => {
    serve({ ...ACCESS_ROUTES, '/auth/me/agents/g1/available-projects': closedProject });
    const writer = await writerRow();
    toggle(writer);
    fireEvent.click(within(writer).getByRole('button', { name: /^Change access/ }));
    const book = await within(await screen.findByRole('dialog')).findByRole('checkbox', { name: 'Book' });
    expect(book).toBeEnabled();
    fireEvent.click(book);
    expect(book).toBeDisabled();
  });

  it.each<[string, Route]>([
    ['the server refuses', async () => json({ error: { code: 'VALIDATION_ERROR', message: 'A chosen project does not allow this agent' } }, 400)],
    ['the network fails', async () => {
        throw new Error('offline');
      }],
  ])('keeps the dialog open and says why when %s', async (_case, route) => {
    serve({ ...ACCESS_ROUTES, [PATH]: route });
    const dialog = await openAccess();
    flip(dialog, 'Read files');
    fireEvent.click(saveIn(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Could not change its access/);
  });

  it('says its projects could not be read, and still changes the rest', async () => {
    serve({ '/auth/me/agents/g1/projects': async () => json({}, 500) });
    const writer = await writerRow();
    toggle(writer);
    fireEvent.click(within(writer).getByRole('button', { name: /^Change access/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Could not load its projects/);
    flip(dialog, 'Read files');
    expect(saveIn(dialog)).not.toHaveAttribute('aria-disabled', 'true');
  });
});

/** Lists one agent that takes requests from other editors, or not. */
const listed = (allowRequestsFromEditors: boolean, extra: object = {}) =>
  async () => json({ data: [{ ...GRANT, allowRequestsFromEditors, ...extra }], total: 1, nextCursor: null, counts: COUNTS });

describe('who may ask an agent for work', () => {
  const PATH = '/auth/me/agents/g1/editor-requests';

  it('stops requests from other editors at once, and allows them again', async () => {
    let allowed = true;
    const fetchMock = serve({
      '/auth/me/agents': listed(true),
      [PATH]: async () => {
        allowed = !allowed;
        return json({ data: { ...GRANT, allowRequestsFromEditors: allowed } });
      },
    });
    const writer = await writerRow();
    toggle(writer);
    expect(fact(writer, 'Requests')).toHaveTextContent('From every editor of its projects');
    fireEvent.click(within(writer).getByRole('button', { name: 'Allow only me' }));
    expect(await within(writer).findByText('Only from you')).toBeInTheDocument();
    expect(bodyTo(fetchMock, PATH)).toEqual({ allowed: false });

    fetchMock.mockClear();
    fireEvent.click(within(writer).getByRole('button', { name: 'Allow other editors' }));
    expect(await within(writer).findByText('From every editor of its projects')).toBeInTheDocument();
    expect(bodyTo(fetchMock, PATH)).toEqual({ allowed: true });
  });

  it.each([
    ['the server refuses', async () => json({}, 500)],
    ['the network fails', async () => { throw new Error('offline'); }],
  ])('says so and changes nothing when %s', async (_case, answer) => {
    serve({ '/auth/me/agents': listed(false), [PATH]: answer });
    const writer = await writerRow();
    toggle(writer);
    fireEvent.click(within(writer).getByRole('button', { name: 'Allow other editors' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not change who may ask it for work/);
    expect(within(writer).getByText('Only from you')).toBeInTheDocument();
    expect(within(writer).getByRole('button', { name: 'Allow other editors' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('is not offered for a revoked agent, which keeps its projects, activity and declining what it proposed', async () => {
    serve({ '/auth/me/agents': listed(true, { state: 'REVOKED' }) });
    const writer = await writerRow();
    toggle(writer);
    expect(within(writer).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Projects (2)', 'Activity']);
    expect(await within(writer).findByText('Book')).toBeInTheDocument();
    for (const name of ['Allow only me', 'Change access', 'Revoke', 'Pause']) expect(within(writer).queryByRole('button', { name })).toBeNull();
    expect(within(writer).getByRole('button', { name: 'Decline all it proposed' })).toBeInTheDocument();
  });
});

describe('declining everything an agent proposed', () => {
  it('gives the focus back to its button once the dialog closes', async () => {
    serve({ '/auth/me/agents/g1/waiting': async () => json({ agentName: 'Writer', userName: 'Ada', data: [], total: 0 }) });
    const dialog = await openDeclining();
    await within(dialog).findByText('Nothing it proposed waits for a decision.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const card = screen.getByRole('listitem', { name: 'Writer' });
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Decline all it proposed' })).toHaveFocus());
  });

  const WAITING = '/auth/me/agents/g1/waiting';
  const DECLINE = '/auth/me/agents/g1/decline-all';
  const ITEM = { id: 's1', kind: 'suggestion', updatedAt: '2027-01-02T10:00:00.000Z', projectName: 'Book', filePath: 'docs/intro.adoc', line: 4, operation: 'REPLACE', before: 'old', after: 'new' };
  const ACTION = { id: 'a1', kind: 'pending-action', updatedAt: '2027-01-02T11:00:00.000Z', projectName: 'Articles', effects: ['Deletes old.adoc'] };
  const LIST = { agentName: 'Writer', userName: 'Ada', data: [ITEM, ACTION], total: 2 };

  it('stays disabled until the complete list is shown, then sends exactly that list', async () => {
    const answers: Array<(response: Partial<Response>) => void> = [];
    const fetchMock = serve({
      [WAITING]: () => new Promise((resolve) => void answers.push(resolve)),
      [DECLINE]: async () => json({ suggestions: 1, pendingActions: 1 }),
    });
    const dialog = await openDeclining();
    expect(within(dialog).getByRole('button', { name: 'Decline all' })).toHaveAttribute('aria-disabled', 'true');
    answers[0]?.(json(LIST));
    expect(await within(dialog).findByText(/docs\/intro.adoc, line 4/)).toBeInTheDocument();
    expect(within(dialog).getByText('Deletes old.adoc')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decline 2' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodyTo(fetchMock, DECLINE)).toEqual({
      items: [
        { id: 's1', kind: 'suggestion', updatedAt: ITEM.updatedAt },
        { id: 'a1', kind: 'pending-action', updatedAt: ACTION.updatedAt },
      ],
    });
  });

  it('shows characters that would hide or reorder what is declined', async () => {
    const hidden = { ...ITEM, filePath: 'docs/\u{202E}cod.exe', before: 'pay\u{200B}ment', after: 'a\u{202E}b' };
    const action = { ...ACTION, effects: ['Deletes \u{202E}old.adoc'] };
    serve({ [WAITING]: async () => json({ ...LIST, data: [hidden, action] }) });
    const dialog = await openDeclining();
    expect(await within(dialog).findAllByRole('img')).toHaveLength(4);
    expect(dialog.textContent).not.toMatch(/[\u{202E}\u{200B}]/u);
  });

  it('after a refusal declines nothing until the current list is shown', async () => {
    serve({
      [WAITING]: async () => json(LIST),
      [DECLINE]: async () => json({ error: { code: 'ITEMS_CHANGED', message: 'What this agent proposed changed' } }, 409),
    });
    const dialog = await openDeclining();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Decline 2' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/changed/);
    expect(tooltipOf(within(dialog).getByRole('button', { name: 'Decline 2' }))).toMatch(/Read the current list first/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show the current list' }));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Decline 2' })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('has nothing to decline when nothing waits', async () => {
    serve({ [WAITING]: async () => json({ ...LIST, data: [], total: 0 }) });
    const dialog = await openDeclining();
    expect(await within(dialog).findByText('Nothing it proposed waits for a decision.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Decline all' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('refuses when more waits than can be declined at once', async () => {
    serve({ [WAITING]: async () => json({ ...LIST, total: 5001 }) });
    const dialog = await openDeclining();
    expect(await within(dialog).findByText(/2 of 5001/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Decline all' })).toHaveAttribute('aria-disabled', 'true');
  });

  it.each<[string, Route]>([
    ['the server answers an error', async () => json({}, 500)],
    ['the network fails', async () => {
        throw new Error('offline');
      }],
  ])('says so when %s, not stuck on loading', async (_case, route) => {
    serve({ [WAITING]: route });
    const dialog = await openDeclining();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Could not load what it proposed/);
    expect(within(dialog).queryByText(/Loading/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Decline all' })).toHaveAttribute('aria-disabled', 'true');
  });
});
