import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import {
  AgentPolicyNeedsGitError,
  AgentRefusal,
  AgentRefusedError,
  CollaborativeDocumentUnavailableError,
  FileNodeNotFoundError,
  GitOperationInProgressError,
  PermissionDeniedError,
  ProjectNotFoundError,
  ValidationError,
} from '@asciidocollab/domain';
import { AGENT_PROBLEM_TYPE_BASE, untrustedText } from '@asciidocollab/shared';
import { DatabaseContentionError } from '@asciidocollab/infrastructure';
import {
  conflictProblem,
  domainErrorProblem,
  installAgentProblemDetails,
  installOAuthErrorHandling,
  refusalProblem,
  sendAgentProblem,
  sendOAuthError,
} from '../../src/plugins/agent-problem-details';

const MISSING_ID = '550e8400-e29b-41d4-a716-446655440009';

async function buildAgentScope(register: (scope: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.get('/browser', async () => {
    throw new Error('browser failure');
  });
  await app.register(
    async (scope) => {
      installAgentProblemDetails(scope);
      register(scope);
    },
    { prefix: '/agent/v1' },
  );
  await app.ready();
  return app;
}

async function injectJson(
  app: FastifyInstance,
  url: string,
  method: 'GET' | 'POST' = 'GET',
  payload?: Record<string, unknown>,
) {
  const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  return { response, body: JSON.parse(response.body) };
}

describe('agent problem details', () => {
  it('answers a refusal with its reason and the problem+json content type', async () => {
    const app = await buildAgentScope((scope) => {
      scope.get('/refused', async (_request, reply) => sendAgentProblem(reply, refusalProblem(AgentRefusal.create('project_policy'))));
    });
    const { response, body } = await injectJson(app, '/agent/v1/refused');
    expect(response.statusCode).toBe(403);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(body).toEqual({
      type: `${AGENT_PROBLEM_TYPE_BASE}/refused`,
      title: 'Refused',
      status: 403,
      detail: AgentRefusal.create('project_policy').detail,
      refusal: { reason: 'project_policy', detail: AgentRefusal.create('project_policy').detail },
    });
    await app.close();
  });

  it('answers a resource outside the grant exactly as a missing one', async () => {
    const app = await buildAgentScope((scope) => {
      scope.get('/outside', async (_request, reply) => sendAgentProblem(reply, refusalProblem(AgentRefusal.notInGrant())));
      scope.get('/missing', async (_request, reply) => sendAgentProblem(reply, domainErrorProblem(new FileNodeNotFoundError(MISSING_ID))));
      scope.get('/thrown-outside', async () => {
        throw new AgentRefusedError(AgentRefusal.notInGrant());
      });
    });
    const outside = await app.inject({ method: 'GET', url: '/agent/v1/outside' });
    const missing = await app.inject({ method: 'GET', url: '/agent/v1/missing' });
    const thrown = await app.inject({ method: 'GET', url: '/agent/v1/thrown-outside' });
    expect(outside.statusCode).toBe(404);
    expect(outside.body).toBe(missing.body);
    expect(thrown.body).toBe(missing.body);
    expect(missing.body).not.toContain(MISSING_ID);
    await app.close();
  });

  it('answers claimed with 409 and a quota refusal with 403', () => {
    expect(refusalProblem(AgentRefusal.create('claimed')).status).toBe(409);
    expect(refusalProblem(AgentRefusal.create('quota'))).toMatchObject({ status: 403, refusal: { reason: 'quota' } });
  });

  it('lets a size refusal choose between 413 and 422', () => {
    expect(refusalProblem(AgentRefusal.create('limit')).status).toBe(422);
    expect(refusalProblem(AgentRefusal.create('limit'), 413).status).toBe(413);
  });

  it('lists edit conflicts on a 409', () => {
    const problem = conflictProblem([{ index: 1, reason: 'changed', current: untrustedText('now') }]);
    expect(problem).toMatchObject({ status: 409, type: `${AGENT_PROBLEM_TYPE_BASE}/edit_conflict` });
    expect(problem.conflicts).toEqual([{ index: 1, reason: 'changed', current: { untrusted: true, text: 'now' } }]);
  });

  it('maps domain errors to statuses without their messages', () => {
    expect(domainErrorProblem(new ProjectNotFoundError(MISSING_ID))).toMatchObject({ status: 404 });
    expect(domainErrorProblem(new GitOperationInProgressError())).toMatchObject({
      status: 409, type: `${AGENT_PROBLEM_TYPE_BASE}/git_operation_in_progress`,
    });
    expect(domainErrorProblem(new AgentPolicyNeedsGitError())).toMatchObject({ status: 409 });
    expect(domainErrorProblem(new PermissionDeniedError('member 42 lacks role'))).toMatchObject({
      status: 403, refusal: { reason: 'role' },
    });
    const invalid = domainErrorProblem(new ValidationError('secret internal path /var/lib'));
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(invalid)).not.toContain('/var/lib');
    expect(domainErrorProblem(new CollaborativeDocumentUnavailableError())).toMatchObject({
      status: 503, type: `${AGENT_PROBLEM_TYPE_BASE}/collaboration_unavailable`,
    });
  });

  it('answers a thrown refusal through the scope error handler', async () => {
    const app = await buildAgentScope((scope) => {
      scope.get('/thrown', async () => {
        throw new AgentRefusedError(AgentRefusal.create('scope'));
      });
    });
    const { response, body } = await injectJson(app, '/agent/v1/thrown');
    expect(response.statusCode).toBe(403);
    expect(body.refusal.reason).toBe('scope');
    await app.close();
  });

  it('hides an unexpected failure behind a generic 500', async () => {
    const app = await buildAgentScope((scope) => {
      scope.get('/boom', async () => {
        throw new Error('connection string postgres://user:pw@db');
      });
    });
    const { response, body } = await injectJson(app, '/agent/v1/boom');
    expect(response.statusCode).toBe(500);
    expect(body).toMatchObject({ type: `${AGENT_PROBLEM_TYPE_BASE}/internal_error`, status: 500 });
    expect(response.body).not.toContain('postgres');
    await app.close();
  });

  it('answers a database busy with concurrent writes with a retryable 503, never a 500', async () => {
    const app = await buildAgentScope((scope) => {
      scope.post('/busy', async () => {
        throw new DatabaseContentionError({ cause: new Error('could not serialize access') });
      });
    });
    const { response, body } = await injectJson(app, '/agent/v1/busy', 'POST');
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    expect(body).toMatchObject({ type: `${AGENT_PROBLEM_TYPE_BASE}/busy`, status: 503 });
    expect(response.body).not.toContain('serialize');
    await app.close();
  });

  it('answers a schema violation with a 400 problem', async () => {
    const app = await buildAgentScope((scope) => {
      scope.post('/validated', {
        schema: { body: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } } },
      }, async () => ({ ok: true }));
    });
    const { response, body } = await injectJson(app, '/agent/v1/validated', 'POST', { nope: 1 });
    expect(response.statusCode).toBe(400);
    expect(body).toMatchObject({ type: `${AGENT_PROBLEM_TYPE_BASE}/invalid_request`, status: 400 });
    await app.close();
  });

  it('answers a rate-limited request with 429 and Retry-After', async () => {
    const app = await buildAgentScope((scope) => {
      scope.get('/limited', async (_request, reply) => {
        reply.header('retry-after', '42');
        throw Object.assign(new Error('Rate limit exceeded'), { statusCode: 429 });
      });
    });
    const { response, body } = await injectJson(app, '/agent/v1/limited');
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('42');
    expect(body).toMatchObject({ type: `${AGENT_PROBLEM_TYPE_BASE}/rate_limited`, status: 429 });
    await app.close();
  });

  it('answers an unknown agent route with a 404 problem', async () => {
    const app = await buildAgentScope(() => {});
    const { response, body } = await injectJson(app, '/agent/v1/nowhere');
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(body.type).toBe(`${AGENT_PROBLEM_TYPE_BASE}/not_found`);
    await app.close();
  });

  it('leaves the browser routes on their own error handling', async () => {
    const app = await buildAgentScope(() => {});
    const response = await app.inject({ method: 'GET', url: '/browser' });
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).not.toMatch(/problem\+json/);
    await app.close();
  });
});

async function buildOAuthScope(register: (scope: FastifyInstance) => void): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(
    async (scope) => {
      installOAuthErrorHandling(scope);
      register(scope);
    },
    { prefix: '/oauth' },
  );
  await app.ready();
  return app;
}

describe('OAuth error answers', () => {
  it('sends the RFC 6749 shape and forbids caching', async () => {
    const app = await buildOAuthScope((scope) => {
      scope.post('/token', async (_request, reply) => sendOAuthError(reply, 400, 'invalid_grant', 'The code was already used.'));
    });
    const { response, body } = await injectJson(app, '/oauth/token', 'POST');
    expect(response.statusCode).toBe(400);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(body).toEqual({ error: 'invalid_grant', error_description: 'The code was already used.' });
    await app.close();
  });

  it('answers a schema violation with invalid_request and a failure with server_error', async () => {
    const app = await buildOAuthScope((scope) => {
      scope.post('/token', {
        schema: { body: { type: 'object', required: ['grant_type'], properties: { grant_type: { type: 'string' } } } },
      }, async () => ({ ok: true }));
      scope.post('/revoke', async () => {
        throw new Error('database password leaked');
      });
    });
    const invalid = await injectJson(app, '/oauth/token', 'POST', {});
    expect(invalid.response.statusCode).toBe(400);
    expect(invalid.body.error).toBe('invalid_request');
    const failed = await injectJson(app, '/oauth/revoke', 'POST');
    expect(failed.response.statusCode).toBe(500);
    expect(failed.body).toEqual({ error: 'server_error' });
    await app.close();
  });

  it('answers a database busy with concurrent writes with temporarily_unavailable and Retry-After', async () => {
    const app = await buildOAuthScope((scope) => {
      scope.post('/token', async () => {
        throw new DatabaseContentionError();
      });
    });
    const { response, body } = await injectJson(app, '/oauth/token', 'POST');
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    expect(body.error).toBe('temporarily_unavailable');
    await app.close();
  });

  it('answers a rate-limited request with temporarily_unavailable and Retry-After', async () => {
    const app = await buildOAuthScope((scope) => {
      scope.post('/token', async (_request, reply) => {
        reply.header('retry-after', '7');
        throw Object.assign(new Error('Rate limit exceeded'), { statusCode: 429 });
      });
    });
    const { response, body } = await injectJson(app, '/oauth/token', 'POST');
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('7');
    expect(body.error).toBe('temporarily_unavailable');
    await app.close();
  });
});
