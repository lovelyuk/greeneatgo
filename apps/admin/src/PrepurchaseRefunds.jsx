import React, { useEffect, useState } from 'react';
import { paidByLabel } from './companyPrepurchase.js';

const krw = (value) => `₩${Number(value ?? 0).toLocaleString('ko-KR')}`;
const kstDay = (value) => { const at = new Date(value); return Number.isNaN(at.getTime()) ? '-' : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(at); };
export const REFUND_BLOCKED = { used: '사용함 · 환불 불가', tax_invoice: '세금계산서 요청 · 환불 불가' };

/** Company: the refund cell of one purchase row (only purchases the company paid through the provider have one). */
export function PrepurchaseRefundCell({ batch, busy, onRequest, onWithdraw }) {
  const refund = batch.refund;
  if (!refund) return <span className="panel-note">-</span>;
  if (refund.status === 'processing') return <span className="settlement-v2-status issuing">환불 처리 중</span>;
  if (refund.status === 'requested') return <span className="prepurchase-refund-cell"><span className="settlement-v2-status requested">환불 요청됨</span><button type="button" className="ghost" disabled={busy} onClick={() => onWithdraw(batch)}>요청 취소</button></span>;
  return <span className="prepurchase-refund-cell">
    {refund.status === 'rejected' && <small className="prepurchase-refund-note">거절: {refund.rejected_reason ?? '-'}</small>}
    {refund.can_request ? <button type="button" className="ghost" disabled={busy} aria-label={`${kstDay(batch.purchased_at)} 구매 환불 요청`} onClick={() => onRequest(batch)}>환불 요청</button>
      : <small className="panel-note">{REFUND_BLOCKED[refund.blocked] ?? '-'}</small>}
  </span>;
}

/** Company: the reason dialog. Nothing is refunded here; the restaurant approves. */
export function PrepurchaseRefundDialog({ batch, request, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy || reason.trim().length < 2) return;
    setBusy(true); setError('');
    try {
      await request(`/admin/company-prepurchase/orders/${encodeURIComponent(batch.order_id)}/refund-request`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      onDone('환불을 요청했어요. 식당에서 승인하면 결제가 취소되고 식권이 회수됩니다.');
    } catch (requestError) { setError(requestError.message || '환불을 요청하지 못했어요.'); setBusy(false); }
  }
  return <div className="modal-backdrop" onClick={() => !busy && onClose()}><section className="invite-modal merchant-regular-weight" role="dialog" aria-modal="true" aria-labelledby="prepurchase-refund-title" onClick={(event) => event.stopPropagation()}>
    <h2 id="prepurchase-refund-title">환불 요청</h2>
    <p>{kstDay(batch.purchased_at)} 구매 {Number(batch.purchase_quantity).toLocaleString('ko-KR')}식 ({krw(batch.total_amount)}, {paidByLabel(batch.paid_by)}) 전체를 환불 요청합니다. 한 장도 쓰지 않은 구매만 전액 환불되며, 식당이 승인하기 전까지는 식권을 그대로 쓸 수 있어요. 승인 전에 식권을 쓰면 환불되지 않습니다.</p>
    {error && <div className="alert error" role="alert">{error}</div>}
    <form onSubmit={submit}><label>환불 사유<input type="text" maxLength={200} autoFocus required aria-label="환불 사유" placeholder="예: 수량을 잘못 입력" value={reason} onChange={(event) => setReason(event.target.value)}/></label>
      <div className="prepurchase-refund-actions"><button type="button" className="ghost" onClick={onClose} disabled={busy}>닫기</button><button type="submit" className="primary" disabled={busy || reason.trim().length < 2}>{busy ? '요청 중…' : '환불 요청'}</button></div></form>
  </section></div>;
}

/** Restaurant: refund requests of prepaid companies. 승인 cancels the payment at the provider. */
export function MerchantPrepurchaseRefunds({ request, onChanged }) {
  const root = '/admin/merchant/prepurchase-refunds';
  const [data, setData] = useState(null);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  useEffect(() => {
    let live = true;
    request(root).then((loaded) => { if (live) setData(loaded); }).catch(() => { if (live) setData({ items: [] }); });
    return () => { live = false; };
  }, [reload]);
  const items = data?.items ?? [];
  if (items.length === 0) return null;
  async function approve(item) {
    if (busy) return;
    const resume = item.status === 'processing';
    if (!window.confirm(resume
      ? `${item.company_name ?? '업체'}의 환불(${krw(item.amount)}) 처리를 이어서 확인할까요?`
      : `${item.company_name ?? '업체'}의 선구매 ${item.quantity}식을 환불할까요?\n\n· ${krw(item.amount)} (${paidByLabel(item.paid_by)}) 결제가 키움페이에서 취소됩니다.\n· 식권 ${item.quantity}식이 회수되며 되돌릴 수 없습니다.`)) return;
    setBusy(item.order_id); setProblem(''); setNotice('');
    try {
      await request(`${root}/${encodeURIComponent(item.order_id)}/approve`, { method: 'POST' });
      setNotice(`${item.company_name ?? '업체'}의 ${krw(item.amount)}을 환불했어요.`); onChanged?.();
    } catch (approveError) { setProblem(approveError.message || '환불하지 못했어요.'); }
    finally { setBusy(''); setReload((value) => value + 1); }
  }
  async function reject(event) {
    event.preventDefault();
    if (busy || !rejecting || reason.trim().length < 2) return;
    setBusy(rejecting.order_id); setProblem(''); setNotice('');
    try {
      await request(`${root}/${encodeURIComponent(rejecting.order_id)}/reject`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('환불 요청을 거절했어요.'); setRejecting(null); setReason('');
    } catch (rejectError) { setProblem(rejectError.message || '거절하지 못했어요.'); }
    finally { setBusy(''); setReload((value) => value + 1); }
  }
  return <article className="panel prepurchase-refund-panel" aria-label="선구매 환불 요청">
    <div className="panel-title"><div><h3>선구매 환불 요청</h3><p className="panel-note">업체가 직접 결제한 선구매의 환불 요청입니다. 승인하면 결제가 취소되고 식권이 회수됩니다. 한 장도 쓰지 않은 구매만 환불됩니다.</p></div></div>
    {problem && <div className="alert error" role="alert">{problem}</div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <div className="table-wrap"><table className="prepurchase-invoice-table"><thead><tr><th>처리</th><th>업체명</th><th>구매일</th><th className="money">수량</th><th className="money">금액</th><th>결제 방법</th><th>사유</th><th>상태</th></tr></thead><tbody>
      {items.map((item) => <tr key={item.order_id}>
        <td>{item.can_decide ? <span className="prepurchase-invoice-actions"><button type="button" className="primary" disabled={Boolean(busy)} aria-label={`${item.company_name ?? '업체'} 환불 승인`} onClick={() => approve(item)}>{busy === item.order_id ? '처리 중…' : '승인'}</button><button type="button" className="ghost" disabled={Boolean(busy)} aria-label={`${item.company_name ?? '업체'} 환불 거절`} onClick={() => { setRejecting(item); setReason(''); setProblem(''); }}>거절</button></span>
          : item.can_resume ? <button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => approve(item)}>처리 확인</button> : <span className="panel-note">-</span>}</td>
        <td>{item.company_name ?? '-'}</td><td>{kstDay(item.purchased_at)}</td><td className="money">{Number(item.quantity).toLocaleString('ko-KR')}식</td><td className="money">{krw(item.amount)}</td>
        <td>{paidByLabel(item.paid_by)}</td><td>{item.reason || '-'}</td>
        <td>{item.status === 'refunded' ? <><span className="settlement-v2-status issued">환불 완료</span><small> {kstDay(item.refunded_at)}</small></> : item.status === 'processing' ? <span className="settlement-v2-status issuing">처리 중</span> : <span className="settlement-v2-status requested">요청</span>}</td>
      </tr>)}
    </tbody></table></div>
    {rejecting && <div className="modal-backdrop" onClick={() => !busy && setRejecting(null)}><section className="invite-modal merchant-regular-weight" role="dialog" aria-modal="true" aria-labelledby="prepurchase-reject-title" onClick={(event) => event.stopPropagation()}>
      <h2 id="prepurchase-reject-title">환불 거절</h2>
      <p>{rejecting.company_name ?? '업체'}의 환불 요청({rejecting.quantity}식, {krw(rejecting.amount)})을 거절합니다. 사유는 업체 화면에 표시됩니다.</p>
      <form onSubmit={reject}><label>거절 사유<input type="text" maxLength={200} autoFocus required aria-label="거절 사유" value={reason} onChange={(event) => setReason(event.target.value)}/></label>
        <div className="prepurchase-refund-actions"><button type="button" className="ghost" onClick={() => setRejecting(null)} disabled={Boolean(busy)}>닫기</button><button type="submit" className="primary" disabled={Boolean(busy) || reason.trim().length < 2}>거절</button></div></form>
    </section></div>}
  </article>;
}
