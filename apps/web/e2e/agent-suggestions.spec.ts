import { test, expect, request as playwrightRequest, type Page } from '@playwright/test';
import { agentRequest, connectAgent, removeClient, required, stringAt } from './helpers/agent';
import { COLLAB_EDIT_TEST_TIMEOUT, createAdocFile, editorContent, liveReplaceLine, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { addMemberToProject, ensureCommentsPanelOpen, selectLineWithText } from './helpers/review';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, signIn } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** How soon a proposal must show to a person who has the file open. */
const SHOWS_WITHIN_MS = 5000;

const COMMAND = 'Use the old command to install it.';
const MEMORY = 'The server needs a lot of memory.';
const RESTART = 'Restart the machine afterwards.';
const SUPPORT = 'Ask support when something fails.';
const INSTALL = `= Installing\n\n${COMMAND}\n\n${MEMORY}\n\n${RESTART}\n\n${SUPPORT}\n`;
const STEPS = '. Stop the service.\n. Restart the machine.\n. Start the service.\n. Check its log.';
const USAGE = 'Run it on the command line.';

/** One replacement of a whole line, as an agent sends it. */
function replaceLine(fileId: string, line: number, expected: string, text: string) {
  return { fileId, anchor: { lines: [line, line] }, expected, op: 'REPLACE', text };
}

/** How many suggestions are drawn in the open text; one change can be drawn in several parts. */
async function changesInText(page: Page): Promise<number> {
  const ids = await editorContent(page)
    .locator('[data-suggestion-id]')
    .evaluateAll((parts) => parts.map((part) => part.dataset.suggestionId));
  return new Set(ids).size;
}

test.describe.configure({ mode: 'serial' });

test('an agent’s suggestions show while the file is open, and people accept, reject and take back', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const clientName = `E2E suggesting agent ${stamp}`;
  const bookName = `Suggestions Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    await required(
      'allow suggestions',
      await page.request.put(`${API_URL}/projects/${bookId}/agent-policy`, { data: { mode: 'SUGGEST_ONLY' } }),
    );
    const installId = await createAdocFile(page, bookId, 'install.adoc', INSTALL);
    const usageId = await createAdocFile(page, bookId, 'usage.adoc', `= Using\n\n${USAGE}\n`);
    const scopes = 'projects:read files:read review:read review:write';
    const { accessToken } = await connectAgent(page, agentContext, clientName, bookName, scopes);

    /** The text of a file as the agent reads it: what is in the live document. */
    const textOf = async (fileId: string): Promise<string> => {
      const read = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}/files/${fileId}`, { accessToken });
      return read.text;
    };

    await openProject(page, bookId);
    await openFile(page, 'install.adoc', SUPPORT);
    await waitCollabSynced(page);
    await ensureCommentsPanelOpen(page);
    const cards = page.getByTestId('comment-rail').getByTestId('suggestion-card');
    const cardFor = (text: string) => cards.filter({ hasText: text });
    const waiting = page.getByTestId('review-queue-count').first();
    const notice = page.getByTestId('suggestion-notice');

    await test.step('a proposal appears in the rail and in the open editor, without changing the text', async () => {
      const proposed = await agentRequest(agentContext, 'POST', `/agent/v1/projects/${bookId}/proposals`, {
        accessToken,
        json: {
          title: 'Clearer instructions',
          rationale: 'Short sentences read faster.',
          suggestions: [
            replaceLine(installId, 3, COMMAND, 'Use the new command to install it.'),
            replaceLine(installId, 5, MEMORY, 'The server needs 8 GB of memory.'),
            replaceLine(installId, 7, RESTART, STEPS),
            replaceLine(installId, 9, SUPPORT, 'Ask the support team when something fails.'),
            replaceLine(usageId, 3, USAGE, 'Run it in a terminal.'),
          ],
        },
      });
      expect(proposed.status, proposed.text).toBe(201);
      await Promise.all([
        expect(cards).toHaveCount(4, { timeout: SHOWS_WITHIN_MS }),
        expect.poll(() => changesInText(page), { timeout: SHOWS_WITHIN_MS }).toBe(4),
        expect(waiting).toHaveAccessibleName('Waiting for review: 5', { timeout: SHOWS_WITHIN_MS }),
      ]);
      await expect(cardFor('The server needs')).toContainText(clientName);
      await expect(page.getByTestId('suggestion-block')).toContainText('Check its log.');
      expect(await textOf(installId)).toBe(INSTALL);
    });

    await test.step('accepting one in the editor changes the live text', async () => {
      const bar = page.getByTestId('suggestion-bar');
      await expect(bar).toHaveCount(0);
      const lineBelow = editorContent(page).locator('.cm-line', { hasText: 'The server needs' });
      const place = await lineBelow.boundingBox();
      await editorContent(page).locator('.cm-suggestion-removed', { hasText: 'old' }).hover();
      await expect(bar).toContainText(clientName);
      expect(await lineBelow.boundingBox()).toEqual(place);
      await page.keyboard.press('Escape');
      await expect(bar).toHaveCount(0);
      // From the keyboard: the cursor on the change, the shortcut into the bar, Enter on Accept.
      await editorContent(page).locator('.cm-suggestion-removed', { hasText: 'old' }).click();
      await page.keyboard.press('Control+Alt+Enter');
      await expect(bar.getByTestId('suggestion-inline-accept')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(notice).toContainText('1 suggestion applied.');
      await expect(cards).toHaveCount(3);
      await expect(editorContent(page)).toContainText('Use the new command to install it.');
      expect(await textOf(installId)).toBe(INSTALL.replace('old command', 'new command'));
    });

    await test.step('rejecting one with a reason removes it and leaves the text', async () => {
      const card = cardFor('The server needs');
      await card.getByTestId('suggestion-reject-why').click();
      await card.getByLabel('Reason for the agent').fill('It depends on the project.');
      await page.keyboard.press('Enter');
      await expect(notice).toContainText('1 suggestion rejected.');
      await expect(cards).toHaveCount(2);
      expect(await textOf(installId)).toContain(MEMORY);
    });

    await test.step('the agent can read what was decided, and why one was rejected', async () => {
      const read = await agentRequest(agentContext, 'GET', `/agent/v1/projects/${bookId}/suggestion-decisions?limit=1`, { accessToken });
      expect(read.status).toBe(200);
      expect(read.body).toMatchObject({ items: [{ decision: 'rejected', reason: { untrusted: true, text: 'It depends on the project.' } }] });
    });

    await test.step('accepting all applies what still fits and keeps the one a co-editor changed as outdated', async () => {
      const editor = await addMemberToProject(page, bookId, 'editor');
      const editorContext = await browser.newContext();
      try {
        const editorPage = await editorContext.newPage();
        await signIn(editorPage, editor.email, editor.password);
        await openProject(editorPage, bookId);
        await openFile(editorPage, 'install.adoc', 'Installing');
        await waitCollabSynced(editorPage);
        await liveReplaceLine(editorPage, MEMORY, 'The server needs plenty of memory.');
        // Before the full stop of the last line: Home and End only reach the edges of a wrapped row.
        await editorPage.keyboard.press('Control+End');
        await editorPage.keyboard.press('ArrowLeft');
        await editorPage.keyboard.press('ArrowLeft');
        await editorPage.keyboard.type(' twice');
        await expect(editorContent(page)).toContainText('fails twice');
      } finally {
        await editorContext.close();
      }
      const outdated = cardFor('support');
      await expect(outdated.getByTestId('suggestion-current')).toHaveText('Ask support when something fails twice.');
      await page.getByTestId('comment-rail').getByTestId('suggestion-bulk-accept').click();
      await expect(notice).toContainText('1 suggestion applied, 1 outdated because the text changed.');
      await expect(cards).toHaveCount(1);
      await expect(outdated.getByTestId('suggestion-accept')).toHaveCount(0);
      const text = await textOf(installId);
      expect(text).toContain(`\n${STEPS}\n\n`);
      expect(text).toContain('Ask support when something fails twice.');
      expect(text).toContain('The server needs plenty of memory.');
    });

    await test.step('Undo puts the replaced text back and nothing else', async () => {
      await notice.getByTestId('suggestion-undo').click();
      await expect(notice).toContainText('1 change taken back.');
      await expect(editorContent(page)).toContainText(RESTART);
      const expected = INSTALL.replace('old command', 'new command').replace('a lot of', 'plenty of').replace('fails.', 'fails twice.');
      expect(await textOf(installId)).toBe(expected);
    });

    await test.step('a suggestion is accepted from the project’s review list with no editor open', async () => {
      await page.goto('/dashboard');
      // The browser would open the file again where the reader left it.
      await page.evaluate(() => localStorage.clear());
      await openProject(page, bookId);
      await expect(page.getByTestId('tree-node-usage.adoc')).toBeVisible();
      // The count is of what can still be accepted; the list also shows the outdated one.
      await expect(waiting).toHaveAccessibleName('Waiting for review: 1');
      await expect(page.locator('.cm-editor')).toHaveCount(0);
      await waiting.click();
      const list = page.getByRole('dialog', { name: 'Waiting for review' });
      const row = list.getByTestId('suggestion-card').filter({ hasText: 'usage.adoc, line 3' });
      await row.getByTestId('suggestion-accept').click();
      await expect(list.getByTestId('suggestion-notice')).toContainText('1 suggestion applied.');
      await expect(row).toHaveCount(0);
      await expect(list.getByTestId('suggestion-card')).toHaveCount(1);
      expect(await textOf(usageId)).toBe('= Using\n\nRun it in a terminal.\n');
      await page.keyboard.press('Escape');
      await openFile(page, 'usage.adoc', 'Run it in a terminal.');
    });
  } finally {
    await agentContext.dispose();
    await removeClient(page, clientName);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});

test('a person suggests a change to selected text, and accepting it puts the text in', async ({ page }) => {
  test.setTimeout(COLLAB_EDIT_TEST_TIMEOUT);
  await ensureTestUser();
  await loginAdminViaApi(page);
  const bookId = await createProject(page, `Person Suggests ${Date.now()}`);
  try {
    await createAdocFile(page, bookId, 'usage.adoc', `= Using\n\n${USAGE}\n`);
    await openProject(page, bookId);
    await openFile(page, 'usage.adoc', USAGE);
    await waitCollabSynced(page);
    await ensureCommentsPanelOpen(page);
    await selectLineWithText(page, USAGE);
    await page.keyboard.press('ControlOrMeta+Alt+m');
    const composer = page.getByTestId('suggestion-composer');
    await composer.getByLabel('Suggested text').fill('Run it in a terminal.');
    await composer.getByTestId('suggestion-composer-submit').click();
    const card = page.getByTestId('comment-rail').getByTestId('suggestion-card');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAccessibleName('Suggestion of Admin User');
    await card.getByTestId('suggestion-accept').click();
    await expect(card).toHaveCount(0);
    await expect(editorContent(page)).toContainText('Run it in a terminal.');
  } finally {
    await cleanupProject(page, bookId);
  }
});
