'use client';

import { Avatar } from '@/components/avatar';
import { formatRelativeTime } from '@/lib/format-relative-time';

/** Shown for a commit whose author is no member and whose git identity carries no name either. */
const UNKNOWN_AUTHOR_LABEL = 'Unknown author';

/**
 * The author's name, wherever a commit's author is shown (history, previews, the commit view): the
 * foreground colour at normal weight, so it never reads like the muted date beside it.
 */
export const COMMIT_AUTHOR_NAME_CLASS = 'truncate text-xs text-foreground';

/**
 * A commit's date, wherever one is shown — history, previews, the commit view and the blame gutter:
 * smaller than the author's name, muted and with fixed-width digits, so the two never look alike.
 */
export const COMMIT_DATE_CLASS = 'shrink-0 text-[11px] tabular-nums text-muted-foreground';

/** Props for {@link CommitAuthor}. */
export interface CommitAuthorProperties {
  /** The member's display name, when the commit's author maps to a currently-listed member. */
  memberDisplayName?: string;
  /** The avatar the member configured (`style` or `style:variant`); omitted or null for the default style. */
  memberAvatarKey?: string | null;
  /** The author name git recorded on the commit (empty when it carries none). */
  authorName: string;
}

/**
 * A commit's author as a history row, a preview row or the commit view's header shows it. A member
 * is drawn with the avatar they configured (via the shared `Avatar`, seeded by their display name)
 * — the same one their presence marker and review comments show. Anyone else — a teammate pushing
 * from their own machine, imported history — is named by the author name git recorded, beside a
 * neutral initial; only a commit with no recorded name at all reads "Unknown author".
 *
 * @param properties - The resolved member, if any, and the recorded author name.
 * @returns The avatar (or neutral initial) and the author's name.
 */
export function CommitAuthor({ memberDisplayName, memberAvatarKey = null, authorName }: CommitAuthorProperties) {
  if (memberDisplayName !== undefined) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <Avatar avatarKey={memberAvatarKey} displayName={memberDisplayName} size={20} />
        <span className={COMMIT_AUTHOR_NAME_CLASS}>{memberDisplayName}</span>
      </span>
    );
  }
  const recorded = authorName.trim();
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold uppercase text-muted-foreground"
      >
        {recorded.length > 0 ? recorded.charAt(0) : '—'}
      </span>
      <span className={COMMIT_AUTHOR_NAME_CLASS}>{recorded.length > 0 ? recorded : UNKNOWN_AUTHOR_LABEL}</span>
    </span>
  );
}

/** Props for {@link CommitDate}. */
export interface CommitDateProperties {
  /** ISO 8601 authoring time. */
  authoredAt: string;
  /** The reference point for "how long ago"; defaults to now. Injectable for tests. */
  now?: Date;
}

/**
 * A commit's date: how long ago ("3d ago"), with the exact local time as its tooltip and in its
 * markup — styled apart from the author's name (see {@link COMMIT_DATE_CLASS}).
 *
 * @param properties - The authoring time.
 * @returns The `<time>` element.
 */
export function CommitDate({ authoredAt, now }: CommitDateProperties) {
  return (
    <time dateTime={authoredAt} title={new Date(authoredAt).toLocaleString()} className={COMMIT_DATE_CLASS}>
      {formatRelativeTime(authoredAt, now)}
    </time>
  );
}
