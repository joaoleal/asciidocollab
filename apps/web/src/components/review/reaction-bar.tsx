'use client';

import { useEffect, useState } from 'react';
import { SmilePlus } from 'lucide-react';
import { REACTION_EMOJI_ALLOWLIST, type ReactionSummaryDto } from '@asciidocollab/shared';
import { reactToItem } from '@/lib/api/review';
import { Button, IconButton } from '@/components/ui/button';
import { Pressable } from '@/components/ui/pressable';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** Properties for {@link ReactionBar}. */
export interface ReactionBarProperties {
  /** The owning project id (tenant key for the mutation). */
  projectId: string;
  /** The review item the reactions belong to. */
  itemId: string;
  /** The current per-emoji reaction summaries for the item. */
  reactions: ReactionSummaryDto[];
  /** When true, reactions render as read-only chips with no toggle affordance. */
  readOnly?: boolean;
  /**
   * Called with the server's updated summaries after a successful toggle.
   *
   * @param reactions - The item's reaction summaries as returned by the server.
   */
  onChanged?: (reactions: ReactionSummaryDto[]) => void;
}

/**
 * Renders an item's emoji reactions as compact chips (emoji + count, highlighted
 * when the caller has reacted) and — unless {@link ReactionBarProperties.readOnly} — an
 * "add reaction" popover listing the {@link REACTION_EMOJI_ALLOWLIST}. Clicking a
 * chip or an allowlist emoji toggles the caller's reaction via {@link reactToItem};
 * the returned summaries replace the local copy and are forwarded to `onChanged`.
 */
export function ReactionBar({ projectId, itemId, reactions, readOnly = false, onChanged }: ReactionBarProperties) {
  // Local, optimistically-replaced copy so a toggle updates immediately without a full refetch.
  const [summaries, setSummaries] = useState<ReactionSummaryDto[]>(reactions);
  const [pending, setPending] = useState(false);

  // Keep in sync when the parent supplies fresh summaries (e.g. after an SSE refetch).
  useEffect(() => {
    setSummaries(reactions);
  }, [reactions]);

  const toggle = async (emoji: string) => {
    if (readOnly || pending) return;
    setPending(true);
    try {
      const updated = await reactToItem(projectId, itemId, { emoji });
      setSummaries(updated);
      onChanged?.(updated);
    } catch {
      // Leave the existing summaries in place; a later refetch reconciles.
    } finally {
      setPending(false);
    }
  };

  const active = summaries.filter((summary) => summary.count > 0);

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="reaction-bar">
      {active.map((summary) => (
        <Button
          key={summary.emoji}
          size="compact"
          variant="outline"
          pressed={summary.reactedByMe}
          disabledReason={readOnly && 'You can read reactions here, not add them'}
          busy={pending}
          tooltip={summary.reactedByMe ? 'Remove your reaction' : 'React with this too'}
          onClick={() => void toggle(summary.emoji)}
          aria-label={`${summary.emoji} ${summary.count}`}
          data-testid={`review-reaction-${summary.emoji}`}
        >
          <span aria-hidden="true">{summary.emoji}</span>
          <span className="tabular-nums">{summary.count}</span>
        </Button>
      ))}

      {!readOnly && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton size="compact" label="Add reaction" icon={<SmilePlus />} opens="menu" busy={pending} data-testid="review-add-reaction" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto">
            <div className="grid grid-cols-6 gap-0.5 p-0.5">
              {REACTION_EMOJI_ALLOWLIST.map((emoji) => (
                <Pressable
                  key={emoji}
                  aria-label={`React with ${emoji}`}
                  data-testid={`review-react-${emoji}`}
                  onClick={() => void toggle(emoji)}
                  className="flex h-7 w-7 items-center justify-center rounded-sm text-base transition-colors hover:bg-accent"
                >
                  <span aria-hidden="true">{emoji}</span>
                </Pressable>
              ))}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
