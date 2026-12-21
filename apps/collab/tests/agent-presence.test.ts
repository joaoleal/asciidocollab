import { randomUUID } from 'node:crypto';
import { Server } from '@hocuspocus/server';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { AgentGrantId, FileNodeId, ProjectId, YjsStateId } from '@asciidocollab/domain';
import type { AgentPresenceEntry } from '@asciidocollab/domain';
import { readAgentAwareness } from '@asciidocollab/shared';
import { AgentPresenceExtension, AwarenessAgentPresencePublisher } from '../src/agent-presence.js';
import { until } from './helpers/until.js';

const PROJECT = ProjectId.create(randomUUID());
const FIRST = { yjsStateId: YjsStateId.create(randomUUID()), fileNodeId: FileNodeId.create(randomUUID()) };
const SECOND = { yjsStateId: YjsStateId.create(randomUUID()), fileNodeId: FileNodeId.create(randomUUID()) };
const OTHER_PROJECT = ProjectId.create(randomUUID());
const BOB = { userId: 'u1', name: 'Bob' };
const PLACE = new Uint8Array([1, 2, 3]);

const roomOf = ({ yjsStateId }: typeof FIRST) => `${PROJECT.value}/${yjsStateId.value}`;
const PRESENCE_ROOM = `presence/${PROJECT.value}`;

function entry(changes: Partial<AgentPresenceEntry> = {}): AgentPresenceEntry {
  return {
    sessionId: 's1',
    projectId: PROJECT,
    grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440053'),
    files: [FIRST],
    agentName: 'Claude',
    onBehalfOf: 'Alice',
    activity: 'EDITING',
    claims: [{ id: 'c1', yjsStateId: FIRST.yjsStateId, anchor: PLACE }],
    cursor: null,
    lastRequestAt: new Date(0),
    ...changes,
  };
}

/** The agents an awareness shows, by session. */
function agentsIn(awareness: { getStates(): Map<number, unknown> } | null | undefined) {
  const agents = [...(awareness?.getStates().values() ?? [])].flatMap((state) => readAgentAwareness(state) ?? []);
  return agents.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId));
}

describe('agents in awareness', () => {
  let server: Server;
  let publisher: AwarenessAgentPresencePublisher;
  const browsers: HocuspocusProvider[] = [];

  beforeEach(async () => {
    publisher = new AwarenessAgentPresencePublisher(() => server.hocuspocus);
    server = new Server({ port: 0, quiet: true, stopOnSignals: false, extensions: [new AgentPresenceExtension(publisher)] });
    await server.listen();
  });

  afterEach(async () => {
    for (const browser of browsers.splice(0)) browser.destroy();
    await publisher.close();
    await server.destroy();
  });

  /** Opens a room as a browser does. */
  async function browse(room: string, user: Record<string, unknown> = BOB) {
    const browser = new HocuspocusProvider({ url: `ws://127.0.0.1:${server.address.port}`, name: room, document: new Y.Doc() });
    browsers.push(browser);
    browser.awareness?.setLocalStateField('user', user);
    await until(() => browser.synced);
    return browser;
  }

  it('shows an agent to everyone in its document and its project, and to who comes later', async () => {
    const reader = await browse(roomOf(FIRST));
    const project = await browse(PRESENCE_ROOM);
    const elsewhere = await browse(roomOf(SECOND));
    await publisher.publish(entry());
    await until(() => agentsIn(reader.awareness).length === 1 && agentsIn(project.awareness).length === 1);
    expect(agentsIn(reader.awareness)).toEqual([
      {
        sessionId: 's1',
        user: { kind: 'agent', agentName: 'Claude', onBehalfOf: 'Alice', color: 'hsl(var(--agent))' },
        activity: 'EDITING',
        openFileNodeId: FIRST.fileNodeId.value,
        claimedRanges: [{ yjsStateId: FIRST.yjsStateId.value, relPos: 'AQID' }],
        agentCursor: null,
      },
    ]);
    const late = await browse(roomOf(FIRST));
    await until(() => agentsIn(late.awareness).length === 1);
    expect(agentsIn(elsewhere.awareness)).toEqual([]);
  });

  it('shows an agent in a document and a project nobody had open when it appeared', async () => {
    await publisher.publish(entry());
    const reader = await browse(roomOf(FIRST));
    const project = await browse(PRESENCE_ROOM);
    await until(() => agentsIn(reader.awareness).length === 1 && agentsIn(project.awareness).length === 1);
  });

  it('shows two sessions beside each other, each as it is now, in the file its cursor is in', async () => {
    const project = await browse(PRESENCE_ROOM);
    await publisher.publish(entry({ files: [FIRST, SECOND] }));
    await publisher.publish(entry({ sessionId: 's2', agentName: 'Codex' }));
    await publisher.publish(entry({ files: [FIRST, SECOND], claims: [], cursor: { yjsStateId: SECOND.yjsStateId, anchor: PLACE } }));
    await until(() => agentsIn(project.awareness)[0]?.agentCursor !== null && agentsIn(project.awareness).length === 2);
    const [first, second] = agentsIn(project.awareness);
    expect(first).toMatchObject({ claimedRanges: [], openFileNodeId: SECOND.fileNodeId.value, agentCursor: { yjsStateId: SECOND.yjsStateId.value } });
    expect(second).toMatchObject({ user: { agentName: 'Codex' }, openFileNodeId: FIRST.fileNodeId.value });
  });

  it('takes an agent away everywhere at once when its session is cleared', async () => {
    const reader = await browse(roomOf(FIRST));
    const project = await browse(PRESENCE_ROOM);
    await publisher.publish(entry());
    await until(() => agentsIn(reader.awareness).length === 1 && agentsIn(project.awareness).length === 1);
    await publisher.clear('s1');
    await until(() => agentsIn(reader.awareness).length === 0 && agentsIn(project.awareness).length === 0);
    expect(await publisher.entries()).toEqual([]);
    await publisher.clear('s1');
  });

  it('leaves a document its session no longer names', async () => {
    const reader = await browse(roomOf(FIRST));
    await publisher.publish(entry({ files: [FIRST, SECOND] }));
    await until(() => agentsIn(reader.awareness).length === 1);
    await publisher.publish(entry({ files: [SECOND] }));
    await until(() => agentsIn(reader.awareness).length === 0);
  });

  it('sends nothing when a request changed nothing people see', async () => {
    const reader = await browse(roomOf(FIRST));
    await publisher.publish(entry());
    await until(() => agentsIn(reader.awareness).length === 1);
    let updates = 0;
    server.hocuspocus.documents.get(roomOf(FIRST))?.awareness.on('update', () => { updates += 1; });
    await publisher.publish(entry({ lastRequestAt: new Date(1000) }));
    expect(updates).toBe(0);
    const [shown] = await publisher.entries();
    expect(shown?.lastRequestAt).toEqual(new Date(1000));
  });

  it('keeps projects apart', async () => {
    const project = await browse(PRESENCE_ROOM);
    await publisher.publish(entry({ projectId: OTHER_PROJECT }));
    await publisher.publish(entry({ sessionId: 's2' }));
    await until(() => agentsIn(project.awareness).length === 1);
    expect(agentsIn(project.awareness)[0]?.sessionId).toBe('s2');
  });

  it('lets no browser pass for an agent', async () => {
    const reader = await browse(roomOf(FIRST));
    const forger = await browse(roomOf(FIRST));
    forger.awareness?.setLocalState({ ...agentLookAlike(), marker: 'forged' });
    forger.awareness?.setLocalStateField('user', { kind: 'agent', agentName: 'Fake', onBehalfOf: 'Alice', color: 'red' });
    const honest = await browse(roomOf(FIRST), { userId: 'u3', name: 'Carol' });
    await until(() => [...(reader.awareness?.getStates().values() ?? [])].some((state) => state.user?.userId === 'u3'));
    expect(agentsIn(reader.awareness)).toEqual([]);
    expect(agentsIn(honest.awareness)).toEqual([]);
  });

  it('lets no browser change or take away an agent’s entry', async () => {
    const reader = await browse(roomOf(FIRST));
    await publisher.publish(entry());
    await until(() => agentsIn(reader.awareness).length === 1);
    const forger = await browse(roomOf(FIRST));
    await until(() => agentsIn(forger.awareness).length === 1);
    const states = forger.awareness?.getStates() ?? new Map<number, Record<string, unknown>>();
    const [agentClient] = [...states].find(([, state]) => readAgentAwareness(state) !== null) ?? [];
    if (agentClient === undefined || forger.awareness === null) throw new Error('no agent to take over');
    // Speaks for the agent's client id with a later clock than the server's.
    const { meta } = forger.awareness;
    states.set(agentClient, { user: { userId: 'u9', name: 'Taken over' } });
    meta.set(agentClient, { clock: 1000, lastUpdated: Date.now() });
    forger.awareness.emit('update', [{ added: [], updated: [agentClient], removed: [] }, 'local']);
    const witness = await browse(roomOf(FIRST), { userId: 'u4', name: 'Dan' });
    await until(() => [...(reader.awareness?.getStates().values() ?? [])].some((state) => state.user?.userId === 'u4'));
    expect(agentsIn(reader.awareness)).toMatchObject([{ user: { agentName: 'Claude' } }]);
    expect(agentsIn(witness.awareness)).toMatchObject([{ user: { agentName: 'Claude' } }]);
  });
});

function agentLookAlike() {
  return { sessionId: 'x', activity: 'EDITING', openFileNodeId: null, claimedRanges: [], agentCursor: null };
}
