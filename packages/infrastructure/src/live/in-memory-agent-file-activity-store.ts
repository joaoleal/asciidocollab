import { AGENT_ACTIVITY_WINDOW_MS } from '@asciidocollab/domain';
import type { ActiveAgent, AgentFileActivityStore, AgentFileTouch, AgentGrantId, FileNodeId, LiveDocumentKey, ProjectId } from '@asciidocollab/domain';

/** One grant's last request about one file, or about a project as a whole. */
interface Entry {
  readonly touch: AgentFileTouch;
  readonly at: Date;
}

/**
 * Builds the key of a document.
 *
 * @param document - The live document.
 * @returns `<projectId>/<yjsStateId>`.
 */
function documentKey(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/**
 * Agent file activity in this collaboration process's memory, one entry per grant and file holding the
 * last request, and one per grant and project for requests that name no file. Lost on restart, like the
 * journals it keeps. Every method runs without awaiting, so requests recorded at once are never lost.
 */
export class InMemoryAgentFileActivityStore implements AgentFileActivityStore {
  private readonly entries = new Map<string, Entry>();

  /**
   * Records a request.
   *
   * @param touch - The project, grant, file and its document.
   * @param now - When it came.
   * @throws {Error} Never in practice.
   */
  async touch(touch: AgentFileTouch, now: Date): Promise<void> {
    this.entries.set(`${touch.grantId.value}/${touch.projectId.value}/${touch.fileNodeId?.value ?? ''}`, { touch, at: new Date(now) });
  }

  /**
   * Reads the last request about a document.
   *
   * @param document - The live document.
   * @returns Its time, or null.
   * @throws {Error} Never in practice.
   */
  async lastActivityAt(document: LiveDocumentKey): Promise<Date | null> {
    const key = documentKey(document);
    let last: Date | null = null;
    for (const { touch, at } of this.entries.values()) {
      if (touch.document === null || documentKey(touch.document) !== key) continue;
      if (last === null || at.getTime() > last.getTime()) last = at;
    }
    return last === null ? null : new Date(last);
  }

  /**
   * Tells whether an agent used a document within the activity window.
   *
   * @param document - The live document.
   * @param now - The current time.
   * @returns True within the window.
   * @throws {Error} Never in practice.
   */
  async isInUse(document: LiveDocumentKey, now: Date): Promise<boolean> {
    const last = await this.lastActivityAt(document);
    return last !== null && now.getTime() - last.getTime() < AGENT_ACTIVITY_WINDOW_MS;
  }

  /**
   * Lists the agents active in a project.
   *
   * @param projectId - Project whose recently active agents are listed.
   * @param now - The current time.
   * @returns One entry per grant, most recent first.
   * @throws {Error} Never in practice.
   */
  async activeAgents(projectId: ProjectId, now: Date): Promise<readonly ActiveAgent[]> {
    const byGrant = new Map<string, { grantId: AgentGrantId; uses: { file: FileNodeId | null; at: Date }[] }>();
    for (const { touch, at } of this.entries.values()) {
      if (!touch.projectId.equals(projectId) || now.getTime() - at.getTime() >= AGENT_ACTIVITY_WINDOW_MS) continue;
      const group = byGrant.get(touch.grantId.value) ?? { grantId: touch.grantId, uses: [] };
      group.uses.push({ file: touch.fileNodeId, at });
      byGrant.set(touch.grantId.value, group);
    }
    const agents: ActiveAgent[] = [];
    for (const { grantId, uses } of byGrant.values()) {
      const ordered = uses.toSorted((a, b) => b.at.getTime() - a.at.getTime());
      agents.push({ grantId, fileNodeIds: ordered.flatMap(({ file }) => (file === null ? [] : [file])), lastActivityAt: new Date(ordered[0]?.at ?? now) });
    }
    return agents.toSorted((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  }

  /**
   * Forgets requests older than a cutoff.
   *
   * @param cutoff - Requests before it are dropped.
   * @returns How many were dropped.
   * @throws {Error} Never in practice.
   */
  async expireBefore(cutoff: Date): Promise<number> {
    let dropped = 0;
    for (const [key, entry] of this.entries) {
      if (entry.at.getTime() < cutoff.getTime()) {
        this.entries.delete(key);
        dropped += 1;
      }
    }
    return dropped;
  }
}
