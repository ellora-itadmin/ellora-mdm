import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { sign } from 'hono/jwt';
import { wrap } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { parsePermissions, ALL_KEYS } from '../permissions.js';
import { audit } from '../audit.js';
import { hitRateLimit, peekRateLimit, clearRateLimit, clientIp } from '../security.js';

const app = new Hono();

// Access tokens are short-lived and refreshed while the dashboard is open; a session can never
// outlive MAX_SESSION_HOURS from the original sign-in.
export const ACCESS_TOKEN_MINUTES = 60;
export const MAX_SESSION_HOURS = 12;

// Throttling (#10). Failures are counted per (account, IP) and per IP, never per account alone,
// so nobody can lock the super admin out just by knowing the email address.
const FAILS_PER_ACCOUNT_IP = 5;      // then that IP waits for that account
const FAILS_PER_IP = 20;             // then that IP waits for every account
const WINDOW_SECONDS = 15 * 60;

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
// (Hash of a random string nobody knows.)
const DUMMY_HASH = '$2a$10$pZFS8DyQX6cq/eSVpJKsw.tDqBcNG34CYwJ/LsExLMvT1TTCFbfAO';

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: row.role === 'super_admin' ? ALL_KEYS : parsePermissions(row.permissions),
    must_change_password: !!row.must_change_password
  };
}

export async function issueToken(env, user, authTime) {
  const now = Math.floor(Date.now() / 1000);
  const auth_time = authTime || now;
  const exp = Math.min(now + ACCESS_TOKEN_MINUTES * 60, auth_time + MAX_SESSION_HOURS * 3600);
  return sign({ sub: user.id, tv: user.token_version ?? 0, auth_time, iat: now, exp }, env.JWT_SECRET);
}

app.post('/login', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { email, password } = body || {};
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return c.json({ error: 'Email and password are required' }, 400);
  }

  const ip = clientIp(c);
  const emailKey = email.trim().toLowerCase().slice(0, 200);
  const ipKey = `login-ip:${ip}`;
  const pairKey = `login-fail:${emailKey}:${ip}`;
  if (await peekRateLimit(c.env, ipKey, WINDOW_SECONDS) >= FAILS_PER_IP
    || await peekRateLimit(c.env, pairKey, WINDOW_SECONDS) >= FAILS_PER_ACCOUNT_IP) {
    return c.json({ error: 'Too many failed attempts from this network. Try again in 15 minutes.' }, 429);
  }

  const db = wrap(c.env.DB);
  const user = await db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(emailKey);
  const ok = bcrypt.compareSync(password, user ? user.password_hash : DUMMY_HASH) && !!user;

  if (!ok) {
    await hitRateLimit(c.env, ipKey, WINDOW_SECONDS);
    const fails = await hitRateLimit(c.env, pairKey, WINDOW_SECONDS);
    if (user && fails === FAILS_PER_ACCOUNT_IP) {
      await audit(c, 'login_throttled', user.email, { failed_attempts: fails }, { id: user.id, email: user.email });
    }
    return c.json({ error: 'Invalid credentials' }, 401);
  }

  if (!user.active) return c.json({ error: 'This account has been disabled. Contact the administrator.' }, 403);

  await clearRateLimit(c.env, pairKey);
  await db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login = datetime('now') WHERE id = ?").run(user.id);
  await audit(c, 'login', user.email, null, { id: user.id, email: user.email });

  const token = await issueToken(c.env, user);
  return c.json({ token, user: publicUser(user), expires_in: ACCESS_TOKEN_MINUTES * 60 });
});

// Fresh copy of the signed-in user (role and module access), so the UI follows admin changes.
app.get('/me', requireAuth, (c) => {
  const u = c.get('user');
  return c.json({ user: { id: u.id, email: u.email, name: u.name, role: u.role, permissions: u.permissions, must_change_password: u.must_change_password } });
});

// Swaps a still-valid token for a fresh one, up to MAX_SESSION_HOURS after sign-in.
app.post('/refresh', requireAuth, async (c) => {
  const u = c.get('user');
  const now = Math.floor(Date.now() / 1000);
  if (now - u.auth_time >= MAX_SESSION_HOURS * 3600) return c.json({ error: 'Session ended, please sign in again' }, 401);
  const token = await issueToken(c.env, u, u.auth_time);
  return c.json({ token, expires_in: ACCESS_TOKEN_MINUTES * 60 });
});

// Signing out revokes every session of this user (all browsers), not just this tab.
app.post('/logout', requireAuth, async (c) => {
  const u = c.get('user');
  await wrap(c.env.DB).prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(u.id);
  await audit(c, 'logout', u.email);
  return c.json({ ok: true });
});

app.post('/change-password', requireAuth, async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { current_password, new_password } = body || {};
  if (!current_password || !new_password) return c.json({ error: 'Current and new password are required' }, 400);
  if (String(new_password).length < 10) return c.json({ error: 'New password must be at least 10 characters' }, 400);
  if (new_password === current_password) return c.json({ error: 'New password must be different from the current one' }, 400);

  const db = wrap(c.env.DB);
  const u = c.get('user');
  const row = await db.prepare('SELECT password_hash, token_version FROM users WHERE id = ?').get(u.id);
  if (!row || !bcrypt.compareSync(String(current_password), row.password_hash)) {
    return c.json({ error: 'Current password is incorrect' }, 403);
  }
  // A new password ends every other session; this one gets a fresh token.
  const tv = (row.token_version ?? 0) + 1;
  await db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = ? WHERE id = ?')
    .run(bcrypt.hashSync(String(new_password), 10), tv, u.id);
  await audit(c, 'password_changed', u.email);
  const token = await issueToken(c.env, { id: u.id, token_version: tv });
  return c.json({ ok: true, token });
});

export default app;
