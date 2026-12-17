import { execFileSync } from 'node:child_process';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../../..');

/**
 * Lints every snippet with only the config block under test, in a plain Node process: the ESLint
 * config loads ES modules Jest cannot, and leaving out the type-aware rules keeps this fast.
 */
const LINT_SCRIPT = `
const { ESLint } = require('eslint');
const { parser } = require('typescript-eslint');
const path = require('node:path');
const blocks = require('./eslint.config.js').filter((block) => block.rules && 'no-restricted-syntax' in block.rules);
const linter = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [{ files: ['**/*.tsx'], languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } } }, ...blocks],
});
const snippets = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
Promise.all(
  snippets.map(async ({ code, filePath }) => {
    const [result] = await linter.lintText(code, { filePath: path.resolve(filePath) });
    return result.messages.map((message) => message.message);
  }),
).then((messages) => process.stdout.write(JSON.stringify(messages)));
`;

interface Snippet {
  code: string;
  filePath: string;
}

function lint(snippets: Snippet[]): string[][] {
  const output = execFileSync(process.execPath, ['-e', LINT_SCRIPT], {
    cwd: REPO_ROOT,
    input: JSON.stringify(snippets),
    encoding: 'utf8',
  });
  const messages: string[][] = JSON.parse(output);
  return messages;
}

const APP_FILE = 'apps/web/src/components/example.tsx';
const component = (element: string) => `export const Example = () => ${element};`;
const importOf = (name: string) => `import * as Primitive from '${name}';\nexport { Primitive };`;

const REFUSED: [what: string, code: string, message: RegExp][] = [
  ['a raw button', component('<button type="button">Save</button>'), /Use Button or IconButton/],
  ['a native select', component('<select><option value="">Not set</option></select>'), /Use Select/],
  ['a class on a button', component('<Button className="h-7 px-2">Save</Button>'), /Do not style it/],
  ['a class on an icon button', component('<IconButton label="Save" className="h-7" />'), /Do not style it/],
  ['an inline style on a button', component('<Button style={{ height: 28 }}>Save</Button>'), /Do not style it/],
  ['a native title on a button', component('<Button title="Save">Save</Button>'), /Use the `tooltip` prop/],
  ['a button disabled without a reason', component('<Button disabled>Save</Button>'), /Use `disabledReason`/],
  ['a hand-made dialog', component('<div role="dialog">Hello</div>'), /Use AppDialog/],
  ['a hand-made alert dialog', component('<div role="alertdialog">Hello</div>'), /Use AppDialog/],
  ['the Radix dialog', importOf('@radix-ui/react-dialog'), /Use AppDialog/],
  ['the Radix alert dialog', importOf('@radix-ui/react-alert-dialog'), /Use AppDialog/],
  ['the Radix tooltip', importOf('@radix-ui/react-tooltip'), /Use the `tooltip` prop/],
  ['the Radix menu', importOf('@radix-ui/react-dropdown-menu'), /Use DropdownMenu/],
  ['the Radix select', importOf('@radix-ui/react-select'), /Use Select/],
];

const ACCEPTED: [what: string, snippet: Snippet][] = [
  [
    'the shared components, and classes on anything that is not a button',
    {
      filePath: APP_FILE,
      code: component(`(
        <div className="h-7">
          <Button size="toolbar" opens="dialog" disabledReason="Nothing to save">Save</Button>
          <Pressable className="w-full p-2">Row</Pressable>
        </div>
      )`),
    },
  ],
  [
    'the primitives inside the shared components themselves',
    {
      filePath: 'apps/web/src/components/ui/example.tsx',
      code: `import * as Dialog from '@radix-ui/react-dialog';\n${component('<button><Dialog.Root /></button>')}`,
    },
  ],
];

describe('UI consistency lint rules', () => {
  let found: string[][];

  beforeAll(() => {
    found = lint([...REFUSED.map(([, code]) => ({ code, filePath: APP_FILE })), ...ACCEPTED.map(([, snippet]) => snippet)]);
  }, 30_000);

  test.each(REFUSED.map(([what, , message], index) => ({ what, message, index })))(
    'refuse $what and name what to use instead',
    ({ message, index }) => {
      expect(found[index]).toEqual([expect.stringMatching(message)]);
    },
  );

  test.each(ACCEPTED.map(([what], index) => ({ what, index })))('accept $what', ({ index }) => {
    expect(found[REFUSED.length + index]).toEqual([]);
  });
});
