import { expect, test } from '@playwright/test';

test('an in-app alert appears privately, survives closure, and opens the review', async ({page}) => {
  const session = {id: 4, topic: 'Tree traversal', assignment_id: 2, room_id: 3};
  let pending = 0;
  let closed_at: string | null = null;
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (path.endsWith('/workspace'))
      return route.fulfill({json:{assignments:[],rooms:[],sessions:[session],recent_closed:[]}});
    if (path.endsWith('/review-notifications'))
      return route.fulfill({json:pending ? [{...session,closed_at,pending}] : []});
    if (path.endsWith('/sessions/4/qr')) return route.fulfill({json:{
      scan_payload:'approve:check-in:v1:4:qr1.'+'a'.repeat(64),
      issued_at:'2030-01-01T00:00:00Z', expires_at:'2030-01-01T00:00:30Z',
    }});
    if (path.endsWith('/sessions/4/check-in-progress')) return route.fulfill({json:{eligible:3,attempted:pending,present:0}});
    if (path.endsWith('/sessions/4/review')) return route.fulfill({json:[]});
    throw new Error('Unexpected route '+path);
  });
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('Username').fill('synthetic-faculty');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button',{name:'Sign in'}).click();
  await page.getByRole('button',{name:/Tree traversal.*Resume/}).click();
  expect(await page.getByText(/needs review/).count()).toBe(0);
  pending=1;
  await page.clock.fastForward(15001);
  await expect(page.getByText('1 check-in needs review.',{exact:true})).toBeVisible();
  await page.getByText('Show review notifications').click();
  await expect(page.getByText('Class open. Review after class closes if checks are still incomplete.')).toBeVisible();
  await page.getByRole('button',{name:'Open projector view'}).click();
  await expect(page.getByLabel('Private review notifications')).toHaveCount(0);
  await page.getByRole('button',{name:'Exit projector'}).click();
  closed_at='2030-01-01T00:01:00Z';
  await page.clock.fastForward(15001);
  await expect(page.getByText('1 check-in needs review.',{exact:true})).toBeVisible();
  await page.getByText('Show review notifications').click();
  await page.getByRole('button',{name:'Review Tree traversal (#4)',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Review attendance/})).toBeVisible();
  pending=0;
  await page.getByRole('button',{name:/Class sessions/}).click();
  await expect(page.getByText('1 check-in needs review.',{exact:true})).toHaveCount(0);
});
