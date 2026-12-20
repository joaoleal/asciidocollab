import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConnectedAgentsSection } from '@/components/agents/connected-agents-section';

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
  projectCount: 2,
  editsToday: 7,
};

const PAUSED = { ...GRANT, id: 'g2', agentName: 'Checker', state: 'PAUSED', pauseReason: 'USER' };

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
    '/auth/me/agents': async () => json({ data: [GRANT, PAUSED], total: 2, nextCursor: null }),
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

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ConnectedAgentsSection', () => {
  it('shows where to point an agent, with copy buttons', async () => {
    serve();
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    expect(screen.getByText('https://docs.example.com/mcp')).toBeInTheDocument();
    expect(screen.getByText('https://docs.example.com/device')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy mcp server address' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://docs.example.com/mcp'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('lists each grant with its permissions in words, paths, usage and state', async () => {
    serve();
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    expect(within(writer).getByText('Active')).toBeInTheDocument();
    expect(within(writer).getByText('Read files; Suggest changes and comment')).toBeInTheDocument();
    expect(within(writer).getByText('docs/**')).toBeInTheDocument();
    expect(within(writer).getByText('7')).toBeInTheDocument();
    expect(within(screen.getByRole('listitem', { name: 'Checker' })).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.getByText('2 of 2 shown')).toBeInTheDocument();
  });

  it('sends the search and filters to the server', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.change(screen.getByLabelText('Search agents'), { target: { value: 'wri' } });
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents').at(-1)?.searchParams.get('q')).toBe('wri'));
  });

  it('pages the list and keeps what was shown', async () => {
    const fetchMock = serve({
      '/auth/me/agents': async (url) =>
        url.searchParams.get('cursor') === 'g1'
          ? json({ data: [PAUSED], total: 2, nextCursor: null })
          : json({ data: [GRANT], total: 2, nextCursor: 'g1' }),
    });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more agents' }));
    expect(await screen.findByRole('listitem', { name: 'Checker' })).toBeInTheDocument();
    expect(screen.getByRole('listitem', { name: 'Writer' })).toBeInTheDocument();
    expect(callsTo(fetchMock, '/auth/me/agents')).toHaveLength(2);
  });

  it('pauses, resumes and revokes after confirming', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Pause' }));
    expect(await within(writer).findByText('Paused')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Checker' })).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(callsTo(fetchMock, '/auth/me/agents/g2/resume')).toHaveLength(1));
    fireEvent.click(within(writer).getByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    expect(await within(writer).findByText('Revoked')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/auth/me/agents/g1/revoke')).toHaveLength(1);
  });

  it('shows a refused change on the grant', async () => {
    serve({ '/auth/me/agents/g1/pause': async () => json({ error: 'Not found' }, 404) });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Pause' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not pause this agent/);
  });

  it('keeps revoke all disabled while filtered or while more pages remain', async () => {
    serve({
      '/auth/me/agents': async (url) =>
        url.searchParams.get('cursor') === 'g1'
          ? json({ data: [PAUSED], total: 2, nextCursor: null })
          : json({ data: [GRANT], total: 2, nextCursor: 'g1' }),
    });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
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
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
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
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    await screen.findByRole('listitem', { name: 'Checker' });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke all' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke all' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Could not revoke them/);
  });

  it('shows an error, not a stuck loading line, when the list answers an HTTP error', async () => {
    serve({ '/auth/me/agents': async () => json({ error: 'Server error' }, 500) });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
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
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/);
    expect(screen.queryByText(/Loading your connected agents/)).not.toBeInTheDocument();
  });

  it('lists a grant’s projects with search and coverage filter, and reports their failures', async () => {
    const fetchMock = serve();
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    const writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Show its projects' }));
    expect(await within(writer).findByText('Book')).toBeInTheDocument();
    expect(callsTo(fetchMock, '/auth/me/agents/g1/projects')[0].searchParams.get('coverage')).toBe('all');
    fireEvent.change(within(writer).getByLabelText('Search its projects'), { target: { value: 'bo' } });
    await waitFor(() =>
      expect(callsTo(fetchMock, '/auth/me/agents/g1/projects').at(-1)?.searchParams.get('q')).toBe('bo'),
    );
  });

  it('shows a project list HTTP error and a network failure without a stuck loading line', async () => {
    serve({ '/auth/me/agents/g1/projects': async () => json({ error: 'Not found' }, 404) });
    const { unmount } = render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    let writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Show its projects' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/Could not load its projects/);
    expect(within(writer).queryByText(/Loading its projects/)).not.toBeInTheDocument();
    unmount();

    serve({
      '/auth/me/agents/g1/projects': async () => {
        throw new Error('offline');
      },
    });
    render(<ConnectedAgentsSection origin="https://docs.example.com" />);
    writer = await screen.findByRole('listitem', { name: 'Writer' });
    fireEvent.click(within(writer).getByRole('button', { name: 'Show its projects' }));
    expect(await within(writer).findByRole('alert')).toHaveTextContent(/offline/);
  });
});
