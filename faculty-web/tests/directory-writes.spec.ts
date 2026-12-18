import { expect, test } from '@playwright/test';

test('admin can correct a name and add a teaching assignment with reasons', async ({page}) => {
  let studentName = 'Demo Student';
  let assigned = false;
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json:[{id:1,name:'A',semester:3,
      semester_id:2,branch:'DS',academic_year:'2026–27'}]});
    if (path.endsWith('/sections/1/subjects')) return route.fulfill({json:[{id:4,name:'Data Structures',code:'CD-303'}]});
    if (path.endsWith('/directory/students')) return route.fulfill({json:{has_more:false,rows:[
      {student_id:1,full_name:studentName,enrollment_number:'DEMO-01',section:'A',section_id:1,
        branch:'DS',semester:3,academic_year:'2026–27'},
    ]}});
    if (path.endsWith('/directory/faculty')) return route.fulfill({json:{has_more:false,rows:[
      {id:2,full_name:'Demo Faculty',employee_code:'F1',assignments:assigned ? [{
        id:9,subject:'Data Structures',subject_code:'CD-303',section:'A',branch:'DS',semester:3,academic_year:'2026–27',
      }] : []},
    ]}});
    if (path.endsWith('/students/1/name')) {
      expect(req.method()).toBe('POST');
      expect(req.postDataJSON()).toEqual({expected_name:'Demo Student',full_name:'Corrected Student',reason:'Roster correction'});
      studentName = 'Corrected Student';
      return route.fulfill({json:{id:1,full_name:studentName}});
    }
    if (path.endsWith('/faculty/2/assignments')) {
      expect(req.method()).toBe('POST');
      expect(req.postDataJSON()).toEqual({section_id:1,subject_id:4,reason:'Approved timetable'});
      assigned = true;
      return route.fulfill({json:{id:9}});
    }
    throw new Error('Unexpected request ' + path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password', {exact:true}).fill('synthetic-secret');
  await page.getByRole('button', {name:'Sign in',exact:true}).click();
  await page.getByRole('button', {name:'Directory',exact:true}).click();
  await page.getByRole('button', {name:'Correct name for Demo Student'}).click();
  await page.getByLabel('Corrected full name').fill('Corrected Student');
  await expect(page.getByRole('button', {name:'Save change'})).toBeDisabled();
  await page.getByLabel('Reason', {exact:true}).fill('Roster correction');
  await page.getByRole('button', {name:'Save change'}).click();
  await expect(page.getByRole('table', {name:'Student directory'})).toContainText('Corrected Student');
  await page.getByRole('button', {name:'Faculty',exact:true}).click();
  await page.getByRole('button', {name:'Add assignment for Demo Faculty'}).click();
  await page.getByLabel('Teaching section', {exact:true}).selectOption('1');
  await page.getByLabel('Teaching subject', {exact:true}).selectOption('4');
  await page.getByLabel('Reason', {exact:true}).fill('Approved timetable');
  await page.getByRole('button', {name:'Save change'}).click();
  await expect(page.getByRole('table', {name:'Faculty directory'})).toContainText('Data Structures (CD-303)');
});
