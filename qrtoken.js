// Rotating QR token generator for the branch PC hub (browser WebCrypto only).
export const QR_BUCKET_MS = 120000;

const enc = new TextEncoder();

export function qrBucket(nowMs) {
  return Math.floor(nowMs / QR_BUCKET_MS);
}

export async function sha256Hex(text) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function qrToken(deviceHashHex, printerId, bucket) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(deviceHashHex),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`prn-qr|${printerId}|${bucket}`)));
  let bin = '';
  for (let i = 0; i < 16; i++) bin += String.fromCharCode(sig[i]);
  const mac = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${printerId}.${bucket}.${mac}`;
}
