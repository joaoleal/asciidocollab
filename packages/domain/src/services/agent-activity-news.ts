import type { AgentGrantId } from '../value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../value-objects/ids/file-node-id';
import type { ProjectId } from '../value-objects/ids/project-id';
import { AGENT_ACTIVITY_WINDOW_MS } from '../value-objects/live/journal-retention';

/**
 * How often an agent that keeps doing the same thing is announced again. People's lists drop an agent ten
 * minutes after the last request they were told of, so they may drop it at most this much early.
 */
export const AGENT_ACTIVITY_REANNOUNCE_MS = 60_000;

/** What the people watching a project were last told of one agent. */
interface Told {
  /** When they were last told anything. */
  announcedAt: number;
  /** The agent's last request in the project, announced or not. */
  lastRequestAt: number;
  /** The files it used, each with its last request about it. */
  readonly files: Map<string, number>;
}

/**
 * Tells which agent requests change what people see of the agents in a project, so an agent repeating a
 * read does not make every open browser read the list again each time. Kept in this process, like the
 * listeners it saves work for.
 */
export class AgentActivityNews {
  private readonly told = new Map<string, Told>();
  private sweptAt = Number.NEGATIVE_INFINITY;

  /**
   * Notes one request and says whether it is worth telling: the agent was not active in the project, it
   * used a file it was not using, or the last word of it is a minute old.
   *
   * @param grantId - The grant the agent acts under.
   * @param projectId - Where it made the request.
   * @param fileNodeId - The file the request used, or null when it names none.
   * @param now - The time of the request.
   * @returns True when the project's listeners should be told.
   */
  isNews(grantId: AgentGrantId, projectId: ProjectId, fileNodeId: FileNodeId | null, now: Date): boolean {
    const at = now.getTime();
    this.sweep(at);
    const key = `${projectId.value}:${grantId.value}`;
    const known = this.told.get(key);
    const active = known !== undefined && at - known.lastRequestAt < AGENT_ACTIVITY_WINDOW_MS;
    const told: Told = active ? known : { announcedAt: Number.NEGATIVE_INFINITY, lastRequestAt: at, files: new Map() };
    const fileUsedAt = fileNodeId === null ? at : told.files.get(fileNodeId.value);
    const usingFile = fileUsedAt !== undefined && at - fileUsedAt < AGENT_ACTIVITY_WINDOW_MS;
    const news = !usingFile || at - told.announcedAt >= AGENT_ACTIVITY_REANNOUNCE_MS;
    told.lastRequestAt = at;
    if (fileNodeId !== null) told.files.set(fileNodeId.value, at);
    if (news) told.announcedAt = at;
    this.told.set(key, told);
    return news;
  }

  /**
   * Forgets, at most once a minute, everything older than the activity window.
   *
   * @param at - The current time in milliseconds.
   */
  private sweep(at: number): void {
    if (at - this.sweptAt < AGENT_ACTIVITY_REANNOUNCE_MS) return;
    this.sweptAt = at;
    for (const [key, told] of this.told) {
      if (at - told.lastRequestAt >= AGENT_ACTIVITY_WINDOW_MS) {
        this.told.delete(key);
        continue;
      }
      for (const [file, usedAt] of told.files) if (at - usedAt >= AGENT_ACTIVITY_WINDOW_MS) told.files.delete(file);
    }
  }
}
