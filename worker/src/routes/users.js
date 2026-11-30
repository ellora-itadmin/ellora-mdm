const { Hono } = require('hono');
const bcrypt = require('bcryptjs');
const { wrap } = require('../db');
const { audit } = require('../audit');
const { requireAuth } = require('../middleware/auth');
const { requireSuperAdmin, normalizePermissions, parsePermissions, CATALOG, ALL_KEYS } = require('../permissions');

// User management. Only the super admin can reach any of this.
const app = new Hono();
app.use('*', requireAuth);
app.use('*', requireSuperAdmin);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function present(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    active: !!row.active,
    permissions: row.role === 'super_admin'
      ? ALL_KEYS
      : parsePermissions(row.permissions),
    must_change_password: !!row.must_change_password,
    last_login: row.last_login,
    created_at: row.created_at
  };
}

// The modules and their sub-modules, for the access editor.
app.get('/catalog', (c) => c.json({ catalog: CATALOG }));

app.get('/', async (c) => {
  const db = wrap(c.env.DB);
  const rows = await db.prepare('SELECT * FROM users ORDER BY (role = \'super_admin\') DESC, name').all();
  return c.json({ users: rows.map(present) });
});

app.post('/', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!name) return c.json({ error: 'Name is required' }, 400);
  if (!EMAIL_RE.test(email)) return c.json({ error: 'A valid email is required' }, 400);
  if (password.length < 8) return c.json({ error: 'Temporary password must be at least 8 characters' }, 400);

  const db = wrap(c.env.DB);
  const exists = await db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
  if (exists) return c.json({ error: 'A user with this email already exists' }, 409);

  const permissions = normalizePermissions(body.permissions);
  const info = await db.prepare(`
    INSERT INTO users (email, password_hash, name, role, permissions, active, must_change_password)
    VALUES (?, ?, ?, 'user', ?, 1, 1)
  `).run(email, bcrypt.hashSync(password, 10), name, JSON.stringify(permissions));
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  await audit(c, 'user_created', email, { permissions });
  return c.json({ user: present(row) }, 201);
});

app.put('/:id', async (c) => {
  let body;
  try { body = await c.req.json(); } catch (e) { body = {}; }
  const db = wrap(c.env.DB);
  const row = await db.prepare('SELECT * FROM users WHERE id = ?').get(c.req.param('id'));
  if (!row) return c.json({ error: 'User not found' }, 404);
  if (row.role === 'super_admin') return c.json({ error: 'The super admin account cannot be modified here' }, 400);

  const name = body.name !== undefined ? String(body.name).trim() : row.name;
  if (!name) return c.json({ error: 'Name is required' }, 400);
  const permissions = body.permissions !== undefined ? normalizePermissions(body.permissions) : parsePermissions(row.permissions);
  const active = body.active !== undefined ? (body.active ? 1 : 0) : row.active;

  await db.prepare('UPDATE users SET name = ?, permissions = ?, active = ? WHERE id = ?')
    .run(name, JSON.stringify(permissions), active, row.id);

  if (body.new_password) {
    if (String(body.new_password).length < 8) return c.json({ error: 'Temporary password must be at least 8 characters' }, 400);
    await db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?')
      .run(bcrypt.hashSync(String(body.new_password), 10), row.id);
  }
  if (body.unlock) {
    await db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(row.id);
  }

  const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(row.id);
  await audit(c, 'user_updated', row.email, { permissions, active: !!active, password_reset: !!body.new_password, unlocked: !!body.unlock });
  return c.json({ user: present(updated) });
});

app.delete('/:id', async (c) => {
  const db = wrap(c.env.DB);
  const row = await db.prepare('SELECT id, role, email FROM users WHERE id = ?').get(c.req.param('id'));
  if (!row) return c.json({ error: 'User not found' }, 404);
  if (row.role === 'super_admin') return c.json({ error: 'The super admin account cannot be deleted' }, 400);
  await db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  await audit(c, 'user_deleted', row.email);
  return c.json({ ok: true });
});

module.exports = app;
