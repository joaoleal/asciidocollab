'use client';

import { useRef, useState } from 'react';
import type { PendingActionDecisionDto, PendingActionDto } from '@asciidocollab/shared';
import { AgentBadge } from '@/components/agents/agent-badge';
import { agentFailureMessage } from '@/components/agents/agent-failure-message';
import { needsPassword, ReauthenticateDialog } from '@/components/agents/reauthenticate-dialog';
import { pendingActionsApi } from '@/lib/api/pending-actions';
import { formatRelativeTime } from '@/lib/format-relative-time';
import { AskedBy } from './asked-by';
import { DecisionButtons } from './decision-buttons';
import { focusNeighbour } from './focus-neighbour';
import { ReviewImages } from './review-images';
import { VisibleText } from './suggestion-diff-view';

/** What came of a decision, for the list the card is on: the card itself goes away. */
export interface PendingActionNotice {
  /** The sentence to show. */
  text: string;
  /** Whether nothing was decided, or an accepted change was not made. */
  failed: boolean;
}

/** Properties for {@link PendingActionCard}. */
export interface PendingActionCardProperties {
  /** What the agent asks for. */
  action: PendingActionDto;
  /**
   * Tells the list that a decision was sent, whether or not it took effect.
   *
   * @param notice - What to tell the person.
   */
  onDecided: (notice: PendingActionNotice) => void;
}

/** Says what a decision came to. */
function noticeOf({ state, failureReason }: PendingActionDecisionDto): PendingActionNotice {
  if (state === 'REJECTED') return { text: 'Rejected. Nothing was changed.', failed: false };
  if (state === 'APPLIED') return { text: 'Accepted. The change is made.', failed: false };
  return { text: `Accepted, but it was not made: ${failureReason ?? 'nobody knows why.'}`, failed: true };
}

/**
 * What an agent asks a person to approve, in the project's review list: who asks and for whom, every
 * effect with its whole text, Accept for the agent's user and project owners, and Reject for every editor.
 * Names and text come from agents and are shown as plain text.
 *
 * @param props - The request and what to do once it was decided.
 * @returns The request with the decisions its reader may take.
 */
export function PendingActionCard({ action, onDecided }: PendingActionCardProperties) {
  const { id, projectId, agent, actsFor, askedBy, effects, createdAt, expiresAt, mayApprove, mayReject } = action;
  const [sending, setSending] = useState<'approve' | 'reject' | null>(null);
  const [askingPassword, setAskingPassword] = useState(false);
  const card = useRef<HTMLDivElement>(null);

  const decide = async (decision: 'approve' | 'reject') => {
    if (sending !== null) return;
    setSending(decision);
    let notice: PendingActionNotice;
    try {
      notice = noticeOf(await pendingActionsApi[decision](projectId, id));
    } catch (error) {
      if (decision === 'approve' && needsPassword(error)) {
        setSending(null);
        setAskingPassword(true);
        return;
      }
      notice = { text: agentFailureMessage(error, `${decision === 'approve' ? 'accept' : 'reject'} the request`), failed: true };
    }
    focusNeighbour(card.current);
    setSending(null);
    onDecided(notice);
  };
  const wait = sending !== null && 'Another decision is on its way';

  return (
    <div
      ref={card}
      role="group"
      aria-label={`Request of ${agent.displayName}`}
      tabIndex={-1}
      data-suggestion-card=""
      data-testid="pending-action-card"
      data-item-id={id}
      className="flex flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-sm text-card-foreground shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <AgentBadge agentName={agent.displayName} userName={actsFor} className="max-w-full" />
        <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={createdAt}>
          {formatRelativeTime(createdAt)}
        </time>
        {askedBy !== null && <AskedBy name={askedBy} />}
        <time className="text-[11px] text-muted-foreground" dateTime={expiresAt}>
          Expires {new Date(expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
        </time>
        {mayReject && (
          <div className="ml-auto flex items-center gap-1">
            <DecisionButtons
              accept={mayApprove ? { label: 'Accept request', testId: 'pending-action-approve', busy: sending === 'approve', onClick: () => void decide('approve') } : null}
              reject={{ label: 'Reject request', testId: 'pending-action-reject', busy: sending === 'reject', onClick: () => void decide('reject') }}
              wait={wait}
            />
          </div>
        )}
      </div>
      <ul className={effects.length > 1 ? 'list-disc pl-5' : undefined}>
        {effects.map((effect, index) => (
          <li key={index} className="whitespace-pre-wrap break-words">
            <VisibleText text={effect} />
          </li>
        ))}
      </ul>
      {action.image !== null && (
        <ReviewImages projectId={projectId} replacedFileId={action.image.replacedFileId} newImagePath={`pending-actions/${encodeURIComponent(id)}/image`} />
      )}
      {!mayApprove && (
        <span className="text-xs text-muted-foreground">
          {actsFor} or a project owner {mayReject ? 'can accept' : 'decides'} this.
        </span>
      )}
      <ReauthenticateDialog
        open={askingPassword}
        onOpenChange={setAskingPassword}
        reason="Accepting this sends commits to the remote repository, so it needs your password from the last few minutes."
        onReauthenticated={() => void decide('approve')}
      />
    </div>
  );
}
