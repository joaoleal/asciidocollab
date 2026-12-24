import type { PendingActionState } from '@asciidocollab/primitives';
import { ProjectId } from '../../value-objects/ids/project-id';

/** What an agent did to a file. */
export type AgentFileChangeKind = 'created' | 'replaced' | 'deleted' | 'moved';

/**
 * A change the people and agents watching a project are told about. A listener re-reads what it is
 * allowed to see from the identifiers. The words of a request and of a rejection travel too, for the
 * agent they are addressed to; whoever passes an event on to anyone else leaves them out.
 */
export type ProjectEvent =
  | {
      /** A file's text changed. */
      readonly type: 'content-changed';
      /** The changed file. */
      readonly fileNodeId: string;
    }
  | {
      /** A document's review items changed; null for a change across the whole project. */
      readonly type: 'review-items-changed';
      /** The document whose items changed, or null. */
      readonly documentId: string | null;
    }
  | {
      /** An agent's proposal, or one of its suggestions, changed state. */
      readonly type: 'proposal-changed';
      /** The proposal. */
      readonly proposalId: string;
      /** The grant the proposal came from, whose agent is told; null for a person's proposal. */
      readonly grantId: string | null;
      /** The suggestions whose state changed. */
      readonly suggestionIds: readonly string[];
      /** The reviewer's reason, on a rejection; null otherwise. */
      readonly reason: string | null;
    }
  | {
      /** A pending action was requested or decided. */
      readonly type: 'pending-action-changed';
      /** The action. */
      readonly pendingActionId: string;
      /** Its state now. */
      readonly state: PendingActionState;
      /** The grant whose agent asked for the action, the only agent told. */
      readonly grantId: string;
    }
  | {
      /** An editor sent an agent a request. */
      readonly type: 'agent-request';
      /** The request. */
      readonly requestId: string;
      /** The grant of the agent asked. */
      readonly grantId: string;
      /** The comment or task carrying the request: the thread the agent answers. */
      readonly threadId: string;
      /** Who asked, by display name only. */
      readonly from: { readonly displayName: string; readonly kind: 'person' | 'agent' };
      /** The request's text as written. */
      readonly text: string;
    }
  | {
      /** The project's agent policy changed, by an owner or because its git repository went away. */
      readonly type: 'agent-policy-changed';
    }
  | {
      /** An agent started or stopped working in the project, used another file, or lost access. */
      readonly type: 'agents-changed';
      /** The grant whose access its user changed: its open streams check what they may still carry. */
      readonly accessChangedGrantId?: string;
    }
  | {
      /** An agent created, replaced, deleted or moved a file, or a person accepted one it suggested; the tree is read again. */
      readonly type: 'agent-file-changed';
      /** What happened to the file. */
      readonly change: AgentFileChangeKind;
      /** The file. */
      readonly fileNodeId: string;
      /** The grant of the agent, whose name a person's view looks up; null once the grant is gone. */
      readonly grantId: string | null;
      /** Whether a person approved it first. */
      readonly approved: boolean;
    }
  | {
      /** Someone left the project or was removed from it; whoever listens there checks it still may. */
      readonly type: 'members-changed';
    };

/** Tells everyone watching a project about a change a use case made. */
export interface ProjectEventPublisher {
  /**
   * Publishes one event to the project's live listeners, browsers and agents alike; each listener
   * filters what its viewer may see. Delivery is best effort and never fails the use case.
   *
   * @param projectId - The project the change happened in.
   * @param event - What changed.
   */
  publish(projectId: ProjectId, event: ProjectEvent): void;
}
