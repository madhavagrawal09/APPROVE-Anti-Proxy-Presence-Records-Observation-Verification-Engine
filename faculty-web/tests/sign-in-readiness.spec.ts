import {expect, test} from '@playwright/test';

test('admin sign-in waits out a cold server and submits once', async ({page}) => {
  let probes = 0, posts = 0;
  let allowReady!: () => void;
  const ready = new Promise<void>(resolve => { allowReady = resolve; });
  await page.route('**/api/v1/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/auth/ready')) {
      expect(req.method()).toBe('GET');
      expect(req.postData()).toBeNull();
      expect(req.headers().authorization).toBeUndefined();
      if (++probes === 1) return route.fulfill({status:503, body:'Starting'});
      await ready;
      return route.fulfill({json: {status:'ready'}});
    }
    if (path.endsWith('/auth/login')) {
      posts++;
      expect(probes).toBeGreaterThan(1);
      return route.fulfill({json: {access_token:'fixture', refresh_token:'fixture'}});
    }
    if (path.endsWith('/admin/sections')) return route.fulfill({json: []});
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button', {name:'Sign in',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Starting the attendance service');
  await expect(page.getByRole('button', {name:'Signing in…'})).toBeDisabled();
  expect(posts).toBe(0);
  allowReady();
  await expect(page.getByRole('button', {name:'Sign out'})).toBeVisible();
  expect(posts).toBe(1);
});
