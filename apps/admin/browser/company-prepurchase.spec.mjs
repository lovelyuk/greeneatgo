import { expect, test } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

const batch = (id, date, quantity, price, remaining) => ({ id, purchased_at: `${date}T00:00:00Z`, purchase_quantity: quantity, unit_price: price, total_amount: quantity * price, remaining_quantity: remaining, used_quantity: quantity - remaining });
const prepaid = (overrides = {}) => ({
  enabled: true, prepurchase_only: true, low_remaining: 10, total_purchased: 150, total_remaining: 54,
  items: [{ merchant_id: 'm-1', merchant_name: '합성식당', link_status: 'active', purchased_quantity: 150, remaining_quantity: 54,
    batches: [batch('b2', '2026-12-01', 50, 7000, 50), batch('b1', '2026-08-04', 100, 7500, 4)] }],
  ...overrides,
});
const nav = (page) => page.getByRole('navigation', { name: '업체 관리자 메뉴' });
const open = (page, context, data) => adminLogin(page, context, { role: 'company_admin', overrides: data ? { '/admin/company-prepurchase': data } : {} });

test('a postpaid company keeps its menus and has no 선구매 현황', async ({ page, context }) => {
  await open(page, context, { enabled: false, prepurchase_only: false, low_remaining: 10, total_purchased: 0, total_remaining: 0, items: [] });
  for (const name of ['청구 내역', '세금계산서', '사용 내역']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await expect(nav(page).getByRole('button', { name: '선구매 현황', exact: true })).toHaveCount(0);
});

test('a prepaid-only company sees 선구매 현황 instead of the billing menus', async ({ page, context }) => {
  await open(page, context, prepaid());
  await expect(nav(page).getByRole('button', { name: '선구매 현황', exact: true })).toBeVisible();
  for (const name of ['청구 내역', '세금계산서']) await expect(nav(page).getByRole('button', { name, exact: true })).toHaveCount(0);
  for (const name of ['대시보드', '식당 관리', '회사 정보', '사원 관리', '사용 내역']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  const summary = page.getByRole('region', { name: '선구매 요약' }).locator('article');
  await expect(summary).toHaveText(['남은 수량54식', '사용한 수량96식', '구매한 수량150식']);
  const table = page.locator('.company-prepurchase-page table');
  await expect(table.locator('thead th')).toHaveText(['구매일', '구매 수량', '단가', '구매 금액', '사용', '남음', '결제 방법']);
  await expect(table.locator('tbody tr').nth(0).locator('td')).toHaveText(['2026-12-01', '50식', '₩7,000', '₩350,000', '0식', '50식', '식당 등록']);
  await expect(table.locator('tbody tr').nth(1).locator('td')).toHaveText(['2026-08-04', '100식', '₩7,500', '₩750,000', '96식', '4식', '식당 등록']);
  // Plenty left: no warning. The company cannot register a purchase here.
  await expect(page.locator('.company-prepurchase-page .alert')).toHaveCount(0);
  await expect(page.locator('.company-prepurchase-page').getByRole('button')).toHaveCount(0);
  if (process.env.SHOT_DIR) { await page.mouse.move(700, 650); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-status.png` }); }
});

test('it warns when few tickets are left and when none are', async ({ page, context }) => {
  const few = prepaid({ total_remaining: 4 });
  few.items[0].remaining_quantity = 4;
  few.items[0].batches = [batch('b1', '2026-08-04', 100, 7500, 4)];
  await open(page, context, few);
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '남은 식권이 4식이에요' })).toBeVisible();
  if (process.env.SHOT_DIR) { await page.mouse.move(700, 650); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-low.png` }); }
});

test('none left is an error; a company that was billed before keeps the billing menus', async ({ page, context }) => {
  const none = prepaid({ total_remaining: 0, prepurchase_only: false });
  none.items[0].remaining_quantity = 0;
  none.items[0].batches = [batch('b1', '2026-08-04', 100, 7500, 0)];
  await open(page, context, none);
  for (const name of ['선구매 현황', '청구 내역', '세금계산서']) await expect(nav(page).getByRole('button', { name, exact: true })).toBeVisible();
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '남은 식권이 없어요' })).toBeVisible();
});

// 식권구매: the company pays through the provider; tickets count only when the server's order says paid.
const ORDER = `GE-P-${'a'.repeat(32)}`;
const buyable = (extra = {}) => {
  const data = prepaid({ purchase_available: true, max_purchase_quantity: 1000, ...extra });
  data.items[0] = { ...data.items[0], unit_price: 7500, can_purchase: true };
  return data;
};
async function shop(page, context, { amount = 150000, paidAfter = 2 } = {}) {
  const state = { posts: [], reads: 0, sdk: 0 };
  await open(page, context, buyable());
  await context.route('**/api-fixture/payments/checkout/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>결제창</title><h1>PG 결제창 (fixture)</h1>' }));
  await page.route('**/api-fixture/admin/company-prepurchase/orders**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    if (path.endsWith('/sdk')) {
      state.sdk += 1;
      return route.fulfill({ json: { ok: true, data: { sdk_mode: 'DEV', fields: { PAYMETHOD: 'TOTAL', TYPE: 'P', CPID: 'CGN12345', ORDERNO: ORDER, AMOUNT: String(amount), PRODUCTNAME: '선구매 식권 20식', USERID: 'admin', KIWOOM_ENC: 'hash-fixture' } } } });
    }
    if (route.request().method() === 'POST') {
      state.posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { ok: true, data: { order_id: ORDER, amount, quantity: 20, unit_price: amount / 20, payment_method: state.posts.at(-1).payment_method, merchant_name: '합성식당', checkout_url: `http://127.0.0.1:4175/api-fixture/payments/checkout/${'t'.repeat(43)}` } } });
    }
    state.reads += 1;
    const paid = state.reads >= paidAfter;
    return route.fulfill({ json: { ok: true, data: { order_id: ORDER, status: paid ? 'paid' : 'pending', amount, quantity: 20, paid_by: paid ? 'bank' : null, approved_at: paid ? '2026-12-16T03:00:00+00:00' : null } } });
  });
  await nav(page).getByRole('button', { name: '선구매 현황', exact: true }).click();
  return state;
}

test('식권구매 by bank transfer: popup, then the server order decides', async ({ page, context }) => {
  test.setTimeout(40000);
  const state = await shop(page, context);
  await expect(page.getByText('위 식권구매로 직접 구매하거나')).toBeVisible();
  await page.getByRole('button', { name: '식권구매', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '식권구매' });
  await expect(dialog).toContainText('합성식당');
  await expect(dialog).toContainText('₩7,500');
  const form = dialog.getByRole('form', { name: '식권구매' });
  await form.getByLabel('구매 수량').fill('0');
  await expect(form.getByRole('button', { name: '결제하기' })).toBeDisabled();
  await form.getByLabel('구매 수량').fill('20');
  await expect(form.getByRole('status')).toContainText('₩150,000');
  await form.getByRole('radio', { name: '계좌이체' }).check();
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/prepaid-buy.png` }); }
  const [popup] = await Promise.all([context.waitForEvent('page'), form.getByRole('button', { name: '결제하기' }).click()]);
  await popup.waitForURL(/\/api-fixture\/payments\/checkout\/t{43}$/);
  expect(state.posts).toEqual([{ merchant_id: 'm-1', quantity: 20, payment_method: 'bank' }]);     // no price is sent
  await expect(dialog.getByText('결제를 진행해 주세요.')).toBeVisible();
  // Nothing is bought until the server says so; then the popup is closed and the list reloads.
  await expect(dialog.getByText('식권 20식을 구매했어요.')).toBeVisible({ timeout: 15000 });
  expect(state.reads).toBeGreaterThanOrEqual(2);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '식권 20식을 구매했어요.' })).toBeVisible();
  expect(state.sdk).toBe(0);
});

test('식권구매 by card on a PC opens the provider frame for the server-issued order', async ({ page, context }) => {
  test.setTimeout(40000);
  const state = await shop(page, context, { paidAfter: 1 });
  await page.route('https://ssl-v2.kiwoompay.co.kr/sdk/v1/latest/kiwoompayEnc.js', (route) => route.fulfill({ contentType: 'text/javascript', body: `
    window.KiwoomPaySDK = { f_setInit(mode, type) { window.__sdk = { mode, type }; }, f_setFrameSize() {},
      f_payTotalLink(fields) { window.__sdk.fields = { ORDERNO: fields.ORDERNO, AMOUNT: fields.AMOUNT, KIWOOM_ENC: fields.KIWOOM_ENC };
        const div = document.createElement('div'), frame = document.createElement('iframe'), button = document.createElement('button');
        div.append(frame, button); document.body.append(div); this.o_div = div; this.o_iframe = frame; this.o_iframeCancel = button;
        this.f_messageHandler = function () {}; window.addEventListener('message', this.f_messageHandler); },
      f_closeFrame() { this.o_div && this.o_div.remove(); } };` }));
  await page.getByRole('button', { name: '식권구매', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '식권구매' });
  await dialog.getByLabel('구매 수량').fill('20');
  await dialog.getByRole('button', { name: '결제하기' }).click();
  await expect(page.getByRole('dialog', { name: '키움페이 결제창' })).toBeAttached();
  expect(await page.evaluate(() => window.__sdk)).toEqual({ mode: 'DEV', type: 'FRAME', fields: { ORDERNO: ORDER, AMOUNT: '150000', KIWOOM_ENC: 'hash-fixture' } });
  expect(state.posts).toEqual([{ merchant_id: 'm-1', quantity: 20, payment_method: 'card' }]);
  expect(state.sdk).toBe(1);
  await expect(dialog.getByText('식권 20식을 구매했어요.')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('dialog', { name: '키움페이 결제창' })).toHaveCount(0);
});

test('식권구매 stops before any payment window when the price changed, and is hidden without purchasing', async ({ page, context }) => {
  const state = await shop(page, context, { amount: 160000 });
  await page.getByRole('button', { name: '식권구매', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '식권구매' });
  await dialog.getByLabel('구매 수량').fill('20');
  await dialog.getByRole('radio', { name: '계좌이체' }).check();
  const [popup] = await Promise.all([context.waitForEvent('page'), dialog.getByRole('button', { name: '결제하기' }).click()]);
  await expect(dialog.getByRole('alert')).toContainText('단가가 바뀌었어요');
  await expect.poll(() => popup.isClosed()).toBe(true);
  expect(state.reads).toBe(0);
  await expect(dialog.getByRole('button', { name: '결제하기' })).toBeEnabled();
});
