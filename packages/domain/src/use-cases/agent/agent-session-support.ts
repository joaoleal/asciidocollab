import type { AgentEditSession } from '../../entities/agent/agent-edit-session';
import type { AgentGrant } from '../../entities/agent/agent-grant';
import type { FileNode } from '../../entities/file-node';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { AgentEditSessionRepository } from '../../ports/agent/agent-edit-session.repository';
import type { DocumentRepository } from '../../ports/file-tree/document.repository';
import type { AgentSessionPresence, CollaborativeWriteError } from '../../ports/storage/collaborative-document-service';
import type { UserRepository } from '../../ports/user/user.repository';
import type { Result } from '../../types/result';
import type { YjsStateId } from '../../value-objects/ids/yjs-state-id';
import { agentNameOf } from './agent-edit-support';
import type { AgentReadDependencies } from './agent-read-support';

/** The stores and services agents' edit sessions touch. */
export interface AgentSessionDependencies extends AgentReadDependencies {
  /** The open sessions. */
  readonly sessions: AgentEditSessionRepository;
  /** Text files' live documents, also of many files at once. */
  readonly documents: Pick<DocumentRepository, 'findByFileNodeId' | 'findByFileNodeIds'>;
  /** The agent's name, as people see it. */
  readonly clients: Pick<AgentClientRepository, 'findById'>;
  /** Display names of the people agents work for. */
  readonly users: Pick<UserRepository, 'findById'>;
  /** How long the live side may take over what the agent asked for, in milliseconds. */
  readonly collabDeadlineMs: number;
}

/** A text file of a session with its live document. */
export interface SessionFile {
  /** The file. */
  readonly file: FileNode;
  /** Its live document. */
  readonly yjsStateId: YjsStateId;
}

/**
 * Pairs files with their live documents.
 *
 * @param dependencies - The live documents.
 * @param files - Files of one project.
 * @returns Those that are text, in the order given.
 * @throws {Error} Only on a storage failure.
 */
export async function textFilesOf(dependencies: Pick<AgentSessionDependencies, 'documents'>, files: readonly FileNode[]): Promise<SessionFile[]> {
  if (files.length === 0) return [];
  const documents = await dependencies.documents.findByFileNodeIds(files.map(({ id }) => id));
  const byFile = new Map(documents.map((document) => [document.fileNodeId.value, document.yjsStateId]));
  return files.flatMap((file) => {
    const yjsStateId = byFile.get(file.id.value);
    return yjsStateId === undefined ? [] : [{ file, yjsStateId }];
  });
}

/**
 * Finds the names an agent is shown under: its own and that of the person it works for.
 *
 * @param dependencies - The registered agents and the people.
 * @param grant - The grant it acts under.
 * @returns Display names only.
 * @throws {Error} Only on a storage failure.
 */
export async function agentLabel(
  dependencies: Pick<AgentSessionDependencies, 'clients' | 'users'>,
  grant: AgentGrant,
): Promise<{ readonly agentName: string; readonly onBehalfOf: string }> {
  const [agentName, user] = await Promise.all([agentNameOf(dependencies.clients, grant), dependencies.users.findById(grant.userId)]);
  return { agentName, onBehalfOf: user?.displayName ?? 'a member' };
}

/**
 * Describes a session as people see it.
 *
 * @param label - The names the agent is shown under.
 * @param grant - The grant it acts under.
 * @param files - The files it is seen in, the one it is in first.
 * @param activity - What it does.
 * @returns What the live side publishes.
 */
export function sessionPresence(
  label: { readonly agentName: string; readonly onBehalfOf: string },
  grant: AgentGrant,
  files: readonly SessionFile[],
  activity: AgentEditSession['activity'],
): AgentSessionPresence {
  return { ...label, grantId: grant.id, files: files.map(({ file, yjsStateId }) => ({ fileNodeId: file.id, yjsStateId })), activity };
}

/**
 * Takes an agent out of the editor and frees the regions it claimed.
 *
 * @param dependencies - The live side and the clock.
 * @param session - Which one of its sessions, and where.
 * @param deadlineMs - How long the live side may take.
 * @returns Success, or why the live side did not do it.
 * @throws {Error} Only on a programming error.
 */
export async function removeFromEditor(
  dependencies: Pick<AgentSessionDependencies, 'collaboration' | 'clock'>,
  { id, projectId }: Pick<AgentEditSession, 'id' | 'projectId'>,
  deadlineMs: number,
): Promise<Result<void, CollaborativeWriteError>> {
  const deadline = new Date(dependencies.clock.now().getTime() + deadlineMs);
  const removed = await dependencies.collaboration.updateAgentPresence({
    projectId,
    sessionId: id.value,
    touch: null,
    upsert: null,
    remove: true,
    deadline,
  });
  return removed.success ? { success: true, value: undefined } : removed;
}
