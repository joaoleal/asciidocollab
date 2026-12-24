import {
  isAgentClientCreationRoute,
  isAgentClientGrantType,
  isAgentClientState,
} from '@asciidocollab/primitives';
import type { AgentClientCreationRoute, AgentClientGrantType, AgentClientIdentity, AgentClientState } from '@asciidocollab/primitives';
import { ValidationError } from '../../errors/common/validation-error';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';
import { UserId } from '../../value-objects/ids/user-id';
import { Timestamps } from '../../value-objects/common/timestamps';
import { ClientIdPage } from '../../value-objects/agent/client-id-page';
import { hasInvisibleCharacters } from '../../value-objects/agent/plain-text';
import { isRegistrableReturnAddress, returnAddressMatches, returnPlaces } from '../../value-objects/agent/return-address';

/** Public client identifier: what an agent sends as `client_id`. */
const CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

/** Longest display name, in characters. */
export const AGENT_CLIENT_NAME_MAX_LENGTH = 60;

/** Age at which the stored copy of an ID page is read again, in ms (24 hours). */
export const CLIENT_PAGE_MAX_AGE_MS = 86_400_000;

/** Shortest time between two automatic reads of one ID page, in ms, so a page that fails is not asked at every sign-in. */
export const CLIENT_PAGE_RETRY_MS = 600_000;

/** The fields an agent client is created or loaded from; enumerated fields arrive unchecked. */
export interface AgentClientData {
  /** Internal identifier, referenced by grants. */
  readonly id: AgentClientId;
  /** What the agent sends as `client_id`: a plain id, or the address of its ID page. */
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
  /** The person whose attempt to connect asked for the program; null when nobody's did. */
  readonly requestedByUserId?: UserId | null;
  /** When an administrator last read the ID page; null when none has. */
  readonly reviewedAt?: Date | null;
  /** When the ID page was last read successfully; null when it never was. */
  readonly fetchedAt?: Date | null;
  /** When an automatic read of the ID page was last started; null when none was. */
  readonly fetchTriedAt?: Date | null;
  /** Whether the ID page says something an administrator has not reviewed; false by default. */
  readonly changedSinceReview?: boolean;
}

/** What an ID page says, as the entity stores it. */
export interface AgentClientPageContent {
  /** Name to show. */
  readonly name: string;
  /** Registrable return addresses, at least one. */
  readonly redirectUris: readonly string[];
}

/** Whether two lists hold the same entries in the same order. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index]);
}

/**
 * An agent application the instance allows. Instances are immutable; every transition returns a new
 * instance. Only an instance administrator moves a client between states.
 *
 * @invariant `clientId` matches `[A-Za-z0-9._-]{8,64}`, or is an ID-page address.
 * @invariant Only a preconfigured or requested client has an ID page, a requested one always does, and none with a page has a secret.
 * @invariant `name` is 1 to 60 characters of plain text with no control character and no invisible formatting character (zero-width characters, direction marks and overrides).
 * @invariant Every redirect URI is canonical, fragment-free, wildcard-free and free of user information, and is `https` or `http` to `127.0.0.1`, `[::1]` or `localhost`.
 * @invariant A client that may use the authorization code grant has at least one redirect URI, unless its ID page was never read; such a client is never `APPROVED`.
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
    /** The ID page that identifies the program; null for a client known by a plain id. */
    public readonly idPage: ClientIdPage | null,
    /** The person whose attempt to connect asked for the program, if any. */
    public readonly requestedByUserId: UserId | null,
    /** When an administrator last read the ID page. */
    public readonly reviewedAt: Date | null,
    /** When the ID page was last read successfully. */
    public readonly fetchedAt: Date | null,
    /** When an automatic read of the ID page was last started. */
    public readonly fetchTriedAt: Date | null,
    /** Whether the ID page says something an administrator has not reviewed. */
    public readonly changedSinceReview: boolean,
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
    const idPage = ClientIdPage.parse(data.clientId);
    if (idPage === null && !CLIENT_ID_PATTERN.test(data.clientId)) {
      throw new ValidationError(
        'An agent client id must be 8 to 64 letters, digits, dots, underscores or hyphens, or the https address of an ID page',
      );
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
      if (!isRegistrableReturnAddress(uri)) {
        throw new ValidationError('A redirect URI must be canonical https, or http to 127.0.0.1, [::1] or localhost, with no fragment or user information');
      }
    }
    const unread = idPage !== null && data.redirectUris.length === 0;
    if (unread && data.state === 'APPROVED') throw new ValidationError('A client whose ID page was never read cannot be approved');
    if (!unread && grantTypes.includes('authorization_code') && data.redirectUris.length === 0) {
      throw new ValidationError('A client using the authorization code grant needs a redirect URI');
    }
    if (data.secretHash !== null && data.secretHash.length === 0) {
      throw new ValidationError('A confidential client needs a non-empty secret hash');
    }
    if (!isAgentClientState(data.state)) throw new ValidationError(`Unknown agent client state: ${data.state}`);
    if (!isAgentClientCreationRoute(data.createdVia)) {
      throw new ValidationError(`Unknown agent client creation route: ${data.createdVia}`);
    }
    if (idPage === null ? data.createdVia === 'METADATA_DOCUMENT' : ['ADMIN', 'DYNAMIC_REGISTRATION'].includes(data.createdVia)) {
      throw new ValidationError('A requested client has an ID page, and an added or self-registered one has none');
    }
    if (idPage !== null && data.secretHash !== null) throw new ValidationError('A client with an ID page has no secret');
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
      idPage,
      data.requestedByUserId ?? null,
      data.reviewedAt ?? null,
      data.fetchedAt ?? null,
      data.fetchTriedAt ?? null,
      data.changedSinceReview ?? false,
      timestamps,
    );
  }

  /** @returns `verified` when the program's own ID page vouches for it, else `claimed`. */
  get identity(): AgentClientIdentity {
    return this.idPage === null ? 'claimed' : 'verified';
  }

  /** @returns When the client was registered (a defensive copy). */
  get createdAt(): Date {
    return this.timestamps.createdAt;
  }

  /** @returns When the client last changed in a way an administrator sees (a defensive copy). */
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
   * Tells whether an ID page exists that nobody has read, so there is no return address to approve.
   *
   * @returns True until an administrator's review succeeds.
   */
  isUnread(): boolean {
    return this.idPage !== null && this.redirectUris.length === 0;
  }

  /**
   * Checks a redirect URI sent at authorization against the registered list: an exact string match,
   * except that the port of a loopback address is ignored.
   *
   * @param requested - The `redirect_uri` the agent sent.
   * @returns True when the agent may be redirected there.
   */
  allowsRedirectUri(requested: string): boolean {
    return this.redirectUris.some((registered) => returnAddressMatches(registered, requested));
  }

  /**
   * Lets a pending client be granted.
   *
   * @param at - When the administrator approved it.
   * @returns The client, `APPROVED`.
   * @throws {AgentStateTransitionError} Unless the client is `PENDING` and its ID page, if it has one, was read.
   */
  approve(at: Date): AgentClient {
    if (this.state === 'PENDING' && this.isUnread()) {
      throw new AgentStateTransitionError("Review the program's ID page before you approve it");
    }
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

  /**
   * Stores what an administrator's review read from the ID page. An approved or suspended client whose name or return
   * places changed waits for approval again, because nobody has agreed to the new values yet; reinstating a suspended
   * one would otherwise let them in unseen.
   *
   * @param content - What the page says now.
   * @param at - When it was read.
   * @returns The client with the page's values.
   * @throws {AgentStateTransitionError} If the client has no ID page or was removed.
   */
  review(content: AgentClientPageContent, at: Date): AgentClient {
    if (this.idPage === null) throw new AgentStateTransitionError('This program has no ID page to review');
    if (this.state === 'REMOVED') throw new AgentStateTransitionError('A removed agent client cannot be reviewed');
    const state = this.differsFrom(content) ? 'PENDING' : this.state;
    const seen = { reviewedAt: at, fetchedAt: at, fetchTriedAt: at, changedSinceReview: false };
    return this.with({ name: content.name, redirectUris: content.redirectUris, state, ...seen }, this.nextVersion(at));
  }

  /**
   * Claims the automatic read of an ID page whose copy is old, so that of several sign-ins only one reads it.
   *
   * @param at - When the read would start.
   * @returns The client with the attempt noted, or null when no read is due: it is not approved, has no page, its copy
   *   is fresh, or another read started a short time ago.
   */
  claimPageRead(at: Date): AgentClient | null {
    if (this.idPage === null || !this.isUsable()) return null;
    if (this.fetchedAt !== null && at.getTime() - this.fetchedAt.getTime() <= CLIENT_PAGE_MAX_AGE_MS) return null;
    if (this.fetchTriedAt !== null && at.getTime() - this.fetchTriedAt.getTime() < CLIENT_PAGE_RETRY_MS) return null;
    return this.with({ fetchTriedAt: at }, this.updatedAt);
  }

  /**
   * Takes in an automatic read of the ID page. New ports and paths on the same hosts are used at once; a new name or
   * a new host or scheme is only flagged, and the stored copy stays in use until an administrator reviews it.
   *
   * @param content - What the page says now.
   * @param at - When it was read.
   * @returns The client, unchanged when it is no longer approved or was read since.
   */
  refresh(content: AgentClientPageContent, at: Date): AgentClient {
    if (!this.isUsable() || (this.fetchedAt !== null && this.fetchedAt.getTime() >= at.getTime())) return this;
    const changedSinceReview = this.differsFrom(content);
    const redirectUris = changedSinceReview ? this.redirectUris : content.redirectUris;
    const visible = changedSinceReview !== this.changedSinceReview || !sameList(redirectUris, this.redirectUris);
    return this.with({ redirectUris, fetchedAt: at, changedSinceReview }, visible ? this.nextVersion(at) : this.updatedAt);
  }

  /** Whether a page names the program differently, or sends access to another host or by another scheme. */
  private differsFrom(content: AgentClientPageContent): boolean {
    return content.name !== this.name || !sameList(returnPlaces(content.redirectUris), returnPlaces(this.redirectUris));
  }

  /** A change time later than the last one, so two versions an administrator could be shown never look the same. */
  private nextVersion(at: Date): Date {
    return new Date(Math.max(at.getTime(), this.updatedAt.getTime() + 1));
  }

  private transition(from: readonly AgentClientState[], to: AgentClientState, at: Date): AgentClient {
    if (!from.includes(this.state)) {
      throw new AgentStateTransitionError(`An agent client cannot move from ${this.state} to ${to}`);
    }
    return this.with({ state: to }, at);
  }

  private with(change: Partial<AgentClientData>, updatedAt: Date): AgentClient {
    const current: AgentClientData = {
      id: this.id,
      clientId: this.clientId,
      name: this.name,
      ownerUserId: this.ownerUserId,
      redirectUris: this.redirectUris,
      grantTypes: this.grantTypes,
      secretHash: this.secretHash,
      state: this.state,
      createdVia: this.createdVia,
      requestedByUserId: this.requestedByUserId,
      reviewedAt: this.reviewedAt,
      fetchedAt: this.fetchedAt,
      fetchTriedAt: this.fetchTriedAt,
      changedSinceReview: this.changedSinceReview,
    };
    return AgentClient.create({ ...current, ...change }, new Timestamps(this.createdAt, updatedAt));
  }
}
