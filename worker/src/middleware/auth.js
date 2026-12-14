import { verify } from 'hono/jwt';
import { wrap } from '../db.js';
import { parsePermissions } from '../permissions.js';

// While a user must choose a new password, only these calls are allowed.
const ALLOWED_WHEN_PASSWORD_CHANGE_REQUIRED = ['/api/auth/me', '/api/auth/change-password', '/api/auth/logout', '/api/auth/refresh'];

// The token only proves who the user is and which "session generation" it belongs to.
// Role, access, "active" and the session generation (token_version) are re-read from the
// database on every request, so disabling a user, changing their password or signing out
// revokes every token they hold at once (#14).
export async function requireAuth(c, next) {
  const header = c.req.header('authorization') || '';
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
    'SELECT id, email, name, role, permissions, active, must_change_password, token_version FROM users WHERE id = ?'
  ).get(payload.sub);
  if (!row || !row.active || (payload.tv ?? 0) !== (row.token_version ?? 0)) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }

  c.set('user', {
    id: row.id,
    sub: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: parsePermissions(row.permissions),
    must_change_password: !!row.must_change_password,
    token_version: row.token_version ?? 0,
    auth_time: payload.auth_time || payload.iat || Math.floor(Date.now() / 1000)
  });

  if (row.must_change_password && !ALLOWED_WHEN_PASSWORD_CHANGE_REQUIRED.includes(c.req.path)) {
    return c.json({ error: 'You must change your password before continuing', code: 'password_change_required' }, 403);
  }
  await next();
}
