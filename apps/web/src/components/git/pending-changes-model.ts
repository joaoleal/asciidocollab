/**
 * The model behind every list of project paths the git dialogs show (`FileList`): one entry per
 * path, optionally classified by its status (a kind of change, ignored, conflicted), plus the folder
 * tree and the windowed row list it renders through. The commit dialog's pending changes are the
 * first user; the discard dialog, a commit's changed files and the ignored listing use the same
 * shapes. Pure — no React, no I/O — so every rule here is unit-testable and stays linear in the
 * number of paths.
 */
import type { GitStatusDto, PendingChangeDto } from '@asciidocollab/shared';
import { compareFileNames, compareFilePaths } from '@/lib/file-name-order';

/** What a pending path is relative to the last commit. `untracked` is a file git has never seen. */
export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'untracked';

/** Every status a listed path can carry: a kind of change, or a state outside the commit flow. */
export type FileStatusKind = ChangeKind | 'ignored' | 'conflicted' | 'resolved';

/**
 * One path in a file list. A path ending in `/` is a whole folder listed as one entry — an ignored
 * `node_modules/`, say — shown as a single node that is never expanded into its contents.
 */
export interface FileListEntry {
  /** Project-relative path, no leading slash; a trailing `/` marks a whole-folder entry. */
  path: string;
  /** For a rename or copy, the path it came from. */
  previousPath?: string;
  /** The status badge to draw; omitted when the list has none to show. */
  kind?: FileStatusKind;
  /** A few words about the path, shown muted after its name. */
  note?: string;
}

/** One committable path, as the changes list shows it. */
export interface ChangeEntry extends FileListEntry {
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
 * Per-kind badge letters and colours: green for what is new, blue for what changed. The project tree
 * uses the same colours, so a file reads the same in both places. A file git has never seen is called
 * new, since "untracked" is git's word and its usual U reads as "updated". The red is the diffs' removed-text one:
 * `destructive` is a surface colour, too dark for text on the dark theme, as `primary` is too light for
 * text on a highlighted row of the light one. Every colour here reaches 4.5:1 on every row background.
 */
export const CHANGE_KIND_STYLES: Readonly<Record<ChangeKind, ChangeKindStyle>> = {
  added: { letter: 'A', label: 'Added', className: 'text-[hsl(var(--success))]' },
  modified: { letter: 'M', label: 'Modified', className: 'text-[hsl(var(--info))]' },
  deleted: { letter: 'D', label: 'Deleted', className: 'text-[hsl(var(--diff-removed))]' },
  renamed: { letter: 'R', label: 'Renamed', className: 'text-[hsl(var(--syntax-keyword))]' },
  copied: { letter: 'C', label: 'Copied', className: 'text-accent-foreground' },
  untracked: { letter: 'N', label: 'New', className: 'text-[hsl(var(--success))]' },
};

/**
 * Badge letters and colours for every {@link FileStatusKind}: the change kinds, plus ignored, and the
 * conflict resolver's conflicted and resolved.
 */
export const FILE_STATUS_STYLES: Readonly<Record<FileStatusKind, ChangeKindStyle>> = {
  ...CHANGE_KIND_STYLES,
  ignored: { letter: 'I', label: 'Ignored', className: 'text-muted-foreground' },
  conflicted: { letter: '!', label: 'Conflicted', className: 'text-[hsl(var(--diff-removed))]' },
  resolved: { letter: '✓', label: 'Resolved', className: 'text-[hsl(var(--success))]' },
};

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
  return listOrder([...byPath.values()]);
}

/** Splits a path (a whole-folder entry keeps its `/` off the name) into its name and the folder it sits in. */
export function splitPath(path: string): { name: string; directory: string } {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const slash = trimmed.lastIndexOf('/');
  return slash === -1 ? { name: trimmed, directory: '' } : { name: trimmed.slice(slash + 1), directory: trimmed.slice(0, slash) };
}

/** What a flat list shows for a file at the top of the project whose name also occurs in a folder. */
export const TOP_FOLDER_HINT = 'top folder';

/**
 * The folder text a flat list needs to tell apart files that share a name: for each such path, the
 * shortest end of its folder that no other file of that name has. A name that occurs once gets
 * nothing, so the list never repeats a folder on every row.
 *
 * @param entries - The listed paths.
 * @returns The folder text by path, only for paths that need one.
 */
export function distinguishingFolders(entries: readonly FileListEntry[]): Map<string, string> {
  const byName = new Map<string, { path: string; segments: string[] }[]>();
  for (const { path } of entries) {
    const { name, directory } = splitPath(path);
    const file = { path, segments: directory === '' ? [] : directory.split('/') };
    const namesakes = byName.get(name);
    if (namesakes) namesakes.push(file);
    else byName.set(name, [file]);
  }
  const hints = new Map<string, string>();
  for (const namesakes of byName.values()) {
    if (namesakes.length === 1) continue;
    let undecided = namesakes;
    for (let depth = 1; undecided.length > 0; depth += 1) {
      const ending = (file: { segments: string[] }) => file.segments.slice(-depth).join('/');
      const uses = new Map<string, number>();
      for (const file of undecided) uses.set(ending(file), (uses.get(ending(file)) ?? 0) + 1);
      // A folder shown whole has nothing left to add, even where it is also the end of a longer one.
      const decided = (file: { segments: string[] }) => uses.get(ending(file)) === 1 || file.segments.length < depth;
      for (const file of undecided) if (decided(file)) hints.set(file.path, ending(file) || TOP_FOLDER_HINT);
      undecided = undecided.filter((file) => !decided(file));
    }
  }
  return hints;
}

/**
 * A listed entry in the tree — a leaf: a file, or a whole folder listed as one entry (`directory`).
 */
export interface ChangeFileNode<Entry extends FileListEntry = ChangeEntry> {
  /** Discriminates a leaf from a folder that groups other entries. */
  type: 'file';
  /** The entry's own name (last path segment, without a trailing `/`). */
  name: string;
  /** The entry's full project-relative path, exactly as listed (a whole folder keeps its `/`). */
  path: string;
  /** True for a whole folder listed as one entry: drawn as a folder, never expanded. */
  directory: boolean;
  /** The listed entry itself. */
  entry: Entry;
}

/** A folder holding listed entries, somewhere beneath it. */
export interface ChangeFolderNode<Entry extends FileListEntry = ChangeEntry> {
  /** Discriminates a folder from a file. */
  type: 'folder';
  /** The folder's own name (last path segment). */
  name: string;
  /** The folder's full project-relative path, no trailing slash. */
  path: string;
  /** Sub-folders first, then files, each alphabetically. */
  children: ChangeTreeNode<Entry>[];
  /** How many listed entries sit beneath this folder, at any depth. */
  fileCount: number;
}

/** A node of the changes tree. */
export type ChangeTreeNode<Entry extends FileListEntry = ChangeEntry> = ChangeFileNode<Entry> | ChangeFolderNode<Entry>;

/** Whether a node draws as a folder: a grouping folder, or a whole folder listed as one entry. */
function drawsAsFolder(node: ChangeTreeNode<FileListEntry>): boolean {
  return node.type === 'folder' || node.directory;
}

/** Folders before files; within each, by name as a person would order them (numbers numerically). */
function compareNodes(left: ChangeTreeNode<FileListEntry>, right: ChangeTreeNode<FileListEntry>): number {
  const leftFolder = drawsAsFolder(left);
  if (leftFolder !== drawsAsFolder(right)) return leftFolder ? -1 : 1;
  return compareFileNames(left.name, right.name);
}

/**
 * Orders a level folders-first, then by name, recursively — once, after the tree is complete —
 * filling in every folder's file count on the way.
 */
function sortTree<Entry extends FileListEntry>(nodes: readonly ChangeTreeNode<Entry>[]): ChangeTreeNode<Entry>[] {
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
 * Builds the folder tree of the listed paths. Each folder is found through a path-keyed map, so
 * the build is linear in the total number of path segments rather than quadratic in the entries.
 * A whole-folder entry (`build/`) becomes one leaf under its parent, drawn as a folder.
 *
 * @param entries - The listed paths.
 * @returns The top-level nodes: folders first, then files, each alphabetically.
 */
export function buildChangeTree<Entry extends FileListEntry = ChangeEntry>(
  entries: readonly Entry[],
): ChangeTreeNode<Entry>[] {
  const roots: ChangeTreeNode<Entry>[] = [];
  const folders = new Map<string, ChangeFolderNode<Entry>>();

  for (const entry of entries) {
    const directory = entry.path.endsWith('/');
    const segments = (directory ? entry.path.slice(0, -1) : entry.path).split('/');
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
    siblings.push({ type: 'file', name: segments.at(-1) ?? entry.path, path: entry.path, directory, entry });
  }

  return sortTree(roots);
}

/**
 * The entries in the order the flat list shows them: by path, folder by folder, numbers by value
 * (`compareFilePaths`), whatever order the server sent them in.
 *
 * @param entries - The listed paths, in any order.
 * @returns The same entries, reordered.
 */
export function listOrder<Entry extends FileListEntry>(entries: readonly Entry[]): Entry[] {
  return entries.toSorted((left, right) => compareFilePaths(left.path, right.path));
}

/**
 * The entries in the order the folder tree shows them with every folder expanded: depth-first,
 * folders before files, by name. What "next" means while the list is drawn as a tree.
 *
 * @param entries - The listed paths, in any order.
 * @returns The same entries, reordered.
 */
export function treeOrder<Entry extends FileListEntry>(entries: readonly Entry[]): Entry[] {
  const ordered: Entry[] = [];
  const walk = (nodes: readonly ChangeTreeNode<Entry>[]) => {
    for (const node of nodes) {
      if (node.type === 'folder') walk(node.children);
      else ordered.push(node.entry);
    }
  };
  walk(buildChangeTree(entries));
  return ordered;
}

/** One rendered row of the tree: a node and how deeply it is indented. */
export interface ChangeTreeRow<Entry extends FileListEntry = ChangeEntry> {
  /** The folder or file on this row. */
  node: ChangeTreeNode<Entry>;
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
export function visibleRows<Entry extends FileListEntry>(
  tree: readonly ChangeTreeNode<Entry>[],
  collapsed: ReadonlySet<string>,
): ChangeTreeRow<Entry>[] {
  const rows: ChangeTreeRow<Entry>[] = [];
  const walk = (nodes: readonly ChangeTreeNode<Entry>[], depth: number) => {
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
export function pathsUnder<Entry extends FileListEntry>(folder: ChangeFolderNode<Entry>): string[] {
  const paths: string[] = [];
  const walk = (nodes: readonly ChangeTreeNode<Entry>[]) => {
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
export function selectedCountsByFolder<Entry extends FileListEntry>(
  tree: readonly ChangeTreeNode<Entry>[],
  selected: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (nodes: readonly ChangeTreeNode<Entry>[]): number => {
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
export function folderSelection<Entry extends FileListEntry>(folder: ChangeFolderNode<Entry>, selected: ReadonlySet<string>): FolderSelection {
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
