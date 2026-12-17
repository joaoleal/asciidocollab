'use client';
import { FolderInput } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';

interface Properties {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourcePath: string;
  destinationPath: string;
  hasConflict: boolean;
  onConfirm: () => void;
  onConfirmAndRename: () => void;
}

/** Dialog asking the user to confirm a drag-and-drop move, with optional conflict/rename path. */
export function MoveConfirmationDialog({
  open,
  onOpenChange,
  sourcePath,
  destinationPath,
  hasConflict,
  onConfirm,
  onConfirmAndRename,
}: Properties) {
  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={FolderInput}
      title="Move File"
      description="References to it in other files are updated."
      error={hasConflict ? 'A file with the same name already exists in the destination folder.' : null}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {hasConflict ? (
            <Button onClick={onConfirmAndRename}>Move &amp; Rename</Button>
          ) : (
            <Button onClick={onConfirm}>Move</Button>
          )}
        </>
      }
    >
      <div className="space-y-1 break-words text-sm">
        <p>
          <span className="text-muted-foreground">From: </span>
          <span className="font-mono">{sourcePath}</span>
        </p>
        <p>
          <span className="text-muted-foreground">To: </span>
          <span className="font-mono">{destinationPath}</span>
        </p>
      </div>
    </AppDialog>
  );
}
