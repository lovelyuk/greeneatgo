// 실시간 매출 → 거래내역: which meals show an amount, and "-" for the ones worth 0.
// SYNTHETIC fixtures only.
import { test, expect } from '@playwright/test';
import { adminLogin } from './admin-fixture.mjs';

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Seoul' });

const row = (id, employee_name, company_name, pay_type, amount, flags = {}) => ({
  id, employee_name, company_name, pay_type, amount, flags, kind: 'spend', created_at: new Date().toISOString(),
});
const items = [
  { ...row(1, '가교환', '합성보조', 'subsidized', 0), company_subsidy_amount: 0 },
  { ...row(2, '나사용', '합성보조', 'subsidized', -8000, { charged_at_purchase: true }), company_subsidy_amount: 1500 },
  { ...row('s1', '나구매', '합성보조', 'subsidized', -16500), company_subsidy_amount: 16500, subsidy_purchase: true },
  { ...row('s2', '나환불', '합성보조', 'subsidized', 1500), kind: 'refund', company_subsidy_amount: 1500, subsidy_purchase: true },
  row(3, '다일반', '일반 고객', 'voucher', -8000), row(4, '라선구', '합성선구', 'ledger', -8000, { prepurchase: true }),
  row(5, '마장부', '합성장부', 'ledger', -8000), row(6, '바개인', '합성장부', 'voucher', -8000),
];
const history = {
  transaction: { total: 32000, count: 6, detail_count: 8, series: [], items },
  payment: { total: 0, gross_total: 0, refund_total: 0, count: 0, detail_count: 0, series: [], items: [] },
  series: [], rows: [], refunds: [], totals: {},
};

test('amounts by kind of member, and a total that matches the rows', async ({ page, context }) => {
  await adminLogin(page, context, { role: 'merchant_admin', overrides: { '/admin/merchant/payment-history': history } });
  await page.getByRole('navigation', { name: '식당 관리자 메뉴' }).getByRole('button', { name: '실시간 매출', exact: true }).click();
  const card = page.locator('.history-detail-card').first();
  const shown = await card.locator('.history-row').evaluateAll((rows) => rows.map((r) => [r.querySelector('.payment-type-badge').textContent, r.querySelector('b').textContent]));
  expect(shown).toEqual([['보조금', '-'], ['보조금', '-'], ['보조금 구매', '₩16,500'], ['보조금 환불', '-₩1,500'], ['일반', '-'], ['선구매', '-'], ['장부', '₩8,000'], ['개인 식권', '-']]);
  await expect(card.locator('header b')).toHaveText('₩23,000');
  // "-" is short: the columns still line up, on a phone too
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const lefts = await card.locator('.history-row').evaluateAll((rows) => rows.map((r) => Math.round(r.querySelector('.history-person').getBoundingClientRect().left)));
    expect(new Set(lefts).size, `${width}: ${lefts}`).toBe(1);
    if (process.env.TX_SHOT) await card.screenshot({ path: `${process.env.TX_SHOT}-${width}.png` });
  }
});
