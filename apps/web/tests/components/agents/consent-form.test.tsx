import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { tooltipOf } from '../../helpers/tooltip';
import { ConsentForm, expiryInstant, localDay } from '@/components/agents/consent-form';
import { navigateTo } from '@/lib/navigate';

jest.mock('@/lib/navigate', () => ({ navigateTo: jest.fn() }));

const DETAILS = {
  agent: { name: 'Writer', state: 'APPROVED', identity: 'verified', idPageHost: 'writer.example.com' },
  returnsTo: { kind: 'this_computer', address: 'localhost:4312' },
  account: { displayName: 'Ada', email: 'ada@example.com' },
  scopes: ['projects:read', 'files:read', 'review:write', 'files:write'],
  projects: [],
  paths: [],
  latestExpiry: '2027-03-01T00:00:00.000Z',
  audience: 'MCP',
};

const PROJECTS = {
  data: [
    { id: 'p1', name: 'Book', role: 'editor', policyMode: 'ALLOWED', unavailable: null },
    { id: 'p2', name: 'Diary', role: 'owner', policyMode: 'DISABLED', unavailable: 'project_policy' },
  ],
  total: 2,
  nextCursor: null,
};

type Route = (url: string, init?: RequestInit) => Promise<Partial<Response>>;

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
 * Routes fetch calls by path: details, projects and decision.
 *
 * @param overrides - Replacement answers by path prefix.
 * @returns The fetch mock.
 */
function serve(overrides: Record<string, Route> = {}): jest.Mock {
  const defaults: Record<string, Route> = {
    '/auth/me/agent-consent/projects': async () => json(PROJECTS),
    '/auth/me/agent-consent': async () => json({ data: DETAILS }),
    '/oauth/authorize/decision': async () => json({ redirectTo: 'https://agent.example.com/cb?code=abc' }),
  };
  const routes = { ...defaults, ...overrides };
  const fetchMock = jest.fn();
  fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://localhost').pathname;
    const route = routes[path];
    if (route === undefined) throw new Error(`unexpected ${path}`);
    return route(input, init);
  });
  globalThis.fetch = fetchMock;
  return fetchMock;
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

/**
 * The body of the decision the form sent.
 *
 * @param fetchMock - The fetch mock.
 * @returns The parsed decision.
 */
function decisionSent(fetchMock: jest.Mock): Record<string, unknown> {
  const decision = fetchMock.mock.calls.find(([url]) => String(url).includes('/oauth/authorize/decision'));
  return JSON.parse(String(decision?.[1]?.body));
}

/** A project row as the consent list answers it. */
function project(id: string, name: string) {
  return { id, name, role: 'editor', policyMode: 'ALLOWED', unavailable: null };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ConsentForm', () => {
  it('shows the agent, the account, the warning and plain-word permissions with only read and suggest ticked', async () => {
    serve();
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText(/Writer wants to work in your projects/)).toBeInTheDocument();
    expect(screen.getByText(/act as Ada \(ada@example.com\)/)).toBeInTheDocument();
    expect(screen.getByText(/leaves this server for the agent's provider/)).toBeInTheDocument();
    expect(screen.getByLabelText('Read files')).toBeChecked();
    expect(screen.getByLabelText('Suggest changes and comment')).toBeChecked();
    expect(screen.getByLabelText('Edit files directly')).not.toBeChecked();
  });

  it('says in plain sight what is still missing before it can be allowed', async () => {
    serve();
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('To allow it: choose at least one project.')).toBeInTheDocument();
    const project = within(await screen.findByRole('list', { name: 'Your projects' })).getAllByRole('checkbox')[0];
    fireEvent.click(project);
    expect(screen.queryByText(/^To allow it:/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Only these paths')).toHaveAccessibleDescription(/Empty means whole projects/);
  });

  it('names the host that proves a verified program, and warns about access sent to this computer', async () => {
    serve();
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('Writer wants to work in your projects')).toBeInTheDocument();
    expect(screen.getByText('writer.example.com').parentElement).toHaveTextContent('Verified: this program is published by writer.example.com.');
    expect(screen.getByText('localhost:4312').parentElement).toHaveTextContent(
      'To a program on this computer (localhost:4312). Continue only if you started this connection yourself.',
    );
  });

  it('says a claimed name is not verified, and which website receives access', async () => {
    const claimed = {
      ...DETAILS,
      agent: { name: 'Cursor', state: 'APPROVED', identity: 'claimed', idPageHost: null },
      returnsTo: { kind: 'web', address: 'www.cursor.com' },
    };
    serve({ '/auth/me/agent-consent': async () => json({ data: claimed }) });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('A program calling itself Cursor wants to work in your projects')).toBeInTheDocument();
    expect(screen.getByText('Name not verified.').parentElement).toHaveTextContent('The program calls itself Cursor, and this server cannot check that.');
    expect(screen.queryByText(/Allowed on this server/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Verified:/)).not.toBeInTheDocument();
    expect(screen.getByText('www.cursor.com').parentElement).toHaveTextContent('To the website www.cursor.com.');
  });

  it('says an administrator must approve a program that is not approved, with nothing to allow', async () => {
    const unknown = { ...DETAILS, agent: { name: 'tool.example.com', state: 'PENDING', identity: 'verified', idPageHost: 'tool.example.com' } };
    serve({ '/auth/me/agent-consent': async () => json({ data: unknown }) });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('An administrator must approve this program')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
  });

  it('says what to do when no project allows agents, and shows them all on request', async () => {
    const fetchMock = serve({
      '/auth/me/agent-consent/projects': async (url) =>
        json(new URL(url, 'http://localhost').searchParams.get('policy') === 'all' ? { ...PROJECTS, data: [PROJECTS.data[1]] } : { data: [], total: 0, nextCursor: null }),
    });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('None of your projects allows Writer yet.')).toBeInTheDocument();
    expect(
      screen.getByText(
        "In a project's settings, under AI Agents, its owner can turn agents on, or add this program if the project allows only some. Show all your projects to see what each one needs.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('No project matches.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show all projects' }));
    expect(await screen.findByLabelText('Diary')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Settings of Diary, opens in a new tab' })).toHaveAttribute(
      'href',
      '/dashboard/projects/p2/settings?section=agents',
    );
    expect(new URL(String(fetchMock.mock.lastCall?.[0]), 'http://localhost').searchParams.get('policy')).toBe('all');
  });

  it('does not repeat an unverified name when no project allows the program', async () => {
    serve({
      '/auth/me/agent-consent': async () =>
        json({ data: { ...DETAILS, agent: { name: 'Cursor', state: 'APPROVED', identity: 'claimed', idPageHost: null } } }),
      '/auth/me/agent-consent/projects': async () => json({ data: [], total: 0, nextCursor: null }),
    });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('None of your projects allows this program yet.')).toBeInTheDocument();
  });

  it('tells a project with agents off from one that allows only other programs', async () => {
    const choosy = { ...PROJECTS.data[1], id: 'p4', name: 'Manual', policyMode: 'ALLOWED', unavailable: 'client_not_allowed' };
    serve({ '/auth/me/agent-consent/projects': async () => json({ ...PROJECTS, data: [PROJECTS.data[1], choosy] }) });
    render(<ConsentForm requestId="req-1" />);
    const list = within(await screen.findByRole('list', { name: 'Your projects' }));
    const rows = await list.findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Agents are off');
    expect(rows[0]).not.toHaveTextContent('disabled');
    expect(rows[1]).toHaveTextContent('Allows only other agents');
  });

  it('still says that a search found nothing', async () => {
    serve({
      '/auth/me/agent-consent/projects': async (url) => json(url.includes('q=zzz') ? { data: [], total: 0, nextCursor: null } : PROJECTS),
    });
    render(<ConsentForm requestId="req-1" />);
    fireEvent.change(await screen.findByLabelText('Search projects'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No project matches.')).toBeInTheDocument();
    expect(screen.queryByText(/None of your projects/)).not.toBeInTheDocument();
  });

  it('links to the settings only of a blocked project the person owns', async () => {
    const editor = { ...PROJECTS.data[1], id: 'p3', name: 'Notes', role: 'editor' };
    serve({ '/auth/me/agent-consent/projects': async () => json({ ...PROJECTS, data: [...PROJECTS.data, editor] }) });
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Notes');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/dashboard/projects/p2/settings?section=agents']);
  });

  it('lists projects with role and policy, and shows an unavailable one disabled with why', async () => {
    serve();
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByLabelText('Book')).toBeEnabled();
    expect(screen.getByLabelText('Diary')).toBeDisabled();
    expect(screen.getByLabelText('Diary').closest('li')).toHaveTextContent('Diaryowner · Agents are off · Settings');
    expect(screen.getByRole('radio', { name: 'Selected (0)' })).toBeInTheDocument();
  });

  it('adds the projects shown to the ones chosen in another search', async () => {
    serve({
      '/auth/me/agent-consent/projects': async (url) =>
        json({ data: url.includes('guides') ? [project('p3', 'Guide')] : [project('p1', 'Book')], total: 2, nextCursor: null }),
    });
    render(<ConsentForm requestId="req-1" />);
    fireEvent.click(await screen.findByLabelText('Book'));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'guides' } });
    await screen.findByLabelText('Guide');
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByRole('radio', { name: 'Selected (2)' })).toBeInTheDocument();
  });

  it('shows the chosen projects by themselves, whatever was searched since, and clears them', async () => {
    serve({
      '/auth/me/agent-consent/projects': async (url) => {
        const q = new URL(url, 'http://localhost').searchParams.get('q');
        return json(q === 'gui' ? { data: [project('p9', 'Guides')], total: 1, nextCursor: null } : PROJECTS);
      },
    });
    render(<ConsentForm requestId="req-1" />);
    fireEvent.click(await screen.findByLabelText('Book'));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'gui' } });
    await screen.findByLabelText('Guides');
    expect(screen.queryByLabelText('Book')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Selected (1)' }));
    const list = screen.getByRole('list', { name: 'Your projects' });
    expect(within(list).getAllByRole('checkbox')).toEqual([screen.getByLabelText('Book')]);

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByText('No project is selected yet.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Selected (0)' })).toBeInTheDocument();
  });

  it('says how many of a hundred projects are shown, and adds the rest on request', async () => {
    const hundred = Array.from({ length: 100 }, (_, index) => project(`p${index}`, `Project ${index}`));
    serve({
      '/auth/me/agent-consent/projects': async (url) => {
        const next = new URL(url, 'http://localhost').searchParams.get('cursor') !== null;
        return json({ data: next ? hundred.slice(50) : hundred.slice(0, 50), total: 100, nextCursor: next ? null : 'c1' });
      },
    });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText('50 of 100 projects shown')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show more projects' }));
    expect(await screen.findByText('100 projects')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByRole('radio', { name: 'Selected (100)' })).toBeInTheDocument();
  });

  it('asks the server once for a search typed without a pause', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    const search = await screen.findByLabelText('Search projects');
    for (const typed of ['g', 'gu', 'gui']) fireEvent.change(search, { target: { value: typed } });
    const searches = () => fetchMock.mock.calls.map(([url]) => new URL(String(url), 'http://localhost').searchParams.get('q')).filter(Boolean);
    await waitFor(() => expect(searches()).toEqual(['gui']));
  });

  it('keeps Allow disabled until a project is chosen, then sends the narrowed decision and follows the redirect', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/oauth/authorize/decision'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByRole('radio', { name: 'Selected (1)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(navigateTo).toHaveBeenCalledWith('https://agent.example.com/cb?code=abc'));
    const decision = fetchMock.mock.calls.find(([url]) => String(url).includes('/oauth/authorize/decision'));
    expect(JSON.parse(String(decision?.[1]?.body))).toEqual({
      requestId: 'req-1',
      approve: true,
      scopes: ['projects:read', 'files:read', 'review:write'],
      projects: ['p1'],
      paths: [],
      expiresAt: '2027-03-01T00:00:00.000Z',
      allowRequestsFromEditors: false,
    });
  });

  it('sends a denial and follows the redirect', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(navigateTo).toHaveBeenCalled());
    const decision = fetchMock.mock.calls.find(([url]) => String(url).includes('/oauth/authorize/decision'));
    expect(JSON.parse(String(decision?.[1]?.body)).approve).toBe(false);
  });

  it('denies even when the end date was cleared, sending no expiry', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    fireEvent.change(screen.getByLabelText('Access ends on'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(navigateTo).toHaveBeenCalledWith('https://agent.example.com/cb?code=abc'));
    const sent = decisionSent(fetchMock);
    expect(sent.approve).toBe(false);
    expect(sent).not.toHaveProperty('expiresAt');
  });

  it('does not allow without an end date, and says why', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    fireEvent.click(await screen.findByLabelText('Book'));
    fireEvent.change(screen.getByLabelText('Access ends on'), { target: { value: '' } });
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow).toHaveAttribute('aria-disabled', 'true');
    expect(tooltipOf(allow)).toBe('Choose when the access ends');
    fireEvent.click(allow);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/oauth/authorize/decision'))).toBe(false);
  });

  it('shows the projects of the latest search when an earlier search answers last', async () => {
    const answers: Record<string, ReturnType<typeof later>> = { b: later(), bo: later() };
    serve({
      '/auth/me/agent-consent/projects': async (url) => {
        const query = new URL(url, 'http://localhost').searchParams.get('q') ?? '';
        return query in answers ? answers[query].answer : json(PROJECTS);
      },
    });
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    const search = screen.getByLabelText('Search projects');
    fireEvent.change(search, { target: { value: 'b' } });
    fireEvent.change(search, { target: { value: 'bo' } });
    await act(async () => answers.bo.settle(json({ data: [project('p1', 'Book')], total: 1, nextCursor: null })));
    await act(async () => answers.b.settle(json({ data: [project('p3', 'Bible')], total: 7, nextCursor: 'p3' })));
    expect(screen.getByLabelText('Book')).toBeInTheDocument();
    expect(screen.queryByLabelText('Bible')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Selected (0)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more projects' })).not.toBeInTheDocument();
  });

  it('drops a further page asked for under a search that has since changed', async () => {
    const more = later();
    serve({
      '/auth/me/agent-consent/projects': async (url) => {
        const parameters = new URL(url, 'http://localhost').searchParams;
        if (parameters.get('cursor') === 'p1') return more.answer;
        if (parameters.get('q') === 'x') return json({ data: [project('p9', 'Xylophone')], total: 1, nextCursor: null });
        return json({ data: [project('p1', 'Book')], total: 2, nextCursor: 'p1' });
      },
    });
    render(<ConsentForm requestId="req-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more projects' }));
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'x' } });
    expect(await screen.findByLabelText('Xylophone')).toBeInTheDocument();
    await act(async () => more.settle(json({ data: [project('p2', 'Atlas')], total: 2, nextCursor: null })));
    expect(screen.queryByLabelText('Atlas')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Selected (0)' })).toBeInTheDocument();
  });

  it('shows no error from a search that was replaced before it failed', async () => {
    const stale = later();
    serve({
      '/auth/me/agent-consent/projects': async (url) =>
        new URL(url, 'http://localhost').searchParams.get('q') === 'b' ? stale.answer : json(PROJECTS),
    });
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    const search = screen.getByLabelText('Search projects');
    fireEvent.change(search, { target: { value: 'b' } });
    fireEvent.change(search, { target: { value: 'bo' } });
    await screen.findByLabelText('Book');
    await act(async () => stale.settle(json({}, 500)));
    expect(screen.queryByText(/Could not load your projects/)).not.toBeInTheDocument();
  });

  it('searches and filters projects through the server', async () => {
    const fetchMock = serve();
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'bo' } });
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('q=bo') && String(url).includes('policy=allowing'))).toBe(true),
    );
  });

  it('shows an error, not a stuck loading state, when the request cannot be read', async () => {
    serve({ '/auth/me/agent-consent': async () => json({ error: { code: 'invalid_request', message: 'expired' } }, 400) });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('expired');
    expect(screen.queryByText(/Loading the request/)).not.toBeInTheDocument();
  });

  it('shows an error when the network fails while reading the request', async () => {
    serve({
      '/auth/me/agent-consent': async () => {
        throw new Error('network down');
      },
    });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('network down');
  });

  it('shows an error, not a stuck loading state, when the projects cannot be listed', async () => {
    serve({ '/auth/me/agent-consent/projects': async () => json({}, 500) });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText(/Could not load your projects/)).toBeInTheDocument();
    expect(screen.queryByText('Loading projects…')).not.toBeInTheDocument();
  });

  it('shows an error when the network fails while listing projects', async () => {
    serve({
      '/auth/me/agent-consent/projects': async () => {
        throw new Error('offline');
      },
    });
    render(<ConsentForm requestId="req-1" />);
    expect(await screen.findByText(/Could not load your projects: offline/)).toBeInTheDocument();
  });

  it('shows why a decision was refused', async () => {
    serve({ '/oauth/authorize/decision': async () => json({ error: { code: 'invalid_request', message: 'A chosen project is not one of yours.' } }, 400) });
    render(<ConsentForm requestId="req-1" />);
    await screen.findByLabelText('Book');
    fireEvent.click(screen.getByLabelText('Book'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByText('A chosen project is not one of yours.')).toBeInTheDocument();
    expect(navigateTo).not.toHaveBeenCalled();
  });
});

/** A zone a fixed number of hours from UTC, as `getTimezoneOffset` counts: minutes to add to local time. */
function hoursFromUtc(hours: number): () => number {
  return () => -hours * 60;
}

describe('expiryInstant', () => {
  it('ends the chosen day, but never after the latest expiry allowed', () => {
    expect(expiryInstant('2027-01-10', '2027-03-01T00:00:00.000Z', hoursFromUtc(0))).toBe('2027-01-10T23:59:59.000Z');
    expect(expiryInstant('2027-03-01', '2027-03-01T00:00:00.000Z', hoursFromUtc(0))).toBe('2027-03-01T00:00:00.000Z');
  });

  it('ends the chosen day in the person’s own time zone', () => {
    expect(expiryInstant('2027-01-10', '2027-03-01T00:00:00.000Z', hoursFromUtc(-5))).toBe('2027-01-11T04:59:59.000Z');
    expect(expiryInstant('2027-01-10', '2027-03-01T00:00:00.000Z', hoursFromUtc(9))).toBe('2027-01-10T14:59:59.000Z');
  });

  it('gives a person west of UTC who picks their own today an expiry still to come', () => {
    const now = new Date('2027-01-11T01:00:00.000Z');
    const zone = hoursFromUtc(-5);
    const today = localDay(now.toISOString(), zone);
    expect(today).toBe('2027-01-10');
    const expiry = expiryInstant(today, '2027-03-01T00:00:00.000Z', zone);
    expect(new Date(expiry ?? '').getTime()).toBeGreaterThan(now.getTime());
  });

  it('is none for a day that is not a date', () => {
    expect(expiryInstant('', '2027-03-01T00:00:00.000Z', hoursFromUtc(0))).toBeNull();
    expect(expiryInstant('2027-02-30', '2027-03-01T00:00:00.000Z', hoursFromUtc(0))).toBeNull();
  });
});

describe('localDay', () => {
  it('is the calendar day of an instant where the person is', () => {
    expect(localDay('2027-03-01T03:00:00.000Z', hoursFromUtc(-5))).toBe('2027-02-28');
    expect(localDay('2027-03-01T03:00:00.000Z', hoursFromUtc(0))).toBe('2027-03-01');
    expect(localDay('2027-02-28T20:00:00.000Z', hoursFromUtc(9))).toBe('2027-03-01');
  });
});
