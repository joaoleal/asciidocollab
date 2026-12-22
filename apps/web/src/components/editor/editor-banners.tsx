'use client';

import type { ReactNode } from 'react';
import { VisibleText } from '@/components/review/suggestion-diff-view';
import { Button } from '@/components/ui/button';
import type { AgentFileNotice } from '@/hooks/use-agent-file-notice';
import type { ConnectionState } from '@/hooks/use-collab-document';

interface EditorBannersProperties {
  externalChange: boolean;
  draftContent: string | null;
  onDismissExternalChange: () => void;
  onRestoreDraft: () => void;
  onDiscardDraft: () => void;
  /** Collaboration connection state, when on the collab path; drives the status banner. */
  connectionState?: ConnectionState;
  /** What the banner of a `refused` connection says: why, and when editing returns. */
  refusalNotice?: ReactNode;
  /** True when the editor is read-only because the user is an observer. */
  readOnly?: boolean;
  /** True when this text document has no collaborative backing and is therefore read-only. */
  collabUnavailable?: boolean;
  /**
   * True when that is because of the file itself: every UTF-8 text file up to 4 MB is edited together,
   * and anything else (larger text, another encoding) is kept as a file and shown read-only by design.
   * Saying the collaboration service is unreachable would send its reader looking for a fault that is
   * not there.
   */
  notCoEditableType?: boolean;
  /** A display message when the inline blame gutter's load was refused, or null/undefined for none. */
  blameError?: string | null;
  /** That an agent deleted or moved this file without approval, or null/undefined for none. */
  agentFileNotice?: AgentFileNotice | null;
  /** Puts the agent's notice away. */
  onDismissAgentFileNotice?: () => void;
}

const INFO_CLASS =
  'px-3 py-1 text-xs border-b flex items-center gap-2 bg-[hsl(var(--info-bg))] border-[hsl(var(--info-border))] text-[hsl(var(--info))]';
const WARNING_CLASS =
  'px-3 py-1 text-xs border-b flex items-center gap-2 bg-[hsl(var(--warning-bg))] border-[hsl(var(--warning-border))] text-[hsl(var(--warning))]';

type ConnectionBannerProperties = Pick<
  EditorBannersProperties,
  'connectionState' | 'refusalNotice' | 'readOnly' | 'collabUnavailable' | 'notCoEditableType'
>;

/** The collaboration connection/read-only status strip, or null when nothing to show. */
export function ConnectionBanner({
  connectionState,
  refusalNotice,
  readOnly,
  collabUnavailable,
  notCoEditableType,
}: ConnectionBannerProperties) {
  if (collabUnavailable && notCoEditableType) {
    return (
      <div role="status" data-testid="collab-banner-not-co-editable" className={INFO_CLASS}>
        <span>This file is shown read-only: only UTF-8 text files up to 4 MB are edited here.</span>
      </div>
    );
  }
  if (collabUnavailable) {
    return (
      <div role="status" data-testid="collab-banner-unavailable" className={WARNING_CLASS}>
        <span>Collaboration is unavailable for this document, so it is read-only to prevent conflicting edits. Reload once the collaboration service is reachable.</span>
      </div>
    );
  }
  if (connectionState === 'refused') {
    return (
      <div role="status" data-testid="collab-banner-refused" className={WARNING_CLASS}>
        {refusalNotice ?? <span>This file is read-only for now. Editing returns by itself.</span>}
      </div>
    );
  }
  if (connectionState === 'offline') {
    return (
      <div role="status" data-testid="collab-banner-offline" className={WARNING_CLASS}>
        <span>Editing is unavailable — the collaboration server can’t be reached. This file is read-only; the page keeps trying, and editing returns by itself.</span>
      </div>
    );
  }
  if (connectionState === 'connecting') {
    return (
      <div role="status" data-testid="collab-banner-connecting" className={INFO_CLASS}>
        <span>Connecting to the collaboration server…</span>
      </div>
    );
  }
  if (connectionState === 'reconnecting') {
    return (
      <div role="status" data-testid="collab-banner-reconnecting" className={WARNING_CLASS}>
        <span>Connection lost — reconnecting…</span>
      </div>
    );
  }
  // synced (or no connection state): only show the observer read-only notice, if any.
  if (readOnly) {
    return (
      <div role="status" data-testid="collab-banner-readonly" className={INFO_CLASS}>
        <span>You have read-only (observer) access to this file.</span>
      </div>
    );
  }
  return null;
}

interface DraftBannerProperties {
  onRestore: () => void;
  onDiscard: () => void;
}

/** Offers text that was typed on an earlier visit and never reached the server. Nothing changes until the author chooses. */
export function DraftBanner({ onRestore, onDiscard }: DraftBannerProperties) {
  return (
    <div role="status" className={INFO_CLASS}>
      <span>An unsaved draft was recovered.</span>
      <Button size="compact" variant="outline" tooltip="Puts the unsaved draft back into the editor" onClick={onRestore}>Restore</Button>
      <Button size="compact" variant="outline" tooltip="Deletes the unsaved draft" onClick={onDiscard}>Discard</Button>
    </div>
  );
}

/** Says that an agent deleted or moved the open file without approval; its name is shown as plain text. */
function AgentFileBanner({ notice, onDismiss }: { notice: AgentFileNotice; onDismiss?: () => void }) {
  return (
    <div role="status" data-testid="agent-file-notice" className={WARNING_CLASS}>
      <span>
        {notice.agentName === null ? 'An agent' : <VisibleText text={notice.agentName} />} {notice.change} this file without approval.
      </span>
      {onDismiss && <Button size="compact" variant="outline" onClick={onDismiss}>Dismiss</Button>}
    </div>
  );
}

/** Notification strips rendered above the editor canvas. */
export function EditorBanners({
  externalChange,
  draftContent,
  onDismissExternalChange,
  onRestoreDraft,
  onDiscardDraft,
  connectionState,
  refusalNotice,
  readOnly,
  collabUnavailable,
  notCoEditableType,
  blameError,
  agentFileNotice,
  onDismissAgentFileNotice,
}: EditorBannersProperties) {
  return (
    <>
      <ConnectionBanner
        connectionState={connectionState}
        refusalNotice={refusalNotice}
        readOnly={readOnly}
        collabUnavailable={collabUnavailable}
        notCoEditableType={notCoEditableType}
      />
      {blameError && (
        <div role="status" data-testid="blame-error-banner" className={WARNING_CLASS}>
          <span>{blameError}</span>
        </div>
      )}
      {agentFileNotice && <AgentFileBanner notice={agentFileNotice} onDismiss={onDismissAgentFileNotice} />}
      {externalChange && (
        <div role="status" className={WARNING_CLASS}>
          <span>This file was updated externally.</span>
          <Button size="compact" variant="outline" onClick={onDismissExternalChange}>Dismiss</Button>
        </div>
      )}
      {draftContent !== null && <DraftBanner onRestore={onRestoreDraft} onDiscard={onDiscardDraft} />}
    </>
  );
}
