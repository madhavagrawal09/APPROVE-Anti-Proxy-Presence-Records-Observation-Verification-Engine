import {expect, test} from '@playwright/test';

test('admin can reissue a code from the student directory without a standalone tab', async ({page}) => {
  const code = 'A'.repeat(43);
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json: {access_token:'fixture', refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json: []});
    if (path.endsWith('/admin/directory/students')) return route.fulfill({json:{rows:[],has_more:false}});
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
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button', {name:'Sign in'}).click();
  await expect(page.getByRole('button', {name:'Student activation',exact:true})).toHaveCount(0);
  await page.getByRole('button', {name:'Directory',exact:true}).click();
  await page.getByRole('button', {name:'Reissue a student code',exact:true}).click();
  await page.getByLabel('Student enrollment number').fill('DEMO-1');
  await page.getByRole('button', {name:'Generate activation code'}).click();
  await expect(page.getByLabel('One-time activation code')).toHaveValue(code);
  await page.getByRole('button', {name:'Close code reissue'}).click();
  await expect(page.getByLabel('One-time activation code')).toHaveCount(0);
  await page.getByRole('button', {name:'Reissue a student code',exact:true}).click();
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
      expect(request.postDataJSON()).toEqual({decision:'approve', fingerprint, reason:'Compared on phone'});
      approved = true;
      return route.fulfill({json:{status:'BOUND'}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button', {name:'Sign in'}).click();
  await page.getByRole('button', {name:'Device approvals',exact:true}).click();
  await page.getByRole('button', {name:'Refresh device requests'}).click();
  await expect(page.getByText(fingerprint, {exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Review for approval'}).click();
  expect(approved).toBe(false);
  await expect(page.getByRole('button', {name:'Confirm device approval'})).toBeDisabled();
  await page.getByLabel('Device decision reason').fill('Compared on phone');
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
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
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

test('admin confirms scoped revocation with a reason and views corrections in Audit history', async ({page}) => {
  let revocations=0;
  await page.route('**/api/v1/**', async route => {
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json:[]});
    if (path.endsWith('/admin/student-device-binding')) {
      expect(url.searchParams.get('enrollment_number')).toBe('DEMO-1');
      return route.fulfill({json:{student_id:7,enrollment_number:'DEMO-1',full_name:'Demo student',
        device_id:2,fingerprint:'a'.repeat(64)}});
    }
    if (path.endsWith('/admin/students/7/devices/revoke-for-replacement')) {
      expect(request.postDataJSON()).toEqual({device_id:2, reason:'Student verified'});
      revocations++;
      return route.fulfill({json:{id:2, revoked:true}});
    }
    if (path.endsWith('/admin/audit-history')) {
      if (!url.searchParams.has('action')) return route.fulfill({json:{before_id:null,items:[]}});
      expect(url.searchParams.get('action')).toBe('attendance.review');
      return route.fulfill({json:{before_id:null,items:[{
        id:5,label:'Attendance correction',actor:'Demo faculty',actor_user_id:3,
        entity_type:'attendance_event',entity_id:'12',created_at:'2030-01-01T00:00:00Z',
        changes:{session_id:9,student_id:7,previous:'ABSENT',status:'PRESENT'},reason:'Verified from roster',
      }]}});
    }
    throw new Error('Unexpected request '+path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('synthetic-admin');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-password');
  await page.getByRole('button',{name:'Sign in'}).click();
  await page.getByRole('button',{name:'Device approvals',exact:true}).click();
  await page.getByLabel('Enrollment number for device replacement').fill('DEMO-1');
  await page.getByRole('button',{name:'Find current binding'}).click();
  await page.getByRole('button',{name:'Review revocation'}).click();
  await expect(page.getByRole('button',{name:'Confirm revocation'})).toBeDisabled();
  expect(revocations).toBe(0);
  await page.getByLabel('Reason for revocation').fill('Student verified');
  await page.getByRole('button',{name:'Confirm revocation'}).click();
  await expect(page.getByText(/Old binding revoked/)).toBeVisible();
  expect(revocations).toBe(1);
  await expect(page.getByRole('button',{name:'Correction history',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Audit history',exact:true}).click();
  await page.getByRole('combobox',{name:'Event type'}).selectOption({label:'Attendance corrections'});
  await expect(page.getByText('Previous decision: Absent')).toBeVisible();
  await expect(page.getByText('New decision: Present')).toBeVisible();
  await expect(page.getByText('Class: 9')).toBeVisible();
  await expect(page.getByText('Student record: 7')).toBeVisible();
  await expect(page.getByText('Demo faculty')).toBeVisible();
  await expect(page.getByText('Reason: Verified from roster')).toBeVisible();
});
