import React, { useEffect, useRef, useState } from 'react';
import { checkoutPresentation, loadSdk, openSdkFrame, validateSdkData } from './kiwoomSdk.js';
import { safeCheckoutUrl } from './purchaseSafety.js';
import { PURCHASE_METHODS, purchasableItems, purchaseOutcome, purchaseQuantity, purchaseTotal } from './companyPrepurchase.js';

const krw = (value) => `₩${Number(value ?? 0).toLocaleString('ko-KR')}`;
const POLL_MS = 3000;
const CLOSED_GRACE_READS = 5;      // reads after the payment window is gone before we stop waiting
const MAX_READS = 300;             // 15 minutes

/**
 * 식권구매 for a prepaid company. The payment window (card: the provider's PC frame or a popup, bank: a popup)
 * never decides anything: tickets count as bought only when the server's order says so.
 */
export function PrepurchaseBuy({ data, request, apiBaseUrl, onPaid }) {
  const items = purchasableItems(data);
  const max = data?.max_purchase_quantity ?? 1000;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ merchantId: '', quantity: '10', method: 'card' });
  const [phase, setPhase] = useState('form');          // form | starting | waiting | paid | unconfirmed
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');
  const popupRef = useRef(null), closeFrameRef = useRef(null), windowGoneRef = useRef(false), readsRef = useRef(0), aliveRef = useRef(true);
  useEffect(() => () => { aliveRef.current = false; popupRef.current?.close(); try { closeFrameRef.current?.(); } catch { /* already closed */ } }, []);
  const item = items.find((entry) => entry.merchant_id === form.merchantId) ?? items[0] ?? null;
  const quantity = purchaseQuantity(form.quantity, max);
  const total = purchaseTotal(item, form.quantity, max);

  async function read(target) {
    const status = await request(`/admin/company-prepurchase/orders/${encodeURIComponent(target.order_id)}`);
    if (!aliveRef.current) return 'pending';
    const outcome = purchaseOutcome(status);
    if (outcome === 'paid') {
      popupRef.current?.close(); popupRef.current = null;
      try { closeFrameRef.current?.(); } catch { /* already closed */ }
      closeFrameRef.current = null;
      setPhase('paid'); onPaid?.(status);
    } else if (outcome === 'closed') { setError('이 주문은 결제되지 않고 닫혔어요. 다시 구매해 주세요.'); setPhase('form'); }
    return outcome;
  }
  useEffect(() => {
    if (phase !== 'waiting' || !order) return undefined;
    let stopped = false, goneReads = 0;
    const timer = setInterval(async () => {
      if (stopped) return;
      readsRef.current += 1;
      if (popupRef.current?.closed) windowGoneRef.current = true;
      try { if (await read(order) !== 'pending') return; } catch { /* a failed read is retried on the next tick */ }
      if (stopped) return;
      if (windowGoneRef.current) goneReads += 1;
      if (goneReads >= CLOSED_GRACE_READS || readsRef.current >= MAX_READS) setPhase('unconfirmed');
    }, POLL_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [phase, order?.order_id]);

  function show() { setForm({ merchantId: items[0]?.merchant_id ?? '', quantity: '10', method: 'card' }); setPhase('form'); setOrder(null); setError(''); setOpen(true); }
  function close() {
    if (phase === 'starting') return;
    popupRef.current?.close(); popupRef.current = null;
    try { closeFrameRef.current?.(); } catch { /* already closed */ }
    closeFrameRef.current = null; setOpen(false);
  }
  async function start(event) {
    event.preventDefault();
    if (!item || !quantity || phase !== 'form') return;
    setError('');
    const presentation = checkoutPresentation(navigator, form.method === 'bank' ? 'BANK' : 'TOTAL');
    let popup = null;
    if (presentation === 'popup') {
      // Reserved inside the click: a window opened after the request is blocked by browsers.
      popup = window.open('about:blank', '_blank');
      if (!popup) { setError('결제창이 차단됐어요. 브라우저의 팝업 차단을 풀고 다시 시도해 주세요.'); return; }
      popup.opener = null;
    }
    setPhase('starting'); windowGoneRef.current = false; readsRef.current = 0;
    try {
      const sdk = presentation === 'frame' ? await loadSdk() : null;   // before any order exists
      const made = await request('/admin/company-prepurchase/orders', { method: 'POST', body: JSON.stringify({ merchant_id: item.merchant_id, quantity, payment_method: form.method }) });
      if (Number(made?.amount) !== total || !made?.order_id) throw new Error('식권 단가가 바뀌었어요. 화면을 새로고침한 뒤 다시 구매해 주세요. (결제되지 않았어요)');
      if (presentation === 'frame') {
        const payload = validateSdkData(await request(`/admin/company-prepurchase/orders/${encodeURIComponent(made.order_id)}/sdk`, { method: 'POST' }), made);
        closeFrameRef.current = openSdkFrame(sdk, payload, {
          onEvent: () => { windowGoneRef.current = true; },
          onClose: () => { windowGoneRef.current = true; closeFrameRef.current = null; },
        });
      } else {
        const url = safeCheckoutUrl(made.checkout_url, apiBaseUrl);
        if (!url) throw new Error('결제창 주소를 확인하지 못했어요. (결제되지 않았어요)');
        popup.location.replace(url); popupRef.current = popup;
      }
      setOrder(made); setPhase('waiting');
    } catch (startError) {
      popup?.close();
      setError(startError.message || '결제를 시작하지 못했어요.'); setPhase('form');
    }
  }
  async function recheck() {
    if (!order) return;
    setError('');
    try { if (await read(order) === 'pending') setError('아직 결제가 확인되지 않았어요.'); }
    catch (readError) { setError(readError.message || '결제 상태를 확인하지 못했어요.'); }
  }

  if (items.length === 0) return null;
  return <>
    <button type="button" className="primary prepurchase-buy-button" onClick={show}>식권구매</button>
    {open && <div className="modal-backdrop" onClick={phase === 'form' ? close : undefined}>
      <section className="invite-modal prepurchase-buy-modal merchant-regular-weight" role="dialog" aria-modal="true" aria-labelledby="prepurchase-buy-title" onClick={(event) => event.stopPropagation()}>
        <h2 id="prepurchase-buy-title">식권구매</h2>
        {error && <div className="alert error" role="alert">{error}</div>}
        {(phase === 'form' || phase === 'starting') && <form className="prepurchase-buy-form" aria-label="식권구매" onSubmit={start}>
          {items.length > 1
            ? <label><span>식당</span><select aria-label="식당" value={item?.merchant_id ?? ''} onChange={(event) => setForm((current) => ({ ...current, merchantId: event.target.value }))}>{items.map((entry) => <option key={entry.merchant_id} value={entry.merchant_id}>{entry.merchant_name ?? '식당'}</option>)}</select></label>
            : <p className="prepurchase-buy-line"><span>식당</span><strong>{item?.merchant_name ?? '식당'}</strong></p>}
          <p className="prepurchase-buy-line"><span>1식 단가</span><strong>{krw(item?.unit_price)}</strong></p>
          <label><span>구매 수량 (식)</span><input type="number" min="1" max={max} step="1" inputMode="numeric" autoFocus aria-label="구매 수량" value={form.quantity} onChange={(event) => setForm((current) => ({ ...current, quantity: event.target.value }))}/></label>
          <fieldset className="prepurchase-buy-methods"><legend>결제 수단</legend>{PURCHASE_METHODS.map(([value, label]) => <label key={value}><input type="radio" name="prepurchase-buy-method" checked={form.method === value} onChange={() => setForm((current) => ({ ...current, method: value }))}/><span>{label}</span></label>)}</fieldset>
          <p className="prepurchase-buy-total" role="status">{quantity ? <>결제 금액 <strong>{krw(total)}</strong></> : `1~${max.toLocaleString('ko-KR')}식 사이로 입력해 주세요.`}</p>
          <p className="panel-note">결제가 승인되면 식권이 바로 충전됩니다. 단가는 식당과의 계약 단가입니다.</p>
          <div className="modal-actions"><button type="button" className="ghost" onClick={close} disabled={phase === 'starting'}>취소</button><button type="submit" className="primary" disabled={!quantity || phase === 'starting'}>{phase === 'starting' ? '결제창 여는 중…' : '결제하기'}</button></div>
        </form>}
        {phase === 'waiting' && <div className="prepurchase-buy-state" role="status" aria-live="polite">
          <p><strong>결제를 진행해 주세요.</strong></p>
          <p>열린 결제창에서 결제를 마치면 이 화면이 자동으로 바뀝니다. ({order?.quantity}식 · {krw(order?.amount)})</p>
          <div className="modal-actions"><button type="button" className="ghost" onClick={recheck}>결제 확인</button></div>
        </div>}
        {phase === 'unconfirmed' && <div className="prepurchase-buy-state" role="status" aria-live="polite">
          <p><strong>결제가 아직 확인되지 않았어요.</strong></p>
          <p>결제를 마치셨다면 잠시 후 ‘다시 확인’을 눌러 주세요. 결제하지 않고 창을 닫으셨다면 청구되지 않으니 그대로 닫으셔도 됩니다.</p>
          <div className="modal-actions"><button type="button" className="ghost" onClick={close}>닫기</button><button type="button" className="primary" onClick={recheck}>다시 확인</button></div>
        </div>}
        {phase === 'paid' && <div className="prepurchase-buy-state" role="status" aria-live="polite">
          <p><strong>식권 {order?.quantity}식을 구매했어요.</strong></p>
          <p>결제 금액 {krw(order?.amount)} · 남은 수량에 바로 반영됐습니다.</p>
          <div className="modal-actions"><button type="button" className="primary" onClick={close}>확인</button></div>
        </div>}
      </section>
    </div>}
  </>;
}
