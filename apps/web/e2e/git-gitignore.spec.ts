import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { typeInEditor } from './helpers/review';
import { clickGitAction, createFileViaUi, createProjectViaUi, initializeViaUi, requireEmptyRemote } from './helpers/git';

// The project's `.gitignore` is an ordinary file the user edits in the editor. Repository settings
// only point at it; what git ignores follows the saved file, in the file tree and in the commit
// dialog. Needs a writable test remote and the git worker, like the other git specs.

/** Opens the `.gitignore` through Repository settings and waits for the editor to show it. */
async function openGitignoreFromSettings(page: Page, projectId: string): Promise<void> {
  await page.goto(`/dashboard/projects/${projectId}/settings?section=repository`);
  await expect(page.getByText(/never committed/)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Open .gitignore' }).click();
  await page.waitForURL(new RegExp(`/dashboard/projects/${projectId}$`), { timeout: 15_000 });
  await expect(page.getByTestId('tree-node-.gitignore')).toHaveAttribute('aria-current', 'true', { timeout: 15_000 });
  await expect(page.locator('.cm-editor .cm-content')).toBeVisible({ timeout: 15_000 });
}

test.describe('the project’s .gitignore, edited as a file', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    projectId = await createProjectViaUi(page, `Git Ignore ${Date.now()}`);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('Repository settings open a new .gitignore in the editor, and what it names is ignored once saved', async ({ page }) => {
    const remote = requireEmptyRemote('e2e-gitignore');
    await createFileViaUi(page, 'chapter.adoc');
    await initializeViaUi(page, projectId, remote, `e2e-gitignore-${Date.now()}`);

    // The settings offer a pointer to the file, not a form of their own.
    await expect(page.getByRole('textbox', { name: /ignored files/i })).toHaveCount(0);
    await openGitignoreFromSettings(page, projectId);

    await typeInEditor(page, 'draft.adoc\n');
    await createFileViaUi(page, 'draft.adoc');

    // The tree greys the file out once the saved .gitignore reaches git.
    await expect(page.getByTestId('tree-node-draft.adoc').getByRole('img', { name: 'Ignored' })).toBeAttached({
      timeout: 45_000,
    });

    // The commit dialog lists it as ignored and offers the .gitignore itself as a change.
    await clickGitAction(page, 'Commit', { timeout: 30_000 });
    const dialog = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
    await expect(dialog.getByRole('treeitem', { name: /\.gitignore/ })).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole('treeitem', { name: /draft\.adoc/ })).toHaveCount(0);
    const ignored = dialog.getByRole('button', { name: /^Ignored files/ });
    await expect(ignored).toHaveText(/Ignored files \(1\)/, { timeout: 15_000 });
    await ignored.click();
    await expect(dialog.getByRole('tree', { name: 'Ignored files' })).toContainText('draft.adoc');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // Opening it again finds the same file rather than creating a second one.
    await openGitignoreFromSettings(page, projectId);
    await expect(page.locator('.cm-editor .cm-content')).toContainText('draft.adoc', { timeout: 15_000 });
    await expect(page.getByTestId('tree-node-.gitignore')).toHaveCount(1);

    // Emptying it brings the file back as a change to commit.
    await page.locator('.cm-editor .cm-content').click();
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('tree-node-draft.adoc').getByRole('img', { name: 'Ignored' })).toHaveCount(0, {
      timeout: 45_000,
    });
  });
});
