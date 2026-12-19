import { lintSnippets } from './lint-snippets';

const FILE = 'apps/web/src/lib/example.ts';

// The lookaheads keep the checker from deciding these exactly, so they go through its fuzzer.
const SLOW: string[] = [
  String.raw`export const pattern = /^(?!x)(?:a|a)*$/;`,
  String.raw`export const pattern = /^(?!x)(?:a+)+$/;`,
  String.raw`export const pattern = /(?!x)a*a*b/;`,
];

const LINEAR = String.raw`export const pattern = /link:((?:(?!link:)[^[\n])+)\[/;`;

describe('the rule against slow regular expressions', () => {
  it('still finds the slow ones without wall-clock limits, and accepts a linear one', () => {
    const results = lintSnippets([...SLOW, LINEAR].map((code) => ({ code, filePath: FILE })), 'redos/no-vulnerable');

    const missed = SLOW.filter((_, index) => !results[index].some((message) => /ReDoS/.test(message)));
    expect(missed).toEqual([]);
    expect(results.at(-1)).toEqual([]);
  }, 60_000);
});
