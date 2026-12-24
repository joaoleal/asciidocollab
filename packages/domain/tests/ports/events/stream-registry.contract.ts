/**
 * @file Behaviour every `StreamRegistry` adapter must show, run against the in-memory fake here and
 * against the API's registry, through a driver that speaks only short names so no id class crosses
 * a package boundary.
 */

/** One of the grants a driver prepares; each has its own user and client. */
export type StreamContractGrant = 'first' | 'second';

/** One of the projects a driver prepares. */
export type StreamContractProject = 'one' | 'two';

/** The selectors the contract closes by. */
export type StreamContractSelector =
  | { readonly kind: 'grant'; readonly grant: StreamContractGrant }
  | { readonly kind: 'user'; readonly grant: StreamContractGrant }
  | { readonly kind: 'project'; readonly project: StreamContractProject }
  | { readonly kind: 'member'; readonly grant: StreamContractGrant; readonly project: StreamContractProject }
  | { readonly kind: 'grantInProject'; readonly grant: StreamContractGrant; readonly project: StreamContractProject }
  | { readonly kind: 'client'; readonly grant: StreamContractGrant }
  | { readonly kind: 'token'; readonly token: string }
  | { readonly kind: 'all' };

/** Drives one registry instance on behalf of the contract. */
export interface StreamRegistryContractDriver {
  /**
   * Builds an entry for the grant's user and client on the project, recording every reason its
   * `close` receives, and calls `tryRegister`.
   *
   * @param id - The stream id.
   * @param grant - The grant (and so the user and client) of the stream.
   * @param project - The project it watches.
   * @param cap - The cap passed to `tryRegister`.
   * @param tokens - The ids of the tokens the stream depends on: the one it was opened with, and the one that
   *   was exchanged for it; none when left out.
   * @returns What `tryRegister` answered.
   */
  register(id: string, grant: StreamContractGrant, project: StreamContractProject, cap: number, tokens?: readonly string[]): boolean;
  /**
   * Calls `unregister`.
   *
   * @param id - The stream id.
   */
  unregister(id: string): void;
  /**
   * Calls `close` with the selector translated to the adapter's ids.
   *
   * @param selector - Which streams.
   * @param reason - The refusal reason passed on.
   * @returns What `close` answered.
   */
  close(selector: StreamContractSelector, reason: 'grant_state' | 'project_policy' | 'role'): number;
  /**
   * Reads what a stream's `close` received.
   *
   * @param id - The stream id.
   * @returns The reasons, in order; empty while it was never closed.
   */
  closedWith(id: string): string[];
  /**
   * Calls `grantsStreaming` and translates the answer back to short names.
   *
   * @param project - The project asked about.
   * @returns The grants holding an open stream on it, in the order the adapter answered.
   */
  streamingGrants(project: StreamContractProject): StreamContractGrant[];
}

/**
 * Registers the contract's tests.
 *
 * @param makeDriver - Builds a driver over an empty registry; called before every test.
 */
export function describeStreamRegistryContract(makeDriver: () => StreamRegistryContractDriver): void {
  describe('StreamRegistry contract', () => {
    let driver: StreamRegistryContractDriver;

    beforeEach(() => {
      driver = makeDriver();
    });

    it('holds each grant to its cap and counts other grants apart', () => {
      expect(driver.register('a', 'first', 'one', 2)).toBe(true);
      expect(driver.register('b', 'first', 'two', 2)).toBe(true);
      expect(driver.register('c', 'first', 'one', 2)).toBe(false);
      expect(driver.register('d', 'second', 'one', 2)).toBe(true);
    });

    it('frees a place when a stream ends on its own, telling it nothing', () => {
      driver.register('a', 'first', 'one', 1);
      driver.unregister('a');
      expect(driver.register('b', 'first', 'one', 1)).toBe(true);
      expect(driver.closedWith('a')).toEqual([]);
      driver.unregister('unknown');
    });

    it('gives the last place to exactly one of many streams racing for it', async () => {
      driver.register('held', 'first', 'one', 3);
      const ids = Array.from({ length: 20 }, (_unused, index) => `racer-${index}`);
      const answers = await Promise.all(ids.map(async (id) => driver.register(id, 'first', 'two', 3)));
      expect(answers.filter(Boolean)).toHaveLength(2);
    });

    it.each<[string, StreamContractSelector, string[]]>([
      ['a grant', { kind: 'grant', grant: 'first' }, ['a', 'b']],
      ['a user', { kind: 'user', grant: 'second' }, ['c']],
      ['a project', { kind: 'project', project: 'one' }, ['a', 'c']],
      ['a member in a project', { kind: 'member', grant: 'first', project: 'two' }, ['b']],
      ['a grant in a project', { kind: 'grantInProject', grant: 'first', project: 'one' }, ['a']],
      ['a client', { kind: 'client', grant: 'second' }, ['c']],
      ['everything', { kind: 'all' }, ['a', 'b', 'c']],
    ])('closes the streams of %s once, with the reason, and frees their places', (_case, selector, closed) => {
      driver.register('a', 'first', 'one', 4);
      driver.register('b', 'first', 'two', 4);
      driver.register('c', 'second', 'one', 4);
      expect(driver.close(selector, 'project_policy')).toBe(closed.length);
      expect(driver.close(selector, 'project_policy')).toBe(0);
      for (const id of ['a', 'b', 'c']) {
        expect(driver.closedWith(id)).toEqual(closed.includes(id) ? ['project_policy'] : []);
      }
      // The first grant held two streams; a third fits under a cap of 2 only if one of them closed.
      expect(driver.register('d', 'first', 'one', 2)).toBe(closed.includes('a') || closed.includes('b'));
    });

    it('closes the streams that depend on a token, whether opened with it or with a token exchanged from it', () => {
      driver.register('a', 'first', 'one', 4, ['mcp-token']);
      driver.register('b', 'first', 'one', 4, ['exchanged-token', 'mcp-token']);
      driver.register('c', 'first', 'two', 4, ['other-token']);
      driver.register('d', 'second', 'one', 4);

      expect(driver.close({ kind: 'token', token: 'mcp-token' }, 'grant_state')).toBe(2);

      expect(['a', 'b', 'c', 'd'].map((id) => driver.closedWith(id))).toEqual([['grant_state'], ['grant_state'], [], []]);
    });

    it('names each grant holding an open stream on a project once, and forgets it when its streams end', () => {
      driver.register('a', 'first', 'one', 4);
      driver.register('b', 'first', 'one', 4);
      driver.register('c', 'second', 'two', 4);
      expect(driver.streamingGrants('one')).toEqual(['first']);
      expect(driver.streamingGrants('two')).toEqual(['second']);
      driver.unregister('a');
      expect(driver.streamingGrants('one')).toEqual(['first']);
      driver.close({ kind: 'grant', grant: 'first' }, 'grant_state');
      expect(driver.streamingGrants('one')).toEqual([]);
    });

    it('never tells an unregistered stream it was closed', () => {
      driver.register('a', 'first', 'one', 4);
      driver.unregister('a');
      expect(driver.close({ kind: 'all' }, 'grant_state')).toBe(0);
      expect(driver.closedWith('a')).toEqual([]);
    });
  });
}
