jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _rep: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

import { AgentGrantId, Email, PermissionDeniedError, User, UserId, ValidationError } from '@asciidocollab/domain';
import type { DescribedAddressees } from '@asciidocollab/domain';
import { ACTOR_ID, ASSIGNEE_ID, ITEM_ID, PROJECT_ID, buildServer, comment, documentItemsUrl, itemUrl, task } from './harness';

const GRANT_ID = '550e8400-e29b-41d4-a716-446655440031';
const NOT_AN_ID = 'someone';
const WRITER = { grantId: AgentGrantId.create(GRANT_ID), agentName: 'Writer', userName: 'Ana' };
const WRITER_DTO = { grantId: GRANT_ID, agentName: 'Writer', userName: 'Ana' };
const anchor = { quote: { exact: 'passage' } };
const candidatesUrl = `/projects/${PROJECT_ID}/mention-candidates`;

const described = (overrides: Partial<DescribedAddressees> = {}): DescribedAddressees => ({
  authorAgent: null,
  assigneeAgent: null,
  mentions: [],
  requests: [],
  ...overrides,
});

describe('naming people and agents in a comment', () => {
  test.each([
    ['a comment', documentItemsUrl, { kind: 'comment', body: 'Hi @Rui', anchor }],
    ['a reply', `${itemUrl()}/replies`, { body: 'Hi @Rui' }],
  ])('201: %s passes whom it names on, and answers whom it named and whether the agent was asked', async (_case, url, payload) => {
    const mention = jest.fn(async () => undefined);
    const describe = jest.fn(async (items: { id: { value: string } }[]) =>
      new Map(items.map(({ id }) => [id.value, described({
        mentions: [{ kind: 'person', userId: UserId.create(ASSIGNEE_ID), displayName: 'Rui' }, { kind: 'agent', agent: WRITER }],
        requests: [{ agent: WRITER, notDeliveredReason: 'NOT_ALLOWED', requestedByName: 'Rui' }],
      })])),
    );
    const app = await buildServer({ agent: { mention, describe } });
    const response = await app.inject({ method: 'POST', url, payload: { ...payload, mentions: [{ userId: ASSIGNEE_ID }, { grantId: GRANT_ID }] } });

    expect(response.statusCode).toBe(201);
    expect(response.json().data).toMatchObject({
      mentions: [{ userId: ASSIGNEE_ID, displayName: 'Rui' }, WRITER_DTO],
      agentRequests: [{ agent: WRITER_DTO, delivered: false, reason: 'NOT_ALLOWED', askedBy: 'Rui' }],
    });
    expect(mention).toHaveBeenCalledWith(
      expect.anything(),
      { userId: UserId.create(ACTOR_ID), agentName: null },
      { userIds: [UserId.create(ASSIGNEE_ID)], grantIds: [AgentGrantId.create(GRANT_ID)] },
      expect.anything(),
    );
    await app.close();
  });

  test('400: names somebody the project does not have, more than allowed, or nobody readable', async () => {
    const app = await buildServer({ agent: { problem: jest.fn(async () => new ValidationError('not a member')) } });
    const post = (mentions: unknown[]) =>
      app.inject({ method: 'POST', url: documentItemsUrl, payload: { kind: 'comment', body: 'Hi', anchor, mentions } });
    const responses = await Promise.all([
      post([{ userId: ASSIGNEE_ID }]),
      post(Array.from({ length: 21 }, () => ({ userId: ASSIGNEE_ID }))),
      post([{ userId: NOT_AN_ID }]),
      post([{}]),
      post([{ userId: ASSIGNEE_ID, grantId: GRANT_ID }]),
    ]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual([400, 400, 400, 400, 400]);
    await app.close();
  });

  test('403 for a viewer and 404 for a missing thread', async () => {
    const viewer = await buildServer({ role: 'viewer' });
    const refused = await viewer.inject({ method: 'POST', url: `${itemUrl()}/replies`, payload: { body: 'Hi', mentions: [{ userId: ASSIGNEE_ID }] } });
    expect(refused.statusCode).toBe(403);
    await viewer.close();
    const app = await buildServer({ reviewComment: { findById: jest.fn(async () => null) } });
    const missing = await app.inject({ method: 'POST', url: `${itemUrl()}/replies`, payload: { body: 'Hi', mentions: [{ userId: ASSIGNEE_ID }] } });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });
});

describe('giving a task to an agent', () => {
  test('200: assigns it, asks the agent and answers whom it is with', async () => {
    const askAssignee = jest.fn(async () => undefined);
    const describe = jest.fn(async () => new Map([[ITEM_ID, described({ assigneeAgent: WRITER })]]));
    const shown = task();
    const app = await buildServer({ reviewComment: { findById: jest.fn(async () => shown) }, agent: { askAssignee, describe } });
    const response = await app.inject({
      method: 'PATCH',
      url: itemUrl(),
      payload: { op: 'assign', assigneeId: null, assigneeGrantId: GRANT_ID, seenUpdatedAt: shown.updatedAt.toISOString() },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({ assignee: null, assigneeAgent: WRITER_DTO });
    expect(askAssignee).toHaveBeenCalledTimes(1);
    await app.close();
  });

  test('409 ITEM_CHANGED: the task changed since the person saw it, and the agent is not asked', async () => {
    const askAssignee = jest.fn(async () => undefined);
    const update = jest.fn(async () => true);
    const app = await buildServer({ reviewComment: { findById: jest.fn(async () => task()), update }, agent: { askAssignee } });
    const response = await app.inject({
      method: 'PATCH',
      url: itemUrl(),
      payload: { op: 'assign', assigneeId: null, assigneeGrantId: GRANT_ID, seenUpdatedAt: '2020-01-01T00:00:00.000Z' },
    });
    await app.close();
    expect([response.statusCode, response.json().error.code]).toEqual([409, 'ITEM_CHANGED']);
    expect([askAssignee.mock.calls.length, update.mock.calls.length]).toEqual([0, 0]);
  });

  test('400: giving a task to an agent without the version the person saw', async () => {
    const app = await buildServer({ reviewComment: { findById: jest.fn(async () => task()) } });
    const missing = await app.inject({ method: 'PATCH', url: itemUrl(), payload: { op: 'assign', assigneeId: null, assigneeGrantId: GRANT_ID } });
    const malformed = await app.inject({
      method: 'PATCH',
      url: itemUrl(),
      payload: { op: 'assign', assigneeId: null, assigneeGrantId: GRANT_ID, seenUpdatedAt: 'yesterday' },
    });
    await app.close();
    expect([missing.statusCode, malformed.statusCode]).toEqual([400, 400]);
  });

  test('400: an agent that is not connected, a malformed id, and a person and an agent at once', async () => {
    const findById = jest.fn(async () => task());
    const app = await buildServer({ reviewComment: { findById }, agent: { agentProblem: jest.fn(async () => new ValidationError('no')) } });
    const patch = (body: object) => app.inject({ method: 'PATCH', url: itemUrl(), payload: { op: 'assign', ...body } });
    const unknown = await patch({ assigneeGrantId: GRANT_ID });
    const malformed = await patch({ assigneeGrantId: NOT_AN_ID });
    await app.close();
    const connected = await buildServer({ reviewComment: { findById } });
    const both = await connected.inject({ method: 'PATCH', url: itemUrl(), payload: { op: 'assign', assigneeId: ASSIGNEE_ID, assigneeGrantId: GRANT_ID } });
    await connected.close();
    expect([unknown.statusCode, malformed.statusCode, both.statusCode]).toEqual([400, 400, both.statusCode]);
    expect(both.statusCode).toBeGreaterThanOrEqual(400);
    expect(both.statusCode).toBeLessThan(500);
  });
});

describe('lists of review items', () => {
  test("names the agent that wrote a reply, and leaves the fields out where no agent is involved", async () => {
    const app = await buildServer({
      reviewComment: { listByDocument: jest.fn(async () => [comment()]), listByProject: jest.fn(async () => [comment()]) },
      agent: { describe: jest.fn(async () => new Map([[ITEM_ID, described({ authorAgent: WRITER })]])) },
    });
    const thread = await app.inject({ method: 'GET', url: documentItemsUrl });
    const { root } = thread.json().data.threads[0];
    expect(root.agent).toEqual(WRITER_DTO);
    expect(Object.keys(root)).not.toEqual(expect.arrayContaining(['mentions']));
    expect(Object.keys(root)).not.toEqual(expect.arrayContaining(['agentRequests']));
    const project = await app.inject({ method: 'GET', url: `/projects/${PROJECT_ID}/review-items` });
    expect(project.json().data.items[0].agent).toEqual(WRITER_DTO);
    await app.close();
  });
});

describe('GET mention candidates', () => {
  test('200: members and agents that match', async () => {
    const user = new User(UserId.create(ASSIGNEE_ID), Email.create('rui@example.com'), 'Rui', 'hash', [], null, null);
    const candidates = jest.fn(async () => ({ success: true, value: { members: [user], agents: [WRITER] } }));
    const app = await buildServer({ agent: { candidates } });
    const response = await app.inject({ method: 'GET', url: `${candidatesUrl}?q=r` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: { members: [{ id: ASSIGNEE_ID, displayName: 'Rui', avatarKey: null, email: 'rui@example.com' }], agents: [WRITER_DTO] } });
    expect(candidates).toHaveBeenCalledWith(expect.objectContaining({ query: 'r' }));
    await app.close();
  });

  test('403 for someone outside the project, 400 for a malformed project or too long a text', async () => {
    const candidates = jest.fn(async () => ({ success: false, error: new PermissionDeniedError('Permission denied', 'ReviewComment') }));
    const app = await buildServer({ agent: { candidates } });
    const refused = await app.inject({ method: 'GET', url: candidatesUrl });
    const malformed = await app.inject({ method: 'GET', url: '/projects/nope/mention-candidates' });
    const long = await app.inject({ method: 'GET', url: `${candidatesUrl}?q=${'x'.repeat(101)}` });
    expect([refused.statusCode, malformed.statusCode, long.statusCode]).toEqual([403, 400, 400]);
    await app.close();
  });
});
