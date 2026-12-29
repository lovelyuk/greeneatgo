// SYNTHETIC fixtures only. Every nonlocal request is blocked.
// View-only counter (보기 전용): a second screen that shows what the scanning counter just accepted.
import { test, expect } from '@playwright/test';

const SHOTS = process.env.SHOT_DIR;
const user = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.invalid', aud: 'authenticated', role: 'authenticated' };
const CODE = '81' + '0'.repeat(37) + '12345678' + '1'.repeat(34);
const at = (h, m, s) => `2026-12-22T${String(h - 9).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}+00:00`;
const use = (id, name, time, extra = {}) => ({ id, at: time, kind: 'voucher', quantity: 1, name, ...extra });
const BASE = [use('t-3', '김구매', at(12, 31, 8)), use('t-2', '이손님', at(12, 30, 41), { quantity: 3 }), use('t-1', '박직원', at(12, 29, 57), { kind: 'ledger' }),
  use('kiosk-r1', '영수증 식권', at(12, 28, 12), { kind: 'kiosk', receipt_tail: '8bc93f' })];

async function open(page, size = { width: 1280, height: 720 }) {
  const state = { items: [...BASE], count: 42, feedCalls: 0, redeems: 0, answer: null };
  await page.setViewportSize(size);
  await page.context().route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await page.route('**/auth-fixture/auth/v1/**', (route) => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/user') ? user : { access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user } }));
  await page.route('**/api-fixture/transactions/counter-feed', (route) => {
    state.feedCalls += 1;
    if (state.answer) return route.fulfill(state.answer);
    return route.fulfill({ json: { ok: true, data: { items: state.items, today_count: state.count, today_meals: state.count + 2 } } });
  });
  await page.route('**/api-fixture/transactions/member-qr/redeem', (route) => { state.redeems += 1; return route.fulfill({ json: { ok: true, data: { result: 'success', duplicate: false, pay_type: 'voucher', quantity: 1, member_name: '직접스캔', remaining: 4, amount: 8000 } } }); });
  await page.goto('/counter');
  await page.getByLabel('이메일').fill('owner@example.invalid');
  await page.getByLabel('비밀번호').fill('mock-only-password');
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
  return state;
}
async function turnOn(page) {
  await page.getByRole('button', { name: '설정' }).click();
  await page.getByRole('button', { name: '보기 전용으로 쓰기' }).click();
  await expect(page.getByRole('status').filter({ hasText: '보기 전용 화면' })).toBeVisible();
}
const list = (page) => page.getByRole('region', { name: '방금 사용' });
const arrive = (state, ...items) => { state.items = [...items.reverse(), ...state.items]; state.count += items.length; };

test('turned on from settings: the list of today, no replay of what already happened, and scans do nothing here', async ({ page }) => {
  const state = await open(page);
  expect(state.feedCalls).toBe(0);                                   // a scanning counter never asks for the feed
  await turnOn(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toHaveCount(0);
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  await expect(list(page)).toContainText('오늘 42건');
  await expect(list(page).getByRole('listitem').first()).toHaveText(/12:31:08\s*김구매\s*식권 1장/);
  await expect(list(page).getByRole('listitem').nth(1)).toContainText('식권 3장');
  await expect(list(page).getByRole('listitem').nth(2)).toContainText('회사 장부');
  await expect(list(page).getByRole('listitem').nth(3)).toContainText('키오스크 영수증');
  await expect(page.locator('.counter-result')).toHaveCount(0);       // the baseline is not announced
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/counter-watch-1-wait.png` });

  await page.keyboard.type(CODE + '\n', { delay: 1 });
  await page.waitForTimeout(600);
  expect(state.redeems).toBe(0);
  await expect(page.locator('.counter-result')).toHaveCount(0);
  await expect(page.locator('input, textarea, [contenteditable]')).toHaveCount(0);
});

test('a voucher used at the counter shows up here: green screen with the name, then back to the list', async ({ page }) => {
  const state = await open(page);
  await turnOn(page);
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  arrive(state, use('t-4', '홍길동', at(12, 32, 15)));
  const card = page.locator('.counter-card');
  await expect(card.getByRole('heading', { name: '식권 1장 사용 완료' })).toBeVisible({ timeout: 8000 });
  await expect(card).toContainText('홍길동님');
  await expect(card).toContainText('12:32:15 사용');
  await expect(page.locator('main.counter-app')).toHaveClass(/counter-success/);
  await expect(page.getByRole('status').filter({ hasText: '보기 전용 화면' })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/counter-watch-2-used.png` });
  await expect(list(page).getByRole('listitem').first()).toHaveText(/12:32:15\s*홍길동\s*식권 1장/, { timeout: 8000 });
  await expect(list(page)).toContainText('오늘 43건');
  await expect(page.locator('.counter-result')).toHaveCount(0);
  // The same use is not announced again on later reads.
  const calls = state.feedCalls;
  await expect.poll(() => state.feedCalls, { timeout: 12000 }).toBeGreaterThan(calls + 1);
  await expect(page.locator('.counter-result')).toHaveCount(0);
});

test('several uses that arrive together are shown one after another, oldest first', async ({ page }) => {
  const state = await open(page);
  await turnOn(page);
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  arrive(state, use('t-4', '먼저온손님', at(12, 32, 15), { quantity: 2 }), use('t-5', '나중손님', at(12, 32, 17), { kind: 'ledger' }));
  const card = page.locator('.counter-card');
  await expect(card).toContainText('먼저온손님님', { timeout: 8000 });
  await expect(card.getByRole('heading', { name: '식권 2장 사용 완료' })).toBeVisible();
  await expect(page.getByTestId('counter-quantity')).toHaveText('2장');
  await expect(card).toContainText('나중손님님', { timeout: 6000 });
  await expect(card.getByRole('heading', { name: '회사 장부 결제 완료' })).toBeVisible();
  await expect(list(page).getByRole('listitem').first()).toContainText('나중손님', { timeout: 8000 });
});

test('the choice survives a reload, and switching back makes it a scanning counter again', async ({ page }) => {
  const state = await open(page);
  await turnOn(page);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: '보기 전용 화면' })).toBeVisible();
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  await page.getByRole('button', { name: '설정' }).click();
  await expect(page.getByRole('region', { name: '화면 용도' })).toContainText('이 기기에서는 QR을 찍어도 사용되지 않아요');
  await page.getByRole('button', { name: '스캔 카운터로 돌아가기' }).click();
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
  await expect(page.getByText('보기 전용 화면')).toHaveCount(0);
  const calls = state.feedCalls;
  await page.keyboard.type(CODE + '\n', { delay: 1 });
  await expect(page.locator('.counter-card')).toContainText('직접스캔님');
  expect(state.redeems).toBe(1);
  await page.waitForTimeout(4600);
  expect(state.feedCalls).toBe(calls);                               // no more feed reads after switching back
});

test('an expired login says so, a failing feed shows a notice, and both recover by themselves', async ({ page }) => {
  test.setTimeout(70000);
  const state = await open(page);
  await turnOn(page);
  await expect(list(page).getByRole('listitem')).toHaveCount(4);
  state.answer = { status: 401, json: { detail: { code: 'UNAUTHENTICATED', message: '로그인이 필요해요' } } };
  await expect(page.getByRole('heading', { name: '로그인이 만료됐어요' })).toBeVisible({ timeout: 8000 });
  state.answer = null;
  await expect(list(page).getByRole('listitem')).toHaveCount(4, { timeout: 8000 });
  state.answer = { status: 502, json: { detail: { code: 'SUPABASE_ERROR', message: 'x' } } };
  await expect(page.getByRole('alert').filter({ hasText: '사용 내역을 불러오지 못하고 있어요' })).toBeVisible({ timeout: 20000 });
  await expect(list(page).getByRole('listitem')).toHaveCount(4);      // the last good list stays
  state.answer = null;
  await expect(page.getByRole('alert')).toHaveCount(0, { timeout: 8000 });
});

test('an empty day says so, and the first use of the day is announced', async ({ page }) => {
  const state = await open(page);
  state.items = []; state.count = 0;
  await turnOn(page);
  await expect(list(page)).toContainText('오늘은 아직 사용 내역이 없어요');
  await expect(list(page)).toContainText('오늘 0건');
  arrive(state, use('t-1', '첫손님', at(11, 30, 2)));
  await expect(page.locator('.counter-card')).toContainText('첫손님님', { timeout: 8000 });
  await expect(list(page).getByRole('listitem')).toHaveCount(1, { timeout: 8000 });
  await expect(list(page)).toContainText('오늘 1건');
});

for (const [name, size] of [['portrait-540', { width: 540, height: 960 }], ['1920', { width: 1920, height: 1080 }], ['960', { width: 960, height: 540 }]]) {
  test(`fits the screen at ${name}`, async ({ page }) => {
    await open(page, size);
    await turnOn(page);
    await expect(list(page).getByRole('listitem')).toHaveCount(4);
    const box = await list(page).evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
    const badge = await page.locator('.counter-watch-badge').evaluate((el) => { const r = el.getBoundingClientRect(); return { r: r.right, b: r.bottom }; });
    expect(box.l).toBeGreaterThanOrEqual(0); expect(box.r).toBeLessThanOrEqual(size.width + 0.5);
    expect(box.b).toBeLessThanOrEqual(size.height + 0.5);
    expect(box.t >= badge.b || box.l >= badge.r).toBe(true);          // the badge does not sit on the list
    const head = await page.locator('.counter-watch-layout h1').evaluate((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top }; });
    expect(head.t >= badge.b || head.l >= badge.r).toBe(true);        // nor on the heading
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/counter-watch-3-${name}.png` });
  });
}

test('a scanning counter keeps the server awake with /health only, also when that fails', async ({ page }) => {
  const health = [];
  await page.clock.install();
  await page.route('**/api-fixture/health', (route) => { health.push(route.request().method()); return route.abort(); });
  const state = await open(page);
  await expect.poll(() => health.length).toBeGreaterThan(0);
  const first = health.length;
  await page.clock.runFor(181_000);
  await expect.poll(() => health.length).toBe(first + 1);
  expect(new Set(health)).toEqual(new Set(['GET']));
  expect([state.redeems, state.feedCalls]).toEqual([0, 0]);          // nothing used, nothing read
  await expect(page.getByRole('heading', { name: 'QR은 스캐너에 대 주세요' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await turnOn(page);
  const before = health.length;
  await page.clock.runFor(181_000);
  expect(health.length).toBe(before);                                // view-only polls the feed instead
});
