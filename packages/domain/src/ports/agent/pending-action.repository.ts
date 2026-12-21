import { PendingAction } from '../../entities/agent/pending-action';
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

/**
 * Persistence for agent actions waiting for a decision. The state changes that can race (a decision
 * against a cancellation, an expiry or another decision) are compare-and-set operations by contract:
 * of two racing callers exactly one wins, whichever API process each runs in.
 */
export interface PendingActionRepository {
  /**
   * Inserts a new action unless its agent has as many waiting as it may. Counting and inserting are one
   * atomic step, so requests made at the same moment never get past the limit together.
   *
   * @param action - A new, undecided action; its creation time is when the others are counted.
   * @param openLimit - How many `PENDING`, unexpired actions its grant may have, in all projects together.
   * @returns True when it was stored; false when the limit stands in the way.
   * @throws {Error} Only on a storage failure.
   */
  create(action: PendingAction, openLimit: number): Promise<boolean>;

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
   * Lists a project's actions still waiting for a decision.
   *
   * @param projectId - The project whose review list is built.
   * @returns The `PENDING` actions, oldest first.
   * @throws {Error} Only on a storage failure.
   */
  listOpenForProject(projectId: ProjectId): Promise<PendingAction[]>;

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
