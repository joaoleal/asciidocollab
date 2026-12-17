'use client';

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/confirmation-dialog';
import { CopyTextButton } from '@/components/editor/copy-text-button';
import { useHeldTexts } from '@/hooks/use-unsent-text';
import { reloadPage } from '@/lib/navigate';
import { discardHeldText, keepOnlySessionsOf, readHeldText, type HeldText } from '@/lib/collab/document-sessions';

interface HeldTextNoticeProperties {
  /** The signed-in user; text of anybody else is given up. */
  userId: string;
}

function explain({ fileName, state, keptForReload }: HeldText): string {
  switch (state) {
    case 'waiting': {
      return `What you typed last in “${fileName}” is not saved yet. It is sent as soon as that is possible; keep this page open.`;
    }
    case 'blocked': {
      return `The server does not accept what you typed last in “${fileName}”. Keep this page open to go on trying, or copy the text.`;
    }
    case 'outdated': {
      return keptForReload === true
        ? `This page is older than the server, which no longer accepts what you typed last in “${fileName}”. This browser keeps the text and offers it again when you open the file after the reload.`
        : `This page is older than the server, which no longer accepts what you typed last in “${fileName}”. Copy the text, reload the page and paste it in again.`;
    }
    case 'deleted': {
      return `“${fileName}” was deleted before what you typed last in it was saved. Copy the text if you still need it.`;
    }
  }
}

/**
 * Tells about typed text that no open editor shows and that the server does not have: after a file switch
 * or leaving a project without a connection, nothing else on the page would. Shows nothing otherwise.
 */
export function HeldTextNotice({ userId }: HeldTextNoticeProperties) {
  const heldTexts = useHeldTexts();
  const [discarding, setDiscarding] = useState<HeldText | null>(null);

  useEffect(() => {
    keepOnlySessionsOf(userId);
  }, [userId]);

  if (heldTexts === null || heldTexts.length === 0) return null;
  return (
    <div role="status" data-testid="held-text-notice" className="shrink-0 border-b border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]">
      {heldTexts.map((held) => (
        <div key={held.id} className="flex flex-wrap items-center gap-2 px-6 py-2 text-sm">
          <span>{explain(held)}</span>
          {held.state !== 'waiting' && <CopyTextButton getText={() => readHeldText(held.id)} />}
          {held.state === 'outdated' && (
            <Button size="compact" variant="outline" onClick={reloadPage}>Reload page</Button>
          )}
          {(held.state === 'blocked' || held.state === 'outdated') && (
            <Button size="compact" variant="outline" onClick={() => setDiscarding(held)}>Discard text</Button>
          )}
          {held.state === 'deleted' && (
            <Button size="compact" variant="outline" onClick={() => discardHeldText(held.id)}>Dismiss</Button>
          )}
        </div>
      ))}
      <ConfirmationDialog
        open={discarding !== null}
        onOpenChange={(open) => { if (!open) setDiscarding(null); }}
        icon={Trash2}
        tone="destructive"
        title="Discard unsaved text?"
        description={`What you typed last in “${discarding?.fileName ?? ''}” has not reached the server.`}
        risk="It is lost for good."
        confirmLabel="Discard text"
        onConfirm={() => {
          if (discarding) discardHeldText(discarding.id);
          setDiscarding(null);
        }}
      />
    </div>
  );
}
