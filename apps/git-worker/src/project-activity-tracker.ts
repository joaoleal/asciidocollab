/**
 * Remembers which projects somebody currently has open, so the background remote refresh can fetch
 * those often and leave dormant repositories alone.
 *
 * "Open" is inferred from the internal RPC traffic this worker already serves: an open, visible
 * project tab re-reads its ahead/behind counts every few seconds, and each of those reads is recorded
 * here. Nothing is stored per user or per tab — one timestamp per project — so a project ten members
 * have open is exactly as active as one a single member has open, and the refresh it earns is the
 * same single fetch per interval.
 *
 * In-memory and per process. With several workers, only the one serving the API's RPC calls sees
 * these reads; a worker that sees none treats every repository as idle, which only ever slows that
 * worker's own refreshes down, never speeds anything up.
 */
export interface ProjectActivityTracker {
  /**
   * Records a read for `projectId` made on behalf of a member who has the project open.
   *
   * @param projectId - The project the read was for.
   */
  recordActivity(projectId: string): void;
  /**
   * Whether `projectId` was read within the activity window.
   *
   * @param projectId - The project to check.
   * @returns True while the project's most recent read is younger than the window.
   */
  isActive(projectId: string): boolean;
  /**
   * How many projects are currently remembered — exposed so tests can prove lapsed ones are dropped.
   *
   * @returns The number of remembered projects.
   */
  size(): number;
}

/** Options for {@link createProjectActivityTracker}. */
export interface ProjectActivityTrackerOptions {
  /** How long after its last read a project still counts as open. */
  activeWindowMs: number;
  /** Reads the current time in epoch milliseconds. Defaults to `Date.now`; overridden only by tests. */
  now?: () => number;
}

/**
 * Builds an in-memory {@link ProjectActivityTracker}. Lapsed entries are pruned whenever a read is
 * recorded, so memory stays proportional to the projects open within one window.
 *
 * @param options - The activity window and an optional clock.
 * @returns A tracker that answers "is this project open?" from reads recorded within the window.
 */
export function createProjectActivityTracker(options: ProjectActivityTrackerOptions): ProjectActivityTracker {
  const now = options.now ?? Date.now;
  const lastReadAt = new Map<string, number>();

  const lapsed = (readAt: number, at: number): boolean => at - readAt >= options.activeWindowMs;

  return {
    recordActivity(projectId) {
      const at = now();
      for (const [knownProjectId, readAt] of lastReadAt) {
        if (lapsed(readAt, at)) lastReadAt.delete(knownProjectId);
      }
      lastReadAt.set(projectId, at);
    },
    isActive(projectId) {
      const readAt = lastReadAt.get(projectId);
      return readAt !== undefined && !lapsed(readAt, now());
    },
    size() {
      return lastReadAt.size;
    },
  };
}
