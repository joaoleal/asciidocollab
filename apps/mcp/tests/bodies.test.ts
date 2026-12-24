import { mayHoldMoreValuesThan } from '../src/bodies.js';

describe('the count of the values a message may hold', () => {
  it.each([
    ['[{},{},{}]', 7],
    ['{"a":[1,2],"b":{"c":"x"}}', 6],
    ['[[[[[]]]]]', 6],
    [String.raw`{"a":"[{,\"[{,\\"}`, 2],
    [String.raw`["\\",{},"\\\"[,",1]`, 6],
  ])('counts the values of %s, not what its strings say', (text, values) => {
    expect(mayHoldMoreValuesThan(Buffer.from(text), values)).toBe(false);
    expect(mayHoldMoreValuesThan(Buffer.from(text), values - 1)).toBe(true);
  });

  it.each(['"[{,,,,"', '"[{,,,, without an end', String.raw`"ends in \ `.trim(), '7', ''])('counts one value at most in %j', (text) => {
    expect(mayHoldMoreValuesThan(Buffer.from(text), 1)).toBe(false);
  });

  it('goes over the largest upload in a moment, one of nothing but escapes too', () => {
    const upload = Buffer.from(`{"base64":"${'A'.repeat(28_000_000)}"}`);
    const escapes = Buffer.from(`{"text":"${String.raw`\"`.repeat(14_000_000)}"}`);
    const started = performance.now();

    expect([mayHoldMoreValuesThan(upload, 2), mayHoldMoreValuesThan(escapes, 2)]).toEqual([false, false]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
