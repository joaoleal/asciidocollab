'use client';

/**
 * The "Git Repository" settings section's connect/initialize dialog: connect an existing remote
 * (synchronous) or initialize a brand-new one (queued and polled to completion), depending on
 * `mode`. Split out of `RepositorySection` so this self-contained flow — its shared fields, the
 * OAuth branch, and the initialize poll — lives on its own.
 */
import { useEffect, useRef, useState } from 'react';
import { GitBranch, Link2 } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import {
  connectRepository,
  getGitOperation,
  getOAuthProviders,
  initializeRepository,
  isGitOperationTerminal,
  startGitOAuth,
  type RepositoryConnectionInput,
} from '@/lib/api/git';
import { navigateTo } from '@/lib/navigate';
import { remoteLookupBlocksSubmit, useRemoteBranchLookup, type RemoteBranchLookup } from '@/hooks/use-remote-branch-lookup';
import { useGitProviderAvailability } from '@/hooks/use-git-provider-availability';
import { useGitProviderSelection, type GitProviderAvailabilityMap } from '@/hooks/use-git-provider-selection';
import {
  GIT_PROVIDER_DESCRIPTORS,
  accountUsernameMissing,
  normalizedAccountUsername,
  remoteUrlProblem,
} from '@/lib/git/git-provider-descriptors';
import type { GitOperationState, GitOperationStatusDto, GitProvider } from '@asciidocollab/shared';
import { GitProviderPicker, TokenTypeField, WebhookNotice } from './provider-picker';
import { RemoteBranchField } from './remote-branch-field';
import { TokenDocLink } from './token-doc-link';
import {
  describeBlockedSubmit,
  describeConnectFailure,
  describeInitializeStartFailure,
  describeOAuthStartFailure,
  describeOperationFailure,
  describeRemoteLookupFailure,
  REMOTE_NOT_EMPTY_MESSAGE,
  CHOOSE_PROVIDER_MESSAGE,
} from './repository-error-messages';

/** How often a queued initialize's status is re-read while it runs. */
const POLL_INTERVAL_MS = 1500;

/** Wording shown beside the progress bar for each non-terminal operation state. */
const STATE_LABELS: Partial<Record<GitOperationState, string>> = {
  QUEUED: 'Queued…',
  RUNNING: 'Publishing…',
  AWAITING_CONFLICT: 'Resolving…',
};

const REMOTE_URL_FIELD_ID_BASE = 'repository-remote-url';
const TOKEN_FIELD_ID_BASE = 'repository-token';
const PROVIDER_FIELD_ID_BASE = 'repository-provider';
const BRANCH_FIELD_ID_BASE = 'repository-branch';

/** The shared connect/initialize form's editable state, lifted so the dialog can read and submit it. */
interface ConnectionFormState {
  /** Which providers this server offers, read once per dialog. */
  availability: GitProviderAvailabilityMap;
  provider: GitProvider;
  /** Whether the typed URL is on a self-hosted server whose provider the user has yet to pick. */
  providerUnchosen: boolean;
  /**
   * Selects the provider the user picked; a typed URL no longer changes it afterwards.
   *
   * @param provider - The picked provider.
   */
  chooseProvider: (provider: GitProvider) => void;
  remoteUrl: string;
  /**
   * Updates the URL and lets it suggest the provider while the user has not picked one.
   *
   * @param value - The URL field's new text.
   */
  setRemoteUrl: (value: string) => void;
  token: string;
  setToken: (value: string) => void;
  /** The selected token type, for a provider whose tokens sign in differently by kind. */
  tokenKind: string;
  chooseTokenKind: (tokenKind: string) => void;
  accountUsername: string;
  setAccountUsername: (value: string) => void;
  branch: string;
  setBranch: (value: string) => void;
}

function useConnectionFormState(): ConnectionFormState {
  const availability = useGitProviderAvailability();
  const { provider, providerUnchosen, chooseProvider, noteRemoteUrl, tokenKind, chooseTokenKind } =
    useGitProviderSelection(availability);
  const [remoteUrl, setRemoteUrlValue] = useState('');
  const [token, setToken] = useState('');
  const [accountUsername, setAccountUsername] = useState('');
  const [branch, setBranch] = useState('');
  const setRemoteUrl = (value: string) => {
    setRemoteUrlValue(value);
    noteRemoteUrl(value);
  };
  return {
    availability,
    provider,
    providerUnchosen,
    chooseProvider,
    remoteUrl,
    setRemoteUrl,
    token,
    setToken,
    tokenKind,
    chooseTokenKind,
    accountUsername,
    setAccountUsername,
    branch,
    setBranch,
  };
}

interface RepositoryConnectionFieldsProperties {
  mode: 'connect' | 'initialize';
  form: ConnectionFormState;
  pending: boolean;
  lookup: RemoteBranchLookup;
  onCredentialsBlur: () => void;
  /** What is wrong with the typed remote URL, once the user has left the field; null otherwise. */
  remoteUrlProblemShown: string | null;
  onRemoteUrlBlur: () => void;
}

/**
 * The provider/remote URL/token/branch fields shared by the connect and initialize dialogs — the two
 * differ only in which submit action runs and whether that action completes synchronously, not in
 * what they ask for.
 */
function RepositoryConnectionFields({
  mode,
  form,
  pending,
  lookup,
  onCredentialsBlur,
  remoteUrlProblemShown,
  onRemoteUrlBlur,
}: RepositoryConnectionFieldsProperties) {
  const remoteUrlFieldId = `${mode}-${REMOTE_URL_FIELD_ID_BASE}`;
  const remoteUrlProblemId = `${remoteUrlFieldId}-problem`;
  const tokenFieldId = `${mode}-${TOKEN_FIELD_ID_BASE}`;
  const branchFieldId = `${mode}-${BRANCH_FIELD_ID_BASE}`;
  const descriptor = GIT_PROVIDER_DESCRIPTORS[form.provider];

  return (
    <>
      <GitProviderPicker
        id={`${mode}-${PROVIDER_FIELD_ID_BASE}`}
        value={form.providerUnchosen ? null : form.provider}
        onChange={form.chooseProvider}
        disabled={pending}
        availability={form.availability}
      />

      <div className="space-y-2">
        <Label htmlFor={remoteUrlFieldId}>Remote URL</Label>
        <Input
          id={remoteUrlFieldId}
          value={form.remoteUrl}
          onChange={(event) => form.setRemoteUrl(event.target.value)}
          onBlur={() => {
            onRemoteUrlBlur();
            onCredentialsBlur();
          }}
          placeholder={descriptor.remoteUrlPlaceholder}
          autoComplete="off"
          aria-invalid={remoteUrlProblemShown !== null}
          aria-describedby={remoteUrlProblemShown === null ? undefined : remoteUrlProblemId}
          disabled={pending}
        />
        {remoteUrlProblemShown !== null && (
          <p id={remoteUrlProblemId} className="text-xs text-destructive">
            {remoteUrlProblemShown}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor={tokenFieldId}>Access token</Label>
        <Input
          id={tokenFieldId}
          type="password"
          value={form.token}
          onChange={(event) => form.setToken(event.target.value)}
          onBlur={onCredentialsBlur}
          placeholder={descriptor.tokenPlaceholder}
          autoComplete="off"
          disabled={pending}
        />
        <TokenDocLink provider={form.providerUnchosen ? null : form.provider} />
      </div>

      <TokenTypeField
        idBase={mode}
        provider={form.provider}
        tokenKind={form.tokenKind}
        onTokenKindChange={form.chooseTokenKind}
        accountUsername={form.accountUsername}
        onAccountUsernameChange={form.setAccountUsername}
        onBlur={onCredentialsBlur}
        disabled={pending}
      />

      <RemoteBranchField
        id={branchFieldId}
        purpose={mode === 'connect' ? 'existing' : 'new'}
        lookup={lookup}
        value={form.branch}
        onChange={form.setBranch}
        disabled={pending}
      />

      <WebhookNotice />
    </>
  );
}

/**
 * Where the connect/initialize flow stands. A failed or aborted initialize goes back to `form`
 * with the reason in its error region, rather than to a dead end. `remoteUrl` is the URL the polled
 * initialize was started with, so its failure can name the host.
 */
type Phase =
  | { kind: 'form' }
  | { kind: 'polling'; operationId: string; remoteUrl: string; status: GitOperationStatusDto }
  | { kind: 'succeeded' };

interface ConnectOrInitializeFormProperties {
  projectId: string;
  mode: 'connect' | 'initialize';
  onOpenChange: (open: boolean) => void;
  onSucceeded: () => void;
}

/**
 * The connect/initialize dialog's interactive body. Lives in its own component so a fresh mount
 * (the form unmounts on close) always starts clean: no leftover field values, in-flight
 * request, or poll timer from a previous attempt.
 */
function ConnectOrInitializeForm({ projectId, mode, onOpenChange, onSucceeded }: ConnectOrInitializeFormProperties) {
  const form = useConnectionFormState();
  const [pending, setPending] = useState(false);
  // Why the last attempt failed — a refused request, or a queued initialize that ended
  // FAILED/ABORTED. Shown in the dialog's error region of the still-filled-in form, so a typo is fixed
  // and resubmitted in place.
  const [failure, setFailure] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  // Providers with the guided OAuth connect flow available; null while still loading (the button
  // stays hidden either way, so a slow/failed lookup never shows a button that would 404).
  const [oauthProviders, setOauthProviders] = useState<GitProvider[] | null>(null);

  // Whether this form is still on screen, so a request that settles after the dialog was dismissed
  // never touches state on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // Only the connect dialog offers guided OAuth (initialize has no existing remote to authorize
  // against yet). Fetched once per mount — a fresh mount is guaranteed on every dialog open, since
  // the form unmounts on close.
  useEffect(() => {
    if (mode !== 'connect') return;
    let active = true;
    getOAuthProviders()
      .then((result) => {
        if (active) setOauthProviders(result.providers);
      })
      .catch(() => {
        if (active) setOauthProviders([]);
      });
    return () => {
      active = false;
    };
  }, [mode]);

  // Lists the typed remote's branches once the URL and token look complete — pre-selecting the
  // default branch for a connect — and reports a bad token before anything is submitted.
  const { lookup, lookUpNow, settle } = useRemoteBranchLookup(
    {
      remoteUrl: form.remoteUrl,
      token: form.token,
      provider: form.providerUnchosen ? null : form.provider,
      tokenKind: form.tokenKind,
      accountUsername: form.accountUsername,
    },
    {
      onLoaded: (listing) => {
        if (mode !== 'connect') return;
        const keep = form.branch.trim();
        if (keep.length > 0 && listing.branches.includes(keep)) return;
        const preferred = listing.defaultBranch ?? listing.branches[0];
        if (preferred !== undefined) form.setBranch(preferred);
      },
    },
  );

  const trimmedRemoteUrl = form.remoteUrl.trim();
  // A remote URL that cannot work for the provider is said beside the field once the user leaves it
  // (or tries to submit), not while it is still being typed.
  const [remoteUrlLeft, setRemoteUrlLeft] = useState(false);
  const urlProblem = remoteUrlProblem(form.provider, form.remoteUrl);
  const remoteUrlProblemShown = remoteUrlLeft ? urlProblem : null;
  // A token check that refused exactly this input holds the submit; editing any looked-up field
  // releases it. A check still running never disables the button: the submit waits for it instead,
  // so a click made right after typing is never lost. The OAuth route below sends no token, so it is
  // not held.
  // Initializing publishes this project as a repository's first commit, so it needs an empty one:
  // the lookup already lists the branches, and a remote that has any is said before the click, not
  // after a queued operation fails.
  const remoteNotEmpty = mode === 'initialize' && lookup.status === 'loaded' && lookup.branches.length > 0;
  const canSubmit =
    trimmedRemoteUrl.length > 0 &&
    form.token.length > 0 &&
    !pending &&
    !remoteLookupBlocksSubmit(lookup) &&
    !remoteNotEmpty &&
    !form.providerUnchosen;
  const lookupFailure = lookup.status === 'failed' ? describeRemoteLookupFailure(lookup.error, trimmedRemoteUrl) : null;
  const lookupRefusal = remoteLookupBlocksSubmit(lookup) ? lookupFailure : null;
  const submitBlockedBy = describeBlockedSubmit(
    trimmedRemoteUrl,
    form.token,
    form.providerUnchosen ? CHOOSE_PROVIDER_MESSAGE : (lookupRefusal ?? (remoteNotEmpty ? REMOTE_NOT_EMPTY_MESSAGE : null)),
  );
  const canStartOAuth = mode === 'connect' && trimmedRemoteUrl.length > 0 && !pending;
  const oauthAvailableForProvider =
    mode === 'connect' && !form.providerUnchosen && (oauthProviders?.includes(form.provider) ?? false);

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (urlProblem !== null) {
      setRemoteUrlLeft(true);
      return;
    }
    if (accountUsernameMissing(form.provider, form.tokenKind, form.accountUsername)) return;
    setPending(true);
    setFailure(null);
    const settled = await settle();
    if (!onScreen.current) return;
    if (remoteLookupBlocksSubmit(settled)) {
      // The refusal is already on screen (the lookup state carries it); nothing is sent.
      setPending(false);
      return;
    }
    const trimmedBranch = form.branch.trim();
    const input: RepositoryConnectionInput = {
      provider: form.provider,
      remoteUrl: trimmedRemoteUrl,
      token: form.token,
      branch: trimmedBranch.length > 0 ? trimmedBranch : undefined,
    };
    const accountUsername = normalizedAccountUsername(form.provider, form.tokenKind, form.accountUsername);
    if (accountUsername !== undefined) input.accountUsername = accountUsername;
    try {
      if (mode === 'connect') {
        await connectRepository(projectId, input);
        if (!onScreen.current) return;
        setPhase({ kind: 'succeeded' });
      } else {
        const result = await initializeRepository(projectId, input);
        if (!onScreen.current) return;
        // Everything typed — the token included — stays in this form's memory while the initialize
        // runs, so a failure lands back on a ready-to-resubmit form. It is dropped with the form when
        // the dialog closes (which unmounts it), which also happens on success.
        setPhase({
          kind: 'polling',
          operationId: result.operationId,
          remoteUrl: trimmedRemoteUrl,
          status: { id: result.operationId, kind: 'INITIALIZE', state: 'QUEUED', progress: 0, errorCode: null, driftSummary: null },
        });
      }
    } catch (caughtError) {
      if (!onScreen.current) return;
      setFailure(
        mode === 'connect' ? describeConnectFailure(caughtError, trimmedRemoteUrl) : describeInitializeStartFailure(caughtError),
      );
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  /**
   * Starts the guided OAuth connect flow for the form's currently selected provider: posts the
   * start endpoint with the entered remote URL/branch, then does a full-page redirect to the
   * returned authorize URL. Manual PAT entry (`handleSubmit` above) is entirely unaffected — this
   * is a second, independent way to submit the same dialog.
   */
  const handleOAuthConnect = async () => {
    if (!canStartOAuth) return;
    setPending(true);
    setFailure(null);
    const trimmedBranch = form.branch.trim();
    try {
      const result = await startGitOAuth(projectId, form.provider, {
        remoteUrl: trimmedRemoteUrl,
        branch: trimmedBranch.length > 0 ? trimmedBranch : undefined,
      });
      if (!onScreen.current) return;
      navigateTo(result.authorizeUrl);
    } catch (caughtError) {
      if (!onScreen.current) return;
      setFailure(describeOAuthStartFailure(caughtError));
      setPending(false);
    }
  };

  const pollingOperationId = phase.kind === 'polling' ? phase.operationId : null;
  const pollingRemoteUrl = phase.kind === 'polling' ? phase.remoteUrl : '';

  // Polls the queued initialize until it reaches a terminal state, then moves the phase on — which
  // (by no longer being "polling") is what stops this same effect on the next render.
  useEffect(() => {
    if (!pollingOperationId) return;
    const operationId: string = pollingOperationId;
    const remoteUrl = pollingRemoteUrl;
    let active = true;

    async function tick() {
      try {
        const status = await getGitOperation(projectId, operationId);
        if (!active || !onScreen.current) return;
        if (isGitOperationTerminal(status.state)) {
          if (status.state === 'SUCCEEDED') {
            setPhase({ kind: 'succeeded' });
            return;
          }
          // Back to the form, still holding everything that was submitted (the token included), with
          // the reason in its error region — so the owner corrects and resubmits rather than retyping anything.
          setFailure(
            status.state === 'FAILED'
              ? describeOperationFailure(status.errorCode, { remoteUrl })
              : 'The initialize was aborted.',
          );
          setPhase({ kind: 'form' });
          return;
        }
        setPhase({ kind: 'polling', operationId, remoteUrl, status });
      } catch {
        // A transient poll failure doesn't end the initialize — the next tick tries again.
      }
    }

    void tick();
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [projectId, pollingOperationId, pollingRemoteUrl]);

  // Once connect resolves (sync) or the queued initialize reaches SUCCEEDED, tell the caller so it
  // reloads the git status, then close — there's nothing left for this dialog to show.
  useEffect(() => {
    if (phase.kind !== 'succeeded') return;
    if (!onScreen.current) return;
    onSucceeded();
    onOpenChange(false);
  }, [phase, onSucceeded, onOpenChange]);

  const title = mode === 'connect' ? 'Connect a remote repository' : 'Initialize a new repository';
  const description =
    mode === 'connect'
      ? 'Links this project to a branch of an existing remote repository. The project’s files stay as they are: whatever differs from the branch shows as changes you can commit and push.'
      : 'Publishes this project as the initial commit of a brand-new, currently empty remote repository.';

  const closeButton = (
    <Button variant="outline" onClick={() => onOpenChange(false)}>
      {pending || phase.kind !== 'form' ? 'Close' : 'Cancel'}
    </Button>
  );
  const submitLabel = mode === 'connect' ? 'Connect' : 'Initialize & publish';
  const pendingLabel = mode === 'connect' ? 'Connecting…' : 'Starting…';

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={mode === 'connect' ? Link2 : GitBranch}
      title={title}
      description={description}
      error={phase.kind === 'form' ? (failure ?? lookupFailure) : null}
      onSubmit={phase.kind === 'form' ? handleSubmit : undefined}
      footer={
        <>
          {closeButton}
          {phase.kind === 'form' && (
            <Button type="submit" busy={pending} disabledReason={submitBlockedBy}>
              {pending ? pendingLabel : submitLabel}
            </Button>
          )}
        </>
      }
    >
      {phase.kind === 'form' && (
        <>
          <RepositoryConnectionFields
            mode={mode}
            form={form}
            pending={pending}
            lookup={lookup}
            onCredentialsBlur={lookUpNow}
            remoteUrlProblemShown={remoteUrlProblemShown}
            onRemoteUrlBlur={() => setRemoteUrlLeft(true)}
          />

          {oauthAvailableForProvider && (
            <Button
              variant="outline"
              layout="fill"
              disabledReason={!canStartOAuth && (pending ? pendingLabel : 'Enter the remote URL first')}
              onClick={() => void handleOAuthConnect()}
              tooltip={`Opens ${GIT_PROVIDER_DESCRIPTORS[form.provider].label} to sign in, then brings you back here`}
            >
              {pending ? 'Connecting…' : `Connect with ${GIT_PROVIDER_DESCRIPTORS[form.provider].label}`}
            </Button>
          )}
        </>
      )}

      {phase.kind === 'polling' && (
        <>
          <div role="status" className="space-y-2">
            <Progress value={phase.status.progress} aria-label="Initialize progress" />
            <p className="text-sm text-muted-foreground">
              {STATE_LABELS[phase.status.state] ?? 'Working…'} {phase.status.progress}%
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            The initialize will finish on its own. Closing this leaves it running.
          </p>
        </>
      )}

      {phase.kind === 'succeeded' && (
        <p className="text-sm text-muted-foreground">
          {mode === 'connect' ? 'Repository connected.' : 'Repository initialized and published.'}
        </p>
      )}
    </AppDialog>
  );
}

interface ConnectOrInitializeDialogProperties {
  projectId: string;
  mode: 'connect' | 'initialize';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSucceeded: () => void;
}

/**
 * Connects an existing remote (synchronous) or initializes a brand-new one (queued and polled to
 * completion), depending on `mode`. Escape and outside clicks never dismiss it — same as the import
 * dialog — so an in-flight request or poll is never orphaned; only the explicit Cancel/Close button
 * (or a successful completion) closes it.
 */
export function ConnectOrInitializeDialog({ projectId, mode, open, onOpenChange, onSucceeded }: ConnectOrInitializeDialogProperties) {
  if (!open) return null;
  return <ConnectOrInitializeForm projectId={projectId} mode={mode} onOpenChange={onOpenChange} onSucceeded={onSucceeded} />;
}
