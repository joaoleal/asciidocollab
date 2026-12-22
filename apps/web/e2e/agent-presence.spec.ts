import { test, expect, request as playwrightRequest } from '@playwright/test';
import { agentRequest, connectAgent, removeClient, required, stringAt } from './helpers/agent';
import type { ConnectedAgent } from './helpers/agent';
import { createAdocFile, editorContent, liveReplaceLine, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

const FIRST = 'Unpack the archive.';
const SECOND = 'Run the installer.';
const OUTSIDE = 'The licence is elsewhere.';
const INSTALL = `= Installing\n\n${FIRST}\n${SECOND}\n\n${OUTSIDE}\n`;
/** The two lines of the first paragraph, as an agent names them. */
const STEPS = [3, 4];
/** An agent claims lines only where it may suggest or edit; this project lets agents suggest. */
const CLAIMING = 'projects:read files:read review:write';
/** How soon a person with the file open has to see an agent come or go. */
const SOON = { timeout: 5000 };

test('a person sees where an agent works and keeps typing there, while another agent stays out', async ({ page }) => {
  test.setTimeout(240_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const writerName = `E2E writer ${stamp}`;
  const rivalName = `E2E rival ${stamp}`;
  const bookName = `Presence Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    await required('allow suggestions', await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }));
    const fileId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
    const writer = await connectAgent(page, agentContext, writerName, bookName, CLAIMING);
    const rival = await connectAgent(page, agentContext, rivalName, bookName, CLAIMING);
    const sessions = `/agent/v1/projects/${bookId}/edit-sessions`;
    const open = ({ agent, accessToken }: ConnectedAgent) =>
      agentRequest(agentContext, agent, 'POST', sessions, {
        accessToken,
        json: { files: [fileId], regions: [{ fileId, lines: STEPS }], activity: 'EDITING' },
      });

    await openProject(page, bookId);
    await openFile(page, 'install.adoc', FIRST);
    await waitCollabSynced(page);
    const badge = page.getByRole('img', { name: new RegExp(`^AI agent ${writerName} for .+, editing$`) });
    const label = editorContent(page).getByRole('img', { name: new RegExp(String.raw`^AI agent ${writerName} for .+ is working on lines 3 to 4\.`) });
    const band = editorContent(page).locator('.cm-agent-claim');
    await expect(badge).toHaveCount(0);

    const opened = await open(writer);
    expect(opened.status, opened.text).toBe(201);
    const session = `${sessions}/${stringAt(opened.body, 'id')}`;

    await test.step('the badge and the band appear, and are announced', async () => {
      await expect(badge).toBeVisible(SOON);
      await expect(label).toBeVisible(SOON);
      await expect(band).toHaveText([new RegExp(FIRST), new RegExp(SECOND)]);
      await expect(page.getByRole('status').filter({ hasText: `AI agent ${writerName} for ` })).toContainText('You can still edit it.');
    });

    await test.step('another agent is refused the region and told who holds it', async () => {
      const refused = await open(rival);
      expect(refused.status, refused.text).toBe(409);
      expect(stringAt(refused.body, 'holder', 'displayName')).toBe(writerName);
      await expect(page.getByRole('img', { name: new RegExp(`^AI agent ${rivalName} `) })).toHaveCount(0);
    });

    await test.step('the person types inside the region, and the agent hears of it', async () => {
      await liveReplaceLine(page, SECOND, 'Run the new installer as root.');
      await expect(band.nth(1)).toContainText('Run the new installer as root.');
      const { agent, accessToken } = writer;
      const reported = async () => {
        const answer = await agentRequest(agentContext, agent, 'PATCH', session, { accessToken, json: { activity: 'EDITING' } });
        expect(answer.status, answer.text).toBe(200);
        return answer.body;
      };
      await expect.poll(reported).toMatchObject({ changes: [{ fileId, path: 'install.adoc', overlapsClaim: true }] });
      const read = await agentRequest(agentContext, agent, 'GET', `/agent/v1/projects/${bookId}/files/${fileId}`, { accessToken });
      expect(read.text).toBe(INSTALL.replace(SECOND, 'Run the new installer as root.'));
    });

    await test.step('closing the session takes the badge and the band away and frees the region', async () => {
      const { agent, accessToken } = writer;
      const closed = await agentRequest(agentContext, agent, 'DELETE', session, { accessToken });
      expect(closed.status, closed.text).toBe(204);
      await expect(band).toHaveCount(0, SOON);
      await expect(badge).toHaveCount(0, SOON);
      const next = await open(rival);
      expect(next.status, next.text).toBe(201);
      await expect(band).toHaveCount(2, SOON);
    });
  } finally {
    await agentContext.dispose();
    for (const name of [writerName, rivalName]) await removeClient(page, name);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
