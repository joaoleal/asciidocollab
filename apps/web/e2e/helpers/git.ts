import { expect, test, type Locator, type Page } from '@playwright/test';
import { GIT_PROVIDERS, isGitProvider, type GitProvider } from '@asciidocollab/shared';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

/**
 * Shared harness for the git-repository-sync e2e specs.
 *
 * Every helper here drives the app the same way a real user would: clicks, typed input, and
 * assertions against what actually renders (visible text, aria-labels, testids, editor content).
 * Nothing in this file talks to `page.request`, the app's own `@/lib/api/*` client, or a `git`
 * binary. An "external collaborator" is either a SECOND project connected to the SAME remote/branch,
 * driven through its own editor in a second browser context (where that person's side is under test
 * too), or a plain push with the git CLI (`pushChangesTo` in `demo/teammate.ts`), which takes a
 * fraction of a second instead of some fifteen.
 *
 * ## Requires a real remote (env-gated, SKIPS rather than fails without it)
 * A handful of these specs (import, connect/initialize, pull, conflicts) need an actual git remote
 * reachable over the network — there is no in-process fake for "a git server" the way there is for
 * this app's own API. Point the suite at one with:
 *
 *   - `GIT_E2E_REMOTE_URL`      — an `https://` (or `git@`) URL of a REAL, reachable, and — for the
 *                                 tests that push to it — WRITABLE repository the token below can
 *                                 authenticate against. Use a disposable/test-only repository.
 *   - `GIT_E2E_REMOTE_TOKEN`    — a personal access token (or equivalent) with push access to it.
 *   - `GIT_E2E_REMOTE_PROVIDER` — optional; one of `github` | `gitlab` | `bitbucket` (Bitbucket
 *                                 Cloud) | `bitbucket-datacenter`. Defaults to `github`; any other
 *                                 value fails the run rather than silently testing GitHub.
 *   - `GIT_E2E_REMOTE_ACCOUNT_USERNAME` — optional; the account username for a provider that takes
 *                                 one (a Bitbucket Data Center PERSONAL HTTP access token). Leave
 *                                 unset for a Data Center project/repository token. Ignored for
 *                                 every other provider, whose forms have no such field.
 *   - `GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE` — a URL containing `{name}` on a host that creates a
 *                                 repository on first push; every test that INITIALIZES gets its
 *                                 own empty repository from it (see {@link requireEmptyRemote}).
 *
 * Against the local development remote (`scripts/dev-git-remote.mjs`, started by `scripts/dev.sh`):
 * seed one non-empty repository for `GIT_E2E_REMOTE_URL` (the import specs clone it), e.g.
 * `GIT_E2E_REMOTE_URL=http://127.0.0.1:4020/handbook.git`, `GIT_E2E_REMOTE_TOKEN=dev-git-token`,
 * `GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE=http://127.0.0.1:4020/{name}.git`.
 *
 * When either of the first two is unset, `requireRemote()` calls `test.skip(...)` — the affected
 * tests are reported SKIPPED, not failed, so the suite stays green in any environment (like this
 * one) that has no remote wired up, and starts actually exercising the flows the moment CI (or a
 * developer) provides one.
 *
 * `git-branches.spec.ts`'s local-branch-only assertions and the initialize spec's form-validation
 * test do not call `requireRemote()` — see each spec for which of its tests need a remote.
 */

// ─── Test remote config ──────────────────────────────────────────────────────────────────────────

/** The env-derived test remote config a spec needs before it can drive an import/connect/pull/etc. */
export interface GitTestRemoteConfig {
  /** Whether both `GIT_E2E_REMOTE_URL` and `GIT_E2E_REMOTE_TOKEN` are set. */
  readonly configured: boolean;
  /** The remote repository's URL. Empty string when not configured. */
  readonly remoteUrl: string;
  /** The plaintext token to authenticate with. Empty string when not configured. */
  readonly token: string;
  /** The git hosting provider the remote lives on. Defaults to `'github'`. */
  readonly provider: GitProvider;
  /** The account username typed for a provider that takes one; empty string when unset. */
  readonly accountUsername: string;
}

/**
 * Reads the test remote's config straight from the environment; never caches.
 *
 * @returns The remote, token, provider and account username the specs should use.
 * @throws {Error} When `GIT_E2E_REMOTE_PROVIDER` names no supported provider.
 */
export function getGitTestRemoteConfig(): GitTestRemoteConfig {
  const remoteUrl = process.env.GIT_E2E_REMOTE_URL ?? '';
  const token = process.env.GIT_E2E_REMOTE_TOKEN ?? '';
  const providerName = process.env.GIT_E2E_REMOTE_PROVIDER ?? 'github';
  if (!isGitProvider(providerName)) {
    throw new Error(`GIT_E2E_REMOTE_PROVIDER must be one of ${GIT_PROVIDERS.join(', ')}; got "${providerName}".`);
  }
  const accountUsername = process.env.GIT_E2E_REMOTE_ACCOUNT_USERNAME ?? '';
  return {
    configured: remoteUrl.length > 0 && token.length > 0,
    remoteUrl,
    token,
    provider: providerName,
    accountUsername,
  };
}

/**
 * Guards a test (or a step within one) on a configured test remote being available: skips the
 * CURRENTLY RUNNING test (reported as SKIPPED, not failed) when `GIT_E2E_REMOTE_URL`/
 * `GIT_E2E_REMOTE_TOKEN` are not both set, and otherwise returns the resolved config. Call this
 * first thing inside a `test(...)` body (or a `beforeEach`) — `test.skip` only has an effect while
 * a test is actually running.
 */
export function requireRemote(): GitTestRemoteConfig {
  const config = getGitTestRemoteConfig();
  test.skip(
    !config.configured,
    'Requires a real, reachable, writable test git remote: set GIT_E2E_REMOTE_URL and ' +
      'GIT_E2E_REMOTE_TOKEN (and optionally GIT_E2E_REMOTE_PROVIDER) to run this test.',
  );
  return config;
}

/**
 * Resolves the remote a test PUBLISHES a project into. "Initialize & publish" only ever accepts an
 * EMPTY repository — a remote that already has commits is refused, so it cannot overwrite someone's
 * history — which means every test that initializes needs a repository nobody has pushed to yet, not
 * the shared `GIT_E2E_REMOTE_URL` (which must stay non-empty for the import specs to clone).
 *
 * `GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE` provides them: a URL containing `{name}`, on a host that
 * creates a repository on its first push (the local development remote, `scripts/dev-git-remote.mjs`,
 * e.g. `http://127.0.0.1:4020/{name}.git`; GitLab's push-to-create). Each call substitutes a name
 * unique to the call. The token and provider are `GIT_E2E_REMOTE_TOKEN`/`GIT_E2E_REMOTE_PROVIDER`.
 *
 * Skips exactly when {@link requireRemote} does. With a remote configured but no template it FAILS
 * the test, naming the missing variable: such a test could never pass against one shared repository.
 *
 * @param label - Short, URL-safe prefix for the repository name, naming the test that owns it.
 * @returns The remote config pointing at a fresh, empty repository.
 * @throws {Error} When a remote is configured but `GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE` is not.
 */
export function requireEmptyRemote(label: string): GitTestRemoteConfig {
  const config = requireRemote();
  const template = process.env.GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE ?? '';
  if (!template.includes('{name}')) {
    throw new Error(
      'Initialize & publish needs an empty repository per test: set GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE to a ' +
        'URL containing {name} on a host that creates repositories on first push ' +
        '(e.g. http://127.0.0.1:4020/{name}.git for scripts/dev-git-remote.mjs).',
    );
  }
  const name = `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return { ...config, remoteUrl: template.replaceAll('{name}', name) };
}

/**
 * The remote's URL with its token in it, for a spec that pushes with the git CLI
 * (`publishFilesTo`/`pushChangesTo`): to set a repository up, or as somebody outside the app.
 *
 * @param remote - The repository and its token.
 * @returns The URL to push to.
 */
export function authedRemoteUrl(remote: GitTestRemoteConfig): string {
  const url = new URL(remote.remoteUrl);
  // Any username does where the token alone counts; Bitbucket's repository tokens expect this one.
  url.username = remote.accountUsername || 'x-token-auth';
  url.password = remote.token;
  return url.href;
}

// ─── Provider select + token type (shared by the import/connect/initialize dialogs) ──────────────

/**
 * Picks `provider` in a dialog's "Provider" select.
 *
 * @param dialog - The open dialog.
 * @param provider - The provider to pick.
 */
export async function selectProviderInDialog(dialog: Locator, provider: GitProvider): Promise<void> {
  await dialog.getByRole('combobox', { name: 'Provider', exact: true }).click();
  await dialog.page().getByRole('option', { name: GIT_PROVIDER_DESCRIPTORS[provider].label, exact: true }).click();
}

/**
 * Fills a connect/initialize/import dialog's credential fields the way a user would: picks the
 * provider first (an explicit pick, so the URL typed next cannot re-select it), then the remote URL
 * and the token. For a provider that asks which kind of token it is, the kind follows from the
 * config: one that signs in as its owner (with the username filled in) when an account username is
 * set, otherwise one that needs no username.
 *
 * @param dialog - The open dialog.
 * @param remote - The provider, URL, token and account username to enter.
 */
export async function fillRemoteCredentialsInDialog(dialog: Locator, remote: GitTestRemoteConfig): Promise<void> {
  await selectProviderInDialog(dialog, remote.provider);
  await dialog.getByLabel('Remote URL').fill(remote.remoteUrl);
  await dialog.getByLabel('Access token').fill(remote.token);
  const tokenKinds = GIT_PROVIDER_DESCRIPTORS[remote.provider].tokenKinds;
  if (tokenKinds === null) return;
  const wantsUsername = remote.accountUsername.length > 0;
  const kind = tokenKinds.kinds.find((candidate) => candidate.asksAccountUsername === wantsUsername);
  if (kind === undefined) throw new Error(`No ${remote.provider} token type ${wantsUsername ? 'takes' : 'skips'} a username.`);
  await dialog.getByRole('radio', { name: kind.label, exact: true }).check();
  if (wantsUsername) await dialog.getByLabel(tokenKinds.accountUsernameLabel, { exact: true }).fill(remote.accountUsername);
}

// ─── Project / file creation ──────────────────────────────────────────────────────────────────────

/**
 * Creates a project through `ProjectForm` at `/dashboard/projects/new`, follows the redirect to
 * `/dashboard`, opens the new project's card (matched by its exact accessible name, the card's
 * `aria-label={project.name}`), and returns the id captured from the resulting
 * `/dashboard/projects/<id>` URL. `name` should be unique per call (e.g. suffixed with
 * `Date.now()`) so the card lookup can never match an unrelated project.
 */
export async function createProjectViaUi(page: Page, name: string): Promise<string> {
  await page.goto('/dashboard/projects/new');
  await page.getByLabel(/Project Name/i).fill(name);
  await page.getByRole('button', { name: 'Create Project', exact: true }).click();
  await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });

  await page.getByRole('link', { name, exact: true }).click();
  await page.waitForURL(/\/dashboard\/projects\/[^/]+$/, { timeout: 15_000 });
  const match = page.url().match(/\/dashboard\/projects\/([^/?#]+)/);
  if (!match) throw new Error(`createProjectViaUi: could not extract a project id from ${page.url()}`);
  return match[1];
}

/**
 * Creates a file at the project root through the file tree's root "actions" menu (`New File` →
 * fill the dialog's name input → `Create`), and waits for the corresponding
 * `tree-node-<fileName>` node to appear. Must be called with the page already on a project's
 * editor route (e.g. straight after {@link createProjectViaUi}, which lands there).
 */
export async function createFileViaUi(page: Page, fileName: string): Promise<void> {
  await page.getByTestId('tree-root-actions').getByRole('button', { name: 'actions' }).click();
  await page.getByRole('menuitem', { name: 'New File', exact: true }).click();

  const dialog = page.getByRole('dialog').filter({ has: page.getByText('New File', { exact: true }) });
  await expect(dialog.getByText('New File', { exact: true })).toBeVisible({ timeout: 10_000 });
  await dialog.locator('input').fill(fileName);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });

  await expect(page.getByTestId(`tree-node-${fileName}`)).toBeVisible({ timeout: 10_000 });
}

// ─── Import ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Opens the dashboard's `Import from Git` dialog, fills the provider/remote URL/token/branch
 * fields, submits (`Start import`), and returns the id the app then redirects to
 * (`/dashboard/projects/<id>`). Assumes `page` is already signed in.
 *
 * Deliberately does NOT assert on the dialog's `Import succeeded — opening your project…` copy —
 * it is shown for exactly one tick before the dialog closes and navigates away, so asserting on it
 * races that navigation. The durable post-condition is the URL actually landing on the new
 * project, which is what this waits on instead.
 */
export async function importViaUi(
  page: Page,
  remote: GitTestRemoteConfig,
  options: { branch?: string } = {},
): Promise<string> {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Import from Git' }).click();

  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
  await expect(dialog.getByText('Import a repository')).toBeVisible({ timeout: 10_000 });

  await fillRemoteCredentialsInDialog(dialog, remote);
  if (options.branch) await dialog.getByLabel('Branch (optional)').fill(options.branch);

  await dialog.getByRole('button', { name: 'Start import' }).click();
  await page.waitForURL(/\/dashboard\/projects\/[^/?#]+/, { timeout: 60_000 });

  const match = page.url().match(/\/dashboard\/projects\/([^/?#]+)/);
  if (!match) throw new Error(`importViaUi: could not extract a project id from ${page.url()}`);
  return match[1];
}

// ─── Connect / initialize (project settings page) ───────────────────────────────────────────────

/**
 * On `projectId`'s settings page, opens `Initialize & publish`, fills the provider/remote
 * URL/token/branch fields, submits, and waits for the connected view (`Disconnect` button
 * visible). Leaves the browser on the settings page — callers that need the editor next should
 * navigate/open a file explicitly (e.g. via `openFileInEditor`).
 *
 * Deliberately does NOT assert on the dialog's `Repository initialized and published.` copy — it
 * is shown for exactly one tick before the dialog closes, so asserting on it races that close. The
 * durable post-conditions are the dialog actually closing and the connected view appearing, which
 * is what this waits on instead.
 */
export async function initializeViaUi(
  page: Page,
  projectId: string,
  remote: GitTestRemoteConfig,
  branch: string,
): Promise<void> {
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByText('This project is not connected to a remote git repository.')).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole('button', { name: 'Initialize & publish' }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Initialize a new repository') });
  await expect(dialog.getByText('Initialize a new repository')).toBeVisible({ timeout: 10_000 });

  await fillRemoteCredentialsInDialog(dialog, remote);
  await dialog.getByLabel('Branch (optional)').fill(branch);

  const submitButton = dialog.getByRole('button', { name: 'Initialize & publish', exact: true });
  await expect(submitButton).toBeEnabled();
  await submitButton.click();

  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 15_000 });
}

/**
 * On `projectId`'s settings page, opens `Connect to a remote`, fills the provider/remote
 * URL/token/(optional) branch fields, submits (`Connect`), and waits for the connected view
 * (`Disconnect` button visible). Leaves the browser on the settings page, same as
 * {@link initializeViaUi}.
 */
export async function connectViaUi(
  page: Page,
  projectId: string,
  remote: GitTestRemoteConfig,
  branch?: string,
): Promise<void> {
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByText('This project is not connected to a remote git repository.')).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole('button', { name: 'Connect to a remote' }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Connect a remote repository') });
  await expect(dialog.getByText('Connect a remote repository')).toBeVisible({ timeout: 10_000 });

  await fillRemoteCredentialsInDialog(dialog, remote);
  if (branch) await dialog.getByLabel('Branch (optional)').fill(branch);

  const connectButton = dialog.getByRole('button', { name: 'Connect', exact: true });
  await expect(connectButton).toBeEnabled();
  await connectButton.click();

  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible({ timeout: 15_000 });
}

// ─── Commit / push ────────────────────────────────────────────────────────────────────────────────

/** Locates the open `Commit changes` dialog. */
/**
 * Clicks a git action wherever the header currently puts it. The header shows ONE primary action
 * (resolve, pull, commit or push — whichever applies first) as a button and moves every other git
 * action into the "Git actions" menu, so the same action is a button in one state and a menu item in
 * another. Retries until the action is offered AND enabled (Commit is disabled while nothing has
 * changed, until the edit's write-back lands), closing the menu between attempts.
 */
export async function clickGitAction(
  page: Page,
  name: string | RegExp,
  options: { timeout?: number } = {},
): Promise<void> {
  const exact = typeof name === 'string';
  await expect(async () => {
    const button = page.getByRole('button', { name, exact });
    if ((await button.isVisible()) && (await button.isEnabled())) {
      await button.click();
      return;
    }
    await page.getByRole('button', { name: 'Git actions' }).click();
    const item = page.getByRole('menuitem', { name, exact });
    try {
      await expect(item).toBeEnabled({ timeout: 2000 });
    } catch (error) {
      await page.keyboard.press('Escape');
      throw error;
    }
    await item.click();
  }).toPass({ timeout: options.timeout ?? 30_000 });
}

function commitDialogLocator(page: Page): Locator {
  return page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
}

/**
 * Opens the editor header's `Commit…` dialog, waits for the just-made edit to appear as a staged
 * change, fills the commit message, and submits. Requires there to be at least one staged change —
 * for the "nothing staged" refusal case, drive the dialog directly instead (see
 * `git-commit-push.spec.ts`).
 *
 * `commit-dialog.tsx` fetches staged status exactly ONCE, when it opens — it never re-polls while
 * staying open. If the editor's debounced writeback has not yet flushed the just-typed edit into a
 * staged change by the time this first opens the dialog, "Nothing to commit." would never
 * disappear on its own. Rather than adding a direct API call here (which would race the
 * writeback's own flush through a different path), this polls for the staged change by
 * RE-OPENING the dialog until it shows up: `Escape` is a no-op here (the dialog explicitly
 * swallows it), so each retry closes via `Cancel` and reopens via `Commit…`, which re-mounts the
 * form and re-runs its on-open fetch. Uses a generous overall timeout to absorb the writeback
 * debounce.
 */
export async function commitViaUi(page: Page, message: string): Promise<void> {
  await expect(async () => {
    // Commit stays disabled until the live status shows a change, so this also waits out the
    // write-back that turns the edit into one.
    await clickGitAction(page, 'Commit', { timeout: 10_000 });
    const dialog = commitDialogLocator(page);
    await expect(dialog.getByText('Commit changes')).toBeVisible({ timeout: 10_000 });
    try {
      await expect(dialog.getByText('Nothing to commit.')).toHaveCount(0, { timeout: 3000 });
    } catch (error) {
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden({ timeout: 10_000 });
      throw error;
    }
  }).toPass({ timeout: 30_000 });

  const dialog = commitDialogLocator(page);
  await dialog.getByLabel('Commit message').fill(message);
  const commitButton = dialog.getByRole('button', { name: 'Commit', exact: true });
  await expect(commitButton).toBeEnabled({ timeout: 10_000 });
  await commitButton.click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

/**
 * Pushes through the header — targeted by the push action's ACCESSIBLE NAME, `ahead by N — push
 * available`, which it carries both as the primary button and as a "Git actions" menu item (it is
 * the primary action only when nothing outranks it, e.g. no local change waiting to be committed).
 * Deliberately does NOT match `/push/i` alone, which would also match "Preview push". Waits until
 * the push has fully landed: once the branch is no longer ahead, the ahead readout disappears.
 */
export async function pushViaUi(page: Page): Promise<void> {
  await clickGitAction(page, /push available/i);
  await expect(page.getByLabel(/commits ahead/)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByRole('button', { name: /push available/i })).toHaveCount(0, { timeout: 30_000 });
}

// ─── Pull ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Clicks the status bar's Pull button (aria-label `behind by N — pull available`), then works
 * through `PullDialog`: optionally asserts the "what pulling does to open documents" warning is
 * shown (pass `expectAffectsOpenFiles: true` for a spec that keeps the document
 * open across the pull), then confirms with `Pull` — there is no separate two-step confirm;
 * the warning plus that one button IS the confirmation.
 *
 * The Pull button now surfaces ON ITS OWN once the collaborator has pushed: the git-worker's
 * background remote-refresh sweep advances this project's remote-tracking ref, the client's
 * ahead/behind poll then sees `behind > 0`, and the button appears — no manual refresh/reload step.
 * This waits up to 30s for it. For that discovery to fit the test timeout, CI must run the worker
 * with a short `ASCIIDOCOLLAB_GIT_WORKER_BACKGROUND_REFRESH_INTERVAL_MS` (e.g. 3000); its 10 s
 * production default fits, but only for a project someone has open (an idle one is refreshed far
 * less often), and a short interval keeps the wait well inside the timeout.
 */
export async function pullViaUi(page: Page, options: { expectAffectsOpenFiles?: boolean } = {}): Promise<void> {
  const pullButton = page.getByRole('button', { name: /pull available/i });
  await expect(pullButton).toBeVisible({ timeout: 30_000 });
  await pullButton.click();

  const dialog = page.getByRole('dialog').filter({ has: page.getByText('Pull from remote') });
  await expect(dialog.getByText('Pull from remote')).toBeVisible({ timeout: 10_000 });

  if (options.expectAffectsOpenFiles) {
    await expect(dialog.getByRole('note', { name: 'What pulling does to open documents' })).toBeVisible({
      timeout: 15_000,
    });
  }

  await dialog.getByRole('button', { name: 'Pull', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

// ─── Branches ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Opens the branch switcher and creates a new branch from the current tip via `New branch` →
 * fill `Branch name` → `Create branch`. By default the dialog's "Switch to the new branch" option
 * stays ticked (matching `BranchSwitcher`'s own default), so the creation is followed by a switch
 * to the new branch — including clicking through its confirm warning when one appears, exactly as
 * {@link switchBranchViaUi} does. Pass `{ switchTo: false }` to untick it and stay on the current
 * branch.
 */
export async function createBranchViaUi(
  page: Page,
  name: string,
  options: { switchTo?: boolean } = {},
): Promise<void> {
  const switchTo = options.switchTo ?? true;
  await page.getByRole('button', { name: 'Switch branch' }).click();
  await page.getByRole('menuitem', { name: 'New branch', exact: true }).click();

  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'New branch' }) });
  await expect(dialog.getByRole('heading', { name: 'New branch' })).toBeVisible({ timeout: 10_000 });
  await dialog.getByLabel('Branch name').fill(name);
  await dialog.getByLabel('Switch to the new branch').setChecked(switchTo);
  await dialog.getByRole('button', { name: 'Create branch' }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });

  if (switchTo) await confirmBranchSwitchIfAsked(page, name);
}

/**
 * Clicks through the `BranchSwitchDialog` confirm warning when it appears. One warning covers every
 * condition the server asked about (open files and/or uncommitted changes), and its single
 * "Switch" acknowledges them all. The refusal is a git-worker round trip, so this waits for EITHER
 * the warning or the header already naming `branchName` (a switch that needed no confirmation)
 * rather than guessing a fixed window.
 */
async function confirmBranchSwitchIfAsked(page: Page, branchName: string): Promise<void> {
  const confirmButton = page.getByRole('button', { name: 'Switch', exact: true });
  const confirmDialog = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: /^(Switch|Switching…)$/ }) });
  const escaped = branchName.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const alreadySwitched = page
    .getByRole('button', { name: 'Switch branch' })
    .filter({ hasText: new RegExp(String.raw`^\s*${escaped}\s*$`) });
  const appeared = await Promise.race([
    confirmButton
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => true)
      .catch(() => false),
    alreadySwitched
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => false)
      .catch(() => false),
  ]);
  if (!appeared) return;
  await confirmButton.click();

  // A condition that appeared after the warning opened (an edit written back, a file opened) widens
  // the warning instead of failing it; one more confirmation acknowledges that too.
  const widenedAlert = confirmDialog.getByRole('alert').filter({ hasText: 'Since this warning opened' });
  const closed = confirmDialog
    .waitFor({ state: 'hidden', timeout: 15_000 })
    .then(() => false)
    .catch(() => false);
  const widened = widenedAlert
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (await Promise.race([closed, widened])) await confirmButton.click();
  await expect(confirmDialog).toBeHidden({ timeout: 15_000 });
}

/**
 * Opens the branch switcher dropdown and clicks the named branch, then — when the resulting
 * `BranchSwitchDialog` refusal-confirm appears (open files and/or uncommitted changes, worded
 * "Switch") — clicks through it. Leaves the dropdown closed either way. The branch switcher
 * and its confirm dialog have no testids, so this locates purely by role/label.
 */
export async function switchBranchViaUi(page: Page, branchName: string): Promise<void> {
  await page.getByRole('button', { name: 'Switch branch' }).click();
  await page.getByRole('menuitem', { name: branchName, exact: true }).click();
  await confirmBranchSwitchIfAsked(page, branchName);
}

// ─── Conflicts ────────────────────────────────────────────────────────────────────────────────────

/**
 * Clicks the header's destructive `Resolve conflicts` button (shown once a paused pull leaves the
 * repository `CONFLICTED`) and returns the resulting `ConflictPanel` dialog locator, once its title
 * is visible.
 */
export async function openConflictPanel(page: Page): Promise<Locator> {
  const resolveButton = page.getByRole('button', { name: 'Resolve conflicts' });
  await expect(resolveButton).toBeVisible({ timeout: 30_000 });
  await resolveButton.click();

  const panel = page.getByRole('dialog').filter({ has: page.getByText('Resolve conflicts') });
  await expect(panel.getByText('Resolve conflicts')).toBeVisible({ timeout: 10_000 });
  return panel;
}

/**
 * Opens `filePath` from the panel's conflicting-file list and returns its details region (named by
 * the path), where the whole-file actions live.
 */
async function conflictFileDetails(panel: Locator, filePath: string): Promise<Locator> {
  await panel.getByRole('tree', { name: 'Conflicting files' }).getByTitle(filePath, { exact: true }).click();
  const details = panel.getByRole('region', { name: filePath, exact: true });
  await expect(details).toBeVisible({ timeout: 10_000 });
  return details;
}

/** Resolves `filePath` with the right ("theirs") side for the whole file. */
export async function takeTheirsViaUi(panel: Locator, filePath: string): Promise<void> {
  // Both whole-file choices are buttons, the left side's first. They are named after the pane ("All
  // incoming"), which varies by operation, so the right side's is found by its place.
  const details = await conflictFileDetails(panel, filePath);
  await details
    .getByRole('group', { name: 'Whole file' })
    .getByRole('button', { name: /^All / })
    .nth(1)
    .click();
}

/** Waits for `Complete` to become enabled (every file resolved), clicks it, and waits for the panel to close. */
export async function completeConflictResolutionViaUi(panel: Locator): Promise<void> {
  const completeButton = panel.getByRole('button', { name: 'Complete' });
  await expect(completeButton).toBeEnabled({ timeout: 15_000 });
  await completeButton.click();
  await expect(panel).toBeHidden({ timeout: 20_000 });
}

/** Clicks `Undo pull`, abandoning the paused pull, and waits for the panel to close. */
export async function undoPullViaUi(panel: Locator): Promise<void> {
  await panel.getByRole('button', { name: 'Undo pull' }).click();
  await expect(panel).toBeHidden({ timeout: 20_000 });
}

// ─── Status-bar assertions ────────────────────────────────────────────────────────────────────────

/**
 * Asserts the status bar's ahead-count badge is visible — the plain `<span>` carrying
 * `aria-label="N commits ahead"` (matched by attribute rather than `getByLabel`, since it is not a
 * form control). Pass `count` to require an exact N; omit it to accept any positive count.
 */
export async function expectAheadBadge(page: Page, count?: number): Promise<void> {
  const locator =
    count === undefined
      ? page.locator('[aria-label$="commits ahead"]')
      : page.locator(`[aria-label="${count} commits ahead"]`);
  await expect(locator).toBeVisible({ timeout: 15_000 });
}

/** Same as {@link expectAheadBadge}, for the behind-count badge (`aria-label="N commits behind"`). */
export async function expectBehindBadge(page: Page, count?: number): Promise<void> {
  const locator =
    count === undefined
      ? page.locator('[aria-label$="commits behind"]')
      : page.locator(`[aria-label="${count} commits behind"]`);
  await expect(locator).toBeVisible({ timeout: 15_000 });
}

/** Asserts the status bar's sync-status readout shows `Up to date`. */
export async function expectUpToDate(page: Page): Promise<void> {
  await expect(page.getByText('Up to date', { exact: true })).toBeVisible({ timeout: 30_000 });
}

// ─── Editor content (used to simulate a collaborator's edit through their own project's UI) ──────

/**
 * Selects the whole editor content and retypes it as `content` — the UI equivalent of a
 * collaborator replacing a file's full text before committing. Used both for a second-context
 * "external collaborator" project and for the local edit half of a conflict scenario.
 */
export async function replaceEditorContentViaUi(page: Page, content: string): Promise<void> {
  await page.locator('.cm-editor .cm-content').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(content);
}
