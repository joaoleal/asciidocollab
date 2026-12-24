import { HELD_EVENTS_MAX, RECHECK_FAILURES_MAX, recheckGate } from '../../src/lib/recheck-gate';

/** What one check answers: whether the listener may go on, or that it could not ask. */
type Verdict = boolean | Error;

/** A gate whose checks wait until the test answers them, in the order they were asked. */
function gateUnderTest() {
  const waiting: ((verdict: Verdict) => void)[] = [];
  const delivered: number[] = [];
  const end = jest.fn();
  const failed = jest.fn();
  const check = jest.fn(
    () =>
      new Promise<boolean>((resolve, reject) => {
        waiting.push((verdict) => (verdict instanceof Error ? reject(verdict) : resolve(verdict)));
      }),
  );
  const gate = recheckGate<number>({ check, deliver: (item) => delivered.push(item), end, failed });
  const answer = (verdict: Verdict) => {
    const next = waiting.shift();
    if (next === undefined) throw new Error('no check is waiting');
    next(verdict);
  };
  return { gate, check, delivered, end, failed, answer };
}

describe('the gate of a stream whose listener is checked again', () => {
  it('delivers at once while the listener is confirmed', () => {
    const { gate, delivered } = gateUnderTest();
    gate.send(1);
    expect(delivered).toEqual([1]);
  });

  it('holds what is sent during a check and releases it in order once the listener is confirmed', async () => {
    const { gate, delivered, answer } = gateUnderTest();
    const checked = gate.recheck();
    gate.send(1);
    gate.send(2);
    expect(delivered).toEqual([]);
    answer(true);
    await checked;
    expect(delivered).toEqual([1, 2]);
    gate.send(3);
    expect(delivered).toEqual([1, 2, 3]);
  });

  it('delivers nothing more, and checks nothing more, once the listener may not go on', async () => {
    const { gate, check, delivered, end, answer } = gateUnderTest();
    const checked = gate.recheck();
    gate.send(1);
    answer(false);
    await checked;
    gate.send(2);
    await gate.recheck();
    expect(delivered).toEqual([]);
    expect(check).toHaveBeenCalledTimes(1);
    // The check itself closed the stream.
    expect(end).not.toHaveBeenCalled();
  });

  it('checks once more, not once per request, when asked again during a check', async () => {
    const { gate, check, delivered, answer } = gateUnderTest();
    const first = gate.recheck();
    const second = gate.recheck();
    const third = gate.recheck();
    gate.send(1);
    answer(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(delivered).toEqual([]);
    answer(true);
    await Promise.all([first, second, third]);
    expect(check).toHaveBeenCalledTimes(2);
    expect(delivered).toEqual([1]);
  });

  it('keeps holding after a check that failed, until a later one confirms the listener', async () => {
    const { gate, delivered, failed, end, answer } = gateUnderTest();
    const checked = gate.recheck();
    gate.send(1);
    answer(new Error('database away'));
    await checked;
    gate.send(2);
    expect(delivered).toEqual([]);
    expect(failed).toHaveBeenCalledWith(new Error('database away'), false);
    const again = gate.recheck();
    answer(true);
    await again;
    expect(delivered).toEqual([1, 2]);
    expect(end).not.toHaveBeenCalled();
  });

  it('ends the stream after too many failures in a row, and a check that worked starts the count again', async () => {
    const { gate, delivered, failed, end, answer } = gateUnderTest();
    const checkAnswering = async (verdict: Verdict) => {
      const checked = gate.recheck();
      answer(verdict);
      await checked;
    };
    for (let failure = 1; failure < RECHECK_FAILURES_MAX; failure += 1) await checkAnswering(new Error('away'));
    await checkAnswering(true);
    for (let failure = 1; failure < RECHECK_FAILURES_MAX; failure += 1) await checkAnswering(new Error('away'));
    expect(end).not.toHaveBeenCalled();
    gate.send(1);
    await checkAnswering(new Error('away'));
    expect(end).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenLastCalledWith(new Error('away'), true);
    expect(delivered).toEqual([]);
  });

  it('ends the stream rather than leaving a gap when it would hold too many events', async () => {
    const { gate, delivered, failed, end, answer } = gateUnderTest();
    const checked = gate.recheck();
    for (let event = 0; event < HELD_EVENTS_MAX; event += 1) gate.send(event);
    expect(end).not.toHaveBeenCalled();
    gate.send(HELD_EVENTS_MAX);
    expect(end).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith(expect.any(Error), true);
    answer(true);
    await checked;
    expect(delivered).toEqual([]);
  });
});
