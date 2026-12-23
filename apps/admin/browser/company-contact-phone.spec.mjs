import { test, expect } from '@playwright/test';
import { adminLogin, adminFixtureData } from './admin-fixture.mjs';

// 업체 상세에서 담당자 연락처(휴대폰)를 고친다 — 문자는 나가지 않는다.
const base = adminFixtureData('merchant_admin')['/admin/merchant/companies'].items[0];
const company = (id, name, extra = {}) => ({ ...base, id: `link-${id}`, company_id: `company-${id}`, invite: null, ...extra,
  company: { ...base.company, id: `company-${id}`, name, contact_phone: '01011112222' } });
const items = { items: [
  company('a', '대기 업체', { invite: { status: 'pending', token: 'pending-token', email: 'a@example.invalid', email_send_status: 'sent' } }),
  company('c', '가입한 업체', { invite: { status: 'accepted', token: 'used-token', email: 'c@example.invalid', email_send_status: 'sent' } }),
  company('e', '해지한 업체', { status: 'paused', ended_at: '2026-11-30T01:00:00Z' }),
] };

async function open(page, context, reply) {
  const calls = await adminLogin(page, context, { overrides: { '/admin/merchant/companies': items } });
  await page.route('**/api-fixture/admin/merchant/companies/*/contact-phone', (route) => {
    const body = route.request().postDataJSON();
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    calls.push({ method: route.request().method(), path: new URL(route.request().url()).pathname.replace('/api-fixture', ''), body });
    if (reply) return route.fulfill(reply);
    return route.fulfill({ json: { ok: true, error: null, data: { company: { id, contact_phone: body.contact_phone.replace(/[^0-9]/g, '') }, invite_pending: id === 'company-a' } } });
  });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '업체 정보' }).click();
  return calls;
}
const row = (page, name) => page.locator('.company-list-page tbody tr').filter({ hasText: name });
const writes = (calls) => calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path} ${JSON.stringify(call.body ?? null)}`);

test('the contact phone is changed in the detail and the new number shows at once', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '가입한 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '연락처 변경', exact: true }).click();
  const input = page.getByLabel('새 연락처');
  await expect(input).toHaveValue('01011112222');
  await input.fill('010-3333-4444');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-contact-phone-edit.png` });
  await page.getByRole('button', { name: '연락처 저장' }).click();
  await expect(page.getByText('연락처를 바꿨어요.', { exact: true })).toBeVisible();
  expect(writes(calls)).toEqual(['PATCH /admin/merchant/companies/company-c/contact-phone {"contact_phone":"010-3333-4444"}']);
  await expect(page.getByLabel('새 연락처')).toHaveCount(0);
  await expect(page.locator('.contract-modal').getByText('01033334444')).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/company-contact-phone.png` });
});

test('with an invitation still waiting, the message says how to send it to the new number', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '대기 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '연락처 변경', exact: true }).click();
  await page.getByLabel('새 연락처').fill('01055556666');
  await page.getByRole('button', { name: '연락처 저장' }).click();
  await expect(page.getByText("연락처를 바꿨어요. 초대 문자는 업체 목록의 재전송 버튼으로 새 번호에 보낼 수 있어요.")).toBeVisible();
  expect(writes(calls)).toHaveLength(1);
});

test('a refused number keeps the editor open with the reason', async ({ page, context }) => {
  const calls = await open(page, context, { status: 422, json: { detail: { code: 'INVALID_PHONE', message: '휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요' } } });
  await row(page, '가입한 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '연락처 변경', exact: true }).click();
  await page.getByLabel('새 연락처').fill('02-123-4567');
  await page.getByRole('button', { name: '연락처 저장' }).click();
  await expect(page.locator('.contract-modal').getByText('휴대폰 번호를 010으로 시작하는 숫자로 입력해 주세요')).toBeVisible();
  await expect(page.getByLabel('새 연락처')).toHaveValue('02-123-4567');
  expect(writes(calls)).toHaveLength(1);
});

test('cancel saves nothing, e-mail editing still works beside it, and an ended contract has no button', async ({ page, context }) => {
  const calls = await open(page, context);
  await row(page, '대기 업체').getByRole('button', { name: '상세' }).click();
  await page.getByRole('button', { name: '연락처 변경', exact: true }).click();
  await page.getByRole('button', { name: '연락처 변경 취소' }).click();
  await expect(page.getByLabel('새 연락처')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '변경', exact: true })).toHaveCount(1); // the e-mail one
  await page.getByRole('button', { name: '닫기' }).first().click();
  await row(page, '해지한 업체').getByRole('button', { name: '상세' }).click();
  await expect(page.getByRole('button', { name: '연락처 변경', exact: true })).toHaveCount(0);
  expect(writes(calls)).toEqual([]);
});
