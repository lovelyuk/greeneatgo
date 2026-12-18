// Why a ledger employee's company allowance cannot pay right now, or null when it can.
// Same rule as the app (apps/customer/lib/company_meal.dart): limits come from the server as a ready
// message; meal hours and the weekend rule come as data and are judged on the clock in KST, so the
// answer stays right while the page is left open past the end of a meal window.
// Restaurant contracts are only checked when the QR is scanned, so they cannot be told here.
const seconds = (value) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(`${value ?? ''}`);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]);
  return hour > 23 || minute > 59 ? null : hour * 3600 + minute * 60;
};

export function companyMealBlockReason(meal, now = new Date()) {
  if (!meal || typeof meal !== 'object') return null;
  const message = `${meal.limit_block?.message ?? ''}`.trim();
  if (message) return message;
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const day = kst.getUTCDay();
  if (meal.weekend_allowed === false && (day === 0 || day === 6)) return '주말에는 사용할 수 없어요';
  const windows = (Array.isArray(meal.windows) ? meal.windows : [])
    .map(w => ({ name: `${w?.name ?? ''}`.trim(), start: `${w?.start ?? ''}`, end: `${w?.end ?? ''}`, from: seconds(w?.start), to: seconds(w?.end) }))
    .filter(w => w.from != null && w.to != null);
  if (!windows.length) return null;
  const at = kst.getUTCHours() * 3600 + kst.getUTCMinutes() * 60 + kst.getUTCSeconds();
  // start <= now <= end, and a window may pass midnight.
  if (windows.some(w => w.from <= w.to ? at >= w.from && at <= w.to : at >= w.from || at <= w.to)) return null;
  return `사용 시간 · ${windows.map(w => [w.name, `${w.start}~${w.end}`].filter(Boolean).join('\u00A0')).join(' · ')}`;
}

/**
 * What the QR tab shows in the QR's place when a QR would only be refused at the counter.
 * null: show the QR. `buy`: a purchase is what helps.
 */
export function qrNotice(me, purchaseMode, now = new Date()) {
  if (!me) return null;
  const subsidized = me.role === 'employee' && purchaseMode === 'subsidized';
  const held = subsidized ? (me.subsidized_voucher_balance ?? me.voucher_balance) : me.voucher_balance;
  if ((me.account_type === 'voucher' || subsidized) && held === 0) {
    return { kind: 'empty', title: '식권이 없어요', body: '식권을 구매하면 이 자리에 QR이 나와요.', buy: true };
  }
  if (me.role === 'employee' && !subsidized && me.account_type !== 'voucher') {
    const reason = companyMealBlockReason(me.company_meal, now);
    if (reason) {
      return { kind: 'blocked', title: '지금은 회사 식대를 쓸 수 없어요', reason, body: reason.startsWith('사용 시간') ? '사용 시간이 되면 이 자리에 QR이 나와요.' : '', buy: false };
    }
  }
  return null;
}
