import { test, expect } from '@playwright/test';
import { adminFixtureData } from './admin-fixture.mjs';

// /charge: the 식권충전 screen alone. Same login and same server calls as 식당 관리 → 식권충전, nothing else on the page.
const MEMBER = '66666666-6666-4666-8666-666666666666';
const PRODUCT = '77777777-7777-4777-8777-777777777777';
const row = (n, extra = {}) => ({ order_id: `GE-M-0000000000000000000${n}`, created_at: '2026-12-18T03:00:00+00:00', kind: 'paid', member_name: '김하늘', member_phone: '010-****-5678',
  quantity: 3, used_count: 0, unit_price: 8000, amount: 24000, memo: '계좌이체', charged_by: '사장님', status: 'active', revoke_reason: null, revoked_at: null, can_revoke: true, ...extra });

async function open(page, context, role = 'merchant_admin') {
  const state = { calls: [], posts: [], logouts: [], items: [row(1), row(2, { kind: 'free', amount: 0, unit_price: 0, quantity: 2, used_count: 1, can_revoke: false, memo: null })], balance: 2 };
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@happy.example.com', aud: 'authenticated', role: 'authenticated' };
  await page.route('**/auth-fixture/auth/v1/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/logout')) { state.logouts.push(url.searchParams.get('scope')); return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: url.pathname.endsWith('/user') ? user : { access_token: 'synthetic-only', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer', user } });
  });
  const data = adminFixtureData(role);
  await page.route('**/api-fixture/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api-fixture', '');
    const method = route.request().method();
    state.calls.push(`${method} ${path}`);
    if (path.startsWith('/admin/merchant/voucher-charge')) {
      if (method === 'POST') {
        const body = route.request().postDataJSON();
        state.posts.push({ path, body });
        state.balance += body.quantity;
        state.items = [row(9, { quantity: body.quantity, kind: body.kind, unit_price: body.unit_price ?? 0, amount: (body.unit_price ?? 0) * body.quantity, memo: body.memo ?? null }), ...state.items];
        return route.fulfill({ status: 201, json: { ok: true, data: { order_id: 'GE-M-00000000000000000009', quantity: body.quantity, duplicate: false, balance: state.balance, mode: 'personal', company_charge_amount: 0 } } });
      }
      if (path.endsWith('/member')) return route.fulfill({ json: { ok: true, data: { user_id: MEMBER, name: '김하늘', phone: '010-****-5678', member_type: '개인 회원', company_name: null, voucher_balance: state.balance, charge_mode: 'personal', company_subsidy_amount: 0, restaurant_subsidy_amount: 0 } } });
      return route.fulfill({ json: { ok: true, data: { products: [{ id: PRODUCT, name: '1장', unit_price: 8000 }], items: state.items, max_quantity: 100 } } });
    }
    return route.fulfill({ json: { ok: true, data: data[path] ?? { items: [] } } });
  });
  await page.goto('/charge');
  await page.getByLabel('이메일', { exact: true }).fill('owner@happy.example.com');
  await page.getByLabel('비밀번호', { exact: true }).fill('synthetic-password-only');
  await page.getByRole('button', { name: '운영 시작하기', exact: true }).click();
  return state;
}

test('/charge shows only 식권충전 after the restaurant-admin login, and charges like the admin page', async ({ page, context }) => {
  const state = await open(page, context);
  await expect(page.getByRole('heading', { name: '식권충전', exact: true })).toBeVisible();
  // Nothing else of the admin page: no side menu, no dashboard.
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.locator('.charge-only-who')).toContainText('합성 식당');
  await expect(page.locator('.charge-only-who')).toContainText('owner@happy.example.com');
  await expect(page.locator('.voucher-charge-table tbody tr')).toHaveCount(2);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/charge-only.png`, fullPage: true });

  const search = page.getByRole('form', { name: '회원 조회' });
  await search.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await search.getByRole('button', { name: '조회' }).click();
  await expect(page.getByLabel('조회한 회원')).toContainText('김하늘');
  const form = page.getByRole('form', { name: '식권 넣기' });
  await form.getByRole('radio', { name: /무료/ }).check();
  page.once('dialog', (dialog) => dialog.accept());            // the same "넣을까요?" question as on the admin page
  await form.getByRole('button', { name: '추가' }).click();
  await expect.poll(() => state.posts.length).toBe(1);
  expect(state.posts[0]).toMatchObject({ path: '/admin/merchant/voucher-charge', body: { user_id: MEMBER, kind: 'free', quantity: 1 } });
  await expect(page.locator('.voucher-charge-table tbody tr')).toHaveCount(3);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/charge-only-member.png`, fullPage: true });
  // Only what this screen needs was asked of the server.
  expect(state.calls.filter((call) => !/^(GET \/me|GET \/admin\/merchant\/qr|(GET|POST) \/admin\/merchant\/voucher-charge)/.test(call))).toEqual([]);

  // Logging out ends this device's session only, and the login comes back on the same address.
  await page.getByRole('button', { name: '로그아웃', exact: true }).click();
  await expect(page.getByRole('button', { name: '운영 시작하기', exact: true })).toBeVisible();
  expect(state.logouts).toEqual(['local']);
  expect(new URL(page.url()).pathname).toBe('/charge');
});

test('/charge refuses an account that is not a restaurant admin before any charge call', async ({ page, context }) => {
  const state = await open(page, context, 'company_admin');
  await expect(page.getByRole('alert')).toContainText('식당관리자 계정만 사용할 수 있어요');
  await expect(page.getByRole('form', { name: '회원 조회' })).toHaveCount(0);
  expect(state.calls.some((call) => call.includes('voucher-charge'))).toBe(false);
  await page.getByRole('alert').getByRole('button', { name: '로그아웃' }).click();
  await expect(page.getByRole('button', { name: '운영 시작하기', exact: true })).toBeVisible();
});

test('/charge on a phone: no sideways scrolling, history as cards, thumb-sized controls', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await page.goto('/charge');
  // The login says what it opens.
  await expect(page.getByRole('heading', { name: '식권충전 로그인', exact: true })).toBeVisible();
  // Home-screen shortcut: the page names its own manifest and icons, and they are really served.
  expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/charge/manifest.webmanifest');
  expect(await page.title()).toBe('밥대리 식권충전');
  const manifest = await (await page.request.get('/charge/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({ start_url: '/charge', scope: '/charge', display: 'standalone', short_name: '식권충전' });
  for (const src of [...manifest.icons.map((icon) => icon.src), '/charge/apple-touch-icon.png']) {
    const got = await page.request.get(src);
    expect(got.headers()['content-type']).toBe('image/png');
  }
  await open(page, context);
  await expect(page.getByRole('heading', { name: '식권충전', exact: true })).toBeVisible();
  const search = page.getByRole('form', { name: '회원 조회' });
  await search.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await search.getByRole('button', { name: '조회' }).click();
  await expect(page.getByLabel('조회한 회원')).toContainText('김하늘');
  const seen = await page.evaluate(() => {
    const wrap = document.querySelector('.charge-only .table-wrap');
    const box = (el) => el.getBoundingClientRect();
    return {
      page: document.documentElement.scrollWidth <= window.innerWidth + 1,
      history: wrap.scrollWidth <= wrap.clientWidth + 1,
      head: getComputedStyle(document.querySelector('.voucher-charge-table thead')).display,
      outside: [...document.querySelectorAll('.charge-only *')].filter((el) => box(el).right > window.innerWidth + 1).length,
      // Inputs under 16px make a phone browser zoom in; buttons under 44px are hard to hit.
      small: [...document.querySelectorAll('.charge-only input:not([type=radio]), .charge-only select')].filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).length,
      short: [...document.querySelectorAll('.charge-only button, .charge-only input:not([type=radio]), .charge-only select')].filter((el) => box(el).height < 44).length,
    };
  });
  expect(seen).toEqual({ page: true, history: true, head: 'none', outside: 0, small: 0, short: 0 });
  // "홈 화면에 추가" belongs to the login screen: once signed in it is gone.
  await expect(page.getByRole('button', { name: '홈 화면에 추가' })).toHaveCount(0);
  // The revoke question fits too.
  await page.locator('.voucher-charge-table').getByRole('button', { name: /회수/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const fit = await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight; });
  expect(fit).toBe(true);
  // The sheet covers the page, the sticky bar included: nothing behind it can be pressed.
  expect(await page.evaluate(() => document.elementFromPoint(window.innerWidth - 50, 30).className)).toBe('modal-backdrop');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/charge-only-phone-revoke.png` });
});

test('/charge 홈 화면에 추가: uses the browser prompt when there is one; iPhone gets its own steps; hidden once opened from the icon', async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await page.goto('/charge');
  const button = page.getByRole('button', { name: '홈 화면에 추가' });
  await expect(button).toBeVisible();
  // A small house in the card's top-left corner, big enough for a thumb, clear of the login card's text.
  const at = await button.boundingBox();
  const card = await page.locator('.login-card').boundingBox();
  expect(Math.round(at.x - card.x)).toBeLessThan(20); expect(Math.round(at.y - card.y)).toBeLessThan(20);
  expect(Math.round(at.width)).toBe(40); expect(Math.round(at.height)).toBe(40);
  expect(await button.evaluate((el) => { const r = el.getBoundingClientRect(); return [...document.querySelectorAll('.login-card h2, .login-card img, .login-card input')].every((other) => { const o = other.getBoundingClientRect(); return o.top >= r.bottom || o.left >= r.right; }); })).toBe(true);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/charge-install-login.png`, fullPage: true });
  await page.evaluate(() => {
    window.__asked = 0;
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = () => { window.__asked += 1; };
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(event);
  });
  await button.click();
  await expect.poll(() => page.evaluate(() => window.__asked)).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);    // the browser asked; no steps of ours on top
  await button.click();                                      // the prompt is spent: now the steps
  await expect(page.getByRole('dialog')).toContainText('바로가기 만들기');   // this test browser is a desktop one
  await page.getByRole('dialog').getByRole('button', { name: '확인' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(button).toHaveCount(0);

  const iphone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' });
  await iphone.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  const phone = await iphone.newPage();
  await phone.goto('http://127.0.0.1:4175/charge');
  await phone.getByRole('button', { name: '홈 화면에 추가' }).click();
  await expect(phone.getByRole('dialog')).toContainText('공유 버튼');
  if (process.env.SHOT_DIR) await phone.screenshot({ path: `${process.env.SHOT_DIR}/charge-install-iphone.png` });
  await iphone.close();

  const icon = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await icon.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  const opened = await icon.newPage();
  await opened.addInitScript(() => { const real = window.matchMedia.bind(window); window.matchMedia = (query) => (query.includes('display-mode: standalone') ? { matches: true, addEventListener() {}, removeEventListener() {} } : real(query)); });
  await opened.goto('http://127.0.0.1:4175/charge');
  await expect(opened.getByRole('button', { name: '운영 시작하기', exact: true })).toBeVisible();
  await expect(opened.getByRole('button', { name: '홈 화면에 추가' })).toHaveCount(0);
  await icon.close();
});
