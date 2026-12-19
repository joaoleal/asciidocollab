import { test, expect, type Browser, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject, createTestFile } from './helpers/test-project';
import { openFileInEditor } from './helpers/review';
import { createBranchesOn, publishFilesTo, pushChangesTo } from './demo/teammate';
import {
  authedRemoteUrl,
  clickGitAction,
  commitViaUi,
  completeConflictResolutionViaUi,
  importViaUi,
  openConflictPanel,
  pullViaUi,
  replaceEditorContentViaUi,
  requireEmptyRemote,
  switchBranchViaUi,
  takeTheirsViaUi,
} from './helpers/git';

// Uses the stack's git remote (see helpers/git.ts).
// A genuine merge conflict needs BOTH sides to have diverged: somebody else pushes a change to the same
// line this project edits locally (without pushing) — so the pull below pauses on a real conflict
// rather than fast-forwarding.

const FILE_NAME = 'conflicts.adoc';

test.describe('Git conflicts — a pull that collides with an unpushed local commit pauses for resolution', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('resolving the conflicting file with the incoming side completes the pull with the remote wording', async ({
    page,
  }) => {
    const remote = requireEmptyRemote('e2e-conflicts');
    const url = authedRemoteUrl(remote);
    publishFilesTo(url, { [FILE_NAME]: 'Shared line one\nShared line two — original wording\n' });
    projectId = await importViaUi(page, remote);
    await openFileInEditor(page, projectId, FILE_NAME);

    // Local side: edit the shared line and commit it locally — deliberately WITHOUT pushing, so the
    // branch is ahead of the remote when the collaborator's push below lands.
    await replaceEditorContentViaUi(page, 'Shared line one\nShared line two — LOCAL edit\n');
    await commitViaUi(page, 'Local edit of the shared line');

    // A collaborator working outside the app edits the very same line differently and pushes first.
    pushChangesTo(url, 'main', 'External edit of the shared line', ({ write }) =>
      write(FILE_NAME, 'Shared line one\nShared line two — REMOTE edit\n'),
    );
    await clickGitAction(page, 'Check for updates');

    // Pull: with both a local commit ahead and a conflicting remote commit, this pauses on conflict
    // rather than completing — the header's destructive "Resolve conflicts" button is how that
    // becomes visible.
    await pullViaUi(page);

    // The project tree marks the file too, so the conflict is visible without opening the panel.
    const treeRow = page.getByTestId(`tree-node-${FILE_NAME}`);
    await expect(treeRow.getByLabel(/conflict/i)).toBeVisible({ timeout: 15_000 });

    const conflictPanel = await openConflictPanel(page);
    await expect(conflictPanel.getByRole('tree', { name: 'Conflicting files' }).getByText(FILE_NAME)).toBeVisible({
      timeout: 15_000,
    });

    // Nothing is resolved yet — Complete stays disabled.
    const completeButton = conflictPanel.getByRole('button', { name: 'Complete' });
    await expect(completeButton).toBeDisabled();

    await takeTheirsViaUi(conflictPanel, FILE_NAME);
    await expect(completeButton).toBeEnabled({ timeout: 15_000 });

    await completeConflictResolutionViaUi(conflictPanel);

    // The pull finished: the destructive conflicts button is gone, and the remote's wording won.
    await expect(page.getByRole('button', { name: 'Resolve conflicts' })).toHaveCount(0, { timeout: 20_000 });
    await expect(treeRow.getByLabel(/conflict/i)).toHaveCount(0);
    // ...and the banner that announced the pause no longer claims conflicts need resolving.
    await expect(page.getByText('Pull paused — conflicts need resolving.')).toHaveCount(0);
    await expect(page.locator('.cm-editor .cm-content')).toContainText('Shared line two — REMOTE edit', {
      timeout: 20_000,
    });
  });

  test('a half-done merge is still there after resolving another file, and is what the pull ends with', async ({ page }) => {
    const remote = requireEmptyRemote('e2e-two-conflicts');
    const url = authedRemoteUrl(remote);
    const OTHER_FILE = 'other.adoc';
    publishFilesTo(url, { [FILE_NAME]: 'Shared line, original\n', [OTHER_FILE]: 'Other line, original\n' });
    projectId = await importViaUi(page, remote);
    await openFileInEditor(page, projectId, OTHER_FILE);
    await replaceEditorContentViaUi(page, 'Other line, local\n');
    await openFileInEditor(page, projectId, FILE_NAME);
    await replaceEditorContentViaUi(page, 'Shared line, local\n');
    await commitViaUi(page, 'Local edits');
    pushChangesTo(url, 'main', 'External edits', ({ write }) => {
      write(FILE_NAME, 'Shared line, remote\n');
      write(OTHER_FILE, 'Other line, remote\n');
    });
    await clickGitAction(page, 'Check for updates');
    await pullViaUi(page);

    const panel = await openConflictPanel(page);
    const files = panel.getByRole('tree', { name: 'Conflicting files' });
    await files.getByTitle(FILE_NAME, { exact: true }).click();
    await panel.getByRole('region', { name: FILE_NAME }).getByRole('button', { name: 'Open merge editor' }).click();
    const result = panel.getByRole('textbox', { name: /^Result/ });
    await result.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Merged by hand');

    await takeTheirsViaUi(panel, OTHER_FILE);
    await expect(panel.getByText('1 of 2 files resolved')).toBeVisible({ timeout: 15_000 });
    const complete = panel.getByRole('button', { name: 'Complete' });
    await expect(complete).toBeDisabled();

    await files.getByTitle(FILE_NAME, { exact: true }).click();
    await expect(result).toHaveText('Merged by hand');
    await panel.getByRole('button', { name: 'Mark resolved' }).click();
    await panel.getByRole('button', { name: 'Save merge' }).click();
    await expect(panel.getByText('All 2 files resolved')).toBeVisible({ timeout: 15_000 });
    await completeConflictResolutionViaUi(panel);

    await expect(page.locator('.cm-editor .cm-content')).toContainText('Merged by hand', { timeout: 20_000 });
  });
});

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.locator('.cm-editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

test.describe('Git conflicts — a branch switch that collides with uncommitted work', () => {
  const RENAMED_TEXT = '= Glossary\n\nBranch:: a line of work\nCommit:: a saved state\nMerge:: both combined\n';

  let projectId = '';

  test.beforeAll(async () => {
    await ensureTestUser();
  });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId !== '') await cleanupProject(page, projectId);
    projectId = '';
  });

  /** A project on the branch `drafts`, whose branch `main` has changed the line edited here, and other files. */
  async function projectAboutToSwitch(page: Page): Promise<void> {
    const remote = requireEmptyRemote('e2e-switch-conflict');
    const url = authedRemoteUrl(remote);
    publishFilesTo(url, {
      'guide.adoc': '= Guide\n\nInstall the tools.\n',
      'notes.adoc': '= Notes\n\nNothing yet.\n',
      'obsolete.adoc': '= Obsolete\n\nOld.\n',
      'terms.adoc': RENAMED_TEXT,
    });
    createBranchesOn(url, 'main', ['drafts']);
    pushChangesTo(url, 'main', 'Rework the chapters', ({ write, remove, move }) => {
      write('guide.adoc', '= Guide\n\nInstall pnpm.\n');
      write('appendix.adoc', '= Appendix\n\nNew on main.\n');
      remove('obsolete.adoc');
      move('terms.adoc', 'glossary.adoc');
    });
    projectId = await importViaUi(page, remote, { branch: 'drafts' });
    await openFileInEditor(page, projectId, 'guide.adoc');
    await createTestFile(page, projectId, null, 'ideas.adoc');
    await openFileInEditor(page, projectId, 'guide.adoc');
    await replaceEditorContentViaUi(page, '= Guide\n\nInstall Docker.\n');
    await expect(page.getByRole('button', { name: 'Commit' })).toBeEnabled({ timeout: 30_000 });
  }

  /** Opens files as a colleague, one tab each, before the switch: while it is paused no file can be opened to edit. */
  async function openAsColleague(browser: Browser, fileNames: readonly string[]): Promise<Page[]> {
    const context = await browser.newContext();
    const tabs: Page[] = [];
    for (const fileName of fileNames) {
      const tab = await context.newPage();
      if (tabs.length === 0) await signIn(tab);
      await openFileInEditor(tab, projectId, fileName);
      tabs.push(tab);
    }
    return tabs;
  }

  test('completing it brings every file of the branch, keeps all other work, and asks again about a later edit', async ({
    page,
    browser,
  }) => {
    test.slow();
    await projectAboutToSwitch(page);
    const treeNode = (name: string) => page.getByTestId(`tree-node-${name}`);
    const text = page.locator('.cm-editor .cm-content');
    const [guideTab, notesTab] = await openAsColleague(browser, ['guide.adoc', 'notes.adoc']);
    const colleagueText = guideTab.locator('.cm-editor .cm-content');
    try {
      await expect(colleagueText).toContainText('Install Docker.', { timeout: 15_000 });
      await switchBranchViaUi(page, 'main');
      const panel = await openConflictPanel(page);
      const files = panel.getByRole('tree', { name: 'Conflicting files' });
      await expect(files.getByText('guide.adoc')).toBeVisible({ timeout: 15_000 });
      await expect(files.getByRole('treeitem')).toHaveCount(1);
      const complete = panel.getByRole('button', { name: 'Complete' });
      await takeTheirsViaUi(panel, 'guide.adoc');
      await expect(complete).toBeEnabled({ timeout: 15_000 });

      // While it is paused, the project is what it was: same branch, same files, same text.
      await expect(guideTab.getByRole('button', { name: 'Switch branch' })).toContainText('drafts');
      for (const name of ['obsolete.adoc', 'terms.adoc', 'ideas.adoc']) {
        await expect(guideTab.getByTestId(`tree-node-${name}`)).toBeVisible();
      }
      await expect(colleagueText).toContainText('Install Docker.');

      // The answer was given for a text that is no longer the one in the project.
      await typeAtEnd(guideTab, 'Written by a colleague.');
      await expect(text).toContainText('Written by a colleague.', { timeout: 15_000 });
      await complete.click();
      await expect(panel.getByText('Files changed while the conflict was open')).toBeVisible({ timeout: 15_000 });
      await expect(complete).toBeDisabled();
      await expect(colleagueText).toContainText('Written by a colleague.');

      // An edit to a file that is not in conflict needs no answer; it only has to survive.
      await typeAtEnd(notesTab, 'Two hours of work.');

      await takeTheirsViaUi(panel, 'guide.adoc');
      await completeConflictResolutionViaUi(panel);

      await expect(page.getByRole('button', { name: 'Switch branch' })).toContainText('main', { timeout: 30_000 });
      for (const name of ['appendix.adoc', 'glossary.adoc', 'ideas.adoc']) {
        await expect(treeNode(name)).toBeVisible({ timeout: 15_000 });
      }
      for (const name of ['obsolete.adoc', 'terms.adoc']) await expect(treeNode(name)).toHaveCount(0);
      for (const editor of [text, colleagueText]) {
        await expect(editor).toContainText('Install Docker.', { timeout: 15_000 });
        await expect(editor).toContainText('Written by a colleague.');
      }
      await expect(notesTab.locator('.cm-editor .cm-content')).toContainText('Two hours of work.');

      // Not only on screen: the project's files hold it all.
      const opened: ReadonlyArray<readonly [string, string]> = [
        ['notes.adoc', 'Two hours of work.'],
        ['appendix.adoc', 'New on main.'],
        ['glossary.adoc', 'both combined'],
      ];
      for (const [name, content] of opened) {
        await openFileInEditor(page, projectId, name);
        await expect(text).toContainText(content, { timeout: 15_000 });
      }
      // My work and the colleague's are still uncommitted, and only those.
      await clickGitAction(page, 'Commit');
      const pending = page.getByRole('dialog').filter({ has: page.getByText('Commit changes') });
      for (const name of ['guide.adoc', 'ideas.adoc', 'notes.adoc']) {
        await expect(pending.getByText(name).first()).toBeVisible({ timeout: 15_000 });
      }
      await expect(pending.getByText('appendix.adoc')).toHaveCount(0);
    } finally {
      await guideTab.context().close();
    }
  });

  test('a file opened while it is paused shows its text, takes no typing that would be lost, and can be edited afterwards', async ({
    page,
    browser,
  }) => {
    test.slow();
    await projectAboutToSwitch(page);
    await switchBranchViaUi(page, 'main');
    const panel = await openConflictPanel(page);

    const context = await browser.newContext();
    try {
      // Opened only now, so the server has no editing session to give for this file.
      const tab = await context.newPage();
      await signIn(tab);
      await openFileInEditor(tab, projectId, 'notes.adoc');
      const text = tab.locator('.cm-editor .cm-content');
      await expect(text).toContainText('Nothing yet.');
      await expect(text).toHaveAttribute('contenteditable', 'false');
      const banner = tab.getByTestId('collab-banner-refused');
      await expect(banner).toContainText('A branch switch is waiting for a decision about its conflicts');
      await expect(banner).toContainText('read-only');

      await typeAtEnd(tab, 'Typed too early.');
      await expect(text).not.toContainText('Typed too early.');

      // The decision is one click away for somebody who may make it.
      await banner.getByRole('button', { name: 'Open conflicts' }).click();
      const theirPanel = tab.getByRole('dialog').filter({ has: tab.getByText('Resolve conflicts') });
      await expect(theirPanel.getByRole('tree', { name: 'Conflicting files' }).getByText('guide.adoc')).toBeVisible({ timeout: 15_000 });
      await theirPanel.getByRole('button', { name: 'Decide later' }).click();
      await expect(theirPanel).toBeHidden();

      await takeTheirsViaUi(panel, 'guide.adoc');
      await completeConflictResolutionViaUi(panel);

      // Nobody reloads the page: it becomes an editor by itself, with the same text.
      await expect(text).toHaveAttribute('contenteditable', 'true', { timeout: 30_000 });
      await expect(banner).toHaveCount(0);
      await expect(text).toContainText('Nothing yet.');
      await expect(text).not.toContainText('Typed too early.');
      await typeAtEnd(tab, 'Typed in time.');

      await openFileInEditor(page, projectId, 'notes.adoc');
      await expect(page.locator('.cm-editor .cm-content')).toContainText('Typed in time.', { timeout: 15_000 });
    } finally {
      await context.close();
    }
  });

  test('undoing it leaves the project on its branch with the work in place', async ({ page }) => {
    await projectAboutToSwitch(page);
    await switchBranchViaUi(page, 'main');
    const panel = await openConflictPanel(page);
    await panel.getByRole('button', { name: 'Undo switch' }).click();
    await expect(panel).toBeHidden({ timeout: 20_000 });

    await expect(page.getByRole('button', { name: 'Resolve conflicts' })).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Switch branch' })).toContainText('drafts');
    await expect(page.locator('.cm-editor .cm-content')).toContainText('Install Docker.');
    for (const name of ['obsolete.adoc', 'terms.adoc', 'ideas.adoc']) await expect(page.getByTestId(`tree-node-${name}`)).toBeVisible();
    await expect(page.getByTestId('tree-node-appendix.adoc')).toHaveCount(0);
  });
});
