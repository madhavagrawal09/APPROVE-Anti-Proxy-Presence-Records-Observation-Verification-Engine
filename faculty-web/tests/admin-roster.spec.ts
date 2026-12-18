import {expect, test} from '@playwright/test';

test('admin can issue and hide a code for a previously imported student', async ({page}) => {
  const code = 'A'.repeat(43);
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json: {access_token:'fixture', refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json: []});
    if (path.endsWith('/admin/student-activations')) {
      expect(request.method()).toBe('POST');
      expect(request.headers().authorization).toBe('Bearer fixture');
      expect(request.postDataJSON()).toEqual({enrollment_number:'DEMO-1'});
      return route.fulfill({json:{user_id:5, code, expires_at:'2026-12-18T10:30:00Z'}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', {name:'Sign in'}).click();
  await page.getByRole('button', {name:'Student activation',exact:true}).click();
  await page.getByLabel('Student enrollment number').fill('DEMO-1');
  await page.getByRole('button', {name:'Generate activation code'}).click();
  await expect(page.getByLabel('One-time activation code')).toHaveValue(code);
  await page.getByRole('button', {name:'Hide code'}).click();
  await expect(page.getByLabel('One-time activation code')).toHaveCount(0);
});

test('device approval requires explicit confirmation of the shown fingerprint', async ({page}) => {
  const fingerprint = 'a'.repeat(64);
  const item = {id: 5, enrollment_number:'DEMO-1', full_name:'Demo Student', fingerprint, created_at:'2026-12-17T10:30:00Z'};
  let approved = false;
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json: {access_token:'fixture', refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json: []});
    if (path.endsWith('/admin/device-enrollments')) return route.fulfill({json: approved ? [] : [item]});
    if (path.endsWith('/admin/device-enrollments/5/decision')) {
      expect(request.postDataJSON()).toEqual({decision:'approve', fingerprint});
      approved = true;
      return route.fulfill({json:{status:'BOUND'}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password').fill('synthetic-password');
  await page.getByRole('button', {name:'Sign in'}).click();
  await page.getByRole('button', {name:'Device approvals',exact:true}).click();
  await page.getByRole('button', {name:'Refresh device requests'}).click();
  await expect(page.getByText(fingerprint, {exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Review for approval'}).click();
  expect(approved).toBe(false);
  await page.getByRole('button', {name:'Confirm device approval'}).click();
  await expect(page.getByText('No pending device requests.')).toBeVisible();
  expect(approved).toBe(true);
});

test('changing sections discards a preview and a lost confirmation is reconciled without resubmitting', async ({page}) => {
  let previews = 0;
  let confirmations = 0;
  const sections = ['A', 'B'].map((name, index) => ({
    id: index + 1, name, branch: 'DEMO', semester: 1, academic_year: 'Demo year',
  }));
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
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
