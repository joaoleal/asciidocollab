import { AGENT_CHANGE_MARKERS_SHOWN, AgentChangeMarker, AgentChangeMarkerId, Email, FileNodeId, FileNodeNotFoundError, ListAgentChangeMarkers, PermissionDeniedError, ProjectNotFoundError, ProjectId, User, UserId } from '../../../src';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { VIEWER } from '../review/decision-world';
import { editWorld } from './agent-edit-world';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';

async function markedWorld() {
  const world = await editWorld();
  const users = new InMemoryUserRepository();
  await users.save(new User(USER, Email.create('rui@example.com'), 'Rui', 'hash', [], null, null, false));
  const file = await world.textFile(PROJECT, 'one.adoc', 'Some text.', 500);
  const document = await world.documents.findByFileNodeId(file);
  if (document === null) throw new Error('no document');
  const mark = async (seq: number, minutes: number) => {
    const marker = AgentChangeMarker.create({
      id: AgentChangeMarkerId.create(uuid(seq)),
      documentId: document.id,
      anchorRelPos: new Uint8Array([seq % 250]),
      grantId: GRANT,
      agentName: 'Writer',
      userId: USER,
      appliedAt: new Date(NOW.getTime() + minutes * 60_000),
    });
    await world.markers.saveAll([marker]);
    return marker;
  };
  const useCase = new ListAgentChangeMarkers({ ...world.dependencies, members: world.members, users, markers: world.markers });
  const list = (overrides: { actorId?: UserId; projectId?: ProjectId; fileNodeId?: FileNodeId } = {}) =>
    useCase.execute({ actorId: VIEWER, projectId: PROJECT, fileNodeId: file, ...overrides });
  return { ...world, file, mark, list, users };
}

describe('ListAgentChangeMarkers', () => {
  it('shows any member what agents changed, the latest first, with whom each acted for', async () => {
    const world = await markedWorld();
    const older = await world.mark(700, 0);
    const newer = await world.mark(701, 5);

    const result = await world.list();

    if (!result.success) throw result.error;
    expect(result.value.map(({ marker }) => marker.id.value)).toEqual([newer.id.value, older.id.value]);
    expect(result.value[0].userName).toBe('Rui');
  });

  it('leaves the name empty once the account is gone', async () => {
    const world = await markedWorld();
    await world.mark(700, 0);
    world.users.findById = async () => null;
    expect(await world.list()).toMatchObject({ success: true, value: [{ userName: '' }] });
  });

  it('asks for a bounded number of marks', async () => {
    const world = await markedWorld();
    const asked: number[] = [];
    world.markers.listForDocument = async (_document, limit) => {
      asked.push(limit);
      return [];
    };
    await world.list();
    expect(asked).toEqual([AGENT_CHANGE_MARKERS_SHOWN]);
  });

  it('refuses a non-member and does not find a missing project or a file of another one', async () => {
    const world = await markedWorld();
    const elsewhere = await world.textFile(OTHER_PROJECT, 'two.adoc', 'x', 600);
    const image = await world.binaryFile(PROJECT, 'logo.png', Buffer.from('x'), 610);
    const errorOf = async (result: ReturnType<typeof world.list>) => {
      const settled = await result;
      return settled.success ? null : settled.error;
    };
    expect(await errorOf(world.list({ actorId: UserId.create(uuid(9)) }))).toBeInstanceOf(PermissionDeniedError);
    expect(await errorOf(world.list({ projectId: ProjectId.create(uuid(998)) }))).toBeInstanceOf(ProjectNotFoundError);
    expect(await errorOf(world.list({ fileNodeId: elsewhere }))).toBeInstanceOf(FileNodeNotFoundError);
    expect(await world.list({ fileNodeId: image })).toEqual({ success: true, value: [] });
  });
});
