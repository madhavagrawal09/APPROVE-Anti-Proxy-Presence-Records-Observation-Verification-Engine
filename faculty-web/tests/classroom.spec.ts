import { expect, test } from '@playwright/test';

test('a failed rotation clears the display and a closed class cannot redisplay it', async ({ page }) => {
  let issued = 0;
  const assignment = { id: 1, code: 'LAB', subject: 'Lab', section: 'A', semester: 2 };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/v1/'.length);
    if (path.endsWith('faculty/review-notifications')) return route.fulfill({json: []});
    switch (path) {
      case 'auth/ready': return route.fulfill({json: {status:'ready'}});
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
      case 'faculty/sessions/3/check-in-progress':
        return route.fulfill({json: {eligible: 58, attempted: 41, present: 37}});
      case 'faculty/sessions/3/qr': {
        issued++;
        if (issued === 2) return route.abort();
        const payload = 'approve:check-in:v1:3:qr1.' + (issued === 1 ? 'a' : 'b').repeat(64);
        // Deliberately unrelated to the browser clock.
        return route.fulfill({
          json: {
            scan_payload: payload,
            issued_at: '2030-01-01T00:00:00Z',
            expires_at: '2030-01-01T00:00:15Z',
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
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Class topic').fill('Optics');
  await page.getByRole('button', { name: 'Start class' }).click();
  const qr = page
    .locator('svg')
    .filter({ has: page.locator('title', { hasText: 'Student check-in code' }) });
  await expect(qr).toBeVisible();
  const first = await qr.innerHTML();
  await page.clock.fastForward(15001);
  await expect(page.getByText('Code unavailable. Reconnecting…')).toBeVisible();
  await expect(qr).toHaveCount(0);
  await page.clock.fastForward(2501);
  await expect(qr).toBeVisible();
  expect(await qr.innerHTML()).not.toEqual(first);
  await page.getByRole('button', { name: 'Close class' }).click();
  await expect(qr).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm close' }).click();
  await expect(page.getByRole('status').filter({hasText:'Class closed'})).toContainText('Class closed');
  await page.clock.fastForward(15001);
  expect(issued).toBe(3);
});

test('projector view shows only the class QR and hides private controls', async ({page}) => {
  let progressReads = 0;
  await page.setViewportSize({width:390,height:844});
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1/', '');
    if (path.endsWith('faculty/review-notifications')) return route.fulfill({json: []});
    if (path === 'auth/ready') return route.fulfill({json: {status:'ready'}});
    if (path === 'auth/login') return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (path === 'faculty/workspace') return route.fulfill({json:{
      assignments:[{id:1,code:'CD-303',subject:'Data Structures',section:'A',branch:'CD',section_id:2,
        semester:3,semester_id:3,academic_year:'2026–27'}],
      rooms:[{id:2,name:'Demo classroom'}], sessions:[{id:3,room_id:2,assignment_id:1,topic:'Tree traversal'}],
      recent_closed:[{id:4,room_id:2,assignment_id:1,topic:'Previous class',closed_at:'2030-01-01T00:01:00Z'}],
    }});
    if (path === 'faculty/sessions/3/check-in-progress') {
      progressReads++;
      return route.fulfill({json: {eligible: 58, attempted: 41, present: 37}});
    }
    if (path === 'faculty/sessions/3/qr') return route.fulfill({json:{
      scan_payload:'approve:check-in:v1:3:qr1.'+'a'.repeat(64),
      issued_at:'2030-01-01T00:00:00Z',expires_at:'2030-01-01T00:00:15Z',
    }});
    throw new Error('Unexpected route '+path);
  });
  await page.goto('/');
  await page.getByLabel('Username',{exact:true}).fill('private-instructor');
  await page.getByLabel('Password',{exact:true}).fill('fixture-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('navigation',{name:'Faculty workspace'})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button',{name:/Tree traversal.*Resume/}).click();
  const progress = page.getByLabel('Private class check-in progress');
  await expect(progress).toContainText('41/58 attempted check-in · 37 marked Present');
  expect(progressReads).toBe(1);
  await page.getByRole('button',{name:'Open projector view',exact:true}).click();
  await expect(progress).toHaveCount(0);
  await expect(page.getByText('37 marked Present',{exact:false})).toHaveCount(0);
  await expect(page.getByLabel('Projector view',{exact:true})).toBeVisible();
  await expect(page.getByText('private-instructor',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('navigation',{name:'Faculty workspace'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Close class',exact:true})).toHaveCount(0);
  await expect(page.locator('.qr svg')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'Open projector view',exact:true})).toBeVisible();
});
