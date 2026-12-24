import Fastify from 'fastify';
import {
  AgentGrantId,
  AgentStateTransitionError,
  GitOperationInProgressError,
  PendingAction,
  PendingActionId,
  PendingActionNotFoundError,
  PermissionDeniedError,
  ProjectId,
  ProjectNotFoundError,
  ReauthenticationRequiredError,
  UserId,
} from '@asciidocollab/domain';
import { pendingActionRoutes } from '../../../src/routes/projects/pending-actions';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const ACTION_ID = '550e8400-e29b-41d4-a716-446655440004';
const AT = new Date('2026-12-20T12:00:00.000Z');
const approve = jest.fn();
const reject = jest.fn();
const readImage = jest.fn();

/** Builds the routes with scripted use cases. */
async function buildTestServer(rateLimitMax = 60, reauthAt?: number) {
  const app = Fastify();
  app.addHook('onRequest', (request, _reply, done) => {
    Object.assign(request, { session: reauthAt === undefined ? {} : { reauthAt } });
    done();
  });
  const limit = { rateLimitMax, rateLimitWindow: 60_000 };
  const { default: rateLimit } = await import('@fastify/rate-limit');
  await app.register(rateLimit, { global: false });
  decorateApp(app, 'config', { agent: { browser: { pendingActionApprove: limit, pendingActionReject: limit } } });
  decorateApp(app, 'agent', {
    approvePendingAction: { execute: approve },
    rejectPendingAction: { execute: reject },
    readPendingActionImage: { execute: readImage },
  });
  await app.register(pendingActionRoutes);
  await app.ready();
  return app;
}

/** An action as it stands after a decision. */
function decided(state: 'APPLIED' | 'FAILED' | 'REJECTED', failureReason: string | null = null): PendingAction {
  return PendingAction.create({
    id: PendingActionId.create(ACTION_ID),
    projectId: ProjectId.create(PROJECT_ID),
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440003'),
    requestedById: null,
    kind: 'OVERSIZE_EDIT',
    payload: {},
    effects: ['Changes one.adoc'],
    state,
    decidedById: UserId.create(ACTOR_ID),
    decidedAt: AT,
    failureReason,
    expiresAt: new Date(AT.getTime() + 1000),
    createdAt: AT,
  });
}

beforeEach(() => jest.clearAllMocks());

describe.each([
  ['approve', approve, 'APPLIED'],
  ['reject', reject, 'REJECTED'],
] as const)('POST /projects/:projectId/pending-actions/:id/%s', (verb, useCase, state) => {
  const url = `/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}/${verb}`;

  it('records the decision and answers what came of it', async () => {
    useCase.mockResolvedValue({ success: true, value: decided(state) });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ state, failureReason: null });
    const input = useCase.mock.calls[0]?.[0];
    expect([input.actorId.value, input.projectId.value, input.actionId.value]).toEqual([ACTOR_ID, PROJECT_ID, ACTION_ID]);
    await app.close();
  });

  it.each([
    ['a person who may not decide', new PermissionDeniedError('x', 'PendingAction', ACTION_ID, 'not_a_member'), 403, 'FORBIDDEN'],
    ['a missing action', new PendingActionNotFoundError(), 404, 'NOT_FOUND'],
    ['one decided or expired before', new AgentStateTransitionError('x'), 409, 'not_waiting'],
  ])('answers %s', async (_case, error, status, code) => {
    useCase.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url });
    expect([response.statusCode, response.json().error.code]).toEqual([status, code]);
    await app.close();
  });

  it('has its own rate limit and refuses a malformed id', async () => {
    useCase.mockResolvedValue({ success: true, value: decided(state) });
    const app = await buildTestServer(1);
    expect(await app.inject({ method: 'POST', url: url.replace(ACTION_ID, 'nope') })).toMatchObject({ statusCode: 400 });
    const statuses = [await app.inject({ method: 'POST', url }), await app.inject({ method: 'POST', url })].map(({ statusCode }) => statusCode);
    expect(statuses).toContain(429);
    await app.close();
  });
});

it('says why an approved change was not made, and that git is at work', async () => {
  approve.mockResolvedValueOnce({ success: true, value: decided('FAILED', 'The text was changed.') });
  approve.mockResolvedValueOnce({ success: false, error: new GitOperationInProgressError() });
  const app = await buildTestServer();
  const url = `/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}/approve`;
  const failed = await app.inject({ method: 'POST', url });
  expect(failed.json()).toEqual({ state: 'FAILED', failureReason: 'The text was changed.' });
  const busy = await app.inject({ method: 'POST', url });
  expect([busy.statusCode, busy.json().error.code]).toEqual([409, 'git_operation_in_progress']);
  await app.close();
});

describe('approving what needs the password entered again', () => {
  const url = `/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}/approve`;

  it('hands the use case when the person last entered their password', async () => {
    approve.mockResolvedValue({ success: true, value: decided('APPLIED') });
    const app = await buildTestServer(60, AT.getTime());
    await app.inject({ method: 'POST', url });
    expect(approve.mock.calls[0]?.[0].reauthenticatedAt).toEqual(AT);
    await app.close();
  });

  it('hands the use case nothing when the person has not entered it again', async () => {
    approve.mockResolvedValue({ success: true, value: decided('APPLIED') });
    const app = await buildTestServer();
    await app.inject({ method: 'POST', url });
    expect(approve.mock.calls[0]?.[0].reauthenticatedAt).toBeNull();
    await app.close();
  });

  it('answers 401 reauth_required when the password is needed again, with the action still waiting', async () => {
    approve.mockResolvedValue({ success: false, error: new ReauthenticationRequiredError() });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'POST', url });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: 'reauth_required', message: 'Enter your password again to approve this' } });
    await app.close();
  });
});

describe('GET /projects/:projectId/pending-actions/:id/image', () => {
  const url = `/projects/${PROJECT_ID}/pending-actions/${ACTION_ID}/image`;

  it('serves the new image unchanged, as a download the browser does not sniff', async () => {
    readImage.mockResolvedValue({ success: true, value: { mediaType: 'image/png', bytes: Buffer.from('png bytes'), filename: 'cover.png' } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(Buffer.from('png bytes'));
    expect(response.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'content-disposition': expect.stringContaining('attachment'),
    });
    expect(response.headers['content-security-policy']).toBeUndefined();
    const input = readImage.mock.calls[0]?.[0];
    expect([input.actorId.value, input.projectId.value, input.actionId.value]).toEqual([ACTOR_ID, PROJECT_ID, ACTION_ID]);
    await app.close();
  });

  it('serves an SVG in a sandbox that runs no script and loads nothing', async () => {
    readImage.mockResolvedValue({ success: true, value: { mediaType: 'image/svg+xml', bytes: Buffer.from('<svg/>'), filename: 'logo.svg' } });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
    await app.close();
  });

  it.each([
    ['a non-member', new PermissionDeniedError('Permission denied'), 403],
    ['a missing project', new ProjectNotFoundError(PROJECT_ID), 404],
    ['an action without an image', new PendingActionNotFoundError(), 404],
  ])('answers %s', async (_name, error, status) => {
    readImage.mockResolvedValue({ success: false, error });
    const app = await buildTestServer();
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(status);
    await app.close();
  });
});
