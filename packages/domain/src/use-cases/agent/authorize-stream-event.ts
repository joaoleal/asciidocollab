import type { PendingActionState } from '@asciidocollab/primitives';
import type { ProjectEvent } from '../../ports/events/project-event-publisher';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { pathAllowedByPatterns } from '../../value-objects/agent/path-pattern';
import { DocumentId } from '../../value-objects/ids/document-id';
import { FileNodeId } from '../../value-objects/ids/file-node-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentPath } from './agent-read-support';
import type { AgentStreamAccess } from './recheck-stream';

/** One event as an agent's stream carries it, with only what the grant may see. */
export type AgentStreamEvent =
  | {
      /** A file inside the grant's paths changed. */
      readonly name: 'file-changed';
      /** The file. */
      readonly fileId: string;
      /** Its project path. */
      readonly path: string;
    }
  | {
      /** Review items of a file inside the grant's paths, or of the whole project, changed. */
      readonly name: 'review-changed';
      /** The file, or null for a change across the project. */
      readonly fileId: string | null;
    }
  | {
      /** One of this grant's proposals changed state. */
      readonly name: 'proposal-changed';
      /** The proposal. */
      readonly proposalId: string;
      /** The suggestions whose state changed. */
      readonly suggestionIds: readonly string[];
      /** The reviewer's reason, on a rejection. */
      readonly reason: string | null;
    }
  | {
      /** One of this grant's pending actions changed state. */
      readonly name: 'pending-action-changed';
      /** The action. */
      readonly pendingActionId: string;
      /** Its state now. */
      readonly state: PendingActionState;
    }
  | {
      /** A member asked this grant's agent for something. */
      readonly name: 'request';
      /** The request. */
      readonly requestId: string;
      /** The comment or task carrying it. */
      readonly threadId: string;
      /** Who asked. */
      readonly from: { readonly displayName: string; readonly kind: 'person' | 'agent' };
      /** What they wrote. */
      readonly text: string;
    };

/** A valid UUID, so an id from an event never makes an id object throw. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Decides which project events an agent's stream carries, and in what form. It uses the access the
 * stream's last authorization found (refreshed by the periodic re-check), so a busy project does not
 * cost a full authorization per event: file and review changes only inside the grant's path patterns
 * and only with the matching read scope; proposal, pending-action and request events only for the
 * grant they belong to. Everything else stays with the browsers.
 */
export class AuthorizeStreamEventUseCase {
  /**
   * @param dependencies - The file tree and documents, to find a changed file's path.
   * @param dependencies.fileNodes - Files, by id.
   * @param dependencies.documents - Documents, to find a document's file.
   */
  constructor(
    private readonly dependencies: {
      readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
      readonly documents: Pick<DocumentRepository, 'findById'>;
    },
  ) {}

  /**
   * Filters one event for one stream.
   *
   * @param access - What the stream may carry.
   * @param projectId - The project the stream watches.
   * @param event - The event published in the project.
   * @returns The event as the agent sees it, or null when the agent is not told.
   * @throws {Error} Only on a storage failure.
   */
  async execute(access: AgentStreamAccess, projectId: ProjectId, event: ProjectEvent): Promise<AgentStreamEvent | null> {
    const grantId = access.grant.id.value;
    switch (event.type) {
      case 'content-changed': {
        if (!access.files) return null;
        const path = await this.filePath(projectId, event.fileNodeId, access);
        return path === null ? null : { name: 'file-changed', fileId: event.fileNodeId, path };
      }
      case 'review-items-changed': {
        if (!access.review) return null;
        if (event.documentId === null) return { name: 'review-changed', fileId: null };
        if (!UUID.test(event.documentId)) return null;
        const document = await this.dependencies.documents.findById(DocumentId.create(event.documentId));
        if (document === null) return null;
        const fileId = document.fileNodeId.value;
        return (await this.filePath(projectId, fileId, access)) === null ? null : { name: 'review-changed', fileId };
      }
      case 'proposal-changed': {
        if (event.grantId !== grantId) return null;
        return { name: 'proposal-changed', proposalId: event.proposalId, suggestionIds: event.suggestionIds, reason: event.reason };
      }
      case 'pending-action-changed': {
        if (event.grantId !== grantId) return null;
        return { name: 'pending-action-changed', pendingActionId: event.pendingActionId, state: event.state };
      }
      case 'agent-request': {
        if (event.grantId !== grantId) return null;
        return { name: 'request', requestId: event.requestId, threadId: event.threadId, from: event.from, text: event.text };
      }
      case 'agent-policy-changed':
      case 'agents-changed':
      case 'agent-file-changed':
      case 'members-changed': {
        return null;
      }
    }
  }

  /**
   * Finds a file's project path when the grant's patterns cover it.
   *
   * @param projectId - The stream's project.
   * @param fileNodeId - The file the event names.
   * @param access - The grant's path patterns.
   * @returns The path, or null for a missing file, another project's file or one outside the patterns.
   */
  private async filePath(projectId: ProjectId, fileNodeId: string, access: AgentStreamAccess): Promise<string | null> {
    if (!UUID.test(fileNodeId)) return null;
    const node = await this.dependencies.fileNodes.findById(FileNodeId.create(fileNodeId));
    if (node === null || node.type.value !== 'file' || !node.projectId.equals(projectId)) return null;
    const path = agentPath(node);
    return pathAllowedByPatterns(access.grant.pathPatterns, path) ? path : null;
  }
}
