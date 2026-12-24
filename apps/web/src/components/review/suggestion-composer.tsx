'use client';

import { useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import type { CreateSuggestionInput } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { suggestionsApi } from '@/lib/api/suggestions';

/** Longest reason of a suggestion, in characters; the server refuses a longer one. */
const RATIONALE_MAX_LEN = 4000;

const FIELD =
  'w-full resize-y rounded-md border border-input bg-background px-2.5 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/** The passage a person wants to change. */
export interface SuggestionTarget {
  /** The file it is in. */
  fileId: string;
  /** Its place and its complete text. */
  anchor: CreateSuggestionInput['anchor'];
}

/** Properties for {@link SuggestionComposer}. */
export interface SuggestionComposerProperties {
  /** The project of the file. */
  projectId: string;
  /** The selected passage. */
  target: SuggestionTarget;
  /** Called once the suggestion is stored. */
  onSubmitted: () => void;
  /** Called when the person gives up. */
  onCancel: () => void;
}

/**
 * Writes a suggestion for a selected passage: the passage, ready to be changed, and an optional reason.
 * An empty text suggests deleting the passage.
 *
 * @param props - The passage and what follows.
 * @returns The form.
 */
export function SuggestionComposer({ projectId, target, onSubmitted, onCancel }: SuggestionComposerProperties) {
  const { fileId, anchor } = target;
  const [text, setText] = useState(anchor.quote.exact);
  const [rationale, setRationale] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged = text === anchor.quote.exact;

  const submit = async (event: SyntheticEvent) => {
    event.preventDefault();
    if (unchanged || sending) return;
    setSending(true);
    setError(null);
    try {
      const why = rationale.trim();
      await suggestionsApi.create(projectId, { fileId, anchor, text, ...(why === '' ? {} : { rationale: why }) });
      onSubmitted();
    } catch (error_) {
      setError(error_ instanceof Error && error_.message !== '' ? error_.message : 'Could not send the suggestion.');
      setSending(false);
    }
  };

  const handleKey = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void submit(event);
    else if (event.key === 'Escape') onCancel();
  };

  return (
    <form className="flex flex-col gap-1.5" data-testid="suggestion-composer" onSubmit={(event) => void submit(event)} onKeyDown={handleKey}>
      <textarea aria-label="Suggested text" autoFocus rows={4} value={text} onChange={(event) => setText(event.target.value)} className={`${FIELD} font-mono`} />
      <textarea
        aria-label="Reason (optional)"
        placeholder="Why? (optional)"
        rows={2}
        maxLength={RATIONALE_MAX_LEN}
        value={rationale}
        onChange={(event) => setRationale(event.target.value)}
        className={FIELD}
      />
      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-1">
        <Button size="compact" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="compact" type="submit" busy={sending} disabledReason={unchanged && 'Change the text first'} data-testid="suggestion-composer-submit">
          {text === '' ? 'Suggest deleting it' : 'Suggest change'}
        </Button>
      </div>
    </form>
  );
}
