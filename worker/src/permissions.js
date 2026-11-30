// Per-module access for dashboard users.
//   none   = module hidden and API refused
//   view   = read-only
//   manage = view + make changes (send commands, delete, create, resolve ...)
// The super admin always has manage on every module and is the only one who can manage users.
const MODULES = ['dashboard', 'devices', 'policies', 'alerts'];
const LEVELS = ['none', 'view', 'manage'];
const RANK = { none: 0, view: 1, manage: 2 };

function normalizePermissions(input) {
  const out = {};
  for (const m of MODULES) {
    const v = input && typeof input === 'object' ? input[m] : undefined;
    out[m] = LEVELS.includes(v) ? v : 'none';
  }
  return out;
}

function parsePermissions(json) {
  try { return normalizePermissions(json ? JSON.parse(json) : {}); } catch (e) { return normalizePermissions({}); }
}

function levelOf(user, module) {
  if (user.role === 'super_admin') return 'manage';
  return (user.permissions && user.permissions[module]) || 'none';
}

// Middleware factory. `pick(c)` returns the module for this request; reading needs "view",
// anything that changes data needs "manage".
function requireModule(pick) {
  return async (c, next) => {
    const user = c.get('user');
    const module = typeof pick === 'function' ? pick(c) : pick;
    const need = c.req.method === 'GET' || c.req.method === 'HEAD' ? 'view' : 'manage';
    if (RANK[levelOf(user, module)] < RANK[need]) {
      return c.json({ error: `You do not have ${need} access to ${module}` }, 403);
    }
    await next();
  };
}

async function requireSuperAdmin(c, next) {
  if (c.get('user').role !== 'super_admin') return c.json({ error: 'Super admin only' }, 403);
  await next();
}

module.exports = { MODULES, LEVELS, normalizePermissions, parsePermissions, levelOf, requireModule, requireSuperAdmin };
