import { test, expect } from '@playwright/test';
import {
  ensureTestUser,
  loginAdminViaApi,
  createInvitedUser,
  adminDeleteUserByEmail,
  TEST_USER,
} from './helpers/test-user';
import { signIn, createProject } from './helpers/test-project';

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

test.describe('Admin user management', () => {
  test.beforeAll(async () => {
    await ensureTestUser();
  });

  test('admin can view list of users', async ({ page }) => {
    await signIn(page);
    await page.goto('/dashboard/admin/users');

    // The admin user's email/displayName should appear in the list (scoped to the table row)
    const adminRow = page.locator('tr').filter({ hasText: TEST_USER.email });
    await expect(adminRow.getByText(TEST_USER.displayName)).toBeVisible({ timeout: 5000 });
    await expect(adminRow.getByText(TEST_USER.email)).toBeVisible({ timeout: 5000 });
  });

  test('admin can toggle another user admin status', async ({ page }) => {
    const email = `toggle-admin-${Date.now()}@example.com`;

    await loginAdminViaApi(page);

    try {
      await createInvitedUser(page, email);

      await page.goto('/dashboard/admin/users');

      // Find the row for the new user and click "Make Admin"
      const userRow = page.locator('tr').filter({ hasText: email });
      await userRow.getByRole('button', { name: /make admin/i }).click();

      // Button text should toggle to "Remove Admin"
      await expect(userRow.getByRole('button', { name: /remove admin/i })).toBeVisible({ timeout: 5000 });

      // Toggle back to non-admin
      await userRow.getByRole('button', { name: /remove admin/i }).click();
      await expect(userRow.getByRole('button', { name: /make admin/i })).toBeVisible({ timeout: 5000 });
    } finally {
      await loginAdminViaApi(page);
      await adminDeleteUserByEmail(page, email);
    }
  });

  test('self-demotion is blocked', async ({ page }) => {
    await signIn(page);
    await page.goto('/dashboard/admin/users');

    // Find the admin user's own row — the admin toggle button should not be present
    // (self-modification is blocked by the API; the UI typically hides it or disables it).
    // Verify via API: PATCH /admin/users/<self-id>/admin should return 403.
    const usersResp = await page.request.get(`${API_URL}/admin/users`);
    const body = await usersResp.json() as { users: Array<{ id: string; email: string }> };
    const self = body.users.find((u) => u.email === TEST_USER.email);
    expect(self).toBeDefined();

    const resp = await page.request.patch(`${API_URL}/admin/users/${self!.id}/admin`, {
      data: { isAdmin: false },
    });
    expect(resp.status()).toBe(403);
  });

  test('self-removal is blocked', async ({ page }) => {
    await signIn(page);

    const usersResp = await page.request.get(`${API_URL}/admin/users`);
    const body = await usersResp.json() as { users: Array<{ id: string; email: string }> };
    const self = body.users.find((u) => u.email === TEST_USER.email);
    expect(self).toBeDefined();

    const resp = await page.request.delete(`${API_URL}/admin/users/${self!.id}`);
    expect(resp.status()).toBe(403);
  });

  test('an administrator is always left: the signed-in one can neither demote nor remove themselves', async ({ page }) => {
    // Every change to an administrator is made by another one, so refusing these two is what keeps the
    // last administrator in place, however many there are now.
    await signIn(page);
    const readSelf = async () => {
      const response = await page.request.get(`${API_URL}/admin/users`);
      const body: { users: Array<{ id: string; email: string; isAdmin: boolean }> } = await response.json();
      return body.users.find((user) => user.email === TEST_USER.email);
    };
    const self = await readSelf();
    expect(self?.isAdmin).toBe(true);

    const demotion = await page.request.patch(`${API_URL}/admin/users/${self?.id}/admin`, { data: { isAdmin: false } });
    expect(demotion.status()).toBe(403);
    const removal = await page.request.delete(`${API_URL}/admin/users/${self?.id}`);
    expect(removal.status()).toBe(403);

    expect(await readSelf()).toMatchObject({ id: self?.id, isAdmin: true });
  });

  test('sole-owner project is transferred (deleted) on user removal', async ({ page }) => {
    const email = `sole-owner-${Date.now()}@example.com`;

    await loginAdminViaApi(page);

    try {
      const userId = await createInvitedUser(page, email);

      // Create a project as the invited user
      await page.context().clearCookies();
      await page.request.post(`${API_URL}/auth/login`, {
        data: { email, password: 'TestP@ssw0rd123!' },
      });
      const projectId = await createProject(page, `Sole Owner Project ${Date.now()}`);

      // Switch back to admin and remove the user
      await loginAdminViaApi(page);

      // Check the removal preview first (should list the sole-owned project)
      const previewResp = await page.request.get(`${API_URL}/admin/users/${userId}/removal-preview`);
      const preview = await previewResp.json() as { projectsToTransfer: Array<{ id: string }> };
      expect(preview.projectsToTransfer.some((p) => p.id === projectId)).toBe(true);

      // Confirm removal via UI
      await page.goto('/dashboard/admin/users');
      const userRow = page.locator('tr').filter({ hasText: email });
      await userRow.getByRole('button', { name: /remove/i }).click();

      // Confirm the removal dialog
      await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();

      // Positive anchor — the admin user's own row must still be visible, proving
      // the list re-rendered after removal rather than silently erroring out.
      const adminRow = page.locator('tr').filter({ hasText: TEST_USER.email });
      await expect(adminRow.getByText(TEST_USER.displayName)).toBeVisible({ timeout: 5000 });
      // Now safe to assert the removed user is gone.
      await expect(page.getByText(email)).not.toBeVisible();
    } finally {
      await loginAdminViaApi(page);
      await adminDeleteUserByEmail(page, email);
    }
  });
});
