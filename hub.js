// Branch PC hub: holds a device token, listens for a Realtime doorbell, pulls jobs from prn-api and prints them.
// Labels are drawn with textContent (label.js); nothing from the network is inserted as HTML.
import { api, show } from './api.js';
import { fitLabel, pageRule, renderLabel } from './label.js';
import { qrBucket, qrToken, sha256Hex } from './qrtoken.js';

const DEVICE_KEY = 'prn-hub-device-v1';
const FALLBACK_POLL_MS = 15 * 60 * 1000; // doorbell can be missed; keeps Edge Function calls ~100/day per PC
const $ = (id) => document.getElementById(id);

let device = localStorage.getItem(DEVICE_KEY);
let printer = null;
let ws = null;
let wsTimer = null;
let lastReply = 0;
let polling = false;
let pollAgain = false;
let pendingTimer = null;
let deviceHash = null;
let qrTimer = null;
let qrLastBucket = -1;
let reloadDue = false;

// Only problems show on the counter screen (never patient names); every job is kept in prn_jobs.
function log(text, problem = false) {
  const at = new Date().toLocaleTimeString('th-TH');
  console.info('[hub]', at, text);
  if (!problem) return;
  const line = document.createElement('div');
  line.textContent = at + '  ' + text;
  $('problems').prepend(line);
  while ($('problems').childElementCount > 20) $('problems').lastChild.remove();
  $('problems').classList.remove('hidden');
}

function screen(name) {
  ['setup', 'pending', 'active'].forEach((s) => $(s).classList.toggle('hidden', s !== name));
  if (name !== 'active') stopQr();
}

function forget(message) {
  localStorage.removeItem(DEVICE_KEY);
  device = null;
  deviceHash = null;
  printer = null;
  closeSocket();
  show($('msg'), message, 'err');
  screen('setup');
}

async function hubCall(action, body = {}) {
  try {
    return await api(action, { device, ...body });
  } catch (e) {
    // only the server's own "device" answer unpairs this PC; any other 401 (a gateway or deploy mistake) must not
    if (e.code === 'device') forget('เครื่องนี้ถูกยกเลิกการจับคู่แล้ว กรุณาจับคู่ใหม่');
    throw e;
  }
}

// ---------- pairing ----------

async function requestCode() {
  $('btnRequest').disabled = true;
  try {
    const r = await api('hub.request', { name: $('hubName').value });
    device = r.device;
    localStorage.setItem(DEVICE_KEY, device);
    show($('msg'), '');
    showPending(r.code, r.expiresAt);
  } catch (e) {
    show($('msg'), e.message, 'err');
  } finally {
    $('btnRequest').disabled = false;
  }
}

function showPending(code, expiresAt) {
  screen('pending');
  $('code').textContent = code.slice(0, 4) + ' ' + code.slice(4);
  clearInterval(pendingTimer);
  let n = 0;
  pendingTimer = setInterval(async () => {
    const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    $('left').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} นาที`;
    if (++n % 5 !== 0) return; // ask the server every 5 s
    try {
      const st = await hubCall('hub.status');
      if (st.state === 'active') { clearInterval(pendingTimer); activate(st); }
      if (st.state === 'expired') { clearInterval(pendingTimer); forget('รหัสหมดอายุ กดขอรหัสใหม่'); }
    } catch { /* offline: try again next round */ }
  }, 1000);
}

// ---------- active ----------

function setCode(code) {
  if (code) $('dayCode').textContent = code;
}

function stopQr() {
  clearInterval(qrTimer);
  qrTimer = null;
  qrLastBucket = -1;
  const box = $('ptQrBox');
  if (box) box.classList.add('hidden');
  const img = $('ptQr');
  if (img) img.removeAttribute('src');
}

async function drawQr(force = false) {
  if (!device || !printer || typeof window.qrcode !== 'function') return;
  const bucket = qrBucket(Date.now());
  if (!force && bucket === qrLastBucket) return;
  const curDevice = device;
  const curId = printer.id;
  if (!deviceHash) deviceHash = await sha256Hex(curDevice);
  const token = await qrToken(deviceHash, curId, bucket);
  if (device !== curDevice || !printer || printer.id !== curId) return;
  const url = new URL('./?pt=' + token, location.href).href;
  const q = window.qrcode(0, 'M');
  q.addData(url);
  q.make();
  $('ptQr').src = q.createDataURL(5, 2);
  $('ptQrBox').classList.remove('hidden');
  qrLastBucket = bucket;
}

// Poll right after Bangkok midnight so the screen shows the new day's code.
function scheduleMidnight() {
  const bkk = Date.now() + 7 * 3600 * 1000;
  const wait = 86400 * 1000 - (bkk % (86400 * 1000)) + 60 * 1000;
  setTimeout(() => { reloadDue = true; poll(); scheduleMidnight(); }, wait);
}

// The page stays open for weeks: reload once a night to pick up a new version, but only when the site answers,
// so a PC that is offline keeps the working page. If it fails, the next poll tries again.
async function reloadIfDue() {
  if (!reloadDue) return;
  try {
    const res = await fetch(location.href, { cache: 'reload' });
    if (res.ok) location.reload();
  } catch { /* offline: stay on this page */ }
}

function activate(st) {
  printer = st.printer;
  deviceHash = null;
  setCode(st.code);
  $('pageRule').textContent = pageRule(printer);
  $('title').textContent = `${printer.unit} · ${printer.name}`;
  $('sub').textContent = `${printer.header_name || ''} · ฉลาก ${printer.label_w_mm}×${printer.label_h_mm} มม.`;
  screen('active');
  stopQr();
  drawQr(true);
  qrTimer = setInterval(() => drawQr(), 15_000);
  show($('msg'), '');
  log('พร้อมใช้งาน');
  openSocket(st.realtime);
  poll();
}

// Minimal Phoenix client for one public Realtime broadcast channel. The message only means "go poll".
function openSocket(rt) {
  closeSocket();
  const url = rt.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(rt.key) + '&vsn=1.0.0';
  let ref = 0;
  const send = (topic, event, payload) => ws && ws.readyState === 1 && ws.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    lastReply = Date.now();
    send('realtime:' + rt.topic, 'phx_join', {
      config: { broadcast: { self: false, ack: false }, presence: { key: '' }, private: false },
      access_token: rt.key,
    });
  };
  sock.onmessage = (ev) => {
    lastReply = Date.now();
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.event === 'phx_reply' && m.topic === 'realtime:' + rt.topic) {
      const ok = m.payload && m.payload.status === 'ok';
      setConn(ok);
      if (ok) poll(); // catch anything sent while we were disconnected
    } else if (m.event === 'broadcast') {
      poll();
    } else if (m.event === 'phx_error' || m.event === 'phx_close') {
      sock.close();
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    setConn(false);
    setTimeout(() => { if (ws === sock && printer) openSocket(rt); }, 5000);
  };
  wsTimer = setInterval(() => {
    if (Date.now() - lastReply > 60_000) { sock.close(); return; }
    send('phoenix', 'heartbeat', {});
  }, 25_000);
}

function closeSocket() {
  clearInterval(wsTimer);
  const s = ws;
  ws = null;
  try { if (s) s.close(); } catch { /* already closed */ }
  setConn(false);
}

function setConn(ok) {
  $('conn').textContent = printer ? (ok ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อมต่อ…') : '';
  $('conn').dataset.state = printer ? (ok ? 'on' : 'wait') : '';
}

async function poll() {
  if (!printer) return;
  if (polling) { pollAgain = true; return; }
  polling = true;
  try {
    do {
      pollAgain = false;
      const r = await hubCall('hub.poll');
      setCode(r.code);
      for (const job of r.jobs) await printJob(job);
    } while (pollAgain);
    await reloadIfDue();
  } catch (e) {
    if (e.code !== 'device') log('ดึงงานไม่ได้: ' + e.message, true);
  } finally {
    polling = false;
  }
}

async function printPages(label, copies) {
  const area = $('printArea');
  const pages = [];
  for (let i = 0; i < copies; i++) pages.push(renderLabel(document, printer, label));
  area.replaceChildren(...pages);
  // wait for Thai fonts so the first label is not printed with a fallback font
  if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]);
  // after fonts: text size depends on the real Thai font metrics
  if (pages.map((p) => fitLabel(p)).includes(false)) {
    area.replaceChildren();
    throw new Error('ข้อความยาวเกินฉลาก ลดหมายเหตุหรือข้อบ่งใช้แล้วสั่งใหม่');
  }
  window.print(); // silent with Chrome --kiosk-printing; otherwise the print dialog opens
  area.replaceChildren();
}

async function printJob(job) {
  let ok = true;
  let error = '';
  try {
    await printPages(job.label, job.copies);
    log(`ส่งเข้าเครื่องพิมพ์แล้ว งาน #${job.id}`);
  } catch (e) {
    ok = false;
    error = String((e && e.message) || e).slice(0, 200);
    log(`พิมพ์ไม่สำเร็จ ${job.label.drug || ''} (งาน #${job.id} จาก ${job.from}): ${error}`, true);
  }
  try { await hubCall('hub.done', { id: job.id, ok, error }); } catch { /* status stays "sent" */ }
}

// ---------- start ----------

function wire() {
  $('btnRequest').onclick = requestCode;
  $('btnPoll').onclick = () => poll();
  $('btnTest').onclick = () => printPages({
    drug: 'ฉลากทดสอบ / TEST', indication: 'ถ้าเห็นใบนี้ แปลว่าคอมพิมพ์ออกเครื่องได้', take: '1', perDay: '3',
    meal: ['after'], times: ['morning', 'noon', 'evening'], note: new Date().toLocaleString('th-TH'),
    date: new Date().toLocaleDateString('th-TH'),
  }, 1);
  setInterval(poll, FALLBACK_POLL_MS);
  window.addEventListener('online', () => poll());
  scheduleMidnight();
}

async function start() {
  if (!device) { screen('setup'); return; }
  try {
    const st = await hubCall('hub.status');
    if (st.state === 'active') activate(st);
    else if (st.state === 'expired') forget('รหัสหมดอายุ กดขอรหัสใหม่');
    else forget('หน้านี้ถูกรีเฟรชระหว่างรอจับคู่ กดขอรหัสใหม่'); // the code is not stored, so it cannot be shown again
  } catch (e) {
    if (e.code !== 'device') { show($('msg'), e.message + ' · จะลองใหม่ใน 30 วินาที', 'err'); setTimeout(start, 30_000); }
  }
}

wire();
start();
