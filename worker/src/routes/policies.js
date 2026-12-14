import { Hono } from 'hono';
import { wrap } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { need } from '../permissions.js';
import { audit } from '../audit.js';

const app = new Hono();
app.use('*', requireAuth);

// What each policy setting means is enforced by the compliance engine (src/compliance.js):
//   require_password   - no local account may be allowed to have an empty password
//   require_encryption - BitLocker must protect the system drive
//   auto_lock_minutes  - the screen must lock after at most this many idle minutes (0 = not checked)
// Every laptop with a policy is also checked for Windows Firewall and Microsoft Defender.

function validate(body, existing) {
  const pick = (k, d) => (body[k] !== undefined ? body[k] : d);
  const name = String(pick('name', existing && existing.name) || '').trim().slice(0, 100);
  if (!name) return { error: 'name is required' };
  const platform = pick('platform', (existing && existing.platform) || 'windows');
  if (!['windows', 'macos', 'android'].includes(platform)) return { error: 'Unknown platform' };
  const lock = Number(pick('auto_lock_minutes', existing ? existing.auto_lock_minutes : 5));
  if (!Number.isInteger(lock) || lock < 0 || lock > 240) return { error: 'Auto-lock must be 0 to 240 minutes' };
  const flag = (k) => {
    const v = pick(k, existing ? existing[k] : 1);
    return v ? 1 : 0;
  };
  return { value: { name, platform, require_password: flag('require_password'), require_encryption: flag('require_encryption'), auto_lock_minutes: lock } };
}

app.get('/', need('policies.view'), async (c) => {
  const policies = await wrap(c.env.DB).prepare(`
    SELECT p.*, COUNT(dp.id) AS device_count FROM policies p
    LEFT JOIN device_policies dp ON dp.policy_id = p.id
    GROUP BY p.id ORDER BY p.created_at DESC
  `).all();
  return c.json({ policies });
});

app.get('/:id', need('policies.view'), async (c) => {
  const db = wrap(c.env.DB);
  const policy = await db.prepare('SELECT * FROM policies WHERE id = ?').get(c.req.param('id'));
  if (!policy) return c.json({ error: 'Policy not found' }, 404);
  // Only what a policy page needs: never tokens (#1).
  const devices = await db.prepare(`
    SELECT d.id, d.name, d.platform, d.status, d.compliance, d.owner, d.last_checkin, d.agent_version
    FROM devices d JOIN device_policies dp ON dp.device_id = d.id
    WHERE dp.policy_id = ? ORDER BY d.name
  `).all(policy.id);
  return c.json({ policy, devices });
});

app.post('/', need('policies.create'), async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { error, value } = validate(body || {}, null);
  if (error) return c.json({ error }, 400);
  const db = wrap(c.env.DB);
  const info = await db.prepare(`
    INSERT INTO policies (name, platform, require_password, require_encryption, auto_lock_minutes) VALUES (?, ?, ?, ?, ?)
  `).run(value.name, value.platform, value.require_password, value.require_encryption, value.auto_lock_minutes);
  const policy = await db.prepare('SELECT * FROM policies WHERE id = ?').get(info.lastInsertRowid);
  await audit(c, 'policy_created', value.name, value);
  return c.json({ policy }, 201);
});

app.put('/:id', need('policies.edit'), async (c) => {
  const db = wrap(c.env.DB);
  const existing = await db.prepare('SELECT * FROM policies WHERE id = ?').get(c.req.param('id'));
  if (!existing) return c.json({ error: 'Policy not found' }, 404);
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { error, value } = validate(body || {}, existing);
  if (error) return c.json({ error }, 400);
  await db.prepare(`
    UPDATE policies SET name = ?, platform = ?, require_password = ?, require_encryption = ?, auto_lock_minutes = ? WHERE id = ?
  `).run(value.name, value.platform, value.require_password, value.require_encryption, value.auto_lock_minutes, existing.id);
  const policy = await db.prepare('SELECT * FROM policies WHERE id = ?').get(existing.id);
  await audit(c, 'policy_updated', policy.name, value);
  return c.json({ policy });
});

app.delete('/:id', need('policies.delete'), async (c) => {
  const db = wrap(c.env.DB);
  const gone = await db.prepare('SELECT id, name FROM policies WHERE id = ?').get(c.req.param('id'));
  if (!gone) return c.json({ error: 'Policy not found' }, 404);
  await db.batch([
    db.prepare('DELETE FROM device_policies WHERE policy_id = ?').bind(gone.id),
    db.prepare('DELETE FROM policies WHERE id = ?').bind(gone.id)
  ]);
  await audit(c, 'policy_deleted', gone.name);
  return c.json({ ok: true });
});

export default app;
