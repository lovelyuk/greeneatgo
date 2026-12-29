// 사용 내역 내보내기: one sheet model feeds the on-screen preview, the print page and the Excel file,
// so the three always show the same rows.
import { formatPeriodYm, USAGE_WORDS } from './companyUsage.js';
import { buildXlsx, columnName, XLSX_STYLE } from './simpleXlsx.js';

const UNITS = { count: '건', vouchers: '장', money: '원', people: '명' };
const num = (value, kind) => ({ value: Number(value ?? 0), kind });

export function displayCell(cell) {
  if (cell === null || cell === undefined || cell === '') return '-';
  if (typeof cell !== 'object') return String(cell);
  const text = cell.value.toLocaleString('ko-KR');
  return cell.kind === 'money' ? `₩${text}` : `${text}${UNITS[cell.kind] ?? ''}`;
}

const isNumber = (cell) => cell !== null && typeof cell === 'object';
const safeFilePart = (value) => String(value ?? '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '');

function sheet({ title, period, periodKey, companyName, columns, rows, total, note, empty }) {
  const name = safeFilePart(companyName);
  return {
    title, period, companyName: companyName || '', columns, rows, total: total ?? null,
    empty: empty ?? USAGE_WORDS.empty,
    note: note ?? '취소한 식사는 사용수량과 사용금액에서 뺀 값입니다.',
    filename: `${name ? `${name}_` : ''}${safeFilePart(title)}_${periodKey}.xlsx`,
  };
}

export function employeeUsageSheet(usage, companyName, words = USAGE_WORDS) {
  const rows = usage.employees.map((row) => [row.name, row.departmentName || '-', row.teamName || '-', row.employeeNo || '-', num(row.usedCount, words.unitKind), num(row.usageAmount, 'money')]);
  const sum = usage.employees.reduce((acc, row) => ({ count: acc.count + row.usedCount, amount: acc.amount + row.usageAmount }), { count: 0, amount: 0 });
  return sheet({
    note: words.note, empty: words.empty, title: words.titles[0], period: formatPeriodYm(usage.periodYm), periodKey: usage.periodYm, companyName,
    columns: [{ label: '사원명' }, { label: '부서' }, { label: '팀' }, { label: '사번' }, { label: words.count, kind: words.unitKind }, { label: words.amount, kind: 'money' }],
    rows, total: rows.length ? ['합계', '', '', '', num(sum.count, words.unitKind), num(sum.amount, 'money')] : null,
  });
}

export function dailyUsageSheet(usage, companyName, words = USAGE_WORDS) {
  const rows = usage.daily.map((row) => [row.date, num(row.uniqueUsers, 'people'), num(row.usedCount, words.unitKind), num(row.usageAmount, 'money')]);
  const sum = usage.daily.reduce((acc, row) => ({ count: acc.count + row.usedCount, amount: acc.amount + row.usageAmount }), { count: 0, amount: 0 });
  return sheet({
    note: words.note, empty: words.empty, title: words.titles[1], period: formatPeriodYm(usage.periodYm), periodKey: usage.periodYm, companyName,
    columns: [{ label: '날짜' }, { label: '사원수', kind: 'people' }, { label: words.count, kind: words.unitKind }, { label: words.amount, kind: 'money' }],
    rows, total: rows.length ? ['합계', '', num(sum.count, words.unitKind), num(sum.amount, 'money')] : null,
  });
}

// Same shape as the screen: one column per month, one row per figure.
export function monthlyUsageSheet(months, companyName, words = USAGE_WORDS) {
  const sum = months.reduce((acc, row) => ({ count: acc.count + row.usedCount, amount: acc.amount + row.usageAmount }), { count: 0, amount: 0 });
  const first = months[0].ym;
  const last = months.at(-1).ym;
  return sheet({
    note: words.note, empty: words.empty, title: words.titles[2], period: `${formatPeriodYm(first)} ~ ${formatPeriodYm(last)}`, periodKey: first === last ? first : `${first}~${last}`, companyName,
    columns: [{ label: '구분' }, ...months.map((row) => ({ label: formatPeriodYm(row.ym), kind: 'number' })), { label: '합계', kind: 'number' }],
    rows: [
      [words.count, ...months.map((row) => num(row.usedCount, words.unitKind)), num(sum.count, words.unitKind)],
      [words.amount, ...months.map((row) => num(row.usageAmount, 'money')), num(sum.amount, 'money')],
    ],
  });
}

const visualLength = (text) => [...String(text)].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);

// Excel: numbers stay numbers (the unit goes into the header) so the file can be summed and sorted.
export function usageSheetXlsx(model) {
  const header = model.columns.map((column) => ({ value: UNITS[column.kind] ? `${column.label}(${UNITS[column.kind]})` : column.label, style: XLSX_STYLE.header }));
  // When the columns carry no unit (the monthly sheet), the unit goes into the row label instead.
  const unitless = !model.columns.some((column) => UNITS[column.kind]);
  const rowLabel = (cells) => { const unit = unitless ? UNITS[cells.find(isNumber)?.kind] : null; return unit ? `${cells[0]}(${unit})` : cells[0]; };
  const body = (cells, textStyle, numberStyle) => cells.map((cell, index) => (isNumber(cell) ? { value: cell.value, style: numberStyle } : { value: (index === 0 ? rowLabel(cells) : cell) ?? '', style: textStyle }));
  const meta = [model.companyName && `업체: ${model.companyName}`, `기간: ${model.period}`].filter(Boolean).join('    ');
  const rows = [
    [{ value: model.title, style: XLSX_STYLE.title }],
    [{ value: meta, style: XLSX_STYLE.meta }],
    [],
    header,
    ...model.rows.map((cells) => body(cells, XLSX_STYLE.text, XLSX_STYLE.number)),
    ...(model.total ? [body(model.total, XLSX_STYLE.totalText, XLSX_STYLE.totalNumber)] : []),
    [],
    [{ value: model.note, style: XLSX_STYLE.meta }],
  ];
  const tableRows = [header, ...model.rows.map((cells) => cells.map((cell) => ({ value: isNumber(cell) ? cell.value.toLocaleString('ko-KR') : cell })))];
  const widths = model.columns.map((_, index) => Math.min(40, Math.max(10, ...tableRows.map((cells) => visualLength(cells[index]?.value ?? '') + 4))));
  const lastColumn = columnName(model.columns.length - 1);
  return buildXlsx({ sheetName: model.title, rows, widths, merges: model.columns.length > 1 ? [`A1:${lastColumn}1`, `A2:${lastColumn}2`] : [] });
}

const htmlEscape = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A self-contained page for printing: it does not depend on the admin theme, so a dark theme still prints black on white.
export function usageSheetPrintHtml(model, printedAt = new Date()) {
  const landscape = model.columns.length > 7;
  const cell = (value, tag, column, extra = '') => `<${tag} class="${isNumber(value) || (tag === 'th' && column?.kind) ? 'num' : ''}${extra}">${htmlEscape(tag === 'th' ? value : displayCell(value))}</${tag}>`;
  const head = model.columns.map((column) => cell(column.label, 'th', column)).join('');
  const rows = model.rows.map((cells) => `<tr>${cells.map((value, index) => cell(value, 'td', model.columns[index])).join('')}</tr>`).join('');
  const total = model.total ? `<tr class="total">${model.total.map((value, index) => `<td class="${isNumber(value) ? 'num' : ''}">${value === '' ? '' : htmlEscape(displayCell(value))}</td>`).join('')}</tr>` : '';
  const stamp = `${printedAt.getFullYear()}-${String(printedAt.getMonth() + 1).padStart(2, '0')}-${String(printedAt.getDate()).padStart(2, '0')}`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${htmlEscape(model.title)}</title><style>
@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 14mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'Malgun Gothic', '맑은 고딕', 'Apple SD Gothic Neo', sans-serif; color: #111; font-size: 11pt; }
h1 { margin: 0 0 6pt; font-size: 17pt; }
.meta { display: flex; justify-content: space-between; margin-bottom: 10pt; font-size: 10.5pt; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #777; padding: 5pt 7pt; text-align: left; }
thead th { background: #eef2ee; text-align: center; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.num { text-align: right; white-space: nowrap; }
tr.total td { font-weight: 700; background: #f6f7f6; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
thead { display: table-header-group; } tr { break-inside: avoid; }
.note { margin-top: 8pt; font-size: 9.5pt; color: #444; }
</style></head><body>
<h1>${htmlEscape(model.title)}</h1>
<div class="meta"><span>${model.companyName ? `${htmlEscape(model.companyName)} · ` : ''}${htmlEscape(model.period)}</span><span>출력일 ${stamp}</span></div>
<table><thead><tr>${head}</tr></thead><tbody>${rows}${total}</tbody></table>
<p class="note">${htmlEscape(model.note)}</p>
</body></html>`;
}
