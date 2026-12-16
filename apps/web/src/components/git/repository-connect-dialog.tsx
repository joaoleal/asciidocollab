'use client';

/**
 * The "Git Repository" settings section's connect/initialize dialog: connect an existing remote
 * (synchronous) or initialize a brand-new one (queued and polled to completion), depending on
 * `mode`. Split out of `RepositorySection` so this self-contained flow — its shared fields, the
 * OAuth branch, and the initialize poll — lives on its own.
 */
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { GitBranch, Link2 } from 'lucide-react';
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
import { useGitProviderSelection } from '@/hooks/use-git-provider-selection';
import { useServerUrlField } from '@/hooks/use-server-url-field';
import { GIT_PROVIDER_DESCRIPTORS, normalizedAccountUsername, normalizedServerUrl } from '@/lib/git/git-provider-descriptors';
import type { GitOperationState, GitOperationStatusDto, GitProvider } from '@asciidocollab/shared';
import { AccountUsernameField, GitProviderPicker, ServerUrlField } from './provider-picker';
import { RemoteBranchField } from './remote-branch-field';
import { TokenDocLink } from './token-doc-link';
import {
  describeConnectFailure,
  describeInitializeStartFailure,
  describeOAuthStartFailure,
  describeOperationFailure,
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
const ACCOUNT_USERNAME_FIELD_ID_BASE = 'repository-account-username';
const SERVER_URL_FIELD_ID_BASE = 'repository-server-url';
const BRANCH_FIELD_ID_BASE = 'repository-branch';

/** The shared connect/initialize form's editable state, lifted so the dialog can read and submit it. */
interface ConnectionFormState {
  provider: GitProvider;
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
  accountUsername: string;
  setAccountUsername: (value: string) => void;
  /** The Data Center server base URL: typed, or pre-filled from the remote URL until edited. */
  serverUrl: string;
  setServerUrl: (value: string) => void;
  branch: string;
  setBranch: (value: string) => void;
}

function useConnectionFormState(): ConnectionFormState {
  const { provider, chooseProvider, noteRemoteUrl } = useGitProviderSelection();
  const [remoteUrl, setRemoteUrlValue] = useState('');
  const [token, setToken] = useState('');
  const [accountUsername, setAccountUsername] = useState('');
  const [branch, setBranch] = useState('');
  const { serverUrl, setServerUrl } = useServerUrlField(provider, remoteUrl);
  const setRemoteUrl = (value: string) => {
    setRemoteUrlValue(value);
    noteRemoteUrl(value);
  };
  return {
    provider,
    chooseProvider,
    remoteUrl,
    setRemoteUrl,
    token,
    setToken,
    accountUsername,
    setAccountUsername,
    serverUrl,
    setServerUrl,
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
}

/**
 * The provider/remote URL/token/branch fields shared by the connect and initialize dialogs — the two
 * differ only in which submit action runs and whether that action completes synchronously, not in
 * what they ask for.
 */
function RepositoryConnectionFields({ mode, form, pending, lookup, onCredentialsBlur }: RepositoryConnectionFieldsProperties) {
  const remoteUrlFieldId = `${mode}-${REMOTE_URL_FIELD_ID_BASE}`;
  const tokenFieldId = `${mode}-${TOKEN_FIELD_ID_BASE}`;
  const branchFieldId = `${mode}-${BRANCH_FIELD_ID_BASE}`;
  const accountUsernameFieldId = `${mode}-${ACCOUNT_USERNAME_FIELD_ID_BASE}`;
  const serverUrlFieldId = `${mode}-${SERVER_URL_FIELD_ID_BASE}`;
  const descriptor = GIT_PROVIDER_DESCRIPTORS[form.provider];

  return (
    <>
      <GitProviderPicker value={form.provider} onChange={form.chooseProvider} disabled={pending} />

      <div className="space-y-2">
        <Label htmlFor={remoteUrlFieldId}>Remote URL</Label>
        <Input
          id={remoteUrlFieldId}
          value={form.remoteUrl}
          onChange={(event) => form.setRemoteUrl(event.target.value)}
          onBlur={onCredentialsBlur}
          placeholder={descriptor.remoteUrlPlaceholder}
          autoComplete="off"
          disabled={pending}
        />
      </div>

      <ServerUrlField
        id={serverUrlFieldId}
        provider={form.provider}
        value={form.serverUrl}
        onChange={form.setServerUrl}
        onBlur={onCredentialsBlur}
        disabled={pending}
      />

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
        <TokenDocLink provider={form.provider} />
      </div>

      <AccountUsernameField
        id={accountUsernameFieldId}
        provider={form.provider}
        value={form.accountUsername}
        onChange={form.setAccountUsername}
        onBlur={onCredentialsBlur}
        disabled={pending}
      />

      <RemoteBranchField
        id={branchFieldId}
        purpose={mode === 'connect' ? 'existing' : 'new'}
        lookup={lookup}
        value={form.branch}
        onChange={form.setBranch}
        remoteUrl={form.remoteUrl}
        disabled={pending}
      />
    </>
  );
}

/**
 * Where the connect/initialize flow stands. A failed or aborted initialize goes back to `form`
 * with the reason shown above it, rather than to a dead end. `remoteUrl` is the URL the polled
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
 * (Radix unmounts the portal on close) always starts clean: no leftover field values, in-flight
 * request, or poll timer from a previous attempt.
 */
function ConnectOrInitializeForm({ projectId, mode, onOpenChange, onSucceeded }: ConnectOrInitializeFormProperties) {
  const form = useConnectionFormState();
  const [pending, setPending] = useState(false);
  // Why the last attempt failed — a refused request, or a queued initialize that ended
  // FAILED/ABORTED. Shown above the still-filled-in form, so a typo is fixed and resubmitted in place.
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
  // Radix unmounts the portal on close.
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
  const { lookup, lookUpNow } = useRemoteBranchLookup(
    {
      remoteUrl: form.remoteUrl,
      token: form.token,
      provider: form.provider,
      accountUsername: form.accountUsername,
      serverUrl: form.serverUrl,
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
  // The token check holds the submit while it runs and after it refused exactly this input; editing
  // any looked-up field releases it. The OAuth route below sends no token, so it is not held.
  const canSubmit =
    trimmedRemoteUrl.length > 0 && form.token.length > 0 && !pending && !remoteLookupBlocksSubmit(lookup);
  const canStartOAuth = mode === 'connect' && trimmedRemoteUrl.length > 0 && !pending;
  const oauthAvailableForProvider = mode === 'connect' && (oauthProviders?.includes(form.provider) ?? false);

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setFailure(null);
    const trimmedBranch = form.branch.trim();
    const input: RepositoryConnectionInput = {
      provider: form.provider,
      remoteUrl: trimmedRemoteUrl,
      token: form.token,
      branch: trimmedBranch.length > 0 ? trimmedBranch : undefined,
    };
    const accountUsername = normalizedAccountUsername(form.provider, form.accountUsername);
    if (accountUsername !== undefined) input.accountUsername = accountUsername;
    const serverUrl = normalizedServerUrl(form.provider, form.serverUrl);
    if (serverUrl !== undefined) input.serverUrl = serverUrl;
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
        // the dialog closes (Radix unmounts it), which also happens on success.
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
          // the reason above it — so the owner corrects and resubmits rather than retyping anything.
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
      ? 'Attaches this project to an existing remote repository, publishing its current files there.'
      : 'Publishes this project as the initial commit of a brand-new, currently empty remote repository.';

  return (
    <>
      <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
        {mode === 'connect' ? <Link2 className="h-5 w-5 text-primary" aria-hidden="true" /> : <GitBranch className="h-5 w-5 text-primary" aria-hidden="true" />}
        {title}
      </Dialog.Title>
      <Dialog.Description className="mt-2 text-sm text-muted-foreground">{description}</Dialog.Description>

      {phase.kind === 'form' && (
        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {failure && (
            <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
              {failure}
            </div>
          )}
          <RepositoryConnectionFields
            mode={mode}
            form={form}
            pending={pending}
            lookup={lookup}
            onCredentialsBlur={lookUpNow}
          />

          {oauthAvailableForProvider && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={!canStartOAuth}
              onClick={() => void handleOAuthConnect()}
            >
              {pending ? 'Connecting…' : `Connect with ${GIT_PROVIDER_DESCRIPTORS[form.provider].label}`}
            </Button>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {pending ? 'Close' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {pending
                ? (mode === 'connect'
                  ? 'Connecting…'
                  : 'Starting…')
                : (mode === 'connect'
                  ? 'Connect'
                  : 'Initialize & publish')}
            </Button>
          </div>
        </form>
      )}

      {phase.kind === 'polling' && (
        <div className="mt-4 space-y-3">
          <div role="status" className="space-y-2">
            <Progress value={phase.status.progress} aria-label="Initialize progress" />
            <p className="text-sm text-muted-foreground">
              {STATE_LABELS[phase.status.state] ?? 'Working…'} {phase.status.progress}%
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            The initialize will finish on its own. Closing this leaves it running.
          </p>
          <div className="flex justify-end pt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
          </div>
        </div>
      )}

      {phase.kind === 'succeeded' && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {mode === 'connect' ? 'Repository connected.' : 'Repository initialized and published.'}
          </p>
        </div>
      )}

    </>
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
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-full max-w-md rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <ConnectOrInitializeForm projectId={projectId} mode={mode} onOpenChange={onOpenChange} onSucceeded={onSucceeded} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
