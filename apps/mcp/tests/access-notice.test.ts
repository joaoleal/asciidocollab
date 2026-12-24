import { accessNotice, addedProjects } from '../src/access-notice.js';
import type { GrantAccess } from '../src/access-notice.js';
import { startMcpHarness } from './helpers/mcp-harness.js';
import type { McpHarness } from './helpers/mcp-harness.js';

const GRANT = '550e8400-e29b-41d4-a716-446655440101';
const BOOK = '550e8400-e29b-41d4-a716-446655440201';
const HANDBOOK = '550e8400-e29b-41d4-a716-446655440202';

const BEFORE: GrantAccess = {
  version: '2026-12-20T12:00:00.000Z',
  scopes: ['projects:read', 'files:read'],
  projects: [BOOK],
  pathPatterns: [],
  expiresAt: '2027-01-20T00:00:00.000Z',
};
const NO_NAMES = new Map<string, string>();

describe('wording what changed about an agent’s access', () => {
  it.each<[string, Partial<GrantAccess>, string]>([
    ['a permission given', { scopes: [...BEFORE.scopes, 'files:write'] }, 'You may now edit files directly (files:write).'],
    ['a permission taken away', { scopes: ['projects:read'] }, 'You may no longer read files (files:read).'],
    ['a permission it has no words for', { scopes: [...BEFORE.scopes, 'new:scope'] }, 'You may now new:scope.'],
    ['a project given', { projects: [BOOK, HANDBOOK] }, `You now also work in "Server Handbook" (${HANDBOOK}).`],
    ['a project taken away', { projects: [] }, `You no longer work in project ${BOOK}.`],
    ['paths it is limited to', { pathPatterns: ['docs/**'] }, 'You are now limited to these paths: docs/**.'],
    ['another end', { expiresAt: '2027-03-01T00:00:00.000Z' }, 'Your access now ends at 2027-03-01T00:00:00.000Z.'],
  ])('says %s', (_case, change, sentence) => {
    const notice = accessNotice(BEFORE, { ...BEFORE, ...change }, new Map([[HANDBOOK, 'Server Handbook']]));
    expect(notice).toBe(`Your access changed. ${sentence} What a project allows agents still applies.`);
  });

  it('says when paths no longer limit it', () => {
    expect(accessNotice({ ...BEFORE, pathPatterns: ['docs/**'] }, BEFORE, NO_NAMES)).toContain('You are no longer limited to some paths.');
  });

  it('says nothing when only the state of the grant moved, as after a pause', () => {
    expect(accessNotice(BEFORE, { ...BEFORE, version: 'later', scopes: BEFORE.scopes.toReversed() }, NO_NAMES)).toBeNull();
  });

  it('names a few of many projects and counts the rest', () => {
    const many = Array.from({ length: 8 }, (_, index) => `project-${index}`);
    const after = { ...BEFORE, projects: [BOOK, ...many] };
    expect(addedProjects(BEFORE, after)).toEqual(many);
    expect(accessNotice(BEFORE, after, NO_NAMES)).toContain('project-4 and 3 more, which list_projects names.');
  });
});

describe('telling a connected agent that its access changed', () => {
  let h: McpHarness;
  let access: GrantAccess;
  let meReads: number;
  beforeEach(async () => {
    h = await startMcpHarness();
    access = BEFORE;
    meReads = 0;
    h.api.route('GET', '/me', (call) => {
      meReads += 1;
      return { status: 200, headers: { 'agent-access': access.version }, json: { grant: { id: call.grantId, ...access } } };
    });
    h.api.route('GET', '/projects', () => ({ status: 200, headers: { 'agent-access': access.version }, json: { items: [] } }));
    h.api.route('GET', `/projects/${HANDBOOK}`, () => ({ status: 200, json: { id: HANDBOOK, name: 'Server Handbook' } }));
  });
  afterEach(async () => {
    await h.stop();
  });

  /** Connects an agent and gives the texts its next `list_projects` calls bring. */
  async function connected(): Promise<() => Promise<unknown[]>> {
    const { client } = await h.connect(h.agent(GRANT));
    return async () => {
      const { content } = await client.callTool({ name: 'list_projects', arguments: {} });
      return Array.isArray(content) ? content.map((block: { text?: unknown }) => block.text) : [];
    };
  }

  it('puts it first in the next answer, once, without a new sign-in', async () => {
    const list = await connected();
    expect(await list()).toEqual(['{"items":[]}']);
    const readsBefore = meReads;
    access = { ...BEFORE, version: '2026-12-20T13:00:00.000Z', scopes: [...BEFORE.scopes, 'files:write'], projects: [BOOK, HANDBOOK] };

    const [notice, answer] = await list();

    expect(notice).toBe(
      `Your access changed. You may now edit files directly (files:write). You now also work in "Server Handbook" (${HANDBOOK}). ` +
        'What a project allows agents still applies.',
    );
    expect(answer).toBe('{"items":[]}');
    expect(await list()).toEqual(['{"items":[]}']);
    expect(meReads).toBe(readsBefore + 1);
  });

  it('tells every session of the agent', async () => {
    const [first, second] = [await connected(), await connected()];
    access = { ...BEFORE, version: 'later', scopes: ['projects:read'] };
    for (const list of [first, second]) {
      const [notice] = await list();
      expect(notice).toContain('You may no longer read files');
    }
  });

  it('answers the call when the change cannot be read, and tells it with the next answer', async () => {
    const list = await connected();
    access = { ...BEFORE, version: 'later', scopes: ['projects:read'] };
    const readable = () => ({ status: 200, headers: { 'agent-access': access.version }, json: { grant: { id: GRANT, ...access } } });
    h.api.route('GET', '/me', () => ({ status: 503 }));
    expect(await list()).toEqual(['{"items":[]}']);
    h.api.route('GET', '/me', readable);
    const [notice] = await list();
    expect(notice).toContain('You may no longer read files');
  });
});
