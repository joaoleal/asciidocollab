import { lintSnippets } from './lint-snippets';

const SPEC = 'apps/web/e2e/example.spec.ts';
const UNIT = 'packages/domain/tests/example.test.ts';
const COMPONENT = 'apps/web/tests/components/example.test.tsx';

const REFUSED: [what: string, code: string, filePath: string][] = [
  ['a skipped test', "it.skip('works', () => {});", UNIT],
  ['a skip chosen by a condition', 'const run = present ? it : it.skip;\nexport { run };', UNIT],
  ['a skipped group', "describe.skip('group', () => {});", COMPONENT],
  ['a conditional skip in a browser test', "test.skip(!present, 'needs an engine');", SPEC],
  ['a skipped group in a browser test', "test.describe.skip('group', () => {});", SPEC],
  ['a fixme', "test.fixme('works', async () => {});", SPEC],
  ['a skip through the test info', 'test.info().skip();', SPEC],
  ['a todo', "it.todo('works');", UNIT],
  ['the x spelling', "xit('works', () => {});", UNIT],
  ['a focused test, which skips all others', "it.only('works', () => {});", UNIT],
];

describe('the rule against skipped tests', () => {
  it('refuses every way to skip, and leaves ordinary tests alone', () => {
    const allowed = { code: "it.each([1])('works with %s', () => { list.skip(1); });", filePath: UNIT };
    const results = lintSnippets([...REFUSED.map(([, code, filePath]) => ({ code, filePath })), allowed]);

    const missed = REFUSED.filter((_, index) => !results[index].some((message) => /No skipped or focused tests/.test(message)));
    expect(missed.map(([what]) => what)).toEqual([]);
    expect(results.at(-1)).toEqual([]);
  }, 30_000);
});
