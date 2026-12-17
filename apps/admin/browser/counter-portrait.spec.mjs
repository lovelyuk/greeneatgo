import { test, expect } from '@playwright/test';

// The counter on an upright screen (a TV mounted in portrait): nothing is hidden, nothing overflows.
const CODE = '81' + '0'.repeat(37) + '12345678' + '1'.repeat(34);
const user = { id: '11111111-1111-4111-8111-111111111111', email: 'fixture@example.invalid', aud: 'authenticated', role: 'authenticated' };
const shot = async (page, name) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); };

async function open(page, answers) {
  await page.context().route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort());
  await page.route('**/auth-fixture/auth/v1/**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/user') ? user : { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'bearer', user } }));
  let calls = 0;
  await page.route('**/api-fixture/transactions/member-qr/redeem', route => route.fulfill(answers[Math.min(calls++, answers.length - 1)]));
  await page.goto('/counter');
  await page.getByLabel('이메일').fill('owner@example.invalid');
  await page.getByLabel('비밀번호').fill('mock-only-password');
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
}
const inside = async (page, selector) => page.locator(selector).first().evaluate((el) => {
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.left >= -1 && box.top >= -1 && box.right <= window.innerWidth + 1 && box.bottom <= window.innerHeight + 1;
});

for (const [width, height] of [[540, 960], [1080, 1920]]) {
  test(`counter fills an upright ${width}x${height} screen in every state`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, [
      { json: { ok: true, data: { result: 'success', duplicate: false, pay_type: 'voucher', quantity: 1, member_name: '김구매', remaining: 4, amount: 8000 } } },
      { json: { ok: true, data: { result: 'success', duplicate: false, pay_type: 'voucher', quantity: 3, member_name: '이손님', remaining: 2, amount: 24000 } } },
      { status: 402, json: { detail: { code: 'NO_VOUCHER', message: '보유 식권이 없습니다' } } },
    ]);
    // Waiting: guide on top, mascot and the phone demo both shown under it, the scanner line at the bottom.
    for (const selector of ['.counter-guide h1', '.counter-steps', '.counter-ready-layout > .counter-mascot', '.counter-demo .demo-phone', '.counter-down']) expect(await inside(page, selector), selector).toBe(true);
    const [guide, phone, mascot] = await Promise.all(['.counter-guide', '.demo-phone', '.counter-ready-layout > .counter-mascot'].map((selector) => page.locator(selector).first().boundingBox()));
    expect(phone.y).toBeGreaterThanOrEqual(guide.y + guide.height - 1);
    expect(mascot.x + mascot.width).toBeLessThanOrEqual(phone.x + phone.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
    await shot(page, `counter-portrait-${width}-idle`);

    await page.keyboard.type(CODE + '\n', { delay: 1 });
    await expect(page.getByRole('heading', { name: /사용 완료/ })).toBeVisible();
    for (const selector of ['.counter-result .counter-mascot', '.counter-card', '.counter-name']) expect(await inside(page, selector), selector).toBe(true);
    const [figure, card] = await Promise.all(['.counter-result .counter-mascot', '.counter-card'].map((selector) => page.locator(selector).boundingBox()));
    expect(card.y).toBeGreaterThan(figure.y + figure.height - 1);
    await shot(page, `counter-portrait-${width}-used`);

    await page.clock.install(); await page.clock.fastForward(11000);
    await page.keyboard.type('83' + CODE.slice(2) + '\n', { delay: 1 });
    await expect(page.getByTestId('counter-quantity')).toHaveText('3장');
    for (const selector of ['.counter-card', '[data-testid="counter-quantity"]', '.counter-history']) expect(await inside(page, selector), selector).toBe(true);
    // The whole card stays above the green hill: its last line is not covered.
    const [multiCard, hill] = await Promise.all(['.counter-card', '.counter-wave'].map((selector) => page.locator(selector).boundingBox()));
    expect(multiCard.y + multiCard.height).toBeLessThanOrEqual(hill.y + 1);
    await shot(page, `counter-portrait-${width}-multi`);

    await page.clock.fastForward(11000);
    await page.keyboard.type('81' + '9'.repeat(79) + '\n', { delay: 1 });
    await expect(page.getByRole('heading', { name: '남은 식권이 없어요' })).toBeVisible();
    expect(await inside(page, '.counter-card')).toBe(true);
    await shot(page, `counter-portrait-${width}-error`);
  });
}

test('logging out of the admin page ends only that browser session (the counter stays logged in elsewhere)', async ({ page, context }) => {
  const { adminLogin } = await import('./admin-fixture.mjs');
  const logouts = [];
  await adminLogin(page, context, { role: 'merchant_admin' });
  page.on('request', (request) => { if (request.url().includes('/auth/v1/logout')) logouts.push(new URL(request.url()).searchParams.get('scope')); });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '운영 시작하기', exact: true })).toBeVisible();
  expect(logouts).toEqual(['local']);
});
