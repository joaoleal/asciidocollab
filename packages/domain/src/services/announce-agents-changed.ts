import type { AgentGrant } from '../entities/agent/agent-grant';
import type { ProjectEventPublisher } from '../ports/events/project-event-publisher';

/**
 * Tells the people in every project the grants still cover that its agents changed, each project once.
 * Call it wherever a grant's state changes: an agent without an open stream gives no other sign, so the
 * project header, the file tree and the project cards would keep showing what was true before.
 *
 * @param events - Reaches the projects' listeners.
 * @param grants - The grants as now stored.
 */
export function announceAgentsChanged(events: ProjectEventPublisher, grants: readonly AgentGrant[]): void {
  const projectIds = new Map(grants.flatMap((grant) => grant.liveProjectIds()).map((projectId) => [projectId.value, projectId]));
  for (const projectId of projectIds.values()) events.publish(projectId, { type: 'agents-changed' });
}
