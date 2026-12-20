import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { createAdocFile, setMainFile } from '../../helpers/editor';
import { commentOnPassage, ensureCommentsPanelOpen } from '../../helpers/review';
import { CAST, type Person, prepareCast, sessionOf, stageProject, backstage } from './cast';

/** The passage the home page's still shows: plain prose, so the checker has nothing to flag. */
const PASSAGE = [
  '== Worker capacity',
  '',
  'Plan for a utilisation of 0.7 at the peak rate.',
  'That leaves room for bursts and for the loss of a worker.',
  '',
  'Workers only read from the journal and never write to it.',
  'Disk speed on the journal hosts has no effect on worker throughput.',
  '',
  'NOTE: Measure the real cluster once it runs, and adjust.',
  '',
].join('\n');

const FILE = 'worker-capacity.adoc';
/** The still is converted to `site/ui/img/hero-still.webp` for the home page. */
const OUT = path.resolve(__dirname, '../../../../../site/video/build');

/**
 * Opens the still's file as one person, in a window the size of the still.
 *
 * @param browser - Browser to open the window in.
 * @param person - Whose session.
 * @param projectId - The staged project.
 * @returns The person's page, with the file open and synced.
 */
async function openAs(browser: Browser, person: Person, projectId: string): Promise<Page> {
  const context = await browser.newContext({ storageState: sessionOf(person), viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.goto(`/dashboard/projects/${projectId}`);
  await page.getByTestId(`tree-node-${FILE}`).click();
  await expect(page.locator('.cm-editor .cm-line').filter({ hasText: 'Worker capacity' })).toBeVisible({ timeout: 30_000 });
  return page;
}

/**
 * Puts a person's caret at the end of the line holding some text.
 *
 * @param page - The person's page.
 * @param text - Text on the line.
 */
async function caretAtEndOf(page: Page, text: string): Promise<void> {
  const line = page.locator('.cm-editor .cm-line').filter({ hasText: text }).first();
  const box = await line.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = [...range.getClientRects()];
    const last = rects.at(-1);
    return last ? { x: last.right - 1, y: last.top + last.height / 2 } : null;
  });
  if (!box) throw new Error(`No line with "${text}"`);
  await page.mouse.click(box.x, box.y);
}

/**
 * Puts a person's caret at the start of the line holding some text.
 *
 * @param page - The person's page.
 * @param text - Text on the line.
 */
async function caretAtStartOf(page: Page, text: string): Promise<void> {
  const line = page.locator('.cm-editor .cm-line').filter({ hasText: text }).first();
  const box = await line.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const first = range.getClientRects()[0];
    return first ? { x: first.left + 1, y: first.top + first.height / 2 } : null;
  });
  if (!box) throw new Error(`No line with "${text}"`);
  await page.mouse.click(box.x, box.y);
}

test('home page still', async ({ browser }) => {
  test.setTimeout(300_000);
  await prepareCast(browser);
  const owner = await backstage(browser, CAST.anaRita);
  const projectId = await stageProject(owner, [{ person: CAST.peter, role: 'editor' }, { person: CAST.wendy, role: 'editor' }]);
  // The passage is the main file, so the preview shows it as the document rather than as a stray file.
  await setMainFile(owner, projectId, await createAdocFile(owner, projectId, FILE, PASSAGE));
  await owner.context().close();

  const peter = await openAs(browser, CAST.peter, projectId);
  const ana = await openAs(browser, CAST.anaRita, projectId);
  const wendy = await openAs(browser, CAST.wendy, projectId);

  await ensureCommentsPanelOpen(wendy);
  await commentOnPassage(wendy, 'Disk speed on the journal hosts', 'Is this still true when replication is on?');
  await expect(wendy.getByTestId('comment-rail').getByText('Is this still true when replication is on?')).toBeVisible();

  // Peter's caret opens a line with a blank line above it, so his name flag covers no text.
  await caretAtStartOf(peter, 'Workers only read');
  await caretAtEndOf(ana, 'NOTE: Measure');
  await caretAtEndOf(wendy, 'Worker capacity');
  await wendy.getByRole('button', { name: 'collapse sidebar' }).click().catch(() => undefined);
  await wendy.getByRole('combobox', { name: 'Preview style' }).click();
  await wendy.getByRole('option', { name: 'Asciidocollab' }).click();
  await expect(wendy.locator('.cm-remoteCaret')).toHaveCount(2, { timeout: 15_000 });
  await expect(wendy.getByText("isn't part of the main document")).toHaveCount(0);
  await wendy.waitForTimeout(2500);
  // A caret's name flag shows on hover, as it does for anyone who points at it.
  await wendy.locator('.cm-remoteCaret').first().hover();
  await wendy.waitForTimeout(600);

  mkdirSync(OUT, { recursive: true });
  await wendy.screenshot({ path: path.join(OUT, 'hero-still.png') });
});
