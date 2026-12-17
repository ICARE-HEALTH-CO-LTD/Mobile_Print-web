// Draws one drug label (the paper form, 80x80 mm by default) with DOM nodes and textContent only.
// Label text comes from staff input, so it must never be parsed as HTML.

const MEAL = [
  ['before', 'ก่อนอาหาร / BEFORE MEAL'],
  ['after', 'หลังอาหาร / AFTER MEAL'],
  ['every', 'ทุก / EVERY'],
  ['prn', 'เฉพาะเมื่อมีอาการ / AS NEEDED'],
];
const TIMES = [
  ['morning', 'เช้า / BREAKFAST'],
  ['noon', 'กลางวัน / LUNCH'],
  ['evening', 'เย็น / DINNER'],
  ['bed', 'ก่อนนอน / BEFORE BED'],
];

function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** "label: value" row; an empty value shows a dotted line to write on by hand. */
function field(doc, caption, value, cls) {
  const row = el(doc, 'div', 'lb-row' + (cls ? ' ' + cls : ''));
  row.append(el(doc, 'span', 'lb-cap', caption), el(doc, 'span', 'lb-val', value || ''));
  return row;
}

function check(doc, on, text, extra) {
  const row = el(doc, 'div', 'lb-chk' + (on ? ' on' : ''));
  row.append(el(doc, 'span', 'lb-box', on ? '☑' : '☐'), el(doc, 'span', '', text + (extra ? ' ' + extra : '')));
  return row;
}

/**
 * @param doc      document
 * @param printer  { header_name, header_addr, header_phone, label_w_mm, label_h_mm }
 * @param l        cleaned label fields from prn-api (see cleanLabel in handler.ts)
 */
export function renderLabel(doc, printer, l) {
  const page = el(doc, 'div', 'lb-page');
  page.style.width = Number(printer.label_w_mm || 80) + 'mm';
  page.style.height = Number(printer.label_h_mm || 80) + 'mm';

  const head = el(doc, 'div', 'lb-head');
  head.append(el(doc, 'div', 'lb-shop', printer.header_name || ''));
  if (printer.header_addr) head.append(el(doc, 'div', 'lb-addr', printer.header_addr));
  const tel = el(doc, 'div', 'lb-row lb-tel');
  tel.append(
    el(doc, 'span', 'lb-cap', 'โทร / Phone'), el(doc, 'span', 'lb-val', printer.header_phone || ''),
    el(doc, 'span', 'lb-cap', 'วันที่ / DATE'), el(doc, 'span', 'lb-val', l.date || ''),
  );
  head.append(tel);
  page.append(head);

  const two = el(doc, 'div', 'lb-row');
  two.append(
    el(doc, 'span', 'lb-cap', 'ชื่อ / NAME'), el(doc, 'span', 'lb-val', l.patient || ''),
    el(doc, 'span', 'lb-cap', 'จำนวน / QTY'), el(doc, 'span', 'lb-val lb-short', l.qty || ''),
  );
  page.append(two);
  page.append(field(doc, 'ชื่อยา / MEDICINE', l.drug, 'lb-drug'));
  page.append(field(doc, 'ข้อบ่งใช้ / INDICATION', l.indication));

  const take = el(doc, 'div', 'lb-row lb-dose');
  take.append(
    el(doc, 'span', 'lb-cap', 'ครั้งละ / TAKE'), el(doc, 'span', 'lb-val lb-num', l.take || ''),
    el(doc, 'span', 'lb-cap', l.takeUnit || 'เม็ด / TABLET'),
  );
  page.append(take);
  const day = el(doc, 'div', 'lb-row lb-dose');
  day.append(
    el(doc, 'span', 'lb-cap', 'วันละ / TIMES PER DAY'), el(doc, 'span', 'lb-val lb-num', l.perDay || ''),
    el(doc, 'span', 'lb-cap', 'ครั้ง / TIME'),
  );
  page.append(day);

  const meal = l.meal || [];
  const times = l.times || [];
  const grid = el(doc, 'div', 'lb-grid');
  const left = el(doc, 'div');
  const right = el(doc, 'div');
  MEAL.forEach(([k, t]) => left.append(check(doc, meal.includes(k), t, k === 'every' ? (l.everyHrs || '…') + ' ชั่วโมง / HRS.' : '')));
  TIMES.forEach(([k, t]) => right.append(check(doc, times.includes(k), t)));
  grid.append(left, right);
  page.append(grid);

  page.append(field(doc, 'หมายเหตุ', l.note, 'lb-note'));
  page.append(field(doc, 'เภสัชกรผู้จ่ายยา (ภ.) / PHARMACIST', l.pharmacist));
  page.append(field(doc, 'วันหมดอายุ / Exp Date', l.exp));
  return page;
}

/** @page rule for the hub; numbers only, so it is safe to put in a <style> element. */
export function pageRule(printer) {
  const w = Number(printer.label_w_mm) || 80;
  const h = Number(printer.label_h_mm) || 80;
  return `@page { size: ${w}mm ${h}mm; margin: 0; }`;
}
