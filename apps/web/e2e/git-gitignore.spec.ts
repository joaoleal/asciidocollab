import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject, createProject, createTestFile } from './helpers/test-project';
import { openFileInEditor, typeInEditor } from './helpers/review';
import {
  authedRemoteUrl,
  clickGitAction,
  importViaUi,
  initializeViaUi,
  requireEmptyRemote,
} from './helpers/git';
import { publishFilesTo } from './demo/teammate';
import { resetEditorPreferences, setEditorPreferences } from './helpers/editor-preferences';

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
    projectId = await createProject(page, `Git Ignore ${Date.now()}`);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('Repository settings open a new .gitignore in the editor, and what it names is ignored once saved', async ({ page }) => {
    const remote = requireEmptyRemote('e2e-gitignore');
    await createTestFile(page, projectId, null, 'chapter.adoc');
    await initializeViaUi(page, projectId, remote, `e2e-gitignore-${Date.now()}`);

    // The settings offer a pointer to the file, not a form of their own.
    await expect(page.getByRole('textbox', { name: /ignored files/i })).toHaveCount(0);
    await openGitignoreFromSettings(page, projectId);

    await typeInEditor(page, 'draft.adoc\n');
    await createTestFile(page, projectId, null, 'draft.adoc');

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

// A repository that already has a `.gitignore` brings it in as a text file like any other, so the
// same button opens it, editable. It used to arrive as a binary asset that opened as "Preview not
// available for binary files". The spelling check is on for this account (seeded, and put back
// afterwards), so its absence in the `.gitignore` is measured against a Markdown file where it runs.
test.describe('a .gitignore that came with an imported repository', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId = '';

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await setEditorPreferences(page, { spellcheckEnabled: true });
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
    projectId = '';
    await resetEditorPreferences(page);
  });

  test('Repository settings open it editable, checked for nothing, and what it names is ignored once saved', async ({ page }) => {
    const remote = requireEmptyRemote('e2e-imported-gitignore');
    publishFilesTo(authedRemoteUrl(remote), {
      'index.adoc': '= Handbook\n',
      '.gitignore': 'build/\n',
      'notes.md': '# Notes\n',
    });
    projectId = await importViaUi(page, remote);

    // Prose is spell-checked: a misspelling typed into the Markdown file is marked.
    await openFileInEditor(page, projectId, 'notes.md');
    await typeInEditor(page, '\nTeh wrold is round.\n');
    await expect(page.locator('.cm-editor .cm-lintRange').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('editor-word-count')).toBeVisible();

    await openGitignoreFromSettings(page, projectId);
    const content = page.locator('.cm-editor .cm-content');
    await expect(content).toContainText('build/', { timeout: 15_000 });
    await expect(page.getByText('Preview not available for binary files.')).toHaveCount(0);
    await expect(page.getByTestId('collab-banner-not-co-editable')).toHaveCount(0);
    await expect(content).toHaveAttribute('contenteditable', 'true');

    // Typing in it works, and nothing in it is taken for a misspelling or counted as words.
    await typeInEditor(page, '*.log\nteh wrold\n');
    await expect(content).toContainText('*.log');
    await expect(page.getByTestId('editor-line-count')).toHaveText('4 lines');
    await expect(page.getByTestId('editor-word-count')).toHaveCount(0);
    await expect(page.getByTestId('editor-reading-time')).toHaveCount(0);
    // As long as the Markdown file took to be marked, and then some: still nothing.
    await page.waitForTimeout(5000);
    await expect(page.locator('.cm-editor .cm-lintRange')).toHaveCount(0);

    // The saved file is what git reads: a file it now names is greyed out as ignored.
    await createTestFile(page, projectId, null, 'debug.log');
    await expect(page.getByTestId('tree-node-debug.log').getByRole('img', { name: 'Ignored' })).toBeAttached({
      timeout: 45_000,
    });
  });
});
