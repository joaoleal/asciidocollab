import { test, expect, request as playwrightRequest } from '@playwright/test';
import {
  agentRequest,
  connectAgent,
  removeClient,
  required,
  stringAt,
} from './helpers/agent';
import { addMemberToProject } from './helpers/review';
import { adminDeleteUserByEmail, ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, createTestFile } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

test.describe.configure({ mode: 'serial' });

test('a project starts with agents off; its owner allows suggestions, and turning agents off closes the agent at once', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E policy agent ${stamp}`;
  const bookName = `Policy Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const memberEmails: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    await createTestFile(page, bookId, null, 'install.adoc');

    await test.step('a new project has agents off, and every member sees it in the header', async () => {
      const policy = await required('read the policy', await page.request.get(`${API_URL}/projects/${bookId}/agent-policy`));
      expect(stringAt(policy, 'mode')).toBe('DISABLED');
      await page.goto(`/dashboard/projects/${bookId}`);
      await expect(page.getByTestId('project-agents-button')).toHaveAccessibleName('Agents: off');
    });

    await test.step('the owner allows suggestions in the AI agents section', async () => {
      await page.goto(`/dashboard/projects/${bookId}/settings?section=agents`);
      await expect(page.getByText('Off is the default')).toBeVisible();
      await page.getByRole('combobox', { name: 'What agents may do' }).click();
      await page.getByRole('option', { name: /Suggest only/ }).click();
      await page.getByRole('button', { name: 'Save the agent policy' }).click();
      await expect(page.getByText('Saved. Members were told.')).toBeVisible();
      const policy = await required('read the policy', await page.request.get(`${API_URL}/projects/${bookId}/agent-policy`));
      expect(stringAt(policy, 'mode')).toBe('SUGGEST_ONLY');
    });

    let accessToken = '';

    await test.step('the owner connects an agent to the project, which can then read it', async () => {
      ({ accessToken } = await connectAgent(page, agentContext, clientName, bookName, 'projects:read files:read'));

      const project = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}`, { accessToken });
      expect(project.status).toBe(200);
    });

    await test.step('an editor cannot open the project settings or change the policy', async () => {
      const editor = await addMemberToProject(page, bookId, 'editor');
      memberEmails.push(editor.email);
      const editorContext = await browser.newContext();
      try {
        const editorPage = await editorContext.newPage();
        await editorPage.request.post(`${API_URL}/auth/login`, { data: { email: editor.email, password: editor.password } });
        await editorPage.goto(`/dashboard/projects/${bookId}/settings?section=agents`);
        // Project settings belong to the owner, so the whole page is refused, not just the section.
        await expect(editorPage.getByRole('heading', { name: 'Not Authorised' })).toBeVisible();
        await expect(editorPage.getByText('AI Agents', { exact: true })).toHaveCount(0);
        await expect(editorPage.getByText('Save the agent policy')).toHaveCount(0);
        const refused = await editorPage.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'ALLOWED' } });
        expect(refused.status()).toBe(403);
        await editorPage.goto(`/dashboard/projects/${bookId}`);
        // The agent read the project a moment ago, so every member sees it as active.
        await expect(editorPage.getByTestId('project-agents-button')).toHaveAccessibleName('Agents: suggest only, 1 active');
      } finally {
        await editorContext.close();
      }
    });

    await test.step('turning the project off closes the agent’s open stream and refuses its next request', async () => {
      const stream = agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}/events`, { accessToken });
      // The stream has no event that says it is open; give it a moment, and the status below proves
      // it opened (a request after the change would be refused with 403 instead of streaming).
      await page.waitForTimeout(2000);
      await required(
        'turn the project off',
        await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'DISABLED' } }),
      );
      const closed = await stream;
      expect(closed.status).toBe(200);
      expect(closed.text).toContain('event: access-revoked');
      expect(closed.text).toContain('"reason":"project_policy"');
      const refused = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}`, { accessToken });
      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).toContain('project_policy');
    });

    await test.step('with the instance setting off, every agent request is refused', async () => {
      await required(
        'allow suggestions again',
        await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
      );
      const allowed = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}`, { accessToken });
      expect(allowed.status).toBe(200);
      await required('turn agents off', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'off' } }));
      for (const path of [`/agent/v1/projects/${bookId}`, `/agent/v1/projects/${bookId}/files`]) {
        const refused = await agentRequest(agentContext, 'GET', path, { accessToken });
        expect(refused.status, path).toBe(403);
        expect(JSON.stringify(refused.body), path).toContain('instance_setting');
      }
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
    for (const email of memberEmails) await adminDeleteUserByEmail(page, email);
  }
});
