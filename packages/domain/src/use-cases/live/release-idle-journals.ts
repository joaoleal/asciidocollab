import type { AgentFileActivityStore } from '../../ports/live/agent-file-activity-store';
import type { LiveDocumentGateway } from '../../ports/live/live-document-gateway';
import type { RevisionJournalStore } from '../../ports/live/revision-journal-store';
import type { Clock } from '../../ports/time/clock';
import { AGENT_ACTIVITY_WINDOW_MS, journalRetained } from '../../value-objects/live/journal-retention';

/** What one run released. */
export interface ReleasedJournals {
  /** Journals dropped. */
  readonly journals: number;
  /** Agent activity entries past the window, dropped. */
  readonly activity: number;
}

/** The live stores a release run reads and empties. */
export interface ReleaseIdleJournalsDependencies {
  /** The revision journal. */
  readonly journal: RevisionJournalStore;
  /** Agent file activity. */
  readonly activity: AgentFileActivityStore;
  /** Says which rooms are loaded. */
  readonly gateway: LiveDocumentGateway;
  /** The time of the run. */
  readonly clock: Clock;
}

/**
 * Drops the revision journal of every document whose room is not loaded and that no agent used in the
 * last ten minutes, then forgets agent activity older than that. An agent holding an older version is
 * then told to re-read; nothing is guessed. Run on a timer by the collaboration server.
 */
export class ReleaseIdleJournalsUseCase {
  /**
   * @param deps - The journal, the activity store, the gateway and the clock.
   */
  constructor(private readonly deps: ReleaseIdleJournalsDependencies) {}

  /**
   * Runs one release.
   *
   * @returns How many journals and activity entries were dropped.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<ReleasedJournals> {
    const now = this.deps.clock.now();
    let journals = 0;
    for (const document of await this.deps.journal.journaled()) {
      const retained = journalRetained(
        { roomLoaded: await this.deps.gateway.isLoaded(document), lastAgentActivityAt: await this.deps.activity.lastActivityAt(document) },
        now,
      );
      if (retained) continue;
      await this.deps.journal.discard(document);
      journals += 1;
    }
    const activity = await this.deps.activity.expireBefore(new Date(now.getTime() - AGENT_ACTIVITY_WINDOW_MS));
    return { journals, activity };
  }
}
