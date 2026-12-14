import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api } from '../api/client';
import { StatusBadge, ComplianceBadge, PlatformBadge } from '../components/StatusBadge';
import { formatIST, formatISTDate } from '../utils/formatDate';
import AppUsage from '../components/AppUsage';
import Icon from '../components/Icon';
import { useAuth } from '../AuthContext';

const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(27,40,73,0.4)', display: 'flex',
  alignItems: 'center', justifyContent: 'center', zIndex: 50
};

const ACTIVE = ['pending', 'sent', 'in_progress'];

export default function DeviceDetail() {
  const { can } = useAuth();
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<any>(null);
  const [policies, setPolicies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  const [modal, setModal] = useState<null | 'wipe' | 'delete' | 'retire' | 'restart' | 'reset' | 'lost' | 'asset'>(null);
  const [wipe, setWipe] = useState({ confirmName: '', adminPassword: '', error: '' });
  const [lost, setLost] = useState({ message: '', contact: '' });
  const [asset, setAsset] = useState({ owner: '', asset_tag: '', purchase_date: '', warranty_end: '', notes: '', error: '' });

  const [eventLevel, setEventLevel] = useState<'critical' | 'error' | 'all'>('critical');
  const [eventList, setEventList] = useState<any[]>([]);
  useEffect(() => { if (can('devices.events')) api.getEvents(id!, eventLevel).then((r) => setEventList(r.events)).catch(() => {}); }, [id, eventLevel]);

  const [rp, setRp] = useState({ username: '', newPassword: '', mustChange: true, adminPassword: '' });
  const [rpShow, setRpShow] = useState(false);
  const [rpError, setRpError] = useState('');
  const [rpDone, setRpDone] = useState('');

  function load(quiet = false) {
    if (!quiet) setLoading(true);
    // Users without access to the Policies module simply see no policy list.
    return Promise.all([api.getDevice(id!), api.getPolicies().catch(() => ({ policies: [] }))])
      .then(([d, p]) => {
        setData(d);
        setPolicies(p.policies);
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [id]);

  // Live status: while a command is on its way, refresh every 5 seconds.
  const timer = useRef<number | null>(null);
  const hasActive = !!data?.commands?.some((c: any) => ACTIVE.includes(c.status));
  useEffect(() => {
    if (!hasActive) return;
    timer.current = window.setInterval(() => { load(true); }, 5000);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, [hasActive, id]);

  function generatePassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
    const arr = new Uint32Array(14);
    crypto.getRandomValues(arr);
    setRp((s) => ({ ...s, newPassword: Array.from(arr, (n) => chars[n % chars.length]).join('') }));
    setRpShow(true);
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    setRpError('');
    setBusy(true);
    try {
      await api.sendCommand(id!, 'reset_password',
        { username: rp.username.trim(), new_password: rp.newPassword, must_change: rp.mustChange },
        { admin_password: rp.adminPassword });
      setRpDone(rp.newPassword);
      setRp((s) => ({ ...s, adminPassword: '', newPassword: '' }));
      load(true);
    } catch (err: any) {
      setRpError(err.message || 'Failed');
    } finally {
      setBusy(false);
    }
  }

  async function runCommand(type: string, payload?: any, label?: string) {
    setBusy(true);
    setMessage(null);
    try {
      await api.sendCommand(id!, type, payload);
      setMessage({ text: `${label || type} sent. The laptop picks it up on its next check-in (about 15 seconds when online).` });
      setModal(null);
      load(true);
    } catch (err: any) {
      setMessage({ text: err.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function submitWipe(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setWipe((w) => ({ ...w, error: '' }));
    try {
      await api.sendCommand(id!, 'wipe', undefined, { admin_password: wipe.adminPassword, confirm_name: wipe.confirmName });
      setModal(null);
      setWipe({ confirmName: '', adminPassword: '', error: '' });
      setMessage({ text: 'Wipe queued. The laptop resets itself to factory settings once it checks in; the result appears in the command history.' });
      load(true);
    } catch (err: any) {
      setWipe((w) => ({ ...w, error: err.message }));
    } finally {
      setBusy(false);
    }
  }

  async function cancelCommand(commandId: number) {
    try {
      await api.cancelCommand(id!, commandId);
      load(true);
    } catch (err: any) {
      setMessage({ text: err.message, error: true });
    }
  }

  async function togglePolicy(policyId: number, assigned: boolean) {
    if (assigned) await api.unassignPolicy(id!, policyId);
    else await api.assignPolicy(id!, policyId);
    setMessage({ text: 'Policy updated. Compliance is re-checked on the next check-in (about 2 minutes).' });
    load(true);
  }

  async function handleDelete() {
    setBusy(true);
    try {
      await api.deleteDevice(id!);
      navigate('/devices');
    } finally {
      setBusy(false);
    }
  }

  async function handleRetire() {
    setBusy(true);
    try {
      await api.retireDevice(id!);
      setModal(null);
      setMessage({ text: 'Device retired. Its agent removes itself on its next check-in.' });
      load(true);
    } catch (err: any) {
      setMessage({ text: err.message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function newCode() {
    try {
      await api.reissueEnrollmentCode(id!);
      load(true);
    } catch (err: any) {
      setMessage({ text: err.message, error: true });
    }
  }

  async function saveAsset(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { error, ...payload } = asset;
      await api.updateDevice(id!, payload);
      setModal(null);
      load(true);
    } catch (err: any) {
      setAsset((a) => ({ ...a, error: err.message }));
    }
  }

  if (loading || !data) return <p style={{ color: 'var(--text-muted)' }}>Loading…</p>;

  const { device, software, policies: assignedPolicies, commands, owner_history: ownerHistory = [], capabilities = {} } = data;
  let localUsers: string[] = [];
  try { localUsers = device.local_users ? JSON.parse(device.local_users) : []; } catch { /* keep empty */ }
  const assignedIds = new Set(assignedPolicies.map((p: any) => p.id));
  const managed = !['retired', 'wiped', 'pending'].includes(device.status);
  const hardened = !!capabilities.hardened_agent;
  const needsUpdate = `Needs agent ${capabilities.minimum_hardened_version || 'update'} or newer on the laptop`;
  const posture = device.security_posture;
  const reasons: string[] = Array.isArray(device.compliance_reasons) ? device.compliance_reasons : [];
  const codeExpired = device.enrollment_expires_at && new Date(device.enrollment_expires_at.replace(' ', 'T') + 'Z').getTime() < Date.now();

  return (
    <div>
      <Link to="/devices" style={{ fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="arrow-left" /> Back to Devices</Link>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', margin: '14px 0 24px', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 6 }}>{device.name}</h1>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <PlatformBadge platform={device.platform} />
            <StatusBadge status={device.status} />
            <ComplianceBadge compliance={device.compliance} />
            {device.lost_mode && <span className="badge badge-danger">Lost mode</span>}
          </div>
        </div>
        {managed && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {can('devices.lock') && <button className="btn btn-secondary" disabled={busy} onClick={() => runCommand('lock', undefined, 'Lock')}>Lock</button>}
            {can('devices.restart') && <button className="btn btn-secondary" disabled={busy} onClick={() => setModal('restart')}>Restart</button>}
            {can('devices.fetch_log') && <button className="btn btn-secondary" disabled={busy} onClick={() => runCommand('get_log', undefined, 'Log request')} title="Ask the agent to send its recent log">Fetch log</button>}
            {device.platform === 'windows' && can('devices.reset_password') && (
              <button
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => { setRp({ username: device.logged_in_user || '', newPassword: '', mustChange: true, adminPassword: '' }); setRpError(''); setRpDone(''); setModal('reset'); }}
              >
                Reset password
              </button>
            )}
            {can('devices.lock') && (device.lost_mode
              ? <button className="btn btn-secondary" disabled={busy} onClick={() => runCommand('lost_mode_off', undefined, 'Lost mode off')}>End lost mode</button>
              : <button className="btn btn-secondary" disabled={busy || !hardened} title={hardened ? 'Lock the laptop and show an ownership message on the sign-in screen' : needsUpdate} onClick={() => { setLost({ message: '', contact: '' }); setModal('lost'); }}>Lost mode</button>)}
            {can('devices.wipe') && <button className="btn btn-danger" disabled={busy || !hardened} title={hardened ? '' : needsUpdate} onClick={() => { setWipe({ confirmName: '', adminPassword: '', error: '' }); setModal('wipe'); }}>Wipe</button>}
            {can('devices.delete') && <button className="btn btn-secondary" disabled={busy} onClick={() => setModal('retire')}>Retire</button>}
          </div>
        )}
        {!managed && can('devices.delete') && (
          <button className="btn btn-secondary" disabled={busy} onClick={() => setModal('delete')}>Delete record</button>
        )}
      </div>

      {message && (
        <div className="card" style={{ padding: '10px 16px', marginBottom: 16, fontSize: 13, borderLeft: `4px solid var(${message.error ? '--danger' : '--blue'})`, display: 'flex', justifyContent: 'space-between' }}>
          <span>{message.text}</span>
          <button className="btn btn-sm btn-secondary" onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 14 }}>Hardware info</h3>
          <InfoRow label="Serial number" value={device.serial_number || '—'} />
          <InfoRow label="OS version" value={device.os_version || '—'} />
          <InfoRow label="Architecture" value={device.arch || '—'} />
          <InfoRow label="CPU" value={device.cpu_model || '—'} />
          <InfoRow label="Memory" value={device.total_memory_mb ? `${(device.free_memory_mb / 1024).toFixed(1)} GB free / ${(device.total_memory_mb / 1024).toFixed(1)} GB total` : '—'} />
          <InfoRow label="System disk" value={device.disk_total_gb ? `${device.disk_free_gb} GB free / ${device.disk_total_gb} GB` : '—'} warn={device.disk_total_gb > 0 && device.disk_free_gb / device.disk_total_gb < 0.1} />
          <InfoRow label="Uptime" value={device.uptime_seconds ? formatUptime(device.uptime_seconds) : '—'} />
          <InfoRow label="Signed-in user" value={device.logged_in_user || '—'} />
          <InfoRow label="Last check-in" value={formatIST(device.last_checkin, 'Never')} />
          <InfoRow label="Agent" value={`${device.agent_version || '—'}${device.agent_elevated === 0 ? ' (not administrator)' : ''}`} />
          {device.agent_health?.last_error && (
            <InfoRow label="Agent's last problem" value={`${device.agent_health.last_error}`} small />
          )}
          <InfoRow
            label="Location (approx.)"
            value={device.latitude != null ? `${device.location_label || `${device.latitude.toFixed(2)}, ${device.longitude.toFixed(2)}`} · ${formatIST(device.location_updated_at)}` : 'Not yet reported'}
          />
          {device.latitude != null && (
            <div style={{ padding: '8px 0', textAlign: 'right' }}>
              <a href={`https://www.google.com/maps?q=${device.latitude},${device.longitude}`} target="_blank" rel="noreferrer noopener" style={{ fontSize: 13 }}>
                View on map <Icon name="external" size={12} />
              </a>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                City-level, from the network the laptop connects from. Not GPS.
              </div>
            </div>
          )}
          {device.status === 'pending' && device.enrollment_code && (
            <InfoRow label="Enrollment code" value={`${device.enrollment_code}${codeExpired ? ' (expired)' : ` · expires ${formatIST(device.enrollment_expires_at)}`}`} mono />
          )}
          {device.status === 'pending' && can('devices.add') && (!device.enrollment_code || codeExpired) && (
            <div style={{ paddingTop: 10, textAlign: 'right' }}>
              <button className="btn btn-sm btn-secondary" onClick={newCode}>Issue a new enrollment code</button>
            </div>
          )}
        </div>

        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Security and compliance</h3>
          <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
            {device.compliance_checked_at ? `Checked ${formatIST(device.compliance_checked_at)}` : 'Not checked yet'}
          </p>
          {reasons.length > 0 && (
            <ul style={{ margin: '0 0 12px 18px', fontSize: 13, color: device.compliance === 'non_compliant' ? 'var(--danger)' : 'var(--text-muted)' }}>
              {reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}
          {posture ? (
            <>
              <InfoRow label="BitLocker (system drive)" value={yesNo(posture.bitlocker?.protected, 'On', 'Off')} ok={posture.bitlocker?.protected} />
              <InfoRow label="Firewall" value={posture.firewall ? ['domain', 'private', 'public'].map((k) => `${k} ${yesNo(posture.firewall[k], 'on', 'off')}`).join(' · ') : 'Unknown'}
                ok={posture.firewall ? ['domain', 'private', 'public'].every((k) => posture.firewall[k] !== false) : null} />
              <InfoRow label="Microsoft Defender" value={posture.defender ? `${yesNo(posture.defender.realtime_enabled, 'Real-time on', 'Real-time off')}${posture.defender.signature_age_days != null ? ` · definitions ${posture.defender.signature_age_days} day(s) old` : ''}` : 'Other antivirus or unknown'}
                ok={posture.defender ? posture.defender.realtime_enabled : null} />
              <InfoRow label="Screen lock" value={posture.screen_lock?.inactivity_timeout_secs == null ? 'Unknown' : posture.screen_lock.inactivity_timeout_secs === 0 ? 'Not set' : `After ${Math.round(posture.screen_lock.inactivity_timeout_secs / 60)} min idle`}
                ok={posture.screen_lock?.inactivity_timeout_secs ? true : posture.screen_lock?.inactivity_timeout_secs === 0 ? false : null} />
              <InfoRow label="Accounts with empty password" value={posture.blank_password_accounts == null ? 'Unknown' : posture.blank_password_accounts.length ? posture.blank_password_accounts.join(', ') : 'None'}
                ok={posture.blank_password_accounts == null ? null : posture.blank_password_accounts.length === 0} />
            </>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {hardened ? 'Waiting for the first security report from the laptop.' : `Security checks need agent ${capabilities.minimum_hardened_version || ''} or newer. Roll out the update to see them.`}
            </p>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div className="card" style={{ padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <h3 style={{ fontSize: 15, fontWeight: 700 }}>Asset record</h3>
            {can('devices.edit') && (
              <button className="btn btn-sm btn-secondary" onClick={() => {
                setAsset({ owner: device.owner || '', asset_tag: device.asset_tag || '', purchase_date: device.purchase_date || '', warranty_end: device.warranty_end || '', notes: device.notes || '', error: '' });
                setModal('asset');
              }}>Edit</button>
            )}
          </div>
          <InfoRow label="Owner" value={device.owner || '—'} />
          <InfoRow label="Asset tag" value={device.asset_tag || '—'} />
          <InfoRow label="Purchased" value={device.purchase_date || '—'} />
          <InfoRow label="Warranty ends" value={device.warranty_end || '—'} warn={!!device.warranty_end && device.warranty_end < new Date().toISOString().slice(0, 10)} />
          <InfoRow label="Enrolled" value={formatISTDate(device.enrolled_at)} />
          {device.retired_at && <InfoRow label="Retired" value={formatIST(device.retired_at)} />}
          {device.notes && <p style={{ fontSize: 13, marginTop: 10, whiteSpace: 'pre-wrap' }}>{device.notes}</p>}
          {ownerHistory.length > 0 && (
            <details style={{ marginTop: 10, fontSize: 13 }}>
              <summary style={{ cursor: 'pointer' }}>Owner history ({ownerHistory.length})</summary>
              {ownerHistory.map((h: any, i: number) => (
                <div key={i} style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                  {h.owner || '(none)'} <span style={{ color: 'var(--text-muted)' }}>· {formatIST(h.changed_at)} by {h.changed_by}</span>
                </div>
              ))}
            </details>
          )}
        </div>

        <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column' }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Installed software</h3>
          <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>{software.length} package(s)</p>
          <div style={{ maxHeight: 320, overflowY: 'auto', paddingRight: 4 }}>
            {software.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>No software reported yet.</p>}
            {software.map((s: any) => (
              <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: 14 }}>{s.name}</span>
                <span style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{s.version}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {can('devices.usage') && <AppUsage deviceId={id!} />}

      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Policy assignments</h3>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 14 }}>
          Policies are checked, not forced: the laptop reports its settings and the device is marked compliant or non-compliant with the reasons above.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {policies.map((p: any) => {
            const assigned = assignedIds.has(p.id);
            return (
              <button
                key={p.id}
                className={`btn btn-sm ${assigned ? 'btn-primary' : 'btn-secondary'}`}
                disabled={!can('devices.policies')}
                onClick={() => togglePolicy(p.id, assigned)}
              >
                {assigned ? <Icon name="check" size={13} /> : <Icon name="plus" size={13} />} {p.name}
              </button>
            );
          })}
          {policies.length === 0 && <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>No policies created yet.</p>}
        </div>
      </div>

      <div className="card" style={{ padding: 20 }}>
        <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 14 }}>
          Command history {hasActive && <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-muted)' }}>· updating live</span>}
        </h3>
        <table>
          <thead>
            <tr><th>Type</th><th>Status</th><th>Result</th><th>Requested by</th><th>Created</th><th>Completed</th><th></th></tr>
          </thead>
          <tbody>
            {commands.map((c: any) => (
              <tr key={c.id} style={{ cursor: 'default' }}>
                <td style={{ textTransform: 'capitalize' }}>{c.type.replace(/_/g, ' ')}</td>
                <td><CommandStatus status={c.status} /></td>
                <td style={{ maxWidth: 360, fontSize: 12, color: 'var(--text-muted)' }}><CommandResult result={c.result} /></td>
                <td>{c.created_by || '—'}</td>
                <td>{formatIST(c.created_at)}</td>
                <td>{formatIST(c.completed_at)}</td>
                <td>{c.status === 'pending' && <button className="btn btn-sm btn-secondary" onClick={() => cancelCommand(c.id)}>Cancel</button>}</td>
              </tr>
            ))}
            {commands.length === 0 && (
              <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>No commands issued yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {can('devices.events') && <div className="card" style={{ padding: 20, marginTop: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Audit and event log</h3>
          <select value={eventLevel} onChange={(e) => setEventLevel(e.target.value as any)}>
            <option value="critical">Critical only</option>
            <option value="error">Critical + Errors</option>
            <option value="all">Everything (incl. warnings)</option>
          </select>
        </div>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 14 }}>
          Serious problems from the device's Windows event logs. Shows Critical events by default; use the filter to include Errors.
        </p>
        <table>
          <thead>
            <tr><th>Time</th><th>Log</th><th>Level</th><th>Source</th><th>Message</th></tr>
          </thead>
          <tbody>
            {eventList.map((e: any) => (
              <tr key={e.id} style={{ cursor: 'default' }}>
                <td style={{ whiteSpace: 'nowrap' }}>{formatIST(e.logged_at)}</td>
                <td>{e.log_name}</td>
                <td><EventLevel level={e.level} /></td>
                <td>{e.source || '—'}</td>
                <td style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={e.message}>{e.message}</td>
              </tr>
            ))}
            {eventList.length === 0 && (
              <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 20 }}>No events at this severity.</td></tr>
            )}
          </tbody>
        </table>
      </div>}

      {modal === 'reset' && (
        <div style={overlay} onClick={() => setModal(null)}>
          <div className="card" style={{ padding: 26, width: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Reset Windows password</h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 16 }}>
              Sets a new password for a <strong>local</strong> account on <strong>{device.name}</strong>. Microsoft-account and domain logins
              can't be reset this way: for a Microsoft account the user resets it at account.microsoft.com.
            </p>
            {rpDone ? (
              <div>
                <p style={{ fontSize: 14, marginBottom: 8 }}>
                  Reset queued: the device applies it within about 15 seconds (see the command history). Give the user this temporary password:
                </p>
                <div className="card" style={{ padding: 12, background: 'var(--bg)', fontFamily: 'monospace', fontSize: 16, textAlign: 'center', marginBottom: 8, userSelect: 'all' }}>
                  {rpDone}
                </div>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
                  Shown only once. {device.encrypted_commands
                    ? 'It was encrypted so that only this laptop can read it.'
                    : 'It is deleted from the server once the device applies it, or after 1 hour if the device stays offline.'}
                </p>
                <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => { setModal(null); setRpDone(''); }}>Done</button>
              </div>
            ) : (
              <form onSubmit={submitReset} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {device.agent_elevated === 0 && (
                  <div style={{ fontSize: 13, background: 'var(--warning-bg)', color: 'var(--warning)', padding: '8px 12px', borderRadius: 6 }}>
                    This device's agent is not running as administrator, so Windows will refuse the reset. Re-run the latest ElloraMdmAgent.exe on it and approve the permission prompt.
                  </div>
                )}
                {device.status !== 'online' && (
                  <div style={{ fontSize: 13, background: 'var(--warning-bg)', color: 'var(--warning)', padding: '8px 12px', borderRadius: 6 }}>
                    The device is offline. The reset expires if it does not come online within 1 hour.
                  </div>
                )}
                <div>
                  <label>Windows account</label>
                  {localUsers.length > 0 ? (
                    <select required style={{ width: '100%', marginTop: 6 }} value={rp.username} onChange={(e) => setRp({ ...rp, username: e.target.value })}>
                      <option value="" disabled>Select an account…</option>
                      {localUsers.map((u) => (
                        <option key={u} value={u}>{u}{u.toLowerCase() === (device.logged_in_user || '').toLowerCase() ? ' (currently signed in)' : ''}</option>
                      ))}
                    </select>
                  ) : (
                    <input required style={{ width: '100%', marginTop: 6 }} value={rp.username} onChange={(e) => setRp({ ...rp, username: e.target.value })} placeholder="Account list not reported yet: type the name" />
                  )}
                </div>
                <div>
                  <label>New password (min 8 characters)</label>
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    <input
                      required minLength={8} maxLength={127} autoComplete="new-password"
                      type={rpShow ? 'text' : 'password'}
                      style={{ flex: 1 }} value={rp.newPassword}
                      onChange={(e) => setRp({ ...rp, newPassword: e.target.value })}
                    />
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRpShow((v) => !v)}>{rpShow ? 'Hide' : 'Show'}</button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={generatePassword}>Generate</button>
                  </div>
                </div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" checked={rp.mustChange} onChange={(e) => setRp({ ...rp, mustChange: e.target.checked })} />
                  Require the user to choose a new password at next sign-in
                </label>
                <div>
                  <label>Confirm with your MDM dashboard password</label>
                  <input required type="password" autoComplete="current-password" style={{ width: '100%', marginTop: 6 }} value={rp.adminPassword} onChange={(e) => setRp({ ...rp, adminPassword: e.target.value })} />
                </div>
                {rpError && (
                  <div style={{ color: 'var(--danger)', fontSize: 13, background: 'var(--danger-bg)', padding: '8px 12px', borderRadius: 6 }}>{rpError}</div>
                )}
                <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                  <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setModal(null)}>Cancel</button>
                  <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }} disabled={busy}>Reset password</button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {modal === 'restart' && (
        <ConfirmModal
          title="Restart this device?"
          body={<>Everyone signed in to <strong>{device.name}</strong> sees a warning, and the laptop restarts <strong>5 minutes</strong> later so they can save their work.</>}
          confirm="Restart in 5 minutes"
          busy={busy}
          onCancel={() => setModal(null)}
          onConfirm={() => runCommand('restart', undefined, 'Restart')}
        />
      )}

      {modal === 'lost' && (
        <div style={overlay} onClick={() => setModal(null)}>
          <div className="card" style={{ padding: 26, width: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Turn on lost mode</h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>
              Locks every session and shows this message on the Windows sign-in screen until you end lost mode. The laptop keeps reporting its approximate location.
            </p>
            <form onSubmit={(e) => { e.preventDefault(); runCommand('lost_mode_on', lost, 'Lost mode'); }} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label>Message on the sign-in screen</label>
                <textarea maxLength={300} rows={3} style={{ width: '100%', marginTop: 6 }} placeholder="This laptop belongs to Ellora EPC Pvt. Ltd. and has been reported lost." value={lost.message} onChange={(e) => setLost({ ...lost, message: e.target.value })} />
              </div>
              <div>
                <label>Contact (optional)</label>
                <input maxLength={100} style={{ width: '100%', marginTop: 6 }} placeholder="IT desk phone or email" value={lost.contact} onChange={(e) => setLost({ ...lost, contact: e.target.value })} />
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-danger" style={{ flex: 1, justifyContent: 'center' }} disabled={busy}>Turn on lost mode</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {modal === 'asset' && (
        <div style={overlay} onClick={() => setModal(null)}>
          <div className="card" style={{ padding: 26, width: 460 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>Asset record</h3>
            <form onSubmit={saveAsset} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div><label>Owner</label><input maxLength={100} style={{ width: '100%', marginTop: 6 }} value={asset.owner} onChange={(e) => setAsset({ ...asset, owner: e.target.value })} /></div>
              <div><label>Asset tag</label><input maxLength={60} style={{ width: '100%', marginTop: 6 }} value={asset.asset_tag} onChange={(e) => setAsset({ ...asset, asset_tag: e.target.value })} /></div>
              <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ flex: 1 }}><label>Purchase date</label><input type="date" style={{ width: '100%', marginTop: 6 }} value={asset.purchase_date} onChange={(e) => setAsset({ ...asset, purchase_date: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label>Warranty ends</label><input type="date" style={{ width: '100%', marginTop: 6 }} value={asset.warranty_end} onChange={(e) => setAsset({ ...asset, warranty_end: e.target.value })} /></div>
              </div>
              <div><label>Notes</label><textarea maxLength={1000} rows={3} style={{ width: '100%', marginTop: 6 }} value={asset.notes} onChange={(e) => setAsset({ ...asset, notes: e.target.value })} /></div>
              {asset.error && <p style={{ color: 'var(--danger)', fontSize: 13 }}>{asset.error}</p>}
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}>Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {modal === 'retire' && (
        <ConfirmModal
          title="Retire this device?"
          body={<>Management of <strong>{device.name}</strong> stops: pending commands are cancelled, open alerts are closed, and the agent removes itself on its next check-in. The record, history and asset details are kept.</>}
          confirm="Retire device"
          busy={busy}
          onCancel={() => setModal(null)}
          onConfirm={handleRetire}
        />
      )}

      {modal === 'delete' && (
        <ConfirmModal
          title="Delete this record permanently?"
          body={<>This erases <strong>{device.name}</strong> and all of its history, commands and events from Ellora MDM. It cannot be undone.</>}
          confirm="Delete permanently"
          busy={busy}
          onCancel={() => setModal(null)}
          onConfirm={handleDelete}
        />
      )}

      {modal === 'wipe' && (
        <div style={overlay} onClick={() => setModal(null)}>
          <div className="card" style={{ padding: 26, width: 460 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10, color: 'var(--danger)' }}>Wipe {device.name}?</h3>
            <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 14 }}>
              The laptop resets itself to factory settings using Windows' built-in remote wipe. <strong>Every file and account on it is erased and the agent is removed.</strong> This cannot be undone once the laptop receives it.
            </p>
            <form onSubmit={submitWipe} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label>Type the device name <strong>{device.name}</strong> to confirm</label>
                <input required autoComplete="off" style={{ width: '100%', marginTop: 6 }} value={wipe.confirmName} onChange={(e) => setWipe({ ...wipe, confirmName: e.target.value })} />
              </div>
              <div>
                <label>Your MDM dashboard password</label>
                <input required type="password" autoComplete="current-password" style={{ width: '100%', marginTop: 6 }} value={wipe.adminPassword} onChange={(e) => setWipe({ ...wipe, adminPassword: e.target.value })} />
              </div>
              {wipe.error && <div style={{ color: 'var(--danger)', fontSize: 13, background: 'var(--danger-bg)', padding: '8px 12px', borderRadius: 6 }}>{wipe.error}</div>}
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-danger" style={{ flex: 1, justifyContent: 'center' }} disabled={busy || wipe.confirmName.trim() !== device.name}>Wipe device</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function ConfirmModal({ title, body, confirm, busy, onCancel, onConfirm }: {
  title: string; body: React.ReactNode; confirm: string; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  return (
    <div style={overlay} onClick={onCancel}>
      <div className="card" style={{ padding: 26, width: 420 }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 10 }}>{title}</h3>
        <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 20 }}>{body}</p>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={onCancel}>Cancel</button>
          <button className="btn btn-danger" style={{ flex: 1, justifyContent: 'center' }} disabled={busy} onClick={onConfirm}>{confirm}</button>
        </div>
      </div>
    </div>
  );
}

function yesNo(v: boolean | null | undefined, yes: string, no: string) {
  return v === true ? yes : v === false ? no : 'Unknown';
}

function InfoRow({ label, value, mono, warn, ok, small }: { label: string; value: string; mono?: boolean; warn?: boolean; ok?: boolean | null; small?: boolean }) {
  const color = warn || ok === false ? 'var(--danger)' : ok === true ? 'var(--success)' : 'inherit';
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
      <span style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{label}</span>
      <span style={{ fontSize: small ? 12 : 14, fontWeight: 600, textAlign: 'right', color, fontFamily: mono ? 'monospace' : 'inherit', wordBreak: 'break-word' }}>{value}</span>
    </div>
  );
}

function CommandStatus({ status }: { status: string }) {
  const map: Record<string, string> = {
    pending: 'badge-warning',
    sent: 'badge-info',
    in_progress: 'badge-info',
    success: 'badge-success',
    failed: 'badge-danger',
    cancelled: 'badge-neutral',
    expired: 'badge-neutral'
  };
  return <span className={`badge ${map[status] || 'badge-neutral'}`}>{status.replace('_', ' ')}</span>;
}

function CommandResult({ result }: { result: string | null }) {
  if (!result) return <>—</>;
  try {
    const r = JSON.parse(result);
    if (r.log) {
      return (
        <details>
          <summary style={{ cursor: 'pointer' }}>{r.note || 'Agent log'}</summary>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto', fontSize: 11, marginTop: 6, color: 'var(--text)' }}>{r.log}</pre>
        </details>
      );
    }
    return <>{r.error || r.note || '—'}</>;
  } catch {
    return <>{result}</>;
  }
}

function EventLevel({ level }: { level: string }) {
  const map: Record<string, string> = {
    Critical: 'badge-danger',
    Error: 'badge-danger',
    Warning: 'badge-warning',
    Information: 'badge-neutral'
  };
  return <span className={`badge ${map[level] || 'badge-neutral'}`}>{level}</span>;
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return `${days}d ${hours}h`;
}
