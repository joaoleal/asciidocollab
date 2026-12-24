import type { ActiveAgent, AgentFileActivityStore, AgentFileTouch } from '../../../src/ports/live/agent-file-activity-store';
import type { LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';
import type { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import { AGENT_ACTIVITY_WINDOW_MS } from '../../../src/value-objects/live/journal-retention';

interface Entry {
  readonly touch: AgentFileTouch;
  readonly at: Date;
}

function documentKey(document: LiveDocumentKey): string {
  return `${document.projectId.value}/${document.yjsStateId.value}`;
}

/** Agent file activity in a `Map` keyed by grant and file id values, for domain tests. */
export class InMemoryAgentFileActivityStore implements AgentFileActivityStore {
  private readonly entries = new Map<string, Entry>();

  async touch(touch: AgentFileTouch, now: Date): Promise<void> {
    this.entries.set(`${touch.grantId.value}/${touch.projectId.value}/${touch.fileNodeId?.value ?? ''}`, { touch, at: new Date(now) });
  }

  async lastActivityAt(document: LiveDocumentKey): Promise<Date | null> {
    let last: Date | null = null;
    for (const { touch, at } of this.entries.values()) {
      if (touch.document === null || documentKey(touch.document) !== documentKey(document)) continue;
      if (last === null || at.getTime() > last.getTime()) last = at;
    }
    return last === null ? null : new Date(last);
  }

  async isInUse(document: LiveDocumentKey, now: Date): Promise<boolean> {
    const last = await this.lastActivityAt(document);
    return last !== null && now.getTime() - last.getTime() < AGENT_ACTIVITY_WINDOW_MS;
  }

  async activeAgents(projectId: ProjectId, now: Date): Promise<readonly ActiveAgent[]> {
    const byGrant = new Map<string, { grant: Entry['touch']['grantId']; uses: { file: FileNodeId | null; at: Date }[] }>();
    for (const { touch, at } of this.entries.values()) {
      if (!touch.projectId.equals(projectId) || now.getTime() - at.getTime() >= AGENT_ACTIVITY_WINDOW_MS) continue;
      const group = byGrant.get(touch.grantId.value) ?? { grant: touch.grantId, uses: [] };
      group.uses.push({ file: touch.fileNodeId, at });
      byGrant.set(touch.grantId.value, group);
    }
    return [...byGrant.values()]
      .map(({ grant, uses }) => {
        const ordered = uses.toSorted((a, b) => b.at.getTime() - a.at.getTime());
        return { grantId: grant, fileNodeIds: ordered.flatMap(({ file }) => (file === null ? [] : [file])), lastActivityAt: new Date(ordered[0].at) };
      })
      .toSorted((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  }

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
