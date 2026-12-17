'use client';

/**
 * Shown in place of the repository's sync readout when the project is connected but its git working
 * tree is missing — a connection made before connecting attached the project's files to the remote,
 * or a git worker whose storage was lost. Nothing is wrong with the remote or the credential, so the
 * repair is one click: re-attach the working tree to the connected remote with the stored
 * credential. The project's files are left as they are.
 */
import { useState } from 'react';
import { AlertTriangle, Link2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { CONNECTION_EXPIRED_MESSAGE } from './repository-error-messages';
import { reattachRepository } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

/** Props for {@link ReattachRepositoryNotice}. */
export interface ReattachRepositoryNoticeProperties {
  /** The connected project whose working tree is missing. */
  projectId: string;
  /** Whether the viewer may run the repair (editors and owners). */
  canReattach: boolean;
  /** Called once the working tree is back, so the repository status can be read again. */
  onReattached: () => void;
}

const GENERIC_FAILURE = "Couldn't re-attach the repository.";

/** The sentence a refused re-attach shows, keyed by the server's typed error code. */
function describeFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_FAILURE;
  switch (caught.code) {
    case 'authentication_failed': {
      return 'The stored access token was rejected. Update it in the project settings, then re-attach.';
    }
    case 'connection_expired': {
      return CONNECTION_EXPIRED_MESSAGE;
    }
    case 'insufficient_role': {
      return 'You need editor access to do this.';
    }
    case 'git_operation_in_progress': {
      return 'Another git operation is still running. Try again when it finishes.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_unreachable': {
      return 'The remote repository could not be reached. Try again shortly.';
    }
    default: {
      return GENERIC_FAILURE;
    }
  }
}

/** The "Repository needs to be re-attached" notice with its one-click repair. */
export function ReattachRepositoryNotice({ projectId, canReattach, onReattached }: ReattachRepositoryNoticeProperties) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const reattach = async () => {
    setPending(true);
    setFailure(null);
    try {
      await reattachRepository(projectId);
      onReattached();
    } catch (error) {
      setFailure(describeFailure(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-sm">
      <AlertTriangle className="h-4 w-4 shrink-0 text-[hsl(var(--warning))]" aria-hidden="true" />
      <span>Repository needs to be re-attached</span>
      {canReattach ? (
        <Button
          size="toolbar"
          variant="outline"
          icon={<Link2 />}
          busy={pending}
          onClick={() => void reattach()}
          tooltip="Connects the project's files to the repository again. The files stay as they are."
        >
          {pending ? 'Re-attaching…' : 'Re-attach'}
        </Button>
      ) : (
        <span className="text-muted-foreground">Ask an editor to re-attach it.</span>
      )}
      {failure !== null && (
        <Tooltip content={failure}>
          <span role="alert" className="truncate text-destructive">
            {failure}
          </span>
        </Tooltip>
      )}
    </span>
  );
}
