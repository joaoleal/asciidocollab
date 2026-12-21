'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { INVISIBLE_CHAR_CLASS, splitInvisible } from '@/lib/codemirror/invisible-char-marks';
import {
  createBlockDiff,
  describeSize,
  diffPieces,
  INLINE_CHANGE_MAX_LINES,
  isLongChange,
  type BlockDiff,
  type TextChange,
} from '@/lib/review/suggestion-diff';
import { splitLineUnits } from '@/lib/git/three-way-merge';
import { cn } from '@/lib/utilities';

const REMOVED = 'rounded-sm bg-[hsl(var(--diff-removed)/0.22)] line-through decoration-[hsl(var(--diff-removed))]';
const ADDED = 'rounded-sm bg-[hsl(var(--diff-added)/0.24)] no-underline shadow-[inset_0_-1.5px_0_hsl(var(--diff-added))]';
const TEXT = 'whitespace-pre-wrap break-words font-mono text-xs';

/**
 * Shows untrusted text as it is, with characters nobody can see drawn by name.
 *
 * @param props - What to draw.
 * @param props.text - The characters to show; never read as HTML.
 * @returns Plain runs, with a named mark for each invisible character.
 */
export function VisibleText({ text }: { text: string }) {
  return splitInvisible(text).map(({ text: characters, mark }, index) =>
    mark === null ? (
      <Fragment key={index}>{characters}</Fragment>
    ) : (
      <span key={index} role="img" aria-label={mark.title} title={mark.title} className={INVISIBLE_CHAR_CLASS}>
        {mark.label}
      </span>
    ),
  );
}

/** A change short enough to read in one go: kept, struck and added words in a row. */
function ShortChange({ change }: { change: TextChange }) {
  const pieces = useMemo(() => diffPieces(change), [change]);
  return (
    <p className={TEXT} data-testid="suggestion-diff">
      {pieces.map(({ kind, text }, index) => {
        if (kind === 'removed') return <del key={index} className={REMOVED}><VisibleText text={text} /></del>;
        if (kind === 'added') return <ins key={index} className={ADDED}><VisibleText text={text} /></ins>;
        return <VisibleText key={index} text={text} />;
      })}
    </p>
  );
}

/** One block of a long change, whose changed words are looked for when it is first seen. */
function LazyBlock({ diff, side, index }: { diff: BlockDiff; side: keyof TextChange; index: number }) {
  const element = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (element.current === null || typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      setSeen(true);
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, []);

  const text = diff.blocks[side][index].text;
  const words = seen ? diff.changedWords(side, index) : [];
  return (
    <div ref={element} className={TEXT}>
      {words.map(({ from, to }, word) => (
        <Fragment key={from}>
          <VisibleText text={text.slice(words[word - 1]?.to ?? 0, from)} />
          <span className={side === 'before' ? REMOVED : ADDED}>
            <VisibleText text={text.slice(from, to)} />
          </span>
        </Fragment>
      ))}
      <VisibleText text={text.slice(words.at(-1)?.to ?? 0)} />
    </div>
  );
}

/** A long change: its size and first lines, or all of it, old text above the new. */
function LongChange({ change }: { change: TextChange }) {
  const [open, setOpen] = useState(false);
  const diff = useMemo(() => createBlockDiff(change), [change]);
  const main = change.after === '' ? 'before' : 'after';
  const first = splitLineUnits(change[main]).slice(0, INLINE_CHANGE_MAX_LINES).join('').trimEnd();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span>{describeSize(change)}</span>
        <Button size="compact" variant="ghost" layout="end" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? 'Show less' : 'Show all'}
        </Button>
      </div>
      {open ? (
        <div className="flex max-h-80 flex-col gap-2 overflow-y-auto" tabIndex={0} role="region" aria-label="The whole change">
          {(['before', 'after'] as const).map(
            (side) =>
              change[side] !== '' && (
                <div key={side} role="group" aria-label={side === 'before' ? 'Old text' : 'Suggested text'} className={cn('border-l-2 pl-2', side === 'before' ? 'border-[hsl(var(--diff-removed))]' : 'border-[hsl(var(--diff-added))]')}>
                  {diff.blocks[side].map((block, index) => (
                    <LazyBlock key={block.from} diff={diff} side={side} index={index} />
                  ))}
                </div>
              ),
          )}
        </div>
      ) : (
        <p className={cn(TEXT, 'border-l-2 pl-2', main === 'before' ? 'border-[hsl(var(--diff-removed))]' : 'border-[hsl(var(--diff-added))]')} data-testid="suggestion-diff">
          <VisibleText text={first} />
          <span aria-hidden="true"> …</span>
        </p>
      )}
    </div>
  );
}

/**
 * Shows what a suggestion changes: words struck and added for a small change, the size and first lines
 * for one over three lines until it is opened.
 *
 * @param props - The change.
 * @param props.change - The text before and after.
 * @returns The change, readable on a narrow card.
 */
export function SuggestionDiffView({ change }: { change: TextChange }) {
  return isLongChange(change) ? <LongChange change={change} /> : <ShortChange change={change} />;
}
