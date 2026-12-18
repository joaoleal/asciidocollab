'use client';

/**
 * Lists the documents open for live editing right now and who has each one open, so a pull or branch
 * switch can say exactly whose screen it is about to change. Built from the project presence room
 * (which reports other members' open file ids) plus the viewer's own open file; the ids are turned
 * into paths with one file-tree read, made only while a dialog asks for the list.
 */
import { useEffect, useMemo, useState } from 'react';
import { fetchProjectFileTree } from '@/lib/api/file-tree';
import type { FileTreeNode } from '@/components/file-tree/types';
import type { ParticipantPresence } from '@/hooks/use-collab-presence';
import { compareFilePaths } from '@/lib/file-name-order';

/** How the viewer is named in an {@link OpenDocument}'s `openBy` list. */
export const YOU = 'you';

/** One document open for live editing. */
export interface OpenDocument {
  /** Project-relative path without a leading slash, or null when it could not be resolved. */
  path: string | null;
  /** Who has it open: {@link YOU} first when the viewer does, then other members by name. */
  openBy: readonly string[];
}

/** Options for {@link useOpenDocuments}. */
export interface UseOpenDocumentsOptions {
  /** The project whose documents to list. */
  projectId: string;
  /** Whether the list is wanted now (a confirmation is on screen); nothing is fetched otherwise. */
  enabled: boolean;
  /** Other members' open files, keyed by file node id (from the presence room; excludes the viewer). */
  presenceByFile: ReadonlyMap<string, readonly ParticipantPresence[]>;
  /** The viewer's own open collaborative document, or null. */
  ownOpenFile: { nodeId: string; path: string } | null;
}

/** The open documents and whether their paths are still being resolved. */
export interface UseOpenDocuments {
  /** Every open document, the viewer's first; unresolvable ones are merged into one `path: null` entry. */
  documents: readonly OpenDocument[];
  /** True while the file tree needed to resolve other members' files is loading. */
  loading: boolean;
}

function toRelative(path: string): string {
  return path.replace(/^\/+/, '');
}

function indexPaths(node: FileTreeNode, into: Map<string, string>): Map<string, string> {
  into.set(node.id, node.path);
  for (const child of node.children) indexPaths(child, into);
  return into;
}

/**
 * React hook listing the documents open for live editing and who has each open.
 *
 * @param options - The project, whether the list is wanted, presence, and the viewer's own file.
 * @returns The documents and a loading flag. A failed tree read still lists who has something open,
 *   with the paths it could not resolve merged into one `path: null` entry.
 */
export function useOpenDocuments({
  projectId,
  enabled,
  presenceByFile,
  ownOpenFile,
}: UseOpenDocumentsOptions): UseOpenDocuments {
  const needsTree = enabled && presenceByFile.size > 0;
  const [paths, setPaths] = useState<ReadonlyMap<string, string> | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!needsTree) return;
    let active = true;
    setLoading(true);
    fetchProjectFileTree(projectId)
      .then((tree) => {
        if (active) setPaths(indexPaths(tree, new Map()));
      })
      .catch(() => {
        if (active) setPaths(new Map());
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [needsTree, projectId]);

  const documents = useMemo(() => {
    if (!enabled) return [];
    const byPath = new Map<string, string[]>();
    const unresolved = new Set<string>();
    if (ownOpenFile) byPath.set(toRelative(ownOpenFile.path), [YOU]);
    for (const [fileNodeId, participants] of presenceByFile) {
      const names = participants.map((participant) => participant.name);
      const path = paths?.get(fileNodeId) ?? (fileNodeId === ownOpenFile?.nodeId ? ownOpenFile.path : undefined);
      if (path === undefined) {
        for (const name of names) unresolved.add(name);
        continue;
      }
      const openBy = byPath.get(toRelative(path)) ?? [];
      for (const name of names) if (!openBy.includes(name)) openBy.push(name);
      byPath.set(toRelative(path), openBy);
    }
    const resolved: OpenDocument[] = [...byPath]
      .map(([path, openBy]) => ({ path, openBy }))
      .toSorted((a, b) => Number(b.openBy[0] === YOU) - Number(a.openBy[0] === YOU) || compareFilePaths(a.path, b.path));
    return unresolved.size > 0 && paths !== null
      ? [...resolved, { path: null, openBy: [...unresolved] }]
      : resolved;
  }, [enabled, ownOpenFile, presenceByFile, paths]);

  return { documents, loading: needsTree && (loading || paths === null) };
}
