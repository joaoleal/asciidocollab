'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utilities';
import { FolderChevron, NodeIcon } from '@/components/file-tree/node-glyph';
import { useWindowedRows } from '@/hooks/use-windowed-rows';
import {
  buildChangeTree,
  CHANGE_KIND_STYLES,
  pathsUnder,
  selectedCountsByFolder,
  selectionFromCount,
  visibleRows,
  type ChangeEntry,
  type ChangeFolderNode,
  type ChangeKind,
  type ChangeTreeRow,
} from './pending-changes-model';

/** Every row's height, in px — fixed, so the list can be windowed without measuring layout. */
export const CHANGE_ROW_HEIGHT = 26;
/** The tallest the list grows before it scrolls, in px. */
export const CHANGE_LIST_MAX_HEIGHT = 288;
/** Indentation per tree level, in px — the project tree's own step. */
const INDENT_STEP = 12;

/** How the changes are laid out: one flat list of paths, or nested under their folders. */
export type ChangesViewMode = 'list' | 'tree';

/** The kind's letter badge: coloured, and carrying the kind's name for assistive tech and as a tooltip. */
export function ChangeKindBadge({ kind }: { kind: ChangeKind }) {
  const style = CHANGE_KIND_STYLES[kind];
  return (
    <span title={style.label} className={cn('w-4 shrink-0 text-center font-mono text-xs font-semibold', style.className)}>
      <span aria-hidden="true">{style.letter}</span>
      <span className="sr-only">{style.label}</span>
    </span>
  );
}

/** A checkbox that can also show the mixed state, for a folder whose files are partly selected. */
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
      aria-label={label}
      checked={state === 'all'}
      disabled={disabled}
      onChange={onChange}
      className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
    />
  );
}

/** Splits a path into its file name and the folder it sits in. */
function splitPath(path: string): { name: string; directory: string } {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? { name: path, directory: '' } : { name: path.slice(slash + 1), directory: path.slice(0, slash) };
}

/** Props for {@link PendingChangesList}. */
export interface PendingChangesListProperties {
  /** The committable changes, one per path. */
  entries: readonly ChangeEntry[];
  /** Paths currently selected for the commit. */
  selected: ReadonlySet<string>;
  /**
   * Called with the whole new selection whenever a file or folder checkbox is toggled.
   *
   * @param next - The selection after the toggle.
   */
  onSelectedChange: (next: Set<string>) => void;
  /** Flat list or folder tree. */
  view: ChangesViewMode;
  /** Locks every checkbox, e.g. while a commit is in flight. */
  disabled?: boolean;
}

/**
 * The commit dialog's list of pending changes, as a flat list or as a folder tree, each row carrying
 * the project tree's file-type icon, a coloured letter badge for its kind of change, and a checkbox
 * choosing whether it goes into the commit. A folder's checkbox selects or clears every file beneath
 * it at once and shows the mixed state when only some are selected.
 *
 * Windowed: only the rows near the viewport are mounted, so thousands of changed files cost what a
 * screenful does. The tree is built once per change set, in linear time.
 */
export function PendingChangesList({ entries, selected, onSelectedChange, view, disabled = false }: PendingChangesListProperties) {
  const tree = useMemo(() => buildChangeTree(entries), [entries]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const rows = useMemo<readonly ChangeTreeRow[]>(() => {
    if (view === 'tree') return visibleRows(tree, collapsed);
    return entries.map((entry) => ({ node: { type: 'file', name: splitPath(entry.path).name, path: entry.path, entry }, depth: 0 }));
  }, [view, tree, collapsed, entries]);

  const folderCounts = useMemo(
    () => (view === 'tree' ? selectedCountsByFolder(tree, selected) : new Map<string, number>()),
    [view, tree, selected],
  );

  const viewportHeight = Math.min(CHANGE_LIST_MAX_HEIGHT, Math.max(rows.length, 1) * CHANGE_ROW_HEIGHT);
  const { start, end, offsetTop, totalHeight, onScroll } = useWindowedRows({
    count: rows.length,
    rowHeight: CHANGE_ROW_HEIGHT,
    viewportHeight,
  });

  const toggleFile = (path: string) => {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    onSelectedChange(next);
  };

  const toggleFolder = (folder: ChangeFolderNode) => {
    const next = new Set(selected);
    const paths = pathsUnder(folder);
    const everySelected = (folderCounts.get(folder.path) ?? 0) >= folder.fileCount;
    for (const path of paths) {
      if (everySelected) next.delete(path);
      else next.add(path);
    }
    onSelectedChange(next);
  };

  const toggleCollapsed = (path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div
      role="group"
      aria-label="Changes to commit"
      data-testid="pending-changes-list"
      onScroll={onScroll}
      style={{ height: viewportHeight }}
      className="overflow-y-auto rounded-md border border-input"
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        <ul style={{ transform: `translateY(${offsetTop}px)` }}>
          {rows.slice(start, end).map(({ node, depth }) => {
            const indent = { paddingLeft: depth * INDENT_STEP + 6 };
            if (node.type === 'folder') {
              const expanded = !collapsed.has(node.path);
              const count = folderCounts.get(node.path) ?? 0;
              return (
                <li
                  key={`folder:${node.path}`}
                  data-testid="pending-change-row"
                  style={{ height: CHANGE_ROW_HEIGHT, ...indent }}
                  className="flex items-center gap-1.5 pr-2 text-sm hover:bg-accent"
                >
                  <button
                    type="button"
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.path}`}
                    aria-expanded={expanded}
                    onClick={() => toggleCollapsed(node.path)}
                    className="shrink-0 rounded-sm hover:bg-muted"
                  >
                    <FolderChevron expanded={expanded} />
                  </button>
                  <TriStateCheckbox
                    state={selectionFromCount(count, node.fileCount)}
                    label={node.path}
                    disabled={disabled}
                    onChange={() => toggleFolder(node)}
                  />
                  <NodeIcon type="folder" name={node.name} />
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground" title={`${count} of ${node.fileCount} selected`}>
                    {count === node.fileCount ? node.fileCount : `${count}/${node.fileCount}`}
                  </span>
                </li>
              );
            }
            const { entry } = node;
            const { directory } = splitPath(entry.path);
            const style = CHANGE_KIND_STYLES[entry.kind];
            return (
              <li
                key={`file:${entry.path}`}
                data-testid="pending-change-row"
                title={entry.previousPath === undefined ? entry.path : `${entry.previousPath} → ${entry.path}`}
                style={{ height: CHANGE_ROW_HEIGHT, ...indent }}
                className="flex items-center gap-1.5 pr-2 text-sm hover:bg-accent"
              >
                {view === 'tree' && <span className="w-4 shrink-0" />}
                <input
                  type="checkbox"
                  aria-label={entry.path}
                  checked={selected.has(entry.path)}
                  disabled={disabled}
                  onChange={() => toggleFile(entry.path)}
                  className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
                />
                <NodeIcon type="file" name={node.name} />
                <span className={cn('min-w-0 truncate', style.className, entry.kind === 'deleted' && 'line-through')}>
                  {node.name}
                </span>
                {view === 'list' && directory !== '' && (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">{directory}</span>
                )}
                {entry.previousPath !== undefined && (
                  <span className="min-w-0 truncate text-xs text-muted-foreground">← {entry.previousPath}</span>
                )}
                <span className="flex-1" />
                <ChangeKindBadge kind={entry.kind} />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
