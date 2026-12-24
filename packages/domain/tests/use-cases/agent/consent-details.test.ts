import { AgentClient, AgentGrantNotFoundError, ListConsentableProjectsUseCase, ListGrantableProjectsUseCase, Project, ProjectAgentPolicy, ProjectName, FileNodeId, AgentOAuthError } from '../../../src';
import type { ListConsentableProjectsInput } from '../../../src';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import {
  DAY_MS,
  DISABLED_PROJECT,
  NOW,
  OTHER_USER,
  PROJECT,
  PUBLIC_CLIENT,
  SECOND_PROJECT,
  USER,
  authorizeQuery,
  connectedAgent,
  oauthWorld,
  type OAuthWorld,
} from './oauth-world';

/**
 * Opens a code-flow consent request for the user.
 *
 * @param world - The server.
 * @param overrides - Changes to the authorization query.
 * @returns The request id.
 */
async function openAuthorize(world: OAuthWorld, overrides: Parameters<typeof authorizeQuery>[0] = {}): Promise<string> {
  const started = await world.startAuthorization.execute(authorizeQuery(overrides), USER);
  if (!started.success) throw new Error(started.error.message);
  return started.value.requestId;
}

/**
 * The stores a picker reads, with named projects.
 *
 * @param world - The server.
 * @returns The stores.
 */
async function pickerStores(world: OAuthWorld) {
  const projects = new InMemoryProjectRepository();
  const names: [typeof PROJECT, string, string][] = [
    [PROJECT, 'Book', '550e8400-e29b-41d4-a716-446655440111'],
    [SECOND_PROJECT, 'Articles', '550e8400-e29b-41d4-a716-446655440112'],
    [DISABLED_PROJECT, 'Diary', '550e8400-e29b-41d4-a716-446655440113'],
  ];
  for (const [id, name, root] of names) {
    await projects.save(new Project(id, ProjectName.create(name), null, [], FileNodeId.create(root)));
  }
  return { members: world.members, projects, policies: world.policies, settings: world.settings };
}

/**
 * Builds the picker over the world.
 *
 * @param world - The server.
 * @returns The picker use case.
 */
async function picker(world: OAuthWorld): Promise<ListConsentableProjectsUseCase> {
  return new ListConsentableProjectsUseCase({ consent: world.decideConsent, ...(await pickerStores(world)) });
}

/**
 * Builds the picker and asks it for one page.
 *
 * @param world - The server.
 * @param request - The picker input.
 * @returns The page or the refusal.
 */
async function pick(world: OAuthWorld, request: ListConsentableProjectsInput) {
  const use = await picker(world);
  return use.execute(request);
}

/**
 * The picker input with defaults for everything but the request.
 *
 * @param requestId - The consent request.
 * @param overrides - Changes to the defaults.
 * @returns The input.
 */
function input(requestId: string, overrides: Partial<ListConsentableProjectsInput> = {}): ListConsentableProjectsInput {
  return { requestId, userId: USER, query: '', policy: 'allowing', after: null, limit: 50, ...overrides };
}

describe('describing a consent request', () => {
  it('shows the agent and what a code-flow request asks for', async () => {
    const world = await oauthWorld();
    const requestId = await openAuthorize(world);
    const described = await world.decideConsent.describe(requestId, USER);
    if (!described.success) throw described.error;
    expect(described.value.audience).toBe('MCP');
    expect(described.value.client.id.equals(PUBLIC_CLIENT)).toBe(true);
    expect(described.value.scopes).toEqual(['files:read', 'review:write']);
    expect(described.value.latestExpiry).toEqual(new Date(NOW.getTime() + 90 * DAY_MS));
  });

  it.each([
    ['https://agent.example.com/callback', { kind: 'web', address: 'agent.example.com' }],
    ['http://127.0.0.1:51234/callback', { kind: 'this_computer', address: '127.0.0.1:51234' }],
  ])('says where access sent to %s goes', async (redirectUri, returnsTo) => {
    const world = await oauthWorld();
    await world.clients.change(PUBLIC_CLIENT, (stored) =>
      AgentClient.create({
        id: stored.id,
        clientId: stored.clientId,
        name: stored.name,
        ownerUserId: null,
        redirectUris: ['https://agent.example.com/callback', 'http://127.0.0.1/callback'],
        grantTypes: stored.grantTypes,
        secretHash: null,
        state: stored.state,
        createdVia: stored.createdVia,
      }),
    );
    const described = await world.decideConsent.describe(await openAuthorize(world, { redirectUri }), USER);
    if (!described.success) throw described.error;
    expect(described.value.returnsTo).toEqual(returnsTo);
    expect(described.value.client.identity).toBe('claimed');
  });

  it('finds nothing for another user or an unknown request', async () => {
    const world = await oauthWorld();
    const requestId = await openAuthorize(world);
    const other = await world.decideConsent.describe(requestId, OTHER_USER);
    const unknown = await world.decideConsent.describe('nope', USER);
    expect(other.success ? null : other.error).toBeInstanceOf(AgentOAuthError);
    expect(unknown.success ? null : unknown.error).toBeInstanceOf(AgentOAuthError);
  });

  it('refuses while agents are off', async () => {
    const world = await oauthWorld();
    const requestId = await openAuthorize(world);
    await world.settings.setMode('off');
    const refused = await world.decideConsent.describe(requestId, USER);
    expect(refused.success).toBe(false);
  });
});

describe('the consent page project picker', () => {
  it('shows by default only the projects whose owners allow this agent, by name, with role and policy', async () => {
    const world = await oauthWorld();
    const page = await pick(world, input(await openAuthorize(world)));
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => [item.name, item.role, item.policyMode, item.unavailable])).toEqual([
      ['Articles', 'editor', 'ALLOWED', null],
      ['Book', 'editor', 'ALLOWED', null],
    ]);
    expect(page.value.total).toBe(2);
  });

  it('shows the others as unavailable with the reason when asked for all', async () => {
    const world = await oauthWorld();
    const page = await pick(world, input(await openAuthorize(world), { policy: 'all' }));
    if (!page.success) throw page.error;
    expect(page.value.items.find((item) => item.id.equals(DISABLED_PROJECT))?.unavailable).toBe('project_policy');
  });

  it('marks a project whose owner allows only other agents', async () => {
    const world = await oauthWorld();
    const policy = await world.policies.findByProject(PROJECT);
    if (policy === null) throw new Error('policy missing');
    const otherClientsOnly: ProjectAgentPolicy = policy.change(
      { allowedClientIds: [] },
      { gitConnected: false, by: USER, at: NOW },
    );
    await world.policies.save(otherClientsOnly);
    const page = await pick(world, input(await openAuthorize(world), { policy: 'all' }));
    if (!page.success) throw page.error;
    expect(page.value.items.find((item) => item.id.equals(PROJECT))?.unavailable).toBe('client_not_allowed');
  });

  it('searches names and pages through the matches', async () => {
    const world = await oauthWorld();
    const use = await picker(world);
    const requestId = await openAuthorize(world);
    const searched = await use.execute(input(requestId, { query: 'boo' }));
    if (!searched.success) throw searched.error;
    expect(searched.value.items.map((item) => item.name)).toEqual(['Book']);
    const first = await use.execute(input(requestId, { limit: 1 }));
    if (!first.success) throw first.error;
    expect(first.value.items.map((item) => item.name)).toEqual(['Articles']);
    expect(first.value.total).toBe(2);
    const second = await use.execute(input(requestId, { limit: 1, after: first.value.next }));
    if (!second.success) throw second.error;
    expect(second.value.items.map((item) => item.name)).toEqual(['Book']);
    expect(second.value.next).toBeNull();
  });

  it('continues after a project that left the picker since the previous page, repeating none', async () => {
    const world = await oauthWorld();
    const use = await picker(world);
    const requestId = await openAuthorize(world);
    const first = await use.execute(input(requestId, { policy: 'all', limit: 2 }));
    if (!first.success) throw first.error;
    expect(first.value.items.map((item) => item.name)).toEqual(['Articles', 'Book']);

    await world.members.removeMember(PROJECT, USER);
    const second = await use.execute(input(requestId, { policy: 'all', limit: 2, after: first.value.next }));

    if (!second.success) throw second.error;
    expect(second.value.items.map((item) => item.name)).toEqual(['Diary']);
    expect(second.value.next).toBeNull();
  });

  it('offers only the projects the request named, when it named any', async () => {
    const world = await oauthWorld();
    const details = JSON.stringify([{ type: 'asciidocollab_project', projects: [PROJECT.value] }]);
    const page = await pick(world, input(await openAuthorize(world, { authorizationDetails: details })));
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => item.name)).toEqual(['Book']);
  });

  it('refuses a request id that is not the user’s', async () => {
    const world = await oauthWorld();
    const page = await pick(world, input(await openAuthorize(world), { userId: OTHER_USER }));
    expect(page.success).toBe(false);
  });
});

describe('what a connected agent may be given', () => {
  it('lists the projects that allow it, also those it left or works in already, and the latest end', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    await world.grants.change(grant.id, (stored) => stored.changeAccess({ projectIds: [PROJECT] }, NOW));
    const use = new ListGrantableProjectsUseCase({ ...(await pickerStores(world)), grants: world.grants, clock: world.clock });
    const view = { query: '', policy: 'allowing', after: null, limit: 50 } as const;
    const page = await use.execute({ userId: USER, grantId: grant.id, ...view });
    if (!page.success) throw page.error;
    expect(page.value.items.map((item) => item.name)).toEqual(['Articles', 'Book']);
    expect(page.value.latestExpiry).toEqual(new Date(NOW.getTime() + 90 * DAY_MS));
    const foreign = await use.execute({ userId: OTHER_USER, grantId: grant.id, ...view });
    expect(foreign.success ? null : foreign.error).toBeInstanceOf(AgentGrantNotFoundError);
  });
});
