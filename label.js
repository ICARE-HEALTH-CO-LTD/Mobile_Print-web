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

function clean(v) {
  return String(v ?? '').trim();
}

function el(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function field(doc, caption, value, cls) {
  const row = el(doc, 'div', 'lb-row' + (cls ? ' ' + cls : ''));
  row.append(el(doc, 'span', 'lb-cap', caption), el(doc, 'span', 'lb-val', value));
  return row;
}

function check(doc, text) {
  const row = el(doc, 'div', 'lb-chk on');
  row.append(el(doc, 'span', 'lb-box', '☑'), el(doc, 'span', '', text));
  return row;
}

/**
 * Returns only ticked meal and time-slot entries in display order.
 * "every" is included only when ticked and everyHrs is non-empty.
 */
export function labelBlocks(l = {}) {
  const mealSet = new Set(Array.isArray(l.meal) ? l.meal : []);
  const timeSet = new Set(Array.isArray(l.times) ? l.times : []);
  const hrs = clean(l.everyHrs);

  const meal = [];
  for (const [k, text] of MEAL) {
    if (!mealSet.has(k)) continue;
    if (k === 'every') {
      if (!hrs) continue;
      meal.push(['every', `ทุก ${hrs} ชั่วโมง / EVERY ${hrs} HRS.`]);
    } else {
      meal.push([k, text]);
    }
  }

  const times = [];
  for (const [k, text] of TIMES) {
    if (timeSet.has(k)) times.push([k, text]);
  }

  return { meal, times };
}

/** Warning text when "times per day" and the number of ticked time slots disagree, else ''. */
export function doseWarning(l = {}) {
  const perDay = Number(clean(l.perDay));
  const slots = labelBlocks(l).times.length;
  if (!Number.isInteger(perDay) || perDay < 1 || !slots || perDay === slots) return '';
  return `วันละ ${perDay} ครั้ง แต่ติ๊กช่วงเวลาไว้ ${slots} ช่วง ตรวจให้ตรงกันก่อนพิมพ์`;
}

/**
 * @param doc      document
 * @param printer  { header_name, header_addr, header_phone, label_w_mm, label_h_mm }
 * @param l        cleaned label fields from prn-api (see cleanLabel in handler.ts)
 */
export function renderLabel(doc, printer = {}, l = {}) {
  const page = el(doc, 'div', 'lb-page');
  page.style.width = Number(printer.label_w_mm || 80) + 'mm';
  page.style.height = Number(printer.label_h_mm || 80) + 'mm';

  const head = el(doc, 'div', 'lb-head');
  const shop = clean(printer.header_name);
  const addr = clean(printer.header_addr);
  const phone = clean(printer.header_phone);
  const date = clean(l.date);
  if (shop) head.append(el(doc, 'div', 'lb-shop', shop));
  if (addr) head.append(el(doc, 'div', 'lb-addr', addr));
  if (phone || date) {
    const tel = el(doc, 'div', 'lb-row lb-tel');
    if (phone) tel.append(el(doc, 'span', 'lb-cap', 'เบอร์โทรศัพท์ / Phone No.'), el(doc, 'span', 'lb-val', phone));
    if (date) tel.append(el(doc, 'span', 'lb-cap', 'วันที่ / DATE'), el(doc, 'span', 'lb-val', date));
    head.append(tel);
  }
  if (shop || addr || phone || date) page.append(head);

  // fixed row order and type size like the paper form; fitLabel only shrinks text that would overflow
  const body = el(doc, 'div', 'lb-body');
  const patient = clean(l.patient);
  const qty = clean(l.qty);
  if (patient || qty) {
    const two = el(doc, 'div', 'lb-row');
    if (patient) two.append(el(doc, 'span', 'lb-cap', 'ชื่อ / NAME'), el(doc, 'span', 'lb-val', patient));
    if (qty) two.append(el(doc, 'span', 'lb-cap', 'จำนวน / QTY'), el(doc, 'span', 'lb-val lb-short', qty));
    body.append(two);
  }

  const drug = clean(l.drug);
  if (drug) body.append(field(doc, 'ชื่อยา / MEDICINE', drug));

  const indication = clean(l.indication);
  if (indication) body.append(field(doc, 'ข้อบ่งใช้ / INDICATION', indication, 'lb-stack'));

  const takeVal = clean(l.take);
  const takeUnit = clean(l.takeUnit);
  if (takeVal) {
    const take = el(doc, 'div', 'lb-row lb-dose');
    take.append(el(doc, 'span', 'lb-cap', 'ครั้งละ / TAKE'), el(doc, 'span', 'lb-val lb-num', takeVal));
    if (takeUnit) take.append(el(doc, 'span', 'lb-cap', takeUnit));
    body.append(take);
  }

  const perDay = clean(l.perDay);
  if (perDay) {
    const day = el(doc, 'div', 'lb-row lb-dose');
    day.append(
      el(doc, 'span', 'lb-cap', 'วันละ / TIMES PER DAY'),
      el(doc, 'span', 'lb-val lb-num', perDay),
      el(doc, 'span', 'lb-cap', 'ครั้ง / TIME'),
    );
    body.append(day);
  }

  const blocks = labelBlocks(l);
  if (blocks.meal.length) {
    const row = el(doc, 'div', 'lb-flow');
    blocks.meal.forEach(([, text]) => row.append(check(doc, text)));
    body.append(row);
  }
  if (blocks.times.length) {
    const row = el(doc, 'div', 'lb-flow');
    blocks.times.forEach(([, text]) => row.append(check(doc, text)));
    body.append(row);
  }

  const note = clean(l.note);
  const note2 = clean(l.note2);
  if (note) {
    body.append(field(doc, 'หมายเหตุ', note, 'lb-note'));
    if (note2) {
      const extra = el(doc, 'div', 'lb-row lb-note2');
      extra.append(el(doc, 'span', 'lb-val', note2));
      body.append(extra);
    }
  } else if (note2) {
    body.append(field(doc, 'หมายเหตุ', note2, 'lb-note'));
  }

  const pharmacist = clean(l.pharmacist);
  if (pharmacist) body.append(field(doc, 'เภสัชกรผู้จ่ายยา (ภ.) / PHARMACIST', pharmacist));

  const exp = clean(l.exp);
  if (exp) body.append(field(doc, 'วันหมดอายุ / Exp Date', exp));

  page.append(body);
  return page;
}

const overflows = (e) => e.scrollWidth > e.clientWidth + 1;

/** True when the text spills past the page bottom or past the right edge of any row or value. */
function tooBig(page) {
  return page.scrollHeight > page.clientHeight + 1 || [...page.querySelectorAll('.lb-body .lb-row, .lb-body .lb-flow, .lb-body .lb-val')].some(overflows);
}

const MIN_PT = 6;
const MAX_PT = 8.5;

/**
 * Keeps the body at the form's standard size and shrinks it only when the text would overflow.
 * Needs the page in a laid-out DOM (the phone preview, or the hub's off-screen #printArea).
 * Returns false when the text is still cut off at the smallest size: such a label must not be printed.
 * One parameter on purpose: pages.forEach(fitLabel) once passed the index as a font size and printed blank labels.
 */
export function fitLabel(page) {
  const minPt = MIN_PT;
  const maxPt = MAX_PT;
  const body = page.querySelector('.lb-body');
  if (!body) return true;
  body.style.fontSize = maxPt + 'pt';
  if (!tooBig(page)) return true;
  let lo = minPt;
  let hi = maxPt;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    body.style.fontSize = mid + 'pt';
    if (tooBig(page)) hi = mid;
    else lo = mid;
  }
  // step down until it fits: line wrapping can change between nearly equal sizes
  while (lo > minPt) {
    body.style.fontSize = lo + 'pt';
    if (!tooBig(page)) return true;
    lo = Math.max(minPt, lo - 0.25);
  }
  body.style.fontSize = minPt + 'pt';
  return !tooBig(page);
}

/** @page rule for the hub; numbers only, so it is safe to put in a <style> element. */
export function pageRule(printer) {
  const w = Number(printer.label_w_mm) || 80;
  const h = Number(printer.label_h_mm) || 80;
  return `@page { size: ${w}mm ${h}mm; margin: 0; }`;
}
