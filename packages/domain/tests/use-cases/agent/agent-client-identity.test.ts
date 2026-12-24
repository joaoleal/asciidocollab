import {
  AgentClientChangedError,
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
  ClientPageRefusedError,
  ListConnectableAgentClientsUseCase,
  ReinstateAgentClientUseCase,
  RequestAgentClientUseCase,
  ReviewAgentClientUseCase,
  SeedPreconfiguredAgentClientsUseCase,
  UserId,
} from '../../../src';
import type { AgentClient, AuditLog, ClientMetadata } from '../../../src';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import { ADMIN, authorizeQuery, connectedAgent, DAY_MS, makeClient, NOW, oauthWorld, OTHER_USER, PUBLIC_CLIENT, REDIRECT_URI, USER } from './oauth-world';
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
    reinstate: new ReinstateAgentClientUseCase(deps),
    review: new ReviewAgentClientUseCase(deps),
    seed: new SeedPreconfiguredAgentClientsUseCase(deps),
  };
}

const authorize = (world: OAuthWorld, clientId = PAGE, userId = USER) => world.startAuthorization.execute(authorizeQuery({ clientId }), userId);

const ask = (world: OAuthWorld, clientId = PAGE, userId = USER) => world.requestClient.execute({ clientId, userId });

/** Where a program stands after a request, or the name of the refusal. */
async function asked(attempt: ReturnType<typeof ask>): Promise<string> {
  const result = await attempt;
  return result.success ? result.value.status : result.error.name;
}

/** What a person sees of a program they may see. */
async function status(world: OAuthWorld, clientId = PAGE) {
  const result = await world.requestStatus.execute(clientId);
  if (!result.success) throw result.error;
  return result.value;
}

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
  await ask(world);
  const { approve, review } = administration(world);
  const requested = await stored(world);
  const reviewed = await review.execute({ actorId: ADMIN, agentClientId: requested.id });
  if (!reviewed.success) throw reviewed.error;
  const approved = await approve.execute({ actorId: ADMIN, agentClientId: requested.id, updatedAt: reviewed.value.updatedAt });
  if (!approved.success) throw approved.error;
  world.pages.fetched.length = 0;
  return approved.value;
}

/** One of many people, each asking for five programs in a row. */
const asker = (index: number) => UserId.create(`550e8400-e29b-41d4-a716-${String(446_655_500_000 + Math.floor(index / 5)).padStart(12, '0')}`);

describe('connecting a program an administrator has not approved', () => {
  it('stores and audits nothing for an unknown one, whoever opens the address and however often', async () => {
    const world = await oauthWorld();
    world.pages.publish(PAGE, CONTENT);
    const answers = await Promise.all([USER, OTHER_USER, USER].map((user) => refusal(authorize(world, PAGE, user))));
    expect(answers).toEqual(answers.map(() => 'AgentClientNotApprovedError'));
    expect(await world.clients.findByClientId(PAGE)).toBeNull();
    expect(await world.auditLogs.findAll()).toEqual([]);
    expect(world.pages.fetched).toEqual([]);
  });

  it.each(['PENDING', 'SUSPENDED', 'REMOVED'] as const)('names a %s one and leaves it as it is', async (state) => {
    const world = await oauthWorld();
    await world.clients.save(makeClient(PUBLIC_CLIENT, 'public-agent', { state }));
    const refused = await authorize(world, 'public-agent');
    expect(refused.success ? null : refused.error).toMatchObject({ name: 'AgentClientNotApprovedError', clientId: 'public-agent' });
    expect(await stored(world, 'public-agent')).toMatchObject({ state });
  });

  it('answers an id that is no ID page as unknown', async () => {
    const world = await oauthWorld();
    expect(await refusal(authorize(world, 'nobody-agent'))).toBe('invalid_client: The client is unknown.');
    expect(await refusal(authorize(world, 'https://localhost/id.json'))).toBe('invalid_client: The client is unknown.');
  });
});

describe('asking an administrator for a program', () => {
  it('records it, never reading its page', async () => {
    const world = await oauthWorld();
    world.pages.publish(PAGE, CONTENT);
    expect(await status(world)).toEqual({ clientId: PAGE, host: 'agent.example.com', name: null, status: 'unknown' });
    expect(await asked(ask(world))).toBe('waiting');
    expect(await status(world)).toEqual({ clientId: PAGE, host: 'agent.example.com', name: null, status: 'waiting' });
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
    const answers = await Promise.all([USER, OTHER_USER, USER, USER].map((user) => asked(ask(world, PAGE, user))));
    expect(new Set(answers)).toEqual(new Set(['waiting']));
    expect(await asked(ask(world))).toBe('waiting');
    expect(await audited(world, AUDIT_AGENT_CLIENT_REQUESTED)).toHaveLength(1);
    expect(world.pages.fetched).toEqual([]);
  });

  it('answers with the state another request stored in between', async () => {
    const world = await oauthWorld();
    const other = await approveProgram(world);
    await world.clients.change(other.id, (client) => client.suspend(NOW));
    let lookups = 0;
    const clients = new Proxy(world.clients, {
      get(target, name) {
        if (name === 'findByClientId') return async (id: string) => ((lookups += 1) === 1 ? null : target.findByClientId(id));
        const member: unknown = Reflect.get(target, name);
        return typeof member === 'function' ? member.bind(target) : member;
      },
    });
    const { settings, auditLogs, clock } = world;
    const late = new RequestAgentClientUseCase({ clients, settings, auditLogs, clock });
    expect(await asked(late.execute({ clientId: PAGE, userId: USER }))).toBe('suspended');
  });

  it('refuses an id that is neither known nor an ID page, and records nothing', async () => {
    const world = await oauthWorld();
    for (const id of ['nobody-agent', 'https://localhost/id.json', 'http://agent.example.com/id.json', '']) {
      const look = await world.requestStatus.execute(id);
      expect(look.success ? null : look.error).toMatchObject({ code: 'invalid_client' });
      expect(await asked(ask(world, id))).toBe('AgentOAuthError');
    }
    expect(await world.clients.listAll()).toHaveLength(3);
  });

  it('records and tells nothing while agents are off', async () => {
    const world = await oauthWorld();
    await world.settings.setMode('off');
    const refused = await ask(world);
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentRefusedError);
    const look = await world.requestStatus.execute(PAGE);
    expect(look.success ? null : look.error).toBeInstanceOf(AgentRefusedError);
    const connect = await authorize(world);
    expect(connect.success ? null : connect.error).toBeInstanceOf(AgentRefusedError);
    expect(await world.clients.findByClientId(PAGE)).toBeNull();
  });

  it('stops at the number of requests one person may have waiting, and lets another person ask', async () => {
    const world = await oauthWorld();
    const addresses = Array.from({ length: CLIENT_REQUEST_LIMITS.perUser + 1 }, (_, index) => `https://agent.example.com/${index}`);
    const answers: string[] = [];
    for (const address of addresses) answers.push(await asked(ask(world, address)));
    expect(answers.slice(0, -1)).toEqual(addresses.slice(1).map(() => 'waiting'));
    expect(answers.at(-1)).toBe('AgentRequestsFullError');
    expect(await asked(ask(world, addresses[0]))).toBe('waiting');
    expect(await asked(ask(world, addresses.at(-1), OTHER_USER))).toBe('waiting');
  });

  it('stops at the number of requests the instance may have waiting', async () => {
    const world = await oauthWorld();
    const nth = (index: number) => asked(ask(world, `https://agent.example.com/${index}`, asker(index)));
    for (let index = 0; index < CLIENT_REQUEST_LIMITS.inInstance; index += 1) expect(await nth(index)).toBe('waiting');
    expect(await nth(CLIENT_REQUEST_LIMITS.inInstance)).toBe('AgentRequestsFullError');
    expect(await world.clients.listAll()).toHaveLength(3 + CLIENT_REQUEST_LIMITS.inInstance);
    expect(await nth(0)).toBe('waiting');
  });

  it('does nothing for a program an administrator removed, suspended or approved', async () => {
    const world = await oauthWorld();
    const { id } = await approveProgram(world);
    expect(await status(world)).toEqual({ clientId: PAGE, host: 'agent.example.com', name: 'Agent', status: 'approved' });
    expect(await asked(ask(world))).toBe('approved');
    await world.clients.change(id, (client) => client.suspend(NOW));
    expect(await asked(ask(world))).toBe('suspended');
    await world.clients.change(id, (client) => client.remove(NOW));
    expect(await asked(ask(world))).toBe('removed');
    expect(await stored(world)).toMatchObject({ state: 'REMOVED' });
    expect(await audited(world, AUDIT_AGENT_CLIENT_REQUESTED)).toHaveLength(1);
  });

  it('names a program without an ID page, which has no host', async () => {
    const world = await oauthWorld();
    expect(await status(world, 'pending-agent')).toEqual({ clientId: 'pending-agent', host: null, name: 'Agent pending-agent', status: 'waiting' });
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
    await ask(world);
    const client = await stored(world);
    const refused = await administration(world).approve.execute({ actorId: ADMIN, agentClientId: client.id, updatedAt: client.updatedAt });
    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentStateTransitionError);
  });

  it('leaves the program as it was when its page cannot be used, and audits why', async () => {
    const world = await oauthWorld();
    await ask(world);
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
    await ask(world);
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
    await ask(world);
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

describe('reviewing a suspended program', () => {
  it('sends it back for approval when its page now sends access elsewhere, so reinstating cannot let that in', async () => {
    const world = await oauthWorld();
    const { id } = await approveProgram(world);
    const suspended = await world.clients.change(id, (client) => client.suspend(NOW));
    if (suspended === null) throw new Error('missing program');
    const evil = 'https://evil.example/cb';
    world.pages.publish(PAGE, { ...CONTENT, redirectUris: [evil] });
    const { approve, reinstate, review } = administration(world);
    const reviewed = await review.execute({ actorId: ADMIN, agentClientId: id });
    if (!reviewed.success) throw reviewed.error;
    expect(reviewed.value).toMatchObject({ state: 'PENDING', redirectUris: [evil] });
    const asShownBefore = await reinstate.execute({ actorId: ADMIN, agentClientId: id, updatedAt: suspended.after.updatedAt });
    expect(asShownBefore.success ? null : asShownBefore.error).toBeInstanceOf(AgentClientChangedError);
    const asShownNow = await reinstate.execute({ actorId: ADMIN, agentClientId: id, updatedAt: reviewed.value.updatedAt });
    expect(asShownNow.success ? null : asShownNow.error).toBeInstanceOf(AgentStateTransitionError);
    const approved = await approve.execute({ actorId: ADMIN, agentClientId: id, updatedAt: reviewed.value.updatedAt });
    expect(approved.success).toBe(true);
  });

  it('refuses to reinstate a version shown before a review that changed only a path', async () => {
    const world = await oauthWorld();
    const { id } = await approveProgram(world);
    const suspended = await world.clients.change(id, (client) => client.suspend(NOW));
    world.pages.publish(PAGE, { ...CONTENT, redirectUris: ['https://agent.example.com/moved', 'http://127.0.0.1/cb'] });
    const { reinstate, review } = administration(world);
    const reviewed = await review.execute({ actorId: ADMIN, agentClientId: id });
    if (!reviewed.success) throw reviewed.error;
    expect(reviewed.value.state).toBe('SUSPENDED');
    const stale = await reinstate.execute({ actorId: ADMIN, agentClientId: id, updatedAt: suspended?.after.updatedAt ?? NOW });
    expect(stale.success ? null : stale.error).toBeInstanceOf(AgentClientChangedError);
    const shown = await reinstate.execute({ actorId: ADMIN, agentClientId: id, updatedAt: reviewed.value.updatedAt });
    expect(shown.success && shown.value.state).toBe('APPROVED');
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
    await ask(world);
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
