'use client';
import { useState } from 'react';
import { ArchiveIcon, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utilities';
import { FolderChevron, NodeIcon } from './node-glyph';
import { DragDropZone } from './drag-drop-zone';
import { FileTreeActions } from './file-tree-actions';
import { useTreeFlash } from './tree-flash';
import { OpenByOthersMarker } from './open-by-others-marker';
import { AgentActivityMarker } from './agent-activity-marker';
import type { ActiveProjectAgentDto } from '@asciidocollab/shared';
import { GitStatusBadge, gitStatusStyle, rollUpFolderStatus } from './git-status-badge';
import type { ParticipantPresence } from '@/hooks/use-collab-presence';
import type { FileTreeNode as FileTreeNodeType, NodeActionRequest } from './types';
import type { FileGitStatus } from '@asciidocollab/shared';
import { API_BASE_URL } from '@/lib/api/base-url';

/**
 * True when a drag carries OS files (a file or folder upload) rather than an in-tree node move.
 * In-tree drags set the text/plain type, while OS-file drags expose the Files type. The optional
 * chaining is defensive for synthetic test events that omit the types list.
 */
function isFileDrag(event: React.DragEvent): boolean {
  return event.dataTransfer.types?.includes('Files') ?? false;
}

interface Properties {
  node: FileTreeNodeType;
  depth: number;
  /** When true, renders a "Download as ZIP" link for the project root node. */
  isProjectRoot?: boolean;
  projectId: string;
  canEdit: boolean;
  selectedNodeId: string | null;
  onSelect: (nodeId: string, nodeName: string, nodePath: string, nodeType: 'file' | 'folder') => void;
  onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
  onUpdate?: () => void;
  onError?: (message: string | null) => void;
  isExpanded?: boolean;
  onToggle?: (nodeId: string) => void;
  expandedState?: Map<string, boolean>;
  onFolderDrop?: (targetFolderId: string, sourceNodeId: string) => void;
  /** Feature 024: other users currently editing each file, keyed by file node id. */
  presenceByFile?: ReadonlyMap<string, ParticipantPresence[]>;
  /** AI agents working in each file now, keyed by file node id, for the marker beside the avatars. */
  agentsByFile?: ReadonlyMap<string, ActiveProjectAgentDto[]>;
  /**
   * Current git status per file, keyed by file node id. A file shows its own entry; a folder shows a
   * roll-up of its descendants' statuses (see {@link rollUpFolderStatus}), or its own entry when git
   * ignores it as a whole. Absent entirely for a
   * project with no connected git repository, in which case no badges render.
   */
  statusByFileNodeId?: Record<string, FileGitStatus>;
  /**
   * The tree's pending keyboard-shortcut request, passed to every node and honoured only by the one
   * it names. Nodes forward it to their children so a request reaches a node at any depth.
   */
  actionRequest?: NodeActionRequest | null;
}

/**
 * A row's hover-only control. At rest it takes no width, so a long name truncates at the panel's
 * edge instead of before an invisible button; on hover, on keyboard focus, or while its menu is open
 * it takes its width and shows. It stays in the tab order throughout, which is what lets keyboard
 * focus reveal it. Where nothing can hover (a touch screen) it always shows, or there would be no way to it.
 */
const ROW_ACTION_SLOT =
  'shrink-0 w-0 overflow-hidden opacity-0 group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100 group-focus-within:w-auto group-focus-within:overflow-visible group-focus-within:opacity-100 has-[[data-state=open]]:w-auto has-[[data-state=open]]:overflow-visible has-[[data-state=open]]:opacity-100 [@media(hover:none)]:w-auto [@media(hover:none)]:overflow-visible [@media(hover:none)]:opacity-100';

/** Renders a single file or folder node in the file tree, with expand/collapse and drag-drop support. */
export function FileTreeNode({ node, depth, projectId, canEdit, selectedNodeId, onSelect, onContextMenu, onUpdate, onError, isExpanded = false, onToggle, expandedState, isProjectRoot = false, onFolderDrop, presenceByFile, agentsByFile, statusByFileNodeId, actionRequest }: Properties) {
  const [zipDownloading, setZipDownloading] = useState(false);
  const { flashing, leaving, settle } = useTreeFlash();
  const flashes = flashing.has(node.id);
  const leaves = leaving.has(node.id);
  const [deleting, setDeleting] = useState(false);
  const ownStatus = statusByFileNodeId?.[node.id] ?? 'unchanged';
  const folderRollupStatus =
    node.type === 'folder' && statusByFileNodeId ? rollUpFolderStatus(node, statusByFileNodeId) : null;
  // Being ignored as a whole is the one status a folder has of its own.
  const folderStatus = folderRollupStatus ?? (ownStatus === 'ignored' ? ownStatus : 'unchanged');
  const gitStatus = node.type === 'folder' ? folderStatus : ownStatus;
  const statusStyle = gitStatusStyle(gitStatus);
  const handleClick = () => {
    if (deleting) return;
    if (node.type === 'folder') {
      onToggle?.(node.id);
    } else {
      onSelect(node.id, node.name, node.path, node.type);
    }
  };

  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    onContextMenu(event, node.id);
  };

  const isSelected = node.id === selectedNodeId;
  const hasChildren = node.children.length > 0;

  // The folder a drop on this row targets: a folder drops INTO itself; a file drops into its
  // containing folder (so dropping onto a file behaves like dropping onto its folder).
  // Nothing can be dropped on a row that is about to go.
  const ownDropTargetId = node.type === 'folder' ? node.id : node.parentId;
  const dropTargetFolderId = deleting ? null : ownDropTargetId;
  // The row only handles in-tree moves. For an OS-file drag it stays out of the way and lets the
  // event bubble to the wrapping DragDropZone, which uploads into the correct folder. Intercepting
  // it here (as before) swallowed the drop and broke uploads.
  const handleNodeDragOver = dropTargetFolderId
    ? (event: React.DragEvent) => {
        if (isFileDrag(event)) return;
        event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move';
      }
    : undefined;
  const handleNodeDrop = dropTargetFolderId
    ? (event: React.DragEvent) => {
        if (isFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        onFolderDrop?.(dropTargetFolderId, event.dataTransfer.getData('text/plain'));
      }
    : undefined;

  const nodeContent = (
    <div
      data-testid={`tree-node-${node.name}`}
      data-node-id={node.id}
      data-node-path={node.path}
      data-node-type={node.type}
      aria-current={isSelected ? 'true' : undefined}
      aria-busy={deleting || undefined}
      aria-hidden={leaves || undefined}
      draggable={!deleting}
      className={cn(
        // Selected uses the panel-wide "active" language (primary tint + text + 2px left accent bar),
        // matching the Outline's current row and the rail's active tab. border-l-2 is always present
        // (transparent when unselected) so selecting never shifts the row.
        'group flex items-center gap-1 py-0.5 px-2 cursor-pointer rounded-sm select-none border-l-2',
        isSelected ? 'bg-primary/10 text-primary border-primary' : 'border-transparent hover:bg-accent',
        deleting && 'cursor-progress text-muted-foreground',
        // One wash where a new or renamed node landed, then the row's own colour again.
        flashes && 'animate-row-flash',
        // A removed node fades before its row is taken out.
        leaves && 'animate-row-leave pointer-events-none',
      )}
      onAnimationEnd={flashes ? (event) => {
        if (event.target === event.currentTarget) settle(node.id);
      } : undefined}
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onDragEnter={handleNodeDragOver}
      onDragOver={handleNodeDragOver}
      onDrop={handleNodeDrop}
    >
      {node.type === 'folder' ? <FolderChevron expanded={isExpanded && !deleting} /> : <span className="w-4" />}
      <NodeIcon type={node.type} name={node.name} />
      <span
        className={cn('truncate text-sm flex-1', !deleting && statusStyle?.className)}
        title={statusStyle && folderRollupStatus === null ? `${node.name} (${statusStyle.label.toLowerCase()})` : undefined}
      >
        {node.name}
      </span>
      <GitStatusBadge status={gitStatus} rollup={folderRollupStatus !== null} />
      {node.type === 'file' && <OpenByOthersMarker participants={presenceByFile?.get(node.id) ?? []} />}
      {node.type === 'file' && <AgentActivityMarker agents={agentsByFile?.get(node.id) ?? []} />}
      {deleting && (
        <span role="status" className="flex shrink-0 items-center gap-1 text-xs">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Deleting…
        </span>
      )}
      {isProjectRoot && (
        // The slot collapses; the link inside carries the padding, so at rest nothing is left of it.
        // A download in progress keeps it shown, dimmed, whether or not the pointer is on the row.
        <span className={cn(ROW_ACTION_SLOT, zipDownloading && 'w-auto overflow-visible opacity-50')}>
          <a
            href={`${API_BASE_URL}/projects/${projectId}/download`}
            download
            aria-disabled={zipDownloading || undefined}
            aria-label="Download as ZIP"
            className={cn('block p-1 rounded hover:bg-muted', zipDownloading && 'pointer-events-none')}
            onClick={(event) => {
              if (zipDownloading) { event.preventDefault(); return; }
              setZipDownloading(true);
              setTimeout(() => setZipDownloading(false), 1000);
            }}
          >
            <ArchiveIcon className="h-4 w-4" />
            <span className="sr-only">Download as ZIP</span>
          </a>
        </span>
      )}
      {canEdit && (
        // Stop clicks on the actions menu (trigger and items) from bubbling to the row's onClick,
        // which would select/open the node — e.g. "Copy path" must not change the open file.
        <span
          className={ROW_ACTION_SLOT}
          hidden={deleting}
          onClick={(event) => event.stopPropagation()}
        >
          <FileTreeActions
            projectId={projectId}
            fileNodeId={node.id}
            parentId={node.parentId ?? ''}
            nodeType={node.type}
            nodeName={node.name}
            nodePath={node.path}
            hasChildren={hasChildren}
            canCreate={node.type === 'folder'}
            onUpdate={onUpdate}
            onError={onError}
            actionRequest={actionRequest?.nodeId === node.id ? actionRequest : undefined}
            deleting={deleting}
            onDeletingChange={setDeleting}
          />
        </span>
      )}
    </div>
  );

  if (node.type === 'folder') {
    return (
      <DragDropZone targetFolderId={node.id} projectId={projectId} onComplete={onUpdate}>
        {nodeContent}
        {isExpanded && !deleting && node.children.map((child) => (
          <FileTreeNode
            key={child.id}
            node={child}
            depth={depth + 1}
            projectId={projectId}
            canEdit={canEdit}
            selectedNodeId={selectedNodeId}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
            onUpdate={onUpdate}
            onError={onError}
            isExpanded={expandedState?.get(child.id) ?? false}
            onToggle={onToggle}
            expandedState={expandedState}
            onFolderDrop={onFolderDrop}
            presenceByFile={presenceByFile}
            agentsByFile={agentsByFile}
            statusByFileNodeId={statusByFileNodeId}
            actionRequest={actionRequest}
          />
        ))}
      </DragDropZone>
    );
  }

  return nodeContent;
}
