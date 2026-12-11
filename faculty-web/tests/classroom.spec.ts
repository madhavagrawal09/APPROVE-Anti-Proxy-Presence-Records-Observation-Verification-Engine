import { expect, test } from '@playwright/test';

test('a failed rotation clears the display and a closed class cannot redisplay it', async ({ page }) => {
  let issued = 0;
  const assignment = { id: 1, code: 'LAB', subject: 'Lab', section: 'A', semester: 2 };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1/'.length);
    switch (path) {
      case 'auth/login':
        return route.fulfill({
          json: { access_token: 'fixture-access', refresh_token: 'fixture-refresh' },
        });
      case 'faculty/workspace':
        return route.fulfill({
          json: { assignments: [assignment], rooms: [{ id: 2, name: 'Studio' }], sessions: [], recent_closed: [] },
        });
      case 'faculty/sessions':
        expect(route.request().postDataJSON()).toEqual({
          assignment_id: 1,
          room_id: 2,
          topic: 'Optics',
        });
        return route.fulfill({ json: { id: 3 } });
      case 'faculty/sessions/3/qr': {
        issued++;
        if (issued === 2) return route.abort();
        const payload = 'approve:check-in:v1:3:qr1.' + (issued === 1 ? 'a' : 'b').repeat(64);
        // Deliberately unrelated to the browser clock.
        return route.fulfill({
          json: {
            scan_payload: payload,
            issued_at: '2030-01-01T00:00:00Z',
            expires_at: '2030-01-01T00:00:30Z',
          },
        });
      }
      case 'faculty/sessions/3/close':
        return route.fulfill({ json: { id: 3, closed_at: '2030-01-01T00:01:00Z' } });
      default:
        throw new Error('Unexpected route ' + path);
    }
  });
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('Username').fill('synthetic-faculty');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Class topic').fill('Optics');
  await page.getByRole('button', { name: 'Start class' }).click();
  const qr = page
    .locator('svg')
    .filter({ has: page.locator('title', { hasText: 'Student check-in code' }) });
  await expect(qr).toBeVisible();
  const first = await qr.innerHTML();
  await page.clock.fastForward(30001);
  await expect(page.getByText('Code unavailable. Reconnecting…')).toBeVisible();
  await expect(qr).toHaveCount(0);
  await page.clock.fastForward(2501);
  await expect(qr).toBeVisible();
  expect(await qr.innerHTML()).not.toEqual(first);
  await page.getByRole('button', { name: 'Close class' }).click();
  await expect(qr).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm close' }).click();
  await expect(page.getByRole('status')).toContainText('Class closed');
  await page.clock.fastForward(30001);
  expect(issued).toBe(3);
});
