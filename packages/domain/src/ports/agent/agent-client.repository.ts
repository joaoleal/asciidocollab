import { AgentClient } from '../../entities/agent/agent-client';
import { AgentClientId } from '../../value-objects/ids/agent-client-id';

/** How many requested programs may wait for an administrator at once. */
export interface ClientRequestLimits {
  /** Most requests one person may have waiting. */
  readonly perUser: number;
  /** Most requests the whole instance may have waiting. */
  readonly inInstance: number;
}

/** What became of a request: stored, not needed because the `clientId` is known, or refused because too many wait. */
export type ClientRequestOutcome = 'added' | 'exists' | 'limit';

/** Persistence for the agent applications the instance knows, whatever their state. */
export interface AgentClientRepository {
  /**
   * Inserts the client, or replaces the stored one with the same id.
   *
   * @param client - The client as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} If the public `clientId` is already taken by another client.
   */
  save(client: AgentClient): Promise<void>;

  /**
   * Inserts a client unless one with its public `clientId` exists, in any state. Atomic, so two servers starting at
   * once insert it once and neither fails.
   *
   * @param client - The client to insert.
   * @returns True when it was inserted, false when the `clientId` was known and nothing changed.
   * @throws {Error} Only on a storage failure.
   */
  add(client: AgentClient): Promise<boolean>;

  /**
   * Inserts a requested client unless its `clientId` is known or too many requests wait, as one atomic step, so
   * requests made at the same time never pass a limit together. A waiting request is a `PENDING` client that came
   * from an attempt to connect (`METADATA_DOCUMENT`).
   *
   * @param client - The pending client, naming the person who asked in `requestedByUserId`.
   * @param limits - How many requests may wait.
   * @returns Whether it was inserted, was known, or met a limit; a known client is `exists` even at a limit.
   * @throws {Error} Only on a storage failure.
   */
  addRequest(client: AgentClient, limits: ClientRequestLimits): Promise<ClientRequestOutcome>;

  /**
   * Changes a client as one atomic step: the change is computed from the client as it is stored now, so an
   * approval never undoes a removal made at the same time.
   *
   * @param id - The id grants reference.
   * @param apply - Computes the changed client from the stored one; it may run more than once, and what it
   *   throws reaches the caller with nothing stored.
   * @returns The client before and after, or null when none has this id.
   * @throws {Error} What `apply` throws, or on a storage failure.
   */
  change(id: AgentClientId, apply: (stored: AgentClient) => AgentClient): Promise<{ before: AgentClient; after: AgentClient } | null>;

  /**
   * Loads a client by its internal id.
   *
   * @param id - The id grants reference.
   * @returns The client, or null when none has this id.
   * @throws {Error} Only on a storage failure.
   */
  findById(id: AgentClientId): Promise<AgentClient | null>;

  /**
   * Loads a client by the public identifier an agent sends as `client_id`.
   *
   * @param clientId - The public identifier, matched exactly.
   * @returns The client, or null when none has this identifier.
   * @throws {Error} Only on a storage failure.
   */
  findByClientId(clientId: string): Promise<AgentClient | null>;

  /**
   * Lists every client for the instance administration, removed ones included.
   *
   * @returns The clients, newest first.
   * @throws {Error} Only on a storage failure.
   */
  listAll(): Promise<AgentClient[]>;
}
