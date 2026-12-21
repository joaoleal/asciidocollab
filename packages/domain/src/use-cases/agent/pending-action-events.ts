import type { PendingAction } from '../../entities/agent/pending-action';
import type { ProjectEventPublisher } from '../../ports/events/project-event-publisher';

/**
 * Tells a project's readers, and the agent that asked, where a pending action stands now.
 *
 * @param events - Reaches the project's browsers and agents.
 * @param action - The action in the state it was just given.
 */
export function announcePendingAction(events: ProjectEventPublisher, action: PendingAction): void {
  events.publish(action.projectId, {
    type: 'pending-action-changed',
    pendingActionId: action.id.value,
    state: action.state,
    grantId: action.grantId.value,
  });
}
