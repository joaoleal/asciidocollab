import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ReceiveRepositoryWebhookUseCase,
  findGitProviderStrategy,
  type WebhookDelivery,
} from '@asciidocollab/domain';

/** Path parameters of the inbound delivery endpoint. */
interface GitWebhookParameters {
  /** The stored/wire provider name the hook was registered for, e.g. `github`. */
  provider: string;
  /** The webhook record's id, minted when the git-worker registered the hook. */
  webhookId: string;
}

/**
 * Flattens Fastify's headers into the shape the delivery verifiers read: lower-case names (Node
 * already lower-cases them) mapped to the FIRST value of a repeated header. A verifier must never
 * see an array, which it could otherwise be tricked into matching element by element.
 */
function deliveryHeaders(request: FastifyRequest): Record<string, string | undefined> {
  const headers: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    headers[name] = Array.isArray(value) ? value[0] : value;
  }
  return headers;
}

/** The raw request bytes the buffer parser produced; an absent body is the empty byte string. */
function rawBodyOf(body: unknown): Uint8Array {
  return body instanceof Uint8Array ? body : new Uint8Array();
}

/**
 * Registers `POST /api/git/webhooks/:provider/:webhookId` — the endpoint a Git provider delivers a
 * repository's push events to, so the project learns of a remote change within seconds instead of
 * at its next background poll.
 *
 * PUBLIC by necessity: the caller is the provider, which holds no session. Each delivery is instead
 * authenticated by the per-repository secret the git-worker registered with the hook — an HMAC
 * signature (GitHub, Bitbucket) or a shared token (GitLab), checked by the provider's adapter over
 * the EXACT bytes received. That is why every content type is parsed here as a raw buffer: a JSON
 * parse-and-reserialize would change the bytes and break every signature. The body is capped
 * (`git.webhook.maxBodyBytes`, 413 beyond it) and the endpoint is rate-limited per client before any
 * secret is decrypted.
 *
 * The answer never says why a delivery was refused: an unknown id, a malformed one, a provider
 * mismatch and a bad signature are all the same 401, so the endpoint cannot be used to discover which
 * webhook ids exist. Only a provider segment this server has never heard of is a 404 — the list of
 * supported providers is public anyway.
 *
 * A verified push does not fetch anything itself. It records a refresh request on the webhook row;
 * the git-worker's background scheduler sees it on its next sweep and enqueues one coalesced FETCH,
 * so a burst of pushes costs one fetch and a busy project never loses one. The provider only needs a
 * prompt 2xx, which this gives without waiting on git.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitWebhookRoutes(app: FastifyInstance): Promise<void> {
  // Encapsulated so the raw-buffer parser replaces the JSON parser for this route alone.
  await app.register(async function webhookDeliveryScope(scoped: FastifyInstance) {
    scoped.removeAllContentTypeParsers();
    scoped.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });

    scoped.post<{ Params: GitWebhookParameters }>(
      '/api/git/webhooks/:provider/:webhookId',
      {
        bodyLimit: app.config.git.webhook.maxBodyBytes,
        config: {
          rateLimit: {
            max: app.config.git.webhook.rateLimitMax,
            timeWindow: app.config.git.webhook.rateLimitWindow,
          },
        },
        schema: {
          params: {
            type: 'object',
            required: ['provider', 'webhookId'],
            properties: { provider: { type: 'string' }, webhookId: { type: 'string' } },
          },
        },
      },
      async (request, reply) => {
        const { provider, webhookId } = request.params;
        if (findGitProviderStrategy(provider) === undefined) {
          return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Unknown provider' } });
        }

        const webhookRepository = request.server.services.repositoryWebhookRepository;
        if (webhookRepository === undefined) {
          return reply
            .status(503)
            .send({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Webhook deliveries are not available' } });
        }

        const delivery: WebhookDelivery = { headers: deliveryHeaders(request), rawBody: rawBodyOf(request.body) };
        const useCase = new ReceiveRepositoryWebhookUseCase(
          webhookRepository,
          request.server.repos.gitRepository,
          request.server.services.webhookProviderAdapters,
        );
        const result = await useCase.execute({ provider, webhookId, delivery });

        if (!result.success) {
          request.log.warn({ provider }, 'git webhook delivery rejected');
          return reply
            .status(401)
            .send({ error: { code: 'webhook_rejected', message: 'The delivery could not be verified' } });
        }

        request.log.info({ provider, outcome: result.value.outcome }, 'git webhook delivery accepted');
        return reply.status(202).send({ outcome: result.value.outcome });
      },
    );
  });
}
