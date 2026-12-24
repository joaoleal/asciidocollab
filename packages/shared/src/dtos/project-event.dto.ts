import type { PendingActionState } from '@asciidocollab/primitives';
import type { FileTreeEventDto } from './file-tree-event.dto';

/**
 * Emitted via SSE when a file's content changes (a live collaborative edit or a
 * persisted save). A bare identifier only — it carries no document content; the
 * client re-fetches through the existing live-aware content endpoint on receipt.
 */
export interface ContentChangedEventDto {
  /** Discriminator identifying this as a content-change signal. */
  type: 'content-changed';
  /** Unique identifier of the file node whose content changed. */
  fileNodeId: string;
}

/**
 * Emitted via SSE when the project's designated main file setting changes. A
 * project-setting change (not a file-content edit), so every open document must
 * re-resolve its inherited context against the new anchor.
 */
export interface MainFileChangedEventDto {
  /** Discriminator identifying this as a main-file-setting change. */
  type: 'main-file-changed';
  /** Unique identifier of the new main file node, or null when the main file is cleared. */
  mainFileNodeId: string | null;
}

/**
 * Emitted via SSE when a document's review items (comments/tasks) change — an
 * item was created, replied to, resolved, reacted to, edited, or deleted. A bare
 * identifier only; the client re-fetches the affected document's items and
 * re-resolves their anchors against the live Y.Text on receipt.
 */
export interface ReviewItemsChangedEventDto {
  /** Discriminator identifying this as a review-items change signal. */
  type: 'review-items-changed';
  /**
   * The document whose review items changed, or `null` for a project-wide change that touches every
   * document at once (the owner clearing all review items across the project). A consumer scoped to one
   * document refetches when the id matches or is null, and the cross-document panel refetches on either.
   */
  documentId: string | null;
}

/**
 * Emitted via SSE when a git operation may have rewritten the project's files in one go: a pull, a
 * branch switch, a discard, an undo, or a settled conflict. It deliberately names no file. Such an
 * operation can touch hundreds of them, so the client re-reads the whole tree (and the git state
 * shown beside it) once instead of applying one structural event per file.
 */
export interface TreeChangedEventDto {
  /** Discriminator identifying this as a whole-tree change signal. */
  type: 'tree-changed';
}

/**
 * Emitted via SSE when someone committed or amended a commit. No file changed, only what git knows
 * about them, so the client re-reads the git status and the per-file badges but not the tree.
 */
export interface GitStateChangedEventDto {
  /** Discriminator identifying this as a git-only state change. */
  type: 'git-state-changed';
}

/** Emitted via SSE when an agent's proposal, or one of its suggestions, changed state. */
export interface ProposalChangedEventDto {
  /** Discriminator identifying this as a proposal change. */
  type: 'proposal-changed';
  /** The proposal; the client re-reads the review list. */
  proposalId: string;
  /** The grant the proposal came from, or null for a person's; only that grant's agent is told. */
  grantId: string | null;
  /** The suggestions whose state changed. */
  suggestionIds: string[];
}

/** Emitted via SSE when an agent's pending action was requested or decided. */
export interface PendingActionChangedEventDto {
  /** Discriminator identifying this as a pending-action change. */
  type: 'pending-action-changed';
  /** The action; the client re-reads the review list. */
  pendingActionId: string;
  /** The action's state now. */
  state: PendingActionState;
  /** The grant whose agent asked for the action; only that grant's agent is told. */
  grantId: string;
}

/** Emitted via SSE when an editor sent an agent a request in the project; the client re-reads the thread for its text. */
export interface AgentRequestEventDto {
  /** Discriminator identifying this as an agent request. */
  type: 'agent-request';
  /** The request. */
  requestId: string;
  /** The grant of the agent asked; only its streams act on the request. */
  grantId: string;
  /** The comment or task carrying the request. */
  threadId: string;
}

/** Emitted via SSE when the project's agent policy changed; the header re-reads it. */
export interface AgentPolicyChangedEventDto {
  /** Discriminator identifying this as an agent policy change. */
  type: 'agent-policy-changed';
}

/**
 * Emitted via SSE when an agent started or stopped working in the project, or used another file; the
 * header list, the file tree marks and the project card re-read the active agents.
 */
export interface AgentsChangedEventDto {
  /** Discriminator identifying this as a change to the project's active agents. */
  type: 'agents-changed';
}

/**
 * Emitted via SSE when an agent created, replaced, deleted or moved a file, or a person accepted
 * one it suggested. Ids only: the client re-reads the tree and what it keeps of the project's files, and a view with the file open names the agent from the project's agent list.
 */
export interface AgentFileWriteEventDto {
  /** Discriminator identifying this as an agent's file write. */
  type: 'agent-file-changed';
  /** What happened to the file. */
  change: 'created' | 'replaced' | 'deleted' | 'moved';
  /** The file. */
  fileNodeId: string;
  /** The grant of the agent it comes from, or null once the grant is gone. */
  grantId: string | null;
  /** Whether a person approved the write first. */
  approved: boolean;
}

/**
 * Emitted via SSE when someone left the project or was removed from it. It names nobody; a removed
 * member's own stream ends.
 */
export interface MembersChangedEventDto {
  /** Discriminator identifying this as a change to the project's members. */
  type: 'members-changed';
}

/**
 * The discriminated union of every event carried by the per-project SSE stream
 * (`GET /projects/:projectId/events`). Consumers discriminate on `type`: existing
 * structural changes ({@link FileTreeEventDto}), content changes
 * ({@link ContentChangedEventDto}), main-file-setting changes
 * ({@link MainFileChangedEventDto}), review-item changes
 * ({@link ReviewItemsChangedEventDto}), whole-tree changes ({@link TreeChangedEventDto}), and
 * git-only changes ({@link GitStateChangedEventDto}), and the agent changes (proposals, pending actions,
 * requests, the agent policy, the active agents) and {@link MembersChangedEventDto} share one transport.
 * An event names what changed and carries none of the text people or agents wrote.
 */
export type ProjectEventDto =
  | FileTreeEventDto
  | ContentChangedEventDto
  | MainFileChangedEventDto
  | ReviewItemsChangedEventDto
  | TreeChangedEventDto
  | GitStateChangedEventDto
  | ProposalChangedEventDto
  | PendingActionChangedEventDto
  | AgentRequestEventDto
  | AgentPolicyChangedEventDto
  | AgentsChangedEventDto
  | AgentFileWriteEventDto
  | MembersChangedEventDto;
