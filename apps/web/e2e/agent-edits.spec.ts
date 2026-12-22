import { test, expect, request as playwrightRequest } from '@playwright/test';
import { agentRequest, connectAgent, removeClient, required, stringAt } from './helpers/agent';
import { createAdocFile, editorContent, liveReplaceLine, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { initializeViaUi, requireEmptyRemote } from './helpers/git';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const COMMAND = 'Use the old command to install it.';
const MEMORY = 'The server needs a lot of memory.';
const HISTORY = Array.from({ length: 12 }, (_, index) => `Release ${index + 1} changed something nobody remembers.`).join('\n');
const INSTALL = `= Installing\n\n${COMMAND}\n\n${MEMORY}\n\n${HISTORY}\n`;

/** One change to a passage that stands in the file once. */
function change(expected: string, replacement: string) {
  return { anchor: { occurrence: { text: expected, n: 1 } }, expected, replacement };
}

test('an agent edits an open file beside a person, and a person approves what removes a lot', async ({ page }) => {
  test.setTimeout(240_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E editing agent ${stamp}`;
  const bookName = `Direct Edits Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const installId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
    await initializeViaUi(page, bookId, requireEmptyRemote('e2e-agent-edits'), `e2e-agent-edits-${stamp}`);
    await required(
      'allow direct edits',
      await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'ALLOWED', allowDirectEdits: true } }),
    );
    const { agent, accessToken } = await connectAgent(page, agentContext, clientName, bookName, 'projects:read files:read files:write', {
      alsoAllow: ['Edit files directly'],
    });

    const read = async () => {
      const answer = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files/${installId}`, { accessToken });
      expect(answer.status, answer.text).toBe(200);
      return { text: answer.text, version: Number((answer.headers['etag'] ?? '').replaceAll('"', '')) };
    };
    const textNow = async () => {
      const { text } = await read();
      return text;
    };
    const edit = (baseVersion: number, edits: object[]) =>
      agentRequest(agentContext, agent, 'POST', `/agent/v1/projects/${bookId}/files/${installId}/edits`, { accessToken, json: { baseVersion, edits } });

    await openProject(page, bookId);
    await openFile(page, 'install.adoc', COMMAND);
    await waitCollabSynced(page);
    const seen = await read();

    await test.step('its change lands beside what a person typed since it read, and is marked with its name', async () => {
      await liveReplaceLine(page, MEMORY, 'The server needs plenty of memory.');
      await expect.poll(textNow).toContain('plenty of memory');
      const answer = await edit(seen.version, [change(COMMAND, 'Use the new command to install it.')]);
      expect(answer.status, answer.text).toBe(200);
      await expect(editorContent(page)).toContainText('Use the new command to install it.');
      const flag = editorContent(page).getByRole('img', { name: new RegExp(`^Changed by ${clientName} for `) });
      await expect(flag).toHaveCount(1, { timeout: 15_000 });
      await editorContent(page).locator('.cm-agent-change').first().hover();
      await expect(page.locator('.cm-agent-change-tooltip')).toContainText(`Changed by ${clientName} for `);
      expect(await textNow()).toBe(INSTALL.replace('old command', 'new command').replace('a lot of', 'plenty of'));
    });

    await test.step('a change to text the person rewrote is refused and the person’s text stays', async () => {
      const answer = await edit(seen.version, [change(MEMORY, 'The server needs 8 GB of memory.')]);
      expect(answer.status, answer.text).toBe(409);
      expect(await textNow()).toContain('The server needs plenty of memory.');
    });

    await test.step('a removal of much of the file waits until a person approves it, and lands on what the file is then', async () => {
      const { version } = await read();
      const answer = await edit(version, [change(HISTORY, 'The releases are listed elsewhere.')]);
      expect(answer.status, answer.text).toBe(202);
      expect(await textNow()).toContain('Release 12');
      const actionId = stringAt(answer.body, 'pendingActionId');

      const waiting = page.getByTestId('review-queue-count').first();
      await expect(waiting).toHaveAccessibleName('Waiting for review: 1', { timeout: 15_000 });
      await liveReplaceLine(page, 'The server needs plenty of memory.', 'The server needs some memory.');
      await waiting.click();
      const list = page.getByRole('dialog', { name: 'Waiting for review' });
      const card = list.getByTestId('pending-action-card');
      await expect(card).toContainText('install.adoc');
      await card.getByTestId('pending-action-approve').click();
      await expect(list.getByRole('status').filter({ hasText: 'Approved. The change is made.' })).toBeVisible();
      await expect(card).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(editorContent(page)).toContainText('The releases are listed elsewhere.');
      const { text } = await read();
      expect(text).toContain('The server needs some memory.');
      expect(text).not.toContain('Release 12');
      const asked = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/pending-actions/${actionId}`, { accessToken });
      expect(stringAt(asked.body, 'state')).toBe('APPLIED');
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});

test('a file a person saves while nobody has it open is what an agent then reads and edits', async ({ page }) => {
  test.setTimeout(180_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E saved-file agent ${stamp}`;
  const bookName = `Saved File Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const fileId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
    // Direct edits need a repository: it is how a change applied without review is undone.
    await initializeViaUi(page, bookId, requireEmptyRemote('e2e-agent-saved-file'), `e2e-agent-saved-file-${stamp}`);
    await required(
      'allow direct edits',
      await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'ALLOWED', allowDirectEdits: true } }),
    );
    const { agent, accessToken } = await connectAgent(page, agentContext, clientName, bookName, 'projects:read files:read files:write', {
      alsoAllow: ['Edit files directly'],
    });
    const read = async () => {
      const answer = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files/${fileId}`, { accessToken });
      expect(answer.status, answer.text).toBe(200);
      return { text: answer.text, version: Number((answer.headers['etag'] ?? '').replaceAll('"', '')) };
    };
    const textNow = async () => {
      const { text } = await read();
      return text;
    };
    const storedText = async () => {
      const response = await page.request.get(`${API_URL}/projects/${bookId}/files/${fileId}/content`);
      return response.text();
    };
    const saved = INSTALL.replace(COMMAND, 'Use the command from the website.');

    await test.step('the agent reads the file, which keeps its live state', async () => {
      expect(await textNow()).toBe(INSTALL);
    });

    await test.step('a person saves the file with nobody in it, and the agent reads the save', async () => {
      const put = await page.request.put(`${API_URL}/projects/${bookId}/files/${fileId}/content`, {
        headers: { 'content-type': 'text/plain' },
        data: saved,
      });
      expect(put.status(), await put.text()).toBe(204);
      expect(await textNow()).toBe(saved);
    });

    await test.step('the agent\'s change lands on the save, which the file keeps', async () => {
      const { version } = await read();
      const answer = await agentRequest(agentContext, agent, 'POST', `/agent/v1/projects/${bookId}/files/${fileId}/edits`, {
        accessToken,
        json: { baseVersion: version, edits: [change(MEMORY, 'The server needs little memory.')] },
      });
      expect(answer.status, answer.text).toBe(200);
      const expected = saved.replace(MEMORY, 'The server needs little memory.');
      expect(await textNow()).toBe(expected);
      await expect.poll(storedText, { timeout: 15_000 }).toBe(expected);
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
