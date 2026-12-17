'use client';

/**
 * The one list of project paths every git dialog shows — the commit dialog's pending changes, its
 * ignored listing, the discard confirmation, a commit's changed files (and the conflict resolver's
 * files): a flat list or a folder tree, each row carrying the project tree's file-type icon and a
 * status badge, optionally a checkbox (with tri-state folder checkboxes) or a current row.
 *
 * Built to scale: rows are windowed (only the ones near the viewport are mounted), the tree is built
 * once per entry set in linear time, the list never grows past a fixed height (or the pane it fills),
 * and a whole folder listed as one entry (`node_modules/`) stays one row. The list is one tab stop:
 * arrow keys move through the rows, Left/Right collapse and expand folders, Space toggles a row's
 * checkbox and Enter opens it — so thousands of rows are never thousands of tab stops.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FolderTree, List, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utilities';
import { FolderChevron, NodeIcon } from '@/components/file-tree/node-glyph';
import { useWindowedRows } from '@/hooks/use-windowed-rows';
import {
  buildChangeTree,
  FILE_STATUS_STYLES,
  pathsUnder,
  selectedCountsByFolder,
  selectionFromCount,
  visibleRows,
  type ChangeFolderNode,
  type ChangeTreeRow,
  type FileListEntry,
  type FileStatusKind,
} from './pending-changes-model';

/** Every row's height, in px — fixed, so the list can be windowed without measuring layout. */
export const FILE_ROW_HEIGHT = 26;
/** The tallest a list grows before it scrolls, in px, unless the caller asks otherwise. */
export const FILE_LIST_MAX_HEIGHT = 288;
/** Indentation per tree level, in px — the project tree's own step. */
const INDENT_STEP = 12;

/**
 * Where the pending-changes layout (flat/tree) is remembered, per browser: the commit and discard
 * dialogs list the same paths, so they share one choice. The value predates this module and is
 * kept so a stored choice survives.
 */
export const CHANGES_VIEW_STORAGE_KEY = 'asciidocollab.commitDialog.changesView';

/** Where the conflict resolver's file layout (flat/tree) is remembered, per browser. */
export const CONFLICTS_VIEW_STORAGE_KEY = 'asciidocollab.conflicts.filesView';

/** How a list lays its paths out: one flat list, or nested under their folders. */
export type FileListView = 'list' | 'tree';

/** A status's letter badge: coloured, and carrying the status's name for assistive tech and as a tooltip. */
export function FileStatusBadge({ kind }: { kind: FileStatusKind }) {
  const style = FILE_STATUS_STYLES[kind];
  return (
    <span title={style.label} className={cn('w-4 shrink-0 text-center font-mono text-xs font-semibold', style.className)}>
      <span aria-hidden="true">{style.letter}</span>
      <span className="sr-only">{style.label}</span>
    </span>
  );
}

/** A checkbox that can also show the mixed state, for a folder whose entries are partly selected. */
function TriStateCheckbox({
  state,
  label,
  disabled,
  onChange,
}: {
  state: 'all' | 'some' | 'none';
  label: string;
  disabled: boolean;
  onChange: () => void;
}) {
  const reference = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (reference.current) reference.current.indeterminate = state === 'some';
  }, [state]);
  return (
    <input
      ref={reference}
      type="checkbox"
      tabIndex={-1}
      aria-label={label}
      checked={state === 'all'}
      disabled={disabled}
      onChange={onChange}
      onClick={(event) => event.stopPropagation()}
      className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
    />
  );
}

/** Splits a path (a whole-folder entry keeps its `/` off the name) into its name and the folder it sits in. */
function splitPath(path: string): { name: string; directory: string } {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const slash = trimmed.lastIndexOf('/');
  return slash === -1 ? { name: trimmed, directory: '' } : { name: trimmed.slice(slash + 1), directory: trimmed.slice(0, slash) };
}

/** The checkboxes a list shows, and what toggling them does. */
export interface FileListSelection {
  /** The paths currently checked. */
  selected: ReadonlySet<string>;
  /**
   * Called with the whole new selection whenever a row or folder checkbox is toggled.
   *
   * @param next - The selection after the toggle.
   */
  onChange: (next: Set<string>) => void;
  /** Locks every checkbox, e.g. while the action they feed is in flight. */
  disabled?: boolean;
}

/** Props for {@link FileList}. */
export interface FileListProperties<Entry extends FileListEntry> {
  /** The paths to list, one entry per path. A path ending in `/` is a whole folder shown as one row. */
  entries: readonly Entry[];
  /** Flat list or folder tree. */
  view: FileListView;
  /** The list's accessible name. */
  label: string;
  /** Shows a checkbox per row (and a tri-state one per folder) when given. */
  selection?: FileListSelection;
  /** The row to mark as current, e.g. the file whose diff is on screen; kept scrolled into view. */
  activePath?: string | null;
  /**
   * Called when a row is opened by click or Enter. Without it, clicking a row toggles its checkbox.
   *
   * @param entry - The entry on the opened row.
   */
  onActivate?: (entry: Entry) => void;
  /** The tallest the list grows before it scrolls, in px. Defaults to {@link FILE_LIST_MAX_HEIGHT}. */
  maxHeight?: number;
  /** Fill the parent's height instead (a side pane), measured as it resizes. */
  fillHeight?: boolean;
  /** `data-testid` of the scroll container. */
  testId?: string;
}

/** The row id `aria-activedescendant` points at. */
function rowId(listId: string, index: number): string {
  return `${listId}-row-${index}`;
}

/** Tracks an element's height as it resizes, for a list that fills its pane. */
function useMeasuredHeight(enabled: boolean): [React.RefCallback<HTMLDivElement>, number | null] {
  const [height, setHeight] = useState<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const reference = useCallback(
    (element: HTMLDivElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      if (!enabled || element === null) return;
      const measured = element.clientHeight;
      if (measured > 0) setHeight(measured);
      if (typeof ResizeObserver === 'undefined') return;
      observer.current = new ResizeObserver((records) => {
        const next = records[0]?.contentRect.height ?? 0;
        if (next > 0) setHeight(next);
      });
      observer.current.observe(element);
    },
    [enabled],
  );
  return [reference, height];
}

/**
 * A flat list or folder tree of project paths with file-type icons and status badges — windowed,
 * height-bounded, and keyboard-navigable as a single tab stop. See the module docs for the scope.
 *
 * @param props - The entries, the layout, and the optional selection / current-row behaviour.
 * @returns The scrollable tree of rows, wrapped in a measured box when it fills its pane.
 */
export function FileList<Entry extends FileListEntry>({
  entries,
  view,
  label,
  selection,
  activePath = null,
  onActivate,
  maxHeight = FILE_LIST_MAX_HEIGHT,
  fillHeight = false,
  testId,
}: FileListProperties<Entry>) {
  const listId = useId();
  const tree = useMemo(() => buildChangeTree(entries), [entries]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  // A newly current file inside a collapsed folder opens the folders around it, so it can be seen.
  // Adjusted while rendering, once per change of the current file: collapsing its folder afterwards sticks.
  const [revealedFor, setRevealedFor] = useState(activePath);
  if (activePath !== revealedFor) {
    setRevealedFor(activePath);
    if (activePath !== null) setCollapsed((current) => withoutAncestorsOf(current, activePath));
  }
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const [measure, measuredHeight] = useMeasuredHeight(fillHeight);

  const rows = useMemo<readonly ChangeTreeRow<Entry>[]>(() => {
    if (view === 'tree') return visibleRows(tree, collapsed);
    return entries.map((entry) => ({
      node: { type: 'file', name: splitPath(entry.path).name, path: entry.path, directory: entry.path.endsWith('/'), entry },
      depth: 0,
    }));
  }, [view, tree, collapsed, entries]);

  const selected = selection?.selected;
  const folderCounts = useMemo(
    () => (view === 'tree' && selected !== undefined ? selectedCountsByFolder(tree, selected) : new Map<string, number>()),
    [view, tree, selected],
  );

  const contentHeight = Math.max(rows.length, 1) * FILE_ROW_HEIGHT;
  const viewportHeight = fillHeight ? (measuredHeight ?? maxHeight) : Math.min(maxHeight, contentHeight);
  const { start, end, offsetTop, totalHeight, onScroll, scrollTop, setScrollTop } = useWindowedRows({
    count: rows.length,
    rowHeight: FILE_ROW_HEIGHT,
    viewportHeight,
  });

  /** Scrolls the container just enough to bring row `index` fully into view. */
  const reveal = useCallback(
    (index: number) => {
      const top = index * FILE_ROW_HEIGHT;
      let next = scrollTop;
      if (top < scrollTop) next = top;
      else if (top + FILE_ROW_HEIGHT > scrollTop + viewportHeight) next = top + FILE_ROW_HEIGHT - viewportHeight;
      if (next === scrollTop) return;
      if (scroller.current) scroller.current.scrollTop = next;
      setScrollTop(next);
    },
    [scrollTop, viewportHeight, setScrollTop],
  );

  // Keep the current row in view whenever it changes — a blame entry can open a commit on its 300th file.
  const activeIndex = activePath === null ? -1 : rows.findIndex((row) => row.node.path === activePath);
  const revealedActive = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (activeIndex === -1 || revealedActive.current === activePath) return;
    revealedActive.current = activePath;
    reveal(activeIndex);
  }, [activeIndex, activePath, reveal]);

  const toggleCollapsed = (path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleEntry = (path: string) => {
    if (!selection || selection.disabled) return;
    const next = new Set(selection.selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    selection.onChange(next);
  };

  const toggleFolder = (folder: ChangeFolderNode<Entry>) => {
    if (!selection || selection.disabled) return;
    const next = new Set(selection.selected);
    const everySelected = (folderCounts.get(folder.path) ?? 0) >= folder.fileCount;
    for (const path of pathsUnder(folder)) {
      if (everySelected) next.delete(path);
      else next.add(path);
    }
    selection.onChange(next);
  };

  /** What clicking or pressing Enter on a row does: open it, or else toggle its checkbox. */
  const openRow = (row: ChangeTreeRow<Entry>) => {
    const { node } = row;
    if (node.type === 'folder') {
      toggleCollapsed(node.path);
      return;
    }
    if (onActivate) onActivate(node.entry);
    else toggleEntry(node.path);
  };

  const moveFocus = (index: number) => {
    if (rows.length === 0) return;
    const clamped = Math.min(rows.length - 1, Math.max(0, index));
    setFocusIndex(clamped);
    reveal(clamped);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (rows.length === 0) return;
    const current = focusIndex ?? (activeIndex === -1 ? 0 : activeIndex);
    const row = rows[Math.min(current, rows.length - 1)];
    const page = Math.max(1, Math.floor(viewportHeight / FILE_ROW_HEIGHT) - 1);
    // The first key pins the focus where it visibly is; a key that moves it overrides this below.
    if (focusIndex === null) setFocusIndex(current);
    const handled = (() => {
      switch (event.key) {
        case 'ArrowDown': {
          moveFocus(current + 1);
          return true;
        }
        case 'ArrowUp': {
          moveFocus(current - 1);
          return true;
        }
        case 'PageDown': {
          moveFocus(current + page);
          return true;
        }
        case 'PageUp': {
          moveFocus(current - page);
          return true;
        }
        case 'Home': {
          moveFocus(0);
          return true;
        }
        case 'End': {
          moveFocus(rows.length - 1);
          return true;
        }
        case 'ArrowRight': {
          if (row.node.type === 'folder' && collapsed.has(row.node.path)) toggleCollapsed(row.node.path);
          else if (row.node.type === 'folder') moveFocus(current + 1);
          return true;
        }
        case 'ArrowLeft': {
          if (row.node.type === 'folder' && !collapsed.has(row.node.path)) {
            toggleCollapsed(row.node.path);
            return true;
          }
          for (let index = current - 1; index >= 0; index -= 1) {
            if (rows[index].depth < row.depth) {
              moveFocus(index);
              break;
            }
          }
          return true;
        }
        case ' ': {
          if (!selection) {
            openRow(row);
          } else if (row.node.type === 'folder') {
            toggleFolder(row.node);
          } else {
            toggleEntry(row.node.path);
          }
          return true;
        }
        case 'Enter': {
          openRow(row);
          return true;
        }
        default: {
          return false;
        }
      }
    })();
    if (handled) event.preventDefault();
  };

  const focusedIndex = hasFocus ? (focusIndex ?? (activeIndex === -1 ? 0 : activeIndex)) : null;

  const list = (
    <div
      ref={scroller}
      role="tree"
      aria-label={label}
      aria-multiselectable={selection ? true : undefined}
      aria-activedescendant={focusedIndex === null || rows.length === 0 ? undefined : rowId(listId, focusedIndex)}
      tabIndex={0}
      data-testid={testId}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      onFocus={() => setHasFocus(true)}
      onBlur={() => setHasFocus(false)}
      style={{ height: viewportHeight }}
      className={cn(
        'overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        !fillHeight && 'rounded-md border border-input',
      )}
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        <div role="presentation" style={{ transform: `translateY(${offsetTop}px)` }}>
          {rows.slice(start, end).map((row, offset) => {
            const index = start + offset;
            const { node, depth } = row;
            const focused = index === focusedIndex;
            const indent = { paddingLeft: depth * INDENT_STEP + 6 };
            const rowClass = cn(
              'flex cursor-pointer items-center gap-1.5 pr-2 text-sm hover:bg-accent',
              focused && 'ring-1 ring-inset ring-ring',
            );
            if (node.type === 'folder') {
              const expanded = !collapsed.has(node.path);
              const count = folderCounts.get(node.path) ?? 0;
              return (
                <div
                  key={`folder:${node.path}`}
                  id={rowId(listId, index)}
                  role="treeitem"
                  aria-level={depth + 1}
                  aria-expanded={expanded}
                  aria-selected={false}
                  data-testid="file-list-row"
                  style={{ height: FILE_ROW_HEIGHT, ...indent }}
                  className={rowClass}
                  onClick={() => {
                    setFocusIndex(index);
                    toggleCollapsed(node.path);
                  }}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.path}`}
                    aria-expanded={expanded}
                    onClick={(event) => {
                      event.stopPropagation();
                      setFocusIndex(index);
                      toggleCollapsed(node.path);
                    }}
                    className="shrink-0 rounded-sm hover:bg-muted"
                  >
                    <FolderChevron expanded={expanded} />
                  </button>
                  {selection && (
                    <TriStateCheckbox
                      state={selectionFromCount(count, node.fileCount)}
                      label={node.path}
                      disabled={selection.disabled ?? false}
                      onChange={() => toggleFolder(node)}
                    />
                  )}
                  <NodeIcon type="folder" name={node.name} />
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  {selection ? (
                    <span className="shrink-0 text-xs text-muted-foreground" title={`${count} of ${node.fileCount} selected`}>
                      {count === node.fileCount ? node.fileCount : `${count}/${node.fileCount}`}
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-muted-foreground">{node.fileCount}</span>
                  )}
                </div>
              );
            }
            const { entry } = node;
            const { directory } = splitPath(entry.path);
            const kindClass = entry.kind === undefined ? '' : FILE_STATUS_STYLES[entry.kind].className;
            const active = node.path === activePath;
            return (
              <div
                key={`entry:${entry.path}`}
                id={rowId(listId, index)}
                role="treeitem"
                aria-level={depth + 1}
                aria-selected={selection ? selection.selected.has(entry.path) : active}
                aria-current={active ? 'true' : undefined}
                data-testid="file-list-row"
                title={entry.previousPath === undefined ? entry.path : `${entry.previousPath} → ${entry.path}`}
                style={{ height: FILE_ROW_HEIGHT, ...indent }}
                className={cn(rowClass, active && 'bg-accent')}
                onClick={() => {
                  setFocusIndex(index);
                  openRow(row);
                }}
              >
                {view === 'tree' && <span className="w-4 shrink-0" />}
                {selection && (
                  <input
                    type="checkbox"
                    tabIndex={-1}
                    aria-label={entry.path}
                    checked={selection.selected.has(entry.path)}
                    disabled={selection.disabled ?? false}
                    onChange={() => toggleEntry(entry.path)}
                    onClick={(event) => event.stopPropagation()}
                    className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
                  />
                )}
                <NodeIcon type={node.directory ? 'folder' : 'file'} name={node.name} />
                <span className={cn('min-w-0 truncate', kindClass, entry.kind === 'deleted' && 'line-through')}>
                  {node.directory ? `${node.name}/` : node.name}
                </span>
                {view === 'list' && directory !== '' && (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">{directory}</span>
                )}
                {entry.previousPath !== undefined && (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">← {entry.previousPath}</span>
                )}
                <span className="flex-1" />
                {entry.kind !== undefined && <FileStatusBadge kind={entry.kind} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  if (!fillHeight) return list;
  return (
    <div ref={measure} className="h-full min-h-0">
      {list}
    </div>
  );
}

/** `collapsed` without the folders that contain `path`; the same set when none of them is collapsed. */
function withoutAncestorsOf(collapsed: ReadonlySet<string>, path: string): ReadonlySet<string> {
  const segments = path.split('/');
  const ancestors = segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join('/'));
  if (!ancestors.some((folder) => collapsed.has(folder))) return collapsed;
  const next = new Set(collapsed);
  for (const folder of ancestors) next.delete(folder);
  return next;
}

/** Props for {@link FileListViewToggle}. */
export interface FileListViewToggleProperties {
  /** The layout currently shown. */
  view: FileListView;
  /**
   * Called with the layout the user picked.
   *
   * @param view - The newly chosen layout.
   */
  onChange: (view: FileListView) => void;
}

/**
 * The flat-list / folder-tree switch shown above a {@link FileList}.
 *
 * @param props - The current layout and its change handler.
 * @returns The two-button switch.
 */
export function FileListViewToggle({ view, onChange }: FileListViewToggleProperties) {
  const option = (value: FileListView, label: string, Icon: LucideIcon) => (
    <button
      type="button"
      aria-pressed={view === value}
      aria-label={label}
      title={label}
      onClick={() => onChange(value)}
      className={cn(
        'rounded-sm p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        view === value && 'bg-accent text-foreground',
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
  return (
    <div role="group" aria-label="Show files as" className="flex items-center gap-0.5">
      {option('list', 'Flat list', List)}
      {option('tree', 'Folder tree', FolderTree)}
    </div>
  );
}

/** Reads a remembered layout; `fallback` when none is stored or storage is unavailable. */
function readView(storageKey: string, fallback: FileListView): FileListView {
  try {
    const stored = localStorage.getItem(storageKey);
    return stored === 'tree' || stored === 'list' ? stored : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A list's flat/tree choice, remembered per browser under `storageKey`.
 *
 * @param storageKey - Where the choice is kept; lists that show the same kind of paths share one.
 * @param fallback - The layout before the user has picked one.
 * @returns The current layout and the setter that also remembers it.
 */
export function useRememberedFileListView(
  storageKey: string,
  fallback: FileListView,
): [FileListView, (view: FileListView) => void] {
  const [view, setView] = useState<FileListView>(() => readView(storageKey, fallback));
  const change = useCallback(
    (next: FileListView) => {
      setView(next);
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // Storage unavailable (private mode, quota) — the choice just lasts while the list is open.
      }
    },
    [storageKey],
  );
  return [view, change];
}

/** Props for {@link FileListSection}. */
export interface FileListSectionProperties {
  /** The section's title, e.g. "Ignored files". */
  title: string;
  /** The count shown beside the title, already worded (e.g. "12", "2,000+"); omitted while unknown. */
  count?: string;
  /** Whether the section starts open. Defaults to collapsed. */
  defaultExpanded?: boolean;
  /**
   * Called whenever the section opens or closes, e.g. to load its contents on first opening.
   *
   * @param expanded - Whether it is now open.
   */
  onExpandedChange?: (expanded: boolean) => void;
  /** The section's contents, rendered only while it is open. */
  children: ReactNode;
}

/**
 * A collapsible section of a file list — a titled header with a count that opens and closes what is
 * under it, so a secondary listing (ignored files, resolved conflicts) stays out of the way until
 * asked for.
 *
 * @param props - Title, count, initial state and contents.
 * @returns The header and, while open, its contents.
 */
export function FileListSection({ title, count, defaultExpanded = false, onExpandedChange, children }: FileListSectionProperties) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    onExpandedChange?.(next);
  };
  return (
    <div className="space-y-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={toggle}
        className="flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FolderChevron expanded={expanded} />
        {title}
        {count !== undefined && ' '}
        {count !== undefined && <span className="tabular-nums">({count})</span>}
      </button>
      {expanded && <div className="space-y-1 pl-5">{children}</div>}
    </div>
  );
}
