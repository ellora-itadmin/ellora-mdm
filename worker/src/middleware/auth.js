const { verify } = require('hono/jwt');
const { wrap } = require('../db');
const { parsePermissions } = require('../permissions');

// While a user must choose a new password, only these calls are allowed.
const ALLOWED_WHEN_PASSWORD_CHANGE_REQUIRED = ['/api/auth/me', '/api/auth/change-password'];

// Hono-style middleware: requireAuth(c, next)
// The token only proves who the user is. Role, access and "active" are re-read from the
// database on every request, so disabling a user or changing their access takes effect at once.
async function requireAuth(c, next) {
  const header = c.req.header('authorization') || c.req.header('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return c.json({ error: 'Missing token' }, 401);
  let payload;
  try {
    payload = await verify(token, c.env.JWT_SECRET, 'HS256');
  } catch (e) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }

  const db = wrap(c.env.DB);
  const row = await db.prepare(
    'SELECT id, email, name, role, permissions, active, must_change_password FROM users WHERE id = ?'
  ).get(payload.sub);
  if (!row || !row.active) return c.json({ error: 'Invalid or expired token' }, 401);

  c.set('user', {
    id: row.id,
    sub: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: parsePermissions(row.permissions),
    must_change_password: !!row.must_change_password
  });

  if (row.must_change_password && !ALLOWED_WHEN_PASSWORD_CHANGE_REQUIRED.includes(c.req.path)) {
    return c.json({ error: 'You must change your password before continuing', code: 'password_change_required' }, 403);
  }
  await next();
}

module.exports = { requireAuth };
