'use client';

/**
 * Confirms a branch switch refused because one or both conditions still need acknowledging:
 * uncommitted local changes (retried with `stashLocal: true`) and files open in live editing
 * sessions (retried with `confirmAffectsOpenFiles: true`). The route reports every unacknowledged
 * condition in one refusal, so this dialog warns about all of them at once and its single
 * "Switch anyway" acknowledges all of them in one retry. Shaped exactly like `PullDialog` — same
 * Escape/outside-click-proof Content, same "form as its own child component" split so an error
 * never survives a close/reopen, same `onScreen` unmount guard.
 */
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle } from 'lucide-react';
import { readBranchSwitchConfirmCodes } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { OpenDocumentsNotice } from '@/components/git/open-documents-notice';
import type { UseOpenDocuments } from '@/hooks/use-open-documents';
import {
  checkoutBranch,
  type BranchSwitchConfirmCode,
  type CheckoutBranchInput,
  type CheckoutBranchResult,
} from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

/** Said when a retried branch switch is refused for a reason with no more specific wording of its own. */
const GENERIC_CHECKOUT_FAILURE = "Couldn't switch branches.";

/**
 * Turns a refused branch switch into the sentence shown on the confirm dialog (or in the header,
 * for a first attempt refused outright), keyed by the backend's typed error code rather than its
 * prose. The two confirmation codes are worded for the rare case where a retry that already
 * acknowledged them is refused for them again.
 *
 * @param caught - Whatever the failed `checkoutBranch` call rejected with.
 * @returns The sentence to show the user.
 */
export function describeCheckoutFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_CHECKOUT_FAILURE;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need editor access to switch branches.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'git_operation_in_progress': {
      return 'Another git operation is still running, so the branch was not switched and nothing was lost. Switch again when it finishes.';
    }
    case 'uncommitted_changes': {
      return 'There are still uncommitted local changes blocking the switch.';
    }
    case 'open_files_need_confirm': {
      return 'Files are still open in live editing sessions blocking the switch.';
    }
    default: {
      return GENERIC_CHECKOUT_FAILURE;
    }
  }
}

/** What each condition newly reported by a refused retry means, for the alert that asks to confirm again. */
const NEWLY_REPORTED: Readonly<Record<BranchSwitchConfirmCode, string>> = {
  uncommitted_changes: 'there are also uncommitted local changes',
  open_files_need_confirm: 'files are now also open for live editing',
};

/**
 * Words the alert for a retry refused because a condition appeared after the warning was shown
 * (another collaborator opened a file, an edit was written back), so the user knows why the
 * warning just widened rather than seeing a bare failure.
 */
function describeNewlyReported(codes: readonly BranchSwitchConfirmCode[]): string {
  const reasons = codes.map((code) => NEWLY_REPORTED[code]).join(' and ');
  return `Since this warning opened, ${reasons}. Review the warning and confirm again.`;
}

/** The dialog's title and description for one set of conditions needing acknowledgement. */
interface ConfirmCopy {
  title: string;
  description: string;
}

/** What happens to uncommitted edits on a switch, and the way back. */
function shelvedEditsSentence(branchName: string): string {
  return `Your uncommitted local changes are shelved, pinned to an undo point and reapplied on ${branchName}; if one clashes with ${branchName} you resolve it file by file.`;
}

/** What happens to open documents on a switch. */
function openDocumentsSentence(branchName: string): string {
  return `Every document open for live editing changes to its content on ${branchName}, live, in every editor that has it open — nobody needs to reload.`;
}

const UNDO_SENTENCE =
  'Undo, offered right after the switch, returns to the branch you are on now with every edit exactly as it was.';

/**
 * Picks the warning for whichever conditions need acknowledging, stating the concrete consequence of
 * each — open documents change live for everyone editing them; uncommitted edits are shelved, pinned
 * and reapplied — and the one-click way back, so the user knows what "Switch anyway" actually does.
 */
function confirmCopy(codes: ReadonlySet<BranchSwitchConfirmCode>, branchName: string): ConfirmCopy {
  const uncommitted = codes.has('uncommitted_changes');
  const openFiles = codes.has('open_files_need_confirm');
  if (uncommitted && openFiles) {
    return {
      title: 'Open files and uncommitted changes',
      description: `${shelvedEditsSentence(branchName)} ${openDocumentsSentence(branchName)} ${UNDO_SENTENCE}`,
    };
  }
  if (uncommitted) {
    return {
      title: 'Uncommitted local changes',
      description: `You have uncommitted local changes. ${shelvedEditsSentence(branchName)} ${UNDO_SENTENCE}`,
    };
  }
  return {
    title: 'Files are open in live editing sessions',
    description: `${openDocumentsSentence(branchName)} ${UNDO_SENTENCE}`,
  };
}

/** Builds the retry that acknowledges every condition in `codes`. */
function acknowledgingInput(branchName: string, codes: ReadonlySet<BranchSwitchConfirmCode>): CheckoutBranchInput {
  const input: CheckoutBranchInput = { name: branchName };
  if (codes.has('uncommitted_changes')) input.stashLocal = true;
  if (codes.has('open_files_need_confirm')) input.confirmAffectsOpenFiles = true;
  return input;
}

interface BranchSwitchConfirmFormProperties {
  projectId: string;
  branchName: string;
  codes: readonly BranchSwitchConfirmCode[];
  open: boolean;
  openDocuments: UseOpenDocuments;
  onOpenChange: (open: boolean) => void;
  onConfirmed: (result: CheckoutBranchResult) => void;
}

/**
 * The dialog's interactive body: retries the switch acknowledging every condition it has warned
 * about. A retry refused for a condition that appeared after the warning opened adds it to the
 * warning (and to the next retry) instead of failing. Lives in its own component, same as the
 * pull/commit forms, so a failure message never survives a close/reopen.
 */
function BranchSwitchConfirmForm({
  projectId,
  branchName,
  codes,
  open,
  openDocuments,
  onOpenChange,
  onConfirmed,
}: BranchSwitchConfirmFormProperties) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Every condition this dialog has warned about, and so acknowledges on retry: the ones that
  // opened it, plus any a refused retry reported since.
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<BranchSwitchConfirmCode>>(() => new Set(codes));

  // Whether this form is still on screen, so a request that settles after the dialog was
  // dismissed never touches state on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // A fresh open starts clean: an error from a previous attempt never lingers into this one.
  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const copy = confirmCopy(acknowledged, branchName);

  const handleConfirm = async () => {
    setPending(true);
    setError(null);
    try {
      const result = await checkoutBranch(projectId, acknowledgingInput(branchName, acknowledged));
      if (!onScreen.current) return;
      onConfirmed(result);
      onOpenChange(false);
    } catch (caughtError) {
      if (!onScreen.current) return;
      const required =
        caughtError instanceof ApiError ? readBranchSwitchConfirmCodes(caughtError.code, caughtError.details) : [];
      const newlyReported = required.filter((code) => !acknowledged.has(code));
      if (newlyReported.length > 0) {
        setAcknowledged(new Set([...acknowledged, ...newlyReported]));
        setError(describeNewlyReported(newlyReported));
      } else {
        setError(describeCheckoutFailure(caughtError));
      }
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  return (
    <>
      <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
        <AlertTriangle className="h-5 w-5 text-[hsl(var(--warning))]" aria-hidden="true" />
        {copy.title}
      </Dialog.Title>
      <Dialog.Description className="mt-2 text-sm text-muted-foreground">{copy.description}</Dialog.Description>

      <div className="mt-4 space-y-4">
        {acknowledged.has('open_files_need_confirm') && (
          <OpenDocumentsNotice documents={openDocuments.documents} loading={openDocuments.loading} />
        )}

        {error && (
          <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void handleConfirm()} disabled={pending}>
            {pending ? 'Switching…' : 'Switch anyway'}
          </Button>
        </div>
      </div>
    </>
  );
}

/** Props for {@link BranchSwitchDialog}. */
export interface BranchSwitchDialogProperties {
  /** The project a branch switch would apply to. */
  projectId: string;
  /** Whether the dialog is currently shown. */
  open: boolean;
  /** The branch being switched to. Required whenever `open` is true. */
  branchName: string | null;
  /** Every condition the refusal that opened the dialog asked to acknowledge. Non-empty whenever `open` is true. */
  codes: readonly BranchSwitchConfirmCode[];
  /**
   * Called whenever the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /**
   * Called once the retry successfully queues a confirmed branch switch, with the operation to poll.
   *
   * @param result - The queued branch-switch operation.
   */
  onConfirmed: (result: CheckoutBranchResult) => void;
  /**
   * The documents open for live editing and who has each open (from `useOpenDocuments`), listed
   * under the open-files warning. Omitted, the warning still states the consequence, without a list.
   */
  openDocuments?: UseOpenDocuments;
}

/** Nobody known to have a document open: the warning still explains the consequence, without a list. */
const NO_OPEN_DOCUMENTS: UseOpenDocuments = { documents: [], loading: false };

/**
 * Warns before retrying a branch switch refused with `409 uncommitted_changes` and/or
 * `409 open_files_need_confirm`, covering both in one warning when both apply. Escape and outside clicks never dismiss it — same as the pull/commit
 * dialogs — so the warning is never lost to a stray click; only Cancel or a confirmed switch closes it.
 */
export function BranchSwitchDialog({
  projectId,
  open,
  branchName,
  codes,
  onOpenChange,
  onConfirmed,
  openDocuments = NO_OPEN_DOCUMENTS,
}: BranchSwitchDialogProperties) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-full max-w-md rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          {branchName && codes.length > 0 && (
            <BranchSwitchConfirmForm
              projectId={projectId}
              branchName={branchName}
              codes={codes}
              open={open}
              openDocuments={openDocuments}
              onOpenChange={onOpenChange}
              onConfirmed={onConfirmed}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
