import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createTestFile } from './helpers/test-project';

// Menus and dialogs stay in the page while they fade out, and their entrance is a real CSS animation.
// jsdom runs neither, so what depends on them is checked here: an open dialog that must not blink, the
// focus after a menu has gone, and a second click that arrives while a dialog is leaving.

/** Opens a file row's actions menu with the mouse and clicks one of its entries. */
async function chooseRowAction(page: Page, name: string, entry: string) {
  const row = page.getByTestId(`tree-node-${name}`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.hover();
  await row.getByRole('button', { name: 'actions' }).click();
  await page.getByRole('menuitem', { name: entry }).click();
}

test.describe('Menus and dialogs that animate', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    projectId = await createProject(page, `Overlay Motion E2E ${Date.now()}`);
    await createTestFile(page, projectId, null, 'intro.adoc');
    await page.goto(`/dashboard/projects/${projectId}`);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('an open dialog does not blink when the user goes from typing to the mouse', async ({ page }) => {
    await chooseRowAction(page, 'intro.adoc', 'Rename');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // The entrance ends before the first key, as it does for a person: a key during it would cut it short,
    // and the press below would finish it. Any animation after that press was started by the press.
    const running = () => dialog.evaluate((element) => element.getAnimations().filter((animation) => animation.playState === 'running').length);
    await expect.poll(running).toBe(0);
    await dialog.getByRole('textbox').fill('');
    await page.keyboard.type('renamed.adoc');
    await expect(page.locator('html')).toHaveAttribute('data-input', 'keyboard');

    const box = await dialog.getByRole('heading').boundingBox();
    if (box === null) throw new Error('the dialog has no title on screen');
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await expect(page.locator('html')).toHaveAttribute('data-input', 'pointer');
    const after = await dialog.evaluate((element) => ({
      running: element.getAnimations().filter((animation) => animation.playState === 'running').length,
      opacity: getComputedStyle(element).opacity,
    }));
    await page.mouse.up();
    expect(after).toEqual({ running: 0, opacity: '1' });
  });

  test('a key pressed while a dialog fades out does not keep it on screen', async ({ page }) => {
    await chooseRowAction(page, 'intro.adoc', 'Delete');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // A long exit, so the key certainly lands during it.
    await page.locator('html').evaluate((element) => element.style.setProperty('--motion-exit', '20s'));
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveAttribute('data-state', 'closed');
    await page.keyboard.press('x');
    await expect(page.locator('html')).toHaveAttribute('data-input', 'keyboard');
    await expect(dialog).toHaveCount(0);
  });

  test('"Find File" chosen with the mouse leaves the cursor in the search field', async ({ page }) => {
    await expect(page.getByTestId('tree-node-intro.adoc')).toBeVisible({ timeout: 15_000 });
    // The tree header's menu is the first one; each row has its own after it.
    await page.getByRole('button', { name: 'actions' }).first().click();
    const menu = page.getByRole('menu');
    await menu.getByRole('menuitem', { name: 'Find File' }).click();
    // The menu gives the focus back only once it has faded out and gone.
    await expect(menu).toHaveCount(0);
    await expect(page.getByPlaceholder('Find file…')).toBeFocused();
    await page.keyboard.type('intro');
    await expect(page.getByPlaceholder('Find file…')).toHaveValue('intro');

    // The same with the search already open and the focus elsewhere, and the pointer moving off the entry.
    await page.getByRole('button', { name: 'next match' }).focus();
    await page.getByRole('button', { name: 'actions' }).first().click();
    await menu.getByRole('menuitem', { name: 'Find File' }).click();
    await page.mouse.move(600, 500);
    await expect(menu).toHaveCount(0);
    await expect(page.getByPlaceholder('Find file…')).toBeFocused();
  });

  test('a double click on Delete deletes once and does not bring the question back', async ({ page }) => {
    const deletions: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'DELETE') deletions.push(request.url());
    });
    await chooseRowAction(page, 'intro.adoc', 'Delete');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Delete' }).dblclick();
    await expect(page.getByTestId('tree-node-intro.adoc')).toHaveCount(0, { timeout: 15_000 });
    await expect(dialog).toHaveCount(0);
    expect(deletions).toHaveLength(1);
  });
});
