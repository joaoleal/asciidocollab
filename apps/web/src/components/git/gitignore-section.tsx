'use client';

import { useState } from 'react';
import { FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { createFileNode, fetchProjectFileTree, FileTreeApiError } from '@/lib/api/file-tree';
import { rememberFile } from '@/hooks/use-last-selection';

/** The file git reads a project's ignore rules from, at the project's root. */
export const GITIGNORE_NAME = '.gitignore';

/** Props for {@link GitignoreSection}. */
export interface GitignoreSectionProperties {
  /** The project whose `.gitignore` to open. */
  projectId: string;
  /** The signed-in user, under whose name the editor remembers which file to open. */
  userId: string;
  /** Takes the user to the project's editor, once the file is chosen to be opened there. */
  onOpenEditor: () => void;
}

/** Turns a failed lookup or creation into the sentence shown under the button. */
function describeOpenFailure(caught: unknown): string {
  if (caught instanceof FileTreeApiError && caught.status === 409) {
    return 'A .gitignore exists in the project folder but not in the file tree, so it could not be opened.';
  }
  return "Couldn't open the .gitignore. Try again.";
}

/**
 * Repository settings' pointer to the project's `.gitignore`. The file is the users' own: they
 * edit it in the editor like any other file, and it is committed like any other. The button opens
 * it there, creating an empty one at the project's root first when there is none; the platform's
 * own files are kept out of the repository by the git worker whatever the file says.
 *
 * @param props - The project, the user, and how to reach the editor.
 * @returns The one-line explanation and its button.
 */
export function GitignoreSection({ projectId, userId, onOpenEditor }: GitignoreSectionProperties) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    setOpening(true);
    setError(null);
    try {
      const root = await fetchProjectFileTree(projectId);
      const existing = root.children.find((child) => child.type === 'file' && child.name === GITIGNORE_NAME);
      const file =
        existing === undefined
          ? await createFileNode(projectId, root.id, GITIGNORE_NAME, 'text/plain').then((created) => ({
              id: created.fileNodeId,
              path: created.path,
            }))
          : { id: existing.id, path: existing.path };
      rememberFile(userId, projectId, { nodeId: file.id, nodeName: GITIGNORE_NAME, nodeType: 'file', path: file.path });
      onOpenEditor();
    } catch (error_) {
      setError(describeOpenFailure(error_));
      setOpening(false);
    }
  };

  return (
    <section aria-labelledby="gitignore-section-title" className="space-y-2">
      <h3 id="gitignore-section-title" className="text-sm font-medium">
        Ignored files
      </h3>
      <p className="text-sm text-muted-foreground">
        Files matching a pattern in the project&apos;s .gitignore are never committed. Edit it in the editor like any
        other file.
      </p>
      <Button
        variant="outline"
        icon={<FileText />}
        busy={opening}
        onClick={open}
        tooltip="Opens the project's .gitignore in the editor, creating it if the project has none"
      >
        Open .gitignore
      </Button>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
