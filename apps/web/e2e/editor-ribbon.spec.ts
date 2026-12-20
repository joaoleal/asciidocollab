import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, createProject, cleanupProject, createViewerInProject } from './helpers/test-project';
import { createAdocFile, openProject, openFile, getEditorText, editorContent } from './helpers/editor';

// The editor toolbar is a ribbon of tabs over a fixed-height tools row. Every test here answers the
// account's editor preferences itself, reading `toolbarRows` from the test and swallowing the save, so
// a layout change never reaches the one account the whole suite shares.

const TABLE = '|===\n|Name |Role\n\n|Ada |Engineer\n|Grace |Admiral\n|===';
const DOCUMENT = `= Ribbon\n\nIntro paragraph\n\n${TABLE}`;

/** Answers the preferences read with the stored values and the given layout, and the save with what was sent. */
async function stubPreferences(page: Page, toolbarRows: 1 | 2): Promise<void> {
  await page.route('**/auth/me/editor-preferences', async (route) => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({ json: route.request().postDataJSON() });
      return;
    }
    const response = await route.fetch();
    const stored: unknown = await response.json();
    await route.fulfill({ response, json: { ...(typeof stored === 'object' ? stored : {}), toolbarRows } });
  });
}

function ribbon(page: Page): Locator {
  return page.getByRole('region', { name: 'Editor toolbar' });
}

/** Fixes the editor panel at a width, as dragging the dividers would. */
async function setPaneWidth(page: Page, width: number): Promise<void> {
  await page.getByTestId('content-panel').evaluate((element: HTMLElement, px) => {
    element.style.flex = `0 0 ${px}px`;
    element.style.width = `${px}px`;
    element.style.maxWidth = `${px}px`;
  }, width);
}

/**
 * Lists what does not fit in the ribbon: controls and texts outside its box, and texts cut off or on
 * two lines. The off-screen row the ribbon measures its tools in is not part of what is shown.
 */
async function misfits(bar: Locator): Promise<string[]> {
  return bar.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const found: string[] = [];
    const measuring = '[data-measure], [inert]';
    if (element.scrollWidth > element.clientWidth) found.push(`overflows by ${element.scrollWidth - element.clientWidth}px`);
    for (const control of element.querySelectorAll('button, input, [role="combobox"]')) {
      if (control.closest(measuring) !== null) continue;
      const { left, right, width } = control.getBoundingClientRect();
      if (width > 0 && (left < box.left || right > box.right)) found.push(`outside: ${control.getAttribute('aria-label') ?? control.textContent}`);
    }
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (texts.nextNode()) {
      const text = texts.currentNode;
      if (text.textContent?.trim() === '' || text.parentElement?.closest(measuring) !== null) continue;
      range.selectNodeContents(text);
      const { left, right } = range.getBoundingClientRect();
      if (left < box.left || right > box.right + 1) found.push(`cut off: ${text.textContent}`);
      if (range.getClientRects().length > 1) found.push(`on two lines: ${text.textContent}`);
    }
    return found;
  });
}

/** Opens `ribbon.adoc` with the given content and waits for it to sync. */
async function openDocument(page: Page, projectId: string, content = DOCUMENT): Promise<void> {
  await createAdocFile(page, projectId, 'ribbon.adoc', content);
  await openProject(page, projectId);
  await openFile(page, 'ribbon.adoc', content.split('\n')[2] ?? 'Ribbon');
}

/** Puts the cursor on the last line, inside the last table row. */
async function cursorIntoTable(page: Page): Promise<void> {
  await editorContent(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('tab', { name: 'Table' })).toBeVisible();
}

/** Moves the cursor to the first line, outside any table. */
async function cursorOutOfTable(page: Page): Promise<void> {
  await editorContent(page).click();
  await page.keyboard.press('Control+Home');
  await expect(page.getByRole('tab', { name: 'Table' })).toHaveCount(0);
}

/** The vertical position of the document's first line on screen. */
async function textTop(page: Page): Promise<number> {
  return page.locator('.cm-editor .cm-line').first().evaluate((line) => line.getBoundingClientRect().top);
}

test.describe('editor ribbon', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string;

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    projectId = await createProject(page, `Ribbon ${Date.now()}`);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  for (const rows of [2, 1] as const) {
    test(`the ${rows}-line layout fits every tab at every width from 240 to 1440 px`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1920, height: 1000 });
      await stubPreferences(page, rows);
      await openDocument(page, projectId);
      await cursorIntoTable(page);
      const maxHeight = rows === 2 ? 116 : 82;

      for (const width of [240, 300, 360, 440, 520, 640, 800, 1024, 1280, 1440]) {
        await setPaneWidth(page, width);
        for (const tab of ['Write', 'Insert', 'Table', 'Settings']) {
          await page.getByRole('tab', { name: tab }).click();
          const where = `${tab} tab at ${width}px`;
          await expect(async () => {
            expect(await misfits(ribbon(page)), where).toEqual([]);
          }).toPass({ timeout: 5000 });
          const height = await ribbon(page).evaluate((element) => element.getBoundingClientRect().height);
          expect(height, where).toBeLessThanOrEqual(maxHeight);
          if (width === 240) {
            const pane = await page.getByTestId('content-panel').evaluate((element) => element.scrollWidth - element.clientWidth);
            expect(pane, `the editor panel scrolls sideways, ${where}`).toBeLessThanOrEqual(0);
          }
          if (width === 520 && rows === 2 && (tab === 'Write' || tab === 'Insert')) {
            await expect(ribbon(page).getByRole('button', { name: 'More tools' }), where).toHaveCount(0);
          }
        }
      }
    });
  }

  test('at 240 px the More menu lists the hidden tools with their markup, and runs them', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    await setPaneWidth(page, 240);
    await editorContent(page).click();
    await page.keyboard.press('Control+Home');
    await page.getByRole('tab', { name: 'Write' }).click();

    await ribbon(page).getByRole('button', { name: 'More tools' }).click();
    const superscript = page.getByRole('menuitemcheckbox', { name: /Superscript/ });
    await expect(superscript).toContainText('^sup^');
    await superscript.click();
    await expect(editorContent(page)).toBeFocused();
    expect(await getEditorText(page)).toContain('^');
  });

  test('an open menu closes when the panel width changes', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    await setPaneWidth(page, 640);
    await ribbon(page).getByRole('button', { name: 'Heading' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await setPaneWidth(page, 420);
    await expect(page.getByRole('menu')).toHaveCount(0);
  });

  test('a heading level replaces the current one, and choosing it again removes it', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    await editorContent(page).getByText('Intro paragraph').click();

    const choose = async (level: number) => {
      await ribbon(page).getByRole('button', { name: 'Heading' }).click();
      await page.getByRole('menuitemradio', { name: new RegExp(`^Heading ${level}`) }).click();
      await expect(editorContent(page)).toBeFocused();
    };
    await choose(2);
    await expect.poll(() => getEditorText(page)).toContain('\n== Intro paragraph');
    await choose(3);
    await expect.poll(() => getEditorText(page)).toContain('\n=== Intro paragraph');

    await ribbon(page).getByRole('button', { name: 'Heading' }).click();
    await expect(page.getByRole('menuitemradio', { name: /^Heading 3/ })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('menuitemradio', { name: /^Heading 3/ }).click();
    await expect.poll(() => getEditorText(page)).toContain('\nIntro paragraph');
  });

  test('Bold shows pressed inside bold text on a paragraph’s later lines, and toggles off by button and by Ctrl+B', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId, '= Ribbon\n\nFirst line\nthen *bold* word\nand *more* text');
    const bold = ribbon(page).getByRole('button', { name: 'Bold', exact: true });

    await editorContent(page).click();
    await page.keyboard.press('Control+End');
    for (let step = 0; step < 7; step += 1) await page.keyboard.press('ArrowLeft');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await bold.click();
    await expect.poll(() => getEditorText(page)).toContain('and more text');
    await expect(editorContent(page)).toBeFocused();
    await expect(bold).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.press('ArrowUp');
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Control+b');
    await expect.poll(() => getEditorText(page)).toContain('then bold word');
  });

  test('the Table tab appears in a table without opening, and the text does not move', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    await cursorOutOfTable(page);
    await page.getByRole('tab', { name: 'Insert' }).click();
    await editorContent(page).click();
    const before = await textTop(page);

    await cursorIntoTable(page);
    expect(await textTop(page), 'entering the table').toBe(before);
    await expect(page.getByRole('tab', { name: 'Insert' })).toHaveAttribute('aria-selected', 'true');

    await page.getByRole('tab', { name: 'Table' }).click();
    await cursorOutOfTable(page);
    expect(await textTop(page), 'leaving the table').toBe(before);
    await expect(page.getByRole('tab', { name: 'Insert' })).toHaveAttribute('aria-selected', 'true');
  });

  test('Remove Row says why it cannot remove the header row', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    await editorContent(page).getByText('Role').click();
    await page.getByRole('tab', { name: 'Table' }).click();
    const removeRow = ribbon(page).getByRole('button', { name: 'Remove Row' });
    await expect(removeRow).toHaveAttribute('aria-disabled', 'true');
    await removeRow.hover();
    await expect(page.getByRole('tooltip')).toContainText('Cannot remove the header row');
  });

  test('the Table tab goes when another file opens', async ({ page }) => {
    await stubPreferences(page, 2);
    await createAdocFile(page, projectId, 'other.adoc', '= Other\n\nNo table here');
    await openDocument(page, projectId);
    await cursorIntoTable(page);
    await page.getByRole('tab', { name: 'Table' }).click();

    await openFile(page, 'other.adoc', 'No table here');
    await expect(page.getByRole('tab', { name: 'Table' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Write' })).toHaveAttribute('aria-selected', 'true');
  });

  test('each row is one Tab stop, with the arrows, Home and End inside it', async ({ page }) => {
    await stubPreferences(page, 2);
    await openDocument(page, projectId);
    const write = page.getByRole('tab', { name: 'Write' });
    await write.focus();

    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Insert' })).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'Refactor' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(write).toBeFocused();

    await page.keyboard.press('Tab');
    const tools = page.getByRole('toolbar', { name: 'Write tools' });
    await expect(tools.getByRole('button', { name: 'Heading' })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tools.getByRole('button', { name: 'Bold', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await ribbon(page).evaluate((element) => element.contains(document.activeElement))).toBe(false);
  });

  test('a viewer gets no writing tabs, and the gear opens the settings row', async ({ page, browser }) => {
    const viewer = await createViewerInProject(page, projectId);
    await createAdocFile(page, projectId, 'ribbon.adoc', DOCUMENT);
    const context = await browser.newContext();
    const viewerPage = await context.newPage();
    try {
      await stubPreferences(viewerPage, 2);
      await signIn(viewerPage, viewer.email, viewer.password);
      await openProject(viewerPage, projectId);
      await openFile(viewerPage, 'ribbon.adoc', 'Intro paragraph');

      await expect(ribbon(viewerPage).getByRole('tab')).toHaveCount(0);
      const gear = ribbon(viewerPage).getByRole('button', { name: 'Editor settings' });
      await expect(gear).toHaveAttribute('aria-expanded', 'false');
      await gear.click();
      await expect(gear).toHaveAttribute('aria-expanded', 'true');
      const settings = viewerPage.getByRole('region', { name: 'Editor settings' });
      await expect(settings.getByRole('button', { name: 'Soft Wrap' })).toBeVisible();

      // In a narrow panel the settings row still fits on its one line, moving what does not into More tools.
      await setPaneWidth(viewerPage, 240);
      await expect(async () => {
        expect(await misfits(settings), 'settings row at 240px').toEqual([]);
        expect(await misfits(ribbon(viewerPage)), 'tab row at 240px').toEqual([]);
      }).toPass({ timeout: 5000 });
      await expect(settings.getByRole('button', { name: 'More tools' })).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
