import { test, expect } from '@playwright/test';
import { adminLogin, adminFixtureData } from './admin-fixture.mjs';

// 업체 추가 is no longer a tab: adding a company and inviting its admin happen in 업체 목록.
const base = adminFixtureData('merchant_admin')['/admin/merchant/companies'].items[0];
const company = (id, name, extra = {}, companyExtra = {}) => ({ ...base, id: `link-${id}`, company_id: `company-${id}`, invite: null, ...extra,
  company: { ...base.company, id: `company-${id}`, name, contact_email: `${id}@example.invalid`, contact_phone: '010-1111-2222', ...companyExtra } });
const items = { items: [
  company('a', '초대 전 업체'),
  company('b', '대기 업체', { invite: { status: 'pending', token: 'pending-token', email: 'b@example.invalid', email_send_status: 'sent' } }),
  company('c', '가입한 업체', { invite: { status: 'accepted', token: 'used-token', email: 'c@example.invalid', email_send_status: 'sent' } }),
  company('d', '번호 없는 업체', {}, { contact_email: null, contact_phone: null }),
  company('e', '해지한 업체', { status: 'paused', ended_at: '2026-11-30T01:00:00Z' }),
] };

async function open(page, context) {
  const calls = await adminLogin(page, context, { overrides: { '/admin/merchant/companies': items } });
  // Registered after the fixture, so these answer first: record the call here too.
  const answer = (data) => (route) => {
    calls.push({ method: route.request().method(), path: new URL(route.request().url()).pathname.replace('/api-fixture', ''), body: route.request().postDataJSON() });
    return route.fulfill({ json: { ok: true, data, error: null } });
  };
  await page.route('**/api-fixture/admin/merchant/companies/*/invite/resend', answer({ created: true, invite: { status: 'pending', email_send_status: 'sent' } }));
  await page.route('**/api-fixture/admin/merchant/companies/create-and-link', answer({ invite: { status: 'pending', email_send_status: 'sent' } }));
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '업체 정보' }).click();
  return calls;
}
const row = (page, name) => page.locator('.company-list-page tbody tr').filter({ hasText: name });
const writes = (calls) => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`);

test('the 업체 추가 tab is gone and every company shows its invitation state in the list', async ({ page, context }) => {
  await open(page, context);
  const tabs = page.getByRole('navigation', { name: '업체 정보 페이지' });
  await expect(tabs.getByRole('button')).toHaveText(['업체 목록', '선구매']);
  await expect(row(page, '초대 전 업체')).toContainText('초대 전');
  await expect(row(page, '초대 전 업체').getByRole('button', { name: '초대 보내기' })).toBeVisible();
  await expect(row(page, '대기 업체')).toContainText('초대 대기');
  await expect(row(page, '대기 업체').getByRole('button', { name: '재전송' })).toBeVisible();
  await expect(row(page, '가입한 업체')).toContainText('가입 완료');
  await expect(row(page, '가입한 업체').getByRole('button', { name: /초대 보내기|재전송|링크/ })).toHaveCount(0);
  // The invitation is a text message: a company with no e-mail or number on file can still be invited (the number is asked for).
  await expect(row(page, '번호 없는 업체').getByRole('button', { name: '초대 보내기' })).toBeVisible();
  // An ended contract is not invited.
  await expect(row(page, '해지한 업체').getByRole('button', { name: /초대 보내기|재전송/ })).toHaveCount(0);
  // E-mail and phone are separate columns, and the row's only management button is 상세.
  await expect(page.locator('.company-list-page thead th')).toHaveText(['업체명', '사업자등록번호', '계약 유형', '담당자 이메일', '연락처', '관리자 초대', '관리']);
  for (const name of ['초대 전 업체', '해지한 업체']) await expect(row(page, name).locator('td').last().getByRole('button')).toHaveText(['상세']);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-list-invite.png` });
});

test('sending an invitation asks for the mobile number first; cancelling or a bad number sends nothing', async ({ page, context }) => {
  const calls = await open(page, context);
  const asked = [];
  page.once('dialog', (dialog) => { asked.push([dialog.type(), dialog.message(), dialog.defaultValue()]); dialog.dismiss(); });
  await row(page, '초대 전 업체').getByRole('button', { name: '초대 보내기' }).click();
  expect(asked[0][0]).toBe('prompt');
  expect(asked[0][1]).toContain('초대 전 업체 담당자에게 초대 문자를 보낼까요?');
  expect(asked[0][1]).toContain('문자가 바로 나가요');
  expect(asked[0][2]).toBe('010-1111-2222');                       // the contact number on file is filled in
  expect(writes(calls)).toEqual([]);
  // A landline is refused before anything is sent.
  const dialogs = [];
  const bad = async (dialog) => { dialogs.push(dialog.type()); if (dialog.type() === 'prompt') await dialog.accept('02-123-4567'); else await dialog.accept(); };
  page.on('dialog', bad);
  await row(page, '번호 없는 업체').getByRole('button', { name: '초대 보내기' }).click();
  await expect.poll(() => dialogs).toEqual(['prompt', 'alert']);
  page.off('dialog', bad);
  expect(writes(calls)).toEqual([]);
  // A corrected number is what gets sent.
  page.once('dialog', (dialog) => dialog.accept('010-9999-8888'));
  await row(page, '초대 전 업체').getByRole('button', { name: '초대 보내기' }).click();
  await expect(page.getByText('초대 문자를 보냈어요.')).toBeVisible();
  expect(calls.filter((call) => call.method !== 'GET')).toEqual([{ method: 'POST', path: '/admin/merchant/companies/company-a/invite/resend', body: { phone: '01099998888' } }]);
});

test('a waiting invitation can be mailed again or copied as a link', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '대기 업체').getByRole('button', { name: '링크' }).click();
  await expect(page.getByRole('heading', { name: '업체관리자 초대링크' })).toBeVisible();
  await expect(page.locator('input[readonly]')).toHaveValue(/\/\?invite=pending-token$/);
  expect(writes(calls)).toEqual([]);
});

test('업체 추가 opens the form in the list and creates the company with an invitation', async ({ page, context }) => {
  const calls = await open(page, context);
  await expect(page.getByRole('form', { name: '업체 추가' })).toHaveCount(0);
  await page.getByRole('button', { name: '업체 추가' }).click();
  const form = page.getByRole('form', { name: '업체 추가' });
  await expect(form).toContainText('초대 문자가 바로 나가요');
  await form.getByLabel('신규 회사명').fill('새 거래처');
  await form.getByLabel('담당자 이메일').fill('new@example.invalid');
  await form.getByLabel('담당자 휴대폰 번호').fill('010-1234-5678');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-list-add.png` });
  await form.getByRole('button', { name: '신규 생성 + 문자 초대' }).click();
  await expect(page.getByText('업체를 만들고 초대 문자를 보냈어요.')).toBeVisible();
  const call = calls.find((c) => c.path === '/admin/merchant/companies/create-and-link');
  expect(call.body).toEqual({ name: '새 거래처', contact_email: 'new@example.invalid', contact_phone: '010-1234-5678' });
  await expect(page.getByRole('form', { name: '업체 추가' })).toHaveCount(0); // closes after success
});

test('계약 유형 shows 보조금, 선구매 or 후불', async ({ page, context }) => {
  const typed = { items: [
    company('p', '선구매 업체', { contract: { ...base.contract, prepurchase_enabled: true } }),
    company('s', '보조금 업체', { contract: { ...base.contract, subsidy_enabled: true } }),
    company('l', '후불 업체'),
  ] };
  await adminLogin(page, context, { overrides: { '/admin/merchant/companies': typed } });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '업체 정보', exact: true }).click();
  for (const [name, label] of [['선구매 업체', '선구매'], ['보조금 업체', '보조금'], ['후불 업체', '후불']]) {
    await expect(page.getByRole('row').filter({ hasText: name }).locator('.payment-type-badge')).toHaveText(label);
  }
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/contract-type.png` });
});
