import test from 'node:test';
import assert from 'node:assert/strict';
import { paidByLabel, purchasableItems, purchaseOutcome, purchaseQuantity, purchaseTotal } from '../src/companyPrepurchase.js';
import { refundButtonState } from '../src/paymentHistoryDisplay.js';

test('only contracts the server marks purchasable, on a server that has purchasing, are offered', () => {
  const items = [{ merchant_id: 'a', unit_price: 7500, can_purchase: true }, { merchant_id: 'b', unit_price: 7500, can_purchase: false },
    { merchant_id: 'c', unit_price: null, can_purchase: true }];
  assert.deepEqual(purchasableItems({ purchase_available: true, items }).map((item) => item.merchant_id), ['a']);
  assert.deepEqual(purchasableItems({ purchase_available: false, items }), []);
  assert.deepEqual(purchasableItems({ items }), []);          // an older server
  assert.deepEqual(purchasableItems(null), []);
});

test('quantity is a whole number inside the limit and the total uses the server price', () => {
  for (const bad of ['', '0', '-1', '1.5', '1e3', 'abc', '1001', ' ']) assert.equal(purchaseQuantity(bad), null, bad);
  assert.equal(purchaseQuantity('1'), 1);
  assert.equal(purchaseQuantity(' 1000 '), 1000);
  assert.equal(purchaseQuantity('50', 20), null);
  assert.equal(purchaseTotal({ unit_price: 7500 }, '20'), 150000);
  assert.equal(purchaseTotal({ unit_price: 7500 }, '0'), 0);
  assert.equal(purchaseTotal(null, '20'), 0);
});

test('labels and outcomes', () => {
  assert.deepEqual(['card', 'bank', null, undefined].map(paidByLabel), ['카드 결제', '계좌이체', '식당 등록', '식당 등록']);
  assert.deepEqual([{ status: 'paid' }, { status: 'pending' }, { status: 'closed' }, {}, null].map(purchaseOutcome), ['paid', 'pending', 'closed', 'pending', 'pending']);
});

test("a company's prepaid purchase has no refund button in the restaurant's payment list", () => {
  const row = { kind: 'payment', status: 'done', order_id: 'GE-P-1', user_id: 'u1', amount: 150000, payment_method: 'CARD' };
  assert.equal(refundButtonState({ ...row, pay_type: 'prepurchase' }).disabled, true);
  assert.equal(refundButtonState({ ...row, pay_type: 'voucher' }).disabled, false);
});
