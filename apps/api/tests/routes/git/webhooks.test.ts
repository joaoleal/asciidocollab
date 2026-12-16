import { createHmac } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  GitProvider,
  GitRepositoryId,
  ProjectId,
  RepositoryWebhook,
  RepositoryWebhookId,
} from '@asciidocollab/domain';
import { createWebhookProviderAdapterRegistry } from '@asciidocollab/infrastructure';
import { gitWebhookRoutes } from '../../../src/routes/git/webhooks';
import { errorHandler } from '../../../src/plugins/error-handler';
import { decorateApp } from '../../helpers/decorate-app';

// Deliberately NO require-auth mock: a provider cannot hold a session, so this route is public and
// authenticates each delivery by its signature instead.

const WEBHOOK_ID = '550e8400-e29b-41d4-a716-446655440061';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440062';
const REPOSITORY_ID = '550e8400-e29b-41d4-a716-446655440063';
const SECRET = 'f'.repeat(64);

/** A registered GitHub webhook for the test project. */
function githubWebhook(): RepositoryWebhook {
  return new RepositoryWebhook(
    RepositoryWebhookId.create(WEBHOOK_ID),
    ProjectId.create(PROJECT_ID),
    GitRepositoryId.create(REPOSITORY_ID),
    GitProvider.create('github'),
    'ACTIVE',
    '42',
  );
}

/** Signs `body` the way GitHub does: `sha256=` + hex HMAC-SHA256 of the raw bytes. */
function githubSignature(body: string, secret: string = SECRET): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

const PUSH_TO_MAIN = JSON.stringify({ ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40) });

interface ServerOptions {
  webhook?: RepositoryWebhook | null;
  database?: boolean;
  rateLimitMax?: number;
  maxBodyBytes?: number;
}

async function buildServer(options: ServerOptions = {}) {
  const { webhook = githubWebhook(), database = true, rateLimitMax = 100, maxBodyBytes = 1024 } = options;
  const recordDelivery = jest.fn(async () => undefined);
  const app = Fastify();
  app.setErrorHandler(errorHandler);
  decorateApp(app, 'config', {
    git: { webhook: { maxBodyBytes, rateLimitMax, rateLimitWindow: 60_000 } },
  });
  decorateApp(app, 'repos', {
    gitRepository: { findByProjectId: jest.fn(async () => ({ currentBranch: 'main' })) },
  });
  decorateApp(app, 'services', {
    repositoryWebhookRepository: database
      ? {
          findById: jest.fn(async () => webhook),
          loadSecret: jest.fn(async () => SECRET),
          recordDelivery,
        }
      : undefined,
    webhookProviderAdapters: createWebhookProviderAdapterRegistry(),
  });
  await app.register(rateLimit, { global: false });
  await app.register(gitWebhookRoutes);
  await app.ready();
  return { app, recordDelivery };
}

function deliver(
  app: FastifyInstance,
  options: { provider?: string; webhookId?: string; body?: string; signature?: string; event?: string } = {},
) {
  const { provider = 'github', webhookId = WEBHOOK_ID, body = PUSH_TO_MAIN, event = 'push' } = options;
  const signature = options.signature ?? githubSignature(body);
  return app.inject({
    method: 'POST',
    url: `/api/git/webhooks/${provider}/${webhookId}`,
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': '72d3162e-cc78-11e3-81ab-4c9367dc0958',
      'x-hub-signature-256': signature,
    },
    payload: body,
  });
}

describe('POST /api/git/webhooks/:provider/:webhookId', () => {
  it('accepts a correctly signed push to the tracked branch and records a refresh request', async () => {
    const { app, recordDelivery } = await buildServer();

    const response = await deliver(app);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ outcome: 'refresh_requested' });
    expect(recordDelivery).toHaveBeenCalledWith(expect.any(RepositoryWebhookId), expect.any(Date), true);
    await app.close();
  });

  it('verifies the signature over the exact bytes received, not a re-serialized body', async () => {
    const { app } = await buildServer();
    // Whitespace a JSON round trip would drop: a parser that re-serialized would break the HMAC.
    const body = '{ "ref" :  "refs/heads/main" }';

    const response = await deliver(app, { body });

    expect(response.statusCode).toBe(202);
    await app.close();
  });

  it('acknowledges a ping without asking for a refresh', async () => {
    const { app, recordDelivery } = await buildServer();
    const body = JSON.stringify({ zen: 'Keep it logically awesome.', hook_id: 42 });

    const response = await deliver(app, { body, event: 'ping' });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ outcome: 'acknowledged' });
    expect(recordDelivery).toHaveBeenCalledWith(expect.any(RepositoryWebhookId), expect.any(Date), false);
    await app.close();
  });

  it('rejects a delivery signed with the wrong secret with 401 and records nothing', async () => {
    const { app, recordDelivery } = await buildServer();

    const response = await deliver(app, { signature: githubSignature(PUSH_TO_MAIN, 'not-the-secret') });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: 'webhook_rejected', message: expect.any(String) } });
    expect(recordDelivery).not.toHaveBeenCalled();
    await app.close();
  });

  it('rejects an unsigned delivery with 401', async () => {
    const { app } = await buildServer();

    const response = await app.inject({
      method: 'POST',
      url: `/api/git/webhooks/github/${WEBHOOK_ID}`,
      headers: { 'content-type': 'application/json', 'x-github-event': 'push' },
      payload: PUSH_TO_MAIN,
    });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('answers an unknown webhook id exactly as it answers a bad signature, so ids cannot be probed', async () => {
    const { app } = await buildServer({ webhook: null });

    const unknown = await deliver(app, { webhookId: '550e8400-e29b-41d4-a716-446655440099' });
    const malformed = await deliver(app, { webhookId: 'not-a-uuid' });

    expect(unknown.statusCode).toBe(401);
    expect(malformed.statusCode).toBe(401);
    expect(unknown.json()).toEqual(malformed.json());
    await app.close();
  });

  it('rejects a delivery addressed to the wrong provider for the webhook with 401', async () => {
    const { app } = await buildServer();

    const response = await deliver(app, { provider: 'gitlab' });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('returns 404 for a provider this server does not support', async () => {
    const { app } = await buildServer();

    const response = await deliver(app, { provider: 'sourcehut' });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('refuses a body larger than the configured cap with 413 before verifying it', async () => {
    const { app, recordDelivery } = await buildServer({ maxBodyBytes: 64 });
    const body = JSON.stringify({ ref: 'refs/heads/main', padding: 'x'.repeat(200) });

    const response = await deliver(app, { body });

    expect(response.statusCode).toBe(413);
    expect(recordDelivery).not.toHaveBeenCalled();
    await app.close();
  });

  it('accepts a form-encoded or untyped body as raw bytes too, since the signature covers whatever was sent', async () => {
    const { app } = await buildServer();
    const body = 'payload=%7B%7D';

    const response = await app.inject({
      method: 'POST',
      url: `/api/git/webhooks/github/${WEBHOOK_ID}`,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-github-event': 'ping',
        'x-hub-signature-256': githubSignature(body),
      },
      payload: body,
    });

    expect(response.statusCode).toBe(202);
    await app.close();
  });

  it('rate-limits deliveries per client', async () => {
    const { app } = await buildServer({ rateLimitMax: 1 });

    await deliver(app);
    const response = await deliver(app);

    expect(response.statusCode).toBe(429);
    await app.close();
  });

  it('answers 503 when the server has no database to look the webhook up in', async () => {
    const { app } = await buildServer({ database: false });

    const response = await deliver(app);

    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
