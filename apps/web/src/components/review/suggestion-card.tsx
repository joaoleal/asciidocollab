'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, FilePlus, FileText, MessageSquareX } from 'lucide-react';
import type { ReviewItemDto, SuggestionDto } from '@asciidocollab/shared';
import { AgentBadge } from '@/components/agents/agent-badge';
import { Button, IconButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pressable } from '@/components/ui/pressable';
import { formatRelativeTime } from '@/lib/format-relative-time';
import { changeOf } from '@/lib/review/suggestion-diff';
import { cn } from '@/lib/utilities';
import { AskedBy } from './asked-by';
import { DecisionButtons } from './decision-buttons';
import { focusNeighbour } from './focus-neighbour';
import { ReviewImages } from './review-images';
import { AgentRequests, ItemHeader } from './thread-card';
import { useSuggestionDecisions } from './suggestion-decisions';
import { SuggestionDiffView, VisibleText } from './suggestion-diff-view';

/** Longest reason a rejection may carry, in characters; the server refuses a longer one. */
const REASON_MAX_LEN = 1000;

/** Properties for {@link SuggestionCard}. */
export interface SuggestionCardProperties {
  /** The suggestion. */
  suggestion: SuggestionDto;
  /**
   * The text now at the suggestion's place, where that is known: in the open document, or from the
   * accept that found it outdated. Null when the place is gone, undefined when nobody knows.
   */
  currentText?: string | null;
  /** The comment or task it answers, where that is on the same list. */
  answers?: { id: string; body: string };
  /** What was replied to it, oldest first. */
  replies?: readonly ReviewItemDto[];
  /** Names the file and line, on a list that spans files. */
  showFile?: boolean;
  /** Whether it is the item pointed at, here or in the editor. */
  hovered?: boolean;
  /** Whether it is the selected item. */
  active?: boolean;
  /**
   * Tells which item is pointed at.
   *
   * @param id - The suggestion, or null when the pointer leaves it.
   */
  onHover?: (id: string | null) => void;
  /**
   * Tells which item was selected.
   *
   * @param id - The suggestion, or the comment it answers.
   */
  onSelect?: (id: string) => void;
}

/** Who made the suggestion, and who asked for it. */
function Origin({ suggestion }: { suggestion: SuggestionDto }) {
  const { author, actsFor, askedBy, createdAt } = suggestion;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {author.kind === 'agent' ? (
        <AgentBadge agentName={author.displayName} userName={actsFor ?? 'a member'} className="max-w-full" />
      ) : (
        <span className="truncate text-xs font-semibold text-foreground">{author.displayName}</span>
      )}
      <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={createdAt}>
        {formatRelativeTime(createdAt)}
      </time>
      {askedBy !== null && <AskedBy name={askedBy} />}
    </div>
  );
}

/** Says why the suggestion no longer applies, and shows what stands at its place now. */
function OutdatedText({ currentText, expected }: { currentText: string | null | undefined; expected: string }) {
  const unchanged = currentText === expected;
  return (
    <div className="flex flex-col gap-1 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-xs" data-testid="suggestion-outdated">
      <span className="inline-flex items-center gap-1 font-medium text-[hsl(var(--warning))]">
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
        {unchanged ? 'Outdated: it waited too long, or accepting it did not finish.' : 'Outdated: the text changed since this was suggested.'}
      </span>
      {currentText === undefined && <span className="text-muted-foreground">Open the file to see the text as it is now.</span>}
      {currentText === null && <span className="text-muted-foreground">The text it changes is no longer in the file.</span>}
      {typeof currentText === 'string' && !unchanged && (
        <>
          <span className="text-muted-foreground">Now:</span>
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono" data-testid="suggestion-current">
            <VisibleText text={currentText} />
          </p>
        </>
      )}
    </div>
  );
}

/** Operations that change a whole file rather than a passage of text. */
const WHOLE_FILE_OPERATIONS: ReadonlySet<SuggestionDto['op']> = new Set(['CREATE_FILE', 'ADD_BINARY', 'REPLACE_BINARY']);

/** Says why a whole-file suggestion no longer applies; there is no passage whose text could be shown. */
function OutdatedFile() {
  return (
    <div className="rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-xs" data-testid="suggestion-outdated">
      <span className="inline-flex items-center gap-1 font-medium text-[hsl(var(--warning))]">
        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
        Outdated: the file changed, its path was taken, or the new content expired.
      </span>
    </div>
  );
}

/**
 * Shows what a whole-file suggestion writes: the path, with every character visible since an agent chose
 * it, then a new text file's text, or the new image beside the one it replaces. Nothing is written to the
 * file until somebody accepts.
 */
function FileChange({ suggestion, projectId, change }: { suggestion: SuggestionDto; projectId: string; change: ReturnType<typeof changeOf> }) {
  const { id, op, filePath, image } = suggestion;
  let content = <SuggestionDiffView change={change} />;
  if (op !== 'CREATE_FILE') {
    content =
      image === null ? (
        <span className="text-xs text-muted-foreground">Not an image, so there is nothing to show.</span>
      ) : (
        <ReviewImages projectId={projectId} replacedFileId={image.replacedFileId} newImagePath={`suggestions/${encodeURIComponent(id)}/image`} />
      );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="inline-flex min-w-0 items-center gap-1 text-xs">
        <FilePlus className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="shrink-0 font-medium">{op === 'REPLACE_BINARY' ? 'New content for' : 'New file'}</span>
        <span className="min-w-0 break-all font-mono" data-testid="suggestion-file-path">
          {filePath === null ? 'a file that was deleted' : <VisibleText text={filePath} />}
        </span>
      </span>
      {content}
    </div>
  );
}

/**
 * A suggested change on the comment rail, in the detached tray and in the project's review list: who
 * suggests it and why, the change itself, and Accept and Reject for people who may edit. Names, reasons
 * and text come from agents and people alike and are shown as plain text.
 *
 * @param props - The suggestion and what is known about its place.
 * @returns The change with its author, reason and place, and the decisions its reader may take.
 */
export function SuggestionCard({ suggestion, currentText: textInDocument, answers, replies = [], showFile = false, hovered = false, active = false, onHover, onSelect }: SuggestionCardProperties) {
  const { projectId, canDecide, busy, accept, reject, currentTexts } = useSuggestionDecisions();
  const { id, proposal, rationale, outcome, filePath, line, author } = suggestion;
  const change = useMemo(() => changeOf(suggestion), [suggestion]);
  const wholeFile = WHOLE_FILE_OPERATIONS.has(suggestion.op);
  const [reason, setReason] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  // Without the open document, the accept that found it outdated still said what stands there.
  const currentText = textInDocument === undefined ? currentTexts.get(id) : textInDocument;
  const outdated = outcome === 'OUTDATED' || (currentText !== undefined && currentText !== change.before);
  const accepting = outcome === 'ACCEPTING';
  const wait = accepting ? 'Somebody is accepting this suggestion' : busy && 'Another decision is on its way';
  const canAccept = outcome === 'OPEN' && !outdated;

  // The same rule as for a comment card: a hover that settles brings the card into view.
  useEffect(() => {
    if (!hovered) return;
    const timer = setTimeout(() => card.current?.scrollIntoView?.({ block: 'nearest' }), 150);
    return () => clearTimeout(timer);
  }, [hovered]);

  const decide = (run: () => Promise<void>) => {
    focusNeighbour(card.current);
    void run();
  };

  // A list across files is wide enough for the buttons beside the author; the narrow rail keeps them last.
  const decisions = canDecide && (
    <div className={cn('flex items-center gap-1', showFile && 'ml-auto')} onClick={(event) => event.stopPropagation()}>
      <DecisionButtons
        accept={canAccept || accepting ? { label: 'Accept suggestion', testId: 'suggestion-accept', onClick: () => decide(() => accept([suggestion])) } : null}
        reject={{ label: 'Reject suggestion', testId: 'suggestion-reject', onClick: () => decide(() => reject([suggestion])) }}
        wait={wait}
      />
      {author.kind === 'agent' && (
        <IconButton
          size="compact"
          variant="outline"
          label="Reject with a reason"
          icon={<MessageSquareX />}
          aria-expanded={reason !== null}
          data-testid="suggestion-reject-why"
          onClick={() => setReason((written) => (written === null ? '' : null))}
        />
      )}
    </div>
  );

  return (
    <div
      ref={card}
      role="group"
      aria-label={`Suggestion of ${author.displayName}`}
      tabIndex={-1}
      data-suggestion-card=""
      data-testid="suggestion-card"
      data-item-id={id}
      data-hovered={hovered || undefined}
      data-active={active || undefined}
      onMouseEnter={() => onHover?.(id)}
      onMouseLeave={() => onHover?.(null)}
      onClick={() => onSelect?.(id)}
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border bg-card p-2.5 text-card-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        hovered && 'border-primary bg-primary/5',
        active && 'border-primary ring-1 ring-primary/40',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Origin suggestion={suggestion} />
        {showFile && decisions}
      </div>
      {answers !== undefined && (
        <Pressable
          className="truncate rounded-sm text-left text-xs text-muted-foreground underline-offset-2 hover:underline"
          onClick={(event) => {
            event.stopPropagation();
            onSelect?.(answers.id);
          }}
        >
          Answers “{answers.body}”
        </Pressable>
      )}
      {showFile && !wholeFile && (
        <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {filePath ?? 'The file was deleted'}
            {filePath !== null && line !== null && `, line ${line}`}
          </span>
        </span>
      )}
      {proposal !== null && (
        <p className="break-words text-xs font-medium" data-testid="suggestion-proposal">
          <VisibleText text={proposal.title.text} />
        </p>
      )}
      {wholeFile ? <FileChange suggestion={suggestion} projectId={projectId} change={change} /> : <SuggestionDiffView change={change} />}
      {outdated && (wholeFile ? <OutdatedFile /> : <OutdatedText currentText={currentText} expected={change.before} />)}
      <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground empty:hidden" data-testid="suggestion-rationale">
        <VisibleText text={(rationale ?? proposal?.rationale)?.text ?? ''} />
      </p>
      {replies.length > 0 && (
        <ul aria-label="Replies" className="flex flex-col gap-1.5 border-l border-border pl-2.5">
          {replies.map((reply) => (
            <li key={reply.id} className="flex flex-col gap-1">
              <ItemHeader item={reply} />
              <p className="whitespace-pre-wrap break-words text-xs text-foreground">
                <VisibleText text={reply.body} />
              </p>
              <AgentRequests item={reply} />
            </li>
          ))}
        </ul>
      )}
      {!showFile && decisions}
      {reason !== null && (
        <form
          className="flex w-full items-center gap-1"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            if (wait === false) decide(() => reject([suggestion], reason));
          }}
        >
          <Input
            autoFocus
            aria-label="Reason for the agent"
            placeholder="Why not? The agent reads this."
            className="h-6 px-2 text-xs"
            maxLength={REASON_MAX_LEN}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              setReason(null);
            }}
          />
          <Button size="compact" type="submit" variant="outline" disabledReason={wait}>
            Reject
          </Button>
        </form>
      )}
    </div>
  );
}
