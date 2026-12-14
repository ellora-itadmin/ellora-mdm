import { Hono } from 'hono';
import { wrap, parseUtc } from '../db.js';
import { requireAgentToken } from '../middleware/agentAuth.js';
import { audit } from '../audit.js';
import { notifyLater } from '../notify.js';
import { evaluateCompliance, sanitizePosture } from '../compliance.js';
import {
  sha256Hex, randomToken, versionAtLeast, VERSION_RE, HARDENED_AGENT_VERSION,
  isValidPublicKey, hitRateLimit, clientIp
} from '../security.js';

const app = new Hono();

const ENROLL_ATTEMPTS_PER_HOUR = 10;     // per IP (#6)
const TOKEN_ROTATION_DAYS = 30;          // every hardened agent gets a fresh token this often
const ROW_REFRESH_SECONDS = 110;         // D1 free tier: refresh the device row about every 2 min
const EVENTS_MIN_INTERVAL_MIN = 4;       // the agent ships every 5 min; refuse faster floods (#15)
const ALERT_TYPES = ['local_reset_attempt', 'tamper', 'agent_error', 'security'];
const SEVERITIES = ['info', 'warning', 'critical'];
const RESULT_STATUSES = ['success', 'failed', 'in_progress'];

function cleanText(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : null;
}

// ---------------------------------------------------------------------------------------------
// Enrollment (#6). Two ways in:
//   - a per-device code created in the dashboard: single use, expires after 72 hours
//   - a company enrollment key ("EK-..."): many laptops, time-limited and revocable
// Every enrollment issues a brand-new token; only its hash is stored.
// ---------------------------------------------------------------------------------------------
app.post('/enroll', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const raw = typeof body.enrollment_code === 'string' ? body.enrollment_code.trim() : '';
  if (!raw || raw.length > 100) return c.json({ error: 'enrollment_code is required' }, 400);

  if (await hitRateLimit(c.env, `enroll:${clientIp(c)}`, 3600) > ENROLL_ATTEMPTS_PER_HOUR) {
    return c.json({ error: 'Too many enrollment attempts from this network. Try again in an hour.' }, 429);
  }

  const hostname = cleanText(body.hostname, 100);
  const platform = ['windows', 'macos', 'android'].includes(body.platform) ? body.platform : 'windows';
  const db = wrap(c.env.DB);
  const token = randomToken();
  const tokenHash = await sha256Hex(token);

  if (raw.startsWith('EK-')) {
    const key = await db.prepare(
      "SELECT * FROM enrollment_keys WHERE key_hash = ? AND revoked = 0 AND expires_at > datetime('now')"
    ).get(await sha256Hex(raw));
    if (!key) return c.json({ error: 'Invalid or expired enrollment code' }, 404);

    const uuid = crypto.randomUUID();
    const [ins] = await db.batch([
      db.prepare(`
        INSERT INTO devices (device_uuid, name, platform, status, compliance, api_token_hash, token_rotated_at, enrolled_at, last_checkin)
        VALUES (?, ?, ?, 'online', 'unknown', ?, datetime('now'), datetime('now'), datetime('now'))
      `).bind(uuid, hostname || 'New device', platform, tokenHash),
      db.prepare('UPDATE enrollment_keys SET uses = uses + 1 WHERE id = ?').bind(key.id)
    ]);
    const deviceId = ins.meta.last_row_id;
    await audit(c, 'device_enrolled', hostname || `device ${deviceId}`, { via: 'enrollment_key', key: key.label }, { id: null, email: `enrollment key "${key.label}"` });
    return c.json({ api_token: token, device_id: deviceId, device_uuid: uuid });
  }

  const code = raw.toUpperCase();
  const device = await db.prepare(
    "SELECT * FROM devices WHERE enrollment_code = ? AND status = 'pending' AND retired_at IS NULL"
  ).get(code);
  if (!device || !device.enrollment_expires_at || parseUtc(device.enrollment_expires_at) < Date.now()) {
    return c.json({ error: 'Invalid or expired enrollment code' }, 404);
  }

  // The WHERE on enrollment_code makes the code single-use even if two laptops race for it.
  const res = await db.prepare(`
    UPDATE devices SET api_token = NULL, api_token_hash = ?, pending_token_hash = NULL, pending_token_at = NULL,
      token_rotated_at = datetime('now'), enrollment_code = NULL, enrollment_expires_at = NULL,
      status = 'online', name = COALESCE(?, name), platform = ?, enrolled_at = datetime('now'), last_checkin = datetime('now')
    WHERE id = ? AND enrollment_code = ?
  `).run(tokenHash, hostname, platform, device.id, code);
  if (!res.changes) return c.json({ error: 'Invalid or expired enrollment code' }, 404);

  await audit(c, 'device_enrolled', hostname || device.name, { via: 'enrollment_code' }, { id: null, email: 'agent' });
  return c.json({ api_token: token, device_id: device.id, device_uuid: device.device_uuid });
});

// Cheap validity check for a cached enrollment, used by the setup wizard.
app.get('/validate', requireAgentToken, async (c) => {
  const device = c.get('device');
  return c.json({ ok: true, device_id: device.id, device_uuid: device.device_uuid, device_name: device.name });
});

// ---------------------------------------------------------------------------------------------
// Check-in: inventory and security posture in, pending commands out.
// ---------------------------------------------------------------------------------------------
app.post('/checkin', requireAgentToken, async (c) => {
  const device = c.get('device');
  const body = c.get('body') || {};
  const inv = body.inventory && typeof body.inventory === 'object' ? body.inventory : {};
  const db = wrap(c.env.DB);

  const agentVersion = typeof inv.agent_version === 'string' && VERSION_RE.test(inv.agent_version) ? inv.agent_version : null;
  const hardened = versionAtLeast(agentVersion, HARDENED_AGENT_VERSION);

  const posture = hardened ? sanitizePosture(inv.security) : null;
  const postureJson = posture ? JSON.stringify(posture) : null;
  const postureChanged = !!postureJson && postureJson !== device.security_posture;
  const publicKey = hardened && isValidPublicKey(inv.public_key) ? inv.public_key : null;
  const keyChanged = !!publicKey && publicKey !== device.public_key;

  const lastMs = parseUtc(device.last_checkin);
  const ageSec = (Date.now() - lastMs) / 1000;
  const versionChanged = !!agentVersion && agentVersion !== device.agent_version;
  const wasOffline = device.status !== 'online';
  const needsWrite = wasOffline || !lastMs || ageSec >= ROW_REFRESH_SECONDS || versionChanged || postureChanged || keyChanged;

  if (needsWrite) {
    // Location comes from Cloudflare's own city-level IP lookup of this request (#18): the
    // laptop no longer sends its IP to a third-party geolocation service.
    const cf = (c.req.raw && c.req.raw.cf) || {};
    const lat = cf.latitude != null ? Number(cf.latitude) : NaN;
    const lon = cf.longitude != null ? Number(cf.longitude) : NaN;
    const hasLoc = Number.isFinite(lat) && Number.isFinite(lon);
    const label = [cf.city, cf.region, cf.country].filter(Boolean).join(', ') || null;

    let storedPosture = null;
    try { storedPosture = posture || (device.security_posture ? JSON.parse(device.security_posture) : null); } catch (e) { storedPosture = null; }
    const policies = await db.prepare(
      'SELECT p.* FROM policies p JOIN device_policies dp ON dp.policy_id = p.id WHERE dp.device_id = ?'
    ).all(device.id);
    const { compliance, reasons } = evaluateCompliance(storedPosture, policies);

    const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
    const diskFree = num(inv.disk_free_gb, 1e6);
    const diskTotal = num(inv.disk_total_gb, 1e6);
    let health = null;
    if (hardened && inv.agent_health && typeof inv.agent_health === 'object') {
      const h = inv.agent_health;
      health = JSON.stringify({
        last_error: cleanText(h.last_error, 300),
        last_error_at: cleanText(h.last_error_at, 40),
        log_bytes: num(h.log_bytes, 1e10),
        service_mode: typeof h.service_mode === 'boolean' ? h.service_mode : null,
        started_at: cleanText(h.started_at, 40)
      });
    }

    const stmts = [db.prepare(`
      UPDATE devices SET
        status = CASE WHEN status IN ('wiped', 'retired') THEN status ELSE 'online' END,
        os_version = COALESCE(?, os_version),
        arch = COALESCE(?, arch),
        total_memory_mb = COALESCE(?, total_memory_mb),
        free_memory_mb = COALESCE(?, free_memory_mb),
        cpu_model = COALESCE(?, cpu_model),
        uptime_seconds = COALESCE(?, uptime_seconds),
        serial_number = COALESCE(?, serial_number),
        latitude = CASE WHEN ? THEN ? ELSE latitude END,
        longitude = CASE WHEN ? THEN ? ELSE longitude END,
        location_label = CASE WHEN ? THEN ? ELSE location_label END,
        location_updated_at = CASE WHEN ? THEN datetime('now') ELSE location_updated_at END,
        agent_version = COALESCE(?, agent_version),
        logged_in_user = COALESCE(?, logged_in_user),
        local_users = COALESCE(?, local_users),
        agent_elevated = COALESCE(?, agent_elevated),
        security_posture = COALESCE(?, security_posture),
        public_key = COALESCE(?, public_key),
        disk_free_gb = COALESCE(?, disk_free_gb),
        disk_total_gb = COALESCE(?, disk_total_gb),
        agent_health = COALESCE(?, agent_health),
        compliance = ?,
        compliance_reasons = ?,
        compliance_checked_at = datetime('now'),
        last_checkin = datetime('now')
      WHERE id = ?
    `).bind(
      cleanText(inv.os_version, 200),
      cleanText(inv.arch, 20),
      num(inv.total_memory_mb, 1e8),
      num(inv.free_memory_mb, 1e8),
      cleanText(inv.cpu_model, 200),
      num(inv.uptime_seconds, 1e9),
      cleanText(inv.serial_number, 100),
      hasLoc ? 1 : 0, hasLoc ? lat : null,
      hasLoc ? 1 : 0, hasLoc ? lon : null,
      hasLoc ? 1 : 0, label,
      hasLoc ? 1 : 0,
      agentVersion,
      cleanText(inv.logged_in_user, 200),
      Array.isArray(inv.local_users) && inv.local_users.length
        ? JSON.stringify(inv.local_users.filter((u) => typeof u === 'string').slice(0, 100).map((u) => u.slice(0, 100)))
        : null,
      typeof inv.is_elevated === 'boolean' ? (inv.is_elevated ? 1 : 0) : null,
      postureJson,
      publicKey,
      diskFree,
      diskTotal,
      health,
      compliance,
      JSON.stringify(reasons),
      device.id
    )];

    // The device is back: close its "offline" alert (workflow review: alerts).
    if (wasOffline) {
      stmts.push(db.prepare("UPDATE alerts SET resolved = 1 WHERE device_id = ? AND type = 'offline' AND resolved = 0").bind(device.id));
    }
    // Compliance alerts follow the result.
    if (compliance === 'non_compliant' && device.compliance !== 'non_compliant') {
      const msg = `${device.name} is not compliant: ${reasons.join('; ')}`.slice(0, 500);
      stmts.push(db.prepare(`
        INSERT INTO alerts (device_id, type, severity, message)
        SELECT ?, 'compliance', 'warning', ? WHERE NOT EXISTS (SELECT 1 FROM alerts WHERE device_id = ? AND type = 'compliance' AND resolved = 0)
      `).bind(device.id, msg, device.id));
    } else if (compliance !== 'non_compliant' && device.compliance === 'non_compliant') {
      stmts.push(db.prepare("UPDATE alerts SET resolved = 1 WHERE device_id = ? AND type = 'compliance' AND resolved = 0").bind(device.id));
    }
    // Low disk space: alert under 10 % free, clear above 15 %.
    if (diskFree != null && diskTotal) {
      const ratio = diskFree / diskTotal;
      if (ratio < 0.10) {
        stmts.push(db.prepare(`
          INSERT INTO alerts (device_id, type, severity, message)
          SELECT ?, 'low_disk', 'warning', ? WHERE NOT EXISTS (SELECT 1 FROM alerts WHERE device_id = ? AND type = 'low_disk' AND resolved = 0)
        `).bind(device.id, `${device.name} has only ${diskFree.toFixed(1)} GB free on the system drive (${Math.round(ratio * 100)} %).`, device.id));
      } else if (ratio >= 0.15) {
        stmts.push(db.prepare("UPDATE alerts SET resolved = 1 WHERE device_id = ? AND type = 'low_disk' AND resolved = 0").bind(device.id));
      }
    }
    await db.batch(stmts);
  }

  // Token rotation: hardened agents are offered a new token every 30 days. It only becomes the
  // current token once the agent actually uses it (see agentAuth), so a lost reply costs nothing.
  let rotateToken = null;
  if (hardened) {
    const rotatedMs = parseUtc(device.token_rotated_at);
    const due = !rotatedMs || Date.now() - rotatedMs > TOKEN_ROTATION_DAYS * 86400000;
    const pendingFresh = device.pending_token_hash && Date.now() - parseUtc(device.pending_token_at) < 10 * 60000;
    if (due && !pendingFresh) {
      rotateToken = randomToken();
      await db.prepare("UPDATE devices SET pending_token_hash = ?, pending_token_at = datetime('now') WHERE id = ?")
        .run(await sha256Hex(rotateToken), device.id);
    }
  }

  // Claim pending commands atomically: two overlapping check-ins can never both receive one.
  const claimed = await db.prepare(`
    UPDATE commands SET status = 'sent', sent_at = datetime('now')
    WHERE device_id = ? AND status = 'pending' AND (expires_at IS NULL OR expires_at > datetime('now'))
    RETURNING id, type, payload
  `).all(device.id);

  const commands = [];
  const broken = [];
  for (const cmd of claimed.sort((a, b) => a.id - b.id)) {
    let payload = null;
    try { payload = cmd.payload ? JSON.parse(cmd.payload) : null; } catch (e) { broken.push(cmd.id); continue; }
    commands.push({ id: cmd.id, type: cmd.type, payload });
  }
  if (broken.length) {
    await db.batch(broken.map((id) => db.prepare(
      "UPDATE commands SET status = 'failed', result = ?, completed_at = datetime('now') WHERE id = ?"
    ).bind(JSON.stringify({ error: 'Command data was unreadable' }), id)));
  }

  const out = { ok: true, commands };
  if (rotateToken) out.rotate_token = rotateToken;
  return c.json(out);
});

// ---------------------------------------------------------------------------------------------
// Command results.
// ---------------------------------------------------------------------------------------------
app.post('/command-result', requireAgentToken, async (c) => {
  const body = c.get('body') || {};
  const commandId = Number(body.command_id);
  const status = body.status;
  if (!Number.isInteger(commandId) || !RESULT_STATUSES.includes(status)) {
    return c.json({ error: 'command_id and a valid status are required' }, 400);
  }

  const device = c.get('device');
  const db = wrap(c.env.DB);
  const command = await db.prepare('SELECT * FROM commands WHERE id = ? AND device_id = ?').get(commandId, device.id);
  if (!command) return c.json({ error: 'Command not found for this device' }, 404);
  // Cancelled or expired while the laptop was busy: keep what the dashboard decided.
  if (!['sent', 'pending', 'in_progress'].includes(command.status)) return c.json({ ok: true, ignored: true });

  const result = typeof body.result === 'string' ? body.result : JSON.stringify(body.result || {});
  const stmts = [db.prepare(`
    UPDATE commands SET status = ?, result = ?, completed_at = CASE WHEN ? = 'in_progress' THEN NULL ELSE datetime('now') END
    WHERE id = ?
  `).bind(status, result.slice(0, 30000), status, commandId)];

  if (command.type === 'reset_password' && status !== 'in_progress') {
    let username = null;
    try { username = command.payload ? JSON.parse(command.payload).username : null; } catch (e) { username = null; }
    stmts.push(db.prepare('UPDATE commands SET payload = ? WHERE id = ?').bind(JSON.stringify({ username }), commandId));
  }
  if (command.type === 'wipe' && status === 'success') {
    stmts.push(db.prepare("UPDATE devices SET status = 'wiped' WHERE id = ?").bind(device.id));
    stmts.push(db.prepare("INSERT INTO alerts (device_id, type, severity, message) VALUES (?, 'wipe', 'critical', ?)")
      .bind(device.id, `${device.name}: Windows reset has started (requested by ${command.created_by || 'an administrator'}).`));
  }
  if (command.type === 'lost_mode_on' && status === 'success') stmts.push(db.prepare('UPDATE devices SET lost_mode = 1 WHERE id = ?').bind(device.id));
  if (command.type === 'lost_mode_off' && status === 'success') stmts.push(db.prepare('UPDATE devices SET lost_mode = 0 WHERE id = ?').bind(device.id));
  await db.batch(stmts);

  if (command.type === 'wipe' && status === 'success') notifyLater(c, 'Wipe started', `${device.name}: the Windows reset has started.`);
  return c.json({ ok: true });
});

// Windows event log shipping. Body: { events: [{ log_name, level, source, event_id, message, logged_at }] }
app.post('/events', requireAgentToken, async (c) => {
  const device = c.get('device');
  const body = c.get('body') || {};
  const events = Array.isArray(body.events) ? body.events.slice(0, 100) : [];
  if (!events.length) return c.json({ ok: true, received: 0 });

  const db = wrap(c.env.DB);
  const last = await db.prepare('SELECT received_at FROM device_events WHERE device_id = ? ORDER BY logged_at DESC LIMIT 1').get(device.id);
  if (last && Date.now() - parseUtc(last.received_at) < EVENTS_MIN_INTERVAL_MIN * 60000) {
    return c.json({ ok: true, received: 0, throttled: true });
  }

  const levels = ['Critical', 'Error', 'Warning', 'Information'];
  await db.batch(events.map((ev) => db.prepare(`
    INSERT INTO device_events (device_id, log_name, level, source, event_id, message, logged_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(
    device.id,
    ['System', 'Application', 'Security'].includes(ev.log_name) ? ev.log_name : 'System',
    levels.includes(ev.level) ? ev.level : 'Information',
    cleanText(ev.source, 200),
    Number.isInteger(ev.event_id) ? ev.event_id : null,
    String(ev.message || '').slice(0, 2000),
    typeof ev.logged_at === 'string' && !Number.isNaN(Date.parse(ev.logged_at)) ? ev.logged_at.slice(0, 40) : new Date().toISOString()
  )));
  return c.json({ ok: true, received: events.length });
});

// Installed software. Only the differences from what is stored are written (D1 write quota).
app.post('/software', requireAgentToken, async (c) => {
  const device = c.get('device');
  const body = c.get('body') || {};
  const incoming = new Map();
  for (const s of (Array.isArray(body.software) ? body.software.slice(0, 500) : [])) {
    if (!s || typeof s.name !== 'string' || !s.name) continue;
    const name = s.name.slice(0, 300);
    const version = typeof s.version === 'string' ? s.version.slice(0, 100) : null;
    incoming.set(`${name}\u0000${version ?? ''}`, { name, version });
  }

  const db = wrap(c.env.DB);
  const existing = await db.prepare('SELECT id, name, version FROM device_software WHERE device_id = ?').all(device.id);
  const have = new Map(existing.map((r) => [`${r.name}\u0000${r.version ?? ''}`, r.id]));

  const stmts = [];
  for (const [key, id] of have) if (!incoming.has(key)) stmts.push(db.prepare('DELETE FROM device_software WHERE id = ?').bind(id));
  const removed = stmts.length;
  for (const [key, s] of incoming) {
    if (!have.has(key)) stmts.push(db.prepare('INSERT INTO device_software (device_id, name, version) VALUES (?, ?, ?)').bind(device.id, s.name, s.version));
  }
  await db.batch(stmts);
  return c.json({ ok: true, received: incoming.size, added: stmts.length - removed, removed });
});

// App usage. Body: { days: [{ date, user, apps: [{ exe, name, seconds }] }] }
// Totals are cumulative per day, so writing at most every 30 minutes loses nothing.
app.post('/usage', requireAgentToken, async (c) => {
  const device = c.get('device');
  const body = c.get('body') || {};
  const days = Array.isArray(body.days) ? body.days.slice(0, 10) : [];
  const db = wrap(c.env.DB);

  const last = await db.prepare('SELECT MAX(updated_at) AS t FROM device_app_usage WHERE device_id = ?').get(device.id);
  if (last && last.t && (Date.now() - parseUtc(last.t)) / 60000 < 30) return c.json({ ok: true, rows: 0, throttled: true });

  const isDate = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  const dates = [...new Set(days.map((d) => d && d.date).filter(isDate))];
  const stored = new Map();
  if (dates.length) {
    const rows = await db.prepare(
      `SELECT usage_date, windows_user, exe_name, seconds FROM device_app_usage
       WHERE device_id = ? AND usage_date IN (${dates.map(() => '?').join(',')})`
    ).all(device.id, ...dates);
    for (const r of rows) stored.set(`${r.usage_date}|${r.windows_user}|${r.exe_name}`, r.seconds);
  }

  const stmts = [];
  for (const d of days) {
    if (!d || !isDate(d.date) || typeof d.user !== 'string' || !d.user) continue;
    const user = d.user.slice(0, 100);
    for (const a of (Array.isArray(d.apps) ? d.apps.slice(0, 300) : [])) {
      const secs = Math.max(0, Math.min(86400, Math.floor(Number(a && a.seconds) || 0)));
      if (!a || typeof a.exe !== 'string' || !a.exe || secs === 0) continue;
      const exe = a.exe.slice(0, 120).toLowerCase();
      const prev = stored.get(`${d.date}|${user}|${exe}`);
      if (prev !== undefined && secs <= prev) continue;
      stmts.push(db.prepare(`
        INSERT INTO device_app_usage (device_id, usage_date, windows_user, exe_name, app_name, seconds)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id, usage_date, windows_user, exe_name) DO UPDATE SET
          seconds = MAX(seconds, excluded.seconds), app_name = excluded.app_name, updated_at = datetime('now')
      `).bind(device.id, d.date, user, exe, String(a.name || a.exe).slice(0, 160), secs));
    }
  }
  await db.batch(stmts);
  return c.json({ ok: true, rows: stmts.length });
});

// Lets the agent raise an alert directly (for example a local factory reset being started).
// Only known types, bounded text, and at most 20 alerts per device per hour.
app.post('/alert', requireAgentToken, async (c) => {
  const device = c.get('device');
  const body = c.get('body') || {};
  const type = ALERT_TYPES.includes(body.type) ? body.type : null;
  const message = cleanText(body.message, 500);
  if (!type || !message) return c.json({ error: 'A known alert type and a message are required' }, 400);
  const severity = SEVERITIES.includes(body.severity) ? body.severity : 'warning';

  if (await hitRateLimit(c.env, `alert:${device.id}`, 3600) > 20) return c.json({ ok: true, throttled: true });

  await wrap(c.env.DB).prepare('INSERT INTO alerts (device_id, type, severity, message) VALUES (?, ?, ?, ?)')
    .run(device.id, type, severity, message);
  if (severity === 'critical') notifyLater(c, `Critical alert on ${device.name}`, message);
  return c.json({ ok: true });
});

// Removed (#3): this let anyone holding a device token guess the super admin password without
// limit. Wipes are now confirmed in the dashboard instead of on the laptop.
app.post('/verify-admin-password', (c) => c.json({ valid: false, error: 'This endpoint has been removed' }, 410));

export default app;
