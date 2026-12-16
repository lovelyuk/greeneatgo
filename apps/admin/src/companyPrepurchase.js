// 선구매 현황 → 식권구매: pure rules of the purchase form (the price always comes from the server).
export const PURCHASE_METHODS = [
  ['card', '카드·간편결제'],
  ['bank', '계좌이체'],
];

/** Contracts that can take an order now. */
export function purchasableItems(data) {
  if (!data?.purchase_available) return [];
  return (data.items ?? []).filter((item) => item.can_purchase && Number(item.unit_price) > 0);
}

export function purchaseQuantity(value, max = 1000) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  const quantity = Number(text);
  return quantity >= 1 && quantity <= max ? quantity : null;
}

export function purchaseTotal(item, value, max = 1000) {
  const quantity = purchaseQuantity(value, max);
  return item && quantity ? quantity * Number(item.unit_price) : 0;
}

export function paidByLabel(value) {
  return value === 'card' ? '카드 결제' : value === 'bank' ? '계좌이체' : '식당 등록';
}

/** What the screen shows for an order the server has been asked about. */
export function purchaseOutcome(status) {
  if (status?.status === 'paid') return 'paid';
  if (status?.status === 'closed') return 'closed';
  return 'pending';
}
