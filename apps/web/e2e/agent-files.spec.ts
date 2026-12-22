import { test, expect, request as playwrightRequest } from '@playwright/test';
import type { Page } from '@playwright/test';
import { agentRequest, connectAgent, removeClient, required, stringAt } from './helpers/agent';
import { createAdocFile, openProject } from './helpers/editor';
import { initializeViaUi, requireEmptyRemote } from './helpers/git';
import { TEST_USER, ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const SCOPES = 'projects:read files:read files:create files:delete git:read git:commit';
const HTML_AS_PNG = Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>');
const SVG_WITH_SCRIPT = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>');

/**
 * Opens the list of what waits for review.
 *
 * @param page - The project page.
 * @param count - How many items the button should count first.
 * @returns The list's dialog.
 */
async function openWaiting(page: Page, count: number) {
  const waiting = page.getByTestId('review-queue-count').first();
  await expect(waiting).toHaveAccessibleName(`Waiting for review: ${count}`, { timeout: 15_000 });
  await waiting.click();
  return page.getByRole('dialog', { name: 'Waiting for review' });
}

test('an agent creates, deletes and uploads files and asks for a push, within what the project allows', async ({ page }) => {
  test.setTimeout(300_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E file agent ${stamp}`;
  const bookName = `Agent Files Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const draftId = await createAdocFile(page, bookId, 'draft.adoc', '= Draft\n\nTo be deleted at once.\n');
    await initializeViaUi(page, bookId, requireEmptyRemote('e2e-agent-files'), `e2e-agent-files-${stamp}`);
    const policy = `${API_URL}/projects/${bookId}/agent-policy`;
    await required(
      'allow file work and git',
      await page.request.put(policy, {
        data: { mode: 'ALLOWED', allowNewFiles: true, allowGitCommits: true, allowPushRequests: true, deleteMove: 'WITH_APPROVAL' },
      }),
    );
    const { agent, accessToken } = await connectAgent(page, agentContext, clientName, bookName, SCOPES, {
      alsoAllow: ['Create and upload files', 'Delete and move files', 'Commit, and ask for pushes'],
    });
    const base = `/agent/v1/projects/${bookId}`;
    await openProject(page, bookId);
    const tree = (name: string) => page.getByTestId(`tree-node-${name}`);
    let notesId = '';

    await test.step('a new file is created at once and shows in the tree', async () => {
      const created = await agentRequest(agentContext, agent, 'POST', `${base}/files`, {
        accessToken,
        json: { path: 'notes.adoc', content: '= Notes\n\nWritten by an agent.\n' },
      });
      expect(created.status, created.text).toBe(201);
      notesId = stringAt(created.body, 'id');
      await expect(tree('notes.adoc')).toBeVisible({ timeout: 15_000 });
    });

    await test.step('a delete waits for a person and happens once approved', async () => {
      const asked = await agentRequest(agentContext, agent, 'DELETE', `${base}/files/${notesId}`, { accessToken });
      expect(asked.status, asked.text).toBe(202);
      await expect(tree('notes.adoc')).toBeVisible();
      const list = await openWaiting(page, 1);
      const card = list.getByTestId('pending-action-card');
      await expect(card).toContainText('notes.adoc');
      await card.getByTestId('pending-action-approve').click();
      await expect(list.getByRole('status').filter({ hasText: 'Approved. The change is made.' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(tree('notes.adoc')).toHaveCount(0, { timeout: 15_000 });
    });

    await test.step('without approval, a delete happens at once and shows in the agent’s activity', async () => {
      await required('let deletes happen without approval', await page.request.put(policy, { data: { deleteMove: 'WITHOUT_APPROVAL' } }));
      const deleted = await agentRequest(agentContext, agent, 'DELETE', `${base}/files/${draftId}`, { accessToken });
      expect(deleted.status, deleted.text).toBe(204);
      await expect(tree('draft.adoc')).toHaveCount(0, { timeout: 15_000 });
      await page.goto('/dashboard/account?section=agents');
      const card = page.getByRole('listitem', { name: clientName });
      await card.getByRole('button', { name: 'Show its activity' }).click();
      await expect(card.getByRole('list', { name: 'What it did' }).getByText('Agent Deleted File').first()).toBeVisible();
    });

    await test.step('an HTML page named .png and an SVG with a script are refused, saying why', async () => {
      const disguised = await agentRequest(agentContext, agent, 'POST', `${base}/uploads?path=images/photo.png`, {
        accessToken,
        bytes: HTML_AS_PNG,
        contentType: 'image/png',
      });
      expect(disguised.status, disguised.text).toBe(415);
      expect(disguised.text).toContain('its content is not image/png');
      const scripted = await agentRequest(agentContext, agent, 'POST', `${base}/uploads?path=images/logo.svg`, {
        accessToken,
        bytes: SVG_WITH_SCRIPT,
        contentType: 'image/svg+xml',
      });
      expect(scripted.status, scripted.text).toBe(415);
      expect(scripted.text).toContain('a script element');
    });

    await test.step('a push waits for a person, who enters the password again to approve it', async () => {
      const created = await agentRequest(agentContext, agent, 'POST', `${base}/files`, {
        accessToken,
        json: { path: 'chapter.adoc', content: '= Chapter\n\nCommitted by an agent.\n' },
      });
      expect(created.status, created.text).toBe(201);
      const committed = await agentRequest(agentContext, agent, 'POST', `${base}/git/commits`, {
        accessToken,
        json: { message: 'Add a chapter', files: ['chapter.adoc'] },
      });
      expect(committed.status, committed.text).toBe(201);
      const asked = await agentRequest(agentContext, agent, 'POST', `${base}/git/push-requests`, { accessToken });
      expect(asked.status, asked.text).toBe(202);

      await openProject(page, bookId);
      const list = await openWaiting(page, 1);
      const card = list.getByTestId('pending-action-card');
      await expect(card).toContainText('Pushes 1 commit');
      await expect(card).toContainText('Add a chapter');
      await card.getByTestId('pending-action-approve').click();
      const password = page.getByRole('dialog', { name: 'Enter your password again' });
      await password.getByLabel('Password').fill(TEST_USER.password);
      await password.getByRole('button', { name: 'Confirm password' }).click();
      await expect(list.getByRole('status').filter({ hasText: 'Approved. The change is made.' })).toBeVisible({ timeout: 15_000 });
      const answer = await agentRequest(agentContext, agent, 'GET', `${base}/pending-actions/${stringAt(asked.body, 'pendingActionId')}`, { accessToken });
      expect(stringAt(answer.body, 'state')).toBe('APPLIED');
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
