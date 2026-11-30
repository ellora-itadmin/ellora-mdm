const { cors } = require('hono/cors');
const { secureHeaders } = require('hono/secure-headers');

// Origins allowed to call the API from a browser. The desktop agent is not a browser, so CORS never
// applies to it. Extra origins (for example a custom domain) can be added with the ALLOWED_ORIGINS
// variable, comma separated.
const DEFAULT_ORIGINS = [
  'https://ellora-mdm-web.it-admin-cf1.workers.dev',
  'http://localhost:5173',
  'http://localhost:4173'
];

function allowedOrigins(env) {
  const extra = String((env && env.ALLOWED_ORIGINS) || '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...DEFAULT_ORIGINS, ...extra];
}

const restrictedCors = cors({
  origin: (origin, c) => (allowedOrigins(c.env).includes(origin) ? origin : null),
  allowHeaders: ['Authorization', 'Content-Type'],
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  maxAge: 86400
});

// Gives every request an id (returned in the X-Request-Id header and the logs) and writes one
// structured JSON log line per API call, so a problem report can be traced to the exact request.
async function requestContext(c, next) {
  const id = c.req.header('x-request-id') || crypto.randomUUID();
  c.set('requestId', id);
  const started = Date.now();
  await next();
  c.header('X-Request-Id', id);
  // Agent check-ins arrive every 15 seconds per device; logging each would just be noise.
  if (!c.req.path.startsWith('/api/agent/checkin')) {
    console.log(JSON.stringify({
      level: c.res.status >= 500 ? 'error' : 'info',
      requestId: id,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      ms: Date.now() - started
    }));
  }
}

// API responses are JSON for one signed-in user: never cache them, never sniff, never frame them.
const securityHeaders = secureHeaders({
  xFrameOptions: 'DENY',
  referrerPolicy: 'no-referrer',
  strictTransportSecurity: 'max-age=31536000; includeSubDomains'
});

async function noStore(c, next) {
  await next();
  c.header('Cache-Control', 'no-store');
}

module.exports = { restrictedCors, requestContext, securityHeaders, noStore, allowedOrigins };
