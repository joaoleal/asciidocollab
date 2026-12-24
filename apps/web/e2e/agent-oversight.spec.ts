import { test, expect, request as playwrightRequest } from '@playwright/test';
import { agentRequest, connectAgent, openAgentRow, removeClient, required } from './helpers/agent';
import { createAdocFile, openProject } from './helpers/editor';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const LINES = ['The first line.', 'The second line.', 'The third line.', 'The fourth line.'];
const SOURCE = `= Overseen\n\n${LINES.join('\n')}\n`;
const LIMIT = 3;

test('an agent past its limit is paused, everything it proposed is declined at once, and it resumes', async ({ page }) => {
  test.setTimeout(180_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const agentName = `E2E eager ${stamp}`;
  const bookName = `Overseen Book ${stamp}`;
  const settingsUrl = `${API_URL}/admin/agents/settings`;
  const read = await page.request.get(settingsUrl);
  const previous: { mode: string; defaults: { openSuggestionsPerProject: number } } = await read.json();
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required(
      'turn agents on with a small limit',
      await page.request.patch(settingsUrl, { data: { mode: 'on', defaults: { openSuggestionsPerProject: LIMIT } } }),
    );
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    await required('allow suggestions', await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }));
    const fileId = await createAdocFile(page, bookId, 'overseen.adoc', SOURCE);
    const { accessToken } = await connectAgent(page, agentContext, agentName, bookName, 'projects:read files:read review:read review:write');
    const propose = (indexes: number[]) =>
      agentRequest(agentContext, 'POST', `/agent/v1/projects/${bookId}/proposals`, {
        accessToken,
        json: {
          title: 'Reword',
          rationale: 'Clearer.',
          suggestions: indexes.map((index) => ({
            fileId,
            anchor: { lines: [index + 3, index + 3] },
            expected: LINES[index],
            op: 'REPLACE',
            text: `Reworded ${index + 1}.`,
          })),
        },
      });
    const card = page.getByRole('listitem', { name: agentName });

    await test.step('one suggestion too many pauses the agent, and its member is told', async () => {
      const allowed = await propose([0, 1, 2]);
      expect(allowed.status, allowed.text).toBe(201);
      const refused = await propose([3]);
      expect(refused.status, refused.text).toBe(403);
      await page.goto('/dashboard');
      await page.getByRole('button', { name: /^Notifications/ }).click();
      await expect(page.getByText(new RegExp(`${agentName}.*paused`, 'i')).first()).toBeVisible();
      await page.goto('/dashboard/account?section=agents');
      await expect(card).toContainText('Paused (limit reached)');
    });

    await test.step('the account shows its use of the limit and what it did', async () => {
      await openAgentRow(card, 'Activity');
      await expect(card).toContainText(`${LIMIT} of ${LIMIT} (${bookName})`);
      const activity = card.getByRole('list', { name: 'What it did' });
      await expect(activity.getByText('Agent Proposed Changes').first()).toBeVisible();
      await expect(activity.getByText('Agent Paused')).toBeVisible();
    });

    await test.step('the review list declines everything of that agent, and the document stays as it was', async () => {
      await openProject(page, bookId);
      const waiting = page.getByRole('button', { name: /^Waiting for review/ }).first();
      await expect(waiting).toHaveAccessibleName(`Waiting for review: ${LIMIT}`);
      await waiting.click();
      const list = page.getByTestId('review-queue');
      await list.getByRole('combobox', { name: 'Filter by agent' }).click();
      await page.getByRole('option', { name: `${agentName} for Admin User` }).click();
      await list.getByRole('button', { name: /^Decline all of this agent/ }).click();
      const dialog = page.getByTestId('decline-all');
      for (const line of LINES.slice(0, LIMIT)) await expect(dialog).toContainText(line);
      await dialog.getByRole('button', { name: `Decline ${LIMIT}` }).click();
      await expect(dialog).toHaveCount(0);
      await expect(list.getByTestId('suggestion-card')).toHaveCount(0);
    });

    await test.step('resumed, it works again; narrowed, it no longer may', async () => {
      await page.goto('/dashboard/account?section=agents');
      await card.getByRole('button', { name: 'Resume' }).click();
      await expect(card.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      const file = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}/files/${fileId}`, { accessToken });
      expect(file.text).toBe(SOURCE);
      const again = await propose([3]);
      expect(again.status, again.text).toBe(201);

      await openAgentRow(card, 'Access');
      await card.getByRole('button', { name: 'Reduce access' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('checkbox', { name: 'Suggest changes and comment' }).uncheck();
      await dialog.getByRole('button', { name: 'Reduce access', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const narrowed = await propose([0]);
      expect(narrowed.status, narrowed.text).toBe(403);
    });

    await test.step('the administrator sees that agent’s day on its own', async () => {
      await page.goto('/dashboard/admin/audit-log');
      const row = page.getByRole('row').filter({ hasText: 'Agent Access Narrowed' }).first();
      await row.getByRole('button', { name: /^Only this agent/ }).click();
      await expect(page.getByLabel('Agent connection')).toHaveValue(/^[\da-f-]{36}$/);
      await expect(page.getByRole('row').filter({ hasText: 'Agent Connected' })).toHaveCount(1);
      await expect(page.getByRole('button', { name: /^Only this agent/ })).toHaveCount(0);
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, agentName);
    await page.request.patch(settingsUrl, {
      data: { mode: previous.mode, defaults: { openSuggestionsPerProject: previous.defaults.openSuggestionsPerProject } },
    });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
