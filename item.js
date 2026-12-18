// Maps a prn_items row (from items.search) to the drug label form fields.

const PURE_QTY_RE = /^[0-9.,/\s–-]+$/;
const ZERO_RE = /^0+(\.0+)?$/;

function cleanSpaces(v) {
  return String(v ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * NAV names pad a maker/generic note after the drug name with 3+ spaces
 * ("LYRICA 150MG.14'S             (pregabalin)") and wrap some names in brackets ("(OTAGIL 20MG.10'S)").
 * The label shows only the drug name. Two spaces stay: they occur inside real names ("OMACOR  28'S").
 */
export function drugName(name) {
  let s = String(name ?? '').trim().split(/\s{3,}/)[0];
  if (s.startsWith('(')) {
    s = s.slice(1);
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes > opens) s = s.replace(/\)\s*$/, '');
  }
  return cleanSpaces(s);
}

function nonZero(v) {
  const s = cleanSpaces(v);
  return !s || ZERO_RE.test(s) ? '' : s;
}

function normUom(v) {
  const s = cleanSpaces(v);
  return s ? s.replace(/\s*\/\s*/g, ' / ') : '';
}

/**
 * Converts one NAV item record into label fields ready for the form and renderLabel.
 * Leaves patient, qty, pharmacist, exp, and date untouched (caller keeps them).
 */
export function itemToLabel(item = {}) {
  const doseText = nonZero(item.dose_text);
  const dose = nonZero(item.dose);
  const take = doseText || dose;
  const uom = normUom(item.dose_uom);
  const takeUnit = !take
    ? ''
    : doseText && !PURE_QTY_RE.test(doseText)
      ? ''
      : uom;

  const perDay = nonZero(item.per_day);
  const everyHrs = nonZero(item.every_hrs);

  const meal = [];
  const mealKind = cleanSpaces(item.meal).toLowerCase();
  if (mealKind === 'before') meal.push('before');
  if (mealKind === 'after') meal.push('after');
  if (everyHrs) meal.push('every');
  if (item.as_need === true) meal.push('prn');

  const times = [];
  if (item.morning === true) times.push('morning');
  if (item.noon === true) times.push('noon');
  if (item.evening === true) times.push('evening');
  if (item.night === true) times.push('bed');

  return {
    drug: drugName(item.name),
    indication: cleanSpaces(item.indication),
    take,
    takeUnit,
    perDay,
    meal,
    everyHrs,
    times,
    note: cleanSpaces(item.note1),
    note2: cleanSpaces(item.note2),
  };
}
