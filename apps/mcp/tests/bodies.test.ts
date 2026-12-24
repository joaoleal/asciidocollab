import { isWideAndLongerThan, mayHoldMoreValuesThan } from '../src/bodies.js';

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

describe('the length of a message with characters past Latin-1', () => {
  it.each([
    ['ł written out', '"łaaa"', 6],
    ['ł escaped', String.raw`"\u0142aaa"`, 6],
    ['an emoji, which counts as two', '"😀aaa"', 7],
    ['other escapes along', String.raw`"\n\\\"ł\u00e9"`, 7],
  ])('counts characters, not bytes: %s', (_what, text, characters) => {
    expect(isWideAndLongerThan(Buffer.from(text), characters)).toBe(false);
    expect(isWideAndLongerThan(Buffer.from(text), characters - 1)).toBe(true);
  });

  it.each(['"aaaa"', '"éééé"', String.raw`"\u00e9\u0001"`, String.raw`"\\u0142"`])('lets %s be of any length, each of its characters taking one byte', (text) => {
    expect(isWideAndLongerThan(Buffer.from(text), 1)).toBe(false);
  });
});
