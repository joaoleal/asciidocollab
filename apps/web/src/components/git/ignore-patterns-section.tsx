'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { getGitIgnorePatterns, saveGitIgnorePatterns } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

/** The patterns field's id, so its label and help text can point at it. */
const PATTERNS_FIELD_ID = 'git-ignore-patterns';
const PATTERNS_HELP_ID = 'git-ignore-patterns-help';

/** Where the read of the saved patterns stands. */
type PatternsLoad = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; saved: string };

/** What the last save did, shown under the field until the text changes again. */
type SaveOutcome = { state: 'idle' } | { state: 'saving' } | { state: 'saved' } | { state: 'failed'; message: string };

/** Props for {@link IgnorePatternsSection}. */
export interface IgnorePatternsSectionProperties {
  /** The project whose added ignore patterns this section edits. */
  projectId: string;
  /**
   * Told whether the field holds text that has not been saved, so leaving the section can ask first.
   *
   * @param dirty - True while the field differs from the saved patterns.
   */
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Turns a failed save into the sentence shown under the field: the server's own words for a refusal
 * it explains (a text that is too long), a generic sentence for anything else.
 */
function describeSaveFailure(caught: unknown): string {
  if (caught instanceof ApiError && caught.status === 400) return caught.message;
  return 'The ignore patterns could not be saved. Try again.';
}

/**
 * The project settings' "Ignored files" editor: the patterns the owner adds to the project's
 * `.gitignore`, one per line in `.gitignore` syntax. The internal entries the app always keeps out of
 * the repository are not shown and cannot be removed here. A save stores the text on the project;
 * the git worker writes it into `.gitignore` the next time it reads the project's status, so the
 * changed `.gitignore` then shows up as a change to commit like any other.
 */
export function IgnorePatternsSection({ projectId, onDirtyChange }: IgnorePatternsSectionProperties) {
  const [load, setLoad] = useState<PatternsLoad>({ state: 'loading' });
  const [text, setText] = useState('');
  const [outcome, setOutcome] = useState<SaveOutcome>({ state: 'idle' });

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const readPatterns = useCallback(() => {
    setLoad({ state: 'loading' });
    getGitIgnorePatterns(projectId)
      .then((patterns) => {
        if (!onScreen.current) return;
        setLoad({ state: 'loaded', saved: patterns ?? '' });
        setText(patterns ?? '');
      })
      .catch(() => {
        if (onScreen.current) setLoad({ state: 'failed' });
      });
  }, [projectId]);

  useEffect(() => {
    readPatterns();
  }, [readPatterns]);

  const dirty = load.state === 'loaded' && text !== load.saved;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const save = () => {
    setOutcome({ state: 'saving' });
    saveGitIgnorePatterns(projectId, text.trim().length === 0 ? null : text)
      .then((stored) => {
        if (!onScreen.current) return;
        setLoad({ state: 'loaded', saved: stored ?? '' });
        setText(stored ?? '');
        setOutcome({ state: 'saved' });
      })
      .catch((error: unknown) => {
        if (onScreen.current) setOutcome({ state: 'failed', message: describeSaveFailure(error) });
      });
  };

  if (load.state === 'loading') {
    return <p className="text-sm text-muted-foreground">Loading ignore patterns…</p>;
  }

  if (load.state === 'failed') {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">
          Couldn&apos;t load the ignore patterns.
        </p>
        <Button variant="outline" onClick={readPatterns}>
          Try again
        </Button>
      </div>
    );
  }

  const saving = outcome.state === 'saving';

  return (
    <div className="space-y-2">
      <Label htmlFor={PATTERNS_FIELD_ID}>Ignored files</Label>
      <p id={PATTERNS_HELP_ID} className="text-xs text-muted-foreground">
        One pattern per line, written as in a .gitignore file (for example <code>build/</code> or{' '}
        <code>*.log</code>). Matching files are never committed. They are added to the project&apos;s .gitignore,
        which then shows up as a change to commit.
      </p>
      <textarea
        id={PATTERNS_FIELD_ID}
        aria-describedby={PATTERNS_HELP_ID}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          if (outcome.state !== 'saving') setOutcome({ state: 'idle' });
        }}
        rows={5}
        spellCheck={false}
        disabled={saving}
        className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="flex items-center gap-3">
        <Button icon={<Save />} onClick={save} busy={saving} disabledReason={!dirty && !saving && 'Nothing has changed'}>
          Save ignore patterns
        </Button>
        {outcome.state === 'saved' && (
          <p role="status" className="text-sm text-muted-foreground">
            Ignore patterns saved.
          </p>
        )}
        {outcome.state === 'failed' && (
          <p role="alert" className="text-sm text-destructive">
            {outcome.message}
          </p>
        )}
      </div>
    </div>
  );
}
