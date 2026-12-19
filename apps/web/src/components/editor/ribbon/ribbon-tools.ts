import type { ComponentType } from 'react';
import type { EditorView } from '@codemirror/view';
import {
  AlertCircle, ArrowRightLeft, Asterisk, Bold, Box, Captions, Code, Flame, Heading, Heading1, Heading2, Heading3,
  Heading4, Heading5, Highlighter, Image, Info, Italic, Lightbulb, Link, List, ListChecks, ListOrdered, ListTree,
  MessageSquare, PanelRight, Quote, Sigma, SquareCode, Subscript, Superscript, Table, TriangleAlert,
} from 'lucide-react';
import { DEFAULT_EDITOR_KEY_COMBOS } from '@asciidocollab/shared';
import { TABLE_SKELETON } from '@/lib/codemirror/asciidoc-completions';
import {
  insertCaption, insertLinePrefix, insertSnippet, insertSnippetAt, insertSourceBlock,
} from '@/lib/codemirror/asciidoc-insert-commands';
import { setHeadingLevel } from '@/lib/codemirror/asciidoc-heading-toggle';
import { toggleInlineFormatChange, type InlineFormat } from '@/lib/codemirror/asciidoc-inline-format';

/** The ribbon's tabs. Table shows only while the cursor is in a table; Settings sits apart from the writing tabs. */
export type RibbonTab = 'write' | 'insert' | 'table' | 'settings';

/** An icon component, as lucide exports them. */
export type RibbonIcon = ComponentType<{
  /** Sizing classes the ribbon passes in. */
  className?: string;
}>;

/** One entry of a menu tool: a heading level or an admonition. */
export interface RibbonMenuEntry {
  /** Stable key of the entry. */
  id: string;
  /** Today's name of the action, which is also its accessible name. */
  name: string;
  /** Icon shown before the name. */
  icon: RibbonIcon;
  /** The markup the entry writes, shown beside it. */
  markup: string;
  /** For heading entries: the number of `=` markers it writes, so the current level can be checked. */
  headingLevel?: number;
  /**
   * Applies the entry to the editor.
   *
   * @param view - Editor the entry acts on.
   */
  run: (view: EditorView) => void;
}

interface RibbonToolBase {
  /** Stable key of the tool. */
  id: string;
  /** Today's name of the action, which is also its accessible name. */
  name: string;
  /** Icon shown on the tool, alone when its name is hidden. */
  icon: RibbonIcon;
  /** The tabs the tool appears on. */
  tabs: readonly RibbonTab[];
  /** Tools of one group sit together, between separators. */
  group: string;
  /** Names drop lowest rank first, a whole rank at a time; a tool without one never shows its name. */
  nameRank?: number;
  /** Tools move into More tools lowest rank first. */
  keepRank: number;
}

/** A tool that acts at once. */
export interface RibbonCommandTool extends RibbonToolBase {
  /** Tells a command tool from a menu tool. */
  kind: 'command';
  /** The markup the tool writes, shown in its tooltip and in More tools. */
  markup: string;
  /** The key binding id whose current combination the tooltip shows. */
  shortcutAction?: string;
  /** For the six inline styles: the style, whose pressed state the ribbon shows. */
  format?: InlineFormat;
  /**
   * Applies the tool to the editor.
   *
   * @param view - Editor the tool acts on.
   */
  run: (view: EditorView) => void;
}

/** A tool that opens a menu of entries. */
export interface RibbonMenuTool extends RibbonToolBase {
  /** Tells a menu tool from a command tool. */
  kind: 'menu';
  /** The menu's entries, in order. */
  entries: readonly RibbonMenuEntry[];
}

/** A Write or Insert tool. */
export type RibbonTool = RibbonCommandTool | RibbonMenuTool;

function style(format: InlineFormat, name: string, icon: RibbonIcon, markup: string, keepRank: number, shortcutAction?: string): RibbonCommandTool {
  return {
    kind: 'command', id: format, name, icon, markup, keepRank, shortcutAction, format,
    tabs: ['write'], group: 'styles',
    run: (view) => view.dispatch(toggleInlineFormatChange(view.state, format)),
  };
}

function snippet(id: string, name: string, icon: RibbonIcon, text: string): Omit<RibbonCommandTool, 'tabs' | 'group' | 'keepRank'> {
  return { kind: 'command', id, name, icon, markup: text.split('\n')[0] ?? text, run: (view) => insertSnippet(view, text) };
}

function linePrefix(id: string, name: string, icon: RibbonIcon, prefix: string): Omit<RibbonCommandTool, 'tabs' | 'group' | 'keepRank'> {
  return { kind: 'command', id, name, icon, markup: prefix, run: (view) => insertLinePrefix(view, prefix) };
}

const HEADING_ICONS: readonly RibbonIcon[] = [Heading1, Heading2, Heading3, Heading4, Heading5];

const ADMONITIONS: ReadonlyArray<readonly [string, RibbonIcon]> = [
  ['NOTE', Info], ['TIP', Lightbulb], ['WARNING', TriangleAlert], ['IMPORTANT', AlertCircle], ['CAUTION', Flame],
];

/**
 * Every Write and Insert tool, once, in the order they appear: today's names, the markup each writes, the ranks that
 * decide what gives way when the row is narrow, and the command each runs.
 */
export const RIBBON_TOOLS: readonly RibbonTool[] = [
  {
    kind: 'menu', id: 'heading', name: 'Heading', icon: Heading, tabs: ['write'], group: 'heading', nameRank: 9, keepRank: 100,
    entries: HEADING_ICONS.map((icon, index) => {
      const level = index + 1;
      return {
        id: `heading-${level}`, name: `Heading ${level}`, icon, markup: `${'='.repeat(level)} `, headingLevel: level,
        run: (view: EditorView) => view.dispatch(setHeadingLevel(view.state, level)),
      };
    }),
  },
  style('bold', 'Bold', Bold, '*bold*', 99, 'editor:bold'),
  style('italic', 'Italic', Italic, '_italic_', 98, 'editor:italic'),
  style('monospace', 'Monospace', Code, '`code`', 90, 'editor:code'),
  style('highlight', 'Highlight', Highlighter, '#highlight#', 60),
  style('subscript', 'Subscript', Subscript, '~sub~', 30),
  style('superscript', 'Superscript', Superscript, '^sup^', 29),
  { ...linePrefix('ordered-list', 'Ordered List', ListOrdered, '. '), tabs: ['write'], group: 'lists', nameRank: 3, keepRank: 92 },
  { ...linePrefix('unordered-list', 'Unordered List', List, '* '), tabs: ['write'], group: 'lists', nameRank: 3, keepRank: 95 },
  { ...linePrefix('checklist', 'Checklist', ListChecks, '* [ ] '), tabs: ['write'], group: 'lists', nameRank: 3, keepRank: 70 },
  { ...linePrefix('description-list', 'Description List', ListTree, ':: '), tabs: ['write'], group: 'lists', nameRank: 3, keepRank: 35 },
  { ...snippet('link', 'Link', Link, 'link:https://[label]'), tabs: ['write', 'insert'], group: 'references', nameRank: 4, keepRank: 94 },
  {
    kind: 'command', id: 'table', name: 'Table', icon: Table, markup: '|===', tabs: ['insert'], group: 'objects', nameRank: 8, keepRank: 99,
    run: (view) => insertSnippetAt(view, TABLE_SKELETON, '|===\n|'.length),
  },
  { ...snippet('image', 'Image', Image, 'image::path[alt]'), tabs: ['insert'], group: 'objects', nameRank: 8, keepRank: 98 },
  {
    kind: 'command', id: 'caption', name: 'Caption', icon: Captions, markup: '.Block title', tabs: ['insert'], group: 'objects', nameRank: 3, keepRank: 60,
    run: insertCaption,
  },
  {
    kind: 'menu', id: 'admonition', name: 'Admonition', icon: Info, tabs: ['insert'], group: 'blocks', nameRank: 7, keepRank: 97,
    entries: ADMONITIONS.map(([label, icon]) => {
      const text = `[${label}]\n====\n\n====\n`;
      return { id: label.toLowerCase(), name: label, icon, markup: `[${label}]`, run: (view: EditorView) => insertSnippet(view, text) };
    }),
  },
  {
    kind: 'command', id: 'code-block', name: 'Code Block', icon: SquareCode, markup: '[source,language]', tabs: ['insert'], group: 'blocks', nameRank: 6, keepRank: 96,
    run: insertSourceBlock,
  },
  { ...snippet('example-block', 'Example Block', Box, '====\n\n====\n'), tabs: ['insert'], group: 'blocks', nameRank: 2, keepRank: 70 },
  { ...snippet('sidebar', 'Sidebar', PanelRight, '****\n\n****\n'), tabs: ['insert'], group: 'blocks', nameRank: 2, keepRank: 65 },
  { ...snippet('blockquote', 'Blockquote', Quote, '____\n\n____\n'), tabs: ['insert'], group: 'blocks', nameRank: 2, keepRank: 75 },
  { ...snippet('stem-block', 'STEM Block', Sigma, '[stem]\n++++\n\n++++\n'), tabs: ['insert'], group: 'blocks', nameRank: 2, keepRank: 50 },
  { ...snippet('comment-block', 'Comment Block', MessageSquare, '////\n\n////\n'), tabs: ['insert'], group: 'blocks', nameRank: 2, keepRank: 40 },
  { ...snippet('cross-reference', 'Cross-reference', ArrowRightLeft, '<<>>'), tabs: ['insert'], group: 'references', nameRank: 4, keepRank: 85 },
  { ...snippet('footnote', 'Footnote', Asterisk, 'footnote:[text]'), tabs: ['insert'], group: 'references', nameRank: 4, keepRank: 80 },
];

/** The groups of each tab, left to right. Link's group comes last on both of its tabs. */
const GROUP_ORDER: Partial<Record<RibbonTab, readonly string[]>> = {
  write: ['heading', 'styles', 'lists', 'references'],
  insert: ['objects', 'blocks', 'references'],
};

/**
 * The tools of one tab, grouped in order, a group being the tools that sit together between separators.
 *
 * @param tab - Tab whose tools are wanted.
 * @returns The groups, each a non-empty list of tools.
 */
export function toolGroups(tab: RibbonTab): RibbonTool[][] {
  return (GROUP_ORDER[tab] ?? [])
    .map((group) => RIBBON_TOOLS.filter((tool) => tool.group === group && tool.tabs.includes(tab)))
    .filter((tools) => tools.length > 0);
}

/**
 * The key combination a binding id runs, as the user has it, written for people ("Ctrl+B").
 *
 * @param action - Binding id, such as `editor:bold`.
 * @param bindings - The user's own combinations by binding id; missing ids use the defaults.
 * @returns The combination, or `undefined` when the action has none.
 */
export function shortcutLabel(action: string | undefined, bindings: ReadonlyMap<string, string>): string | undefined {
  if (action === undefined) return undefined;
  const combo = bindings.get(action) ?? DEFAULT_EDITOR_KEY_COMBOS[action];
  return combo?.replace(/\bMod\b/, 'Ctrl');
}

/**
 * The tooltip of a tool: its name, its shortcut when it has one, and the markup it writes, as plain text.
 *
 * @param parts - Name, then the optional shortcut and markup.
 * @returns The parts present, joined by a middle dot.
 */
export function tooltipText(...parts: ReadonlyArray<string | undefined>): string {
  return parts.filter((part) => part !== undefined && part !== '').join(' · ');
}
