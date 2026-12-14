import { Hono } from 'hono';
import { wrap } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { need } from '../permissions.js';
import { audit } from '../audit.js';

const app = new Hono();
app.use('*', requireAuth);

app.get('/', need('alerts.view'), async (c) => {
  const { resolved, severity } = c.req.query();
  let sql = `
    SELECT a.*, d.name AS device_name FROM alerts a
    LEFT JOIN devices d ON d.id = a.device_id
    WHERE 1=1
  `;
  const params = [];
  if (resolved !== undefined) { sql += ' AND a.resolved = ?'; params.push(resolved === 'true' ? 1 : 0); }
  if (['info', 'warning', 'critical'].includes(severity)) { sql += ' AND a.severity = ?'; params.push(severity); }
  sql += ' ORDER BY a.created_at DESC LIMIT 500';
  const alerts = await wrap(c.env.DB).prepare(sql).all(...params);
  return c.json({ alerts });
});

app.post('/:id/resolve', need('alerts.resolve'), async (c) => {
  const db = wrap(c.env.DB);
  const res = await db.prepare('UPDATE alerts SET resolved = 1 WHERE id = ?').run(c.req.param('id'));
  if (!res.changes) return c.json({ error: 'Alert not found' }, 404);
  await audit(c, 'alert_resolved', `alert ${c.req.param('id')}`);
  return c.json({ ok: true });
});

export default app;
