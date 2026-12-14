-- LOCAL DEMO DATA ONLY. Never run this against the production database: there is deliberately
-- no npm script that does. Use it with:
--   npm run seed:local
--
-- The demo admin is created by `npm run create-admin -- --local` (random password, shown once),
-- not here. The demo devices have no device token, so nothing here can be used to impersonate
-- a laptop.

INSERT INTO devices (device_uuid, name, platform, status, compliance, serial_number,
  os_version, arch, total_memory_mb, free_memory_mb, cpu_model, uptime_seconds, owner,
  last_checkin, enrolled_at)
VALUES
  ('86a249cd-6f72-403e-8687-80eeb2f65e51', 'DEMO-FIN-01', 'windows', 'online', 'compliant',
   'SN-WIN-1001', 'Windows 11 Pro 23H2', 'x64', 16384, 6210, 'Intel Core i7-1265U', 53200, 'Finance Dept',
   datetime('now'), datetime('now')),
  ('8ebae021-6a02-41dd-830a-1d4935b3bbc6', 'DEMO-ENG-MAC-02', 'macos', 'online', 'compliant',
   'SN-MAC-2002', 'macOS 14.5 Sonoma', 'arm64', 16384, 4096, 'Apple M2', 187400, 'Engineering',
   datetime('now'), datetime('now')),
  ('b5121838-52e7-464c-8bb4-260dea6047f3', 'DEMO-SITE-WIN-03', 'windows', 'offline', 'non_compliant',
   'SN-WIN-1003', 'Windows 10 Pro 22H2', 'x64', 8192, 1024, 'Intel Core i5-8250U', 0, 'Site Office - Pune',
   datetime('now'), datetime('now'));

INSERT INTO device_software (device_id, name, version)
  SELECT id, 'Microsoft 365 Apps', '16.0.17726' FROM devices WHERE name = 'DEMO-FIN-01';
INSERT INTO device_software (device_id, name, version)
  SELECT id, 'Google Chrome', '128.0.6613' FROM devices WHERE name IN ('DEMO-FIN-01', 'DEMO-ENG-MAC-02');

INSERT INTO policies (name, platform, require_password, require_encryption, auto_lock_minutes) VALUES
  ('Standard Windows Security', 'windows', 1, 1, 5),
  ('macOS Baseline', 'macos', 1, 1, 10);

INSERT INTO device_policies (device_id, policy_id)
  SELECT d.id, p.id FROM devices d, policies p
  WHERE (d.name IN ('DEMO-FIN-01', 'DEMO-SITE-WIN-03') AND p.name = 'Standard Windows Security')
     OR (d.name = 'DEMO-ENG-MAC-02' AND p.name = 'macOS Baseline');

INSERT INTO alerts (device_id, type, severity, message)
  SELECT id, 'offline', 'warning', 'DEMO-SITE-WIN-03 has been offline for more than 24 hours.' FROM devices WHERE name = 'DEMO-SITE-WIN-03';
