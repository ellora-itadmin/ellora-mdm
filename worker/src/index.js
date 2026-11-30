const { Hono } = require('hono');
const { sweep } = require('./sweep');
const { restrictedCors, requestContext, securityHeaders, noStore } = require('./middleware/hardening');

const authRoutes = require('./routes/auth');
const deviceRoutes = require('./routes/devices');
const policyRoutes = require('./routes/policies');
const alertRoutes = require('./routes/alerts');
const agentRoutes = require('./routes/agent');

const app = new Hono();

app.use('*', requestContext);
app.use('*', securityHeaders);
app.use('/api/*', noStore);
app.use('*', restrictedCors);

// Liveness: the worker is up. Readiness: it can also reach its database.
app.get('/api/health', (c) => c.json(c.env.DEBUG_WRITES ? { ok: true, service: 'ellora-mdm-server', ...require('./db').stats } : { ok: true, service: 'ellora-mdm-server' }));
app.get('/api/health/ready', async (c) => {
  try {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ ok: true, database: 'up' });
  } catch (e) {
    return c.json({ ok: false, database: 'down' }, 503);
  }
});

app.route('/api/auth', authRoutes);
app.route('/api/users', require('./routes/users'));
app.route('/api/audit', require('./routes/audit'));
app.route('/api/devices', deviceRoutes);
app.route('/api/policies', policyRoutes);
app.route('/api/alerts', alertRoutes);
app.route('/api/agent', agentRoutes);

app.notFound((c) => c.json({ error: 'Not found' }, 404));

app.onError((err, c) => {
  console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), path: c.req.path, error: String(err && err.message), stack: err && err.stack }));
  return c.json({ error: 'Internal server error', requestId: c.get('requestId') }, 500);
});

// Use ESM export syntax for the Workers entry point so wrangler/esbuild
// detects this as an ES Module Worker (required for nodejs_compat) instead
// of the legacy Service Worker format.
export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(sweep(env));
    // Retention (90 days of app usage, 30 days of events, 1 year of audit trail). Hourly rather
    // than every minute: each run scans those tables, and D1's free tier also caps rows READ.
    if (new Date(event.scheduledTime).getUTCMinutes() === 0) {
      ctx.waitUntil(env.DB.batch([
        env.DB.prepare("DELETE FROM device_app_usage WHERE usage_date < date('now','-90 days')"),
        env.DB.prepare("DELETE FROM device_events WHERE received_at < datetime('now','-30 days')"),
        env.DB.prepare("DELETE FROM audit_log WHERE created_at < datetime('now','-365 days')")
      ]));
    }
  }
};
