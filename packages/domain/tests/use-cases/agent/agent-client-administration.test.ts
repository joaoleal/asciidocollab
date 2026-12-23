import type { AgentRefusalReason } from '@asciidocollab/primitives';
import {
  AgentClientChangedError,
  AgentClientNotFoundError,
  AgentOAuthError,
  AgentRefusedError,
  AgentStateTransitionError,
  ApproveAgentClientUseCase,
  AUDIT_AGENT_CLIENT_APPROVED,
  AUDIT_AGENT_CLIENT_REGISTERED,
  AUDIT_AGENT_CLIENT_REINSTATED,
  AUDIT_AGENT_CLIENT_SUSPENDED,
  ClientIdPage,
  Email,
  ListAgentClientsUseCase,
  RegisterAgentClientUseCase,
  ReinstateAgentClientUseCase,
  RemoveAgentClientUseCase,
  secretMatches,
  SuspendAgentClientUseCase,
  User,
} from '../../../src';
import type { RegisterAgentClientCommand } from '../../../src';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import { CONFIDENTIAL_CLIENT, connectedAgent, NOW, oauthWorld, PENDING_CLIENT, PROJECT, PUBLIC_CLIENT, USER } from './oauth-world';
import type { OAuthWorld } from './oauth-world';

const ADMIN = USER;
const MISSING = AgentClientId.create('550e8400-e29b-41d4-a716-446655440029');

/**
 * Builds the administration use cases over the world.
 *
 * @param world - The server.
 * @returns The use cases and the reasons streams were closed with.
 */
function administration(world: OAuthWorld) {
  const deps = {
    clients: world.clients,
    grants: world.grants,
    endAgentGrant: world.endAgentGrant,
    work: world.work,
    events: world.events,
    auditLogs: world.auditLogs,
    clock: world.clock,
  };
  return {
    register: new RegisterAgentClientUseCase({ clients: world.clients, settings: world.settings, auditLogs: world.auditLogs, clock: world.clock }),
    approve: new ApproveAgentClientUseCase(deps),
    reinstate: new ReinstateAgentClientUseCase(deps),
    suspend: new SuspendAgentClientUseCase(deps),
    remove: new RemoveAgentClientUseCase(deps),
    list: new ListAgentClientsUseCase(world.clients, world.grants, world.users),
  };
}

/**
 * Opens a stream for the public client's grant and records the reason it is closed with.
 *
 * @param world - The server.
 * @param grantId - The grant's id.
 * @returns The reasons it was closed with.
 */
function openStream(world: OAuthWorld, grantId: Parameters<OAuthWorld['streams']['tryRegister']>[0]['grantId']): AgentRefusalReason[] {
  const closed: AgentRefusalReason[] = [];
  world.streams.tryRegister(
    { id: 'stream-1', grantId, userId: USER, projectId: PROJECT, agentClientId: PUBLIC_CLIENT, credentials: [], close: (reason) => closed.push(reason) },
    4,
  );
  return closed;
}

const registration = (overrides: Partial<RegisterAgentClientCommand> = {}): RegisterAgentClientCommand => ({
  actorId: null,
  via: 'DYNAMIC_REGISTRATION',
  name: 'Writing helper',
  redirectUris: ['https://helper.example.com/cb'],
  grantTypes: ['authorization_code', 'refresh_token'],
  confidential: true,
  ...overrides,
});

describe('registering an agent client', () => {
  it('stores a pending client, returns its secret once and keeps only the hash, and audits', async () => {
    const world = await oauthWorld();
    await world.settings.setClientSelfRegistration(true);
    const result = await administration(world).register.execute(registration());
    expect(result.success).toBe(true);
    if (!result.success) return;
    const stored = await world.clients.findById(result.value.client.id);
    expect(stored?.state).toBe('PENDING');
    expect(stored?.secretHash).not.toBe(result.value.clientSecret);
    expect(secretMatches(result.value.clientSecret ?? '', stored?.secretHash ?? '')).toBe(true);
    const entries = await world.auditLogs.findAll();
    expect(entries.map((entry) => entry.action)).toContain(AUDIT_AGENT_CLIENT_REGISTERED);
  });

  it('gives a public client no secret', async () => {
    const world = await oauthWorld();
    const result = await administration(world).register.execute(registration({ via: 'ADMIN', actorId: ADMIN, confidential: false }));
    expect(result.success && result.value.clientSecret).toBeNull();
  });

  it.each<[string, Partial<RegisterAgentClientCommand>]>([
    ['a wildcard redirect URI', { redirectUris: ['https://*.example.com/cb'] }],
    ['a redirect URI with a fragment', { redirectUris: ['https://helper.example.com/cb#x'] }],
    ['a plain http redirect URI to another host', { redirectUris: ['http://helper.example.com/cb'] }],
    ['a name with a bidirectional control character', { name: 'Helper\u202Egnp.exe' }],
    ['a name with a control character', { name: 'Helper\u0007' }],
    ['a name longer than 60 characters', { name: 'x'.repeat(61) }],
    ['an unknown grant type', { grantTypes: ['password'] }],
    ['the token exchange grant, which no client has', { grantTypes: ['token_exchange'] }],
  ])('refuses %s', async (_label, overrides) => {
    const world = await oauthWorld();
    await world.settings.setClientSelfRegistration(true);
    const result = await administration(world).register.execute(registration(overrides));
    expect(result.success ? null : result.error).toBeInstanceOf(AgentOAuthError);
  });

  it('accepts a loopback redirect URI for a native client', async () => {
    const world = await oauthWorld();
    await world.settings.setClientSelfRegistration(true);
    const result = await administration(world).register.execute(registration({ redirectUris: ['http://127.0.0.1/callback'], confidential: false }));
    expect(result.success).toBe(true);
  });

  it('refuses a dynamic registration while self-registration is closed or agents are off, but not an administrator’s', async () => {
    const world = await oauthWorld();
    const { register } = administration(world);
    const closed = await register.execute(registration());
    expect(closed.success ? null : closed.error).toBeInstanceOf(AgentRefusedError);
    await world.settings.setClientSelfRegistration(true);
    await world.settings.setMode('off');
    const off = await register.execute(registration());
    expect(off.success ? null : off.error).toBeInstanceOf(AgentRefusedError);
    const admin = await register.execute(registration({ via: 'ADMIN', actorId: ADMIN }));
    expect(admin.success).toBe(true);
  });
});

describe('approving, suspending and removing a client', () => {
  it('approves a pending client and reinstates a suspended one', async () => {
    const world = await oauthWorld();
    const { approve, reinstate, suspend } = administration(world);
    const action = { actorId: ADMIN, agentClientId: PENDING_CLIENT };
    const early = await reinstate.execute(action);
    expect(early.success ? null : early.error).toBeInstanceOf(AgentStateTransitionError);
    const approved = await approve.execute({ ...action, updatedAt: NOW });
    expect(approved.success && approved.value.state).toBe('APPROVED');
    const again = await approve.execute({ ...action, updatedAt: NOW });
    expect(again.success ? null : again.error).toBeInstanceOf(AgentStateTransitionError);
    await suspend.execute(action);
    const unsuspended = await approve.execute({ ...action, updatedAt: NOW });
    expect(unsuspended.success ? null : unsuspended.error).toBeInstanceOf(AgentStateTransitionError);
    const reinstated = await reinstate.execute(action);
    expect(reinstated.success && reinstated.value.state).toBe('APPROVED');
    const entries = await world.auditLogs.findAll();
    expect(entries.map((entry) => entry.action)).toEqual([AUDIT_AGENT_CLIENT_APPROVED, AUDIT_AGENT_CLIENT_SUSPENDED, AUDIT_AGENT_CLIENT_REINSTATED]);
  });

  it('finds no unknown client to approve or reinstate', async () => {
    const { approve, reinstate } = administration(await oauthWorld());
    const approved = await approve.execute({ actorId: ADMIN, agentClientId: MISSING, updatedAt: NOW });
    expect(approved.success ? null : approved.error).toBeInstanceOf(AgentClientNotFoundError);
    const reinstated = await reinstate.execute({ actorId: ADMIN, agentClientId: MISSING });
    expect(reinstated.success ? null : reinstated.error).toBeInstanceOf(AgentClientNotFoundError);
  });

  it('refuses to approve a client that changed since it was shown, and leaves it waiting', async () => {
    const world = await oauthWorld();
    const stale = await administration(world).approve.execute({
      actorId: ADMIN,
      agentClientId: PENDING_CLIENT,
      updatedAt: new Date(NOW.getTime() - 1),
    });
    expect(stale.success ? null : stale.error).toBeInstanceOf(AgentClientChangedError);
    expect(await world.clients.findById(PENDING_CLIENT)).toMatchObject({ state: 'PENDING' });
  });

  it('closes the client’s open streams when it is suspended', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const closed = openStream(world, grant.id);
    await administration(world).suspend.execute({ actorId: ADMIN, agentClientId: PUBLIC_CLIENT });
    expect(closed).toEqual(['client_not_allowed']);
  });

  it.each(['suspended', 'reinstated', 'removed'])('tells the projects of its grants, a paused one included, when it is %s', async (change) => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    await world.endAgentGrant.pause(grant.id, 'USER', { actorId: USER });
    const { reinstate, suspend, remove } = administration(world);
    const action = { actorId: ADMIN, agentClientId: PUBLIC_CLIENT };
    if (change === 'reinstated') await suspend.execute(action);
    world.events.published.length = 0;
    if (change === 'suspended') await suspend.execute(action);
    if (change === 'reinstated') await reinstate.execute(action);
    if (change === 'removed') {
      const client = await world.clients.findById(PUBLIC_CLIENT);
      await remove.execute({ ...action, updatedAt: client?.updatedAt ?? NOW, grantCount: 1 });
    }
    expect(world.events.published).toEqual(grant.liveProjectIds().map((id) => ({ projectId: id.value, event: { type: 'agents-changed' } })));
  });

  it('removes a client as shown, revoking every grant of it and closing its streams', async () => {
    const world = await oauthWorld();
    const { grant } = await connectedAgent(world);
    const closed = openStream(world, grant.id);
    const client = await world.clients.findById(PUBLIC_CLIENT);
    const result = await administration(world).remove.execute({
      actorId: ADMIN,
      agentClientId: PUBLIC_CLIENT,
      updatedAt: client?.updatedAt ?? NOW,
      grantCount: 1,
    });
    expect(result.success && result.value.state).toBe('REMOVED');
    expect(await world.grants.findById(grant.id)).toMatchObject({ state: 'REVOKED', revokedReason: 'CLIENT_REMOVED' });
    expect(closed.length).toBeGreaterThan(0);
  });

  it('refuses a removal when the grant count or the client changed since it was shown', async () => {
    const world = await oauthWorld();
    await connectedAgent(world);
    const { remove, suspend } = administration(world);
    const stale = await remove.execute({ actorId: ADMIN, agentClientId: PUBLIC_CLIENT, updatedAt: NOW, grantCount: 0 });
    expect(stale.success ? null : stale.error).toBeInstanceOf(AgentClientChangedError);
    world.clock.advance(1000);
    await suspend.execute({ actorId: ADMIN, agentClientId: PUBLIC_CLIENT });
    const changed = await remove.execute({ actorId: ADMIN, agentClientId: PUBLIC_CLIENT, updatedAt: NOW, grantCount: 1 });
    expect(changed.success ? null : changed.error).toBeInstanceOf(AgentClientChangedError);
  });
});

describe('listing clients', () => {
  it('searches by name or client id, filters by state, pages, and counts live grants', async () => {
    const world = await oauthWorld();
    await connectedAgent(world);
    const { list } = administration(world);
    const pending = await list.execute({ state: 'PENDING' });
    expect(pending.items.map((item) => item.client.id)).toEqual([PENDING_CLIENT]);
    const searched = await list.execute({ q: 'CONFIDENTIAL' });
    expect(searched.items.map((item) => item.client.id)).toEqual([CONFIDENTIAL_CLIENT]);
    const first = await list.execute({ limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.total).toBe(3);
    expect(first.items[0]?.client.id).toEqual(PENDING_CLIENT);
    expect(first.nextCursor).not.toBeNull();
    const second = await list.execute({ limit: 2, cursor: first.nextCursor ?? '' });
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(all.find((item) => item.client.id.equals(PUBLIC_CLIENT))?.grantCount).toBe(1);
  });

  it('continues after a client that left the list since the previous page, repeating none', async () => {
    const world = await oauthWorld();
    const { list } = administration(world);
    const whole = await list.execute({});
    const everyone = whole.items.map((item) => item.client.id.value);
    expect(everyone).toHaveLength(3);
    const first = await list.execute({ limit: 2 });
    expect(first.items.map((item) => item.client.id.value)).toEqual(everyone.slice(0, 2));

    const listAll = world.clients.listAll.bind(world.clients);
    world.clients.listAll = async () => {
      const clients = await listAll();
      return clients.filter((client) => client.id.value !== everyone[1]);
    };
    const second = await list.execute({ limit: 2, cursor: first.nextCursor ?? '' });

    expect(second.items.map((item) => item.client.id.value)).toEqual([everyone[2]]);
    expect(second.nextCursor).toBeNull();
  });

  it('puts clients waiting for approval first, however old they are', async () => {
    const world = await oauthWorld();
    world.clock.advance(1000);
    const { list, register } = administration(world);
    await world.settings.setClientSelfRegistration(true);
    const registered = await register.execute(registration());
    if (!registered.success) throw registered.error;
    const page = await list.execute({});
    expect(page.items.map((item) => item.client.state)).toEqual(['PENDING', 'PENDING', 'APPROVED', 'APPROVED']);
    expect(page.items[0]?.client.id).toEqual(registered.value.client.id);
  });

  it('names the person who asked for a program, until their account is gone', async () => {
    const world = await oauthWorld();
    const { list } = administration(world);
    await world.users.save(new User(USER, Email.create('ada@example.com'), 'Ada', 'password-hash', [], null, null));
    await world.requestClient.execute({ page: ClientIdPage.create('https://agent.example.com/id.json'), userId: USER });
    const asked = await list.execute({ q: 'agent.example.com' });
    expect(asked.items[0]?.requestedBy).toEqual({ id: USER, displayName: 'Ada' });
    await world.users.delete(USER);
    const orphan = await list.execute({ q: 'agent.example.com' });
    expect(orphan.items[0]?.requestedBy).toBeNull();
    const added = await list.execute({ q: 'confidential' });
    expect(added.items[0]?.requestedBy).toBeNull();
  });
});
