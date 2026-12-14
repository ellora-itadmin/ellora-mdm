// Route-level regression tests for the security audit findings. They run in the Workers runtime
// against a local D1 database (see vitest.config.mjs).
import { describe, it, expect, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import bcrypt from 'bcryptjs';
import { app } from '../src/index.js';
import { sha256Hex, AGENT_UPDATE_URL, HARDENED_AGENT_VERSION } from '../src/security.js';

let ipCounter = 0;
const freshIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

async function call(path, { method = 'GET', token, body, ip, headers = {} } = {}) {
  const h = { 'content-type': 'application/json', 'cf-connecting-ip': ip || '203.0.113.9', ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  const res = await app.request(path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  return { status: res.status, json, res };
}

let seq = 0;
async function makeUser({ role = 'user', permissions = [], password = 'Correct-Horse-1' } = {}) {
  const email = `user${++seq}-${Date.now()}@test.local`;
  await env.DB.prepare('INSERT INTO users (email, password_hash, name, role, permissions) VALUES (?, ?, ?, ?, ?)')
    .bind(email, bcrypt.hashSync(password, 4), 'Test', role, JSON.stringify(permissions)).run();
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password }, ip: freshIp() });
  expect(r.status).toBe(200);
  return { email, password, token: r.json.token };
}

async function enrolledDevice(admin, { version = HARDENED_AGENT_VERSION } = {}) {
  const created = await call('/api/devices', { method: 'POST', token: admin.token, body: { name: `PC-${++seq}` } });
  const code = created.json.device.enrollment_code;
  const enr = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: code, hostname: created.json.device.name }, ip: freshIp() });
  expect(enr.status).toBe(200);
  const agentToken = enr.json.api_token;
  const chk = await call('/api/agent/checkin', { method: 'POST', token: agentToken, body: { inventory: { agent_version: version } } });
  expect(chk.status).toBe(200);
  return { id: enr.json.device_id, name: created.json.device.name, agentToken };
}

let admin;
beforeAll(async () => {
  admin = await makeUser({ role: 'super_admin' });
});

describe('#1 device tokens never reach the dashboard', () => {
  it('device list and detail contain no token or key material', async () => {
    const d = await enrolledDevice(admin);
    const list = await call('/api/devices', { token: admin.token });
    const text = JSON.stringify(list.json);
    for (const forbidden of ['api_token', 'api_token_hash', 'pending_token_hash', 'public_key', d.agentToken]) {
      expect(text).not.toContain(forbidden);
    }
    const one = await call(`/api/devices/${d.id}`, { token: admin.token });
    expect(JSON.stringify(one.json)).not.toContain(d.agentToken);
    expect(one.json.device.enrollment_code).toBeUndefined();
  });

  it('stores only the SHA-256 of the token', async () => {
    const d = await enrolledDevice(admin);
    const row = await env.DB.prepare('SELECT api_token, api_token_hash FROM devices WHERE id = ?').bind(d.id).first();
    expect(row.api_token).toBeNull();
    expect(row.api_token_hash).toBe(await sha256Hex(d.agentToken));
  });

  it('shows enrollment codes of pending devices only to users who may add devices', async () => {
    const created = await call('/api/devices', { method: 'POST', token: admin.token, body: { name: 'Pending-PC' } });
    const viewer = await makeUser({ permissions: ['devices.view'] });
    const list = await call('/api/devices', { token: viewer.token });
    const pending = list.json.devices.find((x) => x.id === created.json.device.id);
    expect(pending.enrollment_code).toBeUndefined();
    const policyPage = await call('/api/policies', { token: admin.token });
    expect(policyPage.status).toBe(200);
  });

  it('migrates a legacy plaintext token on first use and keeps the agent working', async () => {
    const uuid = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO devices (device_uuid, name, status, api_token) VALUES (?, 'Legacy', 'online', 'legacy-token-123')").bind(uuid).run();
    const first = await call('/api/agent/checkin', { method: 'POST', token: 'legacy-token-123', body: { inventory: { agent_version: '2026.10.26.6' } } });
    expect(first.status).toBe(200);
    const row = await env.DB.prepare('SELECT api_token, api_token_hash FROM devices WHERE device_uuid = ?').bind(uuid).first();
    expect(row.api_token).toBeNull();
    expect(row.api_token_hash).toBe(await sha256Hex('legacy-token-123'));
    const second = await call('/api/agent/checkin', { method: 'POST', token: 'legacy-token-123', body: {} });
    expect(second.status).toBe(200);
  });
});

describe('#6 enrollment codes are single use and expire', () => {
  it('a code works once', async () => {
    const created = await call('/api/devices', { method: 'POST', token: admin.token, body: { name: 'Once-PC' } });
    const code = created.json.device.enrollment_code;
    expect(code).toMatch(/^[A-Z2-9]{10}$/);
    const a = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: code }, ip: freshIp() });
    expect(a.status).toBe(200);
    const b = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: code }, ip: freshIp() });
    expect(b.status).toBe(404);
  });

  it('an expired code is refused', async () => {
    const created = await call('/api/devices', { method: 'POST', token: admin.token, body: { name: 'Old-PC' } });
    await env.DB.prepare("UPDATE devices SET enrollment_expires_at = datetime('now','-1 hour') WHERE id = ?").bind(created.json.device.id).run();
    const r = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: created.json.device.enrollment_code }, ip: freshIp() });
    expect(r.status).toBe(404);
  });

  it('enrollment is rate limited per network', async () => {
    const ip = freshIp();
    let last;
    for (let i = 0; i < 11; i++) last = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: 'WRONGCODE' }, ip });
    expect(last.status).toBe(429);
  });

  it('a company enrollment key enrolls several laptops and can be revoked', async () => {
    const k = await call('/api/devices/enrollment-keys', { method: 'POST', token: admin.token, body: { label: 'Test rollout', days: 1 } });
    expect(k.status).toBe(201);
    const one = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: k.json.key, hostname: 'A' }, ip: freshIp() });
    const two = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: k.json.key, hostname: 'B' }, ip: freshIp() });
    expect(one.status).toBe(200);
    expect(two.status).toBe(200);
    expect(one.json.api_token).not.toBe(two.json.api_token);
    await call(`/api/devices/enrollment-keys/${k.json.id}/revoke`, { method: 'POST', token: admin.token });
    const three = await call('/api/agent/enroll', { method: 'POST', body: { enrollment_code: k.json.key }, ip: freshIp() });
    expect(three.status).toBe(404);
  });
});

describe('#3 the admin password can no longer be guessed through a device token', () => {
  it('verify-admin-password is gone', async () => {
    const d = await enrolledDevice(admin);
    const r = await call('/api/agent/verify-admin-password', { method: 'POST', token: d.agentToken, body: { password: admin.password } });
    expect(r.status).toBe(410);
    expect(r.json.valid).toBe(false);
  });
});

describe('#2 agent updates come only from the fixed location', () => {
  it('ignores a download_url in the request and is super admin only', async () => {
    const d = await enrolledDevice(admin, { version: '2026.10.26.6' });
    const r = await call('/api/devices/rollout-update', {
      method: 'POST', token: admin.token,
      body: { target_version: '2027.1.1.1', download_url: 'https://evil.example/x.exe', device_ids: [d.id] }
    });
    expect(r.status).toBe(200);
    expect(r.json.queued).toBe(1);
    const cmd = await env.DB.prepare("SELECT payload FROM commands WHERE device_id = ? AND type = 'update_agent'").bind(d.id).first();
    expect(JSON.parse(cmd.payload).download_url).toBe(AGENT_UPDATE_URL);

    const manager = await makeUser({ permissions: ['devices.view', 'devices.lock', 'devices.wipe'] });
    const denied = await call('/api/devices/rollout-update', { method: 'POST', token: manager.token, body: { target_version: '2027.1.1.1' } });
    expect(denied.status).toBe(403);
  });

  it('refuses commands that are not on the allow-list', async () => {
    const d = await enrolledDevice(admin);
    const r = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'run_script', payload: { script: 'calc' } } });
    expect(r.status).toBe(400);
  });
});

describe('#7 / #8 wipe is confirmed in the dashboard', () => {
  it('needs the device name, the admin password and a current agent', async () => {
    const d = await enrolledDevice(admin);
    const noName = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'wipe', admin_password: admin.password } });
    expect(noName.status).toBe(400);
    const badPw = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'wipe', confirm_name: d.name, admin_password: 'wrong' } });
    expect(badPw.status).toBe(403);
    const ok = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'wipe', confirm_name: d.name, admin_password: admin.password } });
    expect(ok.status).toBe(201);

    const old = await enrolledDevice(admin, { version: '2026.10.26.6' });
    const refused = await call(`/api/devices/${old.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'wipe', confirm_name: old.name, admin_password: admin.password } });
    expect(refused.status).toBe(400);
  });
});

describe('#11 reset passwords are never stored readable when the laptop has a key', () => {
  it('encrypts the new password to the device', async () => {
    const d = await enrolledDevice(admin);
    const pair = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['encrypt', 'decrypt']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
    const pub = btoa(String.fromCharCode(...spki));
    await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: { inventory: { agent_version: HARDENED_AGENT_VERSION, public_key: pub, local_users: ['alice'] } } });
    // Force the row refresh (it is throttled to about every 2 minutes).
    await env.DB.prepare("UPDATE devices SET last_checkin = datetime('now','-10 minutes') WHERE id = ?").bind(d.id).run();
    await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: { inventory: { agent_version: HARDENED_AGENT_VERSION, public_key: pub, local_users: ['alice'] } } });

    const r = await call(`/api/devices/${d.id}/commands`, {
      method: 'POST', token: admin.token,
      body: { type: 'reset_password', payload: { username: 'alice', new_password: 'N3w-Passw0rd!' }, admin_password: admin.password }
    });
    expect(r.status).toBe(201);
    const row = await env.DB.prepare('SELECT payload FROM commands WHERE id = ?').bind(r.json.command.id).first();
    expect(row.payload).not.toContain('N3w-Passw0rd!');
    const p = JSON.parse(row.payload);
    const plain = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, pair.privateKey, Uint8Array.from(atob(p.encrypted_password), (ch) => ch.charCodeAt(0)));
    expect(new TextDecoder().decode(plain)).toBe('N3w-Passw0rd!');
  });
});

describe('#12 retired devices are told so explicitly', () => {
  it('retired token gets device_retired, a random token gets unknown_token', async () => {
    const d = await enrolledDevice(admin);
    await call(`/api/devices/${d.id}/retire`, { method: 'POST', token: admin.token });
    const r = await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    expect(r.status).toBe(401);
    expect(r.json.code).toBe('device_retired');

    const gone = await enrolledDevice(admin);
    await call(`/api/devices/${gone.id}`, { method: 'DELETE', token: admin.token });
    const g = await call('/api/agent/checkin', { method: 'POST', token: gone.agentToken, body: {} });
    expect(g.json.code).toBe('device_retired');

    const u = await call('/api/agent/checkin', { method: 'POST', token: 'never-issued', body: {} });
    expect(u.status).toBe(401);
    expect(u.json.code).toBe('unknown_token');
  });
});

describe('#14 sessions can be revoked', () => {
  it('sign out ends the session everywhere', async () => {
    const u = await makeUser({ permissions: ['devices.view'] });
    expect((await call('/api/auth/me', { token: u.token })).status).toBe(200);
    expect((await call('/api/auth/logout', { method: 'POST', token: u.token })).status).toBe(200);
    expect((await call('/api/auth/me', { token: u.token })).status).toBe(401);
  });

  it('a password change ends other sessions and returns a working new token', async () => {
    const u = await makeUser({ permissions: ['devices.view'] });
    const r = await call('/api/auth/change-password', { method: 'POST', token: u.token, body: { current_password: u.password, new_password: 'Another-Long-Pass-2' } });
    expect(r.status).toBe(200);
    expect((await call('/api/auth/me', { token: u.token })).status).toBe(401);
    expect((await call('/api/auth/me', { token: r.json.token })).status).toBe(200);
  });
});

describe('#10 failed sign-ins cannot lock the real admin out', () => {
  it('throttles the attacking network only', async () => {
    const victim = await makeUser({ role: 'super_admin', password: 'Victim-Pass-123' });
    const attacker = freshIp();
    let last;
    for (let i = 0; i < 6; i++) last = await call('/api/auth/login', { method: 'POST', ip: attacker, body: { email: victim.email, password: 'guess' + i } });
    expect(last.status).toBe(429);
    const real = await call('/api/auth/login', { method: 'POST', ip: freshIp(), body: { email: victim.email, password: 'Victim-Pass-123' } });
    expect(real.status).toBe(200);
  });

  it('answers an unknown email exactly like a wrong password', async () => {
    const r = await call('/api/auth/login', { method: 'POST', ip: freshIp(), body: { email: 'nobody@test.local', password: 'whatever' } });
    expect(r.status).toBe(401);
    expect(r.json.error).toBe('Invalid credentials');
  });
});

describe('commands', () => {
  it('a command is delivered once, can be cancelled while pending, and expires', async () => {
    const d = await enrolledDevice(admin);
    const lock = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'lock' } });
    expect(lock.status).toBe(201);
    const a = await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    const b = await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    expect(a.json.commands.map((x) => x.id)).toContain(lock.json.command.id);
    expect(b.json.commands).toHaveLength(0);

    const restart = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'restart' } });
    const cancel = await call(`/api/devices/${d.id}/commands/${restart.json.command.id}/cancel`, { method: 'POST', token: admin.token });
    expect(cancel.status).toBe(200);
    const c2 = await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    expect(c2.json.commands).toHaveLength(0);

    const log = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'get_log' } });
    await env.DB.prepare("UPDATE commands SET expires_at = datetime('now','-1 minute') WHERE id = ?").bind(log.json.command.id).run();
    const c3 = await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    expect(c3.json.commands).toHaveLength(0);
  });

  it('only accepts known result statuses', async () => {
    const d = await enrolledDevice(admin);
    const lock = await call(`/api/devices/${d.id}/commands`, { method: 'POST', token: admin.token, body: { type: 'lock' } });
    await call('/api/agent/checkin', { method: 'POST', token: d.agentToken, body: {} });
    const bad = await call('/api/agent/command-result', { method: 'POST', token: d.agentToken, body: { command_id: lock.json.command.id, status: 'hacked' } });
    expect(bad.status).toBe(400);
    const ok = await call('/api/agent/command-result', { method: 'POST', token: d.agentToken, body: { command_id: lock.json.command.id, status: 'success', result: {} } });
    expect(ok.status).toBe(200);
  });
});

describe('users', () => {
  it('the last active super admin cannot be disabled or deleted', async () => {
    const list = await call('/api/users', { token: admin.token });
    const supers = list.json.users.filter((u) => u.role === 'super_admin' && u.active);
    // Disable all but the signed-in admin, then try the signed-in admin.
    for (const s of supers) if (s.email !== admin.email) await call(`/api/users/${s.id}`, { method: 'PUT', token: admin.token, body: { active: false } });
    const me = supers.find((s) => s.email === admin.email);
    const r = await call(`/api/users/${me.id}`, { method: 'PUT', token: admin.token, body: { active: false } });
    expect(r.status).toBe(400);
  });

  it('rejects a short password before changing anything', async () => {
    const u = await makeUser({ permissions: ['devices.view'] });
    const list = await call('/api/users', { token: admin.token });
    const row = list.json.users.find((x) => x.email === u.email);
    const r = await call(`/api/users/${row.id}`, { method: 'PUT', token: admin.token, body: { name: 'Changed', new_password: 'short' } });
    expect(r.status).toBe(400);
    const after = await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(row.id).first();
    expect(after.name).toBe('Test');
  });
});

describe('request ids', () => {
  it('keeps a well-formed id and replaces anything else', async () => {
    const good = await call('/api/health', { headers: { 'x-request-id': 'abc12345-def' } });
    expect(good.res.headers.get('x-request-id')).toBe('abc12345-def');
    const bad = await call('/api/health', { headers: { 'x-request-id': '"forged" {log:line}' } });
    expect(bad.res.headers.get('x-request-id')).not.toContain('forged');
  });
});
