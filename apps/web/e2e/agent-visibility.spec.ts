import { test, expect, request as playwrightRequest } from '@playwright/test';
import {
  DEVICE_GRANT,
  agentRequest,
  newDemoAgent,
  pollForTokens,
  removeClient,
  required,
  stringAt,
} from './helpers/agent';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, createTestFile } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** How soon an agent's first request must show to a person already on the page. */
const SHOWS_WITHIN_MS = 5000;

test.describe.configure({ mode: 'serial' });

test('an agent’s first request shows to people already on the page, and it leaves ten minutes after its last', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E visible agent ${stamp}`;
  const bookName = `Visibility Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const fileId = await createTestFile(page, bookId, null, 'install.adoc');
    await test.step('a project list already open shows agents being allowed into a project', async () => {
      await page.goto('/dashboard');
      const card = page.locator('.group', { has: page.getByRole('link', { name: bookName, exact: true }) });
      await expect(card.getByText('Agents: off')).toBeVisible();
      await required(
        'allow suggestions',
        await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
      );
      await expect(card.getByText('Agents: suggest only')).toBeVisible({ timeout: SHOWS_WITHIN_MS });
    });
    const registered = await required(
      'register the client',
      await page.request.post(`${API_URL}/admin/agents/clients`, {
        data: { name: clientName, redirectUris: [], grantTypes: [DEVICE_GRANT, 'refresh_token'], confidential: false },
      }),
    );
    const clientId = stringAt(registered, 'client', 'clientId');
    if (stringAt(registered, 'client', 'state') !== 'APPROVED') {
      await required(
        'approve the client',
        await page.request.post(`${API_URL}/admin/agents/clients/${stringAt(registered, 'client', 'id')}/approve`),
      );
    }

    const agent = await newDemoAgent(agentContext, API_URL);
    let accessToken = '';
    await test.step('the user connects the agent to the project', async () => {
      const started = await required(
        'start the device flow',
        await agentContext.post(`${API_URL}/oauth/device_authorization`, {
          form: { client_id: clientId, scope: 'projects:read files:read', resource: `${agent.issuer}/agent/v1` },
        }),
      );
      await page.goto(`/device?user_code=${encodeURIComponent(stringAt(started, 'user_code'))}`);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText(`${clientName} wants to work in your projects`)).toBeVisible({ timeout: 15_000 });
      await page.getByLabel('Search projects').fill(bookName);
      await page.getByLabel(bookName, { exact: true }).check();
      await page.getByRole('button', { name: 'Allow' }).click();
      await expect(page).toHaveURL(/\/device\?status=approved/);
      const tokens = await pollForTokens(agentContext, agent, clientId, stringAt(started, 'device_code'));
      accessToken = tokens.access_token;
    });

    // The browser's clock is settable from here on, so ten minutes need not pass for real.
    await context.clock.install();
    const projects = await context.newPage();
    const agentButton = page.getByRole('button', { name: '1 agent active' });
    const waiting = page.getByTestId('review-queue-count').first();
    const bookCard = projects.locator('.group', { has: projects.getByRole('link', { name: bookName, exact: true }) });
    const mark = page.getByTestId('agent-activity-marker');

    await test.step('a person has the project and the project list open, with no agent active', async () => {
      await page.goto(`/dashboard/projects/${bookId}`);
      await expect(page.getByTestId('agent-policy-chip')).toContainText('Agents: suggest only');
      await expect(waiting).toHaveAccessibleName('Waiting for review: 0');
      await expect(page.getByText('install.adoc').first()).toBeVisible();
      await expect(agentButton).toHaveCount(0);
      await projects.goto('/dashboard');
      await expect(bookCard.getByText('Agents: suggest only')).toBeVisible();
      await expect(bookCard.getByText('1 active now')).toHaveCount(0);
    });

    await test.step('listing the files shows the agent in the header and on the project card, marking no file', async () => {
      const listed = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files`, { accessToken });
      expect(listed.status).toBe(200);
      await Promise.all([
        expect(agentButton).toBeVisible({ timeout: SHOWS_WITHIN_MS }),
        expect(bookCard.getByText('1 active now')).toBeVisible({ timeout: SHOWS_WITHIN_MS }),
      ]);
      await expect(mark).toHaveCount(0);
    });

    await test.step('reading a file marks it in the file tree', async () => {
      const read = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files/${fileId}`, { accessToken });
      expect(read.status).toBe(200);
      await expect(mark).toBeVisible({ timeout: SHOWS_WITHIN_MS });
      await expect(mark).toHaveAccessibleName(new RegExp(String.raw`${clientName} for .+ \(reading\)`));
      // Reading asks nobody for a decision, so the count people see stays at zero.
      await expect(waiting).toHaveAccessibleName('Waiting for review: 0');
    });

    await test.step('the header list names the agent, whom it acts for and what it does', async () => {
      await agentButton.click();
      const list = page.getByTestId('project-agent-list');
      await expect(list.getByText(new RegExp(`${clientName} for .+`))).toBeVisible();
      await expect(list.getByText(/install\.adoc/)).toBeVisible();
      for (const action of ['Pause', 'Disconnect']) await expect(list.getByRole('button', { name: action })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
    });

    await test.step('it is still listed after nine minutes, and gone after ten', async () => {
      await context.clock.fastForward('09:00');
      await expect(agentButton).toBeVisible();
      await expect(bookCard.getByText('1 active now')).toBeVisible();
      await context.clock.fastForward('01:05');
      await expect(agentButton).toHaveCount(0);
      await expect(mark).toHaveCount(0);
      await expect(bookCard.getByText('1 active now')).toHaveCount(0);
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
