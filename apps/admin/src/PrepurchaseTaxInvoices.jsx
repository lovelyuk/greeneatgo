import React, { useEffect, useState } from 'react';
import { paidByLabel } from './companyPrepurchase.js';
import { openDocumentInNewWindow } from './settlementApi.js';

const krw = (value) => `₩${Number(value ?? 0).toLocaleString('ko-KR')}`;
const day = (value) => String(value ?? '').slice(0, 10) || '-';
const kstDay = (value) => { const at = new Date(value); return Number.isNaN(at.getTime()) ? '-' : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(at); };
export const PREPURCHASE_INVOICE_STATUS = { requested: '발급 요청', issuing: '발행 처리 중', issued: '발행 완료', failed: '발행 실패' };

function Status({ value }) {
  return <span className={`settlement-v2-status ${value}`}>{PREPURCHASE_INVOICE_STATUS[value] ?? value}</span>;
}

function useList(request, path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    request(path).then((loaded) => { if (live) { setData(loaded); setError(''); } })
      .catch((loadError) => { if (live) setError(loadError.message || '세금계산서 내역을 불러오지 못했어요.'); });
    return () => { live = false; };
  }, [path, reload]);
  return { data, error, refresh: () => setReload((value) => value + 1) };
}

/** Company: one row per prepaid purchase, with 세금계산서 요청 where the purchase was not paid by card. */
export function CompanyPrepurchaseTaxInvoices({ request }) {
  const root = '/admin/company-prepurchase/tax-invoices';
  const { data, error, refresh } = useList(request, root);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const items = data?.items ?? [];
  if (!error && (data === null || items.length === 0)) return null;
  async function ask(item) {
    if (busy) return;
    if (!window.confirm(`${kstDay(item.purchased_at)} 구매 ${item.quantity}식 (${krw(item.total_amount)})의 세금계산서를 요청할까요?\n\n회사 정보에 입력한 사업자 정보로 요청됩니다.`)) return;
    setBusy(item.batch_id); setProblem(''); setNotice('');
    try {
      await request(`${root}/${encodeURIComponent(item.batch_id)}/request`, { method: 'POST' });
      setNotice('세금계산서를 요청했어요. 식당에서 발행하면 이 화면에서 확인할 수 있어요.'); refresh();
    } catch (requestError) { setProblem(requestError.message || '세금계산서를 요청하지 못했어요.'); }
    finally { setBusy(''); }
  }
  async function openDocument(item, kind) {
    if (busy) return;
    setBusy(item.batch_id); setProblem('');
    try { await openDocumentInNewWindow(window.open.bind(window), async () => (await request(`${root}/${encodeURIComponent(item.batch_id)}/${kind}-url`))?.url); }
    catch (documentError) { setProblem(documentError.message); }
    finally { setBusy(''); }
  }
  return <article className="panel prepurchase-invoice-panel" aria-label="선구매 세금계산서">
    <div className="panel-title"><div><h3>선구매 세금계산서</h3><p className="panel-note">구매 건별로 요청합니다. 카드로 결제한 구매는 카드 매출전표가 증빙이라 요청할 수 없습니다.</p></div></div>
    {(error || problem) && <div className="alert error" role="alert">{problem || error}</div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <div className="table-wrap"><table className="prepurchase-invoice-table"><thead><tr><th>구매일</th><th>식당</th><th className="money">수량</th><th className="money">구매 금액</th><th>결제 방법</th><th>세금계산서</th><th>작성일자</th><th>처리</th></tr></thead><tbody>
      {items.map((item) => <tr key={item.batch_id}>
        <td>{kstDay(item.purchased_at)}</td><td>{item.merchant_name ?? '-'}</td><td className="money">{Number(item.quantity).toLocaleString('ko-KR')}식</td><td className="money">{krw(item.total_amount)}</td>
        <td>{paidByLabel(item.paid_by)}</td>
        <td>{item.invoice ? <><Status value={item.invoice.status}/>{item.invoice.status === 'failed' && item.invoice.failure_message ? <small className="prepurchase-invoice-reason"> {item.invoice.failure_message}</small> : null}</> : item.paid_by === 'card' ? <span className="panel-note">카드 전표</span> : <span className="panel-note">미요청</span>}</td>
        <td>{item.invoice ? day(item.invoice.write_date) : '-'}</td>
        <td>{item.invoice?.status === 'issued'
          ? <span className="prepurchase-invoice-actions"><button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => openDocument(item, 'view')}>보기</button><button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => openDocument(item, 'pdf')}>PDF</button></span>
          : item.can_request ? <button type="button" className="primary" disabled={Boolean(busy)} onClick={() => ask(item)}>{busy === item.batch_id ? '요청 중…' : '세금계산서 요청'}</button> : <span className="panel-note">-</span>}</td>
      </tr>)}
    </tbody></table></div>
  </article>;
}

/** Restaurant: the requests of prepaid companies, issued one by one through Popbill. */
export function MerchantPrepurchaseTaxInvoices({ request }) {
  const root = '/admin/merchant/prepurchase-tax-invoices';
  const { data, error, refresh } = useList(request, root);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const items = data?.items ?? [];
  if (!error && (data === null || items.length === 0)) return null;
  async function issue(item) {
    if (busy) return;
    if (!window.confirm(`${item.company_name ?? '업체'}의 선구매 ${item.quantity}식 (${krw(item.total_amount)}) 세금계산서를 발행할까요?\n\n· 작성일자 ${day(item.write_date)} · 공급가액 ${krw(item.supply_amount)} · 세액 ${krw(item.vat_amount)}\n· 발행하면 국세청으로 전송되며 이 화면에서 취소할 수 없습니다.`)) return;
    setBusy(item.id); setProblem(''); setNotice('');
    try {
      const result = await request(`${root}/${encodeURIComponent(item.id)}/issue`, { method: 'POST' });
      setNotice(result?.status === 'issued' ? '세금계산서를 발행했어요.' : '이전 발행 시도를 확인했어요. 발행되지 않은 상태라 다시 발행할 수 있어요.');
    } catch (issueError) { setProblem(issueError.message || '세금계산서를 발행하지 못했어요.'); }
    finally { setBusy(''); refresh(); }
  }
  async function openDocument(item, kind) {
    if (busy) return;
    setBusy(item.id); setProblem('');
    try { await openDocumentInNewWindow(window.open.bind(window), async () => (await request(`${root}/${encodeURIComponent(item.id)}/${kind}-url`))?.url); }
    catch (documentError) { setProblem(documentError.message); }
    finally { setBusy(''); }
  }
  return <article className="panel prepurchase-invoice-panel" aria-label="선구매 세금계산서 요청">
    <div className="panel-title"><div><h3>선구매 세금계산서 요청</h3><p className="panel-note">선구매 업체가 구매 건별로 요청한 세금계산서입니다. 매출 정산의 세금계산서와 따로 발행됩니다.</p></div></div>
    {(error || problem) && <div className="alert error" role="alert">{problem || error}</div>}
    {notice && <div className="alert success" role="status" aria-live="polite">{notice}</div>}
    <div className="table-wrap"><table className="prepurchase-invoice-table"><thead><tr><th>처리</th><th>업체명</th><th>구매일</th><th className="money">수량</th><th className="money">공급가액</th><th className="money">세액</th><th className="money">합계</th><th>작성일자</th><th>상태</th></tr></thead><tbody>
      {items.map((item) => <tr key={item.id}>
        <td>{item.status === 'issued'
          ? <span className="prepurchase-invoice-actions"><button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => openDocument(item, 'view')}>보기</button><button type="button" className="ghost" disabled={Boolean(busy)} onClick={() => openDocument(item, 'pdf')}>PDF</button></span>
          : <button type="button" className="primary" disabled={Boolean(busy) || !item.can_issue} aria-label={`${item.company_name ?? '업체'} 선구매 세금계산서 발행`} onClick={() => issue(item)}>{busy === item.id ? '처리 중…' : item.status === 'issuing' ? '발행 결과 확인' : item.status === 'failed' ? '다시 발행' : '세금계산서 발행'}</button>}</td>
        <td>{item.company_name ?? '-'}</td><td>{kstDay(item.purchased_at)}</td><td className="money">{Number(item.quantity).toLocaleString('ko-KR')}식</td>
        <td className="money">{krw(item.supply_amount)}</td><td className="money">{krw(item.vat_amount)}</td><td className="money">{krw(item.total_amount)}</td><td>{day(item.write_date)}</td>
        <td><Status value={item.status}/>{item.status === 'failed' && item.failure_message ? <small className="prepurchase-invoice-reason"> {item.failure_message}</small> : null}</td>
      </tr>)}
    </tbody></table></div>
  </article>;
}
