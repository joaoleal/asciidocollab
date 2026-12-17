'use client';

import type { EditorView } from '@codemirror/view';
import type * as Y from 'yjs';
import { Button } from '@/components/ui/button';
import { CopyTextButton } from '@/components/editor/copy-text-button';
import { INFO_CLASS } from '@/components/editor/editor-banners';
import { useOfferedOutdatedPageText } from '@/hooks/use-unsent-text';
import { forgetOfferedOutdatedPageText } from '@/lib/collab/document-sessions';

interface OutdatedPageTextOfferProperties {
  /** The shared document of the open editor. */
  doc: Y.Doc;
  /** Reads the editor the text is restored into; null while there is none. */
  getView: () => EditorView | null;
  /** Whether this person may change the file; nothing is offered to anybody else. */
  canEdit: boolean;
}

/**
 * Offers text that an earlier page, refused by the server as outdated, could not deliver. The file may
 * have changed since, so nothing happens until its author chooses: restoring puts the text in place of
 * the present one as an ordinary edit, which can be undone.
 */
export function OutdatedPageTextOffer({ doc, getView, canEdit }: OutdatedPageTextOfferProperties) {
  const text = useOfferedOutdatedPageText(doc);
  if (text === null || !canEdit) return null;

  const restore = (): void => {
    const view = getView();
    if (view === null) return;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    forgetOfferedOutdatedPageText(doc, text);
  };

  return (
    <div role="status" className={INFO_CLASS}>
      <span>
        Text you typed in this file before the page was reloaded was not saved. Restoring it replaces what
        the file holds now, which may have changed since.
      </span>
      <Button size="compact" variant="outline" tooltip="Puts the unsaved text in place of the present text" onClick={restore}>
        Restore
      </Button>
      <CopyTextButton getText={() => text} />
      <Button size="compact" variant="outline" tooltip="Deletes the unsaved text" onClick={() => forgetOfferedOutdatedPageText(doc, text)}>
        Discard
      </Button>
    </div>
  );
}
