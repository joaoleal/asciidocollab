import { RequestHold, Tally, once } from '../src/places.js';

describe('a release', () => {
  it('gives back once, however often it is called', () => {
    let given = 0;
    const release = once(() => {
      given += 1;
    });
    release();
    release();

    expect(given).toBe(1);
  });
});

describe('a tally', () => {
  it('counts by key what is taken, one or several at once, until each is given back once', () => {
    const tally = new Tally<string>();
    const one = tally.take('a');
    const three = tally.take('a', 3);
    tally.take('b');
    one();
    one();

    expect([tally.of('a'), tally.of('b'), tally.of('c'), tally.total]).toEqual([3, 1, 0, 4]);
    three();
    expect([tally.of('a'), tally.total]).toEqual([0, 1]);
  });

  it('takes nothing when asked for none', () => {
    const tally = new Tally<string>();
    tally.take('a', 0)();

    expect([tally.of('a'), tally.total]).toEqual([0, 0]);
  });
});

describe('what a request holds', () => {
  it('is given back when its answer ends, and once', () => {
    const tally = new Tally<string>();
    const hold = new RequestHold();
    hold.hold(tally.take('a'));
    hold.hold(tally.take('b'))();
    expect([tally.total, hold.isOver]).toEqual([1, false]);

    hold.end();
    hold.end();

    expect([tally.total, hold.isOver]).toEqual([0, true]);
  });

  it('is kept past the end of its answer while any work goes on, one that fails included', async () => {
    const tally = new Tally<string>();
    const hold = new RequestHold();
    hold.hold(tally.take('a'));
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const works = [hold.during(() => first.promise), hold.during(() => second.promise)];
    hold.end();
    const both = tally.total;
    first.resolve();
    await works[0];
    const one = [tally.total, hold.isWorking];
    second.reject(new Error('failed'));
    await expect(works[1]).rejects.toThrow('failed');

    expect([both, one, tally.total, hold.isWorking]).toEqual([1, [1, true], 0, false]);
  });

  it('takes nothing for good once it is over, while work left may still end by itself', async () => {
    const tally = new Tally<string>();
    const hold = new RequestHold();
    hold.end();
    hold.hold(tally.take('late'));
    expect(tally.total).toBe(0);

    await hold.during(async () => {
      hold.hold(tally.take('later'));
    });
    expect(tally.total).toBe(0);
  });
});
