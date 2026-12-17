import type { FastifyRequest, FastifyReply } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import '../types/session';

/**
 * Fastify preHandler that rejects requests from users without administrator privileges.
 *
 * Reads the stored user on every request: the rights can be taken away while somebody is signed in, and some
 * routes have no use case behind them that would check again.
 *
 * @param request - The request whose signed-in user is checked.
 * @param reply - Fastify reply used to send the 403.
 * @returns Nothing when the user is an administrator, otherwise the reply that was sent.
 */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { userId } = request.session;
  const user = userId ? await request.server.repos.user.findById(UserId.create(userId)) : null;
  if (!user?.isAdmin) {
    return reply.status(403).send({
      error: { code: 'PERMISSION_DENIED', message: 'Administrator access required' },
    });
  }
}
