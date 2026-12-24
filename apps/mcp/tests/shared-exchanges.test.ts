import { AgentApiClient } from '../src/agent-api-client.js';
import type { AgentApiSession } from '../src/agent-api-client.js';
import { MAX_SHARED_EXCHANGES, SHARED_EXCHANGE_MS, SharedExchanges } from '../src/shared-exchanges.js';
import { FakeAgentApi, TEST_INTERNAL_SECRET } from './helpers/fake-agent-api.js';

const GRANT = '550e8400-e29b-41d4-a716-446655440101';

/**
 * Words the exchange of a token as the server makes it.
 *
 * @param mcpToken - The token to exchange.
 * @returns The exchange.
 */
function exchangeOf(mcpToken: string): (session: AgentApiSession) => Promise<void> {
  return async (session) => session.exchange({ mcpToken });
}

/** An exchange the API accepted, without asking it. */
async function accept(): Promise<void> {
  await Promise.resolve();
}

describe('the exchanges shared by requests with one token', () => {
  let api: FakeAgentApi;
  let clock: number;
  let grantReads: number;
  let shared: SharedExchanges<{ grantId: string }>;

  const readGrant = async (): Promise<{ grantId: string }> => {
    grantReads += 1;
    return { grantId: GRANT };
  };

  beforeEach(async () => {
    api = new FakeAgentApi('https://docs.example.test');
    await api.start();
    api.issueMcpToken('token', GRANT);
    clock = Date.now();
    grantReads = 0;
    const client = new AgentApiClient({
      apiUrl: api.apiUrl,
      internalSecret: TEST_INTERNAL_SECRET,
      requestTimeoutMs: 200,
      maxResponseBytes: 1_048_576,
      now: () => clock,
    });
    shared = new SharedExchanges(
      () => client.openSession(),
      () => clock,
    );
  });
  afterEach(async () => {
    await api.stop();
  });

  it('makes one exchange for requests that come together and shortly after, giving each a session of its own', async () => {
    const together = await Promise.all(Array.from({ length: 10 }, async () => shared.take('token', exchangeOf('token'), readGrant)));
    together[0]?.api.close();
    const after = await shared.take('token', exchangeOf('token'), readGrant);

    expect(api.exchanges).toHaveLength(1);
    expect(grantReads).toBe(1);
    expect(new Set([...together, after].map((taken) => taken.api)).size).toBe(11);
    expect(after.api.holdsFor('token')).toBe(true);
  });

  it('exchanges again once the time is over, or once the exchanged token is due', async () => {
    await shared.showLive('token', exchangeOf('token'));
    clock += SHARED_EXCHANGE_MS;
    await shared.showLive('token', exchangeOf('token'));
    const afterTheTime = api.exchanges.length;
    api.exchangedLifetimeSeconds = 10;
    clock += SHARED_EXCHANGE_MS;
    await shared.showLive('token', exchangeOf('token'));
    clock += 5000;
    await shared.showLive('token', exchangeOf('token'));

    expect(afterTheTime).toBe(2);
    expect(api.exchanges).toHaveLength(4);
  });

  it('keeps no refusal: a bad token is exchanged, and so counted, each time it is shown', async () => {
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [outcome] = await Promise.allSettled([shared.showLive('made-up', exchangeOf('made-up'))]);
      outcomes.push(outcome.status);
    }

    expect(outcomes).toEqual(['rejected', 'rejected', 'rejected']);
    expect(api.exchanges).toHaveLength(3);
    expect(shared.size).toBe(0);
  });

  it('keeps no exchange a hung API never answered, and starts afresh for the next request', async () => {
    const hung = Promise.withResolvers<void>();
    api.beforeExchange = () => hung.promise;
    const waiting = await Promise.allSettled(Array.from({ length: 5 }, async () => shared.showLive('token', exchangeOf('token'))));
    api.beforeExchange = null;
    hung.resolve();
    await shared.showLive('token', exchangeOf('token'));

    expect(new Set(waiting.map(({ status }) => status))).toEqual(new Set(['rejected']));
    expect(api.exchanges).toHaveLength(2);
  });

  it('keeps only so many tokens, forgetting the oldest, and none past its time', async () => {
    for (let index = 0; index < MAX_SHARED_EXCHANGES + 50; index += 1) await shared.showLive(`token-${index}`, accept);
    const full = shared.size;
    clock += SHARED_EXCHANGE_MS;
    shared.purge();

    expect(full).toBe(MAX_SHARED_EXCHANGES);
    expect(shared.size).toBe(0);
  });

  it('forgets the exchange of a grant whose access ended', async () => {
    await shared.take('token', exchangeOf('token'), readGrant);
    shared.forgetGrant('550e8400-e29b-41d4-a716-446655440102');
    const others = shared.size;
    shared.forgetGrant(GRANT);

    expect([others, shared.size]).toEqual([1, 0]);
  });
});
