import Fastify from 'fastify';
import {
  AgentChangeMarker,
  AgentChangeMarkerId,
  AgentGrantId,
  DocumentId,
  FileNodeNotFoundError,
  PermissionDeniedError,
  ProjectNotFoundError,
  UserId,
} from '@asciidocollab/domain';
import { agentChangeRoutes } from '../../../src/routes/projects/agent-changes';
import { decorateApp } from '../../helpers/decorate-app';

jest.mock('../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const ACTOR_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440002';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440005';
const MARK_ID = '550e8400-e29b-41d4-a716-446655440006';
const URL_PATH = `/projects/${PROJECT_ID}/files/${FILE_ID}/agent-changes`;
const listAgentChanges = jest.fn();

async function get(url = URL_PATH) {
  const app = Fastify();
  decorateApp(app, 'agent', { listAgentChanges: { execute: listAgentChanges } });
  await app.register(agentChangeRoutes);
  const response = await app.inject({ method: 'GET', url });
  await app.close();
  return response;
}

describe('GET /projects/:projectId/files/:fileId/agent-changes', () => {
  it('lists where the changed text is, which agent changed it, for whom and when', async () => {
    const marker = AgentChangeMarker.create({
      id: AgentChangeMarkerId.create(MARK_ID),
      documentId: DocumentId.create('550e8400-e29b-41d4-a716-446655440007'),
      anchorRelPos: new Uint8Array([1, 2, 3]),
      grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440003'),
      agentName: 'Writer',
      userId: UserId.create(ACTOR_ID),
      appliedAt: new Date('2026-12-20T12:00:00.000Z'),
    });
    listAgentChanges.mockResolvedValue({ success: true, value: [{ marker, userName: 'Rui' }] });
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      changes: [{ id: MARK_ID, relPos: 'AQID', agentName: 'Writer', actsFor: 'Rui', appliedAt: '2026-12-20T12:00:00.000Z' }],
    });
    const input = listAgentChanges.mock.calls[0]?.[0];
    expect([input.actorId.value, input.projectId.value, input.fileNodeId.value]).toEqual([ACTOR_ID, PROJECT_ID, FILE_ID]);
  });

  it.each([
    ['a non-member', new PermissionDeniedError('x', 'ReviewComment', PROJECT_ID, 'not_a_member'), 403],
    ['a missing project', new ProjectNotFoundError(PROJECT_ID), 404],
    ['a missing file', new FileNodeNotFoundError(FILE_ID), 404],
  ])('refuses %s', async (_case, error, status) => {
    listAgentChanges.mockResolvedValue({ success: false, error });
    expect(await get()).toMatchObject({ statusCode: status });
  });

  it('refuses a malformed file id', async () => {
    expect(await get(URL_PATH.replace(FILE_ID, 'nope'))).toMatchObject({ statusCode: 400 });
  });
});
