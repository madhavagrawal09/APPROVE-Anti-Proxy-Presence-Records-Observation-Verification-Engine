import { expect, test } from '@playwright/test';

test('an idle admin tab warns, then hides the workspace without a page reload', async ({page}) => {
  let activity = 0;
  await page.clock.install();
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json:{
      access_token:'fixture',refresh_token:'fixture-refresh',admin_session_expires_in:900,
    }});
    if (path.endsWith('/admin/sections')) return route.fulfill({json:[]});
    if (path.endsWith('/auth/admin-activity')) {
      activity++;
      return route.fulfill({json:{admin_session_expires_in:900}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password',{exact:true}).fill('synthetic-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sign out'})).toBeVisible();
  await page.clock.fastForward(841_000);
  await expect(page.getByText(/admin session will expire/)).toBeVisible();
  await page.clock.fastForward(60_000);
  await expect(page.getByText('Your session timed out. Sign in again.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
  expect(activity).toBe(0);

  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password',{exact:true}).fill('synthetic-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sign out'})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading',{name:'Administrator sign-in'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
});
