// Every call to prn-api goes through here.
export const API_URL = 'https://zuyqwkjvjuwykrdhzhwq.supabase.co/functions/v1/prn-api';

/** POST {action, ...} and return the JSON body; throws Error(thai message) with .status on failure. */
export async function api(action, body = {}, opts = {}) {
  const path = opts && typeof opts.path === 'string' ? opts.path : '';
  let res;
  try {
    res = await fetch(API_URL + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    const e = new Error('เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาลองใหม่');
    e.status = 0;
    throw e;
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const e = new Error(data.error || 'ระบบขัดข้อง กรุณาลองใหม่อีกครั้ง');
    e.status = res.status;
    e.code = data.code || '';
    throw e;
  }
  return data;
}

export function show(el, text, kind = 'info') {
  el.textContent = text;
  el.className = 'msg ' + kind;
  el.classList.toggle('hidden', !text);
}
