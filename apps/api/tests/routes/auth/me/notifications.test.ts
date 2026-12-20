import Fastify from 'fastify';
import { Notification, NotificationId, ProjectId, UserId } from '@asciidocollab/domain';
import { notificationRoutes } from '../../../../src/routes/auth/me/notifications';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';
const NOTICE_ID = '550e8400-e29b-41d4-a716-446655440031';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const listNotifications = jest.fn();
const markNotificationsRead = jest.fn();

/**
 * Builds the notification routes with scripted use cases.
 *
 * @returns The ready server.
 */
async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'agent', {
    listNotifications: { execute: listNotifications },
    markNotificationsRead: { execute: markNotificationsRead },
  });
  await app.register(notificationRoutes);
  await app.ready();
  return app;
}

const notice = Notification.create({
  id: NotificationId.create(NOTICE_ID),
  userId: UserId.create(USER_ID),
  kind: 'PROJECT_AGENT_POLICY_CHANGED',
  projectId: ProjectId.create(PROJECT_ID),
  subjectType: 'Project',
  subjectId: PROJECT_ID,
  text: 'Olga changed the agent policy of Book: agents may only suggest.',
  createdAt: new Date('2026-12-10T10:00:00Z'),
  readAt: null,
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /auth/me/notifications', () => {
  it('pages the signed-in person’s notices with the unread count', async () => {
    listNotifications.mockResolvedValue({ success: true, value: { items: [notice], unreadCount: 4, nextCursor: 'next' } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/notifications?unread=true&limit=5&cursor=abc' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      notifications: [
        {
          id: NOTICE_ID,
          kind: 'PROJECT_AGENT_POLICY_CHANGED',
          text: 'Olga changed the agent policy of Book: agents may only suggest.',
          subjectType: 'Project',
          subjectId: PROJECT_ID,
          projectId: PROJECT_ID,
          createdAt: '2026-12-10T10:00:00.000Z',
          readAt: null,
        },
      ],
      unreadCount: 4,
      nextCursor: 'next',
    });
    const [input] = listNotifications.mock.calls[0] ?? [];
    expect(input).toMatchObject({ unreadOnly: true, cursor: 'abc', limit: 5 });
    expect(input.userId.value).toBe(USER_ID);
    await app.close();
  });

  it('refuses a page size out of range', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/notifications?limit=1000' });
    expect(response.statusCode).toBe(400);
    expect(listNotifications).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('POST /auth/me/notifications/read', () => {
  it('marks the listed notices read and answers the new unread count', async () => {
    markNotificationsRead.mockResolvedValue({ success: true, value: { marked: 1, unreadCount: 3 } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/auth/me/notifications/read', payload: { ids: [NOTICE_ID] } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ marked: 1, unreadCount: 3 });
    const [input] = markNotificationsRead.mock.calls[0] ?? [];
    expect(input.ids).toEqual([NOTICE_ID]);
    expect(input.userId.value).toBe(USER_ID);
    await app.close();
  });

  it('marks all read', async () => {
    markNotificationsRead.mockResolvedValue({ success: true, value: { marked: 4, unreadCount: 0 } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/auth/me/notifications/read', payload: { all: true } });
    expect(response.statusCode).toBe(200);
    expect(markNotificationsRead.mock.calls[0]?.[0]).toMatchObject({ all: true });
    await app.close();
  });

  it.each([
    ['an empty body', {}],
    ['a malformed id', { ids: ['nope'] }],
    ['all set to false', { all: false }],
  ])('refuses %s', async (_case, payload) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url: '/auth/me/notifications/read', payload });
    expect(response.statusCode).toBe(400);
    expect(markNotificationsRead).not.toHaveBeenCalled();
    await app.close();
  });
});
