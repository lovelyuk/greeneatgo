// Platform admin 「취소 후 승인(자동환불)」 panel. SYNTHETIC fixtures only; every nonlocal request is blocked.
import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

test.use({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Seoul' });

const ID = '44957b2b-e42e-45d4-8775-68e62c04ca1d';
const pending = {
  id: ID, received_at: '2026-12-17T06:16:02+00:00', transaction_id: 'BGN-SYNTHETIC-1', amount: 500, payment_method: 'BANK', bank_name: '기업',
  order: { order_id: 'GE-S-synthetic', status: 'canceled', amount: 500, product_name: '합성 보조금 식권', merchant_name: '합성 식당' },
  refund: null, status: 'not_attempted', can_retry: true,
};
const done = {
  ...pending, id: '00000000-0000-4000-8000-0000000000cc', transaction_id: 'BGN-SYNTHETIC-2', status: 'succeeded', can_retry: false,
  refund: { id: 'r-2', status: 'succeeded', completed_at: '2026-12-17T06:16:05+00:00', last_trigger: 'callback' },
};
const unknown = {
  ...pending, id: '00000000-0000-4000-8000-0000000000dd', transaction_id: 'BGN-SYNTHETIC-3', status: 'reconciliation_required', can_retry: false,
  refund: { id: 'r-3', status: 'reconciliation_required', failure_message: '키움페이 취소 결과를 확인할 수 없어 수동 거래 대사가 필요해요' },
};

async function login(page, context, refundResult) {
  let items = [pending, done, unknown];
  const calls = await adminLogin(page, context, { role: 'platform_admin', overrides: { '/admin/platform/merchants': { items: [] } } });
  await page.route('**/api-fixture/admin/platform/late-approvals**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api-fixture/, '');
    calls.push({ method: route.request().method(), path });
    if (route.request().method() === 'POST') {
      if (refundResult.status === 'succeeded') items = items.map((i) => (i.id === ID ? { ...i, status: 'succeeded', can_retry: false, refund: { status: 'succeeded', completed_at: '2026-12-18T00:00:00+00:00' } } : i));
      return route.fulfill({ json: { ok: true, data: refundResult } });
    }
    return route.fulfill({ json: { ok: true, data: { items } } });
  });
  // The panel loaded once during login (generic fixture: empty); reload it through this route.
  await expect(page.getByText('취소 후 승인된 거래가 없어요.')).toBeVisible();
  await page.getByRole('button', { name: '취소 후 승인 다시 조회' }).click();
  return calls;
}

test('lists late approvals and refunds one after confirmation', async ({ page, context }) => {
  const calls = await login(page, context, { attempted: true, status: 'succeeded', refund_id: 'r-1' });
  const panel = page.getByRole('heading', { name: '취소 후 승인(자동환불)' });
  await expect(panel).toBeVisible();
  await expect(page.getByText('BGN-SYNTHETIC-1')).toBeVisible();
  await expect(page.getByText('자동 환불됨')).toBeVisible();
  await expect(page.getByText('결과 확인 필요')).toBeVisible();
  // only the never-attempted transaction offers a button; the uncertain one never does
  await expect(page.getByRole('button', { name: '환불하기' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '환불 재시도' })).toHaveCount(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/late-approvals.png`, fullPage: true });
  page.once('dialog', (dialog) => { expect(dialog.message()).toContain('BGN-SYNTHETIC-1'); dialog.accept(); });
  await page.getByRole('button', { name: '환불하기' }).click();
  await expect.poll(() => calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([`/admin/platform/late-approvals/${ID}/refund`]);
  await expect(page.getByText('키움페이 결제를 취소(환불)했어요.')).toBeVisible();
  await expect(page.getByRole('button', { name: '환불하기' })).toHaveCount(0);
});

test('a transaction that is not clearly given up is reported, not refunded', async ({ page, context }) => {
  await login(page, context, { attempted: false, status: 'review_required', review_reason: 'VOUCHERS_ISSUED' });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '환불하기' }).click();
  await expect(page.getByText('자동 환불 대상이 아니에요: 식권이 발급됨. 키움페이 관리자에서 직접 확인해 주세요.')).toBeVisible();
});
