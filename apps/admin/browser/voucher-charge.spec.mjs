import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 식권충전: phone -> member -> quantity (paid or free) -> 추가, and the charge history with 회수.
const MEMBER = '66666666-6666-4666-8666-666666666666';
const PRODUCT = '77777777-7777-4777-8777-777777777777';
const charge = (n, extra = {}) => ({ order_id: `GE-M-0000000000000000000${n}`, created_at: '2026-12-16T03:00:00+00:00', kind: 'paid', member_name: '김*늘', member_phone: '010-****-5678',
  quantity: 3, used_count: 0, unit_price: 8000, amount: 24000, memo: '계좌이체', charged_by: '사장님', status: 'active', revoke_reason: null, revoked_at: null, can_revoke: true, ...extra });

async function open(page, context) {
  const state = { posts: [], lookups: [], items: [charge(1), charge(2, { kind: 'free', amount: 0, unit_price: 0, quantity: 2, used_count: 1, can_revoke: false, memo: null })], balance: 2 };
  const calls = await adminLogin(page, context, { role: 'merchant_admin' });
  await page.route('**/api-fixture/admin/merchant/voucher-charge**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api-fixture', '');
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      state.posts.push({ path, body });
      if (path.endsWith('/revoke')) {
        state.items = state.items.map((item) => (path.includes(item.order_id) ? { ...item, status: 'revoked', revoke_reason: body.reason, can_revoke: false } : item));
        return route.fulfill({ json: { ok: true, data: { revoked: true } } });
      }
      state.balance += body.quantity;
      state.items = [charge(9, { quantity: body.quantity, kind: body.kind, unit_price: body.unit_price ?? 0, amount: (body.unit_price ?? 0) * body.quantity, memo: body.memo ?? null }), ...state.items];
      return route.fulfill({ status: 201, json: { ok: true, data: { order_id: 'GE-M-00000000000000000009', quantity: body.quantity, balance: state.balance, duplicate: false } } });
    }
    if (path.endsWith('/member')) {
      state.lookups.push(url.searchParams.get('phone'));
      if (url.searchParams.get('phone') === '01055556666') return route.fulfill({ json: { ok: true, data: { user_id: 'sub-1', name: '최*정', phone: '010-****-6666', member_type: '보조금 회사 직원', company_name: '보조금상사', voucher_balance: 0, chargeable: false, blocked_reason: '보조금 계약 회사 직원은 식권충전을 할 수 없어요. 회사 지원 식권은 직원이 앱에서 직접 구매해요' } } });
      if (url.searchParams.get('phone') !== '01012345678') return route.fulfill({ status: 404, json: { detail: { code: 'MEMBER_NOT_FOUND', message: '이 번호로 가입한 회원이 없어요. 앱에서 먼저 가입해야 해요' } } });
      return route.fulfill({ json: { ok: true, data: { user_id: MEMBER, name: '김*늘', phone: '010-****-5678', member_type: '개인 회원', company_name: null, voucher_balance: state.balance } } });
    }
    return route.fulfill({ json: { ok: true, data: { products: [{ id: PRODUCT, name: '1장', unit_price: 8000 }, { id: 'p10', name: '10장 묶음', unit_price: 7500 }], items: state.items, max_quantity: 100 } } });
  });
  return { state, calls };
}

test('식권충전 sits under the logout button after a divider and charges a member found by phone', async ({ page, context }) => {
  const { state } = await open(page, context);
  const nav = page.getByRole('navigation', { name: '식당 관리자 메뉴' });
  const logout = nav.getByRole('button', { name: '로그아웃', exact: true });
  const entry = nav.getByRole('button', { name: '식권충전', exact: true });
  const divider = nav.locator('.merchant-nav-divider-after-logout');
  const [logoutBox, dividerBox, entryBox] = [await logout.boundingBox(), await divider.boundingBox(), await entry.boundingBox()];
  expect(dividerBox.y).toBeGreaterThanOrEqual(logoutBox.y + logoutBox.height - 1);
  expect(entryBox.y).toBeGreaterThanOrEqual(dividerBox.y);
  await entry.click();
  await expect(entry).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '식권충전', exact: true })).toBeVisible();

  const search = page.getByRole('form', { name: '회원 조회' });
  // A partial number is not sent.
  await search.getByLabel('휴대폰 번호').fill('0101234');
  await search.getByRole('button', { name: '조회' }).click();
  await expect(page.getByRole('alert')).toContainText('끝까지 입력');
  expect(state.lookups).toEqual([]);
  await search.getByLabel('휴대폰 번호').fill('010-0000-1111');
  await search.getByRole('button', { name: '조회' }).click();
  await expect(page.getByRole('alert')).toContainText('가입한 회원이 없어요');
  await expect(page.getByRole('form', { name: '식권 넣기' })).toHaveCount(0);
  await search.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await search.getByRole('button', { name: '조회' }).click();
  const member = page.getByLabel('조회한 회원');
  await expect(member).toContainText('김*늘');
  await expect(member).toContainText('010-****-5678');
  await expect(member).toContainText('2장');
  expect(state.lookups.at(-1)).toBe('01012345678');

  const form = page.getByRole('form', { name: '식권 넣기' });
  await expect(form.getByLabel('1장 금액')).toHaveValue('8000');
  await form.getByLabel('식권 매수').fill('0');
  await expect(form.getByRole('button', { name: '추가' })).toBeDisabled();
  await form.getByLabel('식권 매수').fill('3');
  await expect(form.getByRole('status')).toHaveText('합계 ₩24,000');
  await form.getByLabel('메모').fill('계좌이체 입금 확인');
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/voucher-charge.png`, fullPage: true }); }
  // Declined: nothing is sent.
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await form.getByRole('button', { name: '추가' }).click();
  expect(asked[0]).toContain('식권 3장');
  expect(asked[0]).toContain('유료 · ₩24,000');
  expect(state.posts).toEqual([]);
  page.once('dialog', (dialog) => dialog.accept());
  await form.getByRole('button', { name: '추가' }).click();
  await expect(page.getByRole('status').filter({ hasText: '식권 3장을 넣었어요' })).toContainText('보유 식권 5장');
  expect(state.posts).toHaveLength(1);
  const sent = state.posts[0].body;
  expect({ ...sent, idempotency_key: 'x' }).toEqual({ user_id: MEMBER, product_id: PRODUCT, quantity: 3, kind: 'paid', unit_price: 8000, memo: '계좌이체 입금 확인', idempotency_key: 'x' });
  expect(sent.idempotency_key.length).toBeGreaterThan(20);
  await expect(member).toContainText('5장');
  await expect(page.locator('.voucher-charge-table tbody tr')).toHaveCount(3);

  // Free: no price is asked for or sent.
  await form.getByRole('radio', { name: /무료/ }).check();
  await expect(form.getByLabel('1장 금액')).toHaveCount(0);
  await expect(form.getByRole('status')).toHaveText('무료 지급 · ₩0');
  await form.getByLabel('식권 매수').fill('1');
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.accept(); });
  await form.getByRole('button', { name: '추가' }).click();
  await expect(page.getByRole('status').filter({ hasText: '식권 1장을 넣었어요' })).toBeVisible();
  expect(asked.at(-1)).toContain('무료 지급');
  const free = state.posts[1].body;
  expect(free.kind).toBe('free');
  expect('unit_price' in free).toBe(false);
  expect(free.idempotency_key).not.toBe(sent.idempotency_key);
});

test('식권충전 history: an unused charge is taken back with a reason, a used one is not', async ({ page, context }) => {
  const { state } = await open(page, context);
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권충전', exact: true }).click();
  const table = page.locator('.voucher-charge-table');
  await expect(table.locator('thead th')).toHaveText(['일시', '회원', '구분', '매수', '사용', '금액', '메모', '처리자', '관리']);
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('유료');
  await expect(rows.nth(0)).toContainText('₩24,000');
  await expect(rows.nth(1)).toContainText('무료');
  await expect(rows.nth(1)).toContainText('사용함');
  await expect(rows.nth(1).getByRole('button')).toHaveCount(0);
  await rows.nth(0).getByRole('button', { name: /회수/ }).click();
  const dialog = page.getByRole('dialog', { name: '식권 회수' });
  await expect(dialog).toContainText('식권 3장을 모두 회수');
  await expect(dialog).toContainText('받은 돈은 직접 돌려주셔야 합니다');
  await expect(dialog.getByRole('button', { name: '회수', exact: true })).toBeDisabled();
  await dialog.getByLabel('회수 사유').fill('번호를 잘못 입력');
  await dialog.getByRole('button', { name: '회수', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '회수했어요' })).toBeVisible();
  expect(state.posts).toEqual([{ path: '/admin/merchant/voucher-charge/GE-M-00000000000000000001/revoke', body: { reason: '번호를 잘못 입력' } }]);
  await expect(rows.nth(0)).toContainText('회수됨');
  await expect(rows.nth(0)).toContainText('회수: 번호를 잘못 입력');
});


test('a subsidy company employee is shown but cannot be charged', async ({ page, context }) => {
  const { state } = await open(page, context);
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권충전', exact: true }).click();
  const search = page.getByRole('form', { name: '회원 조회' });
  await search.getByLabel('휴대폰 번호').fill('010-5555-6666');
  await search.getByRole('button', { name: '조회' }).click();
  await expect(page.getByLabel('조회한 회원')).toContainText('보조금 회사 직원 · 보조금상사');
  await expect(page.getByRole('status').filter({ hasText: '식권충전을 할 수 없어요' })).toBeVisible();
  await expect(page.getByRole('form', { name: '식권 넣기' })).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/voucher-charge-subsidy.png` });
  expect(state.posts).toEqual([]);
});
