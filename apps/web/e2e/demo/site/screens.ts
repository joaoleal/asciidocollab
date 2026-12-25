import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { sessionOf, type Person } from './cast';
import { VIDEO_ROOT, warningsOn, type Area } from './recorder';

/** Takes the website's screenshots: real windows at twice the page size, cropped to what the text describes. */

const RAW = path.join(VIDEO_ROOT, 'build/screens');
const PUBLISHED = path.join(VIDEO_ROOT, '../www/modules/ROOT/images');

/** Wide enough for the editor and its preview, and little enough to stay readable on a page. */
export const WINDOW = { width: 1280, height: 800 };

/**
 * Opens a window signed in as `person`, at twice the page size.
 *
 * @param browser - Browser to open it in.
 * @param person - Who is signed in.
 * @param size - The window's size in CSS pixels.
 * @returns The window's page.
 */
export async function windowOf(browser: Browser, person: Person, size = WINDOW): Promise<Page> {
  const context = await browser.newContext({ storageState: sessionOf(person), viewport: size, deviceScaleFactor: 2 });
  return context.newPage();
}

/**
 * The area around some elements, with a margin, inside the window.
 *
 * @param elements - What must be in it.
 * @param margin - Space around them, in CSS pixels.
 * @returns The area.
 */
export async function around(elements: readonly Locator[], margin = 16): Promise<Area> {
  const boxes = await Promise.all(elements.map((element) => element.boundingBox()));
  const found = boxes.flatMap((box) => (box ? [box] : []));
  if (found.length < elements.length) throw new Error('An element of the screenshot is not on screen.');
  const left = Math.max(0, Math.min(...found.map((box) => box.x)) - margin);
  const top = Math.max(0, Math.min(...found.map((box) => box.y)) - margin);
  const right = Math.max(...found.map((box) => box.x + box.width)) + margin;
  const bottom = Math.max(...found.map((box) => box.y + box.height)) + margin;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Publishes a picture on the website, as WebP.
 *
 * @param png - The picture.
 * @param name - Its name on the website, without an extension.
 */
export function publish(png: string, name: string): void {
  mkdirSync(PUBLISHED, { recursive: true });
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '82', '-compression_level', '6', path.join(PUBLISHED, `${name}.webp`)]);
}

/**
 * Takes a screenshot and publishes it, unless a warning or a checker's mark shows in the window.
 *
 * @param page - The window.
 * @param name - The screenshot's name on the website.
 * @param area - The part of the window to keep; all of it by default.
 */
export async function shot(page: Page, name: string, area?: Area): Promise<void> {
  await page.waitForTimeout(700);
  expect(await warningsOn(page), `Warnings in ${name}`).toEqual([]);
  mkdirSync(RAW, { recursive: true });
  const png = path.join(RAW, `${name}.png`);
  await page.screenshot({ path: png, clip: area, animations: 'disabled' });
  publish(png, name);
}
