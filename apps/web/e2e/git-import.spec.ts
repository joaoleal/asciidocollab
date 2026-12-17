import { test, expect } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { importViaUi, requireRemote, selectProviderInDialog } from './helpers/git';

// Requires a real, reachable, WRITABLE test git remote (GIT_E2E_REMOTE_URL / GIT_E2E_REMOTE_TOKEN /
// optionally GIT_E2E_REMOTE_PROVIDER — see helpers/git.ts) plus apps/api + the git-worker running.

test.describe('Git import — a remote repository clones into a new project the importer owns', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  // Populated only once the import actually creates a project, so cleanup stays a no-op otherwise.
  let importedProjectId: string | undefined;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (importedProjectId) await cleanupProject(page, importedProjectId);
    importedProjectId = undefined;
  });

  test('cloning the test remote through the dashboard\'s Import dialog produces a new project, ready to open with its files and history intact', async ({
    page,
  }) => {
    const remote = requireRemote();

    importedProjectId = await importViaUi(page, remote);

    // Landed straight in the new project's editor, its file tree already populated from the clone.
    await expect(page.getByText(/loading\.\.\./i)).not.toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId('file-tree')).toBeVisible({ timeout: 10_000 });

    // It carries a real, connected repository — not a placeholder — with a resolved branch and a
    // normal, caught-up sync state.
    // The branch switcher names the checked-out branch once it has resolved; before that it reads
    // "Loading…".
    const branchSwitcher = page.getByRole('button', { name: 'Switch branch' });
    await expect(branchSwitcher).toBeVisible({ timeout: 15_000 });
    await expect(branchSwitcher).toHaveText(/^(?!.*Loading).*\S/, { timeout: 15_000 });
    await expect(page.getByText('Up to date', { exact: true })).toBeVisible({ timeout: 20_000 });
  });

  test('starting an import from an unreachable remote surfaces a visible error in the dialog, and never navigates away', async ({
    page,
  }) => {
    requireRemote();

    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Import from Git' }).click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByText('Import a repository') });
    await expect(dialog.getByText('Import a repository')).toBeVisible({ timeout: 10_000 });

    await selectProviderInDialog(dialog, 'github');
    await dialog.getByLabel('Remote URL').fill('https://example.invalid/definitely-not-a-real/repository.git');
    const token = dialog.getByLabel('Access token');
    await token.fill('not-a-real-token');
    // Enter, not a click on Start import: the server can refuse the address within milliseconds, and
    // from then on the button is held. A submit made just before or just after must end the same way.
    await token.press('Enter');

    await expect(dialog.getByRole('alert')).toBeVisible({ timeout: 60_000 });
    await expect(dialog.getByRole('button', { name: 'Start import' })).toBeDisabled();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});
