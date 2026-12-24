import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ConcurrentChange, ConcurrentChanges } from '@asciidocollab/domain';
import type { ConcurrentChangeDto } from '@asciidocollab/shared';
import { requestContextFrom } from '../lib/request-context';

/** An object body, whether an answer or a problem. */
const JSON_BODY = /^application\/(?:problem\+)?json\b/;

/** Maps a change someone else made to the wire. */
function toDto({ projectId, fileNodeId, path, gone, by, at, lines, overlapsClaim }: ConcurrentChange): ConcurrentChangeDto {
  return {
    projectId: projectId.value,
    fileId: fileNodeId.value,
    path,
    gone,
    by: by === null ? null : { displayName: by.displayName, kind: by.kind },
    at: at === null ? null : at.toISOString(),
    lines: lines === null ? null : [lines.from, lines.to],
    overlapsClaim,
  };
}

/** Gathers what others changed; a failure costs the notice, never the answer it goes with. */
async function changesFor(request: FastifyRequest): Promise<ConcurrentChanges | null> {
  const auth = request.agentAuth;
  if (auth === undefined) return null;
  try {
    return await request.server.agent.reportChanges.execute({ principal: auth.principal, context: requestContextFrom(request) });
  } catch (error) {
    request.log.warn({ err: error }, 'could not tell an agent what others changed');
    return null;
  }
}

/** Adds the notice to a body that is a JSON object; any other body is as it was. */
function withChanges(payload: unknown, contentType: unknown, changes: readonly ConcurrentChange[]): unknown {
  if (typeof payload !== 'string' || typeof contentType !== 'string' || !JSON_BODY.test(contentType)) return payload;
  const body: unknown = JSON.parse(payload);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return payload;
  return JSON.stringify({ ...body, changes: changes.map((change) => toDto(change)) });
}

/**
 * Tells an agent with an open edit session, with every answer, what others changed in its files since it
 * last read them: in the `Agent-Changes` header, and as `changes` in a JSON body. A request that did not
 * get as far as its handler because the agent asks too often is answered without looking. Every answer also
 * names the state of the grant in `Agent-Access`, which tells the reader that the access itself changed.
 *
 * @param scope - The agent interface's scope, behind its authentication.
 */
export function installAgentChangeNotices(scope: FastifyInstance): void {
  scope.addHook('onSend', async (request, reply, payload) => {
    // Every change of a grant moves it, so a reader knows when to look at `/me` again.
    if (request.agentAuth !== undefined) reply.header('agent-access', request.agentAuth.grant.updatedAt.toISOString());
    if (reply.statusCode === 429) return payload;
    const reported = await changesFor(request);
    if (reported === null) return payload;
    reply.header('agent-changes', `files=${reported.files}; overlapping=${reported.overlapping}`);
    const body = withChanges(payload, reply.getHeader('content-type'), reported.changes);
    if (body !== payload) reply.removeHeader('content-length');
    return body;
  });
}
