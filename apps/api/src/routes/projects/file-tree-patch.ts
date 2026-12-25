import { renderAttributesOf } from '../../lib/render-attributes';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  RenameFileUseCase,
  MoveFileUseCase,
  UserId,
  ProjectId,
  FileNodeId,
  isReservedMetadataName,
} from '@asciidocollab/domain';
import type { ReferenceWarning } from '@asciidocollab/domain';
import type { FileTreeEventDto } from '@asciidocollab/shared';
import { getAuthenticatedUserId } from '../../plugins/require-auth';
import { requestContextFrom } from '../../lib/request-context';
import { requestLogger } from '../../lib/request-logger';
import { requireProjectMembership, writeProjectFiles } from '../../lib/git-write-lock';
import { sendFileTreeError, toNodeType, sendHiddenMetadataError } from './file-tree-errors';

type PatchBody = { name?: string; parentId?: string };

/** Registers PATCH /projects/:projectId/files/:fileNodeId. */
export async function fileTreePatchRoutes(app: FastifyInstance): Promise<void> {
  app.patch<{ Params: { projectId: string; fileNodeId: string }; Body: PatchBody }>(
    '/projects/:projectId/files/:fileNodeId',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            parentId: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const actorId = UserId.create(getAuthenticatedUserId(request));
      const projectId = ProjectId.create(request.params.projectId);
      const fileNodeId = FileNodeId.create(request.params.fileNodeId);
      const { name, parentId } = request.body;

      // A rename that lands the node on .git/.collab must be rejected before the file store or
      // database are touched (security boundary) — both the rename-only and combined branches
      // rename the node, so both are guarded here.
      if (name !== undefined && isReservedMetadataName(name)) {
        return sendHiddenMetadataError(reply);
      }

      // Membership gate: a non-member must be refused (403) before the write-lock is looked up below, or
      // its 409 would leak that the project exists and has active git activity. Covers every branch
      // below, same as the write-lock check.
      const membershipCheck = await requireProjectMembership(request, actorId, projectId);
      if (!membershipCheck.success) {
        return sendFileTreeError(reply, membershipCheck.error);
      }

      return writeProjectFiles(request, reply, projectId, async () => {
        if (name !== undefined && parentId === undefined) {
          const useCase = new RenameFileUseCase(
            request.server.repos.projectMember,
            request.server.repos.fileNode,
            request.server.repos.auditLog,
            request.server.stores.fileStore,
            requestLogger(request),
            request.server.repos.project,
            request.server.repos.document,
            request.server.stores.collaborativeContentEditor,
            request.server.stores.collaborativeContentEditor,
            request.server.repos.projectRenderConfig,
            renderAttributesOf,
          );
          const result = await useCase.execute(actorId, fileNodeId, name, projectId, requestContextFrom(request));
          if (!result.success) return sendFileTreeError(reply, result.error);
          const renamedNode = await request.server.repos.fileNode.findById(fileNodeId);
          if (renamedNode) {
            const event: FileTreeEventDto = { type: 'renamed', fileNodeId: fileNodeId.value, nodeType: toNodeType(renamedNode.type.value), name, path: result.value.newPath.value, parentId: renamedNode.parentId?.value ?? null };
            request.server.fileTreeEventBus.emit(projectId.value, event);
          }
          return sendReferenceWarnings(reply, result.value.referenceWarnings);
        } else if (parentId !== undefined) {
          const useCase = new MoveFileUseCase(
            request.server.repos.projectMember,
            request.server.repos.fileNode,
            request.server.stores.fileStore,
            request.server.repos.auditLog,
            requestLogger(request),
            request.server.repos.document,
            request.server.stores.collaborativeContentEditor,
            request.server.stores.collaborativeContentEditor,
            request.server.repos.project,
            request.server.repos.projectRenderConfig,
            renderAttributesOf,
          );
          // With a name as well it is one move to a new path: the node gets both or neither.
          const newParentId = FileNodeId.create(parentId);
          const result = await useCase.execute(actorId, projectId, fileNodeId, newParentId, requestContextFrom(request), name);
          if (!result.success) return sendFileTreeError(reply, result.error);
          const movedNode = await request.server.repos.fileNode.findById(fileNodeId);
          if (movedNode) {
            const event: FileTreeEventDto = { type: 'moved', fileNodeId: fileNodeId.value, nodeType: toNodeType(movedNode.type.value), name: name ?? movedNode.name, path: result.value.newPath.value, parentId: parentId };
            request.server.fileTreeEventBus.emit(projectId.value, event);
          }
          return sendReferenceWarnings(reply, result.value.referenceWarnings);
        }

        return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Provide name or parentId' } });
      });
    },
  );
}

/**
 * Answers a finished rename or move: `204` when every reference to the node was rewritten, otherwise
 * `200` with why each remaining one was left as it was, so the user learns that a document still names
 * the old path.
 *
 * @param reply - Fastify reply the answer is sent on.
 * @param referenceWarnings - One sentence per reference that could not be rewritten.
 * @returns The sent reply.
 */
function sendReferenceWarnings(reply: FastifyReply, referenceWarnings: readonly ReferenceWarning[]): FastifyReply {
  if (referenceWarnings.length === 0) return reply.status(204).send();
  return reply.status(200).send({ data: { referenceWarnings: referenceWarnings.map((warning) => warning.message) } });
}
