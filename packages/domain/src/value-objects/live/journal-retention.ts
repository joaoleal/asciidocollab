/** How long after an agent's last request about a file its journal (and its "active" mark) is kept. */
export const AGENT_ACTIVITY_WINDOW_MS = 10 * 60 * 1000;

/** How long a person's typing is gathered into one open revision before it closes on its own. */
export const REVISION_COALESCE_MS = 1000;

/** What the retention rule looks at for one document. */
export interface JournalUse {
  /** True while the document's room is loaded in the collaboration server. */
  readonly roomLoaded: boolean;
  /**
   * The last time an agent used the file: a request about it, its edit session or a live stream on its
   * project, as the API reports them; null when none did.
   */
  readonly lastAgentActivityAt: Date | null;
}

/**
 * The retention rule of a document's revision journal: kept while its room is loaded or an agent used
 * the file in the last ten minutes; dropped otherwise, after which an agent's old version is too old and
 * it re-reads.
 *
 * @param use - Whether the room is loaded and when an agent last used the file.
 * @param now - The current time.
 * @returns True when the journal must be kept.
 */
export function journalRetained(use: JournalUse, now: Date): boolean {
  if (use.roomLoaded) return true;
  if (use.lastAgentActivityAt === null) return false;
  return now.getTime() - use.lastAgentActivityAt.getTime() < AGENT_ACTIVITY_WINDOW_MS;
}
