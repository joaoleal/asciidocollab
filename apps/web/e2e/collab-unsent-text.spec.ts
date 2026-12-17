import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createTestFile } from './helpers/test-project';
import { openFileInEditor } from './helpers/review';

const COLLAB_URL = process.env.NEXT_PUBLIC_COLLAB_URL ?? 'ws://localhost:4002';

/** Puts the page's collaboration connections behind a switch. Everything else stays reachable. */
async function connectionSwitch(page: Page) {
  const open = new Set<WebSocketRoute>();
  let connected = true;
  await page.routeWebSocket((url) => url.host === new URL(COLLAB_URL).host, (socket) => {
    if (!connected) {
      void socket.close();
      return;
    }
    open.add(socket);
    socket.connectToServer();
  });
  return {
    async cut() {
      connected = false;
      await Promise.all([...open].map((socket) => socket.close()));
      open.clear();
    },
    restore() {
      connected = true;
    },
  };
}

test.describe('Text typed while the collaboration server cannot be reached', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId = '';

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('survives a file switch and leaving the project, and reaches a second client after the reconnect', async ({ page, browser }) => {
    test.slow();
    const connection = await connectionSwitch(page);
    await signIn(page);
    projectId = await createProject(page, `Collab Unsent ${Date.now()}`);
    for (const name of ['typed.adoc', 'other.adoc']) await createTestFile(page, projectId, null, name);

    const editor = page.locator('.cm-editor .cm-content');
    const statusBar = page.getByTestId('editor-status-bar');
    await openFileInEditor(page, projectId, 'typed.adoc');
    await expect(editor).toHaveAttribute('contenteditable', 'true', { timeout: 15_000 });
    await editor.click();
    await page.keyboard.type('Before. ');
    await expect(statusBar.getByText('Saved', { exact: true })).toBeVisible();

    await connection.cut();
    await expect(page.getByTestId('collab-banner-reconnecting')).toBeVisible();
    await page.keyboard.type('Typed without a connection.');
    await expect(statusBar.getByText('Unsaved', { exact: true })).toBeVisible();

    // Another file, then out of the project: nothing but this page knows the text.
    await page.getByTestId('tree-node-other.adoc').click();
    const notice = page.getByTestId('held-text-notice');
    await expect(notice).toContainText('What you typed last in “typed.adoc” is not saved yet');
    await page.getByRole('link', { name: 'Back to projects' }).click();
    await page.waitForURL(/\/dashboard$/);
    await expect(notice).toBeVisible();

    // Closing the page asks first, and staying keeps the text.
    const question = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await question;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();

    const context = await browser.newContext();
    try {
      const second = await context.newPage();
      await signIn(second);
      await openFileInEditor(second, projectId, 'typed.adoc');
      const secondEditor = second.locator('.cm-editor .cm-content');
      await expect(secondEditor).toContainText('Before.');
      await expect(secondEditor).not.toContainText('Typed without a connection.');

      connection.restore();
      await expect(secondEditor).toContainText('Before. Typed without a connection.', { timeout: 45_000 });
      await expect(notice).toHaveCount(0);
    } finally {
      await context.close();
    }

    // Nothing is unsent any more, so leaving is not stopped.
    let asked = false;
    page.on('dialog', (unexpected) => {
      asked = true;
      void unexpected.accept();
    });
    await openFileInEditor(page, projectId, 'typed.adoc');
    await expect(editor).toHaveText('Before. Typed without a connection.', { timeout: 15_000 });
    expect(asked).toBe(false);
  });
});
