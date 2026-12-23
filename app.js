import { api, show } from './api.js';
import { validPayroll } from './guest.js';
import { itemToLabel } from './item.js';
import { doseWarning, fitLabel, renderLabel } from './label.js';
import { batchJobs, confirmAll, deviceBarcodes, photoRowsFrom, resizeToJpeg, rowLabel } from './photo.js';

const SESSION_KEY = 'prn-session-v1';
const LAST_PRINTER_KEY = 'prn-last-printer';
const $ = (id) => document.getElementById(id);

let sess = null; // { session, staff, expiresAt }
let printers = [];
let today = '';
let searchTimer = null;
let searchSeq = 0;
let scanStream = null;
let scanTimer = null;
let photoRows = [];
let photoBusy = false;
let wired = false;
let sending = false;
let tooLong = false; // the previewed label is cut off even at the smallest text size

function loadSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return s && s.expiresAt > Date.now() ? s : null;
  } catch { return null; }
}

async function boot() {
  const params = new URLSearchParams(location.search);
  const pt = params.get('pt');
  if (pt) {
    history.replaceState(null, '', location.pathname);
    localStorage.removeItem(SESSION_KEY);
    sess = null;
    showGuest(pt);
    return;
  }
  const link = params.get('sso');
  if (link) {
    // drop the one-time link from the address bar and history
    history.replaceState(null, '', location.pathname);
    try {
      sess = await api('session', { link });
      localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    } catch (e) {
      // reason code (expired / reused / bad_signature …) tells support why the link failed
      show($('msg'), e.message + (e.code ? ' [' + e.code + ']' : ''), 'err');
    }
  }
  sess = sess || loadSession();
  if (!sess) { $('needLogin').classList.remove('hidden'); return; }
  wire();
  await loadPrinters();
}

function showGuest(qr) {
  $('guestCard').classList.remove('hidden');
  $('guestForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const payroll = $('gPayroll').value;
    if (!validPayroll(payroll)) {
      show($('gMsg'), 'รหัสเงินเดือนต้องเป็นตัวเลข 9 หลัก', 'err');
      return;
    }
    const btn = $('btnGuest');
    btn.disabled = true;
    show($('gMsg'), 'กำลังเข้าสู่ระบบ…', 'info');
    try {
      sess = await api('guest.start', { qr, code: $('gCode').value, payroll });
      localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
      wire();
      await loadPrinters();
      $('gCode').value = '';
      $('gPayroll').value = '';
      show($('gMsg'), '');
    } catch (e) {
      show($('gMsg'), e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });
}

async function call(action, body = {}, opts) {
  try {
    return await api(action, { session: sess.session, ...body }, opts);
  } catch (e) {
    if (e.status === 401) {
      stopScan();
      photoRows = [];
      renderPhotoRows();
      localStorage.removeItem(SESSION_KEY);
      ['printCard', 'adminCard', 'checkinCard', 'guestCard'].forEach((id) => $(id).classList.add('hidden'));
      $('who').textContent = '';
      $('btnBranch').classList.add('hidden');
      $('btnLogout').classList.add('hidden');
      $('needLogin').classList.remove('hidden');
    }
    throw e;
  }
}

function bkkTime(ms) {
  const d = new Date(Number(ms) + 7 * 3600 * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function setWho(here) {
  $('btnLogout').classList.remove('hidden');
  if (sess.staff.pt) {
    const unit = here || sess.staff.unit;
    $('who').textContent = `${sess.staff.n} · สาขา ${unit} · ใช้ได้ถึง ${bkkTime(sess.expiresAt)}`;
    $('btnBranch').classList.add('hidden');
    return;
  }
  $('who').textContent = `${sess.staff.n}${here ? ' · สาขา ' + here : ''}`;
  $('btnBranch').classList.toggle('hidden', !here || sess.staff.role === 'ADMIN');
}

/** "Which branch are you at today?" Home unit needs no code; any other branch needs the code on its PC screen. */
function showCheckin(units) {
  stopScan();
  $('printCard').classList.add('hidden');
  $('checkinCard').classList.remove('hidden');
  const sel = $('ciUnit');
  sel.replaceChildren(...units.map((u) => {
    const o = document.createElement('option');
    o.value = u;
    o.textContent = u === sess.staff.unit ? `${u} (สาขาของฉันใน JT)` : u;
    return o;
  }));
  if (units.includes(sess.staff.unit)) sel.value = sess.staff.unit;
  $('ciNone').classList.toggle('hidden', units.length > 0);
  syncCode();
}

function syncCode() {
  const home = $('ciUnit').value === sess.staff.unit;
  $('ciCodeBox').classList.toggle('hidden', home);
  $('ciCode').required = !home;
}

async function loadPrinters() {
  const r = await call('printers');
  today = r.today;
  if (r.needCheckin) { setWho(''); showCheckin(r.units); return; }
  $('checkinCard').classList.add('hidden');
  $('guestCard').classList.add('hidden');
  $('printCard').classList.remove('hidden');
  if (sess.staff.role === 'ADMIN') $('adminCard').classList.remove('hidden');
  setWho(r.here);
  printers = r.printers;
  const sel = $('printer');
  sel.replaceChildren(...printers.map((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.unit} · ${p.name} · ${p.online ? 'ออนไลน์' : 'ออฟไลน์'}`;
    return o;
  }));
  const last = localStorage.getItem(LAST_PRINTER_KEY);
  if (printers.some((p) => p.id === last)) sel.value = last;
  $('noPrinter').classList.toggle('hidden', printers.length > 0);
  syncPhotoFooter();
  if (sess.staff.role === 'ADMIN') drawPrinterList();
  preview();
}

const checked = (box) => [...$(box).querySelectorAll('input:checked')].map((i) => i.value);

function readLabel() {
  return {
    patient: $('patient').value, qty: $('qty').value, drug: $('drug').value, indication: $('indication').value,
    take: $('take').value, takeUnit: $('takeUnit').value, perDay: $('perDay').value, meal: checked('meal'),
    everyHrs: $('everyHrs').value, times: checked('times'), note: $('note').value, note2: $('note2').value,
    pharmacist: $('pharmacist').value, exp: $('exp').value, date: today,
  };
}

function setSearchMsg(text) {
  const el = $('searchMsg');
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

function hideSearch() {
  $('searchList').replaceChildren();
  $('searchList').classList.add('hidden');
  setSearchMsg('');
}

function setTakeUnit(unit) {
  const sel = $('takeUnit');
  sel.querySelectorAll('option[data-nav="1"]').forEach((o) => o.remove());
  if (unit && ![...sel.options].some((o) => o.value === unit)) {
    const o = document.createElement('option');
    o.value = unit;
    o.textContent = unit;
    o.dataset.nav = '1';
    sel.append(o);
  }
  sel.value = unit;
}

/** Fills drug and dosage fields from a NAV item. Quantity and expiry belong to the previous drug, so they are cleared. */
function applyItem(item) {
  const l = itemToLabel(item);
  $('drug').value = l.drug;
  $('qty').value = '';
  $('exp').value = '';
  $('indication').value = l.indication;
  $('take').value = l.take;
  setTakeUnit(l.takeUnit);
  $('perDay').value = l.perDay;
  $('everyHrs').value = l.everyHrs;
  $('note').value = l.note;
  $('note2').value = l.note2;
  document.querySelectorAll('#meal input').forEach((i) => { i.checked = l.meal.includes(i.value); });
  document.querySelectorAll('#times input').forEach((i) => { i.checked = l.times.includes(i.value); });
  $('searchList').replaceChildren();
  $('searchList').classList.add('hidden');
  setSearchMsg(`ดึงข้อมูล ${item.item_no} · ${l.drug}`);
  preview();
}

function showResults(items, more) {
  const list = $('searchList');
  const rows = items.map((item) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-item';
    const name = document.createElement('span');
    name.className = 'search-name';
    name.textContent = String(item.name || '').trim().replace(/\s+/g, ' ');
    const meta = document.createElement('span');
    meta.className = 'search-code';
    const gen = Array.isArray(item.generics) && item.generics.length ? ` · ${item.generics.join(', ')}` : '';
    meta.textContent = item.item_no + gen;
    btn.append(name, meta);
    btn.addEventListener('click', () => applyItem(item));
    li.append(btn);
    return li;
  });
  list.replaceChildren(...rows);
  list.classList.remove('hidden');
  setSearchMsg(more
    ? `แสดง ${items.length} รายการแรก ยังมีอีก พิมพ์ความแรงหรือคำอื่นเพิ่ม เช่น "para 500"`
    : `พบ ${items.length} รายการ (แตะเพื่อเลือก)`);
}

async function runSearch(raw) {
  const q = String(raw || '').trim();
  if (!q) { hideSearch(); return; }
  const seq = ++searchSeq;
  $('searchList').classList.add('hidden');
  setSearchMsg('กำลังค้นหา…');
  try {
    const r = await call('items.search', { q });
    if (seq !== searchSeq) return;
    const items = Array.isArray(r.items) ? r.items : [];
    if (items.length === 0) {
      $('searchList').replaceChildren();
      $('searchList').classList.add('hidden');
      setSearchMsg('ไม่พบรายการยาที่ตรงกัน');
    } else if (items.length === 1) {
      applyItem(items[0]);
    } else {
      showResults(items, r.more === true);
    }
  } catch (e) {
    if (seq !== searchSeq) return;
    $('searchList').classList.add('hidden');
    setSearchMsg(e.message || 'ค้นหาไม่สำเร็จ');
  }
}

function stopScan() {
  clearTimeout(scanTimer);
  scanTimer = null;
  if (scanStream) {
    scanStream.getTracks().forEach((t) => t.stop());
    scanStream = null;
  }
  const v = $('scanVideo');
  if (v) v.srcObject = null;
  const box = $('scanBox');
  if (box) box.classList.add('hidden');
}

async function startScan() {
  if (scanStream) { stopScan(); return; }
  // shortcut: no zxing fallback in phase 1, add it when branch phones without BarcodeDetector need scanning
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  let detector;
  try {
    detector = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'] });
  } catch {
    detector = new window.BarcodeDetector();
  }
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const video = $('scanVideo');
    video.srcObject = scanStream;
    $('scanBox').classList.remove('hidden');
    await video.play();
    const tick = async () => {
      if (!scanStream) return;
      try {
        if (video.readyState >= 2) {
          const found = await detector.detect(video);
          const code = found && found[0] && found[0].rawValue ? String(found[0].rawValue).trim() : '';
          if (code) {
            stopScan();
            $('itemSearch').value = code;
            runSearch(code);
            return;
          }
        }
      } catch { /* ignore transient frame read errors */ }
      scanTimer = setTimeout(tick, 150);
    };
    tick();
  } catch {
    stopScan();
    setSearchMsg('เปิดกล้องไม่ได้ กรุณาอนุญาตการใช้กล้อง');
  }
}

function cleanItemName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ');
}

function batchBase() {
  return {
    date: today,
    pharmacist: $('pharmacist').value,
  };
}

function syncPhotoFooter() {
  const card = $('photoCard');
  if (!card) return;
  const active = photoRows.filter((r) => !r.removed);
  if (active.length === 0) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  const res = batchJobs(photoRows, batchBase());
  const toConfirm = active.filter((r) => r.item && !r.confirmed).length;
  $('btnConfirmAll').textContent = toConfirm > 0 ? `ยืนยันทั้งหมด (${toConfirm} รายการ)` : 'ยืนยันครบแล้ว';
  $('btnConfirmAll').disabled = photoBusy || toConfirm === 0;
  $('btnPrintAll').textContent = `พิมพ์ทั้งหมด (${active.length} ใบ)`;
  $('btnPrintAll').disabled = photoBusy || printers.length === 0 || Boolean(res.error);
  $('photoHint').textContent = printers.length === 0
    ? 'ยังไม่มีเครื่องพิมพ์ของสาขานี้'
    : (res.error || 'พร้อมส่งพิมพ์ทุกรายการ');
}

function renderPhotoRows() {
  const box = $('photoRows');
  if (!box) return;
  const active = photoRows.filter((r) => !r.removed);
  const redraws = [];
  const nodes = active.map((row) => {
    const card = document.createElement('div');
    card.className = 'photo-row' + (row.confirmed && row.item ? ' ok' : '');

    const readEl = document.createElement('div');
    readEl.className = 'photo-read';
    readEl.textContent = (row.source === 'barcode' ? 'บาร์โค้ด: ' : 'อ่านจากรูป: ') + row.read;

    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'เลือกรายการยา');
    if (row.candidates.length === 0) {
      const emptyOpt = document.createElement('option');
      emptyOpt.value = '';
      emptyOpt.textContent = 'ไม่พบรายการยา — พิมพ์ค้นหาด้านล่าง';
      sel.append(emptyOpt);
    } else {
      row.candidates.forEach((c) => {
        const opt = document.createElement('option');
        opt.value = c.item_no;
        opt.textContent = `${cleanItemName(c.name)} · ${c.item_no}`;
        sel.append(opt);
      });
      if (row.item) sel.value = row.item.item_no;
    }

    const searchWrap = document.createElement('div');
    searchWrap.className = 'photo-search';
    const searchInp = document.createElement('input');
    searchInp.type = 'search';
    searchInp.maxLength = 40;
    searchInp.placeholder = 'ค้นหายาแทน (ชื่อ / รหัส / บาร์โค้ด)';
    searchInp.value = row.searchQuery || '';
    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'sec';
    searchBtn.textContent = 'ค้นหา';
    searchWrap.append(searchInp, searchBtn);

    const searchNote = document.createElement('div');
    searchNote.className = 'search-msg' + (row.searchNote ? '' : ' hidden');
    searchNote.textContent = row.searchNote || '';

    const ctrl = document.createElement('div');
    ctrl.className = 'photo-ctrl';

    const copiesLbl = document.createElement('label');
    copiesLbl.className = 'photo-copies';
    const copiesInp = document.createElement('input');
    copiesInp.type = 'number';
    copiesInp.min = '1';
    copiesInp.max = '20';
    copiesInp.value = String(row.copies);
    copiesLbl.append('จำนวนดวง', copiesInp);

    const expLbl = document.createElement('label');
    expLbl.className = 'photo-copies';
    const expInp = document.createElement('input');
    expInp.className = 'exp-in';
    expInp.maxLength = 20;
    expInp.placeholder = 'เช่น 05/2570';
    expInp.value = row.exp;
    expLbl.append('วันหมดอายุ', expInp);

    const confirmLbl = document.createElement('label');
    confirmLbl.className = 'photo-confirm' + (row.item ? '' : ' disabled');
    const confirmChk = document.createElement('input');
    confirmChk.type = 'checkbox';
    confirmChk.disabled = !row.item;
    confirmChk.checked = Boolean(row.item && row.confirmed);
    confirmLbl.append(confirmChk, 'ยืนยัน');

    const acts = document.createElement('div');
    acts.className = 'photo-acts';
    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'sec';
    btnEdit.textContent = 'แก้ไข';
    btnEdit.disabled = !row.item;
    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'danger';
    btnDel.textContent = 'ลบ';
    acts.append(btnEdit, btnDel);

    ctrl.append(copiesLbl, expLbl, confirmLbl, acts);

    const prev = document.createElement('div');
    prev.className = 'preview photo-preview';
    const warn = document.createElement('div');
    const redraw = () => drawRowPreview(prev, warn, row);
    redraws.push(redraw);

    sel.addEventListener('change', () => {
      row.item = row.candidates.find((c) => c.item_no === sel.value) || null;
      row.confirmed = false;
      confirmChk.checked = false;
      confirmChk.disabled = !row.item;
      confirmLbl.classList.toggle('disabled', !row.item);
      btnEdit.disabled = !row.item;
      card.classList.remove('ok');
      redraw();
      syncPhotoFooter();
    });

    const runRowSearch = async () => {
      const q = searchInp.value.trim();
      row.searchQuery = q;
      if (!q) return;
      searchBtn.disabled = true;
      searchNote.textContent = 'กำลังค้นหา…';
      searchNote.classList.remove('hidden');
      try {
        const r = await call('items.search', { q });
        const items = Array.isArray(r.items) ? r.items : [];
        row.candidates = items;
        row.item = items.length > 0 ? items[0] : null;
        row.confirmed = false;
        row.searchNote = items.length === 0 ? 'ไม่พบรายการยาที่ตรงกัน'
          : (r.more ? 'มีมากกว่า 20 รายการ พิมพ์ความแรงหรือคำอื่นเพิ่ม' : '');
        renderPhotoRows();
      } catch (e) {
        row.searchNote = e.message || 'ค้นหาไม่สำเร็จ';
        searchNote.textContent = row.searchNote;
        searchNote.classList.remove('hidden');
        searchBtn.disabled = false;
      }
    };
    searchBtn.addEventListener('click', runRowSearch);
    searchInp.addEventListener('input', () => { row.searchQuery = searchInp.value; });
    searchInp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        runRowSearch();
      }
    });

    copiesInp.addEventListener('input', () => {
      row.copies = Number(copiesInp.value);
      syncPhotoFooter();
    });

    expInp.addEventListener('input', () => {
      row.exp = expInp.value;
      redraw();
      syncPhotoFooter();
    });

    confirmChk.addEventListener('change', () => {
      row.confirmed = Boolean(row.item && confirmChk.checked);
      card.classList.toggle('ok', row.confirmed);
      syncPhotoFooter();
    });

    btnEdit.addEventListener('click', () => {
      if (!row.item) return;
      applyItem(row.item);
      $('exp').value = row.exp;
      preview();
      row.removed = true;
      renderPhotoRows();
      $('drug').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    btnDel.addEventListener('click', () => {
      row.removed = true;
      show($('photoMsg'), '');
      renderPhotoRows();
    });

    card.append(readEl, sel, searchWrap, searchNote, prev, warn, ctrl);
    return card;
  });
  box.replaceChildren(...nodes);
  // measure only once the card is visible: a hidden label has no size and would always seem to fit
  $('photoCard').classList.toggle('hidden', active.length === 0);
  redraws.forEach((redraw) => redraw());
  syncPhotoFooter();
}

/** Shows the exact label this row will print, so the pharmacist can check it before confirming. */
function drawRowPreview(el, warn, row) {
  row.tooLong = false;
  show(warn, '');
  if (!row.item) {
    el.replaceChildren();
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const label = rowLabel(row.item, batchBase(), row.exp);
  const page = renderLabel(document, currentPrinter(), label);
  el.replaceChildren(page);
  row.tooLong = !fitLabel(page);
  show(warn, row.tooLong ? TOO_LONG : doseWarning(label), 'err');
}

const TOO_LONG = 'ข้อความยาวเกินฉลาก บางส่วนจะถูกตัด ลดหมายเหตุหรือข้อบ่งใช้ก่อนพิมพ์';

async function handlePhotoFile(file) {
  stopScan();
  photoBusy = true;
  $('btnPhoto').disabled = true;
  syncPhotoFooter();
  show($('photoMsg'), 'กำลังอ่านรูป…', 'info');
  $('photoMsg').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    const { b64, canvas } = await resizeToJpeg(file);
    const barcodes = await deviceBarcodes(canvas);
    const r = await call('items.photo', { image: b64, barcodes }, { path: '/photo' });
    photoRows = photoRowsFrom(r.rows);
    if (photoRows.length === 0) {
      renderPhotoRows();
      show($('photoMsg'), 'ไม่พบกล่องยาในรูป ลองถ่ายใหม่', 'err');
    } else {
      show($('photoMsg'), '');
      renderPhotoRows();
      $('photoCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  } catch (e) {
    show($('photoMsg'), e.message || 'อ่านรูปไม่สำเร็จ ลองถ่ายใหม่', 'err');
  } finally {
    photoBusy = false;
    $('btnPhoto').disabled = false;
    $('photoInput').value = '';
    syncPhotoFooter();
  }
}

async function printPhotoBatch() {
  if (photoBusy || printers.length === 0) return;
  const res = batchJobs(photoRows, batchBase());
  if (res.error) {
    syncPhotoFooter();
    return;
  }
  photoBusy = true;
  syncPhotoFooter();
  show($('photoMsg'), 'กำลังส่งพิมพ์…', 'info');
  try {
    const { ids } = await call('print.batch', { printerId: $('printer').value, jobs: res.jobs });
    localStorage.setItem(LAST_PRINTER_KEY, $('printer').value);
    photoRows = [];
    renderPhotoRows();
    show($('photoMsg'), '');
    trackJobs($('photoJobs'), ids, `ฉลากจากรูป ${ids.length} รายการ`);
  } catch (e) {
    show($('photoMsg'), e.message, 'err');
  } finally {
    photoBusy = false;
    syncPhotoFooter();
  }
}

function refreshRowPreviews() {
  if (photoRows.some((r) => !r.removed)) renderPhotoRows();
}

function currentPrinter() {
  return printers.find((p) => p.id === $('printer').value) || { label_w_mm: 80, label_h_mm: 80 };
}

function preview() {
  $('everyBox').classList.toggle('hidden', !checked('meal').includes('every'));
  const label = readLabel();
  const page = renderLabel(document, currentPrinter(), label);
  $('preview').replaceChildren(page);
  tooLong = !fitLabel(page);
  show($('labelWarn'), tooLong ? TOO_LONG : doseWarning(label), 'err');
  syncPrintButton();
}

function syncPrintButton() {
  $('btnPrint').disabled = sending || tooLong || printers.length === 0;
}

/** Removes result lines that are finished; failures stay until the form is cleared. */
function clearFinished(list, failedToo = false) {
  [...list.children].forEach((d) => { if (d.dataset.done === 'ok' || (failedToo && d.dataset.done)) d.remove(); });
}

/** Follows sent jobs to the end on their own line, so the next label can be sent meanwhile. */
async function trackJobs(list, ids, title) {
  clearFinished(list);
  const line = document.createElement('div');
  list.prepend(line);
  const put = (text, kind) => show(line, `${title}: ${text}`, kind);
  const finish = (text, kind) => { put(text, kind); line.dataset.done = kind; };
  const start = Date.now();
  const errors = [];
  put('รอคอมหน้าร้านรับงาน…', 'info');
  for (const id of ids) {
    for (;;) {
      let j = null;
      try { j = await call('job', { id }); } catch (e) { if (e.status === 401) { line.remove(); return; } }
      if (j && j.status === 'done') break;
      if (j && j.status === 'failed') { errors.push(j.error || 'ไม่ทราบสาเหตุ'); break; }
      const waited = Date.now() - start;
      // the server cancels a job the hub has not fetched in 10 minutes, so past 12 the result is lost
      if (waited > 12 * 60_000) { finish('ไม่ทราบผล ตรวจที่เครื่องพิมพ์ก่อนสั่งใหม่', 'err'); return; }
      if (j && j.status === 'sent') put('คอมรับงานแล้ว กำลังพิมพ์…', 'info');
      else if (waited > 60_000) put('คอมหน้าร้านยังไม่รับงาน ตรวจว่าเปิดหน้า "เครื่องพิมพ์ฉลาก" ไว้และต่ออินเทอร์เน็ตอยู่ ถ้าครบ 10 นาทีงานจะถูกยกเลิกเอง', 'err');
      await new Promise((r) => setTimeout(r, waited < 60_000 ? 2000 : 15_000));
    }
  }
  if (!errors.length) finish('ส่งเข้าเครื่องพิมพ์แล้ว', 'ok');
  else finish(`ไม่ได้พิมพ์ ${errors.length} จาก ${ids.length} รายการ: ${[...new Set(errors)].join(' / ')}`, 'err');
}

function wire() {
  if (wired) return;
  wired = true;
  $('ciUnit').addEventListener('change', syncCode);
  $('checkinForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const r = await call('checkin', { unit: $('ciUnit').value, code: $('ciCode').value });
      sess = { ...sess, session: r.session, staff: r.staff, expiresAt: r.expiresAt };
      localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
      $('ciCode').value = '';
      show($('ciMsg'), '');
      await loadPrinters();
    } catch (e) {
      show($('ciMsg'), e.message, 'err');
    }
  });
  $('btnBranch').addEventListener('click', async () => {
    try { showCheckin((await call('printers')).units); } catch (e) { show($('msg'), e.message, 'err'); }
  });
  $('form').addEventListener('input', (ev) => {
    if (ev.target && (ev.target.id === 'itemSearch' || ev.target.id === 'photoInput')) return;
    preview();
    if (ev.target && ev.target.id === 'pharmacist') refreshRowPreviews();
  });
  $('itemSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = $('itemSearch').value.trim();
    if (q.length < 2) {
      searchSeq++;
      hideSearch();
      return;
    }
    searchTimer = setTimeout(() => runSearch(q), 300);
  });
  $('itemSearch').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      clearTimeout(searchTimer);
      const q = $('itemSearch').value.trim();
      if (q) runSearch(q);
    } else if (ev.key === 'Escape') {
      hideSearch();
    }
  });
  if ('BarcodeDetector' in window && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    $('btnScan').classList.remove('hidden');
    $('btnScan').addEventListener('click', startScan);
    $('btnScanStop').addEventListener('click', stopScan);
    window.addEventListener('pagehide', stopScan);
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopScan(); });
  }
  $('btnPhoto').addEventListener('click', () => {
    $('photoInput').value = '';
    $('photoInput').click();
  });
  $('photoInput').addEventListener('change', () => {
    const file = $('photoInput').files && $('photoInput').files[0];
    if (file) handlePhotoFile(file);
  });
  $('btnPrintAll').addEventListener('click', printPhotoBatch);
  $('btnPhotoReport').addEventListener('click', loadPhotoReport);
  $('btnLogout').addEventListener('click', () => {
    localStorage.removeItem(SESSION_KEY);
    location.replace(location.pathname); // reload also clears the patient form
  });
  $('btnConfirmAll').addEventListener('click', () => {
    const missing = confirmAll(photoRows);
    renderPhotoRows();
    show($('photoMsg'), missing > 0 ? `ยังมี ${missing} แถวที่ไม่พบรายการยา ให้ค้นหาหรือลบก่อน` : '', 'err');
  });
  $('btnPhotoClose').addEventListener('click', () => {
    photoRows = [];
    renderPhotoRows();
    show($('photoMsg'), '');
  });
  $('printer').addEventListener('change', () => { localStorage.setItem(LAST_PRINTER_KEY, $('printer').value); preview(); refreshRowPreviews(); });
  $('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (sending || tooLong) return; // Enter in a field submits too
    sending = true;
    syncPrintButton();
    show($('jobMsg'), 'กำลังส่งงาน…', 'info');
    try {
      const label = readLabel();
      const r = await call('print', { printerId: $('printer').value, label, copies: Number($('copies').value) || 1 });
      localStorage.setItem(LAST_PRINTER_KEY, $('printer').value);
      show($('jobMsg'), '');
      trackJobs($('printJobs'), [r.id], label.drug);
    } catch (e) {
      show($('jobMsg'), e.message, 'err');
    } finally {
      sending = false;
      syncPrintButton();
    }
  });
  $('btnClear').addEventListener('click', () => {
    stopScan();
    ['patient', 'qty', 'itemSearch', 'drug', 'indication', 'take', 'perDay', 'everyHrs', 'note', 'note2', 'exp'].forEach((id) => ($(id).value = ''));
    setTakeUnit('เม็ด / TABLET');
    document.querySelectorAll('#meal input, #times input').forEach((i) => (i.checked = false));
    $('copies').value = 1;
    hideSearch();
    show($('jobMsg'), '');
    clearFinished($('printJobs'), true);
    preview();
  });

  $('pairForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      if (editId) {
        await call('printer.update', { id: editId, ...printerFields() });
        show($('pairMsg'), 'บันทึกการแก้ไขแล้ว', 'ok');
        setEdit(null);
      } else {
        const r = await call('pair.approve', { code: $('pCode').value, unit: $('pUnit').value, ...printerFields() });
        show($('pairMsg'), `จับคู่ "${r.printer.name}" ของ ${r.printer.unit} แล้ว`, 'ok');
        $('pCode').value = '';
      }
      await loadPrinters();
    } catch (e) {
      show($('pairMsg'), e.message, 'err');
    }
  });
  $('btnCancelEdit').addEventListener('click', () => setEdit(null));
  // New pairing: fill the header from MASTER_NAV as soon as a branch code is typed, unless already filled.
  $('pUnit').addEventListener('change', () => { if (!editId && !$('pHead').value.trim()) fillFromNav(); });
  $('btnNavStore').addEventListener('click', () => fillFromNav(true));
}

let editUnit = '';
/** Copies name / address / phone of the branch from MASTER_NAV (prn_stores) into the header fields. */
async function fillFromNav(manual = false) {
  const unit = (editId ? editUnit : $('pUnit').value).trim().toUpperCase();
  if (!unit) { if (manual) show($('pairMsg'), 'กรอกรหัสสาขาก่อน', 'err'); return; }
  try {
    const { store } = await call('store.get', { unit });
    if (!store) { if (manual) show($('pairMsg'), `ไม่พบสาขา ${unit} ในข้อมูล NAV`, 'err'); return; }
    $('pHead').value = store.name; $('pAddr').value = store.address; $('pPhone').value = store.phone;
    show($('pairMsg'), `เติมหัวฉลากจาก NAV (${unit}) แล้ว แก้ได้ก่อนบันทึก`, 'ok');
  } catch (e) {
    show($('pairMsg'), e.message, 'err');
  }
}

let editId = null;
/** The pair form doubles as the edit form for an existing printer. */
function setEdit(p) {
  editId = p ? p.id : null;
  editUnit = p ? p.unit : '';
  $('pairTitle').textContent = p ? `แก้ไข ${p.unit} · ${p.name}` : 'จับคู่คอมหน้าร้าน';
  $('pairOnly').classList.toggle('hidden', !!p);
  $('pCode').required = !p;
  $('pUnit').required = !p;
  $('btnPair').textContent = p ? 'บันทึกการแก้ไข' : 'จับคู่';
  $('btnCancelEdit').classList.toggle('hidden', !p);
  if (p) {
    $('pName').value = p.name; $('pHead').value = p.header_name; $('pAddr').value = p.header_addr;
    $('pPhone').value = p.header_phone; $('pW').value = p.label_w_mm; $('pH').value = p.label_h_mm;
    $('pairForm').scrollIntoView({ behavior: 'smooth' });
  }
}

function printerFields() {
  return {
    name: $('pName').value, header_name: $('pHead').value, header_addr: $('pAddr').value, header_phone: $('pPhone').value,
    label_w_mm: Number($('pW').value), label_h_mm: Number($('pH').value),
  };
}

async function loadPhotoReport() {
  const btn = $('btnPhotoReport');
  btn.disabled = true;
  show($('reportMsg'), 'กำลังโหลด…', 'info');
  try {
    const { rows } = await call('report.photos');
    const n = (v) => Number(v || 0).toLocaleString('th-TH');
    const tr = (cells, cls) => {
      const r = document.createElement('tr');
      if (cls) r.className = cls;
      cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; r.append(td); });
      return r;
    };
    const out = [];
    let month = '';
    const flush = (m) => {
      const mine = rows.filter((x) => x.month === m);
      const sum = (k) => mine.reduce((a, x) => a + x[k], 0);
      out.push(tr([m, `รวม ${mine.length} สาขา`, n(sum('photos')), n(sum('failed')),
        `${n(sum('tokens_in'))} / ${n(sum('tokens_out'))}`], 'total'));
    };
    for (const x of rows) {
      if (x.month !== month) { month = x.month; flush(month); }
      out.push(tr(['', x.unit, n(x.photos), n(x.failed), `${n(x.tokens_in)} / ${n(x.tokens_out)}`]));
    }
    $('photoReport').querySelector('tbody').replaceChildren(...out);
    $('photoReport').classList.toggle('hidden', rows.length === 0);
    show($('reportMsg'), rows.length === 0 ? 'ยังไม่มีการใช้ AI อ่านรูปใน 3 เดือนนี้' : '', 'info');
  } catch (e) {
    show($('reportMsg'), e.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

function drawPrinterList() {
  const rows = printers.map((p) => {
    const tr = document.createElement('tr');
    const info = document.createElement('td');
    const dot = document.createElement('span');
    dot.className = 'dot' + (p.online ? ' on' : '');
    info.append(dot, `${p.unit} · ${p.name}`, document.createElement('br'),
      `${p.header_name || '(ไม่มีหัวฉลาก)'} · ${p.label_w_mm}×${p.label_h_mm} มม.`);
    const act = document.createElement('td');
    const edit = document.createElement('button');
    edit.className = 'sec';
    edit.textContent = 'แก้หัวฉลาก';
    edit.onclick = () => setEdit(p);
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = 'ยกเลิก';
    del.onclick = async () => {
      if (!confirm(`ยกเลิกเครื่อง "${p.unit} · ${p.name}" ?\nคอมเครื่องนั้นจะรับงานไม่ได้อีก จนกว่าจะจับคู่ใหม่`)) return;
      try { await call('printer.revoke', { id: p.id }); await loadPrinters(); } catch (e) { alert(e.message); }
    };
    act.append(edit, ' ', del);
    tr.append(info, act);
    return tr;
  });
  $('printerList').replaceChildren(...rows);
}

boot().catch((e) => show($('msg'), e.message, 'err'));
