export function paymentMethodLabel(item = {}) {
  const method = String(item.payment_method ?? '').trim().toUpperCase();
  const paidAmount = Number(item.amount ?? item.payment_amount ?? 0);
  const pointAmount = Number(item.point_amount ?? 0);

  if (method === 'MANUAL_PAID') return '수기 충전';
  if (method === 'MANUAL_FREE') return '무료 지급';
  if (method === 'POINT') return '포인트';
  if (['BANK', 'CASH', 'TRANSFER', 'BANK_TRANSFER', 'VACCOUNT', 'VBANK', 'VACCT'].includes(method)) return '현금';
  if (method) return '카드';
  if (paidAmount <= 0 && pointAmount > 0) return '포인트';
  return '카드';
}

// 실시간 매출 → 거래내역: what one meal is worth on this list (user decision 2026-12-24).
// Meals paid for beforehand (일반 식권, 선구매) are worth 0 here: the money is in 결제 · 환불 or the prepurchase.
// 장부 shows the meal amount. 보조금 is shown once, on the purchase line (all vouchers bought, bonus included;
// user decision 2026-12-29); eating with such a voucher is worth 0. Only a voucher from before purchase
// billing (no charged_at_purchase flag) still counts when it is used.
export function transactionDisplay(item = {}) {
  const raw = Math.abs(Number(item.amount ?? item.total ?? 0)) || 0;
  const reversed = ['refund', 'cancel'].includes(item.kind);
  const worth = (label, tone, amount) => ({ label, tone, amount, signed: reversed ? -amount : amount });
  if (item.pay_type === 'subsidized') {
    const subsidy = Math.abs(Number(item.company_subsidy_amount ?? 0)) || 0;
    if (item.subsidy_purchase) return worth(reversed ? '보조금 환불' : '보조금 구매', 'subsidized', subsidy);
    return worth('보조금', 'subsidized', item.flags?.charged_at_purchase ? 0 : subsidy);
  }
  if (item.pay_type === 'ledger' && item.company_name !== '일반 고객') {
    return item.flags?.prepurchase ? worth('선구매', 'prepurchase', 0) : worth('장부', 'ledger', raw);
  }
  // A company's employee who paid with a voucher of their own: the row names the company, which pays nothing.
  if (item.pay_type === 'voucher' && item.company_name && item.company_name !== '일반 고객') return worth('개인 식권', 'voucher', 0);
  return worth(item.is_bonus ? '일반 (보너스)' : '일반', 'voucher', 0);
}

export function transactionTotal(items) {
  return (Array.isArray(items) ? items : []).reduce((sum, item) => sum + transactionDisplay(item).signed, 0);
}

export function refundButtonState(item = {}) {
  const completed = item.kind === 'refund'
    || String(item.status ?? '').toLowerCase() === 'refunded'
    || Number(item.refund_amount ?? 0) > 0;
  // Vouchers put in by hand are taken back in 식권충전, never refunded through the payment provider.
  const manual = String(item.payment_method ?? '').toUpperCase().startsWith('MANUAL_');
  // A company's prepaid purchase turned into tickets the company may already be using: no refund from this list.
  const prepaid = item.pay_type === 'prepurchase';
  const actionable = !completed && !manual && !prepaid
    && String(item.status ?? '').toLowerCase() === 'done'
    && Boolean(item.order_id)
    && Boolean(item.user_id);

  return {
    completed,
    disabled: !actionable,
    label: completed ? '환불완료' : '환불',
  };
}
