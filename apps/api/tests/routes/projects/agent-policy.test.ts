import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import {
  AgentClientId,
  AgentPolicyNeedsGitError,
  PermissionDeniedError,
  ProjectAgentPolicy,
  ProjectId,
  ProjectNotFoundError,
  UserId,
  ValidationError,
} from '@asciidocollab/domain';
import { projectAgentPolicyRoutes } from '../../../src/routes/projects/agent-policy';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const CLIENT_ID = '550e8400-e29b-41d4-a716-446655440003';
const URL = `/projects/${PROJECT_ID}/agent-policy`;
const THRESHOLDS = { deletionThresholdPercent: 30, deletionThresholdChars: 4000 };
const getAgentPolicy = jest.fn();
const updateAgentPolicy = jest.fn();
const listConnectableAgents = jest.fn();

const GENEROUS = { rateLimitMax: 100, rateLimitWindow: 60_000 };

/**
 * Builds the policy routes with scripted use cases.
 *
 * @param policyUpdate - The change route's rate limit.
 * @returns The ready server.
 */
async function buildTestServer(policyUpdate = GENEROUS) {
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { browser: { policyUpdate } } });
  decorateApp(app, 'agent', { getAgentPolicy: { execute: getAgentPolicy }, updateAgentPolicy: { execute: updateAgentPolicy }, listConnectableAgents: { execute: listConnectableAgents } });
  await app.register(projectAgentPolicyRoutes);
  await app.ready();
  return app;
}

/**
 * Builds a policy as an owner left it.
 *
 * @returns A suggest-only policy that allows one client.
 */
function suggestOnly(): ProjectAgentPolicy {
  return ProjectAgentPolicy.defaultFor(ProjectId.create(PROJECT_ID), THRESHOLDS).change(
    { mode: 'SUGGEST_ONLY', allowNewFiles: false },
    { gitConnected: false, by: UserId.create(ACTOR_ID), at: new Date('2026-12-10T10:00:00Z') },
  );
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /projects/:projectId/agent-policy', () => {
  it('shows a member the default policy with the git link', async () => {
    getAgentPolicy.mockResolvedValue({
      success: true,
      value: { policy: ProjectAgentPolicy.defaultFor(ProjectId.create(PROJECT_ID), THRESHOLDS), gitConnected: true },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: URL });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      mode: 'DISABLED',
      allowDirectEdits: false,
      allowNewFiles: true,
      allowGitCommits: false,
      allowPushRequests: false,
      deleteMove: 'WITH_APPROVAL',
      deletionThresholdPercent: 30,
      deletionThresholdChars: 4000,
      allowedClientIds: null,
      gitConnected: true,
      updatedAt: null,
    });
    expect(getAgentPolicy.mock.calls[0]?.[0].value).toBe(ACTOR_ID);
    expect(getAgentPolicy.mock.calls[0]?.[1].value).toBe(PROJECT_ID);
    await app.close();
  });

  it('answers 403 for a non-member', async () => {
    getAgentPolicy.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: URL });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'Permission denied' } });
    await app.close();
  });

  it('answers 404 for a missing project and 400 for a malformed id', async () => {
    getAgentPolicy.mockResolvedValue({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const missing = await app.inject({ method: 'GET', url: URL });
    expect(missing.statusCode).toBe(404);
    const malformed = await app.inject({ method: 'GET', url: '/projects/not-an-id/agent-policy' });
    expect(malformed.statusCode).toBe(400);
    await app.close();
  });
});

describe('GET /projects/:projectId/agent-policy/clients', () => {
  it('names an owner the agents they may let connect', async () => {
    listConnectableAgents.mockResolvedValue({ success: true, value: [{ id: AgentClientId.create(CLIENT_ID), name: 'Writer' }] });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: `${URL}/clients` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ clients: [{ id: CLIENT_ID, name: 'Writer' }] });
    expect(listConnectableAgents.mock.calls[0]?.map(({ value }: { value: string }) => value)).toEqual([ACTOR_ID, PROJECT_ID]);
    await app.close();
  });

  it('answers 403 for anyone but an owner, 404 for a missing project and 400 for a malformed id', async () => {
    const app = await buildTestServer();
    listConnectableAgents.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const refused = await app.inject({ method: 'GET', url: `${URL}/clients` });
    listConnectableAgents.mockResolvedValue({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const missing = await app.inject({ method: 'GET', url: `${URL}/clients` });
    const malformed = await app.inject({ method: 'GET', url: '/projects/not-an-id/agent-policy/clients' });
    expect([refused.statusCode, missing.statusCode, malformed.statusCode]).toEqual([403, 404, 400]);
    await app.close();
  });
});

describe('PUT /projects/:projectId/agent-policy', () => {
  it('lets an owner change part of the policy and answers the policy now in force', async () => {
    updateAgentPolicy.mockResolvedValue({ success: true, value: { policy: suggestOnly(), gitConnected: false } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'SUGGEST_ONLY', allowedClientIds: [CLIENT_ID] } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ mode: 'SUGGEST_ONLY', allowNewFiles: false, updatedAt: '2026-12-10T10:00:00.000Z' });
    const [command] = updateAgentPolicy.mock.calls[0] ?? [];
    expect(command.actorId.value).toBe(ACTOR_ID);
    expect(command.projectId.value).toBe(PROJECT_ID);
    expect(command.change.mode).toBe('SUGGEST_ONLY');
    expect(command.change.allowedClientIds.map((id: { value: string }) => id.value)).toEqual([CLIENT_ID]);
    await app.close();
  });

  it.each([
    ['an unknown mode', { mode: 'SOMETIMES' }],
    ['an unknown field', { mode: 'ALLOWED', approveEverything: true }],
    ['a threshold out of range', { deletionThresholdPercent: 0 }],
    ['a client id that is not one', { allowedClientIds: ['writer-agent'] }],
  ])('refuses %s without calling the use case', async (_case, payload) => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload });
    expect(response.statusCode).toBe(400);
    expect(updateAgentPolicy).not.toHaveBeenCalled();
    await app.close();
  });

  it('answers 400 when the domain finds a value out of range', async () => {
    updateAgentPolicy.mockRejectedValue(new ValidationError('deletionThresholdChars is too large'));
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload: { deletionThresholdChars: 10 } });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('answers 409 git_repository_required for a review-free choice without git', async () => {
    updateAgentPolicy.mockResolvedValue({ success: false, error: new AgentPolicyNeedsGitError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'ALLOWED', allowDirectEdits: true } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('git_repository_required');
    await app.close();
  });

  it('answers 403 for anyone but an owner', async () => {
    updateAgentPolicy.mockResolvedValue({ success: false, error: new PermissionDeniedError('Permission denied') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'ALLOWED' } });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('answers 404 for a missing project', async () => {
    updateAgentPolicy.mockResolvedValue({ success: false, error: new ProjectNotFoundError(PROJECT_ID) });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'ALLOWED' } });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('answers 429 once the configured limit is spent', async () => {
    updateAgentPolicy.mockResolvedValue({ success: true, value: { policy: suggestOnly(), gitConnected: false } });
    const app = await buildTestServer({ rateLimitMax: 1, rateLimitWindow: 60_000 });
    const first = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'SUGGEST_ONLY' } });
    const second = await app.inject({ method: 'PUT', url: URL, payload: { mode: 'SUGGEST_ONLY' } });
    expect([first.statusCode, second.statusCode]).toEqual([200, 429]);
    await app.close();
  });
});
