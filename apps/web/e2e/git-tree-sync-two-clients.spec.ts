import { test, expect, type Browser, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { openFileInEditor, typeInEditor } from './helpers/review';
import {
  clickGitAction,
  commitViaUi,
  createBranchViaUi,
  createFileViaUi,
  createProjectViaUi,
  importViaUi,
  initializeViaUi,
  pullViaUi,
  pushViaUi,
  requireEmptyRemote,
  switchBranchViaUi,
  type GitTestRemoteConfig,
} from './helpers/git';

// A pull, a branch switch or an undo rewrites the project's files in the git worker. Every client that
// has the project open must follow it by itself, not just the tab that started the operation. Needs the
// same writable git remote as the other git specs (see helpers/git.ts) plus the git-worker running.

const BASE_FILE = 'handbook.adoc';
const PULLED_FILE = 'pulled-chapter.adoc';

/** Opens the project in a second browser context: its own session, page and event stream. */
async function openInSecondClient(browser: Browser, projectId: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);
  await page.goto(`/dashboard/projects/${projectId}`);
  await expect(page.getByTestId(`tree-node-${BASE_FILE}`)).toBeVisible({ timeout: 15_000 });
  return page;
}

/** Pushes one more file to the branch from a project of its own, as someone outside this project would. */
async function pushFileFromElsewhere(browser: Browser, remote: GitTestRemoteConfig, branch: string): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await signIn(page);
    const otherProjectId = await importViaUi(page, remote, { branch });
    await page.goto(`/dashboard/projects/${otherProjectId}`);
    await createFileViaUi(page, PULLED_FILE);
    await openFileInEditor(page, otherProjectId, PULLED_FILE);
    await typeInEditor(page, 'Written elsewhere.\n');
    await commitViaUi(page, 'Add a chapter elsewhere');
    await pushViaUi(page);
    await cleanupProject(page, otherProjectId);
  } finally {
    await context.close();
  }
}

test.describe('Git operations reach every client that has the project open', () => {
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

  test("another client's file tree and branch follow a pull, its undo and a branch switch without a reload", async ({ page, browser }) => {
    test.slow();
    const remote = requireEmptyRemote('e2e-two-clients');
    const branch = `e2e-two-clients-${Date.now()}`;
    const siblingBranch = `${branch}-sibling`;

    projectId = await createProjectViaUi(page, `Git Two Clients ${Date.now()}`);
    await createFileViaUi(page, BASE_FILE);
    await initializeViaUi(page, projectId, remote, branch);
    await page.goto(`/dashboard/projects/${projectId}`);
    // Cut before the pull below, so this branch never has the pulled file.
    await createBranchViaUi(page, siblingBranch, { switchTo: false });

    const watcher = await openInSecondClient(browser, projectId);
    try {
      let reloads = 0;
      watcher.on('framenavigated', (frame) => {
        if (frame === watcher.mainFrame()) reloads += 1;
      });
      const pulledFile = watcher.getByTestId(`tree-node-${PULLED_FILE}`);
      const watchedBranch = watcher.getByRole('button', { name: 'Switch branch' });
      await expect(watchedBranch).toContainText(branch);
      await expect(pulledFile).toHaveCount(0);

      await pushFileFromElsewhere(browser, remote, branch);
      await clickGitAction(page, 'Check for updates');
      await pullViaUi(page);
      await expect(pulledFile).toBeVisible({ timeout: 15_000 });

      // Undoing the pull and pulling again reach it the same way.
      await page.getByRole('button', { name: 'Undo the last pull' }).click();
      await expect(pulledFile).toHaveCount(0, { timeout: 15_000 });
      await pullViaUi(page);
      await expect(pulledFile).toBeVisible({ timeout: 15_000 });

      await switchBranchViaUi(page, siblingBranch);
      await expect(pulledFile).toHaveCount(0, { timeout: 15_000 });
      await expect(watchedBranch).toContainText(siblingBranch, { timeout: 15_000 });
      await expect(watcher.getByTestId(`tree-node-${BASE_FILE}`)).toBeVisible();

      expect(reloads).toBe(0);
    } finally {
      await watcher.context().close();
    }
  });
});
