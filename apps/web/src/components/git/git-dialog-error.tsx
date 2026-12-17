'use client';

/**
 * Where every git dialog says what went wrong.
 *
 * The rule, for every git dialog (connect, initialize, import, rotate, disconnect, commit, discard,
 * push and pull previews, pull, branch switch):
 *
 *  - A dialog has exactly ONE error region, this component, placed directly above its action
 *    buttons — where the eye already is after pressing one, and beside the button the error holds
 *    back. It shows refusals of the whole request: a submit the server refused, a preview that could
 *    not load, and a credential pre-check that refused the typed URL or token (which is why the
 *    submit is held).
 *  - A problem with ONE field's value that the browser can tell on its own (a remote URL of the
 *    wrong shape) stays next to that field, tied to it with `aria-describedby`, and is not repeated
 *    here.
 *  - Progress and success lines (checking a token, branches found, credential updated) are status,
 *    not errors, and never use this region.
 *
 * The region is `role="alert"`, so a screen reader announces the message the moment it appears.
 */

/** Props for {@link GitDialogError}. */
export interface GitDialogErrorProperties {
  /** The message to show, or null to show nothing. */
  message: string | null;
}

/**
 * The dialog's single error region; renders nothing when there is no message.
 *
 * @param properties - The message to show.
 * @returns The alert, or null.
 */
export function GitDialogError({ message }: GitDialogErrorProperties) {
  if (message === null || message.length === 0) return null;
  return (
    <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
      {message}
    </div>
  );
}
