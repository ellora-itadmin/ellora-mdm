import { sha256Hex } from './security.js';

// Runs from the Cron Trigger only (every minute). Dashboard reads no longer trigger it (#15).
// Each step is a single statement, whatever the fleet size.
export async function sweep(env) {
  try {
    await env.DB.batch([
      // No check-in for 5 minutes: offline. (The row is refreshed about every 2 minutes.)
      env.DB.prepare(`
        UPDATE devices SET status = 'offline'
        WHERE status = 'online' AND last_checkin IS NOT NULL AND last_checkin < datetime('now', '-5 minutes')
      `),
      // Offline for over 24 hours: one open alert per device (closed again on its next check-in).
      env.DB.prepare(`
        INSERT INTO alerts (device_id, type, severity, message)
        SELECT d.id, 'offline', 'warning', d.name || ' has been offline for more than 24 hours.'
        FROM devices d
        WHERE d.status = 'offline' AND d.retired_at IS NULL AND d.last_checkin IS NOT NULL
          AND d.last_checkin < datetime('now', '-24 hours')
          AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.device_id = d.id AND a.type = 'offline' AND a.resolved = 0)
      `),
      // Commands nobody picked up in time expire. A new Windows password never waits in the
      // database longer than its 1-hour expiry (#11).
      env.DB.prepare(`
        UPDATE commands SET status = 'expired', completed_at = datetime('now'),
          result = '{"note":"Expired: the device did not pick this up in time"}',
          payload = CASE WHEN type = 'reset_password' THEN json_object('username', json_extract(payload, '$.username')) ELSE payload END
        WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < datetime('now')
      `),
      // Picked up but never reported back within a day.
      env.DB.prepare(`
        UPDATE commands SET status = 'expired', completed_at = datetime('now'),
          result = COALESCE(result, '{"note":"No result was reported by the device"}'),
          payload = CASE WHEN type = 'reset_password' THEN json_object('username', json_extract(payload, '$.username')) ELSE payload END
        WHERE status IN ('sent', 'in_progress') AND type <> 'update_agent' AND COALESCE(sent_at, created_at) < datetime('now', '-1 day')
      `),
      // Expired enrollment codes are removed so they can never be used.
      env.DB.prepare(`
        UPDATE devices SET enrollment_code = NULL
        WHERE enrollment_code IS NOT NULL AND enrollment_expires_at IS NOT NULL AND enrollment_expires_at < datetime('now')
      `)
    ]);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'sweep failed', error: String(e && e.message) }));
  }
}

// Hourly housekeeping.
export async function hourly(env) {
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM device_app_usage WHERE usage_date < date('now','-90 days')"),
      env.DB.prepare("DELETE FROM device_events WHERE received_at < datetime('now','-30 days')"),
      env.DB.prepare("DELETE FROM audit_log WHERE created_at < datetime('now','-365 days')"),
      env.DB.prepare(`DELETE FROM rate_limits WHERE window_start < CAST(strftime('%s','now') AS INTEGER) - 86400`),
      env.DB.prepare("DELETE FROM retired_tokens WHERE retired_at < datetime('now','-180 days')"),
      env.DB.prepare("UPDATE commands SET status = 'expired', completed_at = datetime('now') WHERE type = 'update_agent' AND status IN ('sent','in_progress') AND COALESCE(sent_at, created_at) < datetime('now','-7 days')")
    ]);
    await hashLegacyTokens(env);
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'hourly maintenance failed', error: String(e && e.message) }));
  }
}

// Finishes the token migration (#1) for devices that have not checked in since it was deployed:
// the plaintext token is replaced by its hash. Agents keep using the same token.
export async function hashLegacyTokens(env) {
  const rows = (await env.DB.prepare('SELECT id, api_token FROM devices WHERE api_token IS NOT NULL LIMIT 200').all()).results || [];
  if (!rows.length) return 0;
  const stmts = [];
  for (const r of rows) {
    stmts.push(env.DB.prepare('UPDATE devices SET api_token_hash = ?, api_token = NULL WHERE id = ? AND api_token = ?')
      .bind(await sha256Hex(r.api_token), r.id, r.api_token));
  }
  await env.DB.batch(stmts);
  return rows.length;
}
