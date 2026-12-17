import type { FastifyInstance } from 'fastify';
import { ProjectId, UserId, type FileNode } from '@asciidocollab/domain';
import { GitWorkerTransportError, type GitWorkerPendingChange } from '@asciidocollab/infrastructure';
import type { FileGitStatus } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../../plugins/require-auth';
import { requireProjectMembership } from '../../../lib/git-write-lock';
import { sendGitErrorResponse, sendGitWorkerUnavailableResponse } from '../../../lib/git-error-response';

/** The public shape of the tree-status endpoint's response body. */
export interface TreeStatusDto {
  /**
   * The status of every changed or ignored file and every wholly ignored folder, keyed by `FileNode`
   * id. Anything else is absent, not `'unchanged'`.
   */
  statusByFileNodeId: Record<string, FileGitStatus>;
}

/**
 * Derives the single badge a file-tree entry shows for one pending change, in a fixed precedence
 * order (a file only ever gets one badge, even though a real working tree can combine states):
 *  1. `conflicted` — an unresolved merge conflict always wins.
 *  2. `untracked` — a brand-new, never-added file.
 *  3. `removed` — a deletion, whether staged or not.
 *  4. `renamed` — moved or renamed, whether staged or not.
 *  5. `added` — a new file (or a copy) git has already been told about.
 *  6. `modified` — everything else.
 *
 * Whether a change is staged is left out: the app stages on commit, so it says nothing to the user.
 *
 * @param change - The worker's pending-change record.
 * @returns The `FileGitStatus` badge for this change.
 */
export function deriveFileGitStatus(change: GitWorkerPendingChange): FileGitStatus {
  if (change.state === 'conflicted') return 'conflicted';
  if (change.state === 'untracked') return 'untracked';
  if (change.changeType === 'removed') return 'removed';
  if (change.changeType === 'renamed') return 'renamed';
  if (change.changeType === 'added' || change.changeType === 'copied') return 'added';
  return 'modified';
}

/** Whether git ignores the node itself, or a folder around it as a whole. */
function isIgnored(nodePath: string, ignored: ReadonlySet<string>): boolean {
  if (ignored.has(nodePath)) return true;
  const withSlash = nodePath.endsWith('/') ? nodePath : `${nodePath}/`;
  for (let end = withSlash.indexOf('/', 1); end !== -1; end = withSlash.indexOf('/', end + 1)) {
    if (ignored.has(withSlash.slice(0, end + 1))) return true;
  }
  return false;
}

/**
 * Builds the file-tree status projection from the worker's flat pending-change list and the
 * project's `FileNode`s. Pure — no I/O — so the path-normalization and precedence logic is
 * unit-testable without a running worker or database.
 *
 * The worker reports paths workspace-relative with no leading slash; `FileNode` paths are stored
 * leading-slash absolute. A change with no matching `FileNode` (an internal `.git`/`.collab` path,
 * or a file not yet imported into the tree) is silently skipped — it has nothing to decorate.
 *
 * @param changes - Every pending change from the worker's status payload.
 * @param fileNodes - Every `FileNode` in the project.
 * @param ignoredPaths - The paths git ignores. One ending in `/` is a folder ignored as a whole, which
 *   marks everything in it.
 * @param conflictPaths - The files a paused pull or branch switch still needs decided. The working tree
 *   holds no trace of them, so no pending change reports them.
 * @returns The `FileNodeId` -> `FileGitStatus` map.
 */
export function buildTreeStatus(
  changes: readonly GitWorkerPendingChange[],
  fileNodes: readonly FileNode[],
  ignoredPaths: readonly string[] = [],
  conflictPaths: readonly string[] = [],
): TreeStatusDto {
  const fileNodeIdByPath = new Map<string, string>();
  for (const node of fileNodes) {
    fileNodeIdByPath.set(node.path.value, node.id.value);
  }

  const statusByFileNodeId: Record<string, FileGitStatus> = {};
  if (ignoredPaths.length > 0) {
    const ignored = new Set(ignoredPaths.map((path) => `/${path}`));
    for (const node of fileNodes) {
      if (isIgnored(node.path.value, ignored)) statusByFileNodeId[node.id.value] = 'ignored';
    }
  }
  for (const change of changes) {
    const fileNodeId = fileNodeIdByPath.get(`/${change.path}`);
    if (!fileNodeId) continue;
    statusByFileNodeId[fileNodeId] = deriveFileGitStatus(change);
  }
  for (const path of conflictPaths) {
    const fileNodeId = fileNodeIdByPath.get(`/${path}`);
    if (fileNodeId) statusByFileNodeId[fileNodeId] = 'conflicted';
  }

  return { statusByFileNodeId };
}

/**
 * Registers `GET /projects/:projectId/git/tree-status` — a thin derivation of the same status the
 * `/git/status` endpoint reads, reshaped as a `FileNodeId` -> `FileGitStatus` map for the file tree
 * to render per-file badges from (the single source of truth the commit review also reads from).
 *
 * Any project member (viewer tier and up) may read this; the route gates membership itself BEFORE
 * calling the worker.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitTreeStatusRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/api/projects/:projectId/git/tree-status',
    {
      schema: {
        params: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);

      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendGitErrorResponse(reply, membershipCheck.error.name);
      }

      const { gitWorkerClient } = request.server.stores;
      const caller = { projectId: projectId.value, actorId: actorId.value };
      let result;
      let conflictPaths: string[] = [];
      try {
        result = await gitWorkerClient.getStatus({ ...caller, includeIgnored: true });
        if (result.ok && result.data.syncStatus === 'CONFLICTED') {
          const conflicts = await gitWorkerClient.listConflicts(caller);
          // Refused only when the conflict was settled between the two calls: nothing left to mark.
          if (conflicts.ok) {
            conflictPaths = conflicts.data.files.filter((file) => !file.resolved).map((file) => file.path);
          }
        }
      } catch (error) {
        if (error instanceof GitWorkerTransportError) {
          return sendGitWorkerUnavailableResponse(reply);
        }
        throw error;
      }

      if (!result.ok) {
        return sendGitErrorResponse(reply, result.error, result.path);
      }

      const fileNodes = await request.server.repos.fileNode.findByProjectId(projectId);
      const dto = buildTreeStatus(result.data.changes, fileNodes, result.data.ignored?.paths, conflictPaths);
      return reply.status(200).send(dto);
    },
  );
}
