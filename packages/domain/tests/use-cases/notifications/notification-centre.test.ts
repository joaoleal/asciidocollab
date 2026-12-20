import { ListNotificationsUseCase, MarkNotificationsReadUseCase, NotifyUsersUseCase, ProjectId, UserId } from '../../../src';
import { InMemoryNotificationRepository } from '../../ports/notification/in-memory-notification.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

const ALICE = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const BOB = UserId.create('550e8400-e29b-41d4-a716-446655440002');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const SUBJECT = { type: 'AgentGrant', id: '550e8400-e29b-41d4-a716-446655440021' };

/**
 * Stores three notices for Alice a minute apart and one for Bob.
 *
 * @returns The store and the clock the use cases share.
 */
async function centre() {
  const repository = new InMemoryNotificationRepository();
  const clock = new InMemoryClock(new Date('2026-12-01T10:00:00Z'));
  const notify = new NotifyUsersUseCase(repository, clock);
  for (const agentName of ['First', 'Second', 'Third']) {
    await notify.execute({ recipientIds: [ALICE], projectId: PROJECT, subject: SUBJECT, content: { kind: 'AGENT_IDLE_REVOKED', agentName, idleDays: 30 } });
    clock.advance(60_000);
  }
  await notify.execute({ recipientIds: [BOB], projectId: null, subject: SUBJECT, content: { kind: 'AGENT_IDLE_REVOKED', agentName: 'Bobs', idleDays: 30 } });
  return { repository, clock, list: new ListNotificationsUseCase(repository), mark: new MarkNotificationsReadUseCase(repository, clock) };
}

describe('ListNotificationsUseCase', () => {
  it('pages one person’s notices newest first with the unread count', async () => {
    const { list } = await centre();
    const first = await list.execute({ userId: ALICE, unreadOnly: false, cursor: null, limit: 2 });
    if (!first.success) throw first.error;
    expect(first.value.items.map((notice) => notice.text)).toEqual([
      'Third lost access after 30 days without use.',
      'Second lost access after 30 days without use.',
    ]);
    expect(first.value.unreadCount).toBe(3);
    expect(first.value.nextCursor).not.toBeNull();
    const second = await list.execute({ userId: ALICE, unreadOnly: false, cursor: first.value.nextCursor, limit: 2 });
    if (!second.success) throw second.error;
    expect(second.value.items.map((notice) => notice.text)).toEqual(['First lost access after 30 days without use.']);
    expect(second.value.nextCursor).toBeNull();
  });

  it('lists only unread notices when asked', async () => {
    const { list, mark, repository } = await centre();
    const [newest] = repository.all().filter((notice) => notice.userId.equals(ALICE)).toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    await mark.execute({ userId: ALICE, ids: [newest?.id.value ?? ''] });
    const result = await list.execute({ userId: ALICE, unreadOnly: true, cursor: null, limit: 10 });
    expect(result.success && result.value.items.map((notice) => notice.id.value)).not.toContain(newest?.id.value);
    expect(result.success && result.value).toMatchObject({ unreadCount: 2 });
  });

  it('ignores a cursor that is not one, starting from the newest', async () => {
    const { list } = await centre();
    const result = await list.execute({ userId: ALICE, unreadOnly: false, cursor: 'garbage', limit: 1 });
    expect(result.success && result.value.items.map((notice) => notice.text)).toEqual(['Third lost access after 30 days without use.']);
  });
});

describe('MarkNotificationsReadUseCase', () => {
  it('marks the listed notices of the reader only, leaving another person’s alone', async () => {
    const { mark, repository } = await centre();
    const bobs = repository.all().find((notice) => notice.userId.equals(BOB));
    const alices = repository.all().find((notice) => notice.userId.equals(ALICE));
    const result = await mark.execute({ userId: ALICE, ids: [alices?.id.value ?? '', bobs?.id.value ?? ''] });
    expect(result).toEqual({ success: true, value: { marked: 1, unreadCount: 2 } });
    expect(await repository.countUnread(BOB)).toBe(1);
  });

  it('marks every notice of the reader read', async () => {
    const { mark, repository } = await centre();
    const result = await mark.execute({ userId: ALICE, all: true });
    expect(result).toEqual({ success: true, value: { marked: 3, unreadCount: 0 } });
    expect(await repository.countUnread(BOB)).toBe(1);
  });

  it('skips ids that are not notice ids', async () => {
    const { mark } = await centre();
    const result = await mark.execute({ userId: ALICE, ids: ['not-an-id'] });
    expect(result).toEqual({ success: true, value: { marked: 0, unreadCount: 3 } });
  });
});
