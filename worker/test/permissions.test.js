import { describe, it, expect } from 'vitest';
import { CATALOG, ALL_KEYS, normalizePermissions, parsePermissions, hasPermission, need, requireSuperAdmin } from '../src/permissions';

const fakeContext = (user) => {
  const out = { status: 200 };
  return {
    out,
    get: () => user,
    json: (body, status = 200) => { out.status = status; out.body = body; return out; }
  };
};

describe('permission catalog', () => {
  it('has unique keys and the module view as the first item of every module', () => {
    expect(new Set(ALL_KEYS).size).toBe(ALL_KEYS.length);
    for (const m of CATALOG) expect(m.items[0].key).toBe(`${m.key}.view`);
  });
});

describe('normalizePermissions', () => {
  it('drops unknown keys and duplicates', () => {
    expect(normalizePermissions(['devices.view', 'devices.view', 'nope.key'])).toEqual(['devices.view']);
  });

  it('adds the module view when only an action is given', () => {
    expect(normalizePermissions(['devices.lock'])).toEqual(['devices.view', 'devices.lock']);
  });

  it('returns keys in catalog order', () => {
    expect(normalizePermissions(['alerts.resolve', 'dashboard.view'])).toEqual(['dashboard.view', 'alerts.view', 'alerts.resolve']);
  });

  it('converts the older none/view/manage format without changing what users could do', () => {
    const manage = normalizePermissions({ policies: 'manage' });
    expect(manage).toEqual(['policies.view', 'policies.create', 'policies.edit', 'policies.delete']);
    const view = normalizePermissions({ devices: 'view' });
    expect(view).toEqual(['devices.view', 'devices.events', 'devices.usage']);
    expect(normalizePermissions({ alerts: 'none' })).toEqual([]);
  });

  it('handles junk input safely', () => {
    expect(normalizePermissions(null)).toEqual([]);
    expect(normalizePermissions('devices.view')).toEqual([]);
    expect(parsePermissions('{not json')).toEqual([]);
    expect(parsePermissions(null)).toEqual([]);
  });
});

describe('hasPermission and route guards', () => {
  const user = { role: 'user', permissions: ['devices.view', 'devices.lock'] };
  const admin = { role: 'super_admin', permissions: [] };

  it('checks the exact key for normal users and allows everything for the super admin', () => {
    expect(hasPermission(user, 'devices.lock')).toBe(true);
    expect(hasPermission(user, 'devices.wipe')).toBe(false);
    expect(hasPermission(admin, 'devices.wipe')).toBe(true);
  });

  it('need() lets allowed users through and answers 403 otherwise', async () => {
    let called = 0;
    const next = async () => { called++; };
    const allowed = fakeContext(user);
    await need('devices.lock')(allowed, next);
    expect(called).toBe(1);

    const denied = fakeContext(user);
    await need('devices.wipe')(denied, next);
    expect(called).toBe(1);
    expect(denied.out.status).toBe(403);
  });

  it('requireSuperAdmin only admits the super admin', async () => {
    let called = 0;
    const next = async () => { called++; };
    await requireSuperAdmin(fakeContext(admin), next);
    expect(called).toBe(1);
    const denied = fakeContext(user);
    await requireSuperAdmin(denied, next);
    expect(called).toBe(1);
    expect(denied.out.status).toBe(403);
  });
});
