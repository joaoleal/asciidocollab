import type { AgentConsentDecisions } from '../../ports/agent/agent-consent-decisions';
import type { AgentAuthorizationCodeRepository } from '../../ports/agent/agent-authorization-code.repository';
import type { AgentTokenRepository } from '../../ports/agent/agent-token.repository';
import type { Clock } from '../../ports/time/clock';

/** How many rows one sweep deleted, per store. */
export interface AgentCredentialSweep {
  /** Authorization codes past their 60 seconds. */
  readonly authorizationCodes: number;
  /** Expired access and refresh tokens. */
  readonly tokens: number;
  /** Records of consent requests decided, once the requests expired. */
  readonly consentDecisions: number;
}

/** The credential stores a sweep empties of expired rows. */
export interface SweepAgentCredentialsDependencies {
  /** Authorization codes. */
  readonly codes: AgentAuthorizationCodeRepository;
  /** Stored tokens. */
  readonly tokens: AgentTokenRepository;
  /** Decided consent requests. */
  readonly consentDecisions: AgentConsentDecisions;
  /** The time of the sweep. */
  readonly clock: Clock;
}

/**
 * Deletes every expired short-lived credential row: authorization codes, tokens and the
 * records of decided consent requests. Nothing deleted here is still usable, so the sweep only keeps the tables small; every credential is also refused on its own expiry when presented.
 */
export class SweepAgentCredentialsUseCase {
  /**
   * @param deps - The credential stores and clock.
   */
  constructor(private readonly deps: SweepAgentCredentialsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many rows each store lost.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<AgentCredentialSweep> {
    const now = this.deps.clock.now();
    return {
      authorizationCodes: await this.deps.codes.expireBefore(now),
      tokens: await this.deps.tokens.expireBefore(now),
      consentDecisions: await this.deps.consentDecisions.expireBefore(now),
    };
  }
}
