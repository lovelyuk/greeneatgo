import { test, expect } from '@playwright/test';

// Forgotten password on the admin login screen: the login e-mail and the registered mobile number,
// then the 6-digit code texted to it and a new password. A link mailed before the switch still opens.
const TOKEN = 'T'.repeat(43);
const RID = '11111111-2222-4333-8444-555555555555';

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
    if (path.endsWith('/confirm-code') && body.code === '000000') {
      return route.fulfill({ status: 400, json: { detail: { code: 'RESET_CODE_INVALID', message: '인증번호가 맞지 않거나 만료됐어요. 문자를 다시 확인하거나 인증번호를 새로 받아 주세요' } } });
    }
    return route.fulfill({ json: { ok: true, data: path.endsWith('/request') ? { requested: true, request_id: RID, valid_minutes: 10 } : { changed: true }, error: null } });
  });
  return calls;
}

test('login screen: e-mail and mobile number get a code by text, then the code sets the new password', async ({ page }) => {
  const calls = await base(page);
  await page.goto('/');
  await page.getByLabel('이메일').fill('owner@example.invalid');
  await page.getByRole('button', { name: '비밀번호를 잊으셨나요?' }).click();
  await expect(page.getByRole('heading', { name: '비밀번호 재설정' })).toBeVisible();
  await expect(page.getByLabel('이메일')).toHaveValue('owner@example.invalid');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reset-1-request.png` });
  // A landline never reaches the server.
  await page.getByLabel('휴대폰 번호').fill('02-123-4567');
  await page.getByRole('button', { name: '인증번호 받기' }).click();
  await expect(page.getByText('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요.')).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await page.getByRole('button', { name: '인증번호 받기' }).click();
  // Same answer for any account: it never says whether the account exists or the number matches.
  await expect(page.getByRole('status')).toContainText('계정에 등록된 번호가 맞다면');
  await expect(page.getByRole('status')).toContainText('010-1234-5678');
  expect(calls).toEqual([{ path: '/auth/password-reset/request', body: { email: 'owner@example.invalid', phone: '01012345678' } }]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/reset-2-code.png` });

  await page.getByLabel('인증번호').fill('12a34 56');                     // only digits are kept
  await expect(page.getByLabel('인증번호')).toHaveValue('123456');
  await page.getByLabel('새 비밀번호', { exact: true }).fill('new-password-1');
  await page.getByLabel('새 비밀번호 확인').fill('new-password-2');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('두 비밀번호가 서로 달라요.')).toBeVisible();
  expect(calls).toHaveLength(1);
  await page.getByLabel('새 비밀번호 확인').fill('new-password-1');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByRole('status')).toContainText('비밀번호를 바꿨어요');
  expect(calls[1]).toEqual({ path: '/auth/password-reset/confirm-code', body: { request_id: RID, code: '123456', password: 'new-password-1' } });
  await page.getByRole('button', { name: '로그인하러 가기' }).click();
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible();
});

test('a wrong code shows the server reason and a new code can be asked for', async ({ page }) => {
  const calls = await base(page);
  await page.goto('/');
  await page.getByRole('button', { name: '비밀번호를 잊으셨나요?' }).click();
  await page.getByLabel('이메일').fill('owner@example.invalid');
  await page.getByLabel('휴대폰 번호').fill('01012345678');
  await page.getByRole('button', { name: '인증번호 받기' }).click();
  await page.getByLabel('인증번호').fill('000000');
  await page.getByLabel('새 비밀번호', { exact: true }).fill('new-password-1');
  await page.getByLabel('새 비밀번호 확인').fill('new-password-1');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('인증번호가 맞지 않거나 만료됐어요', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '인증번호 다시 받기' }).click();
  await expect(page.getByLabel('이메일')).toHaveValue('owner@example.invalid');   // what was typed is kept
  await expect(page.getByLabel('휴대폰 번호')).toHaveValue('01012345678');
  await page.getByRole('button', { name: '로그인으로 돌아가기' }).click();
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible();
  expect(calls.map((call) => call.path)).toEqual(['/auth/password-reset/request', '/auth/password-reset/confirm-code']);
});

test('a link mailed before the switch: mismatch stays local, then the new password is sent once', async ({ page }) => {
  const calls = await base(page);
  await page.goto(`/?reset=${TOKEN}`);
  await expect(page.getByRole('heading', { name: '새 비밀번호 정하기' })).toBeVisible();
  await page.getByLabel('새 비밀번호', { exact: true }).fill('new-password-1');
  await page.getByLabel('새 비밀번호 확인').fill('new-password-2');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('두 비밀번호가 서로 달라요.')).toBeVisible();
  expect(calls).toEqual([]);
  await page.getByLabel('새 비밀번호 확인').fill('new-password-1');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByRole('status')).toContainText('비밀번호를 바꿨어요');
  expect(calls).toEqual([{ path: '/auth/password-reset/confirm', body: { token: TOKEN, password: 'new-password-1' } }]);
  await page.getByRole('button', { name: '로그인하러 가기' }).click();
  await expect(page.getByRole('heading', { name: '관리자 로그인' })).toBeVisible();
  expect(new URL(page.url()).search).toBe(''); // the token is gone from the address bar
});

test('a mailed link that is expired or already used shows the server reason', async ({ page }) => {
  await base(page);
  await page.goto(`/?reset=${TOKEN}`);
  await page.getByLabel('새 비밀번호', { exact: true }).fill('rejected-by-server');
  await page.getByLabel('새 비밀번호 확인').fill('rejected-by-server');
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click();
  await expect(page.getByText('링크가 만료됐거나 이미 사용됐어요. 로그인 화면에서 다시 요청해 주세요')).toBeVisible();
  await expect(page.getByRole('heading', { name: '새 비밀번호 정하기' })).toBeVisible();
});
