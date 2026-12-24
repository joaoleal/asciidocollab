import { AUDIT_AGENT_PENDING_ACTION_APPROVED, AUDIT_AGENT_PENDING_ACTION_EXPIRED } from '../../audit-actions';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import { recordPendingActionDecision, releaseStaged, type PendingActionDecisionDependencies } from '../agent/decide-pending-action';
import { announcePendingAction } from '../agent/pending-action-events';
import { ACCEPT_SETTLE_GRACE_MS } from './sweep-suggestions';

/** What an approved action says when the process that ran it ended before the outcome was known. */
const NOT_CONFIRMED = 'The server stopped before the change was confirmed, so it may have been made. Check the file; it is not tried again.';

/** What a sweep of the agents' requests touches. */
export interface SweepPendingActionsDependencies extends Pick<PendingActionDecisionDependencies, 'events' | 'auditLog' | 'clock' | 'logger' | 'staged'> {
  /** The actions. */
  readonly pendingActions: Pick<PendingActionRepository, 'expireBefore' | 'failUnsettled'>;
  /** How long the live side may take to answer an approved change, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** What one sweep ended. */
export interface PendingActionSweep {
  /** Actions nobody decided about within a day. */
  readonly expired: number;
  /** Approved actions whose process ended before their outcome was stored. */
  readonly unsettled: number;
}

/**
 * Ends the actions nobody decided about within a day, and approved ones left behind by a process that
 * died while it ran them. Whether such a change was made cannot be told, so it is never run again: that
 * could make it twice.
 */
export class SweepPendingActionsUseCase {
  /**
   * @param dependencies - The actions, and who learns of their end.
   */
  constructor(private readonly dependencies: SweepPendingActionsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many actions it ended, by why.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<PendingActionSweep> {
    const { pendingActions, events, clock, collabDeadlineMs } = this.dependencies;
    const now = clock.now();
    const expired = await pendingActions.expireBefore(now);
    for (const action of expired) {
      await releaseStaged(this.dependencies.staged, action);
      announcePendingAction(events, action);
      await recordPendingActionDecision(this.dependencies, { action: AUDIT_AGENT_PENDING_ACTION_EXPIRED, actorId: null }, action);
    }
    const unsettled = await pendingActions.failUnsettled(new Date(now.getTime() - collabDeadlineMs - ACCEPT_SETTLE_GRACE_MS), NOT_CONFIRMED);
    for (const action of unsettled) {
      await releaseStaged(this.dependencies.staged, action);
      announcePendingAction(events, action);
      // The approval itself was never recorded: that happens with the outcome.
      const decision = { action: AUDIT_AGENT_PENDING_ACTION_APPROVED, actorId: action.decidedById };
      await recordPendingActionDecision(this.dependencies, decision, action, { outcome: action.state, reason: action.failureReason });
    }
    return { expired: expired.length, unsettled: unsettled.length };
  }
}
