import { expect, test } from '@playwright/test';

test('admin can filter student records and view faculty teaching assignments', async ({page}) => {
  let lastStudents: URLSearchParams | undefined;
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe(url.pathname.endsWith('/login') ? 'POST' : 'GET');
    if (url.pathname.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (url.pathname.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (url.pathname.endsWith('/admin/sections')) return route.fulfill({json:[{id:1,name:'A',semester:3,
      semester_id:2,branch:'DS',academic_year:'2026–27'}]});
    if (url.pathname.endsWith('/directory/students')) {
      expect(route.request().headers().authorization).toBe('Bearer fixture');
      lastStudents = url.searchParams;
      return route.fulfill({json:{has_more:false,rows:[{student_id:1,full_name:'Demo Student',
        enrollment_number:'DEMO-01',semester:3,branch:'DS',academic_year:'2026–27',section:'A',section_id:1}]}});
    }
    if (url.pathname.endsWith('/directory/faculty')) return route.fulfill({json:{has_more:false,rows:[{
      id:2,full_name:'Demo Faculty',employee_code:'FAC-01',assignments:[{
        id:4,subject:'Data Structures',subject_code:'CD-303',section:'A',branch:'DS',semester:3,academic_year:'2026–27',
      }],
    }]}});
    throw new Error('Unexpected request ' + url.pathname);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-secret');
  await page.getByRole('button', {name:'Sign in',exact:true}).click();
  await page.getByRole('button', {name:'Directory',exact:true}).click();
  await expect(page.getByRole('table', {name:'Student directory'})).toContainText('DEMO-01');
  await page.getByLabel('Academic year').selectOption('2026–27');
  await page.getByLabel('Semester').selectOption('3');
  await page.getByLabel('Branch', {exact:true}).selectOption('DS');
  await page.getByLabel('Section', {exact:true}).selectOption('1');
  await page.getByRole('searchbox', {name:'Search students'}).fill('DEMO-01');
  await page.getByRole('button', {name:'Search students'}).click();
  await expect.poll(() => lastStudents?.get('q')).toBe('DEMO-01');
  expect(Object.fromEntries(lastStudents!)).toMatchObject({
    year:'2026–27',semester:'3',branch:'DS',section_id:'1',offset:'0',
  });
  await page.getByRole('button', {name:'Faculty',exact:true}).click();
  await expect(page.getByRole('table', {name:'Faculty directory'})).toContainText('Data Structures (CD-303)');
});
