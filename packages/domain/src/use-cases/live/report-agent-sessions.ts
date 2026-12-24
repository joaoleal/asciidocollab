import type { CollaborativeDocumentUnavailableError } from '../../errors/content/collaborative-document-unavailable';
import { DeadlineExceededError } from '../../errors/content/deadline-exceeded';
import type { ChangesSince, SessionDocumentChanges, SessionToReport } from '../../ports/storage/collaborative-document-service';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import type { ReadChangesSinceUseCase } from './read-changes-since';
import type { UpdateAgentPresenceUseCase } from './update-agent-presence';

/** What reporting to an agent uses. */
export interface ReportAgentSessionsDependencies {
  /** Renews what people see of the sessions, and their claims. */
  readonly updatePresence: Pick<UpdateAgentPresenceUseCase, 'renew'>;
  /** Reads what others changed. */
  readonly readChanges: Pick<ReadChangesSinceUseCase, 'executeForSessions'>;
  /** Decides whether the deadline passed. */
  readonly clock: Clock;
}

/**
 * Answers an agent's request in one go for all its open edit sessions: each is renewed, with its
 * claims while its agent may claim, and for each of its documents the agent hears what others changed since
 * it last saw it. A document that several sessions saw at the same version is read once.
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
   * @param deadline - After which nothing is done and no further document is read.
   * @returns One entry per document asked about; or that the deadline passed, or "unavailable".
   * @throws {Error} When a document cannot be loaded, or on a storage failure.
   */
  async execute(
    sessions: readonly SessionToReport[],
    deadline: Date,
  ): Promise<Result<readonly SessionDocumentChanges[], DeadlineExceededError | CollaborativeDocumentUnavailableError>> {
    const late = (): boolean => this.deps.clock.now().getTime() > deadline.getTime();
    if (late()) return { success: false, error: new DeadlineExceededError() };
    for (const { projectId, sessionId, presence, mayClaim } of sessions) {
      await this.deps.updatePresence.renew(projectId, sessionId, presence, mayClaim);
    }
    const asked = sessions.flatMap(({ projectId, sessionId, presence, seen }) => seen.map((document) => ({ projectId, sessionId, grantId: presence.grantId, ...document })));
    const together = Map.groupBy(asked, ({ projectId, yjsStateId, version, grantId }) => [projectId.value, yjsStateId.value, version, grantId.value].join(' '));
    const found = new Map<(typeof asked)[number], ChangesSince>();
    for (const askers of together.values()) {
      if (late()) return { success: false, error: new DeadlineExceededError() };
      const [{ projectId, yjsStateId, version, grantId }] = askers;
      const question = { excludeGrantId: grantId, withText: false };
      const read = await this.deps.readChanges.executeForSessions({ projectId, yjsStateId }, version, question, askers.map(({ sessionId }) => sessionId));
      if (!read.success) return read;
      for (const [index, asker] of askers.entries()) found.set(asker, read.value[index]);
    }
    const value = asked.flatMap((asker) => {
      const changes = found.get(asker);
      return changes === undefined ? [] : [{ sessionId: asker.sessionId, yjsStateId: asker.yjsStateId, changes }];
    });
    return { success: true, value };
  }
}
