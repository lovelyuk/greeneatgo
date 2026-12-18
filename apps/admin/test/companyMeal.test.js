import test from 'node:test';
import assert from 'node:assert/strict';
import { companyMealBlockReason, qrNotice } from '../src/companyMeal.js';

// Wednesday 2026-11-25 12:00 KST.
const noon = new Date(Date.UTC(2026, 10, 25, 3));
const evening = new Date(Date.UTC(2026, 10, 25, 10, 40));
const saturday = new Date(Date.UTC(2026, 10, 28, 3));
const lunch = { windows: [{ name: '중식', start: '11:30', end: '13:30' }], weekend_allowed: true };

test('company allowance: no status means usable; a limit message is the reason', () => {
  assert.equal(companyMealBlockReason(null, noon), null);
  assert.equal(companyMealBlockReason({ windows: [], weekend_allowed: true }, noon), null);
  assert.equal(companyMealBlockReason({ limit_block: { code: 'DAILY_LIMIT', message: '오늘 한도 10,000원을 모두 썼어요' }, windows: [] }, noon), '오늘 한도 10,000원을 모두 썼어요');
});

test('company allowance: meal hours and the weekend rule are judged in KST', () => {
  assert.equal(companyMealBlockReason(lunch, noon), null);
  assert.equal(companyMealBlockReason(lunch, evening), '사용 시간 · 중식\u00A011:30~13:30');
  assert.equal(companyMealBlockReason({ windows: [], weekend_allowed: false }, saturday), '주말에는 사용할 수 없어요');
  assert.equal(companyMealBlockReason({ windows: [], weekend_allowed: false }, noon), null);
  // A window that passes midnight, and one that cannot be read (ignored).
  const night = { windows: [{ name: '야식', start: '22:00', end: '02:00' }, { name: 'x', start: '25:00', end: '26:00' }] };
  assert.equal(companyMealBlockReason(night, new Date(Date.UTC(2026, 10, 25, 14))), null);       // 23:00 KST
  assert.equal(companyMealBlockReason(night, noon), '사용 시간 · 야식\u00A022:00~02:00');
});

test('QR tab: a notice instead of a QR that would be refused', () => {
  const buyer = { role: 'customer', account_type: 'voucher', voucher_balance: 0 };
  assert.deepEqual(qrNotice(buyer, 'voucher', noon), { kind: 'empty', title: '식권이 없어요', body: '식권을 구매하면 이 자리에 QR이 나와요.', buy: true });
  assert.equal(qrNotice({ ...buyer, voucher_balance: 2 }, 'voucher', noon), null);
  assert.equal(qrNotice({ ...buyer, voucher_balance: null }, 'voucher', noon), null);            // unknown: never block
  // Subsidized employee: the vouchers bought with the company's subsidy are what counts.
  const employee = { role: 'employee', account_type: 'ledger', voucher_balance: null, subsidized_voucher_balance: 0, company_meal: lunch };
  assert.equal(qrNotice(employee, 'subsidized', evening).kind, 'empty');
  assert.equal(qrNotice({ ...employee, subsidized_voucher_balance: 3 }, 'subsidized', evening), null);
  // Ledger employee: the company's rules decide; vouchers are not counted.
  const blocked = qrNotice(employee, 'voucher', evening);
  assert.deepEqual([blocked.kind, blocked.reason, blocked.buy], ['blocked', '사용 시간 · 중식\u00A011:30~13:30', false]);
  assert.equal(blocked.body, '사용 시간이 되면 이 자리에 QR이 나와요.');
  assert.equal(qrNotice(employee, 'voucher', noon), null);
  assert.equal(qrNotice({ ...employee, company_meal: { limit_block: { message: '이번 달 한도 200,000원을 모두 썼어요' } } }, null, noon).body, '');
});
