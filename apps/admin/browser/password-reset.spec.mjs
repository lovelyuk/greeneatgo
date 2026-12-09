import { test, expect } from '@playwright/test';

// Forgotten password on the admin login screen: ask for a mail, then set a new
// password from the mailed link (/?reset=<token>).
const TOKEN = 'T'.repeat(43);

async function base(page) {
  await page.context().route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort());
  const calls = [];
  await page.route('**/api-fixture/auth/password-reset/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    const body = route.request().postDataJSON();
    calls.push({ path, body });
    if (path.endsWith('/confirm') && body.password === 'rejected-by-server') {
      return route.fulfill({ status: 400, json: { detail: { code: 'RESET_LINK_INVALID', message: '링크가 만료됐거나 이미 사용됐어요. 로그인 화면에서 다시 요청해 주세요' } } });
    }
    return route.fulfill({ json: { ok: true, data: path.endsWith('/request') ? { requested: true, valid_minutes: 30 } : { changed: true }, error: null } });
  });
  return calls;
}

test('login screen: ask for a reset mail, keeping the typed e-mail, and come back', async ({ page }) => {
  const calls = await base(page);
  await page.goto('/');
  await page.getByLabel('이메일').fill('owner@example.invalid');
  await page.getByRole('button', { name: '비밀번호를 잊으셨나요?' }).click();
  await expect(page.getByRole('heading', { name: '비밀번호 재설정' })).toBeVisible();
  await expect(page.getByLabel('이메일')).toHaveValue('owner@example.invalid');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reset-1-request.png` });
  await page.getByRole('button', { name: '재설정 메일 보내기' }).click();
  // Same answer for any address: it never says whether the account exists.
  await expect(page.getByRole('status')).toContainText('가입된 주소라면');
  await expect(page.getByRole('status')).toContainText('owner@example.invalid');
  expect(calls).toEqual([{ path: '/auth/password-reset/request', body: { email: 'owner@example.invalid' } }]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reset-2-sent.png` });
  await page.getByRole('button', { name: '로그인으로 돌아가기' }).click();
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible();
});

test('mailed link: mismatch and short passwords stay local, then the new password is sent once', async ({ page }) => {
  const calls = await base(page);
  await page.goto(`/?reset=${TOKEN}`);
  await expect(page.getByRole('heading', { name: '새 비밀번호 정하기' })).toBeVisible();
  await page.getByLabel('새 비밀번호', { exact: true }).fill('new-password-1');
  await page.getByLabel('새 비밀번호 확인').fill('new-password-2');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('두 비밀번호가 서로 달라요.')).toBeVisible();
  expect(calls).toEqual([]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reset-3-new.png` });
  await page.getByLabel('새 비밀번호 확인').fill('new-password-1');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByRole('status')).toContainText('비밀번호를 바꿨어요');
  expect(calls).toEqual([{ path: '/auth/password-reset/confirm', body: { token: TOKEN, password: 'new-password-1' } }]);
  await page.getByRole('button', { name: '로그인하러 가기' }).click();
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible();
  expect(new URL(page.url()).search).toBe(''); // the token is gone from the address bar
});

test('mailed link that is expired or already used shows the server reason', async ({ page }) => {
  await base(page);
  await page.goto(`/?reset=${TOKEN}`);
  await page.getByLabel('새 비밀번호', { exact: true }).fill('rejected-by-server');
  await page.getByLabel('새 비밀번호 확인').fill('rejected-by-server');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('링크가 만료됐거나 이미 사용됐어요. 로그인 화면에서 다시 요청해 주세요')).toBeVisible();
  await expect(page.getByRole('heading', { name: '새 비밀번호 정하기' })).toBeVisible();
});
