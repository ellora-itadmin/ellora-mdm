import { Hono } from 'hono';
import { sweep, hourly } from './sweep.js';
import { stats } from './db.js';
import { restrictedCors, requestContext, securityHeaders, noStore } from './middleware/hardening.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import auditRoutes from './routes/audit.js';
import deviceRoutes from './routes/devices.js';
import policyRoutes from './routes/policies.js';
import alertRoutes from './routes/alerts.js';
import agentRoutes from './routes/agent.js';

export const app = new Hono();

app.use('*', requestContext);
app.use('*', securityHeaders);
app.use('/api/*', noStore);
app.use('*', restrictedCors);

// Liveness: the worker is up. Readiness: it can also reach its database.
app.get('/api/health', (c) => c.json(c.env.DEBUG_WRITES ? { ok: true, service: 'ellora-mdm-server', ...stats } : { ok: true, service: 'ellora-mdm-server' }));
app.get('/api/health/ready', async (c) => {
  try {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ ok: true, database: 'up' });
  } catch (e) {
    return c.json({ ok: false, database: 'down' }, 503);
  }
});

app.route('/api/auth', authRoutes);
app.route('/api/users', userRoutes);
app.route('/api/audit', auditRoutes);
app.route('/api/devices', deviceRoutes);
app.route('/api/policies', policyRoutes);
app.route('/api/alerts', alertRoutes);
app.route('/api/agent', agentRoutes);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

app.onError((err, c) => {
  console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), path: c.req.path, error: String(err && err.message), stack: err && err.stack }));
  return c.json({ error: 'Internal server error', requestId: c.get('requestId') }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweep(env));
    // Housekeeping hourly rather than every minute: D1's free tier also caps rows READ.
    if (new Date(event.scheduledTime).getUTCMinutes() === 0) ctx.waitUntil(hourly(env));
  }
};
