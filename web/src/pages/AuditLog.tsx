import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { formatIST } from '../utils/formatDate';

const ACTION_LABELS: Record<string, string> = {
  login: 'Signed in',
  account_locked: 'Account locked (too many wrong passwords)',
  password_changed: 'Changed own password',
  user_created: 'Created user',
  user_updated: 'Updated user / access',
  user_deleted: 'Deleted user',
  device_created: 'Added device',
  device_owner_edited: 'Edited device owner',
  device_deleted: 'Deleted device',
  command_lock: 'Sent Lock',
  command_restart: 'Sent Restart',
  command_wipe: 'Sent Wipe',
  command_reset_password: 'Sent Reset Password',
  command_get_log: 'Fetched agent log',
  command_update_agent: 'Sent agent update',
  rollout_update: 'Rolled out agent update',
  policy_created: 'Created policy',
  policy_updated: 'Updated policy',
  policy_deleted: 'Deleted policy',
  policy_assigned: 'Assigned policy',
  policy_unassigned: 'Removed policy',
  alert_resolved: 'Resolved alert'
};

const label = (a: string) => ACTION_LABELS[a] || a;

export default function AuditLog() {
  const [entries, setEntries] = useState<any[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  function load() {
    setLoading(true);
    setError('');
    const params: Record<string, string> = {};
    if (action) params.action = action;
    if (actor.trim()) params.actor = actor.trim();
    api.getAudit(params)
      .then((d) => { setEntries(d.entries); setActions(d.actions); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }
  useEffect(load, [action]);

  return (
    <div>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>Audit Log</h1>
      <p style={{ color: 'var(--text-muted)', fontSize: 14, marginBottom: 20 }}>
        Who did what in the dashboard. Newest first; entries are kept for one year. Passwords are never recorded.
      </p>

      <div className="card" style={{ padding: 16, marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <input
          placeholder="Filter by user email..."
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
          style={{ flex: 1, minWidth: 200 }}
        />
        <select value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">All actions</option>
          {actions.map((a) => <option key={a} value={a}>{label(a)}</option>)}
        </select>
        <button className="btn btn-secondary" onClick={load}>Search</button>
      </div>

      {error && <div className="card" style={{ padding: '10px 16px', marginBottom: 16, fontSize: 13, borderLeft: '4px solid var(--danger)' }}>{error}</div>}

      <div className="card" style={{ overflow: 'hidden' }}>
        {loading ? (
          <p style={{ padding: 20, color: 'var(--text-muted)' }}>Loading...</p>
        ) : (
          <table>
            <thead>
              <tr><th>Time</th><th>User</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} style={{ cursor: 'default' }}>
                  <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{formatIST(e.created_at)}</td>
                  <td>{e.actor_email || '-'}</td>
                  <td style={{ fontWeight: 600 }}>{label(e.action)}</td>
                  <td>{e.target || '-'}</td>
                  <td style={{ fontSize: 12, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.detail || ''}>{e.detail || '-'}</td>
                  <td style={{ fontSize: 12 }}>{e.ip || '-'}</td>
                </tr>
              ))}
              {entries.length === 0 && (
                <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>No entries yet.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
