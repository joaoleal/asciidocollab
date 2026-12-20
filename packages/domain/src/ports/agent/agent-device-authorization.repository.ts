import type { AgentDeviceAuthorizationState, AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';

/** What a headless agent asked for when it started a device authorization. */
export interface AgentDeviceRequest {
  /** The scopes requested. */
  readonly scopes: readonly AgentScope[];
  /** The projects requested; empty when the agent left the choice to the user. */
  readonly projectIds: readonly ProjectId[];
  /** The path patterns requested; empty for every path. */
  readonly pathPatterns: readonly string[];
  /** The longest lifetime requested, in seconds, or null for the instance's maximum. */
  readonly expiresInSeconds: number | null;
  /** The interface the tokens will be valid for. */
  readonly resource: AgentTokenAudience;
}

/** One device authorization, its two codes stored as hashes. */
export interface AgentDeviceAuthorizationRecord {
  /** Row id; the consent page refers to the request by it. */
  readonly id: string;
  /** Hex SHA-256 of the device code the agent polls with. */
  readonly deviceCodeHash: string;
  /** Hex SHA-256 of the normalised user code the person types. */
  readonly userCodeHash: string;
  /** The client that asked. */
  readonly agentClientId: AgentClientId;
  /** What it asked for. */
  readonly requested: AgentDeviceRequest;
  /** Lifecycle state. */
  readonly state: AgentDeviceAuthorizationState;
  /** The grant the person's approval created; null until approved. */
  readonly approvedGrantId: AgentGrantId | null;
  /** When both codes stop working (10 minutes after issue). */
  readonly expiresAt: Date;
  /** When the agent last polled; null before its first poll. */
  readonly lastPolledAt: Date | null;
  /** Seconds the agent must wait between polls. */
  readonly interval: number;
}

/** What a poll's pacing check found. */
export type DevicePollPacing = 'ok' | 'too_fast' | 'unknown';

/**
 * Device authorizations (RFC 8628). The state changes that can race are atomic by contract, whichever
 * API process each caller runs in: `approveOnce` and `deny` move only a `PENDING`, unexpired request;
 * `recordPoll` lets exactly one of two polls inside one interval through; `consumeApproved` hands an
 * approved request's tokens out exactly once.
 */
export interface AgentDeviceAuthorizationRepository {
  /**
   * Stores a newly started request.
   *
   * @param authorization - The request's record.
   * @returns Resolves once stored.
   * @throws {Error} If either hash is already stored, or on a storage failure.
   */
  save(authorization: AgentDeviceAuthorizationRecord): Promise<void>;

  /**
   * Loads a request by its id.
   *
   * @param id - The request id.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  findById(id: string): Promise<AgentDeviceAuthorizationRecord | null>;

  /**
   * Loads a request by the hash of the device code the agent polls with.
   *
   * @param deviceCodeHash - Hex SHA-256 of the device code.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  findByDeviceCodeHash(deviceCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null>;

  /**
   * Loads a request by the hash of the user code a person typed.
   *
   * @param userCodeHash - Hex SHA-256 of the normalised user code.
   * @returns The request, or null.
   * @throws {Error} Only on a storage failure.
   */
  findByUserCodeHash(userCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null>;

  /**
   * Approves a pending, unexpired request with the grant the person's consent created.
   *
   * @param id - The request id.
   * @param grantId - The grant created.
   * @param at - When; a request expiring at or before it stays as it was.
   * @returns True when this call approved it.
   * @throws {Error} Only on a storage failure.
   */
  approveOnce(id: string, grantId: AgentGrantId, at: Date): Promise<boolean>;

  /**
   * Denies a pending, unexpired request.
   *
   * @param id - The request id.
   * @param at - When.
   * @returns True when this call denied it.
   * @throws {Error} Only on a storage failure.
   */
  deny(id: string, at: Date): Promise<boolean>;

  /**
   * Records a poll unless the previous one was less than the request's interval ago.
   *
   * @param id - The request id.
   * @param at - When the agent polled.
   * @returns `ok` when recorded, `too_fast` when the agent must slow down, `unknown` for no such request.
   * @throws {Error} Only on a storage failure.
   */
  recordPoll(id: string, at: Date): Promise<DevicePollPacing>;

  /**
   * Removes an approved request, so its tokens are issued once.
   *
   * @param id - The request id.
   * @returns True when this call removed it.
   * @throws {Error} Only on a storage failure.
   */
  consumeApproved(id: string): Promise<boolean>;

  /**
   * Forgets every request that has expired.
   *
   * @param at - The sweep's current time; requests expiring at or before it go.
   * @returns How many were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
