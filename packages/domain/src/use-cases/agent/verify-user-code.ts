import { DeviceCodeLockedError } from '../../errors/agent/device-code-locked';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentConsentRequests } from '../../ports/agent/agent-consent-requests';
import type { AgentDeviceAuthorizationRepository } from '../../ports/agent/agent-device-authorization.repository';
import type { DeviceCodeAttemptRepository } from '../../ports/agent/device-code-attempt.repository';
import type { Clock } from '../../ports/time/clock';
import { hashCredential, normaliseUserCode } from '../../services/agent-credentials';
import type { Result } from '../../types/result';
import type { UserId } from '../../value-objects/ids/user-id';
import { oauthFailure } from './oauth-request';

/** How many wrong codes a session or an address may enter, and for how long a lockout lasts. */
export interface DeviceCodeAttemptLimits {
  /** Wrong codes one browser session may enter per window. */
  readonly perSession: number;
  /** Wrong codes one address may enter per window, across sessions. */
  readonly perAddress: number;
  /** The counting window, in ms. */
  readonly windowMs: number;
  /** How long a session or address is locked once it reaches its limit, in ms. */
  readonly lockoutMs: number;
}

/** Five wrong codes per session and twenty per address in 15 minutes, then 15 minutes locked. */
export const DEFAULT_DEVICE_CODE_ATTEMPT_LIMITS: DeviceCodeAttemptLimits = {
  perSession: 5,
  perAddress: 20,
  windowMs: 900_000,
  lockoutMs: 900_000,
};

/** A user code typed on the device page. */
export interface VerifyUserCodeCommand {
  /** The code as typed; case, spaces and the dash do not matter. */
  readonly userCode: string;
  /** The signed-in user typing it. */
  readonly userId: UserId;
  /** The browser session's id; counted only as a hash. */
  readonly sessionId: string;
  /** The client address; counted only as a hash. */
  readonly address: string;
}

/** The stores and limits a user code check touches. */
export interface VerifyUserCodeDependencies {
  /** Device authorizations. */
  readonly devices: AgentDeviceAuthorizationRepository;
  /** Registered clients; a code of a removed client leads nowhere. */
  readonly clients: AgentClientRepository;
  /** Wrong-code counters. */
  readonly attempts: DeviceCodeAttemptRepository;
  /** Where the consent request opens. */
  readonly consentRequests: AgentConsentRequests;
  /** The time of the attempt. */
  readonly clock: Clock;
  /** The attempt limits. */
  readonly limits?: DeviceCodeAttemptLimits;
}

/**
 * Looks up the device authorization a person's typed code belongs to and opens its consent request.
 * Wrong codes are counted per session and per address, and either reaching its limit locks it out for a
 * while, so the short code cannot be guessed. Stays available while agents are off, so a started
 * device flow can still be denied.
 */
export class VerifyUserCodeUseCase {
  /**
   * @param deps - Device authorizations, clients, counters, consent requests, clock and limits.
   */
  constructor(private readonly deps: VerifyUserCodeDependencies) {}

  /**
   * Checks the code.
   *
   * @param command - The typed code and who typed it from where.
   * @returns The consent `requestId`, `invalid_code`, or the lockout and when it ends.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: VerifyUserCodeCommand): Promise<Result<{ requestId: string }, AgentOAuthError | DeviceCodeLockedError>> {
    const limits = this.deps.limits ?? DEFAULT_DEVICE_CODE_ATTEMPT_LIMITS;
    const now = this.deps.clock.now();
    const sessionKey = `session:${hashCredential(command.sessionId)}`;
    const addressKey = `address:${hashCredential(command.address)}`;
    for (const key of [sessionKey, addressKey]) {
      const lockedUntil = await this.deps.attempts.lockedUntil(key, now);
      if (lockedUntil !== null) return { success: false, error: new DeviceCodeLockedError(lockedUntil) };
    }
    const normalised = normaliseUserCode(command.userCode);
    const device = normalised === null ? null : await this.deps.devices.findByUserCodeHash(hashCredential(normalised));
    const client = device === null ? null : await this.deps.clients.findById(device.agentClientId);
    if (device === null || client === null || device.state !== 'PENDING' || device.expiresAt.getTime() <= now.getTime()) {
      const windowStart = Math.floor(now.getTime() / limits.windowMs) * limits.windowMs;
      const window = {
        start: new Date(windowStart),
        end: new Date(windowStart + limits.windowMs),
        lockUntil: new Date(now.getTime() + limits.lockoutMs),
      };
      const counts = [
        await this.deps.attempts.increment(sessionKey, window, limits.perSession),
        await this.deps.attempts.increment(addressKey, window, limits.perAddress),
      ];
      const locked = counts.find((count) => count.lockedUntil !== null);
      if (locked?.lockedUntil) return { success: false, error: new DeviceCodeLockedError(locked.lockedUntil) };
      return oauthFailure('invalid_code', 'The code is wrong or has expired.');
    }
    const requestId = await this.deps.consentRequests.open(
      command.userId,
      { kind: 'device', deviceAuthorizationId: device.id },
      device.expiresAt,
    );
    return { success: true, value: { requestId } };
  }
}
