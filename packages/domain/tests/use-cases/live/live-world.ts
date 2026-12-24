import type { LiveDocumentKey, RevisionAuthor } from '../../../src/ports/storage/collaborative-document-service';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { InMemoryClock } from '../../ports/time/in-memory-clock';
import { InMemoryAgentPresencePublisher } from '../../ports/live/in-memory-agent-presence-publisher';
import { InMemoryAgentFileActivityStore } from '../../ports/live/in-memory-agent-file-activity-store';
import { InMemoryLiveDocumentGateway } from '../../ports/live/in-memory-live-document-gateway';
import { InMemoryRevisionJournalStore } from '../../ports/live/in-memory-revision-journal-store';

/** The project every live test works in. */
export const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440050');

/** The document most live tests read and change. */
export const DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440051') };

/** A person typing. */
export const ALICE: RevisionAuthor = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440052'), grantId: null };

/** An agent acting for Alice. */
export const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440053');

/**
 * Builds the live side in memory: a clock, the journal, agent activity, a gateway and what people see of agents.
 *
 * @returns The stores, all empty.
 */
export function liveWorld() {
  return {
    clock: new InMemoryClock(),
    journal: new InMemoryRevisionJournalStore(),
    activity: new InMemoryAgentFileActivityStore(),
    gateway: new InMemoryLiveDocumentGateway(),
    publisher: new InMemoryAgentPresencePublisher(),
  };
}
