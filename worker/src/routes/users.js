import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { wrap } from '../db.js';
import { audit } from '../audit.js';
import { requireAuth } from '../middleware/auth.js';
import { requireSuperAdmin, normalizePermissions, parsePermissions, CATALOG, ALL_KEYS } from '../permissions.js';

// User management. Only super admins can reach any of this.
const app = new Hono();
app.use('*', requireAuth);
app.use('*', requireSuperAdmin);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 10;

function present(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: !!row.active,
    permissions: row.role === 'super_admin' ? ALL_KEYS : parsePermissions(row.permissions),
    must_change_password: !!row.must_change_password,
    last_login: row.last_login,
    created_at: row.created_at
  };
}

async function activeSuperAdmins(db) {
  return (await db.prepare("SELECT COUNT(*) c FROM users WHERE role = 'super_admin' AND active = 1").get()).c;
}

// The modules and their sub-modules, for the access editor.
app.get('/catalog', (c) => c.json({ catalog: CATALOG }));

app.get('/', async (c) => {
  const db = wrap(c.env.DB);
  const rows = await db.prepare("SELECT * FROM users ORDER BY (role = 'super_admin') DESC, name").all();
  return c.json({ users: rows.map(present) });
});

// role: 'user' (default) or 'super_admin' - a second super admin is the break-glass account
// recommended by the security audit (#10), so the fleet is never managed by one login only.
app.post('/', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const name = String(body.name || '').trim().slice(0, 100);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const role = body.role === 'super_admin' ? 'super_admin' : 'user';
  if (!name) return c.json({ error: 'Name is required' }, 400);
  if (!EMAIL_RE.test(email) || email.length > 200) return c.json({ error: 'A valid email is required' }, 400);
  if (password.length < MIN_PASSWORD) return c.json({ error: `Temporary password must be at least ${MIN_PASSWORD} characters` }, 400);

  const db = wrap(c.env.DB);
  const exists = await db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
  if (exists) return c.json({ error: 'A user with this email already exists' }, 409);

  const permissions = role === 'super_admin' ? [] : normalizePermissions(body.permissions);
  const info = await db.prepare(`
    INSERT INTO users (email, password_hash, name, role, permissions, active, must_change_password)
    VALUES (?, ?, ?, ?, ?, 1, 1)
  `).run(email, bcrypt.hashSync(password, 10), name, role, JSON.stringify(permissions));
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  await audit(c, 'user_created', email, { role, permissions });
  return c.json({ user: present(row) }, 201);
});

app.put('/:id', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const db = wrap(c.env.DB);
  const me = c.get('user');
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(c.req.param('id'));
  if (!row) return c.json({ error: 'User not found' }, 404);

  // Validate everything first, then write once (code review: no half-applied updates).
  const name = body.name !== undefined ? String(body.name).trim().slice(0, 100) : row.name;
  if (!name) return c.json({ error: 'Name is required' }, 400);
  const permissions = row.role === 'super_admin'
    ? []
    : body.permissions !== undefined ? normalizePermissions(body.permissions) : parsePermissions(row.permissions);
  const active = body.active !== undefined ? (body.active ? 1 : 0) : row.active;
  if (body.new_password !== undefined && body.new_password !== '' && String(body.new_password).length < MIN_PASSWORD) {
    return c.json({ error: `Temporary password must be at least ${MIN_PASSWORD} characters` }, 400);
  }
  if (row.role === 'super_admin' && !active) {
    if (row.id === me.id) return c.json({ error: 'You cannot disable your own account' }, 400);
    if (row.active && await activeSuperAdmins(db) <= 1) return c.json({ error: 'At least one active super admin is required' }, 400);
  }

  const resetPassword = !!body.new_password;
  // Disabling a user or resetting their password ends all of their sessions (#14).
  const revoke = resetPassword || (row.active && !active);
  const stmts = [
    db.prepare('UPDATE users SET name = ?, permissions = ?, active = ?, token_version = token_version + ? WHERE id = ?')
      .bind(name, JSON.stringify(permissions), active, revoke ? 1 : 0, row.id)
  ];
  if (resetPassword) {
    stmts.push(db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?')
      .bind(bcrypt.hashSync(String(body.new_password), 10), row.id));
  }
  if (body.unlock) {
    stmts.push(db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').bind(row.id));
    stmts.push(db.prepare("DELETE FROM rate_limits WHERE key LIKE ?").bind(`login-fail:${row.email.toLowerCase()}:%`));
  }
  await db.batch(stmts);

  const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  await audit(c, 'user_updated', row.email, { permissions, active: !!active, password_reset: resetPassword, unlocked: !!body.unlock });
  return c.json({ user: present(updated) });
});

app.delete('/:id', async (c) => {
  const db = wrap(c.env.DB);
  const me = c.get('user');
  const row = await db.prepare('SELECT id, role, email, active FROM users WHERE id = ?').get(c.req.param('id'));
  if (!row) return c.json({ error: 'User not found' }, 404);
  if (row.id === me.id) return c.json({ error: 'You cannot delete your own account' }, 400);
  if (row.role === 'super_admin' && row.active && await activeSuperAdmins(db) <= 1) {
    return c.json({ error: 'At least one active super admin is required' }, 400);
  }
  await db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  await audit(c, 'user_deleted', row.email);
  return c.json({ ok: true });
});

export default app;
