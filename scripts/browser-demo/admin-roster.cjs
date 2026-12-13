const path = require('node:path');
const {execFileSync} = require('node:child_process');

function fixture(...args) {
  execFileSync(path.resolve(__dirname, '../../backend/.venv/bin/python'),
    [path.join(__dirname, 'admin-roster-fixture.py'), ...args.map(String)], {stdio: 'inherit'});
}

exports.verifyAdminRoster = async function(page, signIn, expect) {
  const url = 'http://127.0.0.1:5173/admin';
  fixture('workbooks');
  await page.getByRole('button', {name: 'Sign out'}).click();
  await signIn(page, url, 'demo-faculty');
  await expect(page.getByRole('alert')).toHaveText('Administrator role required');
  await signIn(page, url, process.env.BOOTSTRAP_ADMIN_EMAIL);
  await page.getByLabel('Destination section').selectOption({label: 'DEMO · Section A · Semester 1 · Demo year'});
  const confirm = page.getByRole('button', {name: 'Confirm import'});
  let confirmations = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && /\/roster-imports\/\d+\/confirm$/.test(req.url())) confirmations++;
  });
  async function preview(name) {
    await page.getByLabel('Excel workbook').setInputFiles(path.join(process.env.TMPDIR, name + '.xlsx'));
    const response = page.waitForResponse(r => r.url().includes('/roster-imports/preview?'));
    await page.getByRole('button', {name: 'Preview workbook'}).click();
    const batch = await (await response).json();
    await expect(page.getByText('Preview #' + batch.import_id, {exact:true})).toBeVisible();
    fixture('preview', batch.import_id);
    return batch.import_id;
  }
  await preview('invalid');
  await expect(page.getByRole('row').filter({hasText:'PORTAL-02'})).toContainText('Full name is required');
  await expect(confirm).toBeDisabled();
  const batch = await preview('valid');
  await expect(confirm).toBeEnabled();
  expect(confirmations).toBe(0);
  await confirm.click();
  await expect(page.getByRole('heading', {name:'Import confirmed'})).toBeVisible();
  await expect(page.getByRole('status')).toContainText('2 student accounts created and enrolled');
  await expect(confirm).toHaveCount(0);
  expect(confirmations).toBe(1);
  fixture('confirmed', batch);
  console.log('PASS: admin-only section lookup, invalid row blocked, zero accounts at preview and exactly two pending students enrolled on explicit confirmation.');
};
