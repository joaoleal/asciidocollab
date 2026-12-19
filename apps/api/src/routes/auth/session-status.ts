import type { FastifyInstance } from 'fastify';
import { UserId } from '@asciidocollab/domain';
import '../../types/session';

/** Registers the session status route on the Fastify instance. */
export async function sessionStatusRoute(app: FastifyInstance): Promise<void> {
  app.get('/auth/session-status', async (request, reply) => {
    const { userId } = request.session;
    const user = userId ? await request.server.repos.user.findById(UserId.create(userId)) : null;
    if (!user) {
      return reply.status(200).send({ authenticated: false });
    }

    return reply.status(200).send({
      authenticated: true,
      emailVerified: user.emailVerified,
      isAdmin: user.isAdmin,
    });
  });
}
