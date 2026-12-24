import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ReauthenticateUseCase, UserId } from '@asciidocollab/domain';
import type { AuthErrorResponseDto, ReauthenticateDto, ReauthenticatedDto } from '@asciidocollab/shared';
import { requestContextFrom } from '../../lib/request-context';
import { requestLogger } from '../../lib/request-logger';
import { signInRateLimit } from '../../lib/sign-in-rate-limit';
import '../../types/session';

/**
 * Ends the session of a person who reached the sign-in limit while re-entering their password: whoever
 * guesses it from a signed-in browser loses the session as well.
 *
 * @param request - The refused request.
 */
function endSession(request: FastifyRequest): void {
  request.session.destroy().catch((error: unknown) => {
    request.log.warn({ err: error }, 'could not end the session at the sign-in limit');
  });
}

/**
 * Keys the route's attempts on the signed-in person, so whoever guesses one account's password counts
 * every attempt together from any address, and people sharing an address do not use up each other's.
 * A request without a signed-in person, which the route refuses anyway, counts by address.
 *
 * @param request - The attempt.
 * @returns The key its attempts are counted under.
 */
function reauthenticationKey(request: FastifyRequest): string {
  const { userId } = request.session;
  return userId === undefined ? `address:${request.ip}` : `user:${userId}`;
}

/**
 * Registers `POST /auth/reauthenticate`: a signed-in person enters their password again before a decision
 * that needs it, such as approving an agent's push, and the session records when. A wrong password is
 * recorded as a failed sign-in of the account; the route is limited like sign-in, counted per person
 * rather than per address, and reaching the limit ends the session. The password is redacted from the logs with every other password field.
 *
 * @param app - The verified-session scope the route joins.
 */
export async function reauthenticateRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Body: ReauthenticateDto }>(
    '/auth/reauthenticate',
    {
      config: { rateLimit: { ...signInRateLimit(app, endSession), keyGenerator: reauthenticationKey } },
      schema: {
        body: {
          type: 'object',
          required: ['password'],
          additionalProperties: false,
          properties: { password: { type: 'string', minLength: 1, maxLength: 1024 } },
        },
      },
    },
    async (request, reply): Promise<ReauthenticatedDto | FastifyReply> => {
      const { userId } = request.session;
      if (userId === undefined) {
        return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } } satisfies AuthErrorResponseDto);
      }
      const useCase = new ReauthenticateUseCase({
        users: request.server.repos.user,
        passwordHasher: request.server.services.passwordHasher,
        auditLog: request.server.repos.auditLog,
        failedSignIns: request.server.repos.authAttemptTelemetry,
        logger: requestLogger(request),
      });
      const result = await useCase.execute({
        userId: UserId.create(userId),
        password: request.body.password,
        context: requestContextFrom(request),
        now: new Date(),
        windowSizeMs: request.server.config.failedSignIn.coalesceWindowMinutes * 60_000,
      });
      if (!result.success) {
        return reply.status(401).send({ error: { code: 'INVALID_PASSWORD', message: 'The password is not right' } } satisfies AuthErrorResponseDto);
      }
      request.session.reauthAt = result.value.getTime();
      return { reauthenticatedAt: result.value.toISOString() };
    },
  );
}
