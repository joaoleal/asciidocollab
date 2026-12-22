import type { FastifyInstance, FastifyReply } from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import { untrustedText } from '@asciidocollab/shared';
import type { AgentCommitDto, AgentGitCommitDto, AgentGitDiffDto, AgentGitStatusDto, AgentPendingWriteDto } from '@asciidocollab/shared';
import {
  DATE_TIME,
  PENDING_WRITE_SCHEMA,
  PROBLEM_RESPONSES,
  UNTRUSTED_TEXT_SCHEMA,
  UUID,
  agentReadRequest,
  decodeCursor,
  linkNextPage,
  markUntrusted,
  pendingWrite,
  problemResponse,
  sendAgentError,
} from './agent-http';

/** A commit as git names it: a full or abbreviated hexadecimal hash, never an option or a ref expression. */
const COMMIT_HASH = { type: 'string', pattern: '^[0-9a-fA-F]{7,64}$' } as const;

/** A project path in a query. */
const PATH_QUERY = { type: 'string', minLength: 1, maxLength: 4096, description: 'A project path inside the grant’s path patterns.' } as const;

/** Most commits a page asks for; the use case reads at most fifty. */
const LOG_LIMIT_MAX = 50;

/** Path parameters of every git route. */
const PROJECT_PARAMS = { type: 'object', required: ['projectId'], properties: { projectId: UUID } } as const;

/** Answers git gives that are no refusal of the agent. */
const GIT_RESPONSES = {
  409: problemResponse('`git_repository_required`: no repository is connected; `git_operation_in_progress`, or `git_conflict` while a conflict waits.'),
  503: problemResponse('`git_unavailable`: the process that runs git cannot be reached right now; retry later.'),
} as const;

/**
 * An agent's git: the status, history and differences of the files inside its paths, commits of those files to
 * the working branch, and requests to push, which always wait for a person who enters their password again.
 * Every call goes to the process that runs git, for the agent's user.
 *
 * @param app - The agent scope the routes join.
 */
export async function agentGitRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { projectId: string } }>(
    '/projects/:projectId/git/status',
    {
      schema: {
        summary: 'Read the uncommitted changes',
        description: 'Only changes inside the grant’s path patterns; a file renamed from outside them is left out.',
        params: PROJECT_PARAMS,
        response: {
          200: {
            type: 'object',
            required: ['branch', 'syncStatus', 'changes'],
            properties: {
              branch: { type: 'string' },
              syncStatus: { type: 'string' },
              changes: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['path', 'previousPath', 'changeType', 'state'],
                  properties: {
                    path: { type: 'string' },
                    previousPath: { type: ['string', 'null'] },
                    changeType: { type: 'string' },
                    state: { type: 'string', enum: ['staged', 'unstaged', 'untracked', 'conflicted'] },
                  },
                },
              },
            },
          },
          ...PROBLEM_RESPONSES,
          ...GIT_RESPONSES,
        },
      },
    },
    async (request, reply): Promise<AgentGitStatusDto | FastifyReply> => {
      const result = await request.server.agent.gitStatus.execute(agentReadRequest(request), { projectId: ProjectId.create(request.params.projectId) });
      if (!result.success) return sendAgentError(reply, result.error);
      const { branch, syncStatus, changes } = result.value;
      return { branch, syncStatus, changes: changes.map(({ path, previousPath, changeType, state }) => ({ path, previousPath, changeType, state })) };
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { path?: string; limit: number; cursor?: string } }>(
    '/projects/:projectId/git/log',
    {
      schema: {
        summary: 'Read the history of the files you may see',
        description:
          'Newest first. A commit is listed with the files it changed inside the grant’s path patterns; one that changed ' +
          'none of them, or moved a file in from outside them, is left out, so a page may hold fewer than `limit`.',
        params: PROJECT_PARAMS,
        querystring: {
          type: 'object',
          properties: {
            path: PATH_QUERY,
            limit: { type: 'integer', minimum: 1, maximum: LOG_LIMIT_MAX, default: 20 },
            cursor: { type: 'string', maxLength: 1024, description: 'Opaque cursor from the previous page’s `Link: rel="next"`.' },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['items'],
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['hash', 'message', 'author', 'authoredAt', 'files'],
                  properties: {
                    hash: { type: 'string' },
                    message: UNTRUSTED_TEXT_SCHEMA,
                    author: {
                      type: 'object',
                      required: ['displayName', 'kind'],
                      properties: { displayName: { type: 'string' }, kind: { type: 'string', const: 'person' } },
                    },
                    authoredAt: DATE_TIME,
                    files: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          },
          ...PROBLEM_RESPONSES,
          ...GIT_RESPONSES,
        },
      },
    },
    async (request, reply): Promise<{ items: AgentGitCommitDto[] } | FastifyReply> => {
      const result = await request.server.agent.gitLog.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        path: request.query.path ?? null,
        limit: request.query.limit,
        cursor: decodeCursor(request.query.cursor),
      });
      if (!result.success) return sendAgentError(reply, result.error);
      markUntrusted(reply);
      linkNextPage(request, reply, result.value.next);
      return {
        items: result.value.commits.map(({ hash, message, authorName, authoredAt, files }) => ({
          hash,
          message: untrustedText(message),
          author: { displayName: authorName, kind: 'person' },
          authoredAt: authoredAt.toISOString(),
          files: [...files],
        })),
      };
    },
  );

  app.get<{ Params: { projectId: string }; Querystring: { path?: string; from?: string; to?: string } }>(
    '/projects/:projectId/git/diff',
    {
      schema: {
        summary: 'Read a difference of the files you may see',
        description:
          'Without `from` and `to`, the uncommitted changes; with both, the changes between two commits. Only files inside ' +
          'the grant’s path patterns are included.',
        params: PROJECT_PARAMS,
        querystring: { type: 'object', properties: { path: PATH_QUERY, from: COMMIT_HASH, to: COMMIT_HASH } },
        response: {
          200: {
            type: 'object',
            required: ['files', 'unified'],
            properties: { files: { type: 'array', items: { type: 'string' } }, unified: UNTRUSTED_TEXT_SCHEMA },
          },
          ...PROBLEM_RESPONSES,
          ...GIT_RESPONSES,
          422: problemResponse('The difference is larger than the read limit (`Agent-Limits: read=`); ask for one `path`.'),
        },
      },
    },
    async (request, reply): Promise<AgentGitDiffDto | FastifyReply> => {
      const { path, from, to } = request.query;
      const result = await request.server.agent.gitDiff.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        path: path ?? null,
        from: from ?? null,
        to: to ?? null,
      });
      if (!result.success) return sendAgentError(reply, result.error);
      markUntrusted(reply);
      return { files: [...result.value.files], unified: untrustedText(result.value.unified) };
    },
  );

  app.post<{ Params: { projectId: string }; Body: { message: string; files: string[] } }>(
    '/projects/:projectId/git/commits',
    {
      config: { agentFamily: 'write' },
      schema: {
        summary: 'Commit files to the working branch',
        description:
          'Needs the project’s switch for commits. Every file must lie inside the grant’s path patterns, else the answer ' +
          'is the 404 of a missing file. On an instance where agents write only with approval, a person decides first.',
        params: PROJECT_PARAMS,
        body: {
          type: 'object',
          required: ['message', 'files'],
          additionalProperties: false,
          properties: {
            message: { type: 'string', minLength: 1, maxLength: 10_000 },
            files: { type: 'array', minItems: 1, maxItems: 1000, items: PATH_QUERY },
          },
        },
        response: {
          201: { type: 'object', required: ['hash', 'authoredAt'], properties: { hash: { type: 'string' }, authoredAt: DATE_TIME } },
          202: PENDING_WRITE_SCHEMA,
          ...PROBLEM_RESPONSES,
          ...GIT_RESPONSES,
          400: problemResponse('An empty message, or no files.'),
          409: problemResponse('`nothing_to_commit`, `git_conflict`, `git_operation_in_progress` or `git_repository_required`.'),
          422: problemResponse('`commit_hook_rejected`: a hook of the repository refused the commit.'),
        },
      },
    },
    async (request, reply): Promise<AgentCommitDto | AgentPendingWriteDto | FastifyReply> => {
      const result = await request.server.agent.commitForAgent.execute(agentReadRequest(request), {
        projectId: ProjectId.create(request.params.projectId),
        message: request.body.message,
        files: request.body.files,
      });
      if (!result.success) return sendAgentError(reply, result.error);
      const commit = result.value;
      if (commit.kind === 'pending') return pendingWrite(reply, commit.pendingActionId);
      reply.status(201);
      return { hash: commit.value.hash, authoredAt: commit.value.authoredAt.toISOString() };
    },
  );

  app.post<{ Params: { projectId: string } }>(
    '/projects/:projectId/git/push-requests',
    {
      config: { agentFamily: 'write' },
      schema: {
        summary: 'Ask a person to push the working branch',
        description:
          'Always waits: a person approves it and enters their password again. The push never forces, so the remote’s ' +
          'history is never rewritten. Needs the project’s switch for push requests.',
        params: PROJECT_PARAMS,
        response: {
          202: PENDING_WRITE_SCHEMA,
          ...PROBLEM_RESPONSES,
          ...GIT_RESPONSES,
          400: problemResponse('There is nothing to push.'),
        },
      },
    },
    async (request, reply): Promise<AgentPendingWriteDto | FastifyReply> => {
      const result = await request.server.agent.requestPush.execute(agentReadRequest(request), { projectId: ProjectId.create(request.params.projectId) });
      if (!result.success) return sendAgentError(reply, result.error);
      return pendingWrite(reply, result.value.pendingActionId);
    },
  );
}
