import { Claim, ClaimLostError, confirmClaim, runUnderClaim, underClaim } from '../src/claim.js';

/** A claim on a clock the test moves, answering with whatever `held` says at the time. */
function claimOnTestClock() {
  const state: { now: number; held: boolean | Error; asked: number } = { now: 0, held: true, asked: 0 };
  const renew = async (): Promise<boolean> => {
    state.asked += 1;
    if (state.held instanceof Error) throw state.held;
    return state.held;
  };
  return { state, renew, claim: new Claim(renew, { confirmedForMs: 100, now: () => state.now }) };
}

describe('a claim', () => {
  it('is trusted without asking while its last confirmation is recent', async () => {
    const { state, claim } = claimOnTestClock();
    state.now = 99;
    await claim.confirm();
    expect(state.asked).toBe(0);
  });

  it('is asked for again once the confirmation is old, and trusted from then on', async () => {
    const { state, claim } = claimOnTestClock();
    state.now = 100;
    await claim.confirm();
    await claim.confirm();
    expect(state.asked).toBe(1);
  });

  it('stops the work when it is gone, for good', async () => {
    const { state, claim } = claimOnTestClock();
    state.now = 100;
    state.held = false;
    await expect(claim.confirm()).rejects.toBeInstanceOf(ClaimLostError);
    state.held = true;
    await expect(claim.confirm()).rejects.toBeInstanceOf(ClaimLostError);
    expect(claim.hasStoppedWork).toBe(true);
  });

  it('stops the work when nobody can tell whether it is gone', async () => {
    const { state, claim } = claimOnTestClock();
    state.now = 100;
    state.held = new Error('the database is away');
    await expect(claim.confirm()).rejects.toBeInstanceOf(ClaimLostError);
  });

  it('survives a refresh that failed while the last confirmation is still good', async () => {
    const { state, claim } = claimOnTestClock();
    state.held = new Error('the database is away');
    await expect(claim.refresh()).rejects.toThrow('the database is away');
    await claim.confirm();
    expect(claim.hasStoppedWork).toBe(false);
  });

  it('goes on under another hold, whatever a late answer says about the former one', async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const claim = new Claim(() => promise, { confirmedForMs: 100 });
    const late = claim.refresh();
    claim.replace(async () => true);
    resolve(false);
    await late;
    await claim.confirm();
    expect(claim.hasStoppedWork).toBe(false);
  });
});

describe('work under a claim', () => {
  it('needs every claim it is nested in', async () => {
    const outer = claimOnTestClock();
    const inner = claimOnTestClock();
    await runUnderClaim(outer.claim, () =>
      runUnderClaim(inner.claim, async () => {
        await confirmClaim();
        outer.state.now = 100;
        outer.state.held = false;
        await expect(confirmClaim()).rejects.toBeInstanceOf(ClaimLostError);
      }),
    );
  });

  it('changes nothing through an adapter once the claim is gone', async () => {
    const { state, claim } = claimOnTestClock();
    class Store {
      private readonly saved: string[] = [];
      async save(value: string): Promise<number> {
        return this.saved.push(value);
      }
    }
    const store = underClaim(new Store());
    expect(await store.save('outside any claim')).toBe(1);
    await runUnderClaim(claim, async () => {
      expect(await store.save('held')).toBe(2);
      state.now = 100;
      state.held = false;
      await expect(store.save('lost')).rejects.toBeInstanceOf(ClaimLostError);
    });
    expect(await store.save('outside again')).toBe(3);
  });
});
