import {expect, test} from '@playwright/test';

test('changing sections discards a preview and a lost confirmation is reconciled without resubmitting', async ({page}) => {
  let previews = 0;
  let confirmations = 0;
  const sections = ['A', 'B'].map((name, index) => ({
    id: index + 1, name, branch: 'DEMO', semester: 1, academic_year: 'Demo year',
  }));
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/auth/login')) return route.fulfill({json: {access_token: 'fixture', refresh_token: 'fixture'}});
    if (url.pathname.endsWith('/admin/sections')) return route.fulfill({json: sections});
    if (url.pathname.endsWith('/preview')) {
      previews++;
      expect(url.searchParams.get('section_id')).toBe(String(previews));
      return route.fulfill({json: {import_id: previews}});
    }
    if (url.pathname.endsWith('/2/confirm')) {
      confirmations++;
      return route.abort('failed');
    }
    if (url.pathname.endsWith('/roster-imports/' + previews)) {
      return route.fulfill({json: {import_id: previews, status: confirmations ? 'confirmed' : 'preview',
        rows: [{row: 2, enrollment_number: 'DEMO-1', full_name: 'Demo Student', email: null, errors: []}]}});
    }
    throw new Error('Unexpected request ' + url.pathname);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', {name: 'Sign in'}).click();
  await page.getByLabel('Destination section').selectOption('1');
  await page.getByLabel('Excel workbook').setInputFiles({name: 'demo.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('fixture')});
  const preview = page.getByRole('button', {name: 'Preview workbook'});
  const confirm = page.getByRole('button', {name: 'Confirm import'});
  await preview.click();
  await expect(confirm).toBeEnabled();
  await page.getByLabel('Destination section').selectOption('2');
  await expect(confirm).toHaveCount(0);
  await preview.click();
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  await page.getByRole('button', {name:'Check import status'}).click();
  await expect(page.getByRole('heading', {name:'Import confirmed'})).toBeVisible();
  expect(confirmations).toBe(1);
});
