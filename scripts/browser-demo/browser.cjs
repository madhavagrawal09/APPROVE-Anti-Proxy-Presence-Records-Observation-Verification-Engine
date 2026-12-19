const { createRequire } = require('node:module');
const path = require('node:path');
const facultyRequire = createRequire(path.resolve(__dirname, '../../faculty-web/package.json'));
const { chromium, expect } = facultyRequire('@playwright/test');

async function signIn(page, url, username) {
  await page.bringToFront();
  await page.goto(url);
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill(process.env.DEMO_PASSWORD);
  await page.getByRole('button', { name: /^Sign in/ }).click();
}

// The student app receives camera pixels. Its production decoder, scan handler
// and check-in HTTP request run unmodified in the browser.
function installCamera() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 480;
  const ctx = canvas.getContext('2d');
  let frame;
  const draw = () => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 480, 480);
    if (frame) ctx.drawImage(frame, 32, 32, 416, 416);
  };
  draw();
  setInterval(draw, 100);
  window.setClassroomFrame = async png => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    frame = image;
    draw();
  };
  navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(10);
}

async function run() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    headless: process.env.HEADED !== '1',
    args: ['--use-fake-device-for-media-stream', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
  });
  try {
    const faculty = await browser.newPage();
    const student = await browser.newPage({ permissions: ['camera'] });
    // Keep demo credentials and QR evidence on the three rehearsal origins.
    const origins = ['http://127.0.0.1:5173', 'http://127.0.0.1:8081', 'http://127.0.0.1:8765'];
    for (const page of [faculty, student]) {
      page.setDefaultTimeout(20000);
      await page.route(/^https?:/, route => origins.includes(new URL(route.request().url()).origin)
        ? route.continue() : route.abort());
    }
    await student.addInitScript(installCamera);
    await signIn(student, 'http://127.0.0.1:8081', 'DEMO-01');
    await expect(student.getByText('Class check-in', {exact: true})).toBeVisible();
    const privacy = student.getByRole('button', {name:'Demo privacy notice',exact:true});
    await privacy.click();
    await expect(student.getByText(/no automatic deletion schedule/)).toBeVisible();
    await privacy.click();
    await signIn(faculty, 'http://127.0.0.1:5173', 'demo-faculty');
    await faculty.getByLabel('Class topic').fill('Browser optics demo');
    await faculty.getByRole('button', {name: 'Start class', exact: true}).click();
    const display = faculty.locator('.qr svg');
    // A code can rotate during capture or decoder startup. Rescan the display
    // through the normal student control if the server reports expiry.
    const receipt = student.getByText('Pending review', {exact: true});
    for (let scan = 0; scan < 3; scan++) {
      await faculty.bringToFront();
      const pixels = await display.screenshot({timeout: 15000});
      await student.bringToFront();
      await student.evaluate(png => window.setClassroomFrame(png), pixels.toString('base64'));
      const button = scan === 0 ? /^Open scanner/ : /^Rescan classroom QR/;
      await student.getByRole('button', {name: button}).click();
      const expired = student.getByText('Scan a fresh code', {exact: true});
      await expect(receipt.or(expired)).toBeVisible({timeout: 25000});
      if (await receipt.isVisible()) break;
    }
    await expect(receipt).toBeVisible();
    console.log('PASS: the student scanner read the faculty display and showed Pending review.');
    await faculty.bringToFront();
    await expect(faculty.getByLabel('Private class check-in progress')).toContainText(
      '1/3 attempted check-in · 0 marked Present', {timeout:20000});
    await expect(faculty.getByText('1 check-in needs review.', {exact:true})).toBeVisible({timeout:20000});
    require('node:child_process').execFileSync(path.resolve('backend/.venv/bin/python'),
      [path.join(__dirname, 'fixtures.py'), 'verified-check-in'], {stdio: 'inherit'});
    await faculty.getByRole('button', {name: 'Close class', exact: true}).click();
    await faculty.getByRole('button', {name: 'Confirm close'}).click();
    await faculty.getByRole('button', {name: 'Review attendance'}).click();
    const attempted = faculty.getByRole('article').filter({hasText:'DEMO-01'});
    const noShow = faculty.getByRole('article').filter({hasText:'DEMO-02'});
    await expect(attempted).toContainText('Pending review');
    await expect(attempted).toContainText('Verified evidence: QR');
    const verified = faculty.getByRole('article').filter({hasText:'DEMO-03'});
    await expect(verified).toContainText('Present');
    await expect(verified).toContainText('Verified evidence: QR, BLE, device');
    await expect(noShow).toContainText('Absent');
    await expect(noShow).toContainText('No-show · no check-in attempt recorded');
    await noShow.getByRole('button', {name:'Change attendance'}).click();
    await noShow.getByLabel('Attendance decision').selectOption('PRESENT');
    await noShow.getByLabel('Reason').fill('Instructor observed the synthetic lab exercise.');
    await noShow.getByRole('button', {name:'Save decision'}).click();
    await expect(noShow).toContainText('Present');
    await expect(noShow).toContainText('Instructor observed the synthetic lab exercise.');
    console.log('PASS: faculty closed the class and corrected the synthetic no-show to Present.');
    const admin = await browser.newPage();
    await admin.route(/^https?:/, route => origins.includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    await signIn(admin, 'http://127.0.0.1:5173/admin', process.env.BOOTSTRAP_ADMIN_EMAIL);
    await expect(admin.getByRole('button', {name:'Correction history',exact:true})).toHaveCount(0);
    await admin.getByRole('button', {name:'Audit history',exact:true}).click();
    await admin.getByRole('combobox', {name:'Event type'}).selectOption({label:'Attendance corrections'});
    await expect(admin.getByText('Reason: Instructor observed the synthetic lab exercise.', {exact:true})).toBeVisible();
    await admin.close();
    await faculty.bringToFront();
    console.log('PASS: admin Audit History showed the correction reason.');
    await faculty.getByRole('button', {name: /Class sessions/}).click();
    await faculty.getByRole('button', {name: 'Attendance history and reports'}).click();
    await expect(faculty.getByText('2 students above 75%')).toBeVisible();
    await faculty.getByLabel('Through date (UTC)').fill('2000-01-01');
    await expect(faculty.getByText('No closed sessions match these dates.')).toBeVisible();
    await faculty.getByLabel('Through date (UTC)').fill('');
    const downloaded = faculty.waitForEvent('download');
    await faculty.getByRole('button', {name: 'Download CSV'}).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toMatch(/^attendance-\d+\.csv$/);
    const csv = await require('node:fs/promises').readFile(await file.path(), 'utf8');
    expect(csv).toMatch(/"DEMO-01",[^\n]*"PENDING_REVIEW"/);
    expect(csv).toMatch(/"DEMO-02",[^\n]*"PRESENT"/);
    expect(csv).toMatch(/"DEMO-03",[^\n]*"PRESENT"/);
    expect(csv).not.toContain('Instructor observed');
    await student.bringToFront();
    await student.getByRole('button', {name: /^Done/}).click();
    await student.getByRole('button', {name: /^My attendance report/}).click();
    await expect(student.getByText('No decided sessions', {exact:true}).first()).toBeVisible();
    await expect(student.getByText('0 present · 0 absent · 1 pending').first()).toBeVisible();
    await student.getByRole('button', {name: 'Sign out'}).click();
    await signIn(student, 'http://127.0.0.1:8081', 'DEMO-02');
    await student.getByRole('button', {name: /^My attendance report/}).click();
    await expect(student.getByLabel('100% attendance', {exact:true}).first()).toBeVisible();
    console.log('PASS: faculty filtered history and downloaded one roster; each student saw their own corrected or pending semester report.');
    await require('./admin-roster.cjs').verifyAdminRoster(faculty, signIn, expect);
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
