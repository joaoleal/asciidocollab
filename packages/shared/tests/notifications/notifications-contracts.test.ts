import { markNotificationsReadSchema } from '../../src/notifications';
import type { NotificationDto } from '../../src/notifications';

describe('notification contracts', () => {
  it('marks listed notifications or all of them read', () => {
    expect(markNotificationsReadSchema.safeParse({ ids: ['550e8400-e29b-41d4-a716-446655440001'] }).success).toBe(true);
    expect(markNotificationsReadSchema.safeParse({ all: true }).success).toBe(true);
  });

  it('refuses an empty or mixed request', () => {
    expect(markNotificationsReadSchema.safeParse({}).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ all: false }).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: ['550e8400-e29b-41d4-a716-446655440001'], all: true }).success).toBe(false);
  });

  it('carries a stored kind and plain text', () => {
    const notification: NotificationDto = {
      id: '550e8400-e29b-41d4-a716-446655440001',
      kind: 'AGENT_PAUSED_QUOTA',
      text: 'Your agent reached its daily limit.',
      subjectType: 'AgentGrant',
      subjectId: '550e8400-e29b-41d4-a716-446655440002',
      projectId: null,
      createdAt: '2026-12-20T10:00:00.000Z',
      readAt: null,
    };
    expect(notification.kind).toBe('AGENT_PAUSED_QUOTA');
  });
});
