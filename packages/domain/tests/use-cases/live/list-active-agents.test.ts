import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { AGENT_ACTIVITY_WINDOW_MS } from '../../../src/value-objects/live/journal-retention';
import { ListActiveAgentsUseCase } from '../../../src/use-cases/live/list-active-agents';
import { GRANT, PROJECT, liveWorld } from './live-world';

const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440061');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440062');

describe('ListActiveAgentsUseCase', () => {
  it('lists the agents with a request in the project within the activity window, with their files', async () => {
    const world = liveWorld();
    await world.activity.touch({ projectId: PROJECT, grantId: GRANT, fileNodeId: FILE, document: null }, world.clock.now());
    const useCase = new ListActiveAgentsUseCase({ activity: world.activity, clock: world.clock });

    const agents = await useCase.execute(PROJECT);

    expect(agents.map((agent) => agent.grantId.value)).toEqual([GRANT.value]);
    expect(agents[0]?.fileNodeIds.map((id) => id.value)).toEqual([FILE.value]);
    expect(agents[0]?.lastActivityAt).toEqual(world.clock.now());
    expect(await useCase.execute(OTHER_PROJECT)).toEqual([]);
  });

  it('drops an agent once its last request is older than the activity window', async () => {
    const world = liveWorld();
    await world.activity.touch({ projectId: PROJECT, grantId: GRANT, fileNodeId: FILE, document: null }, world.clock.now());
    const useCase = new ListActiveAgentsUseCase({ activity: world.activity, clock: world.clock });

    world.clock.advance(AGENT_ACTIVITY_WINDOW_MS);

    expect(await useCase.execute(PROJECT)).toEqual([]);
  });
});
