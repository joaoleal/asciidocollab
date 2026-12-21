import { PendingAction } from '../../entities/agent/pending-action';
import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import { PendingActionId } from '../../value-objects/ids/pending-action-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/** A person's decision on a pending action. */
export interface PendingActionDecision {
  /** The state the decision moves the action to. */
  readonly state: 'APPROVED' | 'REJECTED';
  /** Who decided. */
  readonly by: UserId;
  /** When; an action whose expiry is at or before this cannot be decided. */
  readonly at: Date;
}

/** How much one agent may have waiting for a decision at once, in all its projects together. */
export interface WaitingLimits {
  /** How many `PENDING`, unexpired actions. */
  readonly count: number;
  /** How many bytes they may store together (see `PendingAction.storedBytes`); one action always fits. */
  readonly bytes: number;
}

/** What an open action is ordered and told apart by, without its text. */
export interface PendingActionKey {
  /** The action. */
  readonly id: PendingActionId;
  /** The agent that asked. */
  readonly grantId: AgentGrantId;
  /** When it asked. */
  readonly createdAt: Date;
}

/** Everything a person reads about an action; the request it would replay stays in the store. */
export type PendingActionSummary = Pick<
  PendingAction,
  'id' | 'projectId' | 'grantId' | 'requestedById' | 'kind' | 'effects' | 'state' | 'failureReason' | 'createdAt' | 'expiresAt'
>;

/** Which open actions are asked about. */
export interface OpenActionFilter {
  /** Only this agent's; null for every agent's. */
  readonly grantId: AgentGrantId | null;
  /** Only those whose request names this file as `fileNodeId` or in `fileNodeIds`; null for every file. */
  readonly fileNodeId: FileNodeId | null;
}

/**
 * Persistence for agent actions waiting for a decision. The state changes that can race (a decision
 * against a cancellation, an expiry or another decision) are compare-and-set operations by contract:
 * of two racing callers exactly one wins, whichever API process each runs in.
 */
export interface PendingActionRepository {
  /**
   * Inserts a new action unless its agent has as many waiting as it may. Counting and inserting are one
   * atomic step, so requests made at the same moment never get past a limit together.
   *
   * @param action - A new, undecided action; its creation time is when the others are counted.
   * @param limits - How much its grant may have waiting.
   * @returns True when it was stored; false when a limit stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  create(action: PendingAction, limits: WaitingLimits): Promise<boolean>;

  /**
   * Replaces the stored action; used for recording the outcome (`APPLIED` or `FAILED`) of an action this
   * caller claimed. An outcome that arrives after `failUnsettled` gave up on it replaces the guess.
   *
   * @param action - The action as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  save(action: PendingAction): Promise<void>;

  /**
   * Loads an action within its project.
   *
   * @param projectId - The project the caller is acting in; an action of another project is not found.
   * @param id - The action.
   * @returns The action, or null.
   * @throws {Error} Only on a storage failure.
   */
  findById(projectId: ProjectId, id: PendingActionId): Promise<PendingAction | null>;

  /**
   * Counts a project's actions still waiting for a decision.
   *
   * @param projectId - Whose review list is counted.
   * @returns How many are `PENDING`.
   * @throws {Error} Only on a storage failure.
   */
  countOpenForProject(projectId: ProjectId): Promise<number>;

  /**
   * Lists a project's actions still waiting for a decision, without loading what they say.
   *
   * @param projectId - The project whose review list is built.
   * @param filter - Which of them.
   * @returns The `PENDING` ones, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  listOpenKeys(projectId: ProjectId, filter: OpenActionFilter): Promise<PendingActionKey[]>;

  /**
   * Loads what a person reads about some actions, in any state.
   *
   * @param projectId - The project the caller acts in; actions of another are left out.
   * @param ids - The actions.
   * @returns Those that exist, in no particular order.
   * @throws {Error} Only on a storage failure.
   */
  findSummaries(projectId: ProjectId, ids: readonly PendingActionId[]): Promise<PendingActionSummary[]>;

  /**
   * Records a decision only if the action is still `PENDING` and unexpired at the decision time, as
   * one atomic compare-and-set: of a decision racing a cancellation, an expiry or another decision,
   * exactly one takes effect.
   *
   * @param projectId - The project the decider acts in.
   * @param id - The action.
   * @param decision - The target state, the decider and the time.
   * @returns The action as decided, or null when it was missing, no longer `PENDING`, or expired.
   * @throws {Error} Only on a storage failure.
   */
  claimForDecision(projectId: ProjectId, id: PendingActionId, decision: PendingActionDecision): Promise<PendingAction | null>;

  /**
   * Cancels every `PENDING` action of a project, because the project stopped allowing agents. Atomic
   * per action against `claimForDecision`.
   *
   * @param projectId - The project that went disabled.
   * @returns The actions this call cancelled.
   * @throws {Error} Only on a storage failure.
   */
  cancelPendingForProject(projectId: ProjectId): Promise<PendingAction[]>;

  /**
   * Expires every `PENDING` action whose expiry is at or before a time. Atomic per action against
   * `claimForDecision`.
   *
   * @param at - The sweep's current time.
   * @returns The actions this call expired.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<PendingAction[]>;

  /**
   * Ends every `APPROVED` action decided at or before a time as `FAILED`: the process that ran it is gone,
   * and nobody can tell whether the change was made. Each action is ended by one call only.
   *
   * @param approvedBefore - The latest decision time of an action that is given up on.
   * @param reason - What each action says about its end.
   * @returns The actions this call ended.
   * @throws {Error} Only on a storage failure.
   */
  failUnsettled(approvedBefore: Date, reason: string): Promise<PendingAction[]>;
}
