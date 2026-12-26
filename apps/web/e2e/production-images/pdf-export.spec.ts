import { readFile } from 'node:fs/promises';
import packageManifest from '../../package.json';
import { test, expect } from '@playwright/test';
import { TEST_USER } from '../helpers/test-user';

/**
 * Exports a PDF as the first user of a new installation does, from the production images and through
 * the edge proxy. The other suites run a web server from the checkout without the proxy, so they
 * cannot see an engine left out of the image, or one the proxy's content security policy blocks.
 *
 * On the way it looks at the version in the account menu, which is set while the image is built.
 */
test('the first user of a new installation exports the Guided Tour as a PDF', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/register/);
  await page.getByLabel(/display name/i).fill(TEST_USER.displayName);
  await page.getByLabel(/email/i).fill(TEST_USER.email);
  await page.getByLabel('Password', { exact: true }).fill(TEST_USER.password);
  await page.getByLabel(/confirm password/i).fill(TEST_USER.password);
  await page.getByRole('button', { name: /create account/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  await page.getByRole('button', { name: TEST_USER.displayName }).click();
  await expect(page.getByRole('menuitem', { name: `Version ${packageManifest.version}`, exact: true })).toBeVisible();
  const licenses = await page.getByRole('menuitem', { name: 'Licenses' }).getAttribute('href');
  // Fetched by the page, because only the browser knows the address of the stack.
  const status = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return response.status;
  }, licenses ?? '/missing');
  expect(status).toBe(200);
  await page.keyboard.press('Escape');

  await page.getByRole('link', { name: /guided tour/i }).first().click();
  const exportButton = page.getByRole('button', { name: /export to pdf/i });
  await expect(exportButton).toBeEnabled({ timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), exportButton.click()]);

  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(pdf.subarray(-32).toString('latin1')).toContain('%%EOF');
  // The Guided Tour has several chapters with pictures, so a small file is not the whole document.
  expect(pdf.byteLength).toBeGreaterThan(100_000);
});
