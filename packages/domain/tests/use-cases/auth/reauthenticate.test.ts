import { randomUUID } from 'node:crypto';
import { Email, InvalidPasswordError, ReauthenticateUseCase, Timestamps, User, UserId } from '../../../src';
import type { PasswordHasher } from '../../../src';
import { AUDIT_AUTH_REAUTHENTICATED } from '../../../src/audit-actions';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryAuthAttemptTelemetryRepository } from '../../ports/admin/in-memory-auth-attempt-telemetry.repository';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';

const EMAIL = 'ana@example.com';
const NOW = new Date('2026-12-10T10:00:00Z');
const CONTEXT = { ipAddress: '203.0.113.7', userAgent: 'jest' };

/** Takes `right` as the only password of the hash `stored`. */
const HASHER: PasswordHasher = {
  hash: async () => 'stored',
  verify: async (hash, plain) => hash === 'stored' && plain === 'right',
};

async function world() {
  const users = new InMemoryUserRepository();
  const auditLog = new InMemoryAuditLogRepository();
  const failedSignIns = new InMemoryAuthAttemptTelemetryRepository();
  const userId = UserId.create(randomUUID());
  await users.save(new User(userId, Email.create(EMAIL), 'Ana', 'stored', [], null, null, false, new Timestamps(), true, 'SELF_REGISTERED'));
  const useCase = new ReauthenticateUseCase({ users, passwordHasher: HASHER, auditLog, failedSignIns });
  const enter = (password: string) => useCase.execute({ userId, password, context: CONTEXT, now: NOW, windowSizeMs: 60_000 });
  return { userId, auditLog, failedSignIns, enter };
}

describe('ReauthenticateUseCase', () => {
  it('confirms the right password with the time of the entry, and records it', async () => {
    const { auditLog, failedSignIns, enter, userId } = await world();
    expect(await enter('right')).toEqual({ success: true, value: NOW });
    const entries = await auditLog.findAll();
    expect(entries.map(({ action }) => action)).toEqual([AUDIT_AUTH_REAUTHENTICATED]);
    expect(entries[0].userId?.equals(userId)).toBe(true);
    expect(await failedSignIns.findAll()).toEqual([]);
  });

  it('counts a wrong password as a failed sign-in of the account', async () => {
    const { auditLog, failedSignIns, enter } = await world();
    const result = await enter('wrong');
    expect(!result.success && result.error).toBeInstanceOf(InvalidPasswordError);
    const failures = await failedSignIns.findAll();
    expect(failures.map(({ identifier, attemptCount }) => ({ identifier, attemptCount }))).toEqual([{ identifier: EMAIL, attemptCount: 1 }]);
    expect(await auditLog.findAll()).toEqual([]);
  });

  it('refuses a person whose account is gone', async () => {
    const { enter } = await world();
    const other = new ReauthenticateUseCase({
      users: new InMemoryUserRepository(),
      passwordHasher: HASHER,
      auditLog: new InMemoryAuditLogRepository(),
      failedSignIns: new InMemoryAuthAttemptTelemetryRepository(),
    });
    const result = await other.execute({ userId: UserId.create(randomUUID()), password: 'right', context: CONTEXT, now: NOW, windowSizeMs: 60_000 });
    expect(!result.success && result.error).toBeInstanceOf(InvalidPasswordError);
    const own = await enter('right');
    expect(own.success).toBe(true);
  });
});
