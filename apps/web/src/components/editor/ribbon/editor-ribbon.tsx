'use client';
import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { EditorView } from '@codemirror/view';
import {
  ALargeSmall, ListTree, Map as MapIcon, Palette, PenLine, Replace, Settings, SquarePlus, Table as TableIcon, UserRoundSearch, WrapText,
} from 'lucide-react';
import { Button, IconButton } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { Toolbar } from '@/components/ui/toolbar';
import { FontSizeStepper, THEME_OPTIONS, fontSizeSteps } from '@/components/editor/editor-settings-panel';
import { useWidthOf } from '@/hooks/use-element-width';
import { useKeyBindings } from '@/hooks/use-key-bindings';
import { useRibbonEditorState } from '@/hooks/use-ribbon-editor-state';
import type { EditorThemeValue } from '@/hooks/use-editor-preferences';
import type { ToolbarRowsValue } from '@asciidocollab/primitives';
import { symbolAtCursor, type CursorSymbol } from '@/lib/codemirror/asciidoc-symbol-at-cursor';
import { fitRibbon, lineCut, type FitItem, type FitState } from './fit-ribbon';
import { RibbonMoreMenu, type MoreEntry } from './ribbon-more-menu';
import {
  shortcutLabel, toolGroups, tooltipText, type RibbonCommandTool, type RibbonMenuTool, type RibbonTab, type RibbonTool,
} from './ribbon-tools';
import { tableTools } from './table-tools';

/** The editor settings the Settings tab shows and changes. */
export interface RibbonSettingsProperties {
  /** Editor font size in px. */
  fontSize: number;
  /** The editor colour theme. */
  theme: EditorThemeValue;
  /** Whether long lines wrap. */
  softWrap: boolean;
  /** Whether the text preview (minimap) is shown. */
  minimapEnabled: boolean;
  /** Whether the inline blame gutter is shown. */
  blameEnabled?: boolean;
  /** Lines of tools: 2 by default. */
  toolbarRows?: ToolbarRowsValue;
  /**
   * Sets the font size.
   *
   * @param size - Size in px.
   */
  setFontSize: (size: number) => void;
  /**
   * Sets the colour theme.
   *
   * @param theme - The theme chosen.
   */
  setTheme: (theme: EditorThemeValue) => void;
  /**
   * Turns soft wrap on or off.
   *
   * @param enabled - Whether long lines wrap.
   */
  setSoftWrap: (enabled: boolean) => void;
  /**
   * Shows or hides the text preview.
   *
   * @param enabled - Whether it is shown.
   */
  setMinimapEnabled: (enabled: boolean) => void;
  /**
   * Shows or hides the blame gutter; omitted where blame is unavailable, which hides the toggle.
   *
   * @param enabled - Whether it is shown.
   */
  setBlameEnabled?: (enabled: boolean) => void;
  /**
   * Chooses one or two lines of tools; omitted where the choice cannot be saved, which hides it.
   *
   * @param rows - Lines of tools.
   */
  setToolbarRows?: (rows: ToolbarRowsValue) => void;
}

/** Settings of the editor ribbon. */
export interface EditorRibbonProperties extends RibbonSettingsProperties {
  /** The live editor, or `null` while it loads (tools then say so). */
  view: EditorView | null;
  /** Whether the user may edit the file; without it only Go to Symbol, Refactor and the settings show. */
  canEdit: boolean;
  /** Opens the Go to Symbol palette; omitted hides the button. */
  onGoToSymbol?: () => void;
  /**
   * Opens the refactor dialog; omitted hides the button.
   *
   * @param initial - The symbol under the cursor, or `null` when it is not on one.
   */
  onRefactor?: (initial: CursorSymbol | null) => void;
}

/** One control of a row, as fitting and rendering see it. */
interface RowItem {
  id: string;
  nameRank?: number;
  keepRank?: number;
  render: (named: boolean) => ReactNode;
  more: readonly MoreEntry[];
}

const LOADING = 'The editor is still loading';
const GAP = 2;
const GROUP_GAP = 9;
const MORE_WIDTH = 32;
// The row's horizontal padding, and a margin for sub-pixel rounding between the measured pieces and the real row.
const ROW_PADDING = 16 + 4;

const TAB_NAMES: Readonly<Record<RibbonTab, string>> = { write: 'Write', insert: 'Insert', table: 'Table', settings: 'Settings' };
/** Which tab names drop first when the tab row is short of room: lowest first. */
const TAB_NAME_RANKS: Readonly<Record<RibbonTab, number>> = { settings: 1, table: 2, write: 3, insert: 3 };
const TAB_ICONS = { write: PenLine, insert: SquarePlus, table: TableIcon, settings: Settings } as const;

/** Draws a tab's icon. */
function TabIcon({ tab }: { tab: RibbonTab }) {
  const Icon = TAB_ICONS[tab];
  return <Icon />;
}

/**
 * Go to Symbol and Refactor, the actions every tab row keeps. The tab row draws them; the measuring row draws them
 * without handlers, so the room reserved for them is their real width and only those offered are counted.
 */
function SymbolActions({ onGoToSymbol, onRefactor }: { onGoToSymbol?: () => void; onRefactor?: () => void }) {
  return (
    <>
      {onGoToSymbol && (
        <IconButton size="toolbar" label="Go to Symbol" icon={<ListTree />} tooltip={tooltipText('Go to Symbol', 'Ctrl+Shift+O')} onClick={onGoToSymbol} />
      )}
      {onRefactor && (
        <IconButton size="toolbar" label="Refactor" icon={<Replace />} tooltip={tooltipText('Refactor', 'Ctrl+Shift+R')} onClick={onRefactor} />
      )}
    </>
  );
}

const ROW_OPTIONS: ReadonlyArray<SegmentedOption<'1' | '2'>> = [
  { value: '1', label: '1 row' },
  { value: '2', label: '2 rows' },
];

/** The measured width of every control of a row, with and without its name, by id. */
type Widths = ReadonlyMap<string, { named: number; bare: number }>;

/**
 * Renders a row's controls once with and once without their names, outside the toolbar, inert and hidden from
 * assistive technology, and reports their widths. The wrapper has no size and clips, so it adds nothing to the
 * editor pane's scrollable width.
 */
function MeasuringRow({ items, onMeasure }: { items: readonly RowItem[]; onMeasure: (widths: Widths) => void }) {
  const reference = useRef<HTMLDivElement | null>(null);
  const measureLatest = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const element = reference.current;
    if (element === null) return;
    const measure = () => {
      const widths = new Map<string, { named: number; bare: number }>();
      for (const item of items) {
        const width = (mode: string) =>
          element.querySelector<HTMLElement>(`[data-measure="${item.id}"][data-mode="${mode}"]`)?.getBoundingClientRect().width ?? 0;
        widths.set(item.id, { named: width('named'), bare: width('bare') });
      }
      onMeasure(widths);
    };
    measureLatest.current = measure;
    measure();
  });
  // A control can widen with no render at all, when the web font arrives after the first measurement.
  useLayoutEffect(() => {
    const element = reference.current;
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measureLatest.current());
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  });
  return (
    <div className="pointer-events-none absolute left-0 top-0 h-0 w-0 overflow-hidden" aria-hidden="true">
      <div ref={reference} inert className="flex w-max flex-col items-start">
        {items.map((item) => (
          <Fragment key={item.id}>
            <div data-measure={item.id} data-mode="named" className="inline-flex w-max">
              {item.render(true)}
            </div>
            <div data-measure={item.id} data-mode="bare" className="inline-flex w-max">
              {item.render(false)}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function sameWidths(a: Widths, b: Widths): boolean {
  if (a.size !== b.size) return false;
  for (const [id, width] of a) {
    const other = b.get(id);
    if (other?.named !== width.named || other.bare !== width.bare) return false;
  }
  return true;
}

/** A row's measured widths, kept only while they change. */
function useWidths(): [Widths, (widths: Widths) => void] {
  const [widths, setWidths] = useState<Widths>(new Map());
  const update = useCallback((next: Widths) => setWidths((previous) => (sameWidths(previous, next) ? previous : next)), []);
  return [widths, update];
}

/** A menu tool's button and menu, closing when `closeSignal` changes and handing focus back to the editor after use. */
function ToolMenu({
  tool, named, view, headingLevel, closeSignal, run,
}: {
  tool: RibbonMenuTool;
  named: boolean;
  view: EditorView | null;
  headingLevel: number;
  closeSignal: unknown;
  run: (action: (view: EditorView) => void) => void;
}) {
  const [open, setOpen] = useState(false);
  const ran = useRef(false);
  useEffect(() => setOpen(false), [closeSignal]);
  const Icon = tool.icon;
  const trigger = named ? (
    <Button size="toolbar" variant="ghost" opens="menu" icon={<Icon />} aria-expanded={open} disabledReason={view === null && LOADING}>
      {tool.name}
    </Button>
  ) : (
    <IconButton size="toolbar" label={tool.name} opens="menu" icon={<Icon />} aria-expanded={open} disabledReason={view === null && LOADING} />
  );
  const isHeading = tool.entries.some((entry) => entry.headingLevel !== undefined);
  const select = (action: (view: EditorView) => void) => {
    ran.current = true;
    run(action);
  };
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        onCloseAutoFocus={(event) => {
          if (!ran.current) return;
          ran.current = false;
          event.preventDefault();
          view?.focus();
        }}
      >
        {isHeading ? (
          <DropdownMenuRadioGroup value={String(headingLevel)}>
            {tool.entries.map((entry) => (
              <DropdownMenuRadioItem key={entry.id} value={String(entry.headingLevel)} hint={entry.markup} onSelect={() => select(entry.run)}>
                {entry.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        ) : (
          tool.entries.map((entry) => (
            <DropdownMenuItem key={entry.id} hint={entry.markup} onSelect={() => select(entry.run)}>
              {entry.name}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A labelled toggle button for an on/off setting. */
function SettingToggle({ name, icon, on, named, onChange }: { name: string; icon: ReactNode; on: boolean; named: boolean; onChange: (on: boolean) => void }) {
  return named ? (
    <Button size="toolbar" variant="ghost" icon={<>{icon}</>} pressed={on} onClick={() => onChange(!on)}>
      {name}
    </Button>
  ) : (
    <IconButton size="toolbar" label={name} icon={<>{icon}</>} pressed={on} onClick={() => onChange(!on)} />
  );
}

/**
 * Lays out a fitted row: groups between separators, each in one line or split into two lines, then More tools when
 * anything moved there.
 */
function FittedRow({
  label, groups, states, widths, rows, closeSignal, onRan,
}: {
  label: string;
  groups: readonly (readonly RowItem[])[];
  states: ReadonlyMap<string, FitState>;
  widths: Widths;
  rows: ToolbarRowsValue;
  closeSignal: unknown;
  onRan: () => void;
}) {
  const shown = groups.map((group) => group.filter((item) => states.get(item.id) !== 'more')).filter((group) => group.length > 0);
  const moved = groups
    .map((group) => group.filter((item) => states.get(item.id) === 'more').flatMap((item) => item.more))
    .filter((entries) => entries.length > 0);
  const lines = (group: readonly RowItem[]): RowItem[][] => {
    if (rows === 1 || group.length < 2) return [[...group]];
    const cut = lineCut(group.map((item) => {
      const width = widths.get(item.id);
      return (states.get(item.id) === 'named' ? width?.named : width?.bare) ?? 0;
    }), GAP);
    return [group.slice(0, cut), group.slice(cut)];
  };
  return (
    <Toolbar label={label} className="h-full min-w-0 gap-0 overflow-hidden">
      {shown.map((group, index) => (
        <Fragment key={group[0]?.id}>
          {index > 0 && <div aria-hidden="true" className="mx-1 w-px self-stretch bg-border" />}
          <div className="flex shrink-0 flex-col justify-center gap-1">
            {lines(group).map((line) => (
              <div key={line[0]?.id} className="flex items-center gap-0.5">
                {line.map((item) => (
                  <Fragment key={item.id}>{item.render(states.get(item.id) === 'named')}</Fragment>
                ))}
              </div>
            ))}
          </div>
        </Fragment>
      ))}
      {moved.length > 0 && (
        <>
          <div aria-hidden="true" className="mx-1 w-px self-stretch bg-border" />
          <RibbonMoreMenu groups={moved} closeSignal={closeSignal} onRan={onRan} />
        </>
      )}
    </Toolbar>
  );
}

/** Fits `groups` into `available` px with the measured widths. */
function fit(groups: readonly (readonly RowItem[])[], widths: Widths, available: number | null, rows: ToolbarRowsValue) {
  const fitGroups: FitItem[][] = groups.map((group) =>
    group.map((item) => ({
      id: item.id, nameRank: item.nameRank, keepRank: item.keepRank,
      named: widths.get(item.id)?.named ?? 0, bare: widths.get(item.id)?.bare ?? 0,
    })),
  );
  return fitRibbon(fitGroups, {
    available: available === null ? Number.POSITIVE_INFINITY : available - ROW_PADDING,
    rows, gap: GAP, groupGap: GROUP_GAP, moreWidth: MORE_WIDTH,
  });
}

/**
 * The AsciiDoc editor's toolbar: a tab row (Write, Insert, Settings, then Table while in a table, with Go to Symbol and
 * Refactor always there) over a tools row of fixed height that fits any width by dropping names, then moving tools into
 * More tools. Read-only users get Go to Symbol, Refactor and an Editor settings gear.
 *
 * Memoised: the layout around it renders on every keystroke, and its callbacks keep their identity.
 */
export const EditorRibbon = memo(function EditorRibbon(properties: EditorRibbonProperties) {
  const {
    view, canEdit, onGoToSymbol, onRefactor, fontSize, theme, softWrap, minimapEnabled, blameEnabled = false,
    toolbarRows = 2, setFontSize, setTheme, setSoftWrap, setMinimapEnabled, setBlameEnabled, setToolbarRows,
  } = properties;
  const baseId = useId();
  const bindings = useKeyBindings('editor');
  const editorState = useRibbonEditorState(view);
  const [tab, setTab] = useState<RibbonTab>('write');
  const [previousTab, setPreviousTab] = useState<RibbonTab>('write');
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Elements, not ref objects: the tools row moves between the tab panel and a viewer's settings region, and a
  // viewer's exists only while open, so the width has to follow whichever element is there.
  const [rowElement, setRowElement] = useState<HTMLDivElement | null>(null);
  const [tabRowElement, setTabRowElement] = useState<HTMLDivElement | null>(null);
  const available = useWidthOf(rowElement);
  const tabRowAvailable = useWidthOf(tabRowElement);
  const [widths, setWidths] = useWidths();
  const [tabWidths, setTabWidths] = useWidths();

  const tableShown = canEdit && view !== null && editorState.tableContext !== null;
  useEffect(() => {
    if (!tableShown && tab === 'table') setTab(previousTab);
  }, [tableShown, tab, previousTab]);
  const shownTab: RibbonTab = !tableShown && tab === 'table' ? previousTab : tab;

  const chooseTab = (next: RibbonTab) => {
    if (next !== 'table') setPreviousTab(next);
    setTab(next);
  };

  const run = useCallback((action: (view: EditorView) => void) => {
    if (view === null) return;
    action(view);
    view.focus();
  }, [view]);
  const focusEditor = useCallback(() => view?.focus(), [view]);

  const commandItem = (tool: RibbonCommandTool): RowItem => {
    const Icon = tool.icon;
    const tooltip = tooltipText(tool.name, shortcutLabel(tool.shortcutAction, bindings), tool.markup);
    const pressed = tool.format === undefined ? undefined : editorState.activeFormats.includes(tool.format);
    const reason = view === null && LOADING;
    return {
      id: tool.id, nameRank: tool.nameRank, keepRank: tool.keepRank,
      render: (named) => (named ? (
        <Button size="toolbar" variant="ghost" icon={<Icon />} tooltip={tooltip} pressed={pressed} disabledReason={reason} onClick={() => run(tool.run)}>
          {tool.name}
        </Button>
      ) : (
        <IconButton size="toolbar" label={tool.name} icon={<Icon />} tooltip={tooltip} pressed={pressed} disabledReason={reason} onClick={() => run(tool.run)} />
      )),
      more: [{ kind: 'action', id: tool.id, name: tool.name, hint: tool.markup, reason: reason || null, checked: pressed, onSelect: () => run(tool.run) }],
    };
  };

  const menuItem = (tool: RibbonMenuTool): RowItem => ({
    id: tool.id, nameRank: tool.nameRank, keepRank: tool.keepRank,
    render: (named) => (
      <ToolMenu tool={tool} named={named} view={view} headingLevel={editorState.headingLevel} closeSignal={available} run={run} />
    ),
    more: [
      { kind: 'label', id: `${tool.id}-label`, name: tool.name },
      ...tool.entries.map((entry): MoreEntry => ({
        kind: 'action', id: entry.id, name: entry.name, hint: entry.markup, reason: view === null ? LOADING : null,
        checked: entry.headingLevel === undefined ? undefined : entry.headingLevel === editorState.headingLevel,
        onSelect: () => run(entry.run),
      })),
    ],
  });

  const toolItem = (tool: RibbonTool): RowItem => (tool.kind === 'menu' ? menuItem(tool) : commandItem(tool));

  const tableGroups = (): RowItem[][] => {
    const { tableContext: context, tableText } = editorState;
    if (view === null || context === null || tableText === null) return [];
    const tools = tableTools(context, tableText);
    const groups = new Map<string, RowItem[]>();
    for (const tool of tools) {
      const Icon = tool.icon;
      const item: RowItem = {
        id: tool.id, nameRank: tool.nameRank, keepRank: tool.keepRank,
        render: (named) => (named ? (
          <Button size="toolbar" variant="ghost" icon={<Icon />} disabledReason={tool.reason} onClick={() => run(tool.run)}>
            {tool.name}
          </Button>
        ) : (
          <IconButton size="toolbar" label={tool.name} icon={<Icon />} disabledReason={tool.reason} onClick={() => run(tool.run)} />
        )),
        more: [{ kind: 'action', id: tool.id, name: tool.name, reason: tool.reason, onSelect: () => run(tool.run) }],
      };
      groups.set(tool.group, [...(groups.get(tool.group) ?? []), item]);
    }
    return [...groups.values()];
  };

  const settingsGroups = (): RowItem[][] => {
    const { smaller, larger } = fontSizeSteps(fontSize);
    const fontSizeItem: RowItem = {
      id: 'font-size', nameRank: 5, keepRank: 1000,
      render: (named) => (
        <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          {named && <ALargeSmall className="h-4 w-4" aria-hidden="true" />}
          <FontSizeStepper fontSize={fontSize} setFontSize={setFontSize} size="toolbar" />
        </span>
      ),
      more: [
        { kind: 'action', id: 'font-smaller', name: 'Decrease font size', hint: String(fontSize), reason: smaller.reason, onSelect: () => setFontSize(smaller.size) },
        { kind: 'action', id: 'font-larger', name: 'Increase font size', hint: String(fontSize), reason: larger.reason, onSelect: () => setFontSize(larger.size) },
      ],
    };
    const themeItem: RowItem = {
      id: 'theme', nameRank: 5, keepRank: 99,
      render: (named) => (
        <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          {named && <Palette className="h-4 w-4" aria-hidden="true" />}
          <Select aria-label="Theme" size="toolbar" layout="hug" options={THEME_OPTIONS} value={theme} onChange={setTheme} />
        </span>
      ),
      more: [{ kind: 'choice', id: 'theme', name: 'Theme', value: theme, options: THEME_OPTIONS, onValueChange: (value) => {
        const chosen = THEME_OPTIONS.find((option) => option.value === value);
        if (chosen !== undefined) setTheme(chosen.value);
      } }],
    };
    const toggle = (id: string, name: string, icon: ReactNode, on: boolean, onChange: (on: boolean) => void, nameRank: number, keepRank: number): RowItem => ({
      id, nameRank, keepRank,
      render: (named) => <SettingToggle name={name} icon={icon} on={on} named={named} onChange={onChange} />,
      more: [{ kind: 'toggle', id, name, checked: on, onCheckedChange: onChange }],
    });
    const toggles = [
      toggle('soft-wrap', 'Soft Wrap', <WrapText />, softWrap, setSoftWrap, 4, 98),
      toggle('text-preview', 'Text preview', <MapIcon />, minimapEnabled, setMinimapEnabled, 3, 97),
      ...(setBlameEnabled === undefined ? [] : [toggle('blame', 'Blame', <UserRoundSearch />, blameEnabled, setBlameEnabled, 3, 96)]),
    ];
    const rowsValue = toolbarRows === 1 ? '1' : '2';
    // A viewer's row is always one line, so the row choice would change nothing they see.
    const rowsItem: RowItem[] = setToolbarRows === undefined || !canEdit ? [] : [{
      id: 'toolbar-rows', keepRank: 95,
      render: () => (
        <SegmentedControl
          label="Toolbar rows" kind="radio" size="toolbar" options={ROW_OPTIONS} value={rowsValue}
          onChange={(value) => setToolbarRows(value === '1' ? 1 : 2)}
        />
      ),
      more: [{ kind: 'choice', id: 'toolbar-rows', name: 'Toolbar rows', value: rowsValue, options: ROW_OPTIONS, onValueChange: (value) => setToolbarRows(value === '1' ? 1 : 2) }],
    }];
    return [[fontSizeItem, themeItem], toggles, rowsItem].filter((group) => group.length > 0);
  };

  const rowTab: RibbonTab = canEdit ? shownTab : 'settings';
  const groupsOf: Record<RibbonTab, () => RowItem[][]> = {
    write: () => toolGroups('write').map((group) => group.map(toolItem)),
    insert: () => toolGroups('insert').map((group) => group.map(toolItem)),
    table: tableGroups,
    settings: settingsGroups,
  };
  const groups = groupsOf[rowTab]();
  // A viewer's settings row is always one line, whatever their layout preference.
  const rows: ToolbarRowsValue = canEdit ? toolbarRows : 1;
  const states = fit(groups, widths, available, rows);
  const rowLabel = `${TAB_NAMES[rowTab]} tools`;

  const refactorAtCursor = () => onRefactor?.(view ? symbolAtCursor(view) : null);

  // One group of tabs, Table last so the others stay put when it comes and goes. The tab row fits by the same rule
  // as the tools: Settings loses its name first, then Table, then Write and Insert.
  const tabIds: RibbonTab[] = canEdit ? ['write', 'insert', 'settings', ...(tableShown ? ['table' as const] : [])] : [];
  const tabItem = (id: RibbonTab, nameRank: number): RowItem => ({
    id: `tab-${id}`, nameRank,
    render: (named) => (
      <SegmentedControl
        kind="tabs" size="toolbar"
        options={[{ value: id, label: TAB_NAMES[id], icon: <TabIcon tab={id} />, iconOnly: !named }]}
        value={id} onChange={() => {}}
      />
    ),
    more: [],
  });
  const tabRowGroups: RowItem[][] = [
    tabIds.map((id) => tabItem(id, TAB_NAME_RANKS[id])),
    [{
      id: 'fixed', more: [],
      render: () => <span className="inline-flex gap-1"><SymbolActions onGoToSymbol={onGoToSymbol} onRefactor={onRefactor && refactorAtCursor} /></span>,
    }],
  ];
  const tabStates = fit(tabRowGroups, tabWidths, tabRowAvailable, 1);
  const tabNamed = (id: RibbonTab) => tabStates.get(`tab-${id}`) !== 'bare';
  const tabOption = (id: RibbonTab): SegmentedOption<RibbonTab> => {
    return { value: id, label: TAB_NAMES[id], icon: <TabIcon tab={id} />, iconOnly: !tabNamed(id), id: `${baseId}-tab-${id}`, controls: `${baseId}-panel` };
  };

  const regionId = `${baseId}-settings`;
  const showRow = canEdit || settingsOpen;
  const rowHeight = toolbarRows === 1 ? 'h-10' : 'h-[76px]';

  const row = (
    <div ref={setRowElement} className={`${canEdit ? rowHeight : ''} flex min-w-0 items-stretch px-2 py-1`}>
      <FittedRow label={rowLabel} groups={groups} states={states} widths={widths} rows={rows} closeSignal={available} onRan={focusEditor} />
    </div>
  );

  return (
    <>
      <div role="region" aria-label="Editor toolbar" className="relative flex flex-col border-b bg-background">
        <div ref={setTabRowElement} className="flex h-9 min-w-0 items-center px-2">
          <Toolbar label="Toolbar tabs" className="min-w-0 flex-1 gap-1">
            {canEdit && (
              <SegmentedControl label="Editor tabs" kind="tabs" size="toolbar" options={tabIds.map(tabOption)} value={shownTab} onChange={chooseTab} />
            )}
            <span className="flex-1" />
            <SymbolActions onGoToSymbol={onGoToSymbol} onRefactor={onRefactor && refactorAtCursor} />
            {!canEdit && (
              <IconButton
                size="toolbar" label="Editor settings" icon={<Settings />} aria-expanded={settingsOpen}
                // Points only at a region that exists: the settings row is mounted while it is open.
                aria-controls={settingsOpen ? regionId : undefined}
                onClick={() => setSettingsOpen((open) => !open)}
              />
            )}
          </Toolbar>
        </div>
        {canEdit && (
          <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${shownTab}`} className="border-t">
            {row}
          </div>
        )}
      </div>
      {!canEdit && showRow && (
        <div role="region" id={regionId} aria-label="Editor settings" className="border-b bg-background">
          {row}
        </div>
      )}
      <MeasuringRow items={groups.flat()} onMeasure={setWidths} />
      <MeasuringRow items={tabRowGroups.flat()} onMeasure={setTabWidths} />
    </>
  );
});
