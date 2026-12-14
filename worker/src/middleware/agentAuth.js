import { wrap } from '../db.js';
import { sha256Hex } from '../security.js';

// Authenticates a laptop by its device token (#1, #6, #12).
//
// Tokens are stored only as SHA-256 hashes. Lookup order:
//   1. current token hash
//   2. pending (rotated) token hash: the agent has adopted its new token, so it becomes current
//   3. legacy plaintext token (devices that have not checked in since the hashing migration):
//      migrated to a hash on the spot and the plaintext is erased
// A token that matches nothing gets 401 with a machine-readable code:
//   device_retired  - the device was retired/deleted in the dashboard: the agent removes itself
//   unknown_token   - anything else (a bad deploy, a restored database...): agents from
//                     2026.12.14.1 keep running and only give up after 24 hours of this
//
// Agent routes read the JSON body here once and share it via c.get('body').
export async function requireAgentToken(c, next) {
  const header = c.req.header('authorization') || '';
  let body = {};
  if (c.req.method !== 'GET') {
    try { body = (await c.req.json()) || {}; } catch (e) { body = {}; }
  }
  c.set('body', body);

  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : (typeof body.api_token === 'string' ? body.api_token : null);
  if (!token || token.length > 200) return c.json({ error: 'Missing device API token', code: 'unknown_token' }, 401);

  const db = wrap(c.env.DB);
  const hash = await sha256Hex(token);

  let device = await db.prepare('SELECT * FROM devices WHERE api_token_hash = ?').get(hash);

  if (!device) {
    device = await db.prepare('SELECT * FROM devices WHERE pending_token_hash = ?').get(hash);
    if (device) {
      await db.prepare(`
        UPDATE devices SET api_token_hash = ?, pending_token_hash = NULL, pending_token_at = NULL,
          token_rotated_at = datetime('now'), api_token = NULL
        WHERE id = ?
      `).run(hash, device.id);
      device = { ...device, api_token_hash: hash, pending_token_hash: null, pending_token_at: null, token_rotated_at: new Date().toISOString(), api_token: null };
    }
  }

  if (!device) {
    device = await db.prepare('SELECT * FROM devices WHERE api_token = ?').get(token);
    if (device) {
      await db.prepare('UPDATE devices SET api_token_hash = ?, api_token = NULL WHERE id = ?').run(hash, device.id);
      device = { ...device, api_token_hash: hash, api_token: null };
    }
  }

  if (!device || device.retired_at) {
    const retired = device
      ? true
      : !!(await db.prepare('SELECT 1 AS x FROM retired_tokens WHERE token_hash = ?').get(hash));
    return retired
      ? c.json({ error: 'This device has been retired from Ellora MDM', code: 'device_retired' }, 401)
      : c.json({ error: 'Invalid device token', code: 'unknown_token' }, 401);
  }

  c.set('device', device);
  c.set('tokenHash', hash);
  await next();
}
