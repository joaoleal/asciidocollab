import { AUDIT_AGENT_PENDING_ACTION_EXPIRED } from '../../audit-actions';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import { recordPendingActionDecision, type PendingActionDecisionDependencies } from '../agent/decide-pending-action';
import { announcePendingAction } from '../agent/pending-action-events';

/** What a sweep of the undecided actions touches. */
export interface SweepPendingActionsDependencies extends Pick<PendingActionDecisionDependencies, 'events' | 'auditLog' | 'clock' | 'logger'> {
  /** The actions. */
  readonly pendingActions: Pick<PendingActionRepository, 'expireBefore'>;
}

/** Expires the actions nobody decided about within a day. */
export class SweepPendingActionsUseCase {
  /**
   * @param dependencies - The actions, and who learns of their end.
   */
  constructor(private readonly dependencies: SweepPendingActionsDependencies) {}

  /**
   * Runs one sweep.
   *
   * @returns How many actions expired.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<number> {
    const { pendingActions, events, clock } = this.dependencies;
    const expired = await pendingActions.expireBefore(clock.now());
    for (const action of expired) {
      announcePendingAction(events, action);
      await recordPendingActionDecision(this.dependencies, { action: AUDIT_AGENT_PENDING_ACTION_EXPIRED, actorId: null }, action);
    }
    return expired.length;
  }
}
