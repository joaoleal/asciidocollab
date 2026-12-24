import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser, createInvitedUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createTestFile } from './helpers/test-project';

// Deleting a project reaches the people who have it open: the API tells the collaboration server, which ends
// their sessions with a reason the page shows. Requires apps/api AND apps/collab.

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const FILE = 'open.adoc';

test.describe('A project deleted while somebody has it open', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;
  let isDeleted: boolean;
  let colleague: { email: string; password: string };

  test.beforeEach(async ({ page }) => {
    isDeleted = false;
    await signIn(page);
    projectId = await createProject(page, `Collab Project Deleted ${Date.now()}`);
    await createTestFile(page, projectId, null, FILE);
    colleague = { email: `deleted-project-${Date.now()}@example.com`, password: 'EditorP@ssw0rd123!' };
    await createInvitedUser(page, colleague.email, colleague.password, 'Colleague');
    const added = await page.request.post(`${API_URL}/api/projects/${projectId}/members`, {
      data: { email: colleague.email, role: 'editor' },
    });
    expect(added.ok()).toBe(true);
  });

  test.afterEach(async ({ page }) => {
    if (!isDeleted) await cleanupProject(page, projectId);
  });

  async function deleteProject(page: Page): Promise<void> {
    const deleted = await page.request.delete(`${API_URL}/api/projects/${projectId}`);
    expect(deleted.ok()).toBe(true);
    isDeleted = true;
  }

  test('tells them, takes no more typing, stays disconnected and leads back to the projects', async ({ page, browser }) => {
    const context = await browser.newContext();
    const theirs = await context.newPage();
    try {
      await signIn(theirs, colleague.email, colleague.password);
      await theirs.goto(`/dashboard/projects/${projectId}`);
      await theirs.getByTestId(`tree-node-${FILE}`).click();
      const content = theirs.locator('.cm-editor .cm-content');
      await expect(theirs.locator('.asciidoc-editor[data-collab-state="synced"]')).toBeVisible({ timeout: 15_000 });
      await content.click();
      await theirs.keyboard.type('Typed before the deletion.');
      await expect(content).toContainText('Typed before the deletion.');

      await deleteProject(page);

      const strip = theirs.getByTestId('collab-banner-refused');
      await expect(strip).toHaveCount(1, { timeout: 10_000 });
      await expect(strip).toContainText('This project was deleted.');
      await expect(content).toHaveAttribute('contenteditable', 'false');
      await expect(content).toContainText('Typed before the deletion.');

      const socketsOpened: string[] = [];
      // Longer than the first waits between two attempts of a session that hopes to come back.
      theirs.on('websocket', (socket) => { if (!socket.url().includes('_next')) socketsOpened.push(socket.url()); });
      await theirs.waitForTimeout(8000);
      expect(socketsOpened).toEqual([]);

      await strip.getByRole('link', { name: 'Back to projects' }).click();
      await expect(theirs).toHaveURL(/\/dashboard$/);
    } finally {
      await context.close();
    }
  });

  test('tells somebody who has the project open without a file', async ({ page, browser }) => {
    const context = await browser.newContext();
    const theirs = await context.newPage();
    try {
      await signIn(theirs, colleague.email, colleague.password);
      const joined = theirs.waitForEvent('websocket', (socket) => !socket.url().includes('_next'));
      await theirs.goto(`/dashboard/projects/${projectId}`);
      await joined;
      await expect(theirs.getByTestId(`tree-node-${FILE}`)).toBeVisible({ timeout: 15_000 });

      await deleteProject(page);

      await expect(theirs.getByTestId('collab-banner-refused')).toContainText('This project was deleted.', { timeout: 10_000 });
    } finally {
      await context.close();
    }
  });
});
