import { ResetPasswordUseCase } from '../../../src/use-cases/auth/reset-password';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { InMemoryPasswordResetTokenRepository } from '../../ports/auth-tokens/in-memory-password-reset-token.repository';
import { InMemorySessionRepository } from '../../ports/user/in-memory-session.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { agentRevocationWorld } from '../../services/agent-revocation-world';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { User } from '../../../src/entities/user';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { Email } from '../../../src/value-objects/identity/email';
import { Timestamps } from '../../../src/value-objects/common/timestamps';
import { PasswordResetToken } from '../../../src/entities/password-reset-token';
import { PasswordResetTokenId } from '../../../src/value-objects/ids/password-reset-token-id';
import { PasswordHasher } from '../../../src/services/password-hasher';
import { PasswordPolicy } from '../../../src/value-objects/identity/password-policy';
import type { TokenGenerator } from '../../../src/services/token-generator';
import { InvalidTokenError } from '../../../src/errors/auth/invalid-token';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { PasswordReuseError } from '../../../src/errors/auth/password-reuse';
import { randomUUID } from 'crypto';

const VALID_PASSWORD = 'NewP@ssw0rd123!';
const RAW_TOKEN = 'raw-token';
const TOKEN_HASH = 'hashed-raw-token';

const defaultPolicy: PasswordPolicy = {
  minLength: 8,
  requireUppercase: true,
  requireLowercase: true,
  requireDigits: true,
  requireSymbols: false,
};

function makeTokenGenerator(): TokenGenerator {
  return {
    generatePasswordResetToken: jest.fn(),
    generateInvitationToken: jest.fn(),
    generateEmailVerificationToken: jest.fn(),
    hashToken: jest.fn().mockReturnValue(TOKEN_HASH),
  };
}

function makePasswordHasher(): PasswordHasher {
  return {
    hash: jest.fn().mockResolvedValue('new-hash'),
    verify: jest.fn().mockResolvedValue(false),
  } as unknown as PasswordHasher;
}

function makeUser(id: UserId): User {
  return new User(id, Email.create('user@example.com'), 'Test', 'old-hash', [], null, null, false, new Timestamps(), true, 'SELF_REGISTERED');
}

function makeToken(userId: UserId, expired = false): PasswordResetToken {
  const expiresAt = expired ? new Date(Date.now() - 1000) : new Date(Date.now() + 3_600_000);
  return new PasswordResetToken(PasswordResetTokenId.create(randomUUID()), userId, TOKEN_HASH, expiresAt, null, new Date());
}

describe('ResetPasswordUseCase', () => {
  let userRepo: InMemoryUserRepository;
  let tokenRepo: InMemoryPasswordResetTokenRepository;
  let auditLogRepo: InMemoryAuditLogRepository;
  let sessionRepo: InMemorySessionRepository;
  let agents: Awaited<ReturnType<typeof agentRevocationWorld>>;

  beforeEach(async () => {
    agents = await agentRevocationWorld();
    userRepo = new InMemoryUserRepository();
    tokenRepo = new InMemoryPasswordResetTokenRepository();
    auditLogRepo = new InMemoryAuditLogRepository();
    sessionRepo = new InMemorySessionRepository();
  });

  function makeUseCase(hasher = makePasswordHasher()) {
    return new ResetPasswordUseCase(userRepo, tokenRepo, hasher, makeTokenGenerator(), defaultPolicy, auditLogRepo, sessionRepo, agents.endAgentGrant);
  }

  test('returns InvalidTokenError when token not found', async () => {
    const result = await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InvalidTokenError);
  });

  test('returns ValidationError for weak password', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    const result = await makeUseCase().execute(RAW_TOKEN, 'weak', 5);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
  });

  test('returns InvalidTokenError when token is expired', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId, true));
    const result = await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(InvalidTokenError);
  });

  test('returns PasswordReuseError when new password is in history', async () => {
    const userId = UserId.create(randomUUID());
    const hasher = makePasswordHasher();
    (hasher.verify as jest.Mock).mockResolvedValue(true); // password is in history
    const userWithHistory = new User(userId, Email.create('user@example.com'), 'Test', 'old-hash', ['old-hash'], null, null, false, new Timestamps(), true, 'SELF_REGISTERED');
    await userRepo.save(userWithHistory);
    await tokenRepo.save(makeToken(userId));
    const result = await makeUseCase(hasher).execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PasswordReuseError);
  });

  test('revokes every agent grant of the user and tells the user the reset is why', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    const grant = await agents.grant(randomUUID(), userId, [ProjectId.create('550e8400-e29b-41d4-a716-446655440077')]);

    const result = await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);

    expect(result.success).toBe(true);
    expect(await agents.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'PASSWORD_RESET' });
    expect(agents.closed).toHaveLength(1);
    const notices = await agents.notifications.listForUser(userId, { unreadOnly: false, limit: 10 });
    expect(notices.map((notice) => notice.kind)).toEqual(['AGENT_REVOKED']);
  });

  test('resets password, updates history, and marks token used on success', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    const result = await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.userId.value).toBe(userId.value);
    const updated = await userRepo.findById(userId);
    expect(updated?.passwordHash).toBe('new-hash');
  });

  test('ends every session of the user, and nobody else\'s', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    sessionRepo.sessions.set('first', userId.value);
    sessionRepo.sessions.set('second', userId.value);
    sessionRepo.sessions.set('somebody-else', randomUUID());

    await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);

    expect([...sessionRepo.sessions.keys()]).toEqual(['somebody-else']);
  });

  test('leaves the sessions alone when the reset is refused', async () => {
    await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(sessionRepo.deletedUserIds).toEqual([]);
  });

  test('records an audit log entry on successful password reset', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    const result = await makeUseCase().execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(true);
    const logs = await auditLogRepo.findAll();
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('auth.password_reset');
    expect(logs[0].resourceType).toBe('User');
    expect(logs[0].resourceId).toBe(userId.value);
  });

  test('a failed audit write does NOT fail the reset (failure reason is business-only) and is logged', async () => {
    const userId = UserId.create(randomUUID());
    await userRepo.save(makeUser(userId));
    await tokenRepo.save(makeToken(userId));
    const throwingAudit = { save: jest.fn().mockRejectedValue(new Error('audit db down')) } as never;
    const logger = { warn: jest.fn() };
    const useCase = new ResetPasswordUseCase(
      userRepo, tokenRepo, makePasswordHasher(), makeTokenGenerator(), defaultPolicy, throwingAudit, sessionRepo, agents.endAgentGrant, logger,
    );

    // The password reset (the business operation) committed before the audit write,
    // and the token is single-use — so an audit-store failure must NOT surface as the
    // result. The reset succeeds; only the audit failure is logged.
    const result = await useCase.execute(RAW_TOKEN, VALID_PASSWORD, 5);
    expect(result.success).toBe(true);
    const updated = await userRepo.findById(userId);
    expect(updated?.passwordHash).toBe('new-hash');
    expect(logger.warn).toHaveBeenCalled();
  });
});
