import { lintSnippets } from './lint-snippets';

const SOURCE = 'apps/web/src/lib/example.ts';
const TEST = 'packages/domain/tests/example.test.ts';

const REFUSED: [what: string, code: string, filePath: string][] = [
  ['a disable for the next line', '// eslint-disable-next-line no-console\nconsole.log(1);', SOURCE],
  ['a disable with a reason', '// eslint-disable-next-line no-console -- a reason\nconsole.log(1);', TEST],
  ['a disable on the same line', 'console.log(1); // eslint-disable-line no-console', SOURCE],
  ['a block disable', '/* eslint-disable */\nconsole.log(1);', SOURCE],
  ['a disable and its enable', '/* eslint-disable no-console */\nconsole.log(1);\n/* eslint-enable no-console */', SOURCE],
  ['a rule set in a comment', '/* eslint no-console: "off" */\nconsole.log(1);', SOURCE],
  ['a global declared in a comment', '/* global someGlobal */\nexport const value = 1;', TEST],
];

describe('the rule against configuring ESLint in a comment', () => {
  it('refuses every directive comment, and leaves a comment that only mentions ESLint alone', () => {
    const allowed = {
      code: '// eslint wants `var` in a global declaration, so this one is spelled out.\nexport const value = 1;',
      filePath: SOURCE,
    };
    const results = lintSnippets([...REFUSED.map(([, code, filePath]) => ({ code, filePath })), allowed], 'asciidocollab/no-inline-config');

    const missed = REFUSED.filter((_, index) => !results[index].some((message) => /Configure ESLint in eslint\.config\.js/.test(message)));
    expect(missed.map(([what]) => what)).toEqual([]);
    expect(results.at(-1)).toEqual([]);
  }, 30_000);
});
