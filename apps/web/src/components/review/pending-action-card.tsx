'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import { Check, X } from 'lucide-react';
import type { PendingActionDecisionDto, PendingActionDto } from '@asciidocollab/shared';
import { AgentBadge } from '@/components/agents/agent-badge';
import { agentFailureMessage } from '@/components/agents/agent-failure-message';
import { ReauthenticateDialog } from '@/components/agents/reauthenticate-dialog';
import { IconButton } from '@/components/ui/button';
import { API_BASE_URL } from '@/lib/api/base-url';
import { pendingActionsApi } from '@/lib/api/pending-actions';
import { ApiError } from '@/lib/api/transport';
import { formatRelativeTime } from '@/lib/format-relative-time';
import { AskedBy } from './asked-by';
import { focusNeighbour } from './focus-neighbour';
import { VisibleText } from './suggestion-diff-view';

/** What came of a decision, for the list the card is on: the card itself goes away. */
export interface PendingActionNotice {
  /** The sentence to show. */
  text: string;
  /** Whether nothing was decided, or an approved change was not made. */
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
  if (state === 'APPLIED') return { text: 'Approved. The change is made.', failed: false };
  return { text: `Approved, but it was not made: ${failureReason ?? 'nobody knows why.'}`, failed: true };
}

/** Whether an approval was refused only because the password must be entered again first. */
function needsPassword(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && error.code === 'reauth_required';
}

/**
 * Shows the image a request would add, beside the one it replaces. Both come from the API's served
 * addresses, which send them unchanged with a sandbox for SVG; an image element never runs an SVG's script.
 */
function RequestImages({ action }: { action: PendingActionDto }) {
  const { image, projectId, id } = action;
  if (image === null) return null;
  const project = encodeURIComponent(projectId);
  const pictures = [
    ...(image.replacedFileId === null
      ? []
      : [{ label: 'Current image', src: `${API_BASE_URL}/projects/${project}/assets/${encodeURIComponent(image.replacedFileId)}` }]),
    { label: 'New image', src: `${API_BASE_URL}/projects/${project}/pending-actions/${encodeURIComponent(id)}/image` },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {pictures.map(({ label, src }) => (
        <figure key={label} className="flex min-w-0 flex-col gap-1">
          <Image
            src={src}
            alt={label}
            unoptimized
            width={320}
            height={160}
            crossOrigin="use-credentials"
            className="h-40 w-full rounded border bg-muted object-contain"
          />
          <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
        </figure>
      ))}
    </div>
  );
}

/**
 * What an agent asks a person to approve, in the project's review list: who asks and for whom, every
 * effect with its whole text, a tick for the agent's user and project owners, and a cross for every editor.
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
      notice = { text: agentFailureMessage(error, `${decision} the request`), failed: true };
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
      </div>
      <ul className="list-disc pl-5">
        {effects.map((effect, index) => (
          <li key={index} className="whitespace-pre-wrap break-words">
            <VisibleText text={effect} />
          </li>
        ))}
      </ul>
      <RequestImages action={action} />
      <span className="text-xs text-muted-foreground">Expires {new Date(expiresAt).toLocaleString()}</span>
      {mayReject && (
        <div className="flex items-center gap-1">
          {mayApprove && (
            <IconButton
              size="compact"
              variant="outline"
              label="Approve request"
              icon={<Check />}
              busy={sending === 'approve'}
              disabledReason={sending === 'approve' ? false : wait}
              data-testid="pending-action-approve"
              onClick={() => void decide('approve')}
            />
          )}
          <IconButton
            size="compact"
            variant="outline"
            label="Reject request"
            icon={<X />}
            busy={sending === 'reject'}
            disabledReason={sending === 'reject' ? false : wait}
            data-testid="pending-action-reject"
            onClick={() => void decide('reject')}
          />
        </div>
      )}
      {!mayApprove && (
        <span className="text-xs text-muted-foreground">
          {actsFor} or a project owner {mayReject ? 'can approve' : 'decides'} this.
        </span>
      )}
      <ReauthenticateDialog open={askingPassword} onOpenChange={setAskingPassword} onReauthenticated={() => void decide('approve')} />
    </div>
  );
}
