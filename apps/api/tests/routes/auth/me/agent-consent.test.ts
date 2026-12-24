import Fastify from 'fastify';
import {
  AgentClient,
  AgentClientId,
  AgentOAuthError,
  AgentRefusal,
  AgentRefusedError,
  Email,
  ProjectId,
  Timestamps,
} from '@asciidocollab/domain';
import { agentConsentRoutes } from '../../../../src/routes/auth/me/agent-consent';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440011';
const AT = new Date('2026-12-01T10:00:00Z');

const describeRequest = jest.fn();
const listProjects = jest.fn();

/**
 * The client a consent request names.
 *
 * @param clientId - Its public id, or the address of its ID page.
 * @returns An approved client called Writer.
 */
function writer(clientId = 'writer-agent'): AgentClient {
  return AgentClient.create(
    {
      id: AgentClientId.create('550e8400-e29b-41d4-a716-446655440021'),
      clientId,
      name: 'Writer',
      ownerUserId: null,
      redirectUris: ['https://agent.example.com/cb'],
      grantTypes: ['authorization_code'],
      secretHash: null,
      state: 'APPROVED',
      createdVia: clientId.startsWith('https:') ? 'PRECONFIGURED' : 'ADMIN',
    },
    new Timestamps(AT, AT),
  );
}

/**
 * Builds the routes with scripted consent use cases and one user.
 *
 * @returns The ready server.
 */
async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'agent', {
    decideConsent: { describe: describeRequest },
    listConsentableProjects: { execute: listProjects },
  });
  decorateApp(app, 'repos', {
    user: { findById: jest.fn().mockResolvedValue({ displayName: 'Ada', email: Email.create('ada@example.com') }) },
  });
  await app.register(agentConsentRoutes);
  await app.ready();
  return app;
}

/** A cursor as a page hands it out: the sort key of its last row, longer than an id. */
const NAMED_CURSOR = Buffer.from(JSON.stringify([0, 'A project with a long name that a cursor carries', '550e8400-e29b-41d4-a716-446655440077'])).toString('base64url');

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /auth/me/agent-consent', () => {
  it('shows the agent, the account and what is asked for', async () => {
    describeRequest.mockResolvedValue({
      success: true,
      value: {
        client: writer(),
        returnsTo: { kind: 'web', address: 'agent.example.com' },
        scopes: ['files:read'],
        projectIds: [ProjectId.create(PROJECT_ID)],
        pathPatterns: ['docs/**'],
        latestExpiry: new Date('2027-03-01T00:00:00Z'),
        audience: 'MCP',
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent?requestId=abc' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json().data).toEqual({
      agent: { name: 'Writer', state: 'APPROVED', identity: 'claimed', idPageHost: null },
      returnsTo: { kind: 'web', address: 'agent.example.com' },
      account: { displayName: 'Ada', email: 'ada@example.com' },
      scopes: ['files:read'],
      projects: [PROJECT_ID],
      paths: ['docs/**'],
      latestExpiry: '2027-03-01T00:00:00.000Z',
      audience: 'MCP',
    });
    expect(describeRequest).toHaveBeenCalledWith('abc', expect.objectContaining({ value: '550e8400-e29b-41d4-a716-446655440001' }));
    await app.close();
  });

  it('names the host that vouches for a program with an ID page, and the port access returns to on this computer', async () => {
    describeRequest.mockResolvedValue({
      success: true,
      value: {
        client: writer('https://agent.example.com/oauth/client.json'),
        returnsTo: { kind: 'this_computer', address: '127.0.0.1:33418' },
        scopes: [],
        projectIds: [],
        pathPatterns: [],
        latestExpiry: AT,
        audience: 'MCP',
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent?requestId=abc' });
    expect(response.json().data).toMatchObject({
      agent: { identity: 'verified', idPageHost: 'agent.example.com' },
      returnsTo: { kind: 'this_computer', address: '127.0.0.1:33418' },
    });
    await app.close();
  });

  it('answers an unknown or expired request with 400', async () => {
    describeRequest.mockResolvedValue({ success: false, error: new AgentOAuthError('invalid_request', 'unknown') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent?requestId=gone' });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
    await app.close();
  });

  it('answers 403 while agents are off on the instance', async () => {
    describeRequest.mockResolvedValue({ success: false, error: new AgentRefusedError(AgentRefusal.create('instance_setting')) });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent?requestId=abc' });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('refuses a request without a request id before any lookup', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent' });
    expect(response.statusCode).toBe(400);
    expect(describeRequest).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('GET /auth/me/agent-consent/projects', () => {
  it('hands a page’s cursor to the list as it came, and refuses one that is no cursor', async () => {
    listProjects.mockResolvedValue({ success: true, value: { items: [], total: 0, next: null } });
    const app = await buildTestServer();
    const url = '/auth/me/agent-consent/projects?requestId=abc';
    const accepted = await app.inject({ method: 'GET', url: `${url}&cursor=${NAMED_CURSOR}` });
    expect(accepted.statusCode).toBe(200);
    expect(listProjects).toHaveBeenCalledWith(expect.objectContaining({ after: NAMED_CURSOR }));
    const refused = await app.inject({ method: 'GET', url: `${url}&cursor=not%20a%20cursor` });
    expect(refused.statusCode).toBe(400);
    await app.close();
  });

  it('pages the projects with role, policy and availability', async () => {
    listProjects.mockResolvedValue({
      success: true,
      value: {
        items: [{ id: ProjectId.create(PROJECT_ID), name: 'Book', role: 'editor', policyMode: 'ALLOWED', unavailable: null }],
        total: 3,
        next: PROJECT_ID,
      },
    });
    const app = await buildTestServer();
    const response = await app.inject({
      method: 'GET',
      url: '/auth/me/agent-consent/projects?requestId=abc&q=bo&policy=all&limit=1',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [{ id: PROJECT_ID, name: 'Book', role: 'editor', policyMode: 'ALLOWED', unavailable: null }],
      total: 3,
      nextCursor: PROJECT_ID,
    });
    expect(listProjects).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'abc', query: 'bo', policy: 'all', after: null, limit: 1 }),
    );
    await app.close();
  });

  it('answers a request that is not the user’s with 400', async () => {
    listProjects.mockResolvedValue({ success: false, error: new AgentOAuthError('invalid_request', 'unknown') });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent/projects?requestId=x' });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('answers 403 while agents are off', async () => {
    listProjects.mockResolvedValue({ success: false, error: new AgentRefusedError(AgentRefusal.create('instance_setting')) });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent/projects?requestId=x' });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('refuses a page larger than the maximum', async () => {
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url: '/auth/me/agent-consent/projects?requestId=x&limit=500' });
    expect(response.statusCode).toBe(400);
    expect(listProjects).not.toHaveBeenCalled();
    await app.close();
  });
});
