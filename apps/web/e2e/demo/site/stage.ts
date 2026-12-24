import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { PAGE_SIZE, type Actor, type Area } from './recorder';

/** What the clips do in the editor, as a person would, and the off-camera state they start from. */

/** The end of a line's text on screen, for a caret after its last character. */
export type Edge = 'start' | 'end';

/**
 * The editor line that holds `text`.
 *
 * @param page - The person's page.
 * @param text - Text on the line.
 * @returns The line.
 */
export function lineWith(page: Page, text: string): Locator {
  return page.locator('.cm-editor .cm-line').filter({ hasText: text }).first();
}

/**
 * Where a line's text, or a part of it, starts or ends on screen.
 *
 * @param line - The editor line.
 * @param edge - Which end.
 * @param part - The part of the line to measure; the whole line by default.
 * @returns The point, in CSS pixels.
 */
export async function edgeOf(line: Locator, edge: Edge, part?: string): Promise<{ x: number; y: number }> {
  const point = await line.evaluate((element, { side, wanted }) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    if (wanted !== undefined) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const pieces: { node: Node; from: number; until: number }[] = [];
      let length = 0;
      let text = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.nodeValue ?? '';
        pieces.push({ node, from: length, until: length + value.length });
        length += value.length;
        text += value;
      }
      const start = text.indexOf(wanted);
      if (start === -1) return null;
      const end = start + wanted.length;
      const first = pieces.find((piece) => start < piece.until);
      const last = pieces.find((piece) => end <= piece.until);
      if (!first || !last) return null;
      range.setStart(first.node, start - first.from);
      range.setEnd(last.node, end - last.from);
    }
    const boxes = [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0);
    const box = side === 'start' ? boxes[0] : boxes.at(-1);
    return box ? { x: side === 'start' ? box.left + 1 : box.right - 1, y: box.top + box.height / 2 } : null;
  }, { side: edge, wanted: part });
  if (!point) throw new Error(`No text "${part ?? ''}" on ${line.toString()}`);
  return point;
}

/**
 * Scrolls the editor with the wheel, as a person does, until a line is near the middle.
 *
 * @param actor - The person.
 * @param text - Text on the line; it must be below what the editor shows now, or on screen already.
 * @param lowest - How far down the editor the line may stop, as a share of its height; less leaves
 *   room for a list that opens below the line.
 */
export async function scrollToLine(actor: Actor, text: string, lowest = 0.7): Promise<void> {
  const { page } = actor;
  const editor = await page.locator('.cm-editor .cm-scroller').first().boundingBox();
  if (!editor) throw new Error('No editor is open.');
  const line = lineWith(page, text);
  const [top, bottom] = [editor.y + editor.height * 0.15, editor.y + editor.height * lowest];
  let pointed = false;
  let before = Number.NaN;
  for (let turn = 0; turn < 200; turn++) {
    const box = (await line.count()) > 0 ? await line.boundingBox() : null;
    if (box && box.y >= top && box.y + box.height <= bottom) break;
    // At either end of the file the editor scrolls no further, and the line is as central as it gets.
    if (box && turn > 3 && box.y === before && box.y >= editor.y && box.y + box.height <= editor.y + editor.height) break;
    before = box?.y ?? Number.NaN;
    if (!pointed) await actor.glide({ x: editor.x + editor.width * 0.6, y: editor.y + editor.height * 0.5 });
    pointed = true;
    await page.mouse.wheel(0, box && box.y < top ? -36 : 36);
    await page.waitForTimeout(28);
  }
  if (pointed) await page.waitForTimeout(350);
}

/**
 * Moves the pointer to a line and puts the caret at its end.
 *
 * @param actor - The person.
 * @param text - Text on the line.
 * @param part - Put the caret after this part of the line instead.
 */
export async function caretAfter(actor: Actor, text: string, part?: string): Promise<void> {
  await scrollToLine(actor, text);
  await actor.clickAt(await edgeOf(lineWith(actor.page, text), 'end', part));
  if (part === undefined) await actor.page.keyboard.press('End');
}

/**
 * Drags the pointer over a passage to select it.
 *
 * @param actor - The person.
 * @param text - Text on the line.
 * @param part - The passage; it must be on that line.
 */
export async function select(actor: Actor, text: string, part: string): Promise<void> {
  await scrollToLine(actor, text);
  await selectOn(actor, lineWith(actor.page, text), part);
}

/**
 * Drags the pointer over a passage of a line that is on screen, to select it.
 *
 * @param actor - The person.
 * @param line - The editor line.
 * @param part - The passage; it must be on that line.
 */
export async function selectOn(actor: Actor, line: Locator, part: string): Promise<void> {
  await actor.glide(await edgeOf(line, 'start', part));
  await actor.page.mouse.down();
  await actor.glide(await edgeOf(line, 'end', part), { straight: true });
  await actor.page.mouse.up();
}

/**
 * Opens a project file off camera and waits until its text is there and
 * the grammar checker runs.
 *
 * @param page - The person's page.
 * @param file - The file's name.
 * @param text - Text the file starts with.
 */
export async function openFile(page: Page, file: string, text: string): Promise<void> {
  const ready = page.getByLabel('Grammar status');
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await page.reload();
    await page.getByTestId(`tree-node-${file}`).click();
    await expect(lineWith(page, text)).toBeVisible({ timeout: 30_000 });
    // Until the grammar checker runs, a simpler one marks British spellings and product names.
    if (await ready.waitFor({ timeout: 12_000 }).then(() => true, () => false)) return;
  }
  throw new Error(`The grammar checker did not start in ${file}.`);
}

/**
 * Sets the preview up off camera the way the clips show it: the app's own style, scrolling with the
 * editor.
 *
 * @param page - The person's page, with a file open.
 */
export async function dressPreview(page: Page): Promise<void> {
  const style = page.getByRole('combobox', { name: 'Preview style' });
  if (!((await style.textContent()) ?? '').includes('Asciidocollab')) {
    await style.click();
    await page.getByRole('option', { name: 'Asciidocollab' }).click();
  }
  const sync = page.getByRole('button', { name: 'enable scroll sync' });
  if (await sync.isVisible().catch(() => false)) await sync.click();
}

/**
 * The top part of the preview, to zoom on what an edit changed there.
 *
 * @param page - The person's page.
 * @param height - How much of the panel, from its top.
 * @returns The area.
 */
export async function previewArea(page: Page, height = 300): Promise<Area> {
  const mode = await page.getByRole('group', { name: 'Preview mode' }).boundingBox();
  const style = await page.getByRole('combobox', { name: 'Preview style' }).boundingBox();
  if (!mode || !style) throw new Error('No preview is open.');
  return { x: mode.x, y: mode.y + mode.height, width: style.x + style.width + 60 - mode.x, height };
}

/**
 * Scrolls the preview up a little with the wheel, to bring what was edited clear of the panel's top.
 *
 * @param actor - The person.
 * @param by - How far, in pixels.
 */
export async function nudgePreview(actor: Actor, by: number): Promise<void> {
  const style = await actor.page.getByRole('combobox', { name: 'Preview style' }).boundingBox();
  if (!style) throw new Error('No preview is open.');
  await actor.glide({ x: style.x, y: style.y + 260 });
  const turns = 14;
  for (let turn = 0; turn < turns; turn++) {
    await actor.page.mouse.wheel(0, -by / turns);
    await actor.page.waitForTimeout(24);
  }
}

/**
 * The top of the comments panel, to zoom on what happens there.
 *
 * @param page - The person's page, with the panel open.
 * @returns The area.
 */
export async function commentsArea(page: Page): Promise<Area> {
  const panel = await page.getByRole('radio', { name: 'This file' }).or(page.getByRole('tab', { name: 'This file' })).or(page.getByRole('button', { name: 'This file' })).first().boundingBox();
  if (!panel) throw new Error('The comments panel is not open.');
  return { x: PAGE_SIZE.width - 330, y: panel.y - 30, width: 300, height: 290 };
}

/**
 * Comments on a passage: selects it, presses the add button beside the line, writes and submits.
 *
 * @param actor - The person.
 * @param text - Text on the line.
 * @param part - The passage to select on it.
 * @param body - The comment.
 */
export async function comment(actor: Actor, text: string, part: string, body: string): Promise<void> {
  const { page } = actor;
  await select(actor, text, part);
  await page.waitForTimeout(350);
  await actor.click(page.locator('.cm-review-gutter-selected .cm-review-add-comment').first());
  const composer = page.getByTestId('comment-rail').getByTestId('comment-composer');
  await expect(composer.locator('textarea')).toBeFocused({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await actor.focusOn(await commentsArea(page), async () => {
    await actor.type(body);
    await actor.click(composer.getByTestId('review-composer-submit'));
    await expect(page.getByTestId('review-thread-card').filter({ hasText: body })).toBeVisible({ timeout: 15_000 });
  });
}

/**
 * Waits until the PDF preview has drawn the current text.
 *
 * @param page - The person's page, with the PDF preview open.
 */
export async function previewSettled(page: Page): Promise<void> {
  const preview = page.getByRole('region', { name: 'PDF preview' });
  await expect(preview.locator('canvas').first()).toBeVisible({ timeout: 90_000 });
  // The render starts a moment after the last keystroke.
  await page.waitForTimeout(2500);
  await expect(preview).not.toHaveAttribute('aria-busy', 'true', { timeout: 90_000 });
  await page.waitForTimeout(800);
}

/**
 * Turns the PDF preview to a page.
 *
 * @param page - The person's page, with the PDF preview open.
 * @param number - The page, counted from 1.
 */
export async function turnTo(page: Page, number: number): Promise<void> {
  await page.getByTestId('pdf-page-jump').fill(String(number));
  await page.getByTestId('pdf-page-jump').press('Enter');
  await page.getByTestId('pdf-page-jump').blur();
  await expect(page.getByTestId('pdf-page-current')).toHaveText(String(number));
  await page.waitForTimeout(1200);
}

/**
 * The part of the PDF preview an edit shows up in.
 *
 * @param page - The person's page, with the PDF preview open.
 * @returns The area.
 */
export async function pdfArea(page: Page): Promise<Area> {
  const box = await page.getByRole('region', { name: 'PDF preview' }).boundingBox();
  if (!box) throw new Error('No PDF preview is open.');
  return { x: box.x, y: box.y, width: box.width, height: 330 };
}
