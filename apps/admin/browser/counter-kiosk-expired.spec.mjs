import { test, expect } from '@playwright/test';

// A kiosk paper ticket issued before the service start is refused by the server as expired:
// the counter shows that reason in red, and nothing else is requested for it.
const user = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@happy.example.com', aud: 'authenticated', role: 'authenticated' };
const TICKET = '6b24a71c73875101f78bc93f';

test('counter: an old kiosk ticket reads 기간이 지난 식권이에요', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.context().route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await page.route('**/auth-fixture/auth/v1/**', (route) => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/user') ? user : { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user } }));
  const calls = [];
  await page.route('**/api-fixture/transactions/**', (route) => {
    calls.push([new URL(route.request().url()).pathname.replace('/api-fixture', ''), route.request().postDataJSON()]);
    return route.fulfill({ status: 400, json: { detail: { code: 'KIOSK_RECEIPT_EXPIRED', message: '기간이 지난 식권이에요' } } });
  });
  await page.goto('/counter');
  await page.getByLabel('이메일').fill('owner@happy.example.com');
  await page.getByLabel('비밀번호').fill('mock-only-password');
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
  await page.keyboard.type(`${TICKET}\n`, { delay: 1 });
  await expect(page.getByRole('heading', { name: '기간이 지난 식권이에요' })).toBeVisible();
  await expect(page.getByText('서비스 시작 전에 발급된 키오스크 식권은 사용할 수 없어요.')).toBeVisible();
  expect(calls).toEqual([['/transactions/kiosk-receipt/redeem', { code: TICKET }]]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/counter-kiosk-expired.png` });
});
