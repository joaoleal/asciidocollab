import Fastify, { type FastifyInstance } from 'fastify';
import { memberRoutes } from '../../src/routes/projects/members';
import { requireUuidPathParameters } from '../../src/plugins/uuid-path-parameters';
import { errorHandler } from '../../src/plugins/error-handler';
import { installAgentProblemDetails } from '../../src/plugins/agent-problem-details';
import { buildServer } from '../../src/index';
import { decorateApp } from '../helpers/decorate-app';
import { setupTestEnvironment } from '../helpers/test-environment';

jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const OTHER_ID = '550e8400-e29b-41d4-a716-446655440003';

/** Echoes the parameters a request reached the handler with. */
async function echoParameters(request: { params: unknown }): Promise<unknown> {
  return request.params;
}

/**
 * A bare server with the path-parameter rule installed, the browser error handler, and a few routes
 * whose parameters are and are not identifiers.
 *
 * @returns The server, not yet ready.
 */
function serverWithTheRule(): FastifyInstance {
  const app = Fastify();
  requireUuidPathParameters(app);
  app.setErrorHandler(errorHandler);
  decorateApp(app, 'repos', {
    projectMember: { findByCompositeKey: jest.fn().mockResolvedValue(null) },
    auditLog: { save: jest.fn() },
  });
  decorateApp(app, 'agent', { endAgentGrant: { removeMember: jest.fn().mockResolvedValue([]) } });
  app.register(memberRoutes);
  app.get('/things/:projectId/files/:fileId', echoParameters);
  app.get('/things/:projectId/pdf-extensions/:extensionId', echoParameters);
  app.get('/hooks/:provider/:webhookId', echoParameters);
  app.get(
    '/schemaed/:id',
    { schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } } },
    echoParameters,
  );
  return app;
}

describe('identifiers in a request path', () => {
  it('answers 400, not 500, when a member route is called with a user id that is not a UUID', async () => {
    const app = serverWithTheRule();
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${PROJECT_ID}/members/undefined`,
      payload: { role: 'editor' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
    await app.close();
  });

  it('answers 400 when the project id of a route without its own parameter schema is not a UUID', async () => {
    const app = serverWithTheRule();
    const response = await app.inject({ method: 'GET', url: `/things/nope/files/${OTHER_ID}` });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('refuses a UUID of another version, which no stored id ever is', async () => {
    const app = serverWithTheRule();
    const response = await app.inject({ method: 'GET', url: `/schemaed/550e8400-e29b-11d4-a716-446655440001` });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('lets UUIDs through to the handler, in either case', async () => {
    const app = serverWithTheRule();
    const upper = OTHER_ID.toUpperCase();
    const response = await app.inject({ method: 'GET', url: `/things/${PROJECT_ID}/files/${upper}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ projectId: PROJECT_ID, fileId: upper });
    await app.close();
  });

  it('leaves parameters that are not stored ids alone: a PDF extension name and a webhook path', async () => {
    const app = serverWithTheRule();
    const extension = await app.inject({ method: 'GET', url: `/things/${PROJECT_ID}/pdf-extensions/pdf-theme-fonts` });
    expect(extension.statusCode).toBe(200);
    const webhook = await app.inject({ method: 'GET', url: '/hooks/github/not-a-uuid' });
    expect(webhook.statusCode).toBe(200);
    await app.close();
  });

  it('still tells a caller who is not signed in 401 first, whatever the path names', async () => {
    const app = Fastify();
    requireUuidPathParameters(app);
    app.setErrorHandler(errorHandler);
    await app.register(async (scope) => {
      scope.addHook('preHandler', async (_request, reply) => {
        await reply.status(401).send({ error: { code: 'UNAUTHORIZED' } });
      });
      scope.get('/api/projects/:id/members', echoParameters);
    });
    const response = await app.inject({ method: 'GET', url: '/api/projects/some-id/members' });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('answers an agent with a 400 problem when a path id is not a UUID', async () => {
    const app = Fastify();
    requireUuidPathParameters(app);
    await app.register(
      async (scope) => {
        installAgentProblemDetails(scope);
        scope.get('/projects/:projectId/files/:fileId', echoParameters);
      },
      { prefix: '/agent/v1' },
    );
    const response = await app.inject({ method: 'GET', url: `/agent/v1/projects/${PROJECT_ID}/files/undefined` });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json().status).toBe(400);
    await app.close();
  });

  it('is installed on the real server before any route is registered', async () => {
    setupTestEnvironment();
    const app = await buildServer();
    app.get('/probe/:projectId', echoParameters);
    const response = await app.inject({ method: 'GET', url: '/probe/undefined' });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
