import {
  AgentClientNotFoundError,
  AgentOAuthError,
  AgentRefusedError,
  AgentStateTransitionError,
  ApproveAgentClientUseCase,
  AUDIT_AGENT_CLIENT_PAGE_CHANGED,
  AUDIT_AGENT_CLIENT_REGISTERED,
  AUDIT_AGENT_CLIENT_REQUESTED,
  AUDIT_AGENT_CLIENT_REVIEWED,
  CLIENT_REQUEST_LIMITS,
  ClientIdPage,
  ClientPageRefusedError,
  ListConnectableAgentClientsUseCase,
  ReviewAgentClientUseCase,
  SeedPreconfiguredAgentClientsUseCase,
  UserId,
} from '../../../src';
import type { AgentClient, AuditLog, ClientMetadata } from '../../../src';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import { ADMIN, authorizeQuery, connectedAgent, DAY_MS, NOW, oauthWorld, OTHER_USER, PUBLIC_CLIENT, REDIRECT_URI, USER } from './oauth-world';
import type { OAuthWorld } from './oauth-world';

const PAGE = 'https://agent.example.com/id.json';
const CONTENT: ClientMetadata = { name: 'Agent', redirectUris: [REDIRECT_URI, 'http://127.0.0.1/cb'] };
const SHIPPED = [
  { clientId: PAGE, name: CONTENT.name, redirectUris: CONTENT.redirectUris },
  { clientId: 'asciidocollab-editor', name: 'Editor', redirectUris: ['http://localhost/callback'] },
];

/** The use cases an administrator and the start of the server use. */
function administration(world: OAuthWorld) {
  const { users, clients, grants, endAgentGrant, work, events, auditLogs, clock, pages } = world;
  const deps = { users, clients, grants, endAgentGrant, work, events, auditLogs, clock, pages };
  return {
    approve: new ApproveAgentClientUseCase(deps),
    review: new ReviewAgentClientUseCase(deps),
    seed: new SeedPreconfiguredAgentClientsUseCase(deps),
  };
}

const authorize = (world: OAuthWorld, clientId = PAGE, userId = USER) => world.startAuthorization.execute(authorizeQuery({ clientId }), userId);

/** The OAuth error of a refused authorization request, as `code: message`. */
async function refusal(attempt: ReturnType<typeof authorize>): Promise<string> {
  const result = await attempt;
  if (result.success) return 'started';
  return result.error instanceof AgentOAuthError ? `${result.error.code}: ${result.error.message}` : result.error.name;
}

/** The stored client with this public id. */
async function stored(world: OAuthWorld, clientId = PAGE): Promise<AgentClient> {
  const client = await world.clients.findByClientId(clientId);
  if (client === null) throw new Error(`no client ${clientId}`);
  return client;
}

/** The audit records of one action. */
async function audited(world: OAuthWorld, action: string): Promise<AuditLog[]> {
  const entries = await world.auditLogs.findAll();
  return entries.filter((entry) => entry.action === action);
}

/** Requests, reviews and approves the program at `PAGE`. */
async function approveProgram(world: OAuthWorld): Promise<AgentClient> {
  world.pages.publish(PAGE, CONTENT);
  await authorize(world);
  const { approve, review } = administration(world);
  const requested = await stored(world);
  const reviewed = await review.execute({ actorId: ADMIN, agentClientId: requested.id });
  if (!reviewed.success) throw reviewed.error;
  const approved = await approve.execute({ actorId: ADMIN, agentClientId: requested.id, updatedAt: reviewed.value.updatedAt });
  if (!approved.success) throw approved.error;
  world.pages.fetched.length = 0;
  return approved.value;
}

const WAITING = 'unauthorized_client: An administrator must approve this program before you can connect it.';

describe('connecting a program nobody knows', () => {
  it('records it for an administrator, never reading its page', async () => {
    const world = await oauthWorld();
    world.pages.publish(PAGE, CONTENT);
    expect(await refusal(authorize(world))).toBe(WAITING);
    const client = await stored(world);
    expect(client).toMatchObject({ state: 'PENDING', createdVia: 'METADATA_DOCUMENT', name: 'agent.example.com', redirectUris: [], reviewedAt: null });
    expect(client.requestedByUserId).toEqual(USER);
    expect(world.pages.fetched).toEqual([]);
    const [entry, ...more] = await audited(world, AUDIT_AGENT_CLIENT_REQUESTED);
    expect(entry?.metadata).toMatchObject({ clientId: PAGE });
    expect(more).toEqual([]);
  });

  it('records it once, whoever asks and however often, at the same time too', async () => {
    const world = await oauthWorld();
    const answers = await Promise.all([USER, OTHER_USER, USER, USER].map((user) => refusal(authorize(world, PAGE, user))));
    expect(new Set(answers)).toEqual(new Set([WAITING]));
    expect(await refusal(authorize(world))).toBe(WAITING);
    expect(await audited(world, AUDIT_AGENT_CLIENT_REQUESTED)).toHaveLength(1);
    expect(world.pages.fetched).toEqual([]);
  });

  it('answers a plain unknown id as before and records nothing', async () => {
    const world = await oauthWorld();
    expect(await refusal(authorize(world, 'nobody-agent'))).toBe('invalid_client: The client is unknown.');
    expect(await refusal(authorize(world, 'https://localhost/id.json'))).toBe('invalid_client: The client is unknown.');
    expect(await world.clients.listAll()).toHaveLength(3);
  });

  it('records nothing while agents are off', async () => {
    const world = await oauthWorld();
    await world.settings.setMode('off');
    const refused = await authorize(world);
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentRefusedError);
    expect(await world.clients.findByClientId(PAGE)).toBeNull();
  });

  it('stops at the number of requests one person may have waiting, and lets another person ask', async () => {
    const world = await oauthWorld();
    const addresses = Array.from({ length: CLIENT_REQUEST_LIMITS.perUser + 1 }, (_, index) => `https://agent.example.com/${index}`);
    const answers: string[] = [];
    for (const address of addresses) answers.push(await refusal(authorize(world, address)));
    expect(answers.slice(0, -1)).toEqual(addresses.slice(1).map(() => WAITING));
    expect(answers.at(-1)).toMatch(/^unauthorized_client: Too many programs/);
    expect(await refusal(authorize(world, addresses.at(-1), OTHER_USER))).toBe(WAITING);
  });

  it('stops at the number of requests the instance may have waiting', async () => {
    const world = await oauthWorld();
    const ask = (index: number) =>
      world.requestClient.execute({
        page: ClientIdPage.create(`https://agent.example.com/${index}`),
        userId: UserId.create(`550e8400-e29b-41d4-a716-${String(446_655_500_000 + Math.floor(index / 5)).padStart(12, '0')}`),
      });
    for (let index = 0; index < CLIENT_REQUEST_LIMITS.inInstance; index += 1) expect(await ask(index)).toBe('added');
    expect(await ask(CLIENT_REQUEST_LIMITS.inInstance)).toBe('limit');
    expect(await ask(0)).toBe('exists');
  });

  it('cannot be asked for again once an administrator removed it', async () => {
    const world = await oauthWorld();
    await authorize(world);
    const { id } = await stored(world);
    await world.clients.change(id, (client) => client.remove(NOW));
    expect(await refusal(authorize(world))).toMatch(/^unauthorized_client/);
    expect(await stored(world)).toMatchObject({ state: 'REMOVED' });
  });
});

describe('reviewing a program', () => {
  it('stores what its page says, so it can be approved and connected', async () => {
    const world = await oauthWorld();
    const approved = await approveProgram(world);
    expect(approved).toMatchObject({ ...CONTENT, state: 'APPROVED', reviewedAt: NOW });
    expect(await refusal(authorize(world))).toBe('started');
    const [entry] = await audited(world, AUDIT_AGENT_CLIENT_REVIEWED);
    expect(entry?.metadata).toMatchObject({ outcome: 'stored', redirectUris: CONTENT.redirectUris });
  });

  it('is needed before an approval', async () => {
    const world = await oauthWorld();
    await authorize(world);
    const client = await stored(world);
    const refused = await administration(world).approve.execute({ actorId: ADMIN, agentClientId: client.id, updatedAt: client.updatedAt });
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentStateTransitionError);
  });

  it('leaves the program as it was when its page cannot be used, and audits why', async () => {
    const world = await oauthWorld();
    await authorize(world);
    const before = await stored(world);
    world.pages.publish(PAGE, 'needs_secret');
    const refused = await administration(world).review.execute({ actorId: ADMIN, agentClientId: before.id });
    expect(refused.success ? null : refused.error).toBeInstanceOf(ClientPageRefusedError);
    expect(await stored(world)).toBe(before);
    const [entry] = await audited(world, AUDIT_AGENT_CLIENT_REVIEWED);
    expect(entry?.metadata).toMatchObject({ outcome: 'needs_secret' });
  });

  it('refuses an unknown client, one without a page and a removed one, reading nothing', async () => {
    const world = await oauthWorld();
    await authorize(world);
    const requested = await stored(world);
    await world.clients.change(requested.id, (client) => client.remove(NOW));
    const { review } = administration(world);
    const missing = await review.execute({ actorId: ADMIN, agentClientId: AgentClientId.create('550e8400-e29b-41d4-a716-446655440029') });
    expect(missing.success ? null : missing.error).toBeInstanceOf(AgentClientNotFoundError);
    for (const agentClientId of [PUBLIC_CLIENT, requested.id]) {
      const refused = await review.execute({ actorId: ADMIN, agentClientId });
      expect(refused.success ? null : refused.error).toBeInstanceOf(AgentStateTransitionError);
    }
    expect(world.pages.fetched).toEqual([]);
  });

  it('does not bring back a program removed while its page was read', async () => {
    const world = await oauthWorld();
    await authorize(world);
    world.pages.publish(PAGE, CONTENT);
    const { id } = await stored(world);
    const reviewing = administration(world).review.execute({ actorId: ADMIN, agentClientId: id });
    await world.clients.change(id, (client) => client.remove(NOW));
    const refused = await reviewing;
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentStateTransitionError);
    expect(await stored(world)).toMatchObject({ state: 'REMOVED' });
  });

  it('refuses the agents of an approved program whose page now sends access elsewhere, until it is approved again', async () => {
    const world = await oauthWorld();
    const { id } = await approveProgram(world);
    const { tokens } = await connectedAgent(world, { clientId: PAGE });
    const check = async () => {
      const answer = await world.authenticate.execute({ accessToken: tokens.accessToken, audience: 'MCP' });
      return answer.success;
    };
    expect(await check()).toBe(true);
    world.events.published.length = 0;
    world.pages.publish(PAGE, { ...CONTENT, redirectUris: ['https://other.example.com/cb'] });
    const { approve, review } = administration(world);
    const reviewed = await review.execute({ actorId: ADMIN, agentClientId: id });
    if (!reviewed.success) throw reviewed.error;
    expect(reviewed.value.state).toBe('PENDING');
    expect(await check()).toBe(false);
    expect(world.events.published.length).toBeGreaterThan(0);
    await approve.execute({ actorId: ADMIN, agentClientId: id, updatedAt: reviewed.value.updatedAt });
    expect(await check()).toBe(true);
  });
});

describe('reading the page of an approved program again', () => {
  it('waits until the copy is older than 24 hours', async () => {
    const world = await oauthWorld();
    await approveProgram(world);
    world.clock.advance(DAY_MS);
    await authorize(world);
    expect(world.pages.fetched).toEqual([]);
    world.clock.advance(1);
    await authorize(world);
    await authorize(world);
    expect(world.pages.fetched).toEqual([PAGE]);
  });

  it('reads it once for sign-ins at the same time', async () => {
    const world = await oauthWorld();
    await approveProgram(world);
    world.clock.advance(DAY_MS + 1);
    const answers = await Promise.all([1, 2, 3, 4].map(() => refusal(authorize(world))));
    expect(new Set(answers)).toEqual(new Set(['started']));
    expect(world.pages.fetched).toEqual([PAGE]);
  });

  it('keeps the copy when the read fails, and tries again only after a pause', async () => {
    const world = await oauthWorld();
    await approveProgram(world);
    world.pages.publish(PAGE, 'timed_out');
    world.clock.advance(DAY_MS + 1);
    expect(await refusal(authorize(world))).toBe('started');
    expect(await refusal(authorize(world))).toBe('started');
    expect(world.pages.fetched).toHaveLength(1);
    expect(await stored(world)).toMatchObject({ ...CONTENT, changedSinceReview: false, fetchedAt: NOW });
    world.clock.advance(600_000);
    await authorize(world);
    expect(world.pages.fetched).toHaveLength(2);
  });

  it('flags a new return host for review instead of using it', async () => {
    const world = await oauthWorld();
    await approveProgram(world);
    const evil = 'https://evil.example/cb';
    world.pages.publish(PAGE, { ...CONTENT, redirectUris: [...CONTENT.redirectUris, evil] });
    world.clock.advance(DAY_MS + 1);
    const refused = await world.startAuthorization.execute(authorizeQuery({ clientId: PAGE, redirectUri: evil }), USER);
    expect(refused.success ? null : refused.error).toMatchObject({ code: 'invalid_redirect_uri' });
    expect(await stored(world)).toMatchObject({ ...CONTENT, changedSinceReview: true, state: 'APPROVED' });
    const [entry] = await audited(world, AUDIT_AGENT_CLIENT_PAGE_CHANGED);
    expect(entry?.metadata).toMatchObject({ needsReview: true });
  });

  it('uses a new path on the same host in the same sign-in', async () => {
    const world = await oauthWorld();
    await approveProgram(world);
    const moved = 'https://agent.example.com/moved';
    world.pages.publish(PAGE, { ...CONTENT, redirectUris: [moved, 'http://127.0.0.1/cb'] });
    world.clock.advance(DAY_MS + 1);
    const started = await world.startAuthorization.execute(authorizeQuery({ clientId: PAGE, redirectUri: moved }), USER);
    expect(started.success).toBe(true);
    expect(await stored(world)).toMatchObject({ changedSinceReview: false });
  });
});

describe('the programs that come with the installation', () => {
  it('are added approved, once, and audited', async () => {
    const world = await oauthWorld();
    const { seed } = administration(world);
    expect(await seed.execute(SHIPPED)).toBe(2);
    expect(await seed.execute(SHIPPED)).toBe(0);
    expect(await stored(world)).toMatchObject({ ...CONTENT, state: 'APPROVED', createdVia: 'PRECONFIGURED', secretHash: null, ownerUserId: null });
    expect(await audited(world, AUDIT_AGENT_CLIENT_REGISTERED)).toHaveLength(2);
  });

  it('are added once by servers that start together', async () => {
    const world = await oauthWorld();
    const { seed } = administration(world);
    const added = await Promise.all([seed.execute(SHIPPED), seed.execute(SHIPPED), seed.execute(SHIPPED)]);
    expect(added.reduce((sum, count) => sum + count, 0)).toBe(2);
    expect(await world.clients.listAll()).toHaveLength(5);
  });

  it.each(['suspend', 'remove'] as const)('keep an administrator’s decision to %s one at the next start', async (change) => {
    const world = await oauthWorld();
    const { seed } = administration(world);
    await seed.execute(SHIPPED);
    const { id } = await stored(world);
    await world.clients.change(id, (client) => client[change](NOW));
    const before = await stored(world);
    expect(await seed.execute(SHIPPED)).toBe(0);
    expect(await stored(world)).toBe(before);
  });

  it('leave a program somebody asked for before waiting for an administrator', async () => {
    const world = await oauthWorld();
    await authorize(world);
    expect(await administration(world).seed.execute(SHIPPED)).toBe(1);
    expect(await stored(world)).toMatchObject({ state: 'PENDING', createdVia: 'METADATA_DOCUMENT' });
  });

  it('connect without a page being readable', async () => {
    const world = await oauthWorld();
    await administration(world).seed.execute(SHIPPED);
    expect(await refusal(authorize(world))).toBe('started');
  });
});

describe('the programs a person may connect', () => {
  it('are the approved ones by name, with how each is identified', async () => {
    const world = await oauthWorld();
    await administration(world).seed.execute(SHIPPED);
    const list = new ListConnectableAgentClientsUseCase(world.clients, world.settings);
    const { enabled, clients } = await list.execute();
    expect(enabled).toBe(true);
    expect(clients).toEqual([
      { clientId: PAGE, name: 'Agent', identity: 'verified' },
      { clientId: 'confidential-agent', name: 'Agent confidential-agent', identity: 'claimed' },
      { clientId: 'public-agent', name: 'Agent public-agent', identity: 'claimed' },
      { clientId: 'asciidocollab-editor', name: 'Editor', identity: 'claimed' },
    ]);
  });

  it('say when agents are off', async () => {
    const world = await oauthWorld();
    await world.settings.setMode('off');
    expect(await new ListConnectableAgentClientsUseCase(world.clients, world.settings).execute()).toMatchObject({ enabled: false });
  });
});
