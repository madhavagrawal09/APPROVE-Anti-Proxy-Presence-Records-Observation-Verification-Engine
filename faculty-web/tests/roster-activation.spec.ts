import { expect, test } from '@playwright/test';

for (const scenario of ['xlsx', 'csv', 'lost'] as const) {
  const format = scenario === 'lost' ? 'xlsx' : scenario;
  const description = scenario === 'lost' ? 'admin reconciles a lost activation file without confirming twice'
    : `admin imports and downloads an activation ${format} file in one action`;
  test(description, async ({page}) => {
    let confirmed = 0;
    const contentType = format === 'xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv';
    const fixture = 'synthetic download body';
    await page.route('**/api/v1/**', async route => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
      if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
      if (path.endsWith('/admin/sections')) return route.fulfill({json:[{
        id:1, name:'A', branch:'DEMO', semester:1, academic_year:'Demo year',
      }]});
      if (path.endsWith('/preview')) return route.fulfill({json:{import_id:17}});
      if (path.endsWith('/roster-imports/17')) return route.fulfill({json:{import_id:17, status:confirmed ? 'confirmed' : 'preview',
        rows:[{row:2, enrollment_number:'00012', full_name:'Demo Student', email:null, errors:[]}]}});
      if (path.endsWith('/17/confirm')) {
        confirmed++;
        expect(req.method()).toBe('POST');
        expect(url.searchParams.get('activation_format')).toBe(format);
        expect(req.headers().authorization).toBe('Bearer fixture');
        if (scenario === 'lost') return route.abort('failed');
        return route.fulfill({contentType, body:fixture});
      }
      throw new Error('Unexpected request ' + path);
    });
    await page.goto('/admin');
    await page.getByLabel('Username').fill('test-admin');
    await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
    await page.getByRole('button', {name:'Sign in'}).click();
    await page.getByLabel('Destination section').selectOption('1');
    await page.getByLabel('Excel workbook').setInputFiles({name:'demo.xlsx',
      mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer:Buffer.from('fixture')});
    await page.getByRole('button', {name:'Preview workbook'}).click();
    await page.getByLabel('Activation-code file format').selectOption(format);
    const confirm = page.getByRole('button', {name:'Import and download activation codes', exact:true});
    if (scenario === 'lost') {
      await confirm.click();
      await page.getByRole('button', {name:'Check import status'}).click();
      await expect(page.getByText('The import succeeded, but this page did not receive the code file.', {exact:false})).toBeVisible();
      await expect(confirm).toHaveCount(0);
    } else {
      const [download] = await Promise.all([page.waitForEvent('download'), confirm.click()]);
      expect(download.suggestedFilename()).toBe(`roster-17-activation-codes.${format}`);
      expect(await download.failure()).toBeNull();
      await expect(page.getByText('Activation-code download started.', {exact:false})).toBeVisible();
    }
    await expect(page.getByRole('heading', {name:'Import confirmed'})).toBeVisible();
    expect(confirmed).toBe(1);
  });
}
