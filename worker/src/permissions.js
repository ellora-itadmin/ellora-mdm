// Fine-grained access for dashboard users. Every module has sub-modules (permission keys);
// the first item of each module ("<module>.view") opens the module itself, the rest are actions.
// Super admins always have every key and are the only ones who can manage users, roll out agent
// updates and see the audit log.
export const CATALOG = [
  {
    key: 'dashboard', label: 'Dashboard',
    items: [{ key: 'dashboard.view', label: 'View fleet overview and totals' }]
  },
  {
    key: 'devices', label: 'Devices',
    items: [
      { key: 'devices.view', label: 'View device list and details' },
      { key: 'devices.events', label: 'View event logs' },
      { key: 'devices.usage', label: 'View app usage' },
      { key: 'devices.add', label: 'Add devices (enrollment codes and keys)' },
      { key: 'devices.edit', label: 'Edit device owner and asset details' },
      { key: 'devices.delete', label: 'Retire or delete devices' },
      { key: 'devices.lock', label: 'Lock device and lost mode' },
      { key: 'devices.restart', label: 'Restart device' },
      { key: 'devices.fetch_log', label: 'Fetch agent log' },
      { key: 'devices.reset_password', label: 'Reset Windows password' },
      { key: 'devices.wipe', label: 'Wipe device (factory reset)' },
      { key: 'devices.policies', label: 'Assign policies to devices' }
    ]
  },
  {
    key: 'policies', label: 'Policies',
    items: [
      { key: 'policies.view', label: 'View policies' },
      { key: 'policies.create', label: 'Create policies' },
      { key: 'policies.edit', label: 'Edit policies' },
      { key: 'policies.delete', label: 'Delete policies' }
    ]
  },
  {
    key: 'alerts', label: 'Alerts',
    items: [
      { key: 'alerts.view', label: 'View alerts' },
      { key: 'alerts.resolve', label: 'Resolve alerts' }
    ]
  }
];

export const ALL_KEYS = CATALOG.flatMap((m) => m.items.map((i) => i.key));

// Accepts a list of keys, or the older { module: 'none'|'view'|'manage' } shape (converted so
// existing users keep exactly the access they had). Unknown keys (for example the retired
// "devices.rollout") are dropped.
export function normalizePermissions(input) {
  const picked = new Set();
  if (Array.isArray(input)) {
    for (const k of input) if (ALL_KEYS.includes(k)) picked.add(k);
  } else if (input && typeof input === 'object') {
    for (const m of CATALOG) {
      const level = input[m.key];
      if (level === 'manage') m.items.forEach((i) => picked.add(i.key));
      else if (level === 'view') {
        picked.add(`${m.key}.view`);
        if (m.key === 'devices') { picked.add('devices.events'); picked.add('devices.usage'); }
      }
    }
  }
  // Any action in a module needs the module itself to be open.
  for (const m of CATALOG) {
    if (m.items.some((i) => picked.has(i.key))) picked.add(m.items[0].key);
  }
  return ALL_KEYS.filter((k) => picked.has(k));
}

export function parsePermissions(json) {
  try { return normalizePermissions(json ? JSON.parse(json) : []); } catch (e) { return []; }
}

export function hasPermission(user, key) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  return Array.isArray(user.permissions) && user.permissions.includes(key);
}

// Route guard: need('devices.delete')
export function need(key) {
  return async (c, next) => {
    if (!hasPermission(c.get('user'), key)) {
      return c.json({ error: 'You do not have permission for this action' }, 403);
    }
    await next();
  };
}

export async function requireSuperAdmin(c, next) {
  const user = c.get('user');
  if (!user || user.role !== 'super_admin') return c.json({ error: 'Super admin only' }, 403);
  await next();
}
