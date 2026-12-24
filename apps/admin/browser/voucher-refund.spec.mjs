import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 식권환불: phone -> purchases, one row each -> 환불 of everything unused in that purchase.
const MEMBER = '66666666-6666-4666-8666-666666666666';
const order = (id, extra = {}) => ({ order_id: `GE-${id}`, product_name: '식권 10장', purchased_at: '2026-12-10T03:00:00+00:00', payment_method: 'CARD', paid_amount: 80000,
  total_count: 10, used_count: 0, remaining_count: 10, state: 'refundable', refund_amount: 80000, point_amount: 0, refund_count: 10, forfeited_bonus_count: 0, ...extra });
const past = (n, extra = {}) => ({ id: `r${n}`, created_at: '2026-12-23T03:00:00+00:00', member_name: '박직원', member_phone: '010-****-8888', product_name: '식권 1장', paid_amount: 8000,
  refund_amount: 8000, point_amount: 0, refund_count: 1, state: 'completed', failure_code: null, failure_message: null, requested_by: '사장님', ...extra });
const REFUSED = '상점의 취소가능 금액이 부족 합니다';

async function open(page, context, { role = 'merchant_admin' } = {}) {
  const state = { posts: [], lookups: 0, refuse: false, recent: [past(1), past(2, { state: 'failed', failure_code: '9029', failure_message: REFUSED })], orders: [
    order('new', { purchased_at: '2026-12-24T03:00:00+00:00' }),
    order('old', { total_count: 11, used_count: 3, remaining_count: 8, refund_amount: 56000, refund_count: 7, forfeited_bonus_count: 1 }),
    order('gift', { product_name: '식권 2장', payment_method: 'MANUAL_FREE', paid_amount: 0, total_count: 2, remaining_count: 2, state: 'manual', refund_amount: 0 }),
    order('done', { used_count: 10, remaining_count: 0, state: 'used_up', refund_amount: 0 }),
  ] };
  await adminLogin(page, context, { role });
  await page.route('**/api-fixture/admin/merchant/voucher-refund**', (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/member')) return route.fulfill({ json: { ok: true, data: { items: state.recent } } });
    if (url.searchParams.get('phone') !== '01012345678') return route.fulfill({ status: 404, json: { detail: { code: 'MEMBER_NOT_FOUND', message: '이 번호로 가입한 회원이 없어요. 앱에서 먼저 가입해야 해요' } } });
    state.lookups += 1;
    const sum = (key) => state.orders.reduce((total, item) => total + item[key], 0);
    return route.fulfill({ json: { ok: true, data: { user_id: MEMBER, name: '김하늘', phone: '010-****-5678', member_type: '개인 회원', company_name: null,
      remaining_count: sum('remaining_count'), refundable_amount: sum('refund_amount'), refundable_points: 0, orders: state.orders } } });
  });
  await page.route('**/api-fixture/admin/merchant/refunds', (route) => {
    const body = route.request().postDataJSON();
    state.posts.push(body);
    if (state.refuse) return route.fulfill({ status: 502, json: { detail: { code: '9029', message: REFUSED } } });
    const target = state.orders.find((item) => item.order_id === body.order_id);
    const refunded = target.refund_amount;
    Object.assign(target, { state: 'refunded', remaining_count: 0, refund_amount: 0 });
    state.recent = [past(9, { member_name: '김하늘', refund_amount: refunded, refund_count: 7 }), ...state.recent];
    return route.fulfill({ json: { ok: true, data: { status: 'completed', refund_amount: refunded, point_amount: 0 } } });
  });
  return state;
}
async function lookUp(page) {
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권환불', exact: true }).click();
  const form = page.getByRole('form', { name: '환불 회원 조회' });
  await form.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await form.getByRole('button', { name: '조회' }).click();
  await expect(page.getByLabel('조회한 회원')).toContainText('김하늘');
  return page.getByRole('table', { name: '결제 목록' });
}
const shot = async (page, name) => { if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: true }); } };

test('each purchase is a row and only the chosen one is refunded', async ({ page, context }) => {
  const state = await open(page, context);
  const orders = await lookUp(page);
  await expect(page.getByLabel('조회한 회원')).toContainText('20장');
  await expect(page.getByLabel('조회한 회원')).toContainText('₩136,000');
  const rows = orders.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1)).toContainText('₩56,000');
  await expect(rows.nth(2)).toContainText('식권충전에서 회수');
  await expect(rows.nth(3)).toContainText('환불할 식권 없음');
  await expect(orders.getByRole('button')).toHaveCount(2);
  await shot(page, 'refund-list');

  await rows.nth(1).getByRole('button').click();
  const dialog = page.getByRole('dialog', { name: '₩56,000을 환불할까요?' });
  await expect(dialog).toContainText('사용 3장 · 남음 8장');
  await expect(dialog).toContainText('보너스 1장');
  await shot(page, 'refund-confirm');
  await dialog.getByRole('button', { name: '취소' }).click();
  expect(state.posts).toEqual([]);

  await rows.nth(1).getByRole('button').click();
  await dialog.getByRole('button', { name: '환불 확정' }).click();
  await expect(page.getByRole('status').filter({ hasText: '₩56,000을 환불했어요' })).toBeVisible();
  expect(state.posts).toEqual([{ order_id: 'GE-old', account_id: MEMBER }]);
  await expect(dialog).toHaveCount(0);
  await expect(rows.nth(1)).toContainText('환불 완료');
  await expect(rows.nth(0).getByRole('button')).toBeEnabled();
  await expect(page.getByRole('table', { name: '환불 내역' }).locator('tbody tr')).toHaveCount(3);
});

test('a voucher eaten after the list was read changes the amount asked about', async ({ page, context }) => {
  const state = await open(page, context);
  const orders = await lookUp(page);
  Object.assign(state.orders[0], { used_count: 1, remaining_count: 9, refund_amount: 72000 });
  await orders.locator('tbody tr').nth(0).getByRole('button').click();
  await expect(page.getByRole('dialog', { name: '₩72,000을 환불할까요?' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '취소' }).click();
  Object.assign(state.orders[0], { used_count: 10, remaining_count: 0, refund_amount: 0, state: 'used_up' });
  await orders.locator('tbody tr').nth(0).getByRole('button').click();
  await expect(page.getByRole('alert')).toContainText('환불할 수 없어요');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a refusal by the payment company is explained and the purchase stays refundable', async ({ page, context }) => {
  const state = await open(page, context);
  state.refuse = true;
  const orders = await lookUp(page);
  await orders.locator('tbody tr').nth(0).getByRole('button').click();
  await page.getByRole('dialog').getByRole('button', { name: '환불 확정' }).click();
  await expect(page.getByRole('alert')).toContainText('오늘 매출이 더 쌓인 뒤');
  await expect(orders.locator('tbody tr').nth(0).getByRole('button')).toBeEnabled();
  await expect(page.getByRole('table', { name: '환불 내역' })).toContainText('환불 실패');
});

test('unknown number, partial number', async ({ page, context }) => {
  const state = await open(page, context);
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권환불', exact: true }).click();
  const form = page.getByRole('form', { name: '환불 회원 조회' });
  await form.getByLabel('휴대폰 번호').fill('0101234');
  await form.getByRole('button', { name: '조회' }).click();
  await expect(page.getByRole('alert')).toContainText('끝까지 입력');
  await form.getByLabel('휴대폰 번호').fill('01000001111');
  await form.getByRole('button', { name: '조회' }).click();
  await expect(page.getByRole('alert')).toContainText('가입한 회원이 없어요');
  expect(state.lookups).toBe(0);
});
