import { randomUUID } from 'node:crypto';
import type { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentDeviceAuthorizationRepository } from '../../ports/agent/agent-device-authorization.repository';
import type { Clock } from '../../ports/time/clock';
import { hashCredential, newCredential, newUserCode, normaliseUserCode } from '../../services/agent-credentials';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import {
  authenticateClient,
  oauthFailure,
  parseAuthorizationDetails,
  parseResource,
  parseScopes,
  refuseUnauthorizedClient,
  refuseWhileAgentsOff,
} from './oauth-request';
import type { AgentServerAddresses, ClientCredentials } from './oauth-request';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** The parameters of `POST /oauth/device_authorization`. */
export interface StartDeviceAuthorizationCommand {
  /** How the client identified itself. */
  readonly credentials: ClientCredentials;
  /** `scope`, space separated. */
  readonly scope?: string;
  /** `resource`: the agent interface or the MCP server. */
  readonly resource?: string;
  /** `authorization_details`, as JSON text. */
  readonly authorizationDetails?: string;
}

/** The RFC 8628 device authorization response, before it is put on the wire. */
export interface StartedDeviceAuthorization {
  /** The secret the client polls with; stored only as a hash. */
  readonly deviceCode: string;
  /** The 8-character code the person types, as `XXXX-XXXX`. */
  readonly userCode: string;
  /** Where the person types it. */
  readonly verificationUri: string;
  /** The same page with the code filled in. */
  readonly verificationUriComplete: string;
  /** Seconds until both codes expire. */
  readonly expiresIn: number;
  /** Seconds the client must wait between polls. */
  readonly interval: number;
}

/** The stores, settings and lifetimes a device authorization needs. */
export interface StartDeviceAuthorizationDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Device authorizations, created here. */
  readonly devices: AgentDeviceAuthorizationRepository;
  /** Instance mode and maximum grant lifetime. */
  readonly settings: InstanceAgentSettings;
  /** The time of the request. */
  readonly clock: Clock;
  /** The public addresses: resources and the device page. */
  readonly addresses: AgentServerAddresses;
  /** How long the codes live and how often the client may poll. */
  readonly lifetimes: { readonly deviceCodeTtlMs: number; readonly devicePollIntervalSeconds: number };
}

/**
 * Starts the device flow (RFC 8628) for an agent without a browser: validates the client, scopes,
 * resource and authorization details as the code flow does, then issues a device code and a short user
 * code from an unambiguous alphabet, both stored only as hashes and expiring together.
 */
export class StartDeviceAuthorizationUseCase {
  /**
   * @param deps - Clients, device authorizations, settings, clock, addresses and lifetimes.
   */
  constructor(private readonly deps: StartDeviceAuthorizationDependencies) {}

  /**
   * Starts the authorization.
   *
   * @param command - The request parameters.
   * @returns The codes to hand to the client, or the OAuth error or instance refusal to answer.
   * @throws {Error} Only on a storage failure.
   */
  async execute(command: StartDeviceAuthorizationCommand): Promise<Result<StartedDeviceAuthorization, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const client = await authenticateClient(this.deps.clients, command.credentials);
    if (!client.success) return client;
    const unauthorized = refuseUnauthorizedClient(client.value, 'device_code');
    if (unauthorized !== null) return { success: false, error: unauthorized };
    const audience = parseResource(command.resource, this.deps.addresses);
    if (!audience.success) return audience;
    const scopes = parseScopes(command.scope);
    if (!scopes.success) return scopes;
    const details = parseAuthorizationDetails(command.authorizationDetails);
    if (!details.success) return details;
    const defaults = await this.deps.settings.defaults();
    const maxLifetimeMs = defaults.maxGrantLifetimeDays * DAY_MS;
    if (details.value.expiresInSeconds !== null && details.value.expiresInSeconds * 1000 > maxLifetimeMs) {
      return oauthFailure('invalid_authorization_details', "expires_in is longer than the instance's maximum grant lifetime.");
    }
    const deviceCode = newCredential();
    const userCode = newUserCode();
    const { deviceCodeTtlMs, devicePollIntervalSeconds } = this.deps.lifetimes;
    await this.deps.devices.save({
      id: randomUUID(),
      deviceCodeHash: hashCredential(deviceCode),
      // Hashed as the device page normalises what a person types, so `abcd efgh` finds `ABCD-EFGH`.
      userCodeHash: hashCredential(normaliseUserCode(userCode) ?? userCode),
      agentClientId: client.value.id,
      requested: {
        scopes: scopes.value,
        projectIds: details.value.projectIds,
        pathPatterns: details.value.pathPatterns,
        expiresInSeconds: details.value.expiresInSeconds,
        resource: audience.value,
      },
      state: 'PENDING',
      approvedGrantId: null,
      expiresAt: new Date(this.deps.clock.now().getTime() + deviceCodeTtlMs),
      lastPolledAt: null,
      interval: devicePollIntervalSeconds,
    });
    const complete = new URL(this.deps.addresses.verificationUri);
    complete.searchParams.set('user_code', userCode);
    return {
      success: true,
      value: {
        deviceCode,
        userCode,
        verificationUri: this.deps.addresses.verificationUri,
        verificationUriComplete: complete.href,
        expiresIn: Math.floor(deviceCodeTtlMs / 1000),
        interval: devicePollIntervalSeconds,
      },
    };
  }
}
