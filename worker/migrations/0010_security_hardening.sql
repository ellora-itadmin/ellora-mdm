-- Security audit (Dec 2026) fixes. Additive only: every existing row keeps working.

-- #1 / #6: device tokens are stored only as a SHA-256 hash. The plaintext column is emptied
-- row by row as each device is migrated (on its next check-in, or by the hourly cron).
ALTER TABLE devices ADD COLUMN api_token_hash TEXT;
-- Token rotation: a new token is offered on check-in and becomes current once the agent uses it.
ALTER TABLE devices ADD COLUMN pending_token_hash TEXT;
ALTER TABLE devices ADD COLUMN pending_token_at TEXT;
ALTER TABLE devices ADD COLUMN token_rotated_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_token_hash ON devices(api_token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_pending_token_hash ON devices(pending_token_hash);

-- #6: enrollment codes are single-use and expire.
ALTER TABLE devices ADD COLUMN enrollment_expires_at TEXT;
UPDATE devices SET enrollment_code = NULL WHERE status <> 'pending';
UPDATE devices SET enrollment_expires_at = datetime('now', '+72 hours') WHERE status = 'pending' AND enrollment_code IS NOT NULL;

-- #11: per-device public key, so a new Windows password is encrypted to the laptop.
ALTER TABLE devices ADD COLUMN public_key TEXT;

-- #13: security posture reported by the agent, and the compliance result computed from it.
ALTER TABLE devices ADD COLUMN security_posture TEXT;
ALTER TABLE devices ADD COLUMN compliance_reasons TEXT;
ALTER TABLE devices ADD COLUMN compliance_checked_at TEXT;
ALTER TABLE devices ADD COLUMN disk_free_gb REAL;
ALTER TABLE devices ADD COLUMN disk_total_gb REAL;
ALTER TABLE devices ADD COLUMN agent_health TEXT;

-- Lost mode, retirement and asset record.
ALTER TABLE devices ADD COLUMN lost_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN retired_at TEXT;
ALTER TABLE devices ADD COLUMN asset_tag TEXT;
ALTER TABLE devices ADD COLUMN purchase_date TEXT;
ALTER TABLE devices ADD COLUMN warranty_end TEXT;
ALTER TABLE devices ADD COLUMN notes TEXT;

CREATE TABLE IF NOT EXISTS device_owner_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  owner TEXT,
  changed_by TEXT,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_owner_history_device ON device_owner_history(device_id, changed_at);

-- #12: tokens of retired or deleted devices, so the agent can be told to remove itself
-- explicitly instead of treating any 401 as "deleted".
CREATE TABLE IF NOT EXISTS retired_tokens (
  token_hash TEXT PRIMARY KEY,
  retired_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Company enrollment keys (one key, many laptops; time-limited and revocable). Stored hashed.
CREATE TABLE IF NOT EXISTS enrollment_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  key_hint TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  uses INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Commands expire, can be cancelled, and record when they were picked up.
ALTER TABLE commands ADD COLUMN expires_at TEXT;
ALTER TABLE commands ADD COLUMN sent_at TEXT;
UPDATE commands SET status = 'expired', completed_at = datetime('now'),
  result = COALESCE(result, '{"note":"Expired: never completed by the device"}')
  WHERE status IN ('pending', 'sent') AND created_at < datetime('now', '-1 day');
UPDATE commands SET payload = NULL WHERE type = 'reset_password' AND status <> 'pending';

-- #14: bumping this revokes every session of the user.
ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;

-- #3 / #6 / #10: fixed-window counters for sign-in and enrollment throttling.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alerts_device_type ON alerts(device_id, type, resolved);
CREATE INDEX IF NOT EXISTS idx_device_policies_policy ON device_policies(policy_id);
