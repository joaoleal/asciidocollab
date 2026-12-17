import { execFileSync } from 'node:child_process';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../..');

/**
 * Lints every snippet with only the config blocks that set one rule, in a plain Node process: the ESLint
 * config loads ES modules Jest cannot, and leaving out the type-aware rules keeps this fast.
 */
const LINT_SCRIPT = `
const { ESLint } = require('eslint');
const { parser } = require('typescript-eslint');
const path = require('node:path');
const [rule] = process.argv.slice(1);
const blocks = require('./eslint.config.js').filter((block) => block.rules && rule in block.rules);
const linter = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{ files: ['**/*.{ts,tsx}'], languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } } }, ...blocks],
});
const snippets = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
Promise.all(
  snippets.map(async ({ code, filePath }) => {
    const [result] = await linter.lintText(code, { filePath: path.resolve(filePath) });
    return result.messages.map((message) => message.message);
  }),
).then((messages) => process.stdout.write(JSON.stringify(messages)));
`;

/** A piece of code and the file it would be in, which decides the rules that apply. */
export interface Snippet {
  code: string;
  filePath: string;
}

/**
 * The messages of one of the repository's rules for each snippet.
 *
 * @param snippets - The code to lint.
 * @param rule - The rule to apply as the repository configures it.
 * @returns One list of messages per snippet, in order.
 */
export function lintSnippets(snippets: Snippet[], rule = 'no-restricted-syntax'): string[][] {
  const output = execFileSync(process.execPath, ['-e', LINT_SCRIPT, rule], {
    cwd: REPO_ROOT,
    input: JSON.stringify(snippets),
    encoding: 'utf8',
  });
  const messages: string[][] = JSON.parse(output);
  return messages;
}
