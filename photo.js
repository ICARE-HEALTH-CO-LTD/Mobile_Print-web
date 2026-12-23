// Multi-box photo batch helpers: pure state/job builders (unit-tested) + browser image/barcode helpers.
import { itemToLabel } from './item.js';

export const MAX_BATCH = 10;
const MAX_IMAGE_B64 = 1400000;
const BARCODE_RE = /^[0-9]{8,14}$/;

/** Converts server items.photo rows into editable UI row state (all start unconfirmed). */
export function photoRowsFrom(apiRows) {
  if (!Array.isArray(apiRows)) return [];
  return apiRows.map((r) => {
    const candidates = Array.isArray(r && r.candidates) ? r.candidates : [];
    return {
      source: r && r.source === 'barcode' ? 'barcode' : 'ai',
      read: String((r && r.read) || ''),
      candidates,
      item: candidates.length > 0 ? candidates[0] : null,
      copies: 1,
      exp: '',
      confirmed: false,
      removed: false,
    };
  });
}

/** The label a photo row prints: item fields, shared date/pharmacist, this box's own exp; patient and qty stay blank. */
export function rowLabel(item, base = {}, exp = '') {
  return {
    ...itemToLabel(item),
    patient: '',
    qty: '',
    date: String((base && base.date) || ''),
    pharmacist: String((base && base.pharmacist) || ''),
    exp: String(exp || ''),
  };
}

/** Confirms every active row that has a matched item. Returns how many active rows still lack an item. */
export function confirmAll(rows) {
  let missing = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.removed) continue;
    if (r.item) r.confirmed = true;
    else missing++;
  }
  return missing;
}

/**
 * Validates photo rows and builds print.batch jobs.
 * Every non-removed row must have a matched item, confirmed === true and a label that fits (tooLong is not set).
 */
export function batchJobs(rows, base = {}) {
  const active = Array.isArray(rows) ? rows.filter((r) => r && !r.removed) : [];
  if (active.length === 0) return { error: 'ไม่มีรายการให้พิมพ์' };
  if (active.length > MAX_BATCH) return { error: 'พิมพ์ได้ครั้งละไม่เกิน 10 ใบ' };

  const jobs = [];
  for (const row of active) {
    if (!row.confirmed || !row.item) {
      return { error: 'ยืนยันให้ครบทุกแถวก่อนพิมพ์' };
    }
    const copies = Number(row.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 20) {
      return { error: 'จำนวนดวงต้องอยู่ระหว่าง 1 ถึง 20' };
    }
    if (row.tooLong) return { error: 'มีฉลากที่ข้อความยาวเกิน กด "แก้ไข" แถวนั้นเพื่อลดข้อความ' };
    const label = rowLabel(row.item, base, row.exp);
    if (!label.drug) {
      return { error: 'ยืนยันให้ครบทุกแถวก่อนพิมพ์' };
    }
    jobs.push({ label, copies });
  }
  return { jobs };
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('อ่านไฟล์รูปไม่สำเร็จ'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('อ่านไฟล์รูปไม่สำเร็จ'));
      img.onload = () => resolve(img);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

/** Resizes an image File to a JPEG canvas with longest side <= maxSide and returns base64 + canvas. */
export async function resizeToJpeg(file, maxSide = 1600, quality = 0.8) {
  let src = null;
  let width = 0;
  let height = 0;
  let closeable = false;

  if (typeof createImageBitmap === 'function') {
    try {
      src = await createImageBitmap(file);
      width = src.width;
      height = src.height;
      closeable = typeof src.close === 'function';
    } catch {
      src = null;
    }
  }
  if (!src) {
    // Fallback uses data: URL (allowed by CSP img-src 'self' data:).
    src = await loadImageFromFile(file);
    width = src.naturalWidth || src.width;
    height = src.naturalHeight || src.height;
  }
  if (!width || !height) {
    if (closeable) src.close();
    throw new Error('อ่านไฟล์รูปไม่สำเร็จ');
  }

  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (closeable) src.close();
    throw new Error('ไม่สามารถเตรียมรูปได้');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, 0, 0, w, h);
  if (closeable) src.close();

  const encode = (q) => {
    const dataUrl = canvas.toDataURL('image/jpeg', q);
    const comma = dataUrl.indexOf(',');
    return comma >= 0 ? dataUrl.slice(comma + 1) : '';
  };
  let b64 = encode(quality);
  if (b64.length > MAX_IMAGE_B64 && quality > 0.6) {
    b64 = encode(0.6);
  }
  if (!b64) throw new Error('ไม่สามารถเตรียมรูปได้');
  return { b64, canvas };
}

/** Reads barcodes visible in a canvas via BarcodeDetector, returning [] when unsupported. */
export async function deviceBarcodes(canvas) {
  if (typeof window === 'undefined' || !('BarcodeDetector' in window) || !canvas) return [];
  let detector;
  try {
    detector = new window.BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'],
    });
  } catch {
    try {
      detector = new window.BarcodeDetector();
    } catch {
      return [];
    }
  }
  try {
    const found = await detector.detect(canvas);
    const out = [];
    const seen = new Set();
    for (const f of found || []) {
      const v = f && f.rawValue ? String(f.rawValue).trim() : '';
      if (BARCODE_RE.test(v) && !seen.has(v)) {
        seen.add(v);
        out.push(v);
        if (out.length >= 20) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}
