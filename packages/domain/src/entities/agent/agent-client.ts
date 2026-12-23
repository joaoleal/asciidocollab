import {
  isAgentClientCreationRoute,
  isAgentClientGrantType,
  isAgentClientState,
} from '@asciidocollab/primitives';
import type { AgentClientCreationRoute, AgentClientGrantType, AgentClientState } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { UserId } from '../../value-objects/ids/user-id';
import { Timestamps } from '../../value-objects/common/timestamps';
import { hasInvisibleCharacters } from '../../value-objects/agent/plain-text';

/** Public client identifier: what an agent sends as `client_id`. */
const CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

/** Longest display name, in characters. */
export const AGENT_CLIENT_NAME_MAX_LENGTH = 60;

/**
 * Hosts a plain-`http` redirect may name: the loopback addresses of RFC 8252 and `localhost`, which the
 * MCP authorization specification allows and native assistants register. Compared with the parsed host
 * as a whole, so `localhost.example.com` or `127.0.0.1.nip.io` never pass.
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Highest TCP port a loopback redirect may carry. */
const MAX_PORT = 65_535;

/** The fields an agent client is created or loaded from; enumerated fields arrive unchecked. */
export interface AgentClientData {
  /** Internal identifier, referenced by grants. */
  readonly id: AgentClientId;
  /** Public identifier the agent sends as `client_id`. */
  readonly clientId: string;
  /** Display name, shown as plain text on consent and in lists. */
  readonly name: string;
  /** The administrator or self-registering user who registered it, if any is still known. */
  readonly ownerUserId: UserId | null;
  /** Redirect URIs matched exactly at authorization; loopback ones may vary only in port. */
  readonly redirectUris: readonly string[];
  /** OAuth grant types it may use. */
  readonly grantTypes: readonly string[];
  /** Hash of the secret for a confidential client; null for a public one. */
  readonly secretHash: string | null;
  /** Lifecycle state. */
  readonly state: string;
  /** How it was registered. */
  readonly createdVia: string;
}

/**
 * Parses a URL, answering null for anything a URL parser refuses.
 *
 * @param value - The candidate URL.
 * @returns The parsed URL, or null.
 */
function parseUrl(value: string): URL | null {
  return URL.canParse(value) ? new URL(value) : null;
}

/**
 * Tells whether a registered redirect URI is acceptable: canonical, with no fragment, wildcard or user
 * information, and either `https` or plain `http` to a loopback host (`127.0.0.1`, `[::1]` or `localhost`).
 *
 * @param value - The redirect URI as registered.
 * @returns True when it may be registered.
 */
function isRegistrableRedirectUri(value: string): boolean {
  const url = parseUrl(value);
  if (url === null || url.href !== value) return false;
  if (value.includes('#') || value.includes('*') || url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return url.hostname !== '';
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Tells whether a requested redirect URI matches a portless loopback registration with a port added,
 * which RFC 8252 requires because a native agent picks its port when it starts. Everything but the
 * port must be character-for-character the registration.
 *
 * @param registered - A canonical portless loopback registration such as `http://127.0.0.1/cb` or `http://localhost/cb`.
 * @param requested - The redirect URI the agent sent.
 * @returns True when `requested` is `registered` with a valid port inserted after the host.
 */
function matchesLoopbackWithPort(registered: string, requested: string): boolean {
  const url = new URL(registered);
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.port !== '') return false;
  const prefix = `http://${url.hostname}`;
  const rest = registered.slice(prefix.length);
  if (!requested.startsWith(`${prefix}:`) || !requested.endsWith(rest)) return false;
  const port = requested.slice(prefix.length + 1, requested.length - rest.length);
  if (!/^[1-9]\d{0,4}$/.test(port)) return false;
  return Number(port) <= MAX_PORT;
}

/**
 * An agent application the instance allows. Instances are immutable; every transition returns a new
 * instance. Only an instance administrator moves a client between states.
 *
 * @invariant `clientId` matches `[A-Za-z0-9._-]{8,64}`.
 * @invariant `name` is 1 to 60 characters of plain text with no control character and no invisible formatting character (zero-width characters, direction marks and overrides).
 * @invariant Every redirect URI is canonical, fragment-free, wildcard-free and free of user information, and is `https` or `http` to `127.0.0.1`, `[::1]` or `localhost`.
 * @invariant A client that may use the authorization code grant has at least one redirect URI.
 * @invariant `grantTypes` is non-empty.
 * @invariant `REMOVED` is terminal.
 */
export class AgentClient {
  private constructor(
    /** Internal identifier, referenced by grants. */
    public readonly id: AgentClientId,
    /** Public identifier the agent sends as `client_id`. */
    public readonly clientId: string,
    /** Display name, shown as plain text. */
    public readonly name: string,
    /** The administrator or self-registering user who registered it, if still known. */
    public readonly ownerUserId: UserId | null,
    /** Redirect URIs matched exactly at authorization. */
    public readonly redirectUris: readonly string[],
    /** OAuth grant types it may use. */
    public readonly grantTypes: readonly AgentClientGrantType[],
    /** Hash of the secret for a confidential client; null for a public one. */
    public readonly secretHash: string | null,
    /** Lifecycle state. */
    public readonly state: AgentClientState,
    /** How it was registered. */
    public readonly createdVia: AgentClientCreationRoute,
    private readonly timestamps: Timestamps,
  ) {}

  /**
   * Validates the fields and builds a client, both for a new registration and when loading a stored one.
   *
   * @param data - The client's fields; enumerated ones are checked against their closed sets.
   * @param timestamps - Creation and last-change times; defaults to now.
   * @returns The validated client.
   * @throws {ValidationError} If any field breaks an invariant listed on the class.
   */
  static create(data: AgentClientData, timestamps: Timestamps = new Timestamps()): AgentClient {
    if (!CLIENT_ID_PATTERN.test(data.clientId)) {
      throw new ValidationError('An agent client id must be 8 to 64 letters, digits, dots, underscores or hyphens');
    }
    const name = data.name.trim();
    if (name.length === 0 || name.length > AGENT_CLIENT_NAME_MAX_LENGTH || hasInvisibleCharacters(name)) {
      throw new ValidationError('An agent client name must be 1 to 60 characters of plain text');
    }
    const grantTypes: AgentClientGrantType[] = [];
    for (const grantType of data.grantTypes) {
      if (!isAgentClientGrantType(grantType)) throw new ValidationError(`Unknown agent client grant type: ${grantType}`);
      if (!grantTypes.includes(grantType)) grantTypes.push(grantType);
    }
    if (grantTypes.length === 0) throw new ValidationError('An agent client needs at least one grant type');
    for (const uri of data.redirectUris) {
      if (!isRegistrableRedirectUri(uri)) {
        throw new ValidationError('A redirect URI must be canonical https, or http to 127.0.0.1, [::1] or localhost, with no fragment or user information');
      }
    }
    if (grantTypes.includes('authorization_code') && data.redirectUris.length === 0) {
      throw new ValidationError('A client using the authorization code grant needs a redirect URI');
    }
    if (data.secretHash !== null && data.secretHash.length === 0) {
      throw new ValidationError('A confidential client needs a non-empty secret hash');
    }
    if (!isAgentClientState(data.state)) throw new ValidationError(`Unknown agent client state: ${data.state}`);
    if (!isAgentClientCreationRoute(data.createdVia)) {
      throw new ValidationError(`Unknown agent client creation route: ${data.createdVia}`);
    }
    return new AgentClient(
      data.id,
      data.clientId,
      name,
      data.ownerUserId,
      [...data.redirectUris],
      grantTypes,
      data.secretHash,
      data.state,
      data.createdVia,
      timestamps,
    );
  }

  /** @returns When the client was registered (a defensive copy). */
  get createdAt(): Date {
    return this.timestamps.createdAt;
  }

  /** @returns When the client last changed state (a defensive copy). */
  get updatedAt(): Date {
    return this.timestamps.updatedAt;
  }

  /**
   * Tells whether tokens of this client may be issued and honoured.
   *
   * @returns True only while the client is `APPROVED`.
   */
  isUsable(): boolean {
    return this.state === 'APPROVED';
  }

  /**
   * Tells whether the client authenticates with a secret at the token endpoint.
   *
   * @returns True when a secret hash is stored.
   */
  isConfidential(): boolean {
    return this.secretHash !== null;
  }

  /**
   * Checks a redirect URI sent at authorization against the registered list: an exact string match,
   * except that a loopback registration without a port accepts the same URI with any port.
   *
   * @param requested - The `redirect_uri` the agent sent.
   * @returns True when the agent may be redirected there.
   */
  allowsRedirectUri(requested: string): boolean {
    return this.redirectUris.some((registered) => registered === requested || matchesLoopbackWithPort(registered, requested));
  }

  /**
   * Lets a pending client be granted.
   *
   * @param at - When the administrator approved it.
   * @returns The client, `APPROVED`.
   * @throws {AgentStateTransitionError} Unless the client is `PENDING`.
   */
  approve(at: Date): AgentClient {
    return this.transition(['PENDING'], 'APPROVED', at);
  }

  /**
   * Stops an approved client: its tokens are refused and its streams closed by the caller.
   *
   * @param at - When the administrator suspended it.
   * @returns The client, `SUSPENDED`.
   * @throws {AgentStateTransitionError} Unless the client is `APPROVED`.
   */
  suspend(at: Date): AgentClient {
    return this.transition(['APPROVED'], 'SUSPENDED', at);
  }

  /**
   * Lets a suspended client be used again; its unrevoked grants apply once more.
   *
   * @param at - When the administrator reinstated it.
   * @returns The client, `APPROVED`.
   * @throws {AgentStateTransitionError} Unless the client is `SUSPENDED`.
   */
  reinstate(at: Date): AgentClient {
    return this.transition(['SUSPENDED'], 'APPROVED', at);
  }

  /**
   * Removes the client for good; the caller revokes every grant of it.
   *
   * @param at - When the administrator removed it.
   * @returns The client, `REMOVED`.
   * @throws {AgentStateTransitionError} If the client is already `REMOVED`.
   */
  remove(at: Date): AgentClient {
    return this.transition(['PENDING', 'APPROVED', 'SUSPENDED'], 'REMOVED', at);
  }

  private transition(from: readonly AgentClientState[], to: AgentClientState, at: Date): AgentClient {
    if (!from.includes(this.state)) {
      throw new AgentStateTransitionError(`An agent client cannot move from ${this.state} to ${to}`);
    }
    return new AgentClient(
      this.id,
      this.clientId,
      this.name,
      this.ownerUserId,
      this.redirectUris,
      this.grantTypes,
      this.secretHash,
      to,
      this.createdVia,
      new Timestamps(this.createdAt, at),
    );
  }
}
