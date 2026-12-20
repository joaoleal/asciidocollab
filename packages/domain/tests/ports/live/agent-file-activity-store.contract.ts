/**
 * @file Behaviour every `AgentFileActivityStore` adapter must show, run against the in-memory fake here
 * and against every adapter in `packages/infrastructure`.
 */
import type { AgentFileActivityStore, AgentFileTouch } from '../../../src/ports/live/agent-file-activity-store';
import type { LiveDocumentKey } from '../../../src/ports/storage/collaborative-document-service';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';

const T0 = new Date('2026-12-20T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440020');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440021');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440022');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440023');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440024');
const IMAGE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440025');
const DOCUMENT: LiveDocumentKey = { projectId: PROJECT, yjsStateId: YjsStateId.create('550e8400-e29b-41d4-a716-446655440026') };

const read = (overrides: Partial<AgentFileTouch> = {}): AgentFileTouch => ({
  projectId: PROJECT,
  grantId: GRANT,
  fileNodeId: FILE,
  document: DOCUMENT,
  ...overrides,
});

/**
 * Registers the contract's tests.
 *
 * @param makeStore - Builds an empty store; called before every test.
 */
export function describeAgentFileActivityStoreContract(makeStore: () => Promise<AgentFileActivityStore>): void {
  describe('AgentFileActivityStore contract', () => {
    let store: AgentFileActivityStore;

    beforeEach(async () => {
      store = await makeStore();
    });

    it('counts a document as in use for ten minutes after an agent request', async () => {
      expect(await store.isInUse(DOCUMENT, T0)).toBe(false);
      await store.touch(read(), T0);
      expect(await store.isInUse(DOCUMENT, at(10 * MINUTE - 1))).toBe(true);
      expect(await store.isInUse(DOCUMENT, at(10 * MINUTE))).toBe(false);
    });

    it('reads the latest request about a document', async () => {
      await store.touch(read(), T0);
      await store.touch(read({ grantId: OTHER_GRANT }), at(MINUTE));
      expect(await store.lastActivityAt(DOCUMENT)).toEqual(at(MINUTE));
    });

    it('lists the agents active in a project, most recent first, with their files', async () => {
      await store.touch(read(), T0);
      await store.touch(read({ fileNodeId: IMAGE, document: null }), at(MINUTE));
      await store.touch(read({ grantId: OTHER_GRANT }), at(2 * MINUTE));
      await store.touch(read({ projectId: OTHER_PROJECT, grantId: OTHER_GRANT, fileNodeId: IMAGE, document: null }), at(3 * MINUTE));
      const active = await store.activeAgents(PROJECT, at(3 * MINUTE));
      expect(active.map((agent) => agent.grantId.value)).toEqual([OTHER_GRANT.value, GRANT.value]);
      expect(active[1].fileNodeIds.map((id) => id.value)).toEqual([IMAGE.value, FILE.value]);
      expect(active[1].lastActivityAt).toEqual(at(MINUTE));
    });

    it('leaves out agents whose last request is older than ten minutes', async () => {
      await store.touch(read(), T0);
      expect(await store.activeAgents(PROJECT, at(10 * MINUTE))).toEqual([]);
    });

    it('forgets requests older than a cutoff', async () => {
      await store.touch(read(), T0);
      await store.touch(read({ fileNodeId: IMAGE, document: null }), at(5 * MINUTE));
      expect(await store.expireBefore(at(MINUTE))).toBe(1);
      expect(await store.lastActivityAt(DOCUMENT)).toBeNull();
      const active = await store.activeAgents(PROJECT, at(6 * MINUTE));
      expect(active.map((agent) => agent.fileNodeIds.length)).toEqual([1]);
    });

    it('keeps every one of many requests recorded at once', async () => {
      const files = Array.from({ length: 30 }, (_, index) => FileNodeId.create(`550e8400-e29b-41d4-a716-4466554401${String(index).padStart(2, '0')}`));
      await Promise.all(files.map((fileNodeId) => store.touch(read({ fileNodeId, document: null }), T0)));
      const [agent] = await store.activeAgents(PROJECT, T0);
      expect(agent.fileNodeIds).toHaveLength(30);
    });
  });
}
