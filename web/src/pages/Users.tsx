import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../AuthContext';
import { formatIST } from '../utils/formatDate';

interface CatalogModule { key: string; label: string; items: { key: string; label: string }[] }

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint32Array(14));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

interface FormState {
  id?: number;
  name: string;
  email: string;
  password: string;
  active: boolean;
  role: 'user' | 'super_admin';
  permissions: string[];
}

export default function Users() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [catalog, setCatalog] = useState<CatalogModule[]>([]);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  function load() {
    setLoading(true);
    api.getUsers().then((d) => setUsers(d.users)).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }
  useEffect(load, []);
  useEffect(() => { api.getPermissionCatalog().then((d) => setCatalog(d.catalog)).catch((e) => setError(e.message)); }, []);

  // Ticking a sub-module also opens its module (the first item is the module's 'view'); unticking
  // the view item clears the whole module. Ticking the module ticks everything under it.
  function toggleItem(m: CatalogModule, itemKey: string) {
    if (!form) return;
    const has = form.permissions.includes(itemKey);
    const viewKey = m.items[0].key;
    let next: string[];
    if (has) next = itemKey === viewKey ? form.permissions.filter((k) => !m.items.some((i) => i.key === k)) : form.permissions.filter((k) => k !== itemKey);
    else next = [...new Set([...form.permissions, itemKey, viewKey])];
    setForm({ ...form, permissions: next });
  }

  function toggleModule(m: CatalogModule) {
    if (!form) return;
    const all = m.items.every((i) => form.permissions.includes(i.key));
    const rest = form.permissions.filter((k) => !m.items.some((i) => i.key === k));
    setForm({ ...form, permissions: all ? rest : [...rest, ...m.items.map((i) => i.key)] });
  }

  function openNew() {
    setError('');
    setShowPw(true);
    setForm({ name: '', email: '', password: generatePassword(), active: true, role: 'user', permissions: ['dashboard.view'] });
  }

  function openEdit(u: any) {
    setError('');
    setShowPw(false);
    setForm({ id: u.id, name: u.name, email: u.email, password: '', active: u.active, role: u.role, permissions: [...(u.permissions || [])] });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setError('');
    try {
      if (form.id) {
        const body: any = { name: form.name, active: form.active, permissions: form.permissions };
        if (form.password) body.new_password = form.password;
        await api.updateUser(form.id, body);
        if (form.password) setCreated({ email: form.email, password: form.password });
      } else {
        await api.createUser({ name: form.name, email: form.email, password: form.password, role: form.role, permissions: form.permissions });
        setCreated({ email: form.email, password: form.password });
      }
      setForm(null);
      load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(u: any) {
    if (!confirm(`Delete user "${u.name}" (${u.email})? They will no longer be able to sign in. This cannot be undone.`)) return;
    try {
      await api.deleteUser(u.id);
      load();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function toggleActive(u: any) {
    try {
      await api.updateUser(u.id, { active: !u.active });
      load();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function unlock(u: any) {
    try {
      await api.updateUser(u.id, { unlock: true });
      setError(`${u.name} can sign in again from every network.`);
    } catch (err: any) {
      setError(err.message);
    }
  }

  const summary = (u: any) => {
    if (u.role === 'super_admin') return 'Full access to everything';
    const parts = catalog
      .map((m) => ({ m, n: m.items.filter((i) => (u.permissions || []).includes(i.key)).length }))
      .filter((x) => x.n > 0)
      .map((x) => ` (${x.n}/${x.m.items.length})`);
    return parts.join(', ') || 'No access';
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>User management</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
            Create dashboard users and choose which modules each person can open or change.
          </p>
        </div>
        <button className="btn btn-primary" onClick={openNew}>+ New User</button>
      </div>

      {error && !form && (
        <div className="card" style={{ padding: '10px 16px', marginBottom: 16, fontSize: 13, borderLeft: '4px solid var(--danger)' }}>{error}</div>
      )}

      <div className="card" style={{ overflow: 'hidden' }}>
        {loading ? (
          <p style={{ padding: 20, color: 'var(--text-muted)' }}>Loading...</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Module access</th>
                <th>Status</th>
                <th>Last sign-in</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} style={{ cursor: 'default' }}>
                  <td style={{ fontWeight: 600 }}>{u.name}</td>
                  <td>{u.email}</td>
                  <td>{u.role === 'super_admin' ? 'Super admin' : 'User'}</td>
                  <td style={{ fontSize: 12, maxWidth: 280 }}>{summary(u)}</td>
                  <td>
                    <span className={`badge ${u.active ? 'badge-success' : 'badge-neutral'}`}>{u.active ? 'Active' : 'Disabled'}</span>
                    {u.must_change_password && <div style={{ fontSize: 11, color: 'var(--warning)' }}>Must set new password</div>}
                  </td>
                  <td style={{ fontSize: 12 }}>{formatIST(u.last_login, 'Never')}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {u.id !== me?.id && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-sm btn-secondary" onClick={() => openEdit(u)}>{u.role === 'super_admin' ? 'Edit' : 'Edit access'}</button>
                        <button className="btn btn-sm btn-secondary" onClick={() => unlock(u)} title="Clear failed sign-in throttling for this user">Unlock</button>
                        <button className="btn btn-sm btn-secondary" onClick={() => toggleActive(u)}>{u.active ? 'Disable' : 'Enable'}</button>
                        <button className="btn btn-sm btn-secondary" onClick={() => remove(u)}>Delete</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {form && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(27,40,73,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, overflowY: 'auto' }}
          onClick={() => setForm(null)}
        >
          <div className="card" style={{ padding: 26, width: 520, margin: 20 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{form.id ? 'Edit user and access' : 'New user'}</h3>
            <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label>Full name</label>
                <input required style={{ width: '100%', marginTop: 6 }} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label>Email (used to sign in)</label>
                <input required type="email" disabled={!!form.id} style={{ width: '100%', marginTop: 6 }} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </div>
              <div>
                <label>{form.id ? 'New temporary password (leave empty to keep the current one)' : 'Temporary password'}</label>
                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                  <input
                    required={!form.id}
                    minLength={form.id && !form.password ? undefined : 10}
                    type={showPw ? 'text' : 'password'}
                    autoComplete="new-password"
                    style={{ flex: 1 }}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowPw((v) => !v)}>{showPw ? 'Hide' : 'Show'}</button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setForm({ ...form, password: generatePassword() }); setShowPw(true); }}>Generate</button>
                </div>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>The user must choose their own password at first sign-in.</p>
              </div>

              {!form.id && (
                <div>
                  <label>Role</label>
                  <select style={{ width: '100%', marginTop: 6 }} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as FormState['role'] })}>
                    <option value="user">User (chosen modules only)</option>
                    <option value="super_admin">Super admin (everything, including users and updates)</option>
                  </select>
                  <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                    Keep a second super admin as a break-glass account, so the fleet never depends on a single sign-in.
                  </p>
                </div>
              )}

              {form.role !== 'super_admin' && <div>
                <label>Module access (tick a module to select all its sub-modules)</label>
                <div style={{ marginTop: 6, border: '1px solid var(--border)', borderRadius: 8, maxHeight: 330, overflowY: 'auto' }}>
                  {catalog.map((m, i) => {
                    const count = m.items.filter((it) => form.permissions.includes(it.key)).length;
                    return (
                      <div key={m.key} style={{ borderTop: i ? '1px solid var(--border)' : 'none', padding: '10px 12px' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={count === m.items.length}
                            ref={(el) => { if (el) el.indeterminate = count > 0 && count < m.items.length; }}
                            onChange={() => toggleModule(m)}
                          />
                          {m.label}
                          <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)' }}>{count}/{m.items.length}</span>
                        </label>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px', margin: '8px 0 0 26px' }}>
                          {m.items.map((it) => (
                            <label key={it.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                              <input type="checkbox" checked={form.permissions.includes(it.key)} onChange={() => toggleItem(m, it.key)} />
                              {it.label}
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  {catalog.length === 0 && <p style={{ padding: 12, fontSize: 13, color: 'var(--text-muted)' }}>Loading modules...</p>}
                </div>
              </div>}
              {form.id && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                  <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                  Account is active (untick to block sign-in)
                </label>
              )}

              {error && <p style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</p>}

              <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setForm(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={saving}>
                  {saving ? 'Saving...' : form.id ? 'Save changes' : 'Create user'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {created && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(27,40,73,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }}>
          <div className="card" style={{ padding: 26, width: 440 }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Share these sign-in details</h3>
            <p style={{ fontSize: 14, marginBottom: 10 }}>
              This temporary password is shown only now. The user will be asked to change it at first sign-in.
            </p>
            <div className="card" style={{ padding: 12, background: 'var(--bg)', fontFamily: 'monospace', fontSize: 14, marginBottom: 16 }}>
              Email: {created.email}<br />Password: {created.password}
            </div>
            <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setCreated(null)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}
