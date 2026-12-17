import { test, expect } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';
import { API_URL, openFileInEditor, typeInEditor } from './helpers/review';
import {
  commitViaUi,
  connectViaUi,
  createFileViaUi,
  createProjectViaUi,
  expectUpToDate,
  pushViaUi,
  requireEmptyRemote,
  requireRemote,
} from './helpers/git';

// Requires a real, reachable test git remote (GIT_E2E_REMOTE_URL / GIT_E2E_REMOTE_TOKEN / optionally
// GIT_E2E_REMOTE_PROVIDER; the publish test also GIT_E2E_EMPTY_REMOTE_URL_TEMPLATE — see
// helpers/git.ts) plus apps/api and the git-worker running. Skipped otherwise, like the other git specs.

test.describe('Git connect — linking an existing project to a branch of an existing remote', () => {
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

  test('connecting to a remote with history shows the connected project and reads its git status', async ({ page }) => {
    const remote = requireRemote();
    projectId = await createProjectViaUi(page, `Git Connect ${Date.now()}`);
    await createFileViaUi(page, 'connected.adoc');

    // Connect pushes nothing, so the shared (non-empty) test remote is safe to link to.
    await connectViaUi(page, projectId, remote);

    await expect(page.getByText('This project is not connected to a remote git repository.')).toHaveCount(0);
    const status = await page.request.get(`${API_URL}/api/projects/${projectId}/git/status`);
    expect(status.status()).toBe(200);
  });

  test('connecting a project nobody has added a file to yet links it to the remote', async ({ page }) => {
    const remote = requireRemote();
    projectId = await createProjectViaUi(page, `Git Connect Empty Project ${Date.now()}`);

    await connectViaUi(page, projectId, remote);

    await expect(page.getByText('This project is not connected to a remote git repository.')).toHaveCount(0);
    const status = await page.request.get(`${API_URL}/api/projects/${projectId}/git/status`);
    expect(status.status()).toBe(200);
  });

  test("connecting to an empty remote, then committing and pushing, publishes the project's files", async ({ page }) => {
    const remote = requireEmptyRemote('e2e-connect');
    projectId = await createProjectViaUi(page, `Git Connect Publish ${Date.now()}`);
    await createFileViaUi(page, 'published.adoc');
    await openFileInEditor(page, projectId, 'published.adoc');
    await typeInEditor(page, 'Published after connecting.\n');

    await connectViaUi(page, projectId, remote);
    const status = await page.request.get(`${API_URL}/api/projects/${projectId}/git/status`);
    expect(status.status()).toBe(200);
    // Before the first commit the branch exists only as HEAD's name; the branch list and the
    // sync readout must still read it rather than fail.
    const branches = await page.request.get(`${API_URL}/api/projects/${projectId}/git/branches`);
    expect(branches.status()).toBe(200);
    expect(await branches.json()).toMatchObject({ current: 'main', branches: [{ name: 'main', isCurrent: true }] });
    const behindAhead = await page.request.get(`${API_URL}/api/projects/${projectId}/git/behind-ahead`);
    expect(behindAhead.status()).toBe(200);

    await openFileInEditor(page, projectId, 'published.adoc');
    await commitViaUi(page, 'Publish the project');
    await pushViaUi(page);
    await expectUpToDate(page);
  });
});
