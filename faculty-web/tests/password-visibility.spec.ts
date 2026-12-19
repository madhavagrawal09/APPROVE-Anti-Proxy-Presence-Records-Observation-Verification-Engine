import { expect, test } from '@playwright/test';

for (const path of ['/', '/admin']) {
  test(`password visibility on ${path} is opt-in and does not submit the form`, async ({page}) => {
    let calls = 0;
    await page.route('**/api/v1/**', async route => { calls++; await route.abort(); });
    await page.goto(path);
    await page.getByLabel('Username').fill('fixture');
    const password = page.getByLabel('Password', { exact: true });
    await password.fill('synthetic-password');
    await expect(password).toHaveAttribute('type', 'password');
    const show = page.getByRole('button', {name:'Show password', exact:true});
    await show.focus();
    await page.keyboard.press('Enter');
    await expect(password).toHaveAttribute('type', 'text');
    await expect(password).toHaveValue('synthetic-password');
    await page.getByRole('button', {name:'Hide password', exact:true}).click();
    await expect(password).toHaveAttribute('type', 'password');
    await expect(password).toHaveValue('synthetic-password');
    expect(calls).toBe(0);
  });
}

test('faculty activation password fields reveal independently', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Activate faculty account'}).click();
  const password = page.getByLabel('New password', { exact: true });
  const confirm = page.getByLabel('Confirm new password', { exact: true });
  await expect(password).toHaveAttribute('type', 'password');
  await expect(confirm).toHaveAttribute('type', 'password');
  await page.getByRole('button', {name:'Show confirm new password', exact:true}).click();
  await expect(password).toHaveAttribute('type', 'password');
  await expect(confirm).toHaveAttribute('type', 'text');
  await page.getByRole('button', {name:'Back to sign in'}).click();
  await expect(page.getByRole('heading', {name:'Faculty sign-in'})).toBeVisible();
  await page.getByRole('button', {name:'Activate faculty account'}).click();
  await expect(confirm).toHaveAttribute('type', 'password');
});
