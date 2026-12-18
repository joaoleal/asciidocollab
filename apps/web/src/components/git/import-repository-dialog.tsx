'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FolderInput } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { getGitOperation, importRepository, isGitOperationTerminal } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { remoteLookupBlocksSubmit, useRemoteBranchLookup } from '@/hooks/use-remote-branch-lookup';
import { useGitProviderAvailability } from '@/hooks/use-git-provider-availability';
import { useGitProviderSelection } from '@/hooks/use-git-provider-selection';
import {
  GIT_PROVIDER_DESCRIPTORS,
  accountUsernameMissing,
  normalizedAccountUsername,
  remoteUrlProblem,
} from '@/lib/git/git-provider-descriptors';
import type { GitOperationState, GitOperationStatusDto } from '@asciidocollab/shared';
import { GitProviderPicker, TokenTypeField, WebhookNotice } from './provider-picker';
import { RemoteBranchField } from './remote-branch-field';
import {
  CHOOSE_PROVIDER_MESSAGE,
  describeBlockedSubmit,
  describeOperationFailure,
  describeRemoteLookupFailure,
} from './repository-error-messages';
import { TokenDocLink } from './token-doc-link';
import { describeDrift } from '@/lib/git/describe-drift';

/** How often the operation status is re-read while an import is queued or running. */
const POLL_INTERVAL_MS = 1500;

const REMOTE_URL_FIELD_ID = 'import-repository-remote-url';
const TOKEN_FIELD_ID = 'import-repository-token';
const BRANCH_FIELD_ID = 'import-repository-branch';
const PROVIDER_FIELD_ID = 'import-repository-provider';
const REMOTE_URL_PROBLEM_ID = `${REMOTE_URL_FIELD_ID}-problem`;

/** Said when the server offered no usable explanation of its own for a refused start. */
const GENERIC_START_FAILURE = 'The import could not be started.';

/**
 * Turns a refusal to even QUEUE an import (the initial `POST` itself failed) into the sentence
 * shown on the form. Chosen by the machine-readable code/status rather than the prose, so a
 * reworded server message never silently changes which advice is shown.
 */
function describeStartFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_START_FAILURE;
  if (caught.code === 'RATE_LIMITED' || caught.status === 429) {
    return 'You have started too many imports recently. Try again later.';
  }
  if (caught.status === 401) {
    return 'Sign in again to start an import.';
  }
  return caught.message.trim().length > 0 ? caught.message : GENERIC_START_FAILURE;
}

/** Said for a `FAILED` operation whose error code carries no specific wording of its own. */
const GENERIC_OPERATION_FAILURE = 'The import failed.';

/** Wording shown beside the progress bar for each non-terminal operation state. */
const STATE_LABELS: Partial<Record<GitOperationState, string>> = {
  QUEUED: 'Queued…',
  RUNNING: 'Cloning repository…',
  AWAITING_CONFLICT: 'Resolving…',
};

/**
 * Where the flow stands: filling in the form (again, after a failed or aborted attempt — the
 * failure is shown in its error region rather than replacing it), waiting on the queued operation, or done.
 * `remoteUrl` is the URL the polled attempt was started with, so its failure can name the host.
 */
type Phase =
  | { kind: 'form' }
  | { kind: 'polling'; projectId: string; operationId: string; remoteUrl: string; status: GitOperationStatusDto }
  | { kind: 'succeeded'; projectId: string; leftOut: string | null };

interface ImportRepositoryFormProperties {
  /**
   * Asks the surrounding dialog to close.
   *
   * @param open - The visibility being requested; the form only ever asks for `false`.
   */
  onOpenChange: (open: boolean) => void;
}

/**
 * The dialog's interactive body. Lives in its own component so that Radix unmounting the portal on
 * close (and the surrounding `Dialog.Root` remounting it on next open) always starts a fresh
 * attempt: no leftover field values, in-flight request, or poll timer from a previous run.
 */
function ImportRepositoryForm({ onOpenChange }: ImportRepositoryFormProperties) {
  const router = useRouter();
  const availability = useGitProviderAvailability();
  const { provider, providerUnchosen, chooseProvider, noteRemoteUrl, tokenKind, chooseTokenKind } =
    useGitProviderSelection(availability);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [token, setToken] = useState('');
  const [accountUsername, setAccountUsername] = useState('');
  const [branch, setBranch] = useState('');
  const [pending, setPending] = useState(false);
  // A remote URL that cannot work for the provider is said beside the field once the user leaves it
  // (or tries to submit), not while it is still being typed.
  const [remoteUrlLeft, setRemoteUrlLeft] = useState(false);
  // Why the last attempt failed — a refused start or a queued import that ended FAILED/ABORTED.
  // Shown in the error region of the still-filled-in form, so a typo is fixed and resubmitted in place.
  const [failure, setFailure] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });

  // Whether this form is still on screen, so a request that settles after the dialog was
  // dismissed never touches state (or navigates) on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // Lists the typed remote's branches once the URL and token look complete, pre-selecting its
  // default branch, and reports a bad token before anything is submitted.
  const { lookup, lookUpNow, settle } = useRemoteBranchLookup(
    { remoteUrl, token, provider: providerUnchosen ? null : provider, tokenKind, accountUsername },
    {
      onLoaded: (listing) => {
        const keep = branch.trim();
        if (keep.length > 0 && listing.branches.includes(keep)) return;
        const preferred = listing.defaultBranch ?? listing.branches[0];
        if (preferred !== undefined) setBranch(preferred);
      },
    },
  );
  const descriptor = GIT_PROVIDER_DESCRIPTORS[provider];

  const trimmedRemoteUrl = remoteUrl.trim();
  const urlProblem = remoteUrlProblem(provider, remoteUrl);
  const remoteUrlProblemShown = remoteUrlLeft ? urlProblem : null;
  // A token check that refused exactly this input holds the submit; editing any looked-up field
  // releases it. A check still running never disables the button: the submit waits for it instead,
  // so a click made right after typing is never lost. Nothing typed is cleared either way.
  const canSubmit =
    trimmedRemoteUrl.length > 0 && token.length > 0 && !pending && !remoteLookupBlocksSubmit(lookup) && !providerUnchosen;
  const lookupFailure = lookup.status === 'failed' ? describeRemoteLookupFailure(lookup.error, trimmedRemoteUrl) : null;

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (urlProblem !== null) {
      setRemoteUrlLeft(true);
      return;
    }
    if (accountUsernameMissing(provider, tokenKind, accountUsername)) return;
    setPending(true);
    setFailure(null);
    try {
      const settled = await settle();
      if (!onScreen.current) return;
      // A refusal is already on screen (the lookup state carries it); nothing is sent.
      if (remoteLookupBlocksSubmit(settled)) return;
      const trimmedBranch = branch.trim();
      const sentAccountUsername = normalizedAccountUsername(provider, tokenKind, accountUsername);
      const result = await importRepository({
        provider,
        remoteUrl: trimmedRemoteUrl,
        token,
        ...(sentAccountUsername === undefined ? {} : { accountUsername: sentAccountUsername }),
        branch: trimmedBranch.length > 0 ? trimmedBranch : undefined,
      });
      if (!onScreen.current) return;
      // Everything typed — the token included — stays in this form's memory while the import runs,
      // so a failure lands back on a ready-to-resubmit form. It is dropped with the form when the
      // dialog closes (which unmounts it), which also happens on success.
      setPhase({
        kind: 'polling',
        projectId: result.projectId,
        operationId: result.operationId,
        remoteUrl: trimmedRemoteUrl,
        status: { id: result.operationId, kind: 'IMPORT', state: 'QUEUED', progress: 0, errorCode: null, driftSummary: null },
      });
    } catch (caughtError) {
      if (!onScreen.current) return;
      setFailure(describeStartFailure(caughtError));
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  const pollingProjectId = phase.kind === 'polling' ? phase.projectId : null;
  const pollingOperationId = phase.kind === 'polling' ? phase.operationId : null;
  const pollingRemoteUrl = phase.kind === 'polling' ? phase.remoteUrl : '';

  // Polls the queued operation until it reaches a terminal state, then moves the phase on — which
  // (by no longer being "polling") is what stops this same effect on the next render.
  useEffect(() => {
    if (!pollingProjectId || !pollingOperationId) return;
    // Rebound to fresh, definitely-non-null bindings: the two `useState`-derived constants above
    // are narrowed by the guard right here, but that narrowing doesn't survive into the nested
    // `tick` closure below (it may run long after this check, so TypeScript can't carry it in).
    const projectId: string = pollingProjectId;
    const operationId: string = pollingOperationId;
    const remoteUrl = pollingRemoteUrl;
    let active = true;

    async function tick() {
      try {
        const status = await getGitOperation(projectId, operationId);
        if (!active || !onScreen.current) return;
        if (isGitOperationTerminal(status.state)) {
          if (status.state === 'SUCCEEDED') {
            setPhase({
              kind: 'succeeded',
              projectId,
              leftOut: describeDrift(status.driftSummary, 'The repository was imported', 'pull again'),
            });
            return;
          }
          // Back to the form, still holding everything that was submitted (the token included), with
          // the reason in its error region — so the author corrects and resubmits rather than retyping anything.
          setFailure(
            status.state === 'FAILED'
              ? describeOperationFailure(status.errorCode, { remoteUrl, fallback: GENERIC_OPERATION_FAILURE })
              : 'The import was aborted.',
          );
          setPhase({ kind: 'form' });
          return;
        }
        setPhase({ kind: 'polling', projectId, operationId, remoteUrl, status });
      } catch {
        // A transient poll failure doesn't end the import — the next tick tries again.
      }
    }

    void tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [pollingProjectId, pollingOperationId, pollingRemoteUrl]);

  // Once the import succeeds, leave: there's no reason to linger on this dialog for a project the
  // user is about to be looking at directly. Unless something was left out: that is said first, and
  // the user opens the project once they have read it.
  useEffect(() => {
    if (phase.kind !== 'succeeded' || phase.leftOut !== null) return;
    if (!onScreen.current) return;
    onOpenChange(false);
    router.push(`/dashboard/projects/${phase.projectId}`);
    // phase.projectId only changes when phase itself changes kind, so this is safe to key on phase.
  }, [phase, onOpenChange, router]);

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={FolderInput}
      title="Import a repository"
      description="Clones a remote repository into a new project you own."
      error={phase.kind === 'form' ? (failure ?? lookupFailure) : null}
      onSubmit={phase.kind === 'form' ? handleSubmit : undefined}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {pending || phase.kind !== 'form' ? 'Close' : 'Cancel'}
          </Button>
          {phase.kind === 'succeeded' && phase.leftOut !== null && (
            <Button
              onClick={() => {
                onOpenChange(false);
                router.push(`/dashboard/projects/${phase.projectId}`);
              }}
            >
              Open project
            </Button>
          )}
          {phase.kind === 'form' && (
            <Button
              type="submit"
              busy={pending}
              disabledReason={describeBlockedSubmit(
                remoteUrl.trim(),
                token,
                providerUnchosen ? CHOOSE_PROVIDER_MESSAGE : (remoteLookupBlocksSubmit(lookup) ? lookupFailure : null),
              )}
            >
              {pending ? 'Starting…' : 'Start import'}
            </Button>
          )}
        </>
      }
    >
      {phase.kind === 'form' && (
        <>
          <GitProviderPicker
            id={PROVIDER_FIELD_ID}
            value={providerUnchosen ? null : provider}
            onChange={chooseProvider}
            disabled={pending}
            availability={availability}
          />

          <div className="space-y-2">
            <Label htmlFor={REMOTE_URL_FIELD_ID}>Remote URL</Label>
            <Input
              id={REMOTE_URL_FIELD_ID}
              value={remoteUrl}
              onChange={(event) => {
                setRemoteUrl(event.target.value);
                noteRemoteUrl(event.target.value);
              }}
              onBlur={() => {
                setRemoteUrlLeft(true);
                lookUpNow();
              }}
              placeholder={descriptor.remoteUrlPlaceholder}
              autoComplete="off"
              aria-invalid={remoteUrlProblemShown !== null}
              aria-describedby={remoteUrlProblemShown === null ? undefined : REMOTE_URL_PROBLEM_ID}
              disabled={pending}
            />
            {remoteUrlProblemShown !== null && (
              <p id={REMOTE_URL_PROBLEM_ID} className="text-xs text-destructive">
                {remoteUrlProblemShown}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor={TOKEN_FIELD_ID}>Access token</Label>
            <Input
              id={TOKEN_FIELD_ID}
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              onBlur={lookUpNow}
              placeholder={descriptor.tokenPlaceholder}
              autoComplete="off"
              disabled={pending}
            />
            <TokenDocLink provider={providerUnchosen ? null : provider} />
          </div>

          <TokenTypeField
            idBase="import-repository"
            provider={provider}
            tokenKind={tokenKind}
            onTokenKindChange={chooseTokenKind}
            accountUsername={accountUsername}
            onAccountUsernameChange={setAccountUsername}
            onBlur={lookUpNow}
            disabled={pending}
          />

          <RemoteBranchField
            id={BRANCH_FIELD_ID}
            purpose="existing"
            lookup={lookup}
            value={branch}
            onChange={setBranch}
            disabled={pending}
          />

          <WebhookNotice />
        </>
      )}

      {phase.kind === 'polling' && (
        <>
          <div role="status" className="space-y-2">
            <Progress value={phase.status.progress} aria-label="Import progress" />
            <p className="text-sm text-muted-foreground">
              {STATE_LABELS[phase.status.state] ?? 'Working…'} {phase.status.progress}%
            </p>
          </div>
          <p className="text-xs text-muted-foreground">The import will finish on its own. Closing this leaves it running.</p>
        </>
      )}

      {phase.kind === 'succeeded' && phase.leftOut === null && (
        <p className="text-sm text-muted-foreground">Import succeeded — opening your project…</p>
      )}
      {phase.kind === 'succeeded' && phase.leftOut !== null && (
        <p role="status" className="text-sm">
          {phase.leftOut}
        </p>
      )}
    </AppDialog>
  );
}

/** Props for {@link ImportRepositoryDialog}. */
export interface ImportRepositoryDialogProperties {
  /** Whether the dialog is currently shown. */
  open: boolean;
  /**
   * Called whenever the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
}

/**
 * Starts a git import into a brand-new project and polls it to completion, routing to the new
 * project once it succeeds. Escape and outside clicks never dismiss it — a long-running import
 * already in flight can't be called back, only the explicit Cancel/Close button leaves.
 */
export function ImportRepositoryDialog({ open, onOpenChange }: ImportRepositoryDialogProperties) {
  if (!open) return null;
  return <ImportRepositoryForm onOpenChange={onOpenChange} />;
}
