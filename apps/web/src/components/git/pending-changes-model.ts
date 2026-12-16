/**
 * The commit dialog's view of a working tree's pending changes: one entry per path, classified by
 * the kind of change it is relative to the last commit, plus the folder tree and the windowed row
 * list the dialog renders it through. Pure — no React, no I/O — so every rule here is unit-testable
 * and stays linear in the number of changed files.
 */
import type { GitStatusDto, PendingChangeDto } from '@asciidocollab/shared';

/** What a pending path is relative to the last commit. `untracked` is a file git has never seen. */
export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked';

/** One committable path, as the changes list shows it. */
export interface ChangeEntry {
  /** Project-relative path, no leading slash. */
  path: string;
  /** For a rename or copy, the path it came from. */
  previousPath?: string;
  /** What the path is relative to the last commit. */
  kind: ChangeKind;
}

/** How one kind of change is drawn: a letter badge (so colour is never the only cue) and its colour. */
export interface ChangeKindStyle {
  /** The single-letter badge. */
  letter: string;
  /** The kind's name — the badge's accessible label and tooltip. */
  label: string;
  /** Tailwind text-colour classes, built from design tokens only. */
  className: string;
}

/**
 * Per-kind badge letters and colours. Modified and untracked use the same tokens the project tree's
 * git badges do, so a file reads the same colour in both places.
 */
export const CHANGE_KIND_STYLES: Readonly<Record<ChangeKind, ChangeKindStyle>> = {
  added: { letter: 'A', label: 'Added', className: 'text-[hsl(var(--success))]' },
  modified: { letter: 'M', label: 'Modified', className: 'text-[hsl(var(--warning))]' },
  deleted: { letter: 'D', label: 'Deleted', className: 'text-destructive' },
  renamed: { letter: 'R', label: 'Renamed', className: 'text-[hsl(var(--syntax-keyword))]' },
  copied: { letter: 'C', label: 'Copied', className: 'text-primary' },
  untracked: { letter: 'U', label: 'Untracked', className: 'text-[hsl(var(--info))]' },
};

/** Orders two strings by UTF-16 code unit, the way git itself orders paths. */
function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Maps a wire change type onto the list's kind; an untracked file's wire type is always `added`. */
function kindOf(change: PendingChangeDto, untracked: boolean): ChangeKind {
  if (untracked) return 'untracked';
  return change.changeType === 'removed' ? 'deleted' : change.changeType;
}

/**
 * Turns a status read into the dialog's committable entries — staged ∪ unstaged ∪ untracked, one per
 * path, sorted by path. Conflicted files are left out: they are resolved through the merge flow,
 * never committed from here. A path in more than one bucket (staged, then edited again) is listed
 * once, as the earliest bucket describes it: the staged side is what it is relative to the last
 * commit, the later edit only refines its content.
 *
 * @param status - The working-tree status read.
 * @returns The committable entries, sorted by path.
 */
export function toChangeEntries(status: GitStatusDto): ChangeEntry[] {
  const byPath = new Map<string, ChangeEntry>();
  const add = (changes: readonly PendingChangeDto[], untracked: boolean) => {
    for (const change of changes) {
      if (byPath.has(change.path)) continue;
      byPath.set(change.path, {
        path: change.path,
        ...(change.previousPath === undefined ? {} : { previousPath: change.previousPath }),
        kind: kindOf(change, untracked),
      });
    }
  };
  add(status.staged, false);
  add(status.unstaged, false);
  add(status.untracked, true);
  return [...byPath.values()].toSorted((left, right) => compareCodeUnits(left.path, right.path));
}

/** A changed file in the tree. */
export interface ChangeFileNode {
  /** Discriminates a file from a folder. */
  type: 'file';
  /** The file's own name (last path segment). */
  name: string;
  /** The file's full project-relative path. */
  path: string;
  /** The change itself. */
  entry: ChangeEntry;
}

/** A folder holding changed files, somewhere beneath it. */
export interface ChangeFolderNode {
  /** Discriminates a folder from a file. */
  type: 'folder';
  /** The folder's own name (last path segment). */
  name: string;
  /** The folder's full project-relative path, no trailing slash. */
  path: string;
  /** Sub-folders first, then files, each alphabetically. */
  children: ChangeTreeNode[];
  /** How many changed files sit beneath this folder, at any depth. */
  fileCount: number;
}

/** A node of the changes tree. */
export type ChangeTreeNode = ChangeFileNode | ChangeFolderNode;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Folders before files; within each, by name as a person would order them (numbers numerically). */
function compareNodes(left: ChangeTreeNode, right: ChangeTreeNode): number {
  if (left.type !== right.type) return left.type === 'folder' ? -1 : 1;
  return collator.compare(left.name, right.name);
}

/**
 * Orders a level folders-first, then by name, recursively — once, after the tree is complete —
 * filling in every folder's file count on the way.
 */
function sortTree(nodes: readonly ChangeTreeNode[]): ChangeTreeNode[] {
  const sorted = nodes.toSorted(compareNodes);
  for (const node of sorted) {
    if (node.type === 'folder') {
      node.children = sortTree(node.children);
      node.fileCount = node.children.reduce((total, child) => total + (child.type === 'folder' ? child.fileCount : 1), 0);
    }
  }
  return sorted;
}

/**
 * Builds the folder tree of the changed files. Each folder is found through a path-keyed map, so
 * the build is linear in the total number of path segments rather than quadratic in the entries.
 *
 * @param entries - The changed files.
 * @returns The top-level nodes: folders first, then files, each alphabetically.
 */
export function buildChangeTree(entries: readonly ChangeEntry[]): ChangeTreeNode[] {
  const roots: ChangeTreeNode[] = [];
  const folders = new Map<string, ChangeFolderNode>();

  for (const entry of entries) {
    const segments = entry.path.split('/');
    let siblings = roots;
    let folderPath = '';
    for (let index = 0; index < segments.length - 1; index += 1) {
      folderPath = folderPath === '' ? segments[index] : `${folderPath}/${segments[index]}`;
      let folder = folders.get(folderPath);
      if (!folder) {
        folder = { type: 'folder', name: segments[index], path: folderPath, children: [], fileCount: 0 };
        folders.set(folderPath, folder);
        siblings.push(folder);
      }
      siblings = folder.children;
    }
    siblings.push({ type: 'file', name: segments.at(-1) ?? entry.path, path: entry.path, entry });
  }

  return sortTree(roots);
}

/** One rendered row of the tree: a node and how deeply it is indented. */
export interface ChangeTreeRow {
  /** The folder or file on this row. */
  node: ChangeTreeNode;
  /** Nesting depth; top-level nodes are 0. */
  depth: number;
}

/**
 * Flattens the tree into the rows currently on screen: depth-first, skipping everything inside a
 * collapsed folder. Folders are expanded unless named in `collapsed`, so a fresh list shows every
 * change.
 *
 * @param tree - The tree's top-level nodes.
 * @param collapsed - Paths of the folders the user has collapsed.
 * @returns The visible rows, in display order.
 */
export function visibleRows(tree: readonly ChangeTreeNode[], collapsed: ReadonlySet<string>): ChangeTreeRow[] {
  const rows: ChangeTreeRow[] = [];
  const walk = (nodes: readonly ChangeTreeNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.type === 'folder' && !collapsed.has(node.path)) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return rows;
}

/**
 * Every changed file's path beneath a folder, at any depth.
 *
 * @param folder - The folder to collect from.
 * @returns The paths, in tree order.
 */
export function pathsUnder(folder: ChangeFolderNode): string[] {
  const paths: string[] = [];
  const walk = (nodes: readonly ChangeTreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'file') paths.push(node.path);
      else walk(node.children);
    }
  };
  walk(folder.children);
  return paths;
}

/** Whether all, some, or none of a folder's changed files are selected — its tri-state checkbox. */
export type FolderSelection = 'all' | 'some' | 'none';

/**
 * Counts, for every folder in the tree, how many of the files beneath it are selected — one pass
 * over the whole tree, so drawing any number of folder checkboxes costs no more.
 *
 * @param tree - The tree's top-level nodes.
 * @param selected - The selected file paths.
 * @returns Selected-file counts keyed by folder path.
 */
export function selectedCountsByFolder(
  tree: readonly ChangeTreeNode[],
  selected: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (nodes: readonly ChangeTreeNode[]): number => {
    let total = 0;
    for (const node of nodes) {
      if (node.type === 'file') {
        if (selected.has(node.path)) total += 1;
      } else {
        const count = walk(node.children);
        counts.set(node.path, count);
        total += count;
      }
    }
    return total;
  };
  walk(tree);
  return counts;
}

/**
 * Reads a folder's tri-state from how many of its files are selected.
 *
 * @param folder - The folder whose checkbox to draw.
 * @param selected - The selected file paths.
 * @returns `all`, `some`, or `none`.
 */
export function folderSelection(folder: ChangeFolderNode, selected: ReadonlySet<string>): FolderSelection {
  const count = selectedCountsByFolder([folder], selected).get(folder.path) ?? 0;
  return selectionFromCount(count, folder.fileCount);
}

/**
 * Reads a tri-state from a selected count out of a total.
 *
 * @param count - How many are selected.
 * @param total - How many there are.
 * @returns `all`, `some`, or `none`.
 */
export function selectionFromCount(count: number, total: number): FolderSelection {
  if (count === 0) return 'none';
  return count >= total ? 'all' : 'some';
}
