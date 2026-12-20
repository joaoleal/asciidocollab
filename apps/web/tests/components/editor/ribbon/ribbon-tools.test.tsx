import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  RIBBON_TOOLS, shortcutLabel, toolGroups, tooltipText, type RibbonCommandTool, type RibbonMenuEntry,
} from '@/components/editor/ribbon/ribbon-tools';
import { asciidocTestLanguage } from '../../../lib/codemirror/helpers/asciidoc-test-language';

/** Every action today's toolbar offers, by name, with the text it writes into an empty document. */
const TODAY: ReadonlyArray<readonly [string, string]> = [
  ['Bold', '*bold*'], ['Italic', '_italic_'], ['Monospace', '`code`'], ['Highlight', '#highlight#'],
  ['Subscript', '~sub~'], ['Superscript', '^sup^'],
  ['Heading 1', '= '], ['Heading 2', '== '], ['Heading 3', '=== '], ['Heading 4', '==== '], ['Heading 5', '===== '],
  ['Ordered List', '. '], ['Unordered List', '* '], ['Checklist', '* [ ] '], ['Description List', ':: '],
  ['Code Block', '[source,language]\n----\n\n----\n'], ['Example Block', '====\n\n====\n'], ['Sidebar', '****\n\n****\n'],
  ['Blockquote', '____\n\n____\n'], ['NOTE', '[NOTE]\n====\n\n====\n'], ['TIP', '[TIP]\n====\n\n====\n'],
  ['WARNING', '[WARNING]\n====\n\n====\n'], ['IMPORTANT', '[IMPORTANT]\n====\n\n====\n'],
  ['CAUTION', '[CAUTION]\n====\n\n====\n'], ['STEM Block', '[stem]\n++++\n\n++++\n'], ['Comment Block', '////\n\n////\n'],
  ['Caption', '.Block title\n'], ['Link', 'link:https://[label]'], ['Cross-reference', '<<>>'],
  ['Footnote', 'footnote:[text]'], ['Image', 'image::path[alt]'],
];

/** Every runnable action of the table: command tools and the entries of menu tools, by name. */
function actions(): Map<string, RibbonCommandTool | RibbonMenuEntry> {
  const found = new Map<string, RibbonCommandTool | RibbonMenuEntry>();
  for (const tool of RIBBON_TOOLS) {
    if (tool.kind === 'menu') for (const entry of tool.entries) found.set(entry.name, entry);
    else found.set(tool.name, tool);
  }
  return found;
}

function namesOn(tab: 'write' | 'insert'): string[] {
  return toolGroups(tab).flat().map((tool) => tool.name);
}

function written(action: RibbonCommandTool | RibbonMenuEntry, doc = ''): string {
  const view = new EditorView({
    state: EditorState.create({ doc, selection: EditorSelection.cursor(0), extensions: [asciidocTestLanguage] }),
    parent: document.body,
  });
  if ('run' in action) action.run(view);
  const text = view.state.doc.toString();
  view.destroy();
  return text;
}

describe('the ribbon tool table', () => {
  test.each(TODAY)('keeps %s, writing what it writes today', (name, text) => {
    const action = actions().get(name);
    expect(action).toBeDefined();
    if (action !== undefined) expect(written(action)).toBe(text);
  });

  test('writes the table skeleton with Table', () => {
    const table = actions().get('Table');
    expect(table && written(table)).toMatch(/^\|===\n/);
  });

  test('holds no action today\'s toolbar lacks, and each once', () => {
    const names = [...actions().keys()];
    expect(names.toSorted()).toEqual([...TODAY.map(([name]) => name), 'Table'].toSorted());
    expect(new Set(RIBBON_TOOLS.map((tool) => tool.id)).size).toBe(RIBBON_TOOLS.length);
  });

  test('puts the writing tools on Write and the inserting ones on Insert, Link on both', () => {
    expect(namesOn('write')).toEqual([
      'Heading', 'Bold', 'Italic', 'Monospace', 'Highlight', 'Subscript', 'Superscript',
      'Ordered List', 'Unordered List', 'Checklist', 'Description List', 'Link',
    ]);
    expect(namesOn('insert')).toEqual([
      'Table', 'Image', 'Caption', 'Admonition', 'Code Block', 'Example Block', 'Sidebar', 'Blockquote', 'STEM Block',
      'Comment Block', 'Link', 'Cross-reference', 'Footnote',
    ]);
  });

  test('gives every command its markup, which is the start of what it writes', () => {
    for (const [name, action] of actions()) {
      expect(action.markup !== '' || name === 'Table').toBe(true);
      expect(written(action).startsWith(action.markup.split('[source')[0] ?? '')).toBe(true);
    }
  });

  test('marks the heading entries with the level they write', () => {
    const heading = RIBBON_TOOLS.find((tool) => tool.id === 'heading');
    expect(heading?.kind === 'menu' && heading.entries.map((entry) => entry.headingLevel)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('shortcutLabel', () => {
  test('shows the default combination for people', () => {
    expect(shortcutLabel('editor:bold', new Map())).toBe('Ctrl+B');
  });

  test('follows the user\'s own binding', () => {
    expect(shortcutLabel('editor:bold', new Map([['editor:bold', 'Alt+Shift+B']]))).toBe('Alt+Shift+B');
  });

  test('is empty for a tool without a binding', () => {
    expect(shortcutLabel(undefined, new Map())).toBeUndefined();
  });
});

describe('tooltipText', () => {
  test('joins name, shortcut and markup, leaving out what is missing', () => {
    expect(tooltipText('Bold', 'Ctrl+B', '*bold*')).toBe('Bold · Ctrl+B · *bold*');
    expect(tooltipText('Highlight', undefined, '#highlight#')).toBe('Highlight · #highlight#');
  });
});
