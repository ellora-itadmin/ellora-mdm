// Small security helpers shared by the routes.

const enc = new TextEncoder();

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(String(text)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 256-bit random token, URL-safe.
export function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Human-typeable code without look-alike characters (no 0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(length = 10) {
  const a = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(a, (n) => CODE_ALPHABET[n % CODE_ALPHABET.length]).join('');
}

// "2026.12.14.1" style versions, compared numerically part by part.
export function versionAtLeast(version, minimum) {
  if (!version) return false;
  const a = String(version).split('.').map((x) => parseInt(x, 10) || 0);
  const b = String(minimum).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

export const VERSION_RE = /^\d{4}\.\d{1,2}\.\d{1,2}\.\d{1,3}$/;

// First agent build that understands the hardened protocol (token rotation, encrypted
// password resets, explicit retirement, wipe without the admin password, signed updates).
export const HARDENED_AGENT_VERSION = '2026.12.14.1';

// The only place agent updates are ever downloaded from. Not accepted from any request (#2).
export const AGENT_UPDATE_URL = 'https://ellora-mdm-web.it-admin-cf1.workers.dev/agent-update/';

// RSA-OAEP (SHA-256) encryption to a device's public key (SPKI, base64). Used so a new Windows
// password is never stored in plain text: only the laptop can decrypt it (#11).
export async function encryptForDevice(publicKeyB64, plaintext) {
  const der = Uint8Array.from(atob(publicKeyB64), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const out = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, enc.encode(plaintext));
  return btoa(String.fromCharCode(...new Uint8Array(out)));
}

export function isValidPublicKey(b64) {
  return typeof b64 === 'string' && b64.length > 200 && b64.length < 2000 && /^[A-Za-z0-9+/=]+$/.test(b64);
}

// Fixed-window counter. Returns how many hits this key has had in the current window,
// including this one. One small upsert per call.
export async function hitRateLimit(env, key, windowSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds);
  const row = await env.DB.prepare(`
    INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
      window_start = excluded.window_start
    RETURNING count
  `).bind(key, windowStart).first();
  return row ? row.count : 1;
}

export async function peekRateLimit(env, key, windowSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds);
  const row = await env.DB.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(key).first();
  return row && row.window_start === windowStart ? row.count : 0;
}

export async function clearRateLimit(env, key) {
  await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run();
}

export function clientIp(c) {
  return c.req.header('cf-connecting-ip') || 'unknown';
}
