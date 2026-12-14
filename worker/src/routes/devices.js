import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { wrap } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { need, hasPermission, requireSuperAdmin } from '../permissions.js';
import { audit } from '../audit.js';
import { notifyLater } from '../notify.js';
import {
  sha256Hex, randomCode, versionAtLeast, VERSION_RE, HARDENED_AGENT_VERSION, AGENT_UPDATE_URL, encryptForDevice
} from '../security.js';

const app = new Hono();
app.use('*', requireAuth);

const ENROLLMENT_CODE_HOURS = 72;

// Columns the dashboard may see (#1). Never api_token, api_token_hash, pending_token_hash or
// public_key. enrollment_code is added separately, only for pending devices and only for users
// allowed to add devices.
const DEVICE_COLUMNS = `
  id, device_uuid, name, platform, status, compliance, compliance_reasons, compliance_checked_at,
  security_posture, serial_number, os_version, arch, total_memory_mb, free_memory_mb, cpu_model,
  uptime_seconds, last_checkin, owner, enrolled_at, created_at, latitude, longitude, location_label,
  location_updated_at, location_accuracy, agent_version, logged_in_user, local_users, agent_elevated,
  disk_free_gb, disk_total_gb, agent_health, lost_mode, retired_at, asset_tag, purchase_date,
  warranty_end, notes, enrollment_expires_at,
  (api_token_hash IS NOT NULL OR api_token IS NOT NULL) AS enrolled,
  (public_key IS NOT NULL) AS encrypted_commands
`;

const COMMAND_COLUMNS = 'id, device_id, type, payload, status, result, created_by, created_at, completed_at, expires_at, sent_at';

// What each command needs, and how long it may wait for an offline laptop before it expires.
const COMMANDS = {
  lock: { permission: 'devices.lock', hours: 24 },
  restart: { permission: 'devices.restart', hours: 24 },
  get_log: { permission: 'devices.fetch_log', hours: 24 },
  reset_password: { permission: 'devices.reset_password', hours: 1 },
  wipe: { permission: 'devices.wipe', hours: 24, hardenedOnly: true },
  lost_mode_on: { permission: 'devices.lock', hours: 168, hardenedOnly: true },
  lost_mode_off: { permission: 'devices.lock', hours: 168, hardenedOnly: true }
};

function present(c, d) {
  if (!d) return d;
  const out = { ...d, enrolled: !!d.enrolled, encrypted_commands: !!d.encrypted_commands, lost_mode: !!d.lost_mode };
  for (const k of ['compliance_reasons', 'security_posture', 'agent_health']) {
    try { out[k] = d[k] ? JSON.parse(d[k]) : null; } catch (e) { out[k] = null; }
  }
  return out;
}

// Payloads can hold a new Windows password (or its ciphertext): never send them to the browser.
function redact(cmd) {
  if (!cmd || !cmd.payload) return cmd;
  try {
    const p = JSON.parse(cmd.payload);
    if (cmd.type === 'reset_password') return { ...cmd, payload: JSON.stringify({ username: p.username }) };
    delete p.new_password; delete p.encrypted_password;
    return { ...cmd, payload: JSON.stringify(p) };
  } catch (e) { return { ...cmd, payload: null }; }
}

async function findDevice(db, id) {
  return db.prepare(`SELECT ${DEVICE_COLUMNS}, enrollment_code FROM devices WHERE id = ?`).get(id);
}

function withCode(c, device) {
  const d = present(c, device);
  if (!(device.status === 'pending' && hasPermission(c.get('user'), 'devices.add'))) delete d.enrollment_code;
  return d;
}

async function checkAdminPassword(db, user, password) {
  const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  return !!row && bcrypt.compareSync(String(password || ''), row.password_hash);
}

// list with filters (status is kept current by the cron sweep, not by reads: #15)
app.get('/', need('devices.view'), async (c) => {
  const { platform, status, compliance, q } = c.req.query();
  let sql = `SELECT ${DEVICE_COLUMNS}, enrollment_code FROM devices WHERE 1=1`;
  const params = [];
  if (platform) { sql += ' AND platform = ?'; params.push(platform); }
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (compliance) { sql += ' AND compliance = ?'; params.push(compliance); }
  if (q) {
    sql += ' AND (name LIKE ? OR serial_number LIKE ? OR owner LIKE ? OR asset_tag LIKE ? OR logged_in_user LIKE ?)';
    const like = `%${String(q).slice(0, 100)}%`;
    params.push(like, like, like, like, like);
  }
  sql += ' ORDER BY created_at DESC';
  const rows = await wrap(c.env.DB).prepare(sql).all(...params);
  return c.json({ devices: rows.map((d) => withCode(c, d)) });
});

app.get('/stats/overview', need('dashboard.view'), async (c) => {
  const db = wrap(c.env.DB);
  const [totals, byStatus, byPlatform, byCompliance, versions] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN last_checkin IS NOT NULL AND last_checkin < datetime('now','-2 days') AND status NOT IN ('wiped','retired') THEN 1 ELSE 0 END) AS silent,
        SUM(CASE WHEN disk_total_gb > 0 AND disk_free_gb / disk_total_gb < 0.10 THEN 1 ELSE 0 END) AS low_disk,
        (SELECT COUNT(*) FROM alerts WHERE resolved = 0) AS open_alerts
      FROM devices
    `).get(),
    db.prepare('SELECT status, COUNT(*) c FROM devices GROUP BY status').all(),
    db.prepare('SELECT platform, COUNT(*) c FROM devices GROUP BY platform').all(),
    db.prepare('SELECT compliance, COUNT(*) c FROM devices GROUP BY compliance').all(),
    db.prepare("SELECT agent_version AS version, COUNT(*) c FROM devices WHERE agent_version IS NOT NULL GROUP BY agent_version ORDER BY c DESC").all()
  ]);
  return c.json({
    total: totals.total || 0, byStatus, byPlatform, byCompliance, versions,
    openAlerts: totals.open_alerts || 0, silent: totals.silent || 0, lowDisk: totals.low_disk || 0
  });
});

// Company enrollment keys: one key enrolls many laptops (silent install), expires and can be revoked.
app.get('/enrollment-keys', need('devices.add'), async (c) => {
  const keys = await wrap(c.env.DB).prepare(
    'SELECT id, label, key_hint, expires_at, revoked, uses, created_by, created_at FROM enrollment_keys ORDER BY id DESC LIMIT 100'
  ).all();
  return c.json({ keys: keys.map((k) => ({ ...k, revoked: !!k.revoked })) });
});

app.post('/enrollment-keys', need('devices.add'), async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const label = String(body.label || '').trim().slice(0, 80);
  const days = Math.floor(Number(body.days) || 7);
  if (!label) return c.json({ error: 'A label is required (for example "Pune office rollout")' }, 400);
  if (days < 1 || days > 30) return c.json({ error: 'A key can be valid for 1 to 30 days' }, 400);
  const key = `EK-${randomCode(5)}-${randomCode(5)}-${randomCode(5)}-${randomCode(5)}`;
  const db = wrap(c.env.DB);
  const user = c.get('user');
  const info = await db.prepare(`
    INSERT INTO enrollment_keys (label, key_hash, key_hint, expires_at, created_by)
    VALUES (?, ?, ?, datetime('now', ?), ?)
  `).run(label, await sha256Hex(key), key.slice(-5), `+${days} days`, user.email);
  await audit(c, 'enrollment_key_created', label, { days });
  // The key itself is shown once and never stored.
  return c.json({ id: info.lastInsertRowid, key, label, days }, 201);
});

app.post('/enrollment-keys/:keyId/revoke', need('devices.add'), async (c) => {
  const db = wrap(c.env.DB);
  const res = await db.prepare('UPDATE enrollment_keys SET revoked = 1 WHERE id = ?').run(c.req.param('keyId'));
  if (!res.changes) return c.json({ error: 'Key not found' }, 404);
  await audit(c, 'enrollment_key_revoked', `key ${c.req.param('keyId')}`);
  return c.json({ ok: true });
});

// Agent update rollout (#2). Super admin only. The download location is fixed on the server and
// pinned inside the agent; the request can only choose the version label and which devices.
// Body: { target_version, device_ids?: number[] }  (device_ids = a pilot ring; omitted = everyone)
app.post('/rollout-update', requireSuperAdmin, async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const target = String(body.target_version || '');
  if (!VERSION_RE.test(target)) return c.json({ error: 'target_version must look like 2026.12.14.1' }, 400);
  const pilot = Array.isArray(body.device_ids) ? body.device_ids.map(Number).filter(Number.isInteger).slice(0, 500) : null;
  if (pilot && pilot.length === 0) return c.json({ error: 'Choose at least one device' }, 400);

  const db = wrap(c.env.DB);
  const user = c.get('user');
  let sql = `
    SELECT id FROM devices
    WHERE platform = 'windows' AND retired_at IS NULL AND status NOT IN ('wiped', 'retired', 'pending')
      AND (api_token_hash IS NOT NULL OR api_token IS NOT NULL)
      AND (agent_version IS NULL OR agent_version <> ?)`;
  const params = [target];
  if (pilot) { sql += ` AND id IN (${pilot.map(() => '?').join(',')})`; params.push(...pilot); }
  const targets = await db.prepare(sql).all(...params);

  const payload = JSON.stringify({ target_version: target, download_url: AGENT_UPDATE_URL });
  const stmts = [];
  for (const d of targets) {
    // Only the newest update matters: supersede older ones so they never stack up.
    stmts.push(db.prepare(`
      UPDATE commands SET status = 'cancelled', result = ?, completed_at = datetime('now')
      WHERE device_id = ? AND type = 'update_agent' AND status IN ('pending', 'sent')
    `).bind(JSON.stringify({ note: 'Superseded by a newer update' }), d.id));
    stmts.push(db.prepare(`
      INSERT INTO commands (device_id, type, payload, status, created_by, expires_at)
      VALUES (?, 'update_agent', ?, 'pending', ?, datetime('now', '+7 days'))
    `).bind(d.id, payload, user.email));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));

  await audit(c, 'rollout_update', target, { queued: targets.length, ring: pilot ? 'pilot' : 'all', device_ids: pilot });
  return c.json({ ok: true, queued: targets.length });
});

// Pause: cancels every update that has not been picked up yet.
app.post('/rollout-update/cancel', requireSuperAdmin, async (c) => {
  const res = await wrap(c.env.DB).prepare(`
    UPDATE commands SET status = 'cancelled', result = ?, completed_at = datetime('now')
    WHERE type = 'update_agent' AND status = 'pending'
  `).run(JSON.stringify({ note: 'Rollout paused by an administrator' }));
  await audit(c, 'rollout_cancelled', null, { cancelled: res.changes });
  return c.json({ ok: true, cancelled: res.changes || 0 });
});

app.get('/rollout-update/status', requireSuperAdmin, async (c) => {
  const rows = await wrap(c.env.DB).prepare(`
    SELECT json_extract(payload, '$.target_version') AS version, status, COUNT(*) AS c
    FROM commands WHERE type = 'update_agent' AND created_at > datetime('now', '-30 days')
    GROUP BY version, status
  `).all();
  return c.json({ rollout: rows });
});

// Event log for one device, filtered by severity. ?level=critical (default) | error | all
app.get('/:id/events', need('devices.events'), async (c) => {
  const db = wrap(c.env.DB);
  const level = c.req.query('level') || 'critical';
  const levels = level === 'all' ? null : level === 'error' ? ['Critical', 'Error'] : ['Critical'];
  const where = levels ? `AND level IN (${levels.map(() => '?').join(',')})` : '';
  const events = await db.prepare(
    `SELECT * FROM device_events WHERE device_id = ? ${where} ORDER BY logged_at DESC LIMIT 200`
  ).all(c.req.param('id'), ...(levels || []));
  return c.json({ events });
});

// App usage for one device. ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive, defaults to the last 7 days).
app.get('/:id/usage', need('devices.usage'), async (c) => {
  const db = wrap(c.env.DB);
  const id = c.req.param('id');
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  let { from, to, user } = c.req.query();
  if (!isDate(to)) to = new Date().toISOString().slice(0, 10);
  if (!isDate(from)) from = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);

  const userClause = user ? ' AND windows_user = ?' : '';
  const params = user ? [id, from, to, user] : [id, from, to];
  const [apps, daily, users] = await Promise.all([
    db.prepare(`
      SELECT app_name, exe_name, SUM(seconds) AS seconds FROM device_app_usage
      WHERE device_id = ? AND usage_date BETWEEN ? AND ?${userClause}
      GROUP BY exe_name ORDER BY seconds DESC LIMIT 100
    `).all(...params),
    db.prepare(`
      SELECT usage_date AS date, SUM(seconds) AS seconds FROM device_app_usage
      WHERE device_id = ? AND usage_date BETWEEN ? AND ?${userClause}
      GROUP BY usage_date ORDER BY usage_date
    `).all(...params),
    db.prepare('SELECT DISTINCT windows_user FROM device_app_usage WHERE device_id = ? ORDER BY windows_user').all(id)
  ]);
  return c.json({ from, to, apps, daily, users: users.map((u) => u.windows_user) });
});

app.get('/:id', need('devices.view'), async (c) => {
  const db = wrap(c.env.DB);
  const device = await findDevice(db, c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);
  const user = c.get('user');
  const [software, policies, commands, events, ownerHistory] = await Promise.all([
    db.prepare('SELECT id, name, version, updated_at FROM device_software WHERE device_id = ? ORDER BY name').all(device.id),
    db.prepare('SELECT p.* FROM policies p JOIN device_policies dp ON dp.policy_id = p.id WHERE dp.device_id = ?').all(device.id),
    db.prepare(`SELECT ${COMMAND_COLUMNS} FROM commands WHERE device_id = ? ORDER BY created_at DESC LIMIT 50`).all(device.id),
    hasPermission(user, 'devices.events')
      ? db.prepare('SELECT * FROM device_events WHERE device_id = ? ORDER BY logged_at DESC LIMIT 100').all(device.id)
      : Promise.resolve([]),
    db.prepare('SELECT owner, changed_by, changed_at FROM device_owner_history WHERE device_id = ? ORDER BY id DESC LIMIT 20').all(device.id)
  ]);
  return c.json({
    device: withCode(c, device),
    software, policies, commands: commands.map(redact), events, owner_history: ownerHistory,
    capabilities: {
      hardened_agent: versionAtLeast(device.agent_version, HARDENED_AGENT_VERSION),
      minimum_hardened_version: HARDENED_AGENT_VERSION
    }
  });
});

// Creates a pending device with a single-use enrollment code that expires in 72 hours (#6).
app.post('/', need('devices.add'), async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const name = String((body || {}).name || '').trim().slice(0, 100);
  const platform = ['windows', 'macos', 'android'].includes(body.platform) ? body.platform : 'windows';
  const owner = body.owner ? String(body.owner).trim().slice(0, 100) : null;
  if (!name) return c.json({ error: 'name is required' }, 400);
  const db = wrap(c.env.DB);
  const info = await db.prepare(`
    INSERT INTO devices (device_uuid, name, platform, owner, enrollment_code, enrollment_expires_at, status, compliance)
    VALUES (?, ?, ?, ?, ?, datetime('now', ?), 'pending', 'unknown')
  `).run(crypto.randomUUID(), name, platform, owner, randomCode(10), `+${ENROLLMENT_CODE_HOURS} hours`);
  const device = await findDevice(db, info.lastInsertRowid);
  await audit(c, 'device_created', name, { platform });
  return c.json({ device: withCode(c, device) }, 201);
});

// New enrollment code for a pending device whose code expired.
app.post('/:id/enrollment-code', need('devices.add'), async (c) => {
  const db = wrap(c.env.DB);
  const device = await findDevice(db, c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);
  if (device.status !== 'pending') return c.json({ error: 'This device is already enrolled' }, 400);
  await db.prepare("UPDATE devices SET enrollment_code = ?, enrollment_expires_at = datetime('now', ?) WHERE id = ?")
    .run(randomCode(10), `+${ENROLLMENT_CODE_HOURS} hours`, device.id);
  await audit(c, 'enrollment_code_reissued', device.name);
  return c.json({ device: withCode(c, await findDevice(db, device.id)) });
});

// Edit the owner and asset record. Owner changes are kept as history.
app.put('/:id', need('devices.edit'), async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const db = wrap(c.env.DB);
  const device = await db.prepare('SELECT id, name, owner, asset_tag, purchase_date, warranty_end, notes FROM devices WHERE id = ?').get(c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);

  const text = (k, max) => (body[k] === undefined ? device[k] : (String(body[k] ?? '').trim().slice(0, max) || null));
  const date = (k) => {
    if (body[k] === undefined) return device[k];
    const v = String(body[k] ?? '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
  };
  const next = {
    owner: text('owner', 100),
    asset_tag: text('asset_tag', 60),
    purchase_date: date('purchase_date'),
    warranty_end: date('warranty_end'),
    notes: text('notes', 1000)
  };
  const stmts = [db.prepare('UPDATE devices SET owner = ?, asset_tag = ?, purchase_date = ?, warranty_end = ?, notes = ? WHERE id = ?')
    .bind(next.owner, next.asset_tag, next.purchase_date, next.warranty_end, next.notes, device.id)];
  if ((next.owner || null) !== (device.owner || null)) {
    stmts.push(db.prepare('INSERT INTO device_owner_history (device_id, owner, changed_by) VALUES (?, ?, ?)')
      .bind(device.id, next.owner, c.get('user').email));
  }
  await db.batch(stmts);
  await audit(c, 'device_edited', device.name, { owner: { from: device.owner, to: next.owner } });
  return c.json({ ok: true, ...next });
});

// Tokens of a device leaving management are remembered, so its agent is told explicitly to
// remove itself (#12) instead of every agent treating any 401 as "deleted".
async function tombstoneStatements(db, deviceId) {
  const row = await db.prepare('SELECT api_token, api_token_hash, pending_token_hash FROM devices WHERE id = ?').get(deviceId);
  const hashes = [row && row.api_token_hash, row && row.pending_token_hash].filter(Boolean);
  if (row && row.api_token) hashes.push(await sha256Hex(row.api_token));
  return hashes.map((h) => db.prepare('INSERT OR IGNORE INTO retired_tokens (token_hash) VALUES (?)').bind(h));
}

// Retire: keeps the record and history, ends management, and tells the agent to uninstall.
app.post('/:id/retire', need('devices.delete'), async (c) => {
  const db = wrap(c.env.DB);
  const device = await db.prepare('SELECT id, name, retired_at FROM devices WHERE id = ?').get(c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);
  if (device.retired_at) return c.json({ error: 'Device is already retired' }, 400);
  await db.batch([
    ...(await tombstoneStatements(db, device.id)),
    db.prepare(`UPDATE devices SET retired_at = datetime('now'), status = 'retired', api_token = NULL,
      pending_token_hash = NULL, enrollment_code = NULL WHERE id = ?`).bind(device.id),
    db.prepare(`UPDATE commands SET status = 'cancelled', payload = NULL, completed_at = datetime('now')
      WHERE device_id = ? AND status IN ('pending', 'sent')`).bind(device.id),
    db.prepare('UPDATE alerts SET resolved = 1 WHERE device_id = ? AND resolved = 0').bind(device.id)
  ]);
  await audit(c, 'device_retired', device.name);
  return c.json({ ok: true });
});

app.delete('/:id', need('devices.delete'), async (c) => {
  const db = wrap(c.env.DB);
  const device = await db.prepare('SELECT id, name FROM devices WHERE id = ?').get(c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);
  await db.batch([
    ...(await tombstoneStatements(db, device.id)),
    db.prepare('DELETE FROM devices WHERE id = ?').bind(device.id)
  ]);
  await audit(c, 'device_deleted', device.name);
  return c.json({ ok: true });
});

// Remote commands. Each type has its own permission, an expiry, and extra checks where it matters.
app.post('/:id/commands', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { type } = body || {};
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
  const spec = COMMANDS[type];
  if (!spec) return c.json({ error: 'Invalid command type' }, 400);

  const user = c.get('user');
  if (!hasPermission(user, spec.permission)) return c.json({ error: 'You do not have permission to send this command' }, 403);

  const db = wrap(c.env.DB);
  const device = await db.prepare('SELECT id, name, status, retired_at, agent_version, local_users, public_key FROM devices WHERE id = ?').get(c.req.param('id'));
  if (!device) return c.json({ error: 'Device not found' }, 404);
  if (device.retired_at || ['retired', 'wiped', 'pending'].includes(device.status)) {
    return c.json({ error: `This device is ${device.status}; it cannot receive commands` }, 400);
  }
  const hardened = versionAtLeast(device.agent_version, HARDENED_AGENT_VERSION);
  if (spec.hardenedOnly && !hardened) {
    return c.json({ error: `This needs agent version ${HARDENED_AGENT_VERSION} or newer on the laptop (it has ${device.agent_version || 'an unknown version'}). Roll out the update first.` }, 400);
  }

  let stored = null;
  let detail = { device_id: device.id };

  if (type === 'reset_password') {
    const username = String(payload.username || '').trim();
    const newPassword = String(payload.new_password || '');
    if (!username || !newPassword) return c.json({ error: 'username and new_password are required' }, 400);
    if (newPassword.length < 8 || newPassword.length > 127) return c.json({ error: 'New password must be 8 to 127 characters' }, 400);
    let known = [];
    try { known = device.local_users ? JSON.parse(device.local_users) : []; } catch (e) { known = []; }
    if (known.length && !known.some((u) => String(u).toLowerCase() === username.toLowerCase())) {
      return c.json({ error: `"${username}" is not a local account on this device` }, 400);
    }
    // A stolen dashboard session alone must not be enough to take over a laptop's login.
    if (!(await checkAdminPassword(db, user, body.admin_password))) return c.json({ error: 'Your admin password is incorrect' }, 403);
    // Only the laptop can read the new password (#11). Older agents get it for 1 hour at most.
    stored = device.public_key
      ? { username, encrypted_password: await encryptForDevice(device.public_key, newPassword) }
      : { username, new_password: newPassword };
    detail = { ...detail, username, encrypted: !!device.public_key };
  } else if (type === 'wipe') {
    // Confirmed here, by the administrator, instead of typing the master password on the laptop (#7).
    if (String(body.confirm_name || '').trim() !== device.name) {
      return c.json({ error: 'Type the device name exactly to confirm the wipe' }, 400);
    }
    if (!(await checkAdminPassword(db, user, body.admin_password))) return c.json({ error: 'Your admin password is incorrect' }, 403);
    const pending = await db.prepare("SELECT id FROM commands WHERE device_id = ? AND type = 'wipe' AND status IN ('pending', 'sent', 'in_progress')").get(device.id);
    if (pending) return c.json({ error: 'A wipe is already queued for this device' }, 409);
    stored = { authorised_by: user.email, keep_user_data: false };
  } else if (type === 'lost_mode_on') {
    stored = {
      message: String(payload.message || 'This laptop belongs to Ellora EPC Pvt. Ltd. and has been reported lost.').slice(0, 300),
      contact: String(payload.contact || '').slice(0, 100)
    };
  } else if (type === 'restart') {
    stored = { delay_seconds: 300 };
  }

  const info = await db.prepare(`
    INSERT INTO commands (device_id, type, payload, status, created_by, expires_at)
    VALUES (?, ?, ?, 'pending', ?, datetime('now', ?))
  `).run(device.id, type, stored ? JSON.stringify(stored) : null, user.email, `+${spec.hours} hours`);
  const command = await db.prepare(`SELECT ${COMMAND_COLUMNS} FROM commands WHERE id = ?`).get(info.lastInsertRowid);

  // The type and device are recorded, never a password.
  await audit(c, `command_${type}`, device.name, detail);
  if (type === 'wipe') notifyLater(c, 'Wipe requested', `${user.email} queued a factory reset for ${device.name}.`);
  return c.json({ command: redact(command) }, 201);
});

app.get('/:id/commands', need('devices.view'), async (c) => {
  const commands = await wrap(c.env.DB).prepare(
    `SELECT ${COMMAND_COLUMNS} FROM commands WHERE device_id = ? ORDER BY created_at DESC LIMIT 200`
  ).all(c.req.param('id'));
  return c.json({ commands: commands.map(redact) });
});

// Cancel a command the laptop has not picked up yet.
app.post('/:id/commands/:commandId/cancel', async (c) => {
  const db = wrap(c.env.DB);
  const cmd = await db.prepare('SELECT id, type, status FROM commands WHERE id = ? AND device_id = ?')
    .get(c.req.param('commandId'), c.req.param('id'));
  if (!cmd) return c.json({ error: 'Command not found' }, 404);
  const spec = COMMANDS[cmd.type];
  const user = c.get('user');
  const allowed = spec ? hasPermission(user, spec.permission) : user.role === 'super_admin';
  if (!allowed) return c.json({ error: 'You do not have permission to cancel this command' }, 403);
  const res = await db.prepare(`
    UPDATE commands SET status = 'cancelled', completed_at = datetime('now'),
      payload = CASE WHEN type = 'reset_password' THEN json_object('username', json_extract(payload, '$.username')) ELSE payload END,
      result = ?
    WHERE id = ? AND status = 'pending'
  `).run(JSON.stringify({ note: `Cancelled by ${user.email}` }), cmd.id);
  if (!res.changes) return c.json({ error: 'Only commands the device has not picked up yet can be cancelled' }, 409);
  await audit(c, 'command_cancelled', `command ${cmd.id}`, { type: cmd.type });
  return c.json({ ok: true });
});

// Policy assignment. The device's compliance is re-evaluated on its next check-in (about 2 min).
app.post('/:id/policies/:policyId', need('devices.policies'), async (c) => {
  const db = wrap(c.env.DB);
  const [device, policy] = await Promise.all([
    db.prepare('SELECT id, name FROM devices WHERE id = ?').get(c.req.param('id')),
    db.prepare('SELECT id, name FROM policies WHERE id = ?').get(c.req.param('policyId'))
  ]);
  if (!device) return c.json({ error: 'Device not found' }, 404);
  if (!policy) return c.json({ error: 'Policy not found' }, 404);
  const res = await db.prepare('INSERT OR IGNORE INTO device_policies (device_id, policy_id) VALUES (?, ?)').run(device.id, policy.id);
  if (res.changes) await audit(c, 'policy_assigned', device.name, { policy: policy.name });
  return c.json({ ok: true });
});

app.delete('/:id/policies/:policyId', need('devices.policies'), async (c) => {
  const db = wrap(c.env.DB);
  const res = await db.prepare('DELETE FROM device_policies WHERE device_id = ? AND policy_id = ?').run(c.req.param('id'), c.req.param('policyId'));
  if (!res.changes) return c.json({ error: 'That policy is not assigned to this device' }, 404);
  await audit(c, 'policy_unassigned', `device ${c.req.param('id')}`, { policy_id: c.req.param('policyId') });
  return c.json({ ok: true });
});

export default app;
