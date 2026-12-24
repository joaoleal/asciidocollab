'use client';

import Link from 'next/link';
import type { GitOperationKind } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { CopyTextButton } from '@/components/editor/copy-text-button';
import type { SessionRefusal } from '@/hooks/use-collab-document';

interface SessionRefusedNoticeProperties {
  /** Why the server turned the editing session away. */
  refusal: SessionRefusal;
  /** What git is doing, or null when that is not known (yet). */
  operationKind: GitOperationKind | null;
  /** True when the operation is paused on conflicts that somebody has to decide about. */
  awaitsDecision: boolean;
  /** True when this page still holds typing that could not be sent before the session ended. */
  keepsTyping: boolean;
  /** Reads the text on this page, for copying it when nothing can save it; left out when there is none. */
  getText?: () => string;
  /** Opens the conflicts; left out for people who may not resolve them. */
  onOpenConflicts?: () => void;
}

/** Names the operation the way it starts a sentence. */
function operationName(kind: GitOperationKind | null): string {
  switch (kind) {
    case 'PULL': {
      return 'A pull';
    }
    case 'BRANCH_SWITCH': {
      return 'A branch switch';
    }
    case 'IMPORT': {
      return 'An import';
    }
    default: {
      return 'A git operation';
    }
  }
}

function explain({ refusal, operationKind, awaitsDecision, onOpenConflicts }: SessionRefusedNoticeProperties): string {
  if (refusal === 'file-deleted') return 'This file was deleted.';
  if (refusal === 'project-deleted') return 'This project was deleted. Nothing in it can be edited or saved any more.';
  if (refusal === 'not-accepted') {
    return 'The collaboration server is not accepting this editing session. This file is read-only; the page keeps trying, and editing returns by itself.';
  }
  const operation = operationName(operationKind);
  if (!awaitsDecision) {
    return `${operation} is running. This file is read-only until it finishes, then editing returns by itself.`;
  }
  const decider = onOpenConflicts ? '' : ' An editor of the project has to make it.';
  return `${operation} is waiting for a decision about its conflicts.${decider} This file is read-only until then, and editing returns by itself.`;
}

/**
 * Tells somebody who opened a file why they cannot type in it right now and what ends that. Nothing
 * here needs a reload: the page asks for the editing session again until it gets one. A deletion is
 * final: a file's text can still be copied, and a project's page leads back to the other projects.
 */
export function SessionRefusedNotice(properties: SessionRefusedNoticeProperties) {
  const { refusal, awaitsDecision, keepsTyping, getText, onOpenConflicts } = properties;
  const willBeSaved = refusal !== 'file-deleted' && refusal !== 'project-deleted';
  return (
    <>
      <span>
        {explain(properties)}
        {keepsTyping && willBeSaved && ' What you typed last is not saved yet: keep this page open and it is saved then.'}
        {keepsTyping && !willBeSaved && ' What you typed last was not saved. Copy the text if you still need it.'}
      </span>
      {keepsTyping && getText && refusal !== 'git-operation' && <CopyTextButton getText={getText} />}
      {refusal === 'project-deleted' && (
        <Button asChild size="compact" variant="outline">
          <Link href="/dashboard">Back to projects</Link>
        </Button>
      )}
      {awaitsDecision && onOpenConflicts && (
        <Button size="compact" variant="outline" opens="dialog" onClick={onOpenConflicts}>Open conflicts</Button>
      )}
    </>
  );
}
