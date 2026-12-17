import { expect, test } from '@playwright/test';
import { adminLogin, adminFixtureData, COMPANY_ID } from './admin-fixture.mjs';

// One company-admin login for several companies (branch offices billed separately).
const OTHER = '99999999-9999-4999-8999-999999999999';
const base = adminFixtureData('company_admin')['/me'];
const meOf = (id) => ({ ...base, company_id: id, company: { ...base.company, id, name: id === OTHER ? '합성테크 판교' : '합성테크' } });

test('a login with one company has no switcher; with two it switches and reloads into the other company', async ({ page, context }) => {
  const state = { current: COMPANY_ID, posts: [], items: [{ company_id: COMPANY_ID, name: '합성테크', biz_reg_no: '123-45-67890', sub_biz_no: null }] };
  await adminLogin(page, context, { role: 'company_admin' });
  await page.route('**/api-fixture/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    if (path === '/me') return route.fulfill({ json: { ok: true, data: meOf(state.current) } });
    if (path === '/admin/company/memberships') return route.fulfill({ json: { ok: true, data: { available: true, items: state.items.map((item) => ({ ...item, current: item.company_id === state.current })) } } });
    if (path === '/admin/company/switch') {
      const body = route.request().postDataJSON();
      state.posts.push(body);
      if (body.company_id === 'refuse') return route.fulfill({ status: 403, json: { detail: { code: 'NOT_A_MEMBER', message: '이 계정에 연결되지 않은 업체예요' } } });
      state.current = body.company_id;
      return route.fulfill({ json: { ok: true, data: { company_id: body.company_id, changed: true } } });
    }
    return route.fallback();
  });
  const nav = page.getByRole('navigation', { name: '업체 관리자 메뉴' });
  await page.reload();
  await expect(nav).toBeVisible();
  await expect(nav.getByLabel('업체 전환')).toHaveCount(0);                       // one company: nothing to switch

  state.items.push({ company_id: OTHER, name: '합성테크 판교', biz_reg_no: '123-45-67890', sub_biz_no: '0001' });
  await page.reload();
  const picker = nav.getByLabel('업체 전환');
  await expect(picker).toHaveValue(COMPANY_ID);
  await expect(picker.locator('option')).toHaveText(['합성테크', '합성테크 판교 (종사업장 0001)']);
  if (process.env.SHOT_DIR) { await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOT_DIR}/company-switch.png` }); }
  await picker.selectOption(OTHER);
  await expect(nav.getByLabel('업체 전환')).toHaveValue(OTHER);                   // after the reload the other company is the current one
  expect(state.posts).toEqual([{ company_id: OTHER }]);
});

test('an invitation to a second company is added to the existing login with its password', async ({ page, context }) => {
  const calls = [];
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === 'http://127.0.0.1:4175' ? route.continue() : route.abort()));
  await adminLogin(page, context, { role: 'company_admin' });
  await page.route('**/api-fixture/invites/tok-2**', (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api-fixture', '');
    calls.push(`${route.request().method()} ${path}`);
    if (path.endsWith('/accept')) return route.fulfill({ status: 409, json: { detail: { code: 'EMAIL_ALREADY_REGISTERED', message: '이미 가입된 이메일이에요. 다른 이메일을 쓰거나 운영자에게 문의해 주세요' } } });
    if (path.endsWith('/claim')) return route.fulfill({ json: { ok: true, data: { invite_status: 'accepted', added_company_id: OTHER } } });
    return route.fulfill({ json: { ok: true, data: { id: 'inv-2', role: 'company_admin', email: 'admin@example.invalid', status: 'pending', expires_at: '2099-01-01T00:00:00+00:00' } } });
  });
  await page.goto('/?invite=tok-2');
  await expect(page.getByText('그 계정의 비밀번호')).toBeVisible();
  await page.getByLabel('비밀번호').fill('synthetic-password-only');
  await page.getByLabel('휴대폰 번호').fill('010-1234-5678');
  await page.getByRole('button', { name: '가입하기' }).click();
  await expect(page.getByText('기존 계정에 이 업체를 추가했어요')).toBeVisible();
  expect(calls).toEqual(['GET /invites/tok-2', 'POST /invites/tok-2/accept', 'POST /invites/tok-2/claim']);
  await expect(page.getByRole('navigation', { name: '업체 관리자 메뉴' })).toBeVisible();
});
