import { ListMentionCandidatesUseCase, MENTION_CANDIDATES_MAX, PermissionDeniedError, ProjectMember, Role, User, UserId, Email } from '../../../src';
import { GRANT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { EDITOR, STRANGER, VIEWER, peopleWorld, type PeopleWorld } from './people-world';

async function list(world: PeopleWorld, query: string, actorId: UserId = VIEWER) {
  const useCase = new ListMentionCandidatesUseCase({ members: world.members, users: world.users, grants: world.grants, clients: world.clients });
  return useCase.execute({ actorId, projectId: PROJECT, query });
}

describe('ListMentionCandidatesUseCase', () => {
  it('offers the members and the connected agents, each agent with whom it acts for', async () => {
    const world = await peopleWorld();
    const result = await list(world, '');
    if (!result.success) throw result.error;
    expect(result.value.members.map(({ id, displayName }) => [id.value, displayName])).toEqual([
      [USER.value, 'Ana'],
      [EDITOR.value, 'Rui'],
      [VIEWER.value, 'Vera'],
    ]);
    expect(result.value.agents).toEqual([{ grantId: GRANT, agentName: 'Writer', userName: 'Ana' }]);
  });

  it("finds people by name, and agents by their name or their user's", async () => {
    const world = await peopleWorld();
    expect(await list(world, ' rU')).toMatchObject({ value: { members: [{ displayName: 'Rui' }], agents: [] } });
    expect(await list(world, 'writ')).toMatchObject({ value: { members: [], agents: [{ agentName: 'Writer' }] } });
    expect(await list(world, 'ana')).toMatchObject({ value: { members: [{ displayName: 'Ana' }], agents: [{ agentName: 'Writer' }] } });
  });

  it('offers a short list however large the project is', async () => {
    const world = await peopleWorld();
    for (let index = 0; index < MENTION_CANDIDATES_MAX + 5; index += 1) {
      const id = UserId.create(uuid(2000 + index));
      await world.users.save(new User(id, Email.create(`p${index}@example.com`), `Person ${index}`, 'hash', [], null, null));
      await world.members.addMember(new ProjectMember(PROJECT, id, Role.create('viewer')));
    }
    const result = await list(world, 'person');
    expect(result.success && result.value.members).toHaveLength(MENTION_CANDIDATES_MAX);
  });

  it('refuses someone who is not in the project', async () => {
    const world = await peopleWorld();
    const result = await list(world, '', STRANGER);
    expect(!result.success && result.error).toBeInstanceOf(PermissionDeniedError);
  });
});
