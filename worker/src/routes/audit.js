const { Hono } = require('hono');
const { wrap } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { requireSuperAdmin } = require('../permissions');

// Read-only view of the audit trail. Super admin only.
const app = new Hono();
app.use('*', requireAuth);
app.use('*', requireSuperAdmin);

app.get('/', async (c) => {
  const { actor, action } = c.req.query();
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') || '200', 10) || 200, 1), 500);
  let sql = 'SELECT * FROM audit_log WHERE 1=1';
  const params = [];
  if (actor) { sql += ' AND actor_email = ?'; params.push(actor); }
  if (action) { sql += ' AND action = ?'; params.push(action); }
  sql += ' ORDER BY id DESC LIMIT ?';
  params.push(limit);
  const db = wrap(c.env.DB);
  const entries = await db.prepare(sql).all(...params);
  const actions = await db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all();
  return c.json({ entries, actions: actions.map((a) => a.action) });
});

module.exports = app;
