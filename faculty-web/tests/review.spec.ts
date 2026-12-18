import { expect, test } from '@playwright/test';

test('closed class review opens privately and reloads the winning decision on conflict', async ({
  page,
}) => {
  const session = {
    id: 8,
    topic: 'Optics',
    assignment_id: 2,
    room_id: 1,
    closed_at: '2030-01-01T10:00:00Z',
  };
  const original = {
    student_id: 7,
    full_name: 'Fixture Student',
    enrollment_number: 'TEST-07',
    attempted_at: null,
    qr_verified_at: null,
    ble_verified_at: null,
    device_verified_at: null,
    status: 'ABSENT',
    reason: null,
    reviewer_user_id: null,
    reviewed_at: null,
    version: 0,
  };
  let reads = 0;
  let writes = 0;
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
    if (path.endsWith('/auth/login'))
      return route.fulfill({ json: { access_token: 'fixture', refresh_token: 'fixture' } });
    if (path.endsWith('/workspace'))
      return route.fulfill({
        json: { assignments: [], rooms: [], sessions: [], recent_closed: [session] },
      });
    if (path.endsWith('/review')) {
      reads++;
      return route.fulfill({
        json: [
          writes
            ? {
                ...original,
                status: 'PRESENT',
                reason: 'Faculty observed participation',
                version: 1,
                reviewer_user_id: 3,
                reviewed_at: session.closed_at,
              }
            : original,
        ],
      });
    }
    if (path.endsWith('/review/7')) {
      expect(route.request().postDataJSON()).toEqual({
        status: 'PRESENT',
        reason: 'Lab notes',
        expected_version: 0,
      });
      writes++;
      return route.fulfill({
        status: 409,
        json: { detail: 'Decision changed; reload the review roster' },
      });
    }
    throw new Error('Unexpected path ' + path);
  });
  await page.goto('/');
  await page.getByLabel('Username').fill('faculty');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  const recent = page.getByRole('button', { name: /Optics/ });
  await expect(recent).toBeVisible();
  expect(reads).toBe(0);
  await recent.click();
  await expect(page.getByRole('article')).toContainText('No-show · no check-in attempt recorded');
  await page.getByText('Change attendance').click();
  await page.getByLabel('Reason').fill('   ');
  await page.getByText('Save decision').click();
  await expect(page.getByRole('alert')).toContainText('Enter a reason');
  expect(writes).toBe(0);
  await page.getByLabel('Reason').fill('Lab notes');
  await page.getByText('Save decision').click();
  await expect(page.getByRole('status')).toContainText('decision changed');
  await expect(page.getByRole('article')).toContainText('Faculty observed participation');
  await expect(page.getByLabel('Reason')).toHaveCount(0);
  await page.getByRole('button', { name: '← Class sessions' }).click();
  await expect(page.getByText('Fixture Student')).toHaveCount(0);
  expect(writes).toBe(1);
});
