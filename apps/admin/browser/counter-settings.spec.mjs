import { test, expect } from '@playwright/test';

// The counter has no top bar: a small settings button in the corner opens a popup. Signed out, that
// popup is the screen (login + update check). Inside the TV app the popup drives the app's updater.
const user = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@happy.example.com', aud: 'authenticated', role: 'authenticated' };
const shot = async (page, name) => { if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }); };

// A stand-in for the TV app: records what the page asks for and lets the test report update states.
const fakeTvApp = () => {
  window.tvCalls = [];
  window.BapdaeriTv = {
    info: () => JSON.stringify({ state: 'idle', build: 4, version: '1.3.0' }),
    checkUpdate: () => window.tvCalls.push('check'),
    installUpdate: () => window.tvCalls.push('install'),
    rotate: () => window.tvCalls.push('rotate'),
  };
  window.tvState = (detail) => window.dispatchEvent(new CustomEvent('bapdaeri-tv', { detail: { build: 4, version: '1.3.0', ...detail } }));
};

async function open(page, { tv = true, login = true } = {}) {
  await page.context().route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort());
  await page.route('**/auth-fixture/auth/v1/**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/user') ? user : { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'bearer', user } }));
  if (tv) await page.addInitScript(fakeTvApp);
  await page.goto('/counter');
  if (!login) return;
  await page.getByLabel('이메일').fill('owner@happy.example.com');
  await page.getByLabel('비밀번호').fill('mock-only-password');
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
}
const calls = (page) => page.evaluate(() => window.tvCalls);
const fits = (page, selector) => page.locator(selector).evaluate((el) => { const b = el.getBoundingClientRect(); return b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && el.scrollHeight <= el.clientHeight + 1; });

for (const [width, height] of [[1280, 720], [960, 540]]) {
  test(`TV app ${width}x${height}: signed out the popup holds the login and the update check, signed in only the gear shows`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, { login: false });
    const popup = page.getByRole('dialog');
    await expect(popup.getByRole('heading', { name: '식권 스캔 카운터' })).toBeVisible();
    await expect(popup.getByRole('region', { name: '앱 업데이트' })).toContainText('지금 버전 1.3.0');
    await expect(popup.getByRole('button', { name: '업데이트 확인' })).toBeVisible();
    await expect(popup.getByRole('button', { name: '닫기' })).toHaveCount(0);       // nothing behind it to use yet
    expect(await calls(page)).toEqual(['check']);                                   // one check when the screen opens
    expect(await fits(page, '.counter-set')).toBe(true);                            // the whole popup is on the TV screen, nothing to scroll
    await shot(page, `counter-set-${width}-signed-out`);

    await page.getByLabel('이메일').fill('owner@happy.example.com');
    await page.getByLabel('비밀번호').fill('mock-only-password');
    await page.getByRole('button', { name: '로그인' }).click();
    await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
    await expect(popup).toHaveCount(0);
    await expect(page.locator('.counter-head')).toHaveCount(0);
    const gear = page.getByRole('button', { name: '설정' });
    const box = await gear.boundingBox();
    expect(box.width).toBeLessThanOrEqual(56); expect(box.x + box.width).toBeGreaterThan(width - 40); expect(box.y).toBeLessThan(24);
    // The guide starts where the bar used to be: the freed space is used.
    expect((await page.locator('.counter-stage').boundingBox()).y).toBe(0);
    await shot(page, `counter-set-${width}-signed-in`);

    await gear.click();
    await expect(popup.getByRole('heading', { name: '설정' })).toBeVisible();
    await expect(popup.getByRole('region', { name: '로그인 계정' })).toContainText('owner@happy.example.com');
    await expect(popup.getByRole('button', { name: '닫기' })).toBeFocused();         // a remote can close it at once
    expect(await fits(page, '.counter-set')).toBe(true);
    await shot(page, `counter-set-${width}-popup`);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
  });
}

test('TV app: the popup follows the app through an update and the gear shows a dot while one waits', async ({ page }) => {
  await open(page);
  const gear = page.locator('.counter-gear');
  await expect(gear).not.toHaveClass(/attention/);
  await page.evaluate(() => window.tvState({ state: 'available', latestBuild: 5, latestVersion: '1.4.0' }));
  await expect(gear).toHaveClass(/attention/);
  await expect(page.getByRole('button', { name: '설정 (새 버전이 있어요)' })).toBeVisible();
  await gear.click();
  const update = page.getByRole('dialog').getByRole('region', { name: '앱 업데이트' });
  await expect(update).toContainText('새 버전 1.4.0이 있어요.');
  await shot(page, 'counter-set-update-available');
  await update.getByRole('button', { name: '지금 업데이트' }).click();
  expect(await calls(page)).toEqual(['check', 'install']);
  await page.evaluate(() => window.tvState({ state: 'downloading', percent: 42, latestVersion: '1.4.0' }));
  await expect(update).toContainText('새 버전을 내려받는 중… 42%');
  await expect(update.getByRole('button')).toHaveCount(0);                          // nothing to press while it works
  await page.evaluate(() => window.tvState({ state: 'confirm', latestVersion: '1.4.0' }));
  await expect(update).toContainText("'업데이트'를 눌러 주세요");
  await page.evaluate(() => window.tvState({ state: 'failed', message: '새 버전을 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.' }));
  await expect(update).toContainText('새 버전을 받지 못했어요');
  await update.getByRole('button', { name: '다시 확인' }).click();
  await page.evaluate(() => window.tvState({ state: 'latest' }));
  await expect(update).toContainText('최신 버전이에요 (1.3.0)');
  await expect(gear).not.toHaveClass(/attention/);
  // The screen can be turned from here too (the long press on the remote does the same).
  await page.getByRole('dialog').getByRole('button', { name: '화면 90° 돌리기' }).click();
  expect(await calls(page)).toEqual(['check', 'install', 'check', 'rotate']);
});

test('a scan still works with the popup open, and outside the TV app there is nothing to install', async ({ page }) => {
  await open(page, { tv: false });
  const bodies = [];
  await page.route('**/api-fixture/transactions/member-qr/redeem', route => { bodies.push(route.request().postDataJSON()); return route.fulfill({ json: { ok: true, data: { result: 'success', duplicate: false, pay_type: 'voucher', quantity: 1, member_name: '김구매', remaining: 4, amount: 8000 } } }); });
  await page.getByRole('button', { name: '설정' }).click();
  const popup = page.getByRole('dialog');
  await expect(popup.getByRole('region', { name: '앱 업데이트' })).toContainText('웹 화면은 열 때마다 최신 버전이에요');
  await expect(popup.getByRole('button', { name: /화면 90° 돌리기|지금 업데이트/ })).toHaveCount(0);
  await expect(popup.locator('input')).toHaveCount(0);                              // signed in: nothing that raises a TV keyboard
  await page.keyboard.type('81' + '0'.repeat(37) + '12345678' + '1'.repeat(34) + '\n', { delay: 1 });
  await expect.poll(() => bodies.length).toBe(1);
});

test('an older TV app without the updater is told to install the new build once', async ({ page }) => {
  await page.context().addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 12) Chrome/120 BapdaeriCounterTV/1.2.0' }));
  await open(page, { tv: false });
  await expect(page.locator('.counter-gear')).toHaveClass(/attention/);
  await page.locator('.counter-gear').click();
  const update = page.getByRole('dialog').getByRole('region', { name: '앱 업데이트' });
  await expect(update).toContainText('자동 업데이트가 없는 예전 버전');
  await expect(update).toContainText('greeneatgo.vercel.app/counter/app/bapdaeri-counter-tv.apk');
});

test('the TV app file and its version note are served from the site', async ({ page }) => {
  const version = await (await page.request.get('/counter/app/version.json')).json();
  expect(version).toMatchObject({ build: 4, version: '1.3.0', file: 'bapdaeri-counter-tv.apk' });
  const apk = await page.request.get(`/counter/app/${version.file}`);
  expect(apk.status()).toBe(200);
  expect((await apk.body()).length).toBe(version.size);
});
