import { ChevronRight, Folder } from 'lucide-react';
import { cn } from '@/lib/utilities';
import { FileIcon } from './file-icon';

/** Props for {@link NodeIcon}. */
export interface NodeIconProperties {
  /** Whether the node is a folder or a file. */
  type: 'file' | 'folder';
  /** The node's name — a file's extension picks its icon. */
  name: string;
}

/**
 * The project tree's icon for a node: the folder glyph, or the file-type icon its extension picks.
 * Shared by every list that shows project paths, so a file looks the same everywhere it appears.
 */
export function NodeIcon({ type, name }: NodeIconProperties) {
  return type === 'folder' ? <Folder className="h-4 w-4 shrink-0 text-primary" /> : <FileIcon name={name} />;
}

/**
 * The project tree's expand/collapse chevron for a folder.
 *
 * @param props - `expanded` turns the chevron to point down; it turns in 120 ms, not at all under Reduce Motion.
 */
export function FolderChevron({ expanded }: { expanded: boolean }) {
  return (
    <ChevronRight
      className={cn(
        'h-4 w-4 shrink-0 transition-transform duration-[var(--motion-enter)] ease-[var(--motion-ease)] motion-reduce:transition-none',
        expanded && 'rotate-90',
      )}
    />
  );
}
