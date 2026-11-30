const { Hono } = require('hono');
const bcrypt = require('bcryptjs');
const { sign } = require('hono/jwt');
const { wrap } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { parsePermissions, ALL_KEYS } = require('../permissions');
const { audit } = require('../audit');

const app = new Hono();

const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;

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

app.post('/login', async (c) => {
  let body;
  try {
    body = await c.req.json();
  } catch (e) {
    body = {};
  }
  const { email, password } = body || {};
  if (!email || !password) return c.json({ error: 'Email and password are required' }, 400);

  const db = wrap(c.env.DB);
  const user = await db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(String(email).trim());
  // Same message for unknown user / wrong password so the form never reveals which emails exist.
  if (!user) return c.json({ error: 'Invalid credentials' }, 401);

  const locked = user.locked_until && new Date(user.locked_until.replace(' ', 'T') + 'Z') > new Date();
  if (locked) return c.json({ error: `Too many failed attempts. Try again in ${LOCK_MINUTES} minutes.` }, 429);

  if (!bcrypt.compareSync(password, user.password_hash)) {
    const attempts = (user.failed_logins || 0) + 1;
    if (attempts >= MAX_FAILED_LOGINS) {
      await db.prepare(`UPDATE users SET failed_logins = 0, locked_until = datetime('now', '+${LOCK_MINUTES} minutes') WHERE id = ?`).run(user.id);
      await audit(c, 'account_locked', user.email, { after_failed_attempts: attempts }, { id: user.id, email: user.email });
    } else {
      await db.prepare('UPDATE users SET failed_logins = ? WHERE id = ?').run(attempts, user.id);
    }
    return c.json({ error: 'Invalid credentials' }, 401);
  }

  if (!user.active) return c.json({ error: 'This account has been disabled. Contact the administrator.' }, 403);

  await db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login = datetime('now') WHERE id = ?").run(user.id);

  await audit(c, 'login', user.email, null, { id: user.id, email: user.email });

  // hono/jwt expects `exp` as a unix timestamp (seconds). Replicates '12h' expiry.
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const token = await sign({ sub: user.id, email: user.email, name: user.name, exp }, c.env.JWT_SECRET);
  return c.json({ token, user: publicUser(user) });
});

// Fresh copy of the signed-in user (role and module access), so the UI follows admin changes.
app.get('/me', requireAuth, (c) => {
  const u = c.get('user');
  return c.json({ user: { id: u.id, email: u.email, name: u.name, role: u.role, permissions: u.permissions, must_change_password: u.must_change_password } });
});

app.post('/change-password', requireAuth, async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const { current_password, new_password } = body || {};
  if (!current_password || !new_password) return c.json({ error: 'Current and new password are required' }, 400);
  if (String(new_password).length < 8) return c.json({ error: 'New password must be at least 8 characters' }, 400);
  if (new_password === current_password) return c.json({ error: 'New password must be different from the current one' }, 400);

  const db = wrap(c.env.DB);
  const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').get(c.get('user').id);
  if (!row || !bcrypt.compareSync(String(current_password), row.password_hash)) {
    return c.json({ error: 'Current password is incorrect' }, 403);
  }
  await db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
    .run(bcrypt.hashSync(String(new_password), 10), c.get('user').id);
  await audit(c, 'password_changed', c.get('user').email);
  return c.json({ ok: true });
});

module.exports = app;
