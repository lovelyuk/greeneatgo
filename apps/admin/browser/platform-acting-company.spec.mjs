import { test, expect } from '@playwright/test';
import { adminLogin, adminFixtureData } from './admin-fixture.mjs';

// A platform admin picks a restaurant and a company, then manages that company's
// profile and staff as if on the company's own admin page.
const COMPANY = '33333333-3333-4333-8333-333333333333';
const merchants = { items: [{ id: 'm-1', name: '합성 식당', owner_phone: null, category: '한식', avg_price: 8000, status: 'active', created_at: '2026-11-01T00:00:00Z' }] };
const companies = { items: [
  { company_id: COMPANY, name: '합성테크', biz_reg_no: '123-45-67890', sub_biz_no: '0001', company_status: 'invited', contact_email: null, link_status: 'active', subsidy_enabled: true, employee_count: 0, staged_count: 2, admin_count: 0 },
  { company_id: '55555555-5555-4555-8555-555555555555', name: '해지상사', biz_reg_no: '214-86-50345', sub_biz_no: null, company_status: 'active', contact_email: null, link_status: 'paused', subsidy_enabled: false, employee_count: 3, staged_count: 0, admin_count: 1 },
] };
const platformMe = adminFixtureData('platform_admin')['/me'];
const companyData = adminFixtureData('company_admin');
const actingMe = { ...platformMe, company_id: COMPANY, company: companyData['/me'].company, invite_code: 'GE-ABC123',
  acting: { company_id: COMPANY, company_name: '합성테크', sections: ['company-info', 'employees'] } };

async function open(page, context) {
  const seen = [];
  const calls = await adminLogin(page, context, { role: 'platform_admin', overrides: { '/admin/platform/merchants': merchants } });
  // Registered after the fixture, so these answer first. The acting header decides what /me returns.
  await page.route('**/api-fixture/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api-fixture', '');
    const acting = request.headers()['x-acting-company'] ?? null;
    seen.push({ method: request.method(), path, acting, body: request.postDataJSON?.() ?? null });
    const ok = (data) => route.fulfill({ json: { ok: true, data, error: null } });
    if (path === '/me') return ok(acting ? actingMe : platformMe);
    if (path === '/admin/platform/merchants/m-1/companies') return ok(companies);
    if (path === '/admin/employees' && request.method() === 'GET') return acting ? ok(companyData['/admin/employees']) : route.fulfill({ status: 403, json: { detail: { code: 'FORBIDDEN', message: '회사관리자만 조회할 수 있어요' } } });
    if (path === '/admin/employees/invites') return ok({ invite: { display_name: request.postDataJSON().name, status: 'invited' } });
    if (path === '/me/company') return ok({ company: { ...actingMe.company, ...request.postDataJSON() } });
    return route.fallback();
  });
  return { calls, seen };
}

test('pick a restaurant and a company, then manage its staff and profile; other menus are not offered', async ({ page, context }) => {
  const { seen } = await open(page, context);
  await expect(page.getByRole('heading', { name: '업체 대신 관리' })).toBeVisible();
  await page.getByLabel('식당 선택').selectOption('m-1');
  const row = page.getByRole('row', { name: /합성테크/ });
  await expect(row).toContainText('종사업장 0001');
  await expect(row).toContainText('가입 0명 · 등록 대기 2명');
  // A company whose contract ended cannot be opened.
  await expect(page.getByRole('row', { name: /해지상사/ }).getByRole('button', { name: '업체 화면 열기' })).toBeDisabled();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/acting-1-pick.png`, fullPage: true });
  expect(seen.every((call) => call.acting === null)).toBe(true); // nothing carries the header before a company is opened

  await row.getByRole('button', { name: '업체 화면 열기' }).click();
  const nav = page.getByRole('navigation', { name: '업체 관리자 메뉴' });
  await expect(nav).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '대신 관리하고 있어요' })).toContainText('합성테크');
  // Only the two screens the server allows.
  for (const name of ['회사 정보', '사원 관리']) await expect(nav.getByRole('button', { name })).toBeVisible();
  for (const name of ['대시보드', '식당 관리', '청구 내역', '세금계산서', '사용 내역']) await expect(nav.getByRole('button', { name })).toHaveCount(0);
  // Staff list of that company; no join approvals, and every call from here names the company.
  await expect(page.locator('.employee-panel').getByRole('cell', { name: '김하늘', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '가입 요청 승인' })).toHaveCount(0);
  const afterOpen = seen.filter((call) => call.acting);
  expect(afterOpen.length).toBeGreaterThan(0);
  expect(afterOpen.every((call) => call.acting === COMPANY)).toBe(true);
  expect(afterOpen.map((call) => call.path)).not.toContain('/admin/settlements');
  expect(afterOpen.map((call) => call.path)).not.toContain('/admin/meal-policy');
  expect(afterOpen.map((call) => call.path)).not.toContain('/admin/join-requests');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/acting-2-staff.png` });

  // Add one employee.
  await page.getByRole('button', { name: '+ 직원 추가' }).click();
  const dialog = page.getByRole('dialog', { name: '직원 추가' });
  await dialog.getByLabel('이름').fill('박신입');
  await dialog.getByLabel('전화번호').fill('010-3333-4444');
  await dialog.getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(() => seen.find((call) => call.path === '/admin/employees/invites')?.acting).toBe(COMPANY);
  await expect(page.getByText('박신입님을 등록했어요. 앱에 가입하면 바로 연결돼요.')).toBeVisible();

  // Editing an employee offers no point fields.
  await page.getByRole('button', { name: '김하늘 관리' }).click();
  await expect(page.getByText('포인트 충전과 조정은 업체 관리자만 할 수 있어요.')).toBeVisible();
  await expect(page.getByLabel('즉시 포인트 충전')).toHaveCount(0);
  await expect(page.getByLabel('조정 후 목표 잔액')).toHaveCount(0);
  await page.getByRole('button', { name: '닫기' }).last().click();

  // Company profile.
  await nav.getByRole('button', { name: '회사 정보' }).click();
  await expect(page.getByLabel('상호')).toHaveValue('합성테크');
  await expect(page.getByRole('button', { name: '관리자 정보 설정' })).toHaveCount(0); // that is the platform admin's own account
  await page.getByRole('button', { name: '수정', exact: true }).click();
  await page.getByLabel('대표자').fill('홍길동');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(() => seen.find((call) => call.path === '/me/company')?.body?.representative_name).toBe('홍길동');
  expect(seen.find((call) => call.path === '/me/company').acting).toBe(COMPANY);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/acting-3-profile.png` });

  // Leave: back on the platform screen, and the header is gone.
  const before = seen.length;
  await page.getByRole('status').getByRole('button', { name: '업체 선택으로 돌아가기' }).click();
  await expect(page.getByRole('heading', { name: '플랫폼 관리', exact: true })).toBeVisible();
  expect(seen.slice(before).length).toBeGreaterThan(0);
  expect(seen.slice(before).every((call) => call.acting === null)).toBe(true);
});

test('a refused company keeps the platform screen and sends no header afterwards', async ({ page, context }) => {
  const { seen } = await open(page, context);
  await page.route('**/api-fixture/me', (route) => route.request().headers()['x-acting-company']
    ? route.fulfill({ status: 403, json: { detail: { code: 'FORBIDDEN', message: '대신 관리할 업체를 찾을 수 없어요' } } })
    : route.fallback());
  await page.getByLabel('식당 선택').selectOption('m-1');
  await page.getByRole('row', { name: /합성테크/ }).getByRole('button', { name: '업체 화면 열기' }).click();
  await expect(page.getByText('대신 관리할 업체를 찾을 수 없어요')).toBeVisible();
  await expect(page.getByRole('heading', { name: '플랫폼 관리', exact: true })).toBeVisible();
  const before = seen.length;
  await page.getByRole('button', { name: '새로고침' }).click();
  await expect.poll(() => seen.length).toBeGreaterThan(before);
  expect(seen.slice(before).every((call) => call.acting === null)).toBe(true);
});

test('an invited company is activated from the list: one confirmed request, then the row reads 사용 중', async ({ page, context }) => {
  const { seen } = await open(page, context);
  let status = 'invited';
  await page.route('**/api-fixture/admin/platform/merchants/m-1/companies**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api-fixture', '');
    seen.push({ method: request.method(), path, acting: request.headers()['x-acting-company'] ?? null, body: null });
    if (request.method() === 'POST') { status = 'active'; return route.fulfill({ json: { ok: true, data: { company_id: COMPANY, company_status: 'active', changed: true }, error: null } }); }
    return route.fulfill({ json: { ok: true, data: { items: companies.items.map((c) => (c.company_id === COMPANY ? { ...c, company_status: status } : c)) }, error: null } });
  });
  await page.getByLabel('식당 선택').selectOption('m-1');
  const row = page.getByRole('row').filter({ hasText: '합성테크' });
  await expect(row.getByText('활성화 전')).toBeVisible();
  await expect(page.getByText('초대 중')).toHaveCount(0);   // no invitation need have been sent
  await expect(page.getByRole('row').filter({ hasText: '해지상사' }).getByRole('button', { name: '활성화' })).toHaveCount(0);   // already active: no button
  if (process.env.SHOT_DIR) { await row.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT_DIR}/platform-activate-before.png` }); }

  page.once('dialog', (dialog) => dialog.dismiss());                   // asked first; saying no sends nothing
  await row.getByRole('button', { name: '활성화' }).click();
  expect(seen.filter((call) => call.method === 'POST')).toEqual([]);

  page.once('dialog', (dialog) => { expect(dialog.message()).toContain('합성테크'); dialog.accept(); });
  await row.getByRole('button', { name: '활성화' }).click();
  await expect(page.getByText('합성테크 업체를 활성화했어요.')).toBeVisible();
  await expect(row.getByText('사용 중')).toBeVisible();
  await expect(row.getByRole('button', { name: '활성화' })).toHaveCount(0);
  expect(seen.filter((call) => call.method === 'POST').map((call) => [call.path, call.acting])).toEqual([[`/admin/platform/merchants/m-1/companies/${COMPANY}/activate`, null]]);
  if (process.env.SHOT_DIR) { await row.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT_DIR}/platform-activate-after.png` }); }
});
