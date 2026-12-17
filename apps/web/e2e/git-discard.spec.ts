import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { openFileInEditor } from './helpers/review';
import { authedRemoteUrl, clickGitAction, importViaUi, requireEmptyRemote } from './helpers/git';
import { publishFilesTo } from './demo/teammate';

// Discarding cannot be undone, so nobody may be able to confirm a list that is incomplete or out of
// date. Needs the same writable git remote as the other git specs (see helpers/git.ts) plus the
// git-worker running.

const REFERENCE_PAGES = 1500;

/** Every distinct state of the dialog's Discard button and title, recorded inside the page as it changes. */
interface DialogState {
  title: string;
  enabled: boolean;
}

declare global {
  // eslint wants `var` in a global declaration; it is the only form TypeScript merges into `globalThis`.
  var discardDialogStates: DialogState[] | undefined;
}

/** Starts recording each state the discard dialog passes through, so a moment too short to poll is still seen. */
async function recordDialogStates(page: Page): Promise<void> {
  await page.evaluate(() => {
    const states: DialogState[] = [];
    globalThis.discardDialogStates = states;
    const record = () => {
      const dialog = document.querySelector('[data-testid="discard-dialog"]');
      if (!dialog) return;
      const button = [...dialog.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === 'Discard');
      if (!button) return;
      const state = {
        title: dialog.querySelector('h2')?.textContent ?? '',
        enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true',
      };
      const last = states.at(-1);
      if (last?.title !== state.title || last.enabled !== state.enabled) states.push(state);
    };
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

/** The dialog's Discard button. */
function discardButton(dialog: Locator): Locator {
  return dialog.getByRole('button', { name: 'Discard', exact: true });
}

/** Adds text at the end of the open document. */
async function appendToDocument(page: Page, text: string): Promise<void> {
  await page.locator('.cm-editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

/** Opens the dialog on the list holding only my own edit. */
async function openReviewedList(page: Page): Promise<{ dialog: Locator; list: Locator }> {
  await clickGitAction(page, 'Discard changes');
  const dialog = page.getByTestId('discard-dialog');
  const list = dialog.getByRole('tree', { name: 'Files to discard' });
  await expect(list.getByText('guide.adoc')).toBeVisible({ timeout: 30_000 });
  await expect(discardButton(dialog)).toBeEnabled();
  return { dialog, list };
}

test.describe('Git discard — only what the user has seen is ever thrown away', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId = '';

  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
    projectId = '';
  });

  test('Discard stays dead until every file of a just-deleted folder is listed', async ({ page }) => {
    test.setTimeout(300_000);
    const remote = requireEmptyRemote('e2e-discard');
    const files: Record<string, string> = { 'guide.adoc': '= Guide\n\nInstall the tools.\n' };
    for (let index = 0; index < REFERENCE_PAGES; index += 1) {
      files[`reference/part-${index % 10}/page-${index}.adoc`] = `= Page ${index}\n\nReference text.\n`;
    }
    publishFilesTo(authedRemoteUrl(remote), files);
    projectId = await importViaUi(page, remote);
    await openFileInEditor(page, projectId, 'guide.adoc');
    // One edit first, so that discarding is on offer while the folder is still being deleted.
    await appendToDocument(page, 'A MISTAKE.');
    await expect(page.getByRole('button', { name: 'Commit' })).toBeEnabled({ timeout: 30_000 });
    await recordDialogStates(page);

    const folder = page.getByTestId('tree-node-reference');
    await folder.hover();
    await folder.getByRole('button', { name: 'actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    // Straight away: the deletion has only just been asked for.
    const opened = Date.now();
    await clickGitAction(page, 'Discard changes');

    const dialog = page.getByTestId('discard-dialog');
    await expect(dialog.getByText('Checking for changes…')).toBeVisible();
    await expect(discardButton(dialog)).toBeDisabled();

    const complete = `Discard changes to ${(REFERENCE_PAGES + 1).toLocaleString('en')} files?`;
    await expect(dialog.getByRole('heading', { name: complete })).toBeVisible({ timeout: 120_000 });
    await expect(discardButton(dialog)).toBeEnabled();
    test.info().annotations.push({ type: 'timing', description: `complete list after ${Date.now() - opened} ms` });

    // Not once on the way there could the button be pressed.
    const states = await page.evaluate(() => globalThis.discardDialogStates ?? []);
    expect(states.length).toBeGreaterThan(1);
    expect(states.filter((state) => state.enabled && state.title !== complete)).toEqual([]);

    const confirmed = Date.now();
    await discardButton(dialog).click();
    await expect(dialog).toBeHidden({ timeout: 120_000 });
    test.info().annotations.push({ type: 'timing', description: `discarded in ${Date.now() - confirmed} ms` });
    await expect(folder).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.cm-editor .cm-content')).not.toContainText('MISTAKE', { timeout: 60_000 });
  });

  /** Imports a small project, leaves an edit of my own in it, and has a colleague open the other file. */
  async function shareProjectWithColleague(page: Page, browser: Browser): Promise<Page> {
    const remote = requireEmptyRemote('e2e-discard-race');
    publishFilesTo(authedRemoteUrl(remote), {
      'guide.adoc': '= Guide\n\nInstall the tools.\n',
      'notes.adoc': '= Notes\n\nNothing yet.\n',
    });
    projectId = await importViaUi(page, remote);
    await openFileInEditor(page, projectId, 'guide.adoc');
    await appendToDocument(page, 'My own mistake.');
    await expect(page.getByRole('button', { name: 'Commit' })).toBeEnabled({ timeout: 30_000 });

    const context = await browser.newContext();
    const colleague = await context.newPage();
    await signIn(colleague);
    await openFileInEditor(colleague, projectId, 'notes.adoc');
    return colleague;
  }

  test("a colleague's edit made while the list is open has to be reviewed first", async ({ page, browser }) => {
    test.slow();
    const colleague = await shareProjectWithColleague(page, browser);
    try {
      const { dialog, list } = await openReviewedList(page);
      // What would be lost is on screen: the diff of the listed file.
      const changes = dialog.getByRole('region', { name: 'What changes' });
      await expect(changes.locator('.cm-merge-a')).toContainText('My own mistake.', { timeout: 15_000 });
      await expect(changes.locator('.cm-merge-b')).toContainText('Install the tools.');
      await expect(changes.locator('.cm-merge-b')).not.toContainText('My own mistake.');

      await appendToDocument(colleague, 'Two hours of work.');

      await expect(dialog.getByRole('alert')).toContainText('The files changed since this list was shown', { timeout: 30_000 });
      await expect(discardButton(dialog)).toBeDisabled();
      // The list is not swapped under the user's eyes.
      await expect(list.getByText('notes.adoc')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Review the updated list' }).click();
      await expect(list.getByText('notes.adoc')).toBeVisible({ timeout: 30_000 });
      await expect(discardButton(dialog)).toBeEnabled();

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(colleague.locator('.cm-editor .cm-content')).toContainText('Two hours of work.');
    } finally {
      await colleague.context().close();
    }
  });

  test('a list the page did not notice is out of date is refused by the server, discarding nothing', async ({ page, browser }) => {
    test.slow();
    // Cut this page off from the live updates (they arrive through a shared worker), so its dialog goes
    // on offering a list that is no longer complete.
    await page.addInitScript(() => Reflect.deleteProperty(globalThis, 'SharedWorker'));
    const colleague = await shareProjectWithColleague(page, browser);
    try {
      const { dialog, list } = await openReviewedList(page);
      await appendToDocument(colleague, 'Two hours of work.');
      await expect(colleague.getByRole('button', { name: 'Commit' })).toBeEnabled({ timeout: 30_000 });

      await expect(discardButton(dialog)).toBeEnabled();
      const answer = page.waitForResponse((response) => response.url().endsWith('/git/discard'));
      await discardButton(dialog).click();
      const refusal = await answer;
      expect(refusal.status()).toBe(409);

      await expect(dialog.getByRole('alert')).toContainText('Nothing was discarded', { timeout: 30_000 });
      await expect(discardButton(dialog)).toBeDisabled();
      await expect(page.locator('.cm-editor .cm-content').first()).toContainText('My own mistake.');
      await expect(colleague.locator('.cm-editor .cm-content')).toContainText('Two hours of work.');

      await dialog.getByRole('button', { name: 'Review the updated list' }).click();
      await expect(list.getByText('notes.adoc')).toBeVisible({ timeout: 30_000 });
      await discardButton(dialog).click();
      await expect(dialog).toBeHidden({ timeout: 60_000 });
      await expect(colleague.locator('.cm-editor .cm-content')).not.toContainText('Two hours of work.', { timeout: 30_000 });
    } finally {
      await colleague.context().close();
    }
  });
});
