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
