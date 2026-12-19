import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject } from './helpers/test-project';
import {
  COLLAB_EDIT_TEST_TIMEOUT,
  EDITOR_EDITABLE_TIMEOUT,
  createAdocFile,
  editorContent,
  getEditorText,
  openFile,
  openProject,
  waitCollabSynced,
} from './helpers/editor';

// The editor counts a line break as one character, whatever the file has. A file with Windows line
// endings must take typed text where the caret is, show the same to everybody, and keep its endings.

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const FILE = 'windows.adoc';

async function readContent(page: Page, projectId: string, fileNodeId: string): Promise<string> {
  const response = await page.request.get(`${API_URL}/projects/${projectId}/files/${fileNodeId}/content`);
  expect(response.ok()).toBeTruthy();
  return response.text();
}

async function openSynced(page: Page, projectId: string): Promise<void> {
  await openProject(page, projectId);
  await openFile(page, FILE);
  await waitCollabSynced(page);
  await expect(editorContent(page)).toHaveAttribute('contenteditable', 'true', { timeout: EDITOR_EDITABLE_TIMEOUT });
}

async function typeInFrontOf(page: Page, line: string, typed: string): Promise<void> {
  await editorContent(page).getByText(line, { exact: true }).click();
  await page.keyboard.press('Home');
  await page.keyboard.type(typed);
}

test.describe('Editing a file with Windows line endings', () => {
  test.setTimeout(COLLAB_EDIT_TEST_TIMEOUT);

  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;
  let fileNodeId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    projectId = await createProject(page, `Line Endings ${Date.now()}`);
    fileNodeId = await createAdocFile(page, projectId, FILE, 'one\r\ntwo\r\nthree\r\nfour');
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('puts text where it was typed, for both people, and keeps the line endings', async ({ page, context }) => {
    await openSynced(page, projectId);
    const second = await context.newPage();
    await openSynced(second, projectId);

    await typeInFrontOf(page, 'three', 'X');
    await expect.poll(() => getEditorText(second)).toBe('one\ntwo\nXthree\nfour');
    await typeInFrontOf(second, 'four', 'Y');
    await expect.poll(() => getEditorText(page)).toBe('one\ntwo\nXthree\nYfour');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('new');

    const expected = 'one\r\ntwo\r\nXthree\r\nnew\r\nYfour';
    await expect.poll(() => readContent(page, projectId, fileNodeId), { timeout: 20_000 }).toBe(expected);

    // Closed and opened again, from what was saved.
    await second.close();
    await page.goto('/dashboard');
    await openSynced(page, projectId);
    await expect.poll(() => getEditorText(page)).toBe('one\ntwo\nXthree\nnew\nYfour');
    expect(await readContent(page, projectId, fileNodeId)).toBe(expected);
  });
});
