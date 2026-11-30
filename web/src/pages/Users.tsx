import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { MODULES, ModuleKey, AccessLevel, useAuth } from '../AuthContext';
import { formatIST } from '../utils/formatDate';

type Perms = Record<ModuleKey, AccessLevel>;

const NO_ACCESS: Perms = { dashboard: 'none', devices: 'none', policies: 'none', alerts: 'none' };
const LEVEL_LABEL: Record<AccessLevel, string> = { none: 'No access', view: 'View only', manage: 'View and manage' };

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint32Array(12));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

interface FormState {
  id?: number;
  name: string;
  email: string;
  password: string;
  active: boolean;
  permissions: Perms;
}

export default function Users() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  function load() {
    setLoading(true);
    api.getUsers().then((d) => setUsers(d.users)).catch((e) => setError(e.message)).finally(() => setLoading(false));
  }
  useEffect(load, []);

  function openNew() {
    setError('');
    setShowPw(true);
    setForm({ name: '', email: '', password: generatePassword(), active: true, permissions: { ...NO_ACCESS, dashboard: 'view' } });
  }

  function openEdit(u: any) {
    setError('');
    setShowPw(false);
    setForm({ id: u.id, name: u.name, email: u.email, password: '', active: u.active, permissions: { ...NO_ACCESS, ...u.permissions } });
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
        await api.createUser({ name: form.name, email: form.email, password: form.password, permissions: form.permissions });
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

  const summary = (u: any) =>
    u.role === 'super_admin'
      ? 'Full access to everything'
      : MODULES.filter((m) => u.permissions[m.key] !== 'none')
          .map((m) => `${m.label}: ${u.permissions[m.key] === 'manage' ? 'manage' : 'view'}`)
          .join(', ') || 'No access';

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>User Management</h1>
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
                    {u.role !== 'super_admin' && u.id !== me?.id && (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button className="btn btn-sm btn-secondary" onClick={() => openEdit(u)}>Edit access</button>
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
                    minLength={form.id && !form.password ? undefined : 8}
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

              <div>
                <label>Module access</label>
                <div style={{ marginTop: 6, border: '1px solid var(--border)', borderRadius: 8 }}>
                  {MODULES.map((m, i) => (
                    <div key={m.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 12px', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{m.label}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{m.hint}</div>
                      </div>
                      <select
                        value={form.permissions[m.key]}
                        onChange={(e) => setForm({ ...form, permissions: { ...form.permissions, [m.key]: e.target.value as AccessLevel } })}
                      >
                        {(['none', 'view', 'manage'] as AccessLevel[]).map((l) => (
                          <option key={l} value={l}>{LEVEL_LABEL[l]}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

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
