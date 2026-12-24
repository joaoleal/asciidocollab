import { Notification, NotificationId, ProjectId, UserId, ValidationError } from '../../src';
import type { NotificationData } from '../../src';

const CREATED = new Date('2026-12-01T10:00:00Z');

function data(overrides: Partial<NotificationData> = {}): NotificationData {
  return {
    id: NotificationId.create('550e8400-e29b-41d4-a716-446655440001'),
    userId: UserId.create('550e8400-e29b-41d4-a716-446655440002'),
    kind: 'MENTIONED',
    projectId: ProjectId.create('550e8400-e29b-41d4-a716-446655440003'),
    subjectType: 'ReviewComment',
    subjectId: '550e8400-e29b-41d4-a716-446655440004',
    text: 'Ana mentioned you in Book.',
    createdAt: CREATED,
    readAt: null,
    ...overrides,
  };
}

describe('Notification', () => {
  it('accepts a well-formed notice, unread', () => {
    const notice = Notification.create(data());
    expect(notice.kind).toBe('MENTIONED');
    expect(notice.isUnread()).toBe(true);
    expect(Notification.create(data({ readAt: CREATED })).isUnread()).toBe(false);
  });

  it.each([
    ['an unknown kind', { kind: 'NEWS' }],
    ['an empty text', { text: '' }],
    ['a text over 300 characters', { text: 'x'.repeat(301) }],
    ['a control character in the text', { text: 'Ana\u0000 mentioned you' }],
    ['a direction override in the text', { text: 'Ana\u202E mentioned you' }],
    ['an empty subject type', { subjectType: '' }],
    ['a subject id over 64 characters', { subjectId: 'x'.repeat(65) }],
    ['a read time before creation', { readAt: new Date(CREATED.getTime() - 1) }],
  ])('refuses %s', (_case, overrides) => {
    expect(() => Notification.create(data(overrides))).toThrow(ValidationError);
  });
});
