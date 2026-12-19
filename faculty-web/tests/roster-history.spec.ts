import { expect, test } from '@playwright/test';

test('admin confirms a transfer and de-enrollment, then views audit history', async ({page}) => {
  let source:number | null = 1;
  await page.route('**/api/v1/**', async route => {
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    if (path.endsWith('/auth/ready')) return route.fulfill({json:{status:'ready'}});
    if (path.endsWith('/auth/login')) return route.fulfill({json:{access_token:'fixture',refresh_token:'fixture'}});
    if (path.endsWith('/admin/sections')) return route.fulfill({json:[
      {id:1,name:'A',semester:3,semester_id:2,branch:'DS',academic_year:'Demo year'},
      {id:2,name:'B',semester:3,semester_id:2,branch:'CS',academic_year:'Demo year'},
    ]});
    if (path.endsWith('/directory/students')) return route.fulfill({json:{has_more:false,rows:[{
      student_id:1,full_name:'Demo Student',enrollment_number:'DEMO-01',section_id:source,
      section:source===1?'A':source===2?'B':null,branch:source===1?'DS':source===2?'CS':null,
      semester:source?3:null,academic_year:source?'Demo year':null,
    }]}});
    if (path.endsWith('/students/1/enrollment')) {
      const data=req.postDataJSON();
      expect(data).toEqual({from_section_id:source,to_section_id:source===1?2:null,reason:'Demo correction'});
      source=data.to_section_id;
      return route.fulfill({json:{student_id:1,section_id:source}});
    }
    if (path.endsWith('/admin/audit-history')) {
      expect(req.method()).toBe('GET');
      expect(req.headers().authorization).toBe('Bearer fixture');
      return route.fulfill({json:{before_id:null,items:[{id:5,label:'Student de-enrolled',actor:'demo-admin',
        entity_type:'student',entity_id:'1',created_at:'2026-12-18T17:00:00Z',reason:'Demo correction',
        changes:{from_section:'CS · B'}}]}});
    }
    throw new Error('Unexpected API call '+path);
  });
  await page.goto('/admin');
  await page.getByLabel('Username').fill('fixture');
  await page.getByLabel('Password',{exact:true}).fill('synthetic-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Directory',exact:true}).click();
  await page.getByRole('button',{name:'Transfer Demo Student'}).click();
  await page.getByLabel('Destination branch and section').selectOption('2');
  await page.getByLabel('Reason',{exact:true}).fill('Demo correction');
  await expect(page.getByRole('button',{name:'Save transfer'})).toBeDisabled();
  await page.getByRole('checkbox',{name:'Confirm this transfer'}).check();
  await page.getByRole('button',{name:'Save transfer'}).click();
  await expect(page.getByRole('table',{name:'Student directory'})).toContainText('CS');
  await page.getByRole('button',{name:'De-enroll Demo Student'}).click();
  await page.getByLabel('Reason',{exact:true}).fill('Demo correction');
  await page.getByRole('checkbox',{name:'Confirm this de-enrollment'}).check();
  await page.getByRole('button',{name:'Save de-enrollment'}).click();
  await expect(page.getByRole('table',{name:'Student directory'})).toContainText('Not assigned');
  await page.getByRole('button',{name:'Audit history',exact:true}).click();
  await expect(page.getByRole('table',{name:'Audit events'})).toContainText('Demo correction');
});
