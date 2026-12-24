import { NotifyUsersUseCase, ProjectId, UserId, notificationText } from '../../../src';
import type { NotificationContent } from '../../../src';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

const NOW = new Date('2026-12-01T10:00:00Z');
const ALICE = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const BOB = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const SUBJECT = { type: 'AgentGrant', id: '550e8400-e29b-41d4-a716-446655440021' };

function setUp(): { useCase: NotifyUsersUseCase; repository: InMemoryNotificationRepository } {
  const repository = new InMemoryNotificationRepository();
  return { useCase: new NotifyUsersUseCase(repository, new InMemoryClock(NOW)), repository };
}

describe('NotifyUsersUseCase', () => {
  it('tells each distinct recipient once, with the template text', async () => {
    const { useCase, repository } = setUp();
    const result = await useCase.execute({
      recipientIds: [ALICE, BOB, ALICE],
      projectId: PROJECT,
      subject: SUBJECT,
      content: { kind: 'AGENT_DISCONNECTED_BY_OWNER', agentName: 'Writer', projectName: 'Book', ownerName: 'Ana' },
    });
    expect(result).toEqual({ success: true, value: 2 });
    const stored = repository.all();
    expect(stored.map((notice) => notice.userId.value).toSorted((a, b) => a.localeCompare(b))).toEqual([ALICE.value, BOB.value]);
    for (const notice of stored) {
      expect(notice.text).toBe('Ana disconnected Writer from Book.');
      expect(notice.kind).toBe('AGENT_DISCONNECTED_BY_OWNER');
      expect(notice.createdAt).toEqual(NOW);
      expect(notice.subjectType).toBe('AgentGrant');
      expect(notice.projectId?.equals(PROJECT)).toBe(true);
    }
  });

  it('stores nothing for no recipient', async () => {
    const { useCase, repository } = setUp();
    const result = await useCase.execute({
      recipientIds: [],
      projectId: null,
      subject: SUBJECT,
      content: { kind: 'AGENT_IDLE_REVOKED', agentName: 'Writer', idleDays: 30 },
    });
    expect(result).toEqual({ success: true, value: 0 });
    expect(repository.all()).toEqual([]);
  });
});

describe('notificationText', () => {
  it.each<[NotificationContent, string]>([
    [
      { kind: 'AGENT_PAUSED_QUOTA', agentName: 'Writer', quota: 'edits', limit: 2000 },
      "Writer was paused: it used today's 2000 changes. It resumes when the day ends (UTC).",
    ],
    [
      { kind: 'AGENT_PAUSED_QUOTA', agentName: 'Writer', quota: 'open_suggestions', limit: 500 },
      'Writer was paused: it reached 500 open suggestions in one project. It resumes when the day ends (UTC).',
    ],
    [
      { kind: 'AGENT_PAUSED_QUOTA', agentName: 'Writer', quota: 'suggestions_per_proposal', limit: 200 },
      'Writer was paused: it sent more than 200 suggestions in one proposal. It resumes when the day ends (UTC).',
    ],
    [{ kind: 'AGENT_REVOKED', agentName: 'Writer', cause: 'RIGHTS_CHANGED' }, 'Writer lost access: your rights changed.'],
    [{ kind: 'AGENT_REVOKED', agentName: 'Writer', cause: 'PASSWORD_CHANGED' }, 'Writer lost access: your password was changed.'],
    [{ kind: 'AGENT_REVOKED', agentName: 'Writer', cause: 'PASSWORD_RESET' }, 'Writer lost access: your password was reset.'],
    [
      { kind: 'AGENT_REVOKED', agentName: 'Writer', cause: 'REFRESH_REUSE' },
      'Writer lost access: one of its refresh tokens was used twice, so it may have leaked.',
    ],
    [{ kind: 'AGENT_IDLE_REVOKED', agentName: 'Writer', idleDays: 30 }, 'Writer lost access after 30 days without use.'],
    [
      { kind: 'PROPOSAL_WAITING', agentName: 'Writer', projectName: 'Book', suggestionCount: 1 },
      'Writer proposed 1 suggestion in Book.',
    ],
    [
      { kind: 'PENDING_ACTION_WAITING', agentName: 'Writer', projectName: 'Book', action: 'PUSH' },
      'Writer asks to push to the remote in Book.',
    ],
    [
      { kind: 'PROJECT_AGENT_POLICY_CHANGED', projectName: 'Book', changedByName: 'Ana', mode: 'SUGGEST_ONLY' },
      'Ana changed the agent policy of Book: agents may only suggest.',
    ],
    [
      { kind: 'MENTIONED', authorName: 'Ana', projectName: 'Book', excerpt: 'Can you check this?' },
      'Ana mentioned you in Book: "Can you check this?"',
    ],
    [
      { kind: 'AGENT_FALLBACK_NO_GIT', projectName: 'Book' },
      "Book has no git repository any more, so agents' direct edits are off and deletes and moves need approval.",
    ],
  ])('words %j', (content, expected) => {
    expect(notificationText(content)).toBe(expected);
  });

  it('inserts supplied strings as plain text: no control characters, overrides or line breaks', () => {
    const text = notificationText({
      kind: 'MENTIONED',
      authorName: 'Evil\u202E\u0007Agent',
      projectName: 'Book',
      excerpt: 'line one\nline two\t<b>bold</b>',
    });
    expect(text).toBe('Evil Agent mentioned you in Book: "line one line two <b>bold</b>"');
  });

  it('shortens long names and excerpts and keeps the text within 300 characters', () => {
    const text = notificationText({ kind: 'MENTIONED', authorName: 'A'.repeat(200), projectName: 'B'.repeat(200), excerpt: 'C'.repeat(500) });
    expect(text.length).toBeLessThanOrEqual(300);
    expect(text).toContain(`${'A'.repeat(59)}…`);
  });

  it('names an empty name as unnamed', () => {
    expect(notificationText({ kind: 'AGENT_IDLE_REVOKED', agentName: ' \u0000 ', idleDays: 3 })).toBe(
      '(unnamed) lost access after 3 days without use.',
    );
  });
});
