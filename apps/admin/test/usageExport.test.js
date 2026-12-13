import test from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, columnName, crc32, XLSX_STYLE } from '../src/simpleXlsx.js';
import { dailyUsageSheet, displayCell, employeeUsageSheet, monthlyUsageSheet, usageSheetPrintHtml, usageSheetXlsx } from '../src/usageExport.js';

// Read a stored zip back: every entry's name, bytes and whether its CRC matches.
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'end record');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = {};
  for (let i = 0; i < count; i += 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50, 'central record');
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    assert.equal(view.getUint32(local, true), 0x04034b50, 'local record');
    assert.equal(view.getUint16(local + 8, true), 0, 'stored');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    assert.equal(crc32(data), view.getUint32(at + 16, true), `crc of ${name}`);
    files[name] = decoder.decode(data);
    at += 46 + nameLength;
  }
  return files;
}

const usage = {
  periodYm: '2026-12',
  employees: [
    { id: 'a', name: '김하늘', departmentName: '개발본부', teamName: '플랫폼팀', employeeNo: 'E001', usedCount: 3, usageAmount: 24000 },
    { id: 'b', name: '이바다 & <Co>', departmentName: '운영', teamName: '', employeeNo: null, usedCount: 1234, usageAmount: 9872000 },
  ],
  daily: [
    { id: 'd1', date: '2026-12-01', uniqueUsers: 2, usedCount: 3, usageAmount: 24000 },
    { id: 'd2', date: '2026-12-02', uniqueUsers: 1, usedCount: 1, usageAmount: 8000 },
  ],
};

test('crc32 and column names match the reference values', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(columnName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('buildXlsx writes a readable workbook: numbers as numbers, text escaped', () => {
  const files = unzip(buildXlsx({ sheetName: '시트/이름', rows: [[{ value: 'a<b', style: XLSX_STYLE.header }, { value: 1500, style: XLSX_STYLE.number }], [], [null, { value: 0 }]], widths: [12, 20], merges: ['A1:B1'] }));
  assert.deepEqual(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = files['xl/worksheets/sheet1.xml'];
  assert.match(sheet, /<c r="A1" s="2" t="inlineStr"><is><t xml:space="preserve">a&lt;b<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B1" s="4"><v>1500<\/v><\/c>/);
  assert.match(sheet, /<row r="2"><\/row>/);
  assert.match(sheet, /<row r="3"><c r="B3" s="0"><v>0<\/v><\/c><\/row>/);
  assert.match(sheet, /<col min="2" max="2" width="20" customWidth="1"\/>/);
  assert.match(sheet, /<mergeCell ref="A1:B1"\/>/);
  assert.match(files['xl/workbook.xml'], /<sheet name="시트 이름"/);
});

test('사원별 sheet: six columns, a total row, and a file name with company and month', () => {
  const sheet = employeeUsageSheet(usage, '합성 상사 (주)');
  assert.deepEqual(sheet.columns.map((column) => column.label), ['사원명', '부서', '팀', '사번', '사용수량', '사용금액']);
  assert.deepEqual(sheet.rows[0].map(displayCell), ['김하늘', '개발본부', '플랫폼팀', 'E001', '3건', '₩24,000']);
  assert.deepEqual(sheet.rows[1].map(displayCell), ['이바다 & <Co>', '운영', '-', '-', '1,234건', '₩9,872,000']);
  assert.deepEqual(sheet.total.map((cell) => (cell === '' ? '' : displayCell(cell))), ['합계', '', '', '', '1,237건', '₩9,896,000']);
  assert.equal(sheet.filename, '합성_상사_(주)_사원별_사용내역_2026-12.xlsx');
  assert.equal(sheet.period, '2026년 12월');

  const xml = unzip(usageSheetXlsx(sheet))['xl/worksheets/sheet1.xml'];
  assert.match(xml, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">사원별 사용내역</);
  assert.match(xml, /업체: 합성 상사 \(주\) {4}기간: 2026년 12월/);
  for (const header of ['사원명', '부서', '팀', '사번', '사용수량(건)', '사용금액(원)']) assert.ok(xml.includes(`>${header}</t>`), header);
  assert.match(xml, /<c r="E5" s="4"><v>3<\/v><\/c><c r="F5" s="4"><v>24000<\/v><\/c>/);
  assert.match(xml, /이바다 &amp; &lt;Co&gt;/);
  assert.match(xml, /<c r="A7" s="5" t="inlineStr"><is><t xml:space="preserve">합계</);
  assert.match(xml, /<c r="E7" s="6"><v>1237<\/v><\/c><c r="F7" s="6"><v>9896000<\/v><\/c>/);
  assert.match(xml, /<mergeCell ref="A1:F1"\/>/);
});

test('일자별 sheet: date, 사원수, 사용수량, 사용금액 and totals', () => {
  const sheet = dailyUsageSheet(usage, '');
  assert.deepEqual(sheet.columns.map((column) => column.label), ['날짜', '사원수', '사용수량', '사용금액']);
  assert.deepEqual(sheet.rows.map((row) => row.map(displayCell)), [['2026-12-01', '2명', '3건', '₩24,000'], ['2026-12-02', '1명', '1건', '₩8,000']]);
  assert.deepEqual(sheet.total.slice(2).map(displayCell), ['4건', '₩32,000']);
  assert.equal(sheet.filename, '일자별_사용내역_2026-12.xlsx');
  const xml = unzip(usageSheetXlsx(sheet))['xl/worksheets/sheet1.xml'];
  for (const header of ['날짜', '사원수(명)', '사용수량(건)', '사용금액(원)']) assert.ok(xml.includes(`>${header}</t>`), header);
  assert.match(xml, /기간: 2026년 12월/);
  assert.doesNotMatch(xml, /업체:/);
});

test('월별 sheet keeps the screen shape: months across, two rows, a 합계 column', () => {
  const months = [{ ym: '2026-10', usedCount: 10, usageAmount: 80000 }, { ym: '2026-11', usedCount: 0, usageAmount: 0 }, { ym: '2026-12', usedCount: 5, usageAmount: 40000 }];
  const sheet = monthlyUsageSheet(months, '합성상사');
  assert.deepEqual(sheet.columns.map((column) => column.label), ['구분', '2026년 10월', '2026년 11월', '2026년 12월', '합계']);
  assert.deepEqual(sheet.rows.map((row) => row.map(displayCell)), [['사용수량', '10건', '0건', '5건', '15건'], ['사용금액', '₩80,000', '₩0', '₩40,000', '₩120,000']]);
  assert.equal(sheet.total, null);
  assert.equal(sheet.period, '2026년 10월 ~ 2026년 12월');
  assert.equal(sheet.filename, '합성상사_월별_사용내역_2026-10~2026-12.xlsx');
  const xml = unzip(usageSheetXlsx(sheet))['xl/worksheets/sheet1.xml'];
  assert.ok(xml.includes('>사용수량(건)</t>') && xml.includes('>사용금액(원)</t>'));
  assert.match(xml, /<c r="B5" s="4"><v>10<\/v><\/c><c r="C5" s="4"><v>0<\/v><\/c><c r="D5" s="4"><v>5<\/v><\/c><c r="E5" s="4"><v>15<\/v><\/c>/);
  assert.equal(monthlyUsageSheet([months[0]], '').filename, '월별_사용내역_2026-10.xlsx');
});

test('the print page is self-contained, escaped, and turns sideways for many columns', () => {
  const html = usageSheetPrintHtml(employeeUsageSheet(usage, '합성상사'), new Date(2026, 11, 13));
  assert.match(html, /@page \{ size: A4 portrait/);
  assert.match(html, /<h1>사원별 사용내역<\/h1>/);
  assert.match(html, /합성상사 · 2026년 12월/);
  assert.match(html, /출력일 2026-12-13/);
  assert.match(html, /<td class="">이바다 &amp; &lt;Co&gt;<\/td>/);
  assert.match(html, /<td class="num">₩9,872,000<\/td>/);
  assert.match(html, /<tr class="total"><td class="">합계<\/td>/);
  assert.doesNotMatch(html, /<script|<link|src=/);
  const wide = usageSheetPrintHtml(monthlyUsageSheet(Array.from({ length: 12 }, (_, index) => ({ ym: `2026-${String(index + 1).padStart(2, '0')}`, usedCount: 1, usageAmount: 1 })), ''));
  assert.match(wide, /@page \{ size: A4 landscape/);
});

test('an empty month still builds a sheet (no total row)', () => {
  const sheet = employeeUsageSheet({ periodYm: '2026-12', employees: [], daily: [] }, '합성상사');
  assert.deepEqual(sheet.rows, []);
  assert.equal(sheet.total, null);
  assert.ok(usageSheetXlsx(sheet).length > 500);
});
