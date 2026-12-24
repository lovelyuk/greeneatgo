import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

// 식권충전: phone -> member -> quantity (paid or free) -> 추가, and the charge history with 회수.
const MEMBER = '66666666-6666-4666-8666-666666666666';
const PRODUCT = '77777777-7777-4777-8777-777777777777';
const EMPLOYEE = '88888888-8888-4888-8888-888888888888';
const charge = (n, extra = {}) => ({ order_id: `GE-M-0000000000000000000${n}`, created_at: '2026-12-16T03:00:00+00:00', kind: 'paid', member_name: '김*늘', member_phone: '010-****-5678',
  quantity: 3, used_count: 0, unit_price: 8000, amount: 24000, memo: '계좌이체', charged_by: '사장님', status: 'active', revoke_reason: null, revoked_at: null, can_revoke: true, ...extra });

async function open(page, context) {
  const state = { posts: [], lookups: [], items: [charge(1), charge(2, { kind: 'free', amount: 0, unit_price: 0, quantity: 2, used_count: 1, can_revoke: false, memo: null })], balance: 2, companyBalance: 1 };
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
      const company = body.user_id === EMPLOYEE;
      if (company) state.companyBalance += body.quantity; else state.balance += body.quantity;
      state.items = [charge(9, { quantity: body.quantity, kind: body.kind, unit_price: body.unit_price ?? 0, amount: (body.unit_price ?? 0) * body.quantity, memo: body.memo ?? null,
        ...(company ? { mode: 'company', company_name: '보조상사', company_subsidy_amount: 1500, company_charge_amount: 1500 * body.quantity } : {}) }), ...state.items];
      return route.fulfill({ status: 201, json: { ok: true, data: { order_id: 'GE-M-00000000000000000009', quantity: body.quantity, duplicate: false,
        balance: company ? state.companyBalance : state.balance, mode: company ? 'company' : 'personal', company_charge_amount: company ? 1500 * body.quantity : 0 } } });
    }
    if (path.endsWith('/member')) {
      state.lookups.push(url.searchParams.get('phone'));
      if (url.searchParams.get('phone') === '01077778888') return route.fulfill({ json: { ok: true, data: { user_id: EMPLOYEE, name: '박*원', phone: '010-****-8888',
        member_type: '보조금 회사 직원', company_name: '보조상사', voucher_balance: state.companyBalance, charge_mode: 'company', company_subsidy_amount: 1500, restaurant_subsidy_amount: 0 } } });
      if (url.searchParams.get('phone') !== '01012345678') return route.fulfill({ status: 404, json: { detail: { code: 'MEMBER_NOT_FOUND', message: '이 번호로 가입한 회원이 없어요. 앱에서 먼저 가입해야 해요' } } });
      return route.fulfill({ json: { ok: true, data: { user_id: MEMBER, name: '김*늘', phone: '010-****-5678', member_type: '개인 회원', company_name: null, voucher_balance: state.balance, charge_mode: 'personal', company_subsidy_amount: 0, restaurant_subsidy_amount: 0 } } });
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
  await expect(page.locator('.voucher-charge-company')).toHaveCount(0);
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


test('식권충전 for an employee of a subsidized company goes into company vouchers at the employee price', async ({ page, context }) => {
  const { state } = await open(page, context);
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권충전', exact: true }).click();
  const search = page.getByRole('form', { name: '회원 조회' });
  await search.getByLabel('휴대폰 번호').fill('010-7777-8888');
  await search.getByRole('button', { name: '조회' }).click();
  const member = page.getByLabel('조회한 회원');
  await expect(member).toContainText('보조금 회사 직원 · 보조상사');
  await expect(member).toContainText('회사 식권');
  await expect(member).toContainText('1장');
  await expect(page.locator('.voucher-charge-company')).toContainText('회사 보조금 식권으로 들어가요');
  await expect(page.locator('.voucher-charge-company')).toContainText('₩1,500');
  const form = page.getByRole('form', { name: '식권 넣기' });
  // default = product price 8,000 - company 1,500 = what the employee pays
  await expect(form.getByLabel('1장 금액')).toHaveValue('6500');
  await form.getByLabel('식권 매수').fill('2');
  await expect(form.getByRole('status')).toHaveText('직원 부담 ₩13,000 · 회사 청구 ₩3,000');
  if (process.env.SHOT_DIR) { await page.mouse.move(0, 0); await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT_DIR}/voucher-charge-company.png`, fullPage: true }); }
  const asked = [];
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.accept(); });
  await form.getByRole('button', { name: '추가' }).click();
  await expect(page.getByRole('status').filter({ hasText: '회사(보조금) 식권 2장을 넣었어요' })).toContainText('회사 식권 3장 · 회사 청구 ₩3,000');
  expect(asked[0]).toContain('회사(보조금) 식권 2장');
  expect(asked[0]).toContain('회사 QR');
  expect(asked[0]).toContain('직원 부담 ₩13,000');
  expect(asked[0]).toContain('회사 청구 ₩3,000 (1장 ₩1,500');
  expect({ ...state.posts[0].body, idempotency_key: 'x' }).toEqual({ user_id: EMPLOYEE, product_id: PRODUCT, quantity: 2, kind: 'paid', unit_price: 6500, idempotency_key: 'x' });
  const row = page.locator('.voucher-charge-table tbody tr').first();
  await expect(row).toContainText('회사 식권 · 보조상사');
  // free (old voucher exchange): nobody is billed, and the question says so
  await form.getByRole('radio', { name: /무료/ }).check();
  await form.getByLabel('식권 매수').fill('1');
  await expect(form.getByRole('status')).toHaveText('직원 부담 ₩0 · 회사 청구 ₩0');
  await expect(form.getByRole('radio', { name: /이전 식권 교환·서비스 \(회사 청구 없음\)/ })).toBeChecked();
  page.once('dialog', (dialog) => { asked.push(dialog.message()); dialog.dismiss(); });
  await form.getByRole('button', { name: '추가' }).click();
  expect(asked[1]).toContain('회사 청구 없음 (이전 식권 교환·서비스)');
  expect(asked[1]).not.toContain('회사 정산에 들어가요');
  // taking a company charge back says the company charge goes too
  await row.getByRole('button', { name: /회수/ }).click();
  await expect(page.getByRole('dialog', { name: '식권 회수' })).toContainText('회사 청구 ₩3,000도 함께 취소');
});

test('식권충전 again to the same member within a minute asks first, also after a reload', async ({ page, context }) => {
  const { state } = await open(page, context);
  // The server's rule: a recent charge is refused until the admin confirms.
  await page.route('**/api-fixture/admin/merchant/voucher-charge', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    if (state.posts.some((post) => post.charged) && !body.confirm_repeat) {
      state.posts.push({ body, refused: true });
      return route.fulfill({ status: 409, json: { detail: { code: 'RECENT_CHARGE', message: '식권 4장을 이미 넣었어요.' } } });
    }
    state.posts.push({ body, charged: true });
    return route.fulfill({ status: 201, json: { ok: true, data: { order_id: 'GE-M-00000000000000000009', quantity: body.quantity, duplicate: false, balance: 3, mode: 'personal' } } });
  });
  const form = page.getByRole('form', { name: '식권 넣기' });
  const find = async () => {
    await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '식권충전', exact: true }).click();
    await page.getByRole('form', { name: '회원 조회' }).getByLabel('휴대폰 번호').fill('010-1234-5678');
    await page.getByRole('form', { name: '회원 조회' }).getByRole('button', { name: '조회' }).click();
    await form.getByRole('radio', { name: /무료/ }).check();
  };
  const press = async (...answers) => {
    const asked = [];
    const answer = (dialog) => { asked.push(dialog.message()); return answers[asked.length - 1] ? dialog.accept() : dialog.dismiss(); };
    page.on('dialog', answer);
    await form.getByRole('button', { name: '추가' }).click();
    await expect.poll(() => asked.length).toBe(answers.length);
    await expect(form.getByRole('button', { name: '추가' })).toBeEnabled();
    page.off('dialog', answer);
    return asked;
  };
  const charged = () => state.posts.filter((post) => post.charged).length;
  await find();
  expect(await press(true)).toHaveLength(1);      // the first charge: only the usual question
  expect(charged()).toBe(1);

  await page.reload();
  await find();
  const asked = await press(true, false);         // warned, declined
  expect(asked[1]).toBe('⚠️ 중복 충전 확인\n식권 4장을 이미 넣었어요.\n김*늘님(010-****-5678)에게 1장을 또 넣을까요?');
  expect(charged()).toBe(1);
  await expect(page.getByRole('status').filter({ hasText: '추가로 넣지 않았어요' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await press(true, true);                        // warned, wanted: the same request with the confirmation
  expect(charged()).toBe(2);
  const [refused, sent] = state.posts.slice(-2);
  expect(sent.body).toEqual({ ...refused.body, confirm_repeat: true });
});
