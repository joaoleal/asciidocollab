import { test, expect, type Page } from '@playwright/test';
import { ensureTestUser } from './helpers/test-user';
import { signIn, cleanupProject } from './helpers/test-project';

// Creating a project through the form at /dashboard/projects/new. Every other spec seeds its projects
// through the API, so this is the one place the form itself is exercised.

/** Returns the id in a `/dashboard/projects/<id>` URL, failing when the page is not on one. */
function projectIdFromUrl(page: Page): string {
  const match = page.url().match(/\/dashboard\/projects\/([^/?#]+)$/);
  if (!match) throw new Error(`Not on a project page: ${page.url()}`);
  return match[1];
}

test.describe('Creating a project from the new-project form', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  let projectId: string | undefined;

  test.beforeEach(async ({ page }) => {
    projectId = undefined;
    await signIn(page);
  });

  test.afterEach(async ({ page }) => {
    if (projectId) await cleanupProject(page, projectId);
  });

  test('a named project lands on the dashboard and opens from its card', async ({ page }) => {
    const name = `Project Create ${Date.now()}`;
    await page.goto('/dashboard/projects/new');
    await page.getByLabel(/Project Name/i).fill(name);
    await page.getByRole('button', { name: 'Create Project', exact: true }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 15_000 });

    const card = page.getByRole('link', { name, exact: true });
    await expect(card).toBeVisible({ timeout: 10_000 });
    await card.click();
    await page.waitForURL(/\/dashboard\/projects\/[^/]+$/, { timeout: 15_000 });
    projectId = projectIdFromUrl(page);

    await expect(page.getByText(/No files yet/i)).toBeVisible({ timeout: 10_000 });
  });

  test('an empty name is not submitted', async ({ page }) => {
    await page.goto('/dashboard/projects/new');
    const nameInput = page.getByLabel(/Project Name/i);
    await expect(nameInput).toHaveValue('');
    await page.getByRole('button', { name: 'Create Project', exact: true }).click();

    await expect(page.locator('#name:invalid')).toHaveCount(1);
    await expect(page).toHaveURL(/\/dashboard\/projects\/new$/);
  });

  test('a name of only spaces is refused, and the form stays to correct it', async ({ page }) => {
    await page.goto('/dashboard/projects/new');
    await page.getByLabel(/Project Name/i).fill('   ');
    await page.getByRole('button', { name: 'Create Project', exact: true }).click();

    await expect(page.getByText('Project name must not be empty')).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/dashboard\/projects\/new$/);
  });
});
