/**
 * @file Behaviour every `AgentFileActivityStore` adapter must show, run against the in-memory fake here
 * and against every adapter in `packages/infrastructure`.
 */
import type { DocumentKeyOf, LiveContractFixtures } from './live-contract-fixtures';

const T0 = new Date('2026-12-20T12:00:00.000Z');
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

/** One request as the contract records it. */
export interface TouchOf<P, Y, G, F> {
  /** The project. */
  readonly projectId: P;
  /** The grant. */
  readonly grantId: G;
  /** The file, or null for a request about the project as a whole. */
  readonly fileNodeId: F | null;
  /** Its document, or null. */
  readonly document: DocumentKeyOf<P, Y> | null;
}

/** The store's shape over the caller's id classes. */
export interface ActivityStoreUnderTest<P, Y, G, F> {
  touch(touch: TouchOf<P, Y, G, F>, now: Date): Promise<void>;
  lastActivityAt(document: DocumentKeyOf<P, Y>): Promise<Date | null>;
  isInUse(document: DocumentKeyOf<P, Y>, now: Date): Promise<boolean>;
  activeAgents(
    projectId: P,
    now: Date,
  ): Promise<readonly { readonly grantId: { readonly value: string }; readonly fileNodeIds: readonly { readonly value: string }[]; readonly lastActivityAt: Date }[]>;
  expireBefore(cutoff: Date): Promise<number>;
}

/**
 * Registers the contract's tests.
 *
 * @param fixtures - Ids built from the caller's id classes.
 * @param makeStore - Builds an empty store; called before every test.
 */
export function describeAgentFileActivityStoreContract<P extends { readonly value: string }, Y, U, G extends { readonly value: string }, F extends { readonly value: string }>(
  fixtures: LiveContractFixtures<P, Y, U, G, F>,
  makeStore: () => Promise<ActivityStoreUnderTest<P, Y, G, F>>,
): void {
  const PROJECT = fixtures.project;
  const OTHER_PROJECT = fixtures.otherProject;
  const GRANT = fixtures.grant;
  const OTHER_GRANT = fixtures.otherGrant;
  const [FILE, IMAGE] = fixtures.files;
  const DOCUMENT = fixtures.document;
  const read = (overrides: Partial<TouchOf<P, Y, G, F>> = {}): TouchOf<P, Y, G, F> => ({
    projectId: PROJECT,
    grantId: GRANT,
    fileNodeId: FILE,
    document: DOCUMENT,
    ...overrides,
  });

  describe('AgentFileActivityStore contract', () => {
    let store: ActivityStoreUnderTest<P, Y, G, F>;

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

    it('lists an agent whose requests named no file, once and without files', async () => {
      await store.touch(read({ fileNodeId: null, document: null }), T0);
      await store.touch(read({ fileNodeId: null, document: null }), at(MINUTE));
      const active = await store.activeAgents(PROJECT, at(2 * MINUTE));
      expect(active.map((agent) => agent.grantId.value)).toEqual([GRANT.value]);
      expect(active[0].fileNodeIds).toEqual([]);
      expect(active[0].lastActivityAt).toEqual(at(MINUTE));
    });

    it('keeps an agent active, with the files it used, on a later request that names none', async () => {
      await store.touch(read(), T0);
      await store.touch(read({ fileNodeId: null, document: null }), at(5 * MINUTE));
      const [agent] = await store.activeAgents(PROJECT, at(6 * MINUTE));
      expect(agent.fileNodeIds.map((id) => id.value)).toEqual([FILE.value]);
      expect(agent.lastActivityAt).toEqual(at(5 * MINUTE));
      expect(await store.lastActivityAt(DOCUMENT)).toEqual(T0);
    });

    it('records requests that name no file per project', async () => {
      await store.touch(read({ fileNodeId: null, document: null }), T0);
      await store.touch(read({ projectId: OTHER_PROJECT, fileNodeId: null, document: null }), at(MINUTE));
      const [here] = await store.activeAgents(PROJECT, at(2 * MINUTE));
      const [there] = await store.activeAgents(OTHER_PROJECT, at(2 * MINUTE));
      expect([here.lastActivityAt, there.lastActivityAt]).toEqual([T0, at(MINUTE)]);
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
      const files = fixtures.files.slice(2);
      await Promise.all(files.map((fileNodeId) => store.touch(read({ fileNodeId, document: null }), T0)));
      const [agent] = await store.activeAgents(PROJECT, T0);
      expect(agent.fileNodeIds).toHaveLength(30);
    });
  });
}
