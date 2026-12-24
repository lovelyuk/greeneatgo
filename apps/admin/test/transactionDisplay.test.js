import test from 'node:test';
import assert from 'node:assert/strict';
import { transactionDisplay, transactionTotal } from '../src/paymentHistoryDisplay.js';

const meal = (pay_type, amount, extra = {}) => ({ kind: 'spend', pay_type, amount, company_name: '합성회사', flags: {}, ...extra });
const ledger = meal('ledger', -8000);
const prepaid = meal('ledger', -8000, { flags: { prepurchase: true } });
const bought = meal('subsidized', -8000, { company_subsidy_amount: 1500 });
const exchanged = meal('subsidized', 0, { company_subsidy_amount: 0 });
const general = meal('voucher', -8000, { company_name: '일반 고객' });
const bonus = meal('voucher', 0, { is_bonus: true, company_name: '일반 고객' });
const own = meal('voucher', -8000);

test('postpaid shows the meal amount, subsidized only the company subsidy', () => {
  const shown = (item) => { const { label, amount } = transactionDisplay(item); return [label, amount]; };
  assert.deepEqual(shown(ledger), ['장부', 8000]);
  assert.deepEqual(shown(prepaid), ['선구매', 0]);
  assert.deepEqual(shown(bought), ['보조금', 1500]);
  assert.deepEqual(shown(exchanged), ['보조금', 0]);
  assert.deepEqual(shown(general), ['일반', 0]);
  assert.deepEqual(shown(bonus), ['일반 (보너스)', 0]);
  assert.deepEqual(shown(own), ['개인 식권', 0], 'an employee paying with their own voucher');
  assert.deepEqual(shown({ ...own, is_bonus: true }), ['개인 식권', 0]);
});

test('the total is the sum of the rows, a canceled meal taken off', () => {
  assert.equal(transactionTotal([ledger, prepaid, bought, exchanged, general, bonus, own]), 9500);
  assert.equal(transactionTotal([ledger, meal('ledger', 8000, { kind: 'cancel' })]), 0);
  assert.equal(transactionTotal(undefined), 0);
});
