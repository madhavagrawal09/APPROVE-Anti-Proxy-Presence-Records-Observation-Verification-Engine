import {expect, test} from '@playwright/test';

for (const role of ['faculty', 'admin'] as const) {
  test(`${role} downloads a full semester in CSV and Excel`, async ({page}) => {
    const first = {semester_id:11, semester:3, academic_year:'2026–27', branch:'CD'};
    const later = {semester_id:12, semester:4, academic_year:'2026–27', branch:'CD'};
    const sections = [{...first,id:21,name:'A'}, {...first,id:22,name:'B'}, {...later,id:23,name:'C'}];
    const assignments = sections.map((s,i) => ({
      ...s,id:i+1,section:s.name,section_id:s.id,subject:'Demo subject',code:'DEMO',
    }));
    await page.route('**/api/v1/**', async route => {
      const req = route.request(), url = new URL(req.url()), path = url.pathname;
      if (path.endsWith('/auth/ready')) return route.fulfill({json: {status:'ready'}});
      if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:role,refresh_token:'fixture'}});
      expect(req.headers().authorization).toBe(`Bearer ${role}`);
      if (path.endsWith('/admin/sections')) return route.fulfill({json:sections});
      if (path.endsWith('/faculty/workspace')) return route.fulfill({json:{assignments,rooms:[],sessions:[],recent_closed:[]}});
      if (path.endsWith('/attendance-summary')) return route.fulfill({json:{students:0,above_60:0,above_75:0,no_decisions:0,pending_sessions:0}});
      if (path.endsWith('/history')) return route.fulfill({json:{sessions:[],next_before_id:null}});
      if (path.endsWith(`/${role}/semesters/11/attendance.csv`)) {
        expect(url.search).toBe('');
        return route.fulfill({contentType:'text/csv; charset=utf-8',body:'fixture,report'});
      }
      if (path.endsWith(`/${role}/semesters/12/attendance.xlsx`)) {
        expect(url.searchParams.get('section_id')).toBe('23');
        return route.fulfill({contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          body:Buffer.from('workbook format fixture')});
      }
      if (url.pathname.endsWith('/faculty/review-notifications')) return route.fulfill({json: []});
      throw new Error('Unexpected report path ' + url.pathname);
    });
    await page.goto(role === 'admin' ? '/admin' : '/');
    await page.getByLabel('Username',{exact:true}).fill('fixture');
    await page.getByLabel('Password',{exact:true}).fill('fixture-password');
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    if (role === 'faculty') await page.getByRole('button',{name:'Attendance history and reports'}).click();
    else await page.getByRole('button', {name:'Semester reports', exact:true}).click();
    await page.getByLabel('Export semester',{exact:true}).selectOption('11');
    const csv = page.waitForEvent('download');
    await page.getByRole('button',{name:'Download semester CSV'}).click();
    expect((await csv).suggestedFilename()).toBe('semester-11-attendance.csv');
    await page.getByLabel('Export semester',{exact:true}).selectOption('12');
    await page.getByLabel('Export section',{exact:true}).selectOption('23');
    const xlsx = page.waitForEvent('download');
    await page.getByRole('button',{name:'Download semester Excel'}).click();
    expect((await xlsx).suggestedFilename()).toBe('semester-12-section-23-attendance.xlsx');
  });
}
