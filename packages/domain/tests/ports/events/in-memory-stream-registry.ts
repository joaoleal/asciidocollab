import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';
import {
  AgentStreamEntry,
  AgentStreamSelector,
  StreamRegistry,
  streamMatches,
} from '../../../src/ports/events/stream-registry';

/** In-memory `StreamRegistry`; `tryRegister` counts and adds without an `await`, so it is atomic on one event loop. */
export class InMemoryStreamRegistry implements StreamRegistry {
  private readonly entries = new Map<string, AgentStreamEntry>();

  tryRegister(entry: AgentStreamEntry, cap: number): boolean {
    const open = [...this.entries.values()].filter((other) => other.grantId.equals(entry.grantId)).length;
    if (open >= cap) return false;
    this.entries.set(entry.id, entry);
    return true;
  }

  unregister(id: string): void {
    this.entries.delete(id);
  }

  close(selector: AgentStreamSelector, reason: AgentRefusalReason): number {
    const matched = [...this.entries.values()].filter((entry) => streamMatches(entry, selector));
    for (const entry of matched) {
      this.entries.delete(entry.id);
      entry.close(reason);
    }
    return matched.length;
  }

  grantsStreaming(projectId: ProjectId): AgentGrantId[] {
    const grants: AgentGrantId[] = [];
    for (const entry of this.entries.values()) {
      if (entry.projectId.equals(projectId) && !grants.some((grantId) => grantId.equals(entry.grantId))) grants.push(entry.grantId);
    }
    return grants;
  }

  /** @returns The ids of the open streams, for assertions. */
  openIds(): string[] {
    return [...this.entries.keys()];
  }
}
