import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NotificationCentre, notificationHref } from '@/components/notifications/notification-centre';
import type { NotificationDto } from '@asciidocollab/shared';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

let eventHandlers: ProjectEventHandlers = {};
const subscribedProjects: string[] = [];
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (projectId: string, handlers: ProjectEventHandlers) => {
    subscribedProjects.push(projectId);
    eventHandlers = handlers;
  },
}));

let pathname = '/dashboard';
jest.mock('next/navigation', () => ({ usePathname: () => pathname }));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440001';
const POLICY_NOTICE: NotificationDto = {
  id: 'n1',
  kind: 'PROJECT_AGENT_POLICY_CHANGED',
  text: 'Olga changed the agent policy of Book: agents may only suggest.',
  subjectType: 'Project',
  subjectId: 'p1',
  projectId: 'p1',
  createdAt: '2027-01-02T10:00:00.000Z',
  readAt: null,
};
const REVOKED_NOTICE: NotificationDto = {
  ...POLICY_NOTICE,
  id: 'n2',
  kind: 'AGENT_REVOKED',
  text: 'Writer lost access: your rights changed.',
  subjectType: 'AgentGrant',
  subjectId: 'g1',
  projectId: null,
  readAt: '2027-01-02T11:00:00.000Z',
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
 * Routes fetch calls by method and path.
 *
 * @param overrides - Replacement answers keyed `METHOD path`.
 * @returns The fetch mock.
 */
function serve(overrides: Record<string, Route> = {}): jest.Mock {
  const defaults: Record<string, Route> = {
    'GET /auth/me/notifications': async () => json({ notifications: [POLICY_NOTICE, REVOKED_NOTICE], unreadCount: 1, nextCursor: null }),
    'POST /auth/me/notifications/read': async () => json({ marked: 1, unreadCount: 0 }),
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
 * @returns Each matching call's parsed body, or undefined for none.
 */
function bodiesTo(fetchMock: jest.Mock, method: string, path: string): unknown[] {
  return fetchMock.mock.calls
    .filter(([input, init]: [string, RequestInit | undefined]) => (init?.method ?? 'GET') === method && new URL(input, 'http://localhost').pathname === path)
    .map(([, init]: [string, RequestInit | undefined]) => (init?.body === undefined ? undefined : JSON.parse(String(init.body))));
}

beforeEach(() => {
  jest.clearAllMocks();
  pathname = '/dashboard';
  subscribedProjects.length = 0;
  eventHandlers = {};
});

describe('notificationHref', () => {
  it('links each notice to where it is acted on', () => {
    expect(notificationHref(REVOKED_NOTICE)).toBe('/dashboard/account?section=agents');
    expect(notificationHref(POLICY_NOTICE)).toBe('/dashboard/projects/p1');
    expect(notificationHref({ ...POLICY_NOTICE, kind: 'AGENT_FALLBACK_NO_GIT' })).toBe('/dashboard/projects/p1/settings?section=agents');
    expect(notificationHref({ ...POLICY_NOTICE, kind: 'PROPOSAL_WAITING' })).toBe('/dashboard/projects/p1');
    expect(notificationHref({ ...POLICY_NOTICE, kind: 'MENTIONED', projectId: null })).toBe('/dashboard');
  });
});

describe('NotificationCentre', () => {
  it('shows the unread count in the header button', async () => {
    serve();
    render(<NotificationCentre />);
    const button = await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(button.textContent).toBe('1');
  });

  it('shows only the bell while the count is unknown, after a failure, and when nothing is unread', async () => {
    const answer = Promise.withResolvers<Partial<Response>>();
    serve({ 'GET /auth/me/notifications': () => answer.promise });
    render(<NotificationCentre />);
    expect(screen.getByRole('button', { name: 'Notifications' }).textContent).toBe('');
    await act(async () => answer.resolve(json({}, 500)));
    expect(screen.getByRole('button', { name: 'Notifications' }).textContent).toBe('');

    serve({ 'GET /auth/me/notifications': async () => json({ notifications: [], unreadCount: 0, nextCursor: null }) });
    fireEvent(globalThis.window, new Event('focus'));
    const read = await screen.findByRole('button', { name: 'Notifications, no unread' });
    expect(read.textContent).toBe('');
  });

  it('lists the notices with links, newest first, marking the unread ones in words', async () => {
    serve();
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog');
    const items = within(dialog).getAllByRole('listitem');
    expect(within(items[0]).getByRole('link', { name: POLICY_NOTICE.text })).toHaveAttribute('href', '/dashboard/projects/p1');
    expect(within(items[0]).getByText('Unread')).toBeInTheDocument();
    expect(within(items[1]).queryByText('Unread')).not.toBeInTheDocument();
  });

  it('marks one notice read', async () => {
    const fetchMock = serve();
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark read' }));
    await waitFor(() => expect(bodiesTo(fetchMock, 'POST', '/auth/me/notifications/read')).toEqual([{ ids: ['n1'] }]));
    expect(await within(dialog).findByText('Nothing unread.')).toBeInTheDocument();
    expect(within(dialog).queryByText('Unread')).not.toBeInTheDocument();
  });

  it('marks all read', async () => {
    const fetchMock = serve();
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark all read' }));
    await waitFor(() => expect(bodiesTo(fetchMock, 'POST', '/auth/me/notifications/read')).toEqual([{ all: true }]));
    expect(await within(dialog).findByText('Nothing unread.')).toBeInTheDocument();
  });

  it('reads the centre again when the window regains focus', async () => {
    const fetchMock = serve();
    render(<NotificationCentre />);
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    act(() => {
      globalThis.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(bodiesTo(fetchMock, 'GET', '/auth/me/notifications').length).toBe(2));
  });

  it('drops an older page still on its way when the list is read again', async () => {
    const older = Promise.withResolvers<Partial<Response>>();
    const fetchMock = serve({
      'GET /auth/me/notifications': async (url) =>
        url.searchParams.has('cursor') ? older.promise : json({ notifications: [POLICY_NOTICE], unreadCount: 1, nextCursor: 'c1' }),
    });
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fireEvent.focus(globalThis.window);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => older.resolve(json({ notifications: [REVOKED_NOTICE], unreadCount: 9, nextCursor: null })));
    expect(within(screen.getByRole('list', { name: 'Notifications' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Show older' })).toBeInTheDocument();
  });

  it('follows the open project’s event stream and reads the centre again on agent work', async () => {
    pathname = `/dashboard/projects/${PROJECT_ID}/settings`;
    const fetchMock = serve();
    render(<NotificationCentre />);
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(subscribedProjects).toContain(PROJECT_ID);
    act(() => eventHandlers.onAgentWorkChanged?.());
    await waitFor(() => expect(bodiesTo(fetchMock, 'GET', '/auth/me/notifications').length).toBe(2));
    act(() => eventHandlers.onAgentPolicyChanged?.());
    await waitFor(() => expect(bodiesTo(fetchMock, 'GET', '/auth/me/notifications').length).toBe(3));
  });

  it('opens no project stream on a page that belongs to no project, such as the new project form', async () => {
    serve();
    pathname = '/dashboard/projects/new';
    render(<NotificationCentre />);
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(subscribedProjects).toEqual([]);
  });

  it('subscribes to no project stream outside a project', async () => {
    serve();
    render(<NotificationCentre />);
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(subscribedProjects).toEqual([]);
  });

  it('shows an error in the centre, not a stuck loading line, when the server answers an error', async () => {
    serve({ 'GET /auth/me/notifications': async () => json({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }, 500) });
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: /Notifications/ }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Could not load your notifications: boom')).toBeInTheDocument();
    expect(within(dialog).queryByText('Loading your notifications…')).not.toBeInTheDocument();
  });

  it('shows an error when the network fails', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    render(<NotificationCentre />);
    fireEvent.click(await screen.findByRole('button', { name: /Notifications/ }));
    expect(await within(await screen.findByRole('dialog')).findByText('Could not load your notifications: offline')).toBeInTheDocument();
  });
});
