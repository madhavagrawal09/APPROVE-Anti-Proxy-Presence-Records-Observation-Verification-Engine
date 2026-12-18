import { expect, test } from '@playwright/test';

test('admin provisions faculty and faculty activates without device binding', async ({ page }) => {
  const code = 'b'.repeat(43);
  const faculty = { user_id:8, username:'fixture-teacher', full_name:'Fixture Teacher', employee_code:'FAC-08' };
  const password = 'fixture-long-password';
  let active = false;
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
    if (path.endsWith('/auth/login')) {
      const data = request.postDataJSON();
      if (data.username === faculty.username) { expect(active).toBeTruthy(); expect(data.password).toBe(password); }
      const token = data.username === faculty.username ? 'faculty' : 'admin';
      return route.fulfill({json:{access_token:token, refresh_token:token}});
    }
    if (path.endsWith('/auth/activate')) {
      expect(request.headers().authorization).toBeUndefined();
      expect(request.postDataJSON()).toEqual({code, new_password:password});
      active = true;
      return route.fulfill({json:{message:'Account activated; sign in'}});
    }
    if (path.endsWith('/faculty/review-notifications')) {
      expect(request.headers().authorization).toBe('Bearer faculty');
      return route.fulfill({json:[]});
    }
    if (path.endsWith('/faculty/workspace')) {
      expect(request.headers().authorization).toBe('Bearer faculty');
      return route.fulfill({json:{assignments:[{id:7, code:'DS', subject:'Data Structures', section:'A', semester:3}],
        rooms:[], sessions:[], recent_closed:[]}});
    }
    expect(request.headers().authorization).toBe('Bearer admin');
    if (path.endsWith('/admin/sections')) return route.fulfill({json:[{id:3,name:'A',branch:'CSE',semester:3,academic_year:'Demo year'}]});
    if (path.endsWith('/admin/faculty') && request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({
        username:faculty.username, full_name:faculty.full_name, employee_code:faculty.employee_code,
      });
      return route.fulfill({json:{user_id:faculty.user_id, username:faculty.username, pending_activation:true}});
    }
    if (path.endsWith('/admin/sections/3/subjects')) return route.fulfill({json:[{id:4,code:'DS',name:'Data Structures'}]});
    if (path.endsWith('/admin/teaching-assignments')) {
      expect(request.postDataJSON()).toEqual({faculty_user_id:8, section_id:3, subject_id:4});
      return route.fulfill({json:{id:7}});
    }
    if (path.endsWith('/admin/users/8/activation')) {
      expect(request.method()).toBe('POST');
      return route.fulfill({json:{code, expires_at:'2026-12-18T07:00:00Z'}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username', {exact:true}).fill('fixture-admin');
  await page.getByLabel('Password', {exact:true}).fill(password);
  await page.getByRole('button', {name:'Sign in', exact:true}).click();
  await page.getByRole('button', {name:'Faculty accounts',exact:true}).click();
  await page.getByRole('button', {name:'Set up faculty'}).click();
  await page.getByLabel('Faculty username').fill(faculty.username);
  await page.getByLabel('Faculty full name').fill(faculty.full_name);
  await page.getByLabel('Employee code').fill(faculty.employee_code);
  await page.getByRole('button', {name:'Create faculty account'}).click();
  await expect(page.getByText('First sign-in pending', {exact:false})).toBeVisible();
  await page.getByLabel('Teaching section').selectOption('3');
  await page.getByLabel('Teaching subject').selectOption('4');
  await page.getByRole('button', {name:'Assign subject and section'}).click();
  await expect(page.getByText('Teaching assignment saved.')).toBeVisible();
  await page.getByRole('button', {name:'Generate faculty activation code'}).click();
  await expect(page.getByLabel('Faculty one-time activation code')).toHaveValue(code);
  await page.getByRole('button', {name:'Hide faculty code'}).click();
  await expect(page.getByLabel('Faculty one-time activation code')).toHaveCount(0);

  await page.goto('/');
  await page.getByRole('button', {name:'Activate faculty account'}).click();
  await page.getByLabel('Activation code').fill(code);
  await page.getByLabel('New password', {exact:true}).fill(password);
  await page.getByLabel('Confirm new password', {exact:true}).fill('different-password');
  await page.getByRole('button', {name:'Set faculty password'}).click();
  await expect(page.getByRole('alert')).toHaveText('Passwords do not match.');
  await page.getByLabel('Confirm new password', {exact:true}).fill(password);
  await page.getByRole('button', {name:'Set faculty password'}).click();
  await expect(page.getByRole('status')).toContainText('Account activated.');
  await page.getByLabel('Username', {exact:true}).fill(faculty.username);
  await page.getByLabel('Password', {exact:true}).fill(password);
  await page.getByRole('button', {name:'Sign in', exact:true}).click();
  await expect(page.getByLabel('Teaching assignment').locator('option')).toHaveText(/Data Structures/);
});
