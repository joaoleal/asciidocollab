import type { PendingAction } from '../../entities/agent/pending-action';
import { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { PendingActionRepository } from '../../ports/agent/pending-action.repository';
import type { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import type { AgentAuthorizer } from '../../services/agent-authorizer';
import type { Result } from '../../types/result';
import type { PendingActionId } from '../../value-objects/ids/pending-action-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import { agentPath, notFound, projectFile, reportActivity, type ActivityReportDependencies, type AgentReadRequest } from './agent-read-support';
import { pendingActionPaths } from './agent-file-payload';
import { pendingActionFiles } from './pending-action-files';

/** What telling an agent about its own request reads. */
export interface GetAgentPendingActionDependencies extends ActivityReportDependencies {
  /** Decides whether the agent may still look into the project. */
  readonly authorizer: AgentAuthorizer;
  /** The requests. */
  readonly pendingActions: Pick<PendingActionRepository, 'findById'>;
  /** Where the files a request touches are now. */
  readonly fileNodes: Pick<FileNodeRepository, 'findById'>;
}

/** Which request the agent asks about. */
export interface GetAgentPendingActionInput {
  /** The project named by the request. */
  readonly projectId: ProjectId;
  /** The action. */
  readonly actionId: PendingActionId;
}

/** Tells an agent where a change it asked approval for stands. Any scope will do: it is the agent's own request. */
export class GetAgentPendingAction {
  /**
   * @param dependencies - The requests, the file tree and the authorizer.
   */
  constructor(private readonly dependencies: GetAgentPendingActionDependencies) {}

  /**
   * Finds the agent's own request.
   *
   * @param request - The grant and request origin.
   * @param input - The project and the action.
   * @returns The action, or a refusal: a missing one, one of another agent and one on a file outside the
   *   grant's paths are answered the same.
   * @throws {Error} Only on a storage failure.
   */
  async execute(request: AgentReadRequest, { projectId, actionId }: GetAgentPendingActionInput): Promise<Result<PendingAction, AgentRefusedError>> {
    const found = await this.dependencies.pendingActions.findById(projectId, actionId);
    const action = found?.grantId.equals(request.principal.grantId) === true ? found : null;
    const paths: string[] = [];
    for (const fileNodeId of action === null ? [] : pendingActionFiles(action)) {
      const file = await projectFile(this.dependencies, projectId, fileNodeId);
      if (file !== null) paths.push(agentPath(file));
    }
    // A new file's path and a moved file's destination are named in the request, not by a file there now.
    if (action !== null) paths.push(...pendingActionPaths(action.payload));
    const decision = await this.dependencies.authorizer.evaluate(request.principal, projectId, 'read', paths, { scope: 'any', context: request.context });
    if (!decision.allowed) return { success: false, error: new AgentRefusedError(decision.refusal) };
    if (action === null) return notFound();
    await reportActivity(this.dependencies, decision.grant, projectId, null);
    return { success: true, value: action };
  }
}
