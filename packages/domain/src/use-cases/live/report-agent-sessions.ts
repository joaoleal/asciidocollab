import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { SessionDocumentChanges, SessionToReport } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import type { ReadChangesSinceUseCase } from './read-changes-since';
import type { UpdateAgentPresenceUseCase } from './update-agent-presence';

/** What reporting to an agent uses. */
export interface ReportAgentSessionsDependencies {
  /** Renews what people see of the sessions, and their claims. */
  readonly updatePresence: Pick<UpdateAgentPresenceUseCase, 'renew'>;
  /** Reads what others changed. */
  readonly readChanges: Pick<ReadChangesSinceUseCase, 'execute'>;
  /** Decides whether the deadline passed. */
  readonly clock: Clock;
}

/**
 * Answers an agent's request in one go for all its open edit sessions: each is renewed, with its claims while its agent may claim, and
 * for each of its documents the agent hears what others changed since it last saw it.
 */
export class ReportAgentSessionsUseCase {
  /**
   * @param deps - The presence and changes use cases, and the clock.
   */
  constructor(private readonly deps: ReportAgentSessionsDependencies) {}

  /**
   * Renews the sessions and reads the changes.
   *
   * @param sessions - The agent's open sessions with the versions it last saw.
   * @param deadline - After which nothing is done.
   * @returns One entry per document asked about; or that the deadline passed, or "unavailable".
   * @throws {Error} When a document cannot be loaded, or on a storage failure.
   */
  async execute(
    sessions: readonly SessionToReport[],
    deadline: Date,
  ): Promise<Result<readonly SessionDocumentChanges[], DeadlineExceededError | CollaborativeDocumentUnavailableError>> {
    if (this.deps.clock.now().getTime() > deadline.getTime()) return { success: false, error: new DeadlineExceededError() };
    for (const { projectId, sessionId, presence, mayClaim } of sessions) {
      await this.deps.updatePresence.renew(projectId, sessionId, presence, mayClaim);
    }
    const reported: SessionDocumentChanges[] = [];
    for (const { projectId, sessionId, presence, seen } of sessions) {
      for (const { yjsStateId, version } of seen) {
        const asker = { excludeGrantId: presence.grantId, sessionId, withText: false };
        const changes = await this.deps.readChanges.execute({ projectId, yjsStateId }, version, asker);
        if (!changes.success) return changes;
        reported.push({ sessionId, yjsStateId, changes: changes.value });
      }
    }
    return { success: true, value: reported };
  }
}
