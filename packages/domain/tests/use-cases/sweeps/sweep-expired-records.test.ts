import { EXPIRED_RECORD_KINDS, SweepExpiredRecordsUseCase } from '../../../src';
import type { ExpiredRecordKind, RecordRetentionDays } from '../../../src';
import { InMemoryExpiredRecords } from '../../ports/admin/in-memory-expired-records';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

const DAY_MS = 86_400_000;
const RETENTION: RecordRetentionDays = {
  routineAgentActivity: 1,
  readNotifications: 2,
  notifications: 3,
  decidedActions: 4,
  emptyProposals: 5,
  agentUsage: 6,
  unapprovedAgentClients: 7,
  invitations: 8,
  gitOperations: 9,
};

/** A clean-up over records of every kind that ended the given milliseconds before or after their last day. */
function setUp(offsets: readonly number[], batchSize = 100, retentionDays = RETENTION) {
  const clock = new InMemoryClock();
  const records = new InMemoryExpiredRecords();
  const daysOf: Record<ExpiredRecordKind, number> = { ...RETENTION, sessions: 0, accountTokens: 0 };
  for (const kind of EXPIRED_RECORD_KINDS) {
    records.endedAt.set(kind, offsets.map((offset) => new Date(clock.now().getTime() - daysOf[kind] * DAY_MS + offset)));
  }
  const logger = { warn: jest.fn() };
  return { records, logger, sweep: new SweepExpiredRecordsUseCase({ records, retentionDays, batchSize, clock, logger }) };
}

describe('SweepExpiredRecordsUseCase', () => {
  it.each(EXPIRED_RECORD_KINDS)('deletes %s only once they were kept for their own number of days', async (kind) => {
    const { records, sweep } = setUp([-1, 0, 1]);
    expect(await sweep.execute()).toHaveProperty(kind, 2);
    expect(records.endedAt.get(kind)).toHaveLength(1);
  });

  it('deletes everything that is due, never more than a batch at a time', async () => {
    const { records, sweep } = setUp([-5, -4, -3, -2, -1], 2);
    const batches = jest.spyOn(records, 'deleteBatch');
    expect(await sweep.execute()).toHaveProperty('sessions', 5);
    expect(batches.mock.calls.filter(([kind]) => kind === 'sessions').map((call) => call[2])).toEqual([2, 2, 2]);
  });

  it.each([1_000_000, Number.MAX_SAFE_INTEGER])('keeps a kind for good when it is kept for %d days', async (notifications) => {
    const { records, logger, sweep } = setUp([-1], 100, { ...RETENTION, notifications });
    const batches = jest.spyOn(records, 'deleteBatch');
    expect(await sweep.execute()).not.toHaveProperty('notifications');
    expect(batches).toHaveBeenCalledWith('notifications', new Date(0), 100);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('says nothing about kinds with nothing to delete', async () => {
    expect(await setUp([1]).sweep.execute()).toEqual({});
  });

  it('logs a kind that fails and cleans up the others', async () => {
    const { records, logger, sweep } = setUp([-1]);
    const real = records.deleteBatch.bind(records);
    jest.spyOn(records, 'deleteBatch').mockImplementation(async (kind, before, limit) => {
      if (kind === 'invitations') throw new Error('database away');
      return real(kind, before, limit);
    });
    const deleted = await sweep.execute();
    expect(deleted).not.toHaveProperty('invitations');
    expect(deleted).toHaveProperty('gitOperations', 1);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { error: new Error('database away'), kind: 'invitations' });
  });
});
