'use client';

import { Avatar } from '@/components/avatar';

/** Shown for a commit whose author is no member and whose git identity carries no name either. */
const UNKNOWN_AUTHOR_LABEL = 'Unknown author';

/** Props for {@link CommitAuthor}. */
export interface CommitAuthorProperties {
  /** The member's display name, when the commit's author maps to a currently-listed member. */
  memberDisplayName?: string;
  /** The author name git recorded on the commit (empty when it carries none). */
  authorName: string;
}

/**
 * A commit's author as a history or preview row shows it. A member is shown with the same DiceBear
 * identity (via the shared `Avatar`) used elsewhere, seeded from their display name since a commit
 * carries no `avatarKey`. Anyone else — a teammate pushing from their own machine, imported history —
 * is named by the author name git recorded, beside a neutral initial; only a commit with no recorded
 * name at all reads "Unknown author".
 *
 * @param properties - The resolved member name, if any, and the recorded author name.
 * @returns The avatar (or neutral initial) and the author's name.
 */
export function CommitAuthor({ memberDisplayName, authorName }: CommitAuthorProperties) {
  if (memberDisplayName !== undefined) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Avatar avatarKey={null} displayName={memberDisplayName} size={20} />
        <span className="truncate">{memberDisplayName}</span>
      </span>
    );
  }
  const recorded = authorName.trim();
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold uppercase text-muted-foreground"
      >
        {recorded.length > 0 ? recorded.charAt(0) : '—'}
      </span>
      <span className="truncate">{recorded.length > 0 ? recorded : UNKNOWN_AUTHOR_LABEL}</span>
    </span>
  );
}
