// View-only counter ("보기 전용"): a second screen (kitchen, office) that shows what the counter just
// accepted. It never uses a voucher itself: it only reads today's uses and announces the new ones.
export const WATCH_KEY = 'counter_watch';
export const WATCH_POLL_MS = 4000;

export function readWatchMode(storage = globalThis.localStorage) {
  try { return storage?.getItem(WATCH_KEY) === '1'; } catch { return false; }
}

export function writeWatchMode(on, storage = globalThis.localStorage) {
  try { if (on) storage?.setItem(WATCH_KEY, '1'); else storage?.removeItem(WATCH_KEY); } catch { /* private mode: the choice lasts until reload */ }
}

/**
 * Which uses are new since the last read. The first read only sets the baseline, so opening the
 * screen at 1 pm does not replay the whole lunch. New ones come back oldest first.
 */
export function watchDiff(seen, items) {
  const list = Array.isArray(items) ? items.filter((item) => item && typeof item.id === 'string') : [];
  const next = new Set(seen ?? []);
  const fresh = [];
  for (const item of list) {
    if (!next.has(item.id)) { next.add(item.id); if (seen) fresh.push(item); }
  }
  fresh.reverse();
  return { fresh, seen: next };
}

const quantityOf = (item) => (Number.isSafeInteger(item?.quantity) && item.quantity >= 1 ? item.quantity : 1);

/** Clock time in Korea, e.g. 12:32:15. */
export function watchTime(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
}

/** One line of the list: what was used. */
export function watchRowText(item) {
  const quantity = quantityOf(item);
  if (item?.kind === 'kiosk') return '키오스크 영수증';
  if (item?.kind === 'ledger') return quantity > 1 ? `회사 장부 ${quantity}끼` : '회사 장부';
  return `식권 ${quantity}장`;
}

/** The big green screen for one new use: the same words the counter shows for its own scan. */
export function watchResultView(item) {
  const quantity = quantityOf(item);
  const when = watchTime(item?.at);
  const detail = when ? `${when} 사용` : '';
  if (item?.kind === 'kiosk') {
    return { kind: 'success', receipt: true, quantity: 1, title: '키오스크 식권 사용 완료', name: '영수증 식권', detail: [item.receipt_tail ? `영수증 …${item.receipt_tail}` : '', detail].filter(Boolean).join(' · ') };
  }
  const name = item?.name ? `${item.name}님` : '회원';
  if (item?.kind === 'ledger') {
    return { kind: 'success', ledger: true, quantity, title: quantity > 1 ? `회사 장부 ${quantity}끼 결제 완료` : '회사 장부 결제 완료', name, detail };
  }
  return { kind: 'success', quantity, title: `식권 ${quantity}장 사용 완료`, name, detail };
}
