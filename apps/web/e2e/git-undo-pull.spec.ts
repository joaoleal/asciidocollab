import { test, expect } from '@playwright/test';
import { publishFilesTo, pushChangesTo } from './demo/teammate';
import { authedRemoteUrl, clickGitAction, importViaUi, pullViaUi, requireEmptyRemote } from './helpers/git';
import { openFileInEditor } from './helpers/review';
import { cleanupProject, signIn } from './helpers/test-project';
import { ensureTestUser } from './helpers/test-user';

// "Undo the last pull" puts every file back to how it was before the pull. Whatever anyone did to the
// project in the meantime would go with it, so it only works while nobody has. Needs the same writable
// git remote as the other git specs (see helpers/git.ts) plus the git-worker running.

test.describe('Undoing a pull', () => {
  let projectId = '';

  test.beforeAll(async () => {
    await ensureTestUser();
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId !== '') await cleanupProject(page, projectId);
  });

  test("is refused once a colleague has edited the project, and the colleague's work stays", async ({ page, browser }) => {
    const remote = requireEmptyRemote('e2e-undo-pull');
    publishFilesTo(authedRemoteUrl(remote), {
      'guide.adoc': '= Guide\n\nInstall the tools.\n',
      'notes.adoc': '= Notes\n\nNothing yet.\n',
    });
    projectId = await importViaUi(page, remote);
    await openFileInEditor(page, projectId, 'guide.adoc');
    pushChangesTo(authedRemoteUrl(remote), 'main', 'Name the tools', ({ write }) =>
      write('guide.adoc', '= Guide\n\nInstall pnpm and Docker.\n'),
    );
    await clickGitAction(page, 'Check for updates');
    await pullViaUi(page);
    const editor = page.locator('.cm-editor .cm-content');
    await expect(editor).toContainText('Install pnpm and Docker.', { timeout: 20_000 });
    const undo = page.getByRole('button', { name: 'Undo the last pull' });
    await expect(undo).toBeEnabled();

    const context = await browser.newContext();
    try {
      const colleague = await context.newPage();
      await signIn(colleague);
      await openFileInEditor(colleague, projectId, 'notes.adoc');
      const notes = colleague.locator('.cm-editor .cm-content');
      await notes.click();
      await colleague.keyboard.press('Control+End');
      await colleague.keyboard.type('Two hours of work.');

      // Pressed at once, while the colleague's edit is not even saved to the project's files yet.
      const answer = page.waitForResponse((response) => response.url().endsWith('/git/undo-pull'));
      await undo.click();
      const refusal = await answer;
      expect(refusal.status()).toBe(409);

      await expect(page.getByText('Nothing was undone: notes.adoc changed after this pull')).toBeVisible({ timeout: 15_000 });
      // Asking again could not end differently, so the offer is gone.
      await expect(undo).toHaveCount(0);
      await expect(editor).toContainText('Install pnpm and Docker.');
      await expect(notes).toContainText('Two hours of work.');

      // Not only on screen: a fresh look at the project shows both as well.
      await openFileInEditor(page, projectId, 'notes.adoc');
      await expect(editor).toContainText('Two hours of work.', { timeout: 15_000 });
      await openFileInEditor(page, projectId, 'guide.adoc');
      await expect(editor).toContainText('Install pnpm and Docker.', { timeout: 15_000 });
    } finally {
      await context.close();
    }
  });
});
