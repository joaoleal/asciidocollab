import { test, expect } from '@playwright/test';
import { ensureTestUser, isConfigured, TEST_USER } from './helpers/test-user';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

test.describe('First-run setup flow', () => {
  test('the first visitor registers the administrator and lands on /dashboard', async ({ page }) => {
    // The gate and CI start on an empty database and say so, so there the registration itself runs.
    // A development stack may have its users already, and then a visitor must be asked to sign in.
    const configured = await isConfigured();
    if (process.env.E2E_FRESH_DATABASE === '1') expect(configured, 'the database is empty').toBe(false);
    if (configured) {
      await page.goto('/');
      await expect(page).toHaveURL(/\/login/);
      return;
    }

    await page.goto('/');
    await expect(page).toHaveURL(/\/register/);
    await expect(page.getByText(/set up your account/i)).toBeVisible();

    await page.getByLabel(/display name/i).fill(TEST_USER.displayName);
    await page.getByLabel(/email/i).fill(TEST_USER.email);
    await page.getByLabel('Password', { exact: true }).fill(TEST_USER.password);
    await page.getByLabel(/confirm password/i).fill(TEST_USER.password);
    await page.getByRole('button', { name: /create account/i }).click();

    await expect(page).toHaveURL(/\/dashboard/);
  });

  test('after setup, /register sends visitors to /login unless an administrator opened registration', async ({ page }) => {
    await ensureTestUser();
    const response = await page.request.get(`${API_URL}/auth/open-registration-status`);
    const { openRegistration }: { openRegistration: boolean } = await response.json();
    if (process.env.E2E_FRESH_DATABASE === '1') expect(openRegistration, 'registration starts closed').toBe(false);

    await page.goto('/register');
    await expect(page).toHaveURL(openRegistration ? /\/register/ : /\/login/);
    await expect(page.getByRole('form', { name: 'Register' })).toBeVisible({ visible: openRegistration });
  });
});
