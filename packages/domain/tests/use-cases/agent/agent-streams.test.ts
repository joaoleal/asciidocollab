import { AuthorizeStreamEventUseCase, OpenAgentStreamUseCase, RecheckStreamUseCase } from '../../../src';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { AgentStreamAccess, OpenedAgentStream, ProjectEvent } from '../../../src';
import { InMemoryStreamRegistry } from '../../ports/events/in-memory-stream-registry';
import { InMemoryAgentTokenRepository } from '../../ports/agent/in-memory-agent-token.repository';
import type { AgentTokenRecord } from '../../../src/ports/agent/agent-token.repository';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, UNGRANTED_PROJECT, USER, readWorld, uuid } from './agent-read-world';
import type { ReadWorld, ReadWorldSetup } from './agent-read-world';

const HOUR = 60 * 60 * 1000;
const DEFAULT_LIMITS = { perGrantCap: 2, maxAgeMs: 2 * HOUR };
const DOCS_ONLY: ReadWorldSetup = { grant: { pathPatterns: ['docs/**'] } };

/**
 * Builds a stored token of the grant.
 *
 * @param id - Its row id.
 * @param change - Fields to set.
 * @returns The record.
 */
function tokenRecord(id: string, change: Partial<AgentTokenRecord> = {}): AgentTokenRecord {
  return {
    id,
    tokenHash: `hash-of-${id}`,
    grantId: GRANT,
    kind: 'ACCESS',
    audience: 'AGENT_API',
    jkt: 'thumbprint',
    familyId: 'family',
    expiresAt: new Date(NOW.getTime() + HOUR),
    usedAt: null,
    subjectTokenId: null,
    ...change,
  };
}

/** The token the streams of these tests are opened with. */
const STREAM_TOKEN = tokenRecord('stream-token');

/**
 * Builds the stream use cases over a read world.
 *
 * @param setup - Changes to the default world.
 * @param limits - The per-grant cap and maximum age.
 * @param limits.perGrantCap - Streams per grant.
 * @param limits.maxAgeMs - Longest life of a stream.
 * @returns The world, the registry and the three use cases.
 */
async function streamWorld(setup: ReadWorldSetup = {}, limits: { perGrantCap: number; maxAgeMs: number } = DEFAULT_LIMITS) {
  const world = await readWorld(setup);
  const streams = new InMemoryStreamRegistry();
  const tokens = new InMemoryAgentTokenRepository();
  await tokens.save(STREAM_TOKEN);
  const authorizer = world.dependencies.authorizer;
  return {
    world,
    streams,
    tokens,
    open: new OpenAgentStreamUseCase({ authorizer, streams, tokens, clock: world.clock, limits, activity: world.dependencies }),
    recheck: new RecheckStreamUseCase({ authorizer, streams, tokens, clock: world.clock }),
    authorizeEvent: new AuthorizeStreamEventUseCase({ fileNodes: world.fileNodes, documents: world.documents }),
  };
}

/**
 * Opens a stream that records what it is closed with.
 *
 * @param open - The use case.
 * @param id - The stream id.
 * @param projectId - The project, the granted one by default.
 * @returns The outcome and the reasons the stream was closed with.
 */
async function openStream(open: OpenAgentStreamUseCase, id: string, projectId = PROJECT, token: AgentTokenRecord = STREAM_TOKEN) {
  const closed: AgentRefusalReason[] = [];
  const result = await open.execute({
    principal: { grantId: GRANT },
    projectId,
    streamId: id,
    token: { id: token.id, expiresAt: token.expiresAt, subjectTokenId: token.subjectTokenId },
    close: (reason) => closed.push(reason),
  });
  return { result, closed };
}

/**
 * Reads an opened stream or fails the test.
 *
 * @param outcome - What `openStream` returned.
 * @param outcome.result - The use case's result.
 * @returns The opened stream.
 */
function opened(outcome: { result: Awaited<ReturnType<OpenAgentStreamUseCase['execute']>> }): OpenedAgentStream {
  if (!outcome.result.success) throw outcome.result.error;
  return outcome.result.value;
}

describe('OpenAgentStreamUseCase', () => {
  it('records the token the stream was opened with, and the one it was exchanged from', async () => {
    const { open, tokens } = await streamWorld();
    const mcpToken = tokenRecord('mcp-token', { audience: 'MCP', expiresAt: new Date(NOW.getTime() + 3 * HOUR) });
    const exchanged = tokenRecord('exchanged-token', { subjectTokenId: mcpToken.id, expiresAt: new Date(NOW.getTime() + 5 * 60 * 1000) });
    await tokens.save(mcpToken);
    await tokens.save(exchanged);

    const stream = opened(await openStream(open, 's1', PROJECT, exchanged));

    expect(stream.entry.credentials).toEqual([
      { tokenId: exchanged.id, expiresAt: exchanged.expiresAt },
      { tokenId: mcpToken.id, expiresAt: mcpToken.expiresAt },
    ]);
  });

  it('refuses a stream whose token was exchanged from one revoked since', async () => {
    const { open, streams } = await streamWorld();
    const exchanged = tokenRecord('exchanged-token', { subjectTokenId: 'revoked-mcp-token' });

    const outcome = await openStream(open, 's1', PROJECT, exchanged);

    expect(outcome.result.success ? null : outcome.result.error.refusal.reason).toBe('grant_state');
    expect(streams.openIds()).toEqual([]);
  });

  it('registers an authorized stream with a two-hour deadline', async () => {
    const { open, streams } = await streamWorld();
    const stream = opened(await openStream(open, 's1'));
    expect(stream.deadline).toEqual(new Date(NOW.getTime() + 2 * HOUR));
    expect(stream.access).toMatchObject({ files: true, review: false });
    expect(streams.openIds()).toEqual(['s1']);
  });

  it('counts opening a stream as a request in the project, and a refused one not', async () => {
    const { open, world } = await streamWorld({}, { perGrantCap: 1, maxAgeMs: HOUR });
    opened(await openStream(open, 's1'));
    await openStream(open, 's2');
    await openStream(open, 's3', UNGRANTED_PROJECT);
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.collaboration.touches).toEqual([{ grantId: GRANT.value, fileNodeId: null }]);
  });

  it('ends the stream when the grant expires, if that comes first', async () => {
    const expiresAt = new Date(NOW.getTime() + 30 * 60 * 1000);
    const { open } = await streamWorld({ grant: { expiresAt } });
    expect(opened(await openStream(open, 's1')).deadline).toEqual(expiresAt);
  });

  it('refuses a stream past the grant’s cap with a limit refusal and registers nothing', async () => {
    const { open, streams } = await streamWorld();
    opened(await openStream(open, 's1'));
    opened(await openStream(open, 's2', OTHER_PROJECT));
    const third = await openStream(open, 's3');
    expect(third.result.success ? null : third.result.error.refusal.reason).toBe('limit');
    expect(streams.openIds()).toEqual(['s1', 's2']);
  });

  it('gives the last place to one of several streams opened at once', async () => {
    const { open, streams } = await streamWorld({}, { perGrantCap: 1, maxAgeMs: HOUR });
    const outcomes = await Promise.all(['a', 'b', 'c'].map((id) => openStream(open, id)));
    expect(outcomes.filter((outcome) => outcome.result.success)).toHaveLength(1);
    expect(streams.openIds()).toHaveLength(1);
  });

  it.each<[string, (world: ReadWorld) => Promise<void>, string]>([
    ['the project is not in the grant', async () => {}, 'not_in_grant'],
    ['agents are off on the instance', async (world) => world.settings.setMode('off'), 'instance_setting'],
    ['the project is disabled', async (world) => {
      const current = await world.policies.findByProject(PROJECT);
      if (current === null) throw new Error('missing policy');
      await world.policies.save(current.change({ mode: 'DISABLED' }, { gitConnected: false, by: USER, at: NOW }));
    }, 'project_policy'],
  ])('refuses when %s', async (_case, prepare, reason) => {
    const { open, world, streams } = await streamWorld();
    await prepare(world);
    const project = reason === 'not_in_grant' ? UNGRANTED_PROJECT : PROJECT;
    const outcome = await openStream(open, 's1', project);
    expect(outcome.result.success ? null : outcome.result.error.refusal.reason).toBe(reason);
    expect(streams.openIds()).toEqual([]);
  });

  it('is refused for a grant without projects:read', async () => {
    const { open } = await streamWorld({ grant: { scopes: ['files:read'] } });
    const outcome = await openStream(open, 's1');
    expect(outcome.result.success ? null : outcome.result.error.refusal.reason).toBe('scope');
  });
});

describe('RecheckStreamUseCase', () => {
  it('keeps an authorized stream open and refreshes what it may carry', async () => {
    const { open, recheck, streams } = await streamWorld();
    const outcome = await openStream(open, 's1');
    const stream = opened(outcome);
    const access = await recheck.execute({ entry: stream.entry, principal: { grantId: GRANT } });
    expect(access?.grant.id.equals(GRANT)).toBe(true);
    expect(outcome.closed).toEqual([]);
    expect(streams.openIds()).toEqual(['s1']);
  });

  it.each<[string, (world: ReadWorld) => Promise<void>, AgentRefusalReason]>([
    ['the instance turned agents off', async (world) => world.settings.setMode('off'), 'instance_setting'],
    ['the project went disabled', async (world) => {
      const current = await world.policies.findByProject(PROJECT);
      if (current === null) throw new Error('missing policy');
      await world.policies.save(current.change({ mode: 'DISABLED' }, { gitConnected: false, by: USER, at: NOW }));
    }, 'project_policy'],
    ['the grant was revoked elsewhere', async (world) => {
      const grant = await world.grants.findById(GRANT);
      if (grant === null) throw new Error('missing grant');
      await world.grants.save(grant.revoke('USER', NOW));
    }, 'grant_state'],
    ['the project left the grant', async (world) => {
      const grant = await world.grants.findById(GRANT);
      if (grant === null) throw new Error('missing grant');
      await world.grants.save(grant.removeProject(PROJECT, 'OWNER_DISCONNECTED', NOW));
    }, 'grant_state'],
    ['the member was removed', async (world) => world.members.removeMember(PROJECT, USER), 'grant_state'],
    ['the grant expired', async (world) => world.clock.set(new Date('2027-01-01T00:00:00Z')), 'grant_state'],
  ])('closes the stream with access revoked when %s', async (_case, change, reason) => {
    const { open, recheck, streams, world } = await streamWorld();
    const outcome = await openStream(open, 's1');
    const stream = opened(outcome);
    await change(world);
    expect(await recheck.execute({ entry: stream.entry, principal: { grantId: GRANT } })).toBeNull();
    expect(outcome.closed).toEqual([reason]);
    expect(streams.openIds()).toEqual([]);
  });

  it('closes a stream whose token, or the token it was exchanged from, was revoked on another server', async () => {
    for (const revoked of ['exchanged-token', 'mcp-token']) {
      const { open, recheck, streams, tokens } = await streamWorld();
      const mcpToken = tokenRecord('mcp-token', { audience: 'MCP', expiresAt: new Date(NOW.getTime() + 3 * HOUR) });
      const exchanged = tokenRecord('exchanged-token', { subjectTokenId: mcpToken.id });
      await tokens.save(mcpToken);
      await tokens.save(exchanged);
      const outcome = await openStream(open, 's1', PROJECT, exchanged);
      const stream = opened(outcome);
      await tokens.revoke(revoked === 'mcp-token' ? mcpToken.tokenHash : exchanged.tokenHash);

      expect(await recheck.execute({ entry: stream.entry, principal: { grantId: GRANT } })).toBeNull();
      expect(outcome.closed).toEqual(['grant_state']);
      expect(streams.openIds()).toEqual([]);
    }
  });

  it('keeps a stream open after its short-lived token merely expired and was forgotten', async () => {
    const { open, recheck, streams, tokens, world } = await streamWorld();
    const mcpToken = tokenRecord('mcp-token', { audience: 'MCP', expiresAt: new Date(NOW.getTime() + 3 * HOUR) });
    const exchanged = tokenRecord('exchanged-token', { subjectTokenId: mcpToken.id, expiresAt: new Date(NOW.getTime() + 5 * 60 * 1000) });
    await tokens.save(mcpToken);
    await tokens.save(exchanged);
    const outcome = await openStream(open, 's1', PROJECT, exchanged);
    const stream = opened(outcome);
    world.clock.set(new Date(NOW.getTime() + 10 * 60 * 1000));
    await tokens.expireBefore(world.clock.now());

    expect(await recheck.execute({ entry: stream.entry, principal: { grantId: GRANT } })).not.toBeNull();
    expect(outcome.closed).toEqual([]);
    expect(streams.openIds()).toEqual(['s1']);
  });
});

/**
 * Builds an open stream's access over a world with two files, one outside the grant's patterns.
 *
 * @param setup - Changes to the default world.
 * @returns The world, the use case, the access and the two files.
 */
async function eventWorld(setup: ReadWorldSetup = DOCS_ONLY) {
  const { world, open, authorizeEvent } = await streamWorld(setup);
  const inside = await world.textFile(PROJECT, 'docs/intro.adoc', 'Intro', 200);
  const outside = await world.textFile(PROJECT, 'private/notes.adoc', 'Notes', 210);
  const access = opened(await openStream(open, 's1')).access;
  return { world, authorizeEvent, access, inside, outside };
}

/**
 * Filters one event.
 *
 * @param authorizeEvent - The use case.
 * @param access - The stream's access.
 * @param event - The event.
 * @returns What the agent receives, or null.
 */
function filter(authorizeEvent: AuthorizeStreamEventUseCase, access: AgentStreamAccess, event: ProjectEvent) {
  return authorizeEvent.execute(access, PROJECT, event);
}


describe('AuthorizeStreamEventUseCase', () => {
  it('carries file changes inside the grant’s paths, with the path', async () => {
    const { authorizeEvent, access, inside, outside } = await eventWorld();
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: inside.value })).toEqual({
      name: 'file-changed',
      fileId: inside.value,
      path: 'docs/intro.adoc',
    });
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: outside.value })).toBeNull();
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: uuid(999) })).toBeNull();
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: 'not-an-id' })).toBeNull();
  });

  it('drops a change to another project’s file', async () => {
    const { world, authorizeEvent, access } = await eventWorld();
    const elsewhere = await world.textFile(OTHER_PROJECT, 'docs/other.adoc', 'Other', 220);
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: elsewhere.value })).toBeNull();
  });

  it('carries file changes only with files:read', async () => {
    const { authorizeEvent, access, inside } = await eventWorld({ grant: { scopes: ['projects:read'] } });
    expect(await filter(authorizeEvent, access, { type: 'content-changed', fileNodeId: inside.value })).toBeNull();
  });

  it('carries review changes only with review:read, inside the paths or project-wide', async () => {
    const withReview = await eventWorld({ grant: { scopes: ['projects:read', 'review:read'], pathPatterns: ['docs/**'] } });
    const insideDocument = await withReview.world.documents.findByFileNodeId(withReview.inside);
    const outsideDocument = await withReview.world.documents.findByFileNodeId(withReview.outside);
    if (insideDocument === null || outsideDocument === null) throw new Error('missing documents');
    const review = (documentId: string | null) =>
      filter(withReview.authorizeEvent, withReview.access, { type: 'review-items-changed', documentId });
    expect(await review(insideDocument.id.value)).toEqual({ name: 'review-changed', fileId: withReview.inside.value });
    expect(await review(outsideDocument.id.value)).toBeNull();
    expect(await review(null)).toEqual({ name: 'review-changed', fileId: null });
    expect(await review(uuid(998))).toBeNull();

    const withoutReview = await eventWorld();
    expect(
      await filter(withoutReview.authorizeEvent, withoutReview.access, { type: 'review-items-changed', documentId: null }),
    ).toBeNull();
  });

  it('carries proposal, pending-action and request events only to their own grant', async () => {
    const { authorizeEvent, access } = await eventWorld();
    const other = uuid(500);
    const mine = GRANT.value;
    const proposal = (grantId: string | null): ProjectEvent => ({
      type: 'proposal-changed',
      proposalId: uuid(501),
      grantId,
      suggestionIds: [uuid(502)],
      reason: 'Too long',
    });
    expect(await filter(authorizeEvent, access, proposal(mine))).toEqual({
      name: 'proposal-changed',
      proposalId: uuid(501),
      suggestionIds: [uuid(502)],
      reason: 'Too long',
    });
    expect(await filter(authorizeEvent, access, proposal(other))).toBeNull();
    expect(await filter(authorizeEvent, access, proposal(null))).toBeNull();
    const action = (grantId: string): ProjectEvent => ({ type: 'pending-action-changed', pendingActionId: uuid(503), state: 'APPROVED', grantId });
    expect(await filter(authorizeEvent, access, action(mine))).toEqual({
      name: 'pending-action-changed',
      pendingActionId: uuid(503),
      state: 'APPROVED',
    });
    expect(await filter(authorizeEvent, access, action(other))).toBeNull();
    const request = (grantId: string): ProjectEvent => ({
      type: 'agent-request',
      requestId: uuid(504),
      grantId,
      threadId: uuid(505),
      from: { displayName: 'Ana', kind: 'person' },
      text: 'Shorten this',
    });
    expect(await filter(authorizeEvent, access, request(mine))).toEqual({
      name: 'request',
      requestId: uuid(504),
      threadId: uuid(505),
      from: { displayName: 'Ana', kind: 'person' },
      text: 'Shorten this',
    });
    expect(await filter(authorizeEvent, access, request(other))).toBeNull();
  });

  it('keeps policy changes for the browsers', async () => {
    const { authorizeEvent, access } = await eventWorld();
    expect(await filter(authorizeEvent, access, { type: 'agent-policy-changed' })).toBeNull();
  });

  it('keeps changes to the list of active agents for the browsers', async () => {
    const { authorizeEvent, access } = await eventWorld();
    expect(await filter(authorizeEvent, access, { type: 'agents-changed' })).toBeNull();
  });

  it('keeps the notice of an agent’s file write for the browsers', async () => {
    const { authorizeEvent, access } = await eventWorld();
    const event = { type: 'agent-file-changed', change: 'deleted', fileNodeId: access.grant.id.value, grantId: access.grant.id.value, approved: false } as const;
    expect(await filter(authorizeEvent, access, event)).toBeNull();
  });
});
