import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentDeviceAuthorizationRepository } from '../../ports/agent/agent-device-authorization.repository';
import type { AgentGrantRepository } from '../../ports/agent/agent-grant.repository';
import type { Clock } from '../../ports/time/clock';
import { hashCredential } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import type { RequestContext } from '../../types/request-context';
import type { IssueAgentTokensUseCase, IssuedAgentTokens } from './issue-agent-tokens';
import { authenticateClient, oauthFailure, refuseUnauthorizedClient, refuseWhileAgentsOff } from './oauth-request';
import type { ClientCredentials } from './oauth-request';

/** A token request with `grant_type=urn:ietf:params:oauth:grant-type:device_code`. */
export interface PollDeviceTokenCommand {
  /** How the client identified itself. */
  readonly credentials: ClientCredentials;
  /** The `device_code` parameter. */
  readonly deviceCode: string;
  /** Thumbprint of the key the request's verified DPoP proof was signed with. */
  readonly jkt: string;
  /** Request origin, for the audit. */
  readonly context?: RequestContext;
}

/** The stores and services a device poll touches. */
export interface PollDeviceTokenDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Device authorizations. */
  readonly devices: AgentDeviceAuthorizationRepository;
  /** The grant an approval created. */
  readonly grants: AgentGrantRepository;
  /** Issues the tokens once approved. */
  readonly issueTokens: IssueAgentTokensUseCase;
  /** Instance mode. */
  readonly settings: InstanceAgentSettings;
  /** The time of the poll. */
  readonly clock: Clock;
}

/**
 * Answers a device client's poll (RFC 8628 §3.5): `slow_down` when it polls faster than its interval,
 * `authorization_pending` while the person has not decided, `access_denied` once denied,
 * `expired_token` once the codes expired, and tokens exactly once after approval.
 */
export class PollDeviceTokenUseCase {
  /**
   * @param deps - Clients, device authorizations, grants, issuing, settings and clock.
   */
  constructor(private readonly deps: PollDeviceTokenDependencies) {}

  /**
   * Answers the poll.
   *
   * @param command - The token request.
   * @returns The tokens, or the OAuth answer or instance refusal.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: PollDeviceTokenCommand): Promise<Result<IssuedAgentTokens, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = await authenticateClient(this.deps.clients, command.credentials);
    if (!client.success) return client;
    const unauthorized = refuseUnauthorizedClient(client.value, 'device_code');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    const invalid = oauthFailure<IssuedAgentTokens>('invalid_grant', 'The device code is invalid.');
    const now = this.deps.clock.now();
    const device = await this.deps.devices.findByDeviceCodeHash(hashCredential(command.deviceCode));
    if (device === null || !device.agentClientId.equals(client.value.id)) return invalid;
    if (device.state === 'EXPIRED' || device.expiresAt.getTime() <= now.getTime()) {
      return oauthFailure('expired_token', 'The device code has expired.');
    }
    const pacing = await this.deps.devices.recordPoll(device.id, now);
    if (pacing === 'unknown') return invalid;
    if (pacing === 'too_fast') return oauthFailure('slow_down', 'Poll less often.');
    if (device.state === 'PENDING') return oauthFailure('authorization_pending', 'The person has not decided yet.');
    if (device.state === 'DENIED') return oauthFailure('access_denied', 'The person denied the request.');
    if (device.approvedGrantId === null || !(await this.deps.devices.consumeApproved(device.id))) return invalid;
    const grant = await this.deps.grants.findById(device.approvedGrantId);
    if (grant === null || !grant.isUsableAt(now)) return invalid;
    const tokens = await this.deps.issueTokens.execute({
      grant,
      client: client.value,
      audience: device.requested.resource,
      jkt: command.jkt,
      ...(command.context === undefined ? {} : { context: command.context }),
    });
    return { success: true, value: tokens };
  }
}
