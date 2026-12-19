import { lintSnippets, type Snippet } from './lint-snippets';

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
    found = lintSnippets([...REFUSED.map(([, code]) => ({ code, filePath: APP_FILE })), ...ACCEPTED.map(([, snippet]) => snippet)]);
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
