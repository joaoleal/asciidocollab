import { test, expect, request as playwrightRequest } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { agentRequest, connectAgent, removeClient, required, stringAt } from './helpers/agent';
import { createAdocFile, editorContent, openFile, openProject, waitCollabSynced } from './helpers/editor';
import { addMemberToProject, commentOnPassage, ensureCommentsPanelOpen, selectLineWithText } from './helpers/review';
import { ensureTestUser, loginAdminViaApi } from './helpers/test-user';
import { cleanupProject, createProject, signIn } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const WORDY = 'In order to install it, use the command.';
const LICENCE = 'The licence is elsewhere.';
const SCOPES = 'projects:read files:read review:read review:write';

/** The rail's thread that contains `text`. */
function threadWith(page: Page, text: string): Locator {
  return page.getByTestId('comment-rail').getByTestId('review-thread-card').filter({ hasText: text });
}

/** Makes a thread a task and gives it to an agent, by the name in the assignee menu. */
async function assignToAgent(page: Page, thread: Locator, agentLabel: string): Promise<void> {
  await thread.getByTestId('task-controls-convert').click();
  await thread.getByTestId('task-controls-assignee').click();
  await page.getByRole('group', { name: 'AI agents' }).getByRole('menuitem', { name: agentLabel }).click();
}

test('a comment or a task asks an agent for work, and its answer comes back to the thread', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await ensureTestUser();
  await loginAdminViaApi(page);

  const stamp = Date.now();
  const openName = `E2E helper ${stamp}`;
  const privateName = `E2E private ${stamp}`;
  const bookName = `Requests Book ${stamp}`;
  const settings = await required('read agent settings', await page.request.get(`${API_URL}/admin/agents/settings`));
  const previousMode = stringAt(settings, 'mode');
  const projectIds: string[] = [];
  const agentContext = await playwrightRequest.newContext();

  try {
    await required('turn agents on', await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: 'on' } }));
    const bookId = await createProject(page, bookName);
    projectIds.push(bookId);
    const policy = `${API_URL}/projects/${bookId}/agent-policy`;
    await required('allow suggestions', await page.request.put(policy, { data: { mode: 'SUGGEST_ONLY' } }));
    const fileId = await createAdocFile(page, bookId, 'install.adoc', `= Installing\n\n${WORDY}\n\n${LICENCE}\n`);
    const helper = await connectAgent(page, agentContext, openName, bookName, SCOPES, { allowEditors: true });
    const secluded = await connectAgent(page, agentContext, privateName, bookName, SCOPES);
    const base = `/agent/v1/projects/${bookId}`;
    // Each stream ends when agents are turned off below, and its text then says what the agent was sent.
    const streams = Promise.all(
      [helper, secluded].map(({ agent, accessToken }) => agentRequest(agentContext, agent, 'GET', `${base}/events`, { accessToken, timeout: 0 })),
    );
    // An earlier step that fails closes the context under them; its error is the one to report.
    streams.catch(() => undefined);

    await openProject(page, bookId);
    await openFile(page, 'install.adoc', LICENCE);
    await waitCollabSynced(page);
    await ensureCommentsPanelOpen(page);
    const thread = threadWith(page, 'shorten this');
    let threadId = '';

    await test.step('the agent’s own member names it in a comment, and it is asked', async () => {
      await selectLineWithText(page, WORDY);
      await page.locator('.cm-review-gutter-selected .cm-review-add-comment').first().click();
      const text = page.getByTestId('comment-composer').getByRole('textbox');
      await text.pressSequentially('@E2E hel');
      await expect(page.getByRole('option', { name: `${openName} for Admin User` })).toBeVisible();
      await text.press('Enter');
      await text.pressSequentially('please shorten this');
      await page.getByTestId('review-composer-submit').click();
      await expect(thread.getByTestId('agent-request')).toContainText(`${openName} for Admin User was asked by Admin User`);

      const listed = await agentRequest(agentContext, helper.agent, 'GET', `${base}/review-items`, { accessToken: helper.accessToken });
      const { items }: { items: { id: string; asksYou: boolean; body: { untrusted: boolean; text: string } }[] } = JSON.parse(listed.text);
      const asked = items.filter(({ asksYou }) => asksYou);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.body).toMatchObject({ untrusted: true, text: `@${openName} for Admin User please shorten this` });
      threadId = asked[0]?.id ?? '';
    });

    await test.step('its reply joins the thread, and naming another agent there asks nobody', async () => {
      const replied = await agentRequest(agentContext, helper.agent, 'POST', `${base}/review-items/${threadId}/replies`, {
        accessToken: helper.accessToken,
        json: { body: 'On it, <b>with help</b>.', mentions: [{ kind: 'agent', displayName: privateName }] },
      });
      expect(replied.status, replied.text).toBe(201);
      const reply = thread.getByRole('listitem').filter({ hasText: 'On it, <b>with help</b>.' });
      await expect(reply.getByTestId('agent-badge').first()).toHaveAccessibleName(`AI agent ${openName} for Admin User`);
      await expect(reply.getByTestId('agent-request')).toContainText('was not asked, because an agent cannot ask another agent');
    });

    await test.step('accepting the suggestion that answers the task closes it', async () => {
      await thread.getByTestId('task-controls-convert').click();
      await expect(thread.getByTestId('task-controls-status')).toHaveAccessibleName('Status: Open');
      const proposed = await agentRequest(agentContext, helper.agent, 'POST', `${base}/proposals`, {
        accessToken: helper.accessToken,
        json: {
          title: 'Shorter',
          rationale: 'Fewer words.',
          answersThreadId: threadId,
          suggestions: [{ fileId, anchor: { lines: [3, 3] }, expected: WORDY, op: 'REPLACE', text: 'To install it, use the command.' }],
        },
      });
      expect(proposed.status, proposed.text).toBe(201);
      const card = page.getByTestId('comment-rail').getByTestId('suggestion-card');
      await expect(card.getByRole('button', { name: /^Answers “.*please shorten this”$/ })).toBeVisible();
      await expect(card).toContainText('asked by Admin User');
      await card.getByTestId('suggestion-accept').click();
      await expect(editorContent(page)).toContainText('To install it, use the command.');
      await expect(thread).toHaveCount(0);
      await page.getByTestId('comment-rail').getByRole('tab', { name: 'All' }).click();
      await expect(thread.getByTestId('task-controls-status')).toHaveAccessibleName('Status: Resolved');
    });

    await test.step('another editor can ask only the agent whose member allows it', async () => {
      const editor = await addMemberToProject(page, bookId, 'editor');
      const editorContext = await browser.newContext();
      try {
        const editorPage = await editorContext.newPage();
        await signIn(editorPage, editor.email, editor.password);
        await openProject(editorPage, bookId);
        await openFile(editorPage, 'install.adoc', LICENCE);
        await waitCollabSynced(editorPage);
        await ensureCommentsPanelOpen(editorPage);
        await commentOnPassage(editorPage, LICENCE, 'Say which licence.');
        const task = threadWith(editorPage, 'Say which licence.');
        await assignToAgent(editorPage, task, `${privateName} for Admin User`);
        const outcomes = task.getByTestId('agent-request');
        await expect(outcomes).toHaveText([/was not asked, because it takes requests only from Admin User \(asked by Review editor\)/]);
        await task.getByTestId('task-controls-assignee').click();
        await editorPage.getByRole('menuitem', { name: `${openName} for Admin User` }).click();
        await expect(outcomes.filter({ hasText: openName })).toContainText('was asked by Review editor');
      } finally {
        await editorContext.close();
      }
    });

    await test.step('only the requests that may reach an agent reached it', async () => {
      await required('turn agents off in the project', await page.request.put(policy, { data: { mode: 'DISABLED' } }));
      const [toHelper, toPrivate] = await streams;
      expect(toHelper?.text.match(/^event: request$/gm)).toHaveLength(2);
      expect(toPrivate?.text).not.toContain('event: request');
    });
  } finally {
    await agentContext.dispose();
    for (const name of [openName, privateName]) await removeClient(page, name);
    await page.request.patch(`${API_URL}/admin/agents/settings`, { data: { mode: previousMode } });
    for (const projectId of projectIds) await cleanupProject(page, projectId);
  }
});
