import type { FastifyInstance } from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import { GIT_CREDENTIAL_RENEWAL_PATH } from '@asciidocollab/shared';

/**
 * Registers the internal endpoint the git worker calls before it uses an access token that is about to
 * run out. The answer says only whether the stored token can be used: the worker reads the token itself
 * from the database, so none ever travels over this channel.
 *
 * Runs on the internal server, whose loopback binding or mutual TLS decides who may call it. A caller
 * can learn nothing, and change nothing but the age of a token. Not rate-limited, as no other internal
 * route is: one renewal per project runs at a time, and a fresh token is not renewed.
 *
 * @param app - The internal Fastify instance.
 */
export async function gitCredentialRenewalRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: { projectId: string } }>(
    GIT_CREDENTIAL_RENEWAL_PATH,
    {
      schema: {
        body: {
          type: 'object',
          required: ['projectId'],
          properties: { projectId: { type: 'string', format: 'uuid' } },
        },
      },
    },
    async (request, reply) => {
      const { gitCredentialRenewal } = request.server.services;
      if (gitCredentialRenewal === undefined) return reply.status(503).send({ error: 'No database' });
      const outcome = await gitCredentialRenewal.renew(ProjectId.create(request.body.projectId));
      return reply.status(200).send({ outcome });
    },
  );
}
