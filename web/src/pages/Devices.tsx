import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { StatusBadge, ComplianceBadge, PlatformBadge } from '../components/StatusBadge';
import { formatIST, daysSince } from '../utils/formatDate';
import { useAuth } from '../AuthContext';

const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(27,40,73,0.4)', display: 'flex',
  alignItems: 'center', justifyContent: 'center', zIndex: 50
};

export default function Devices() {
  const navigate = useNavigate();
  const { can, isSuperAdmin } = useAuth();
  const [editOwner, setEditOwner] = useState<{ id: number; name: string; owner: string } | null>(null);
  const [ownerError, setOwnerError] = useState('');
  const [devices, setDevices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState('');
  const [status, setStatus] = useState('');
  const [compliance, setCompliance] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [newDevice, setNewDevice] = useState({ name: '', platform: 'windows', owner: '' });
  const [createdInfo, setCreatedInfo] = useState<any>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The version published at /agent-update is the single source of truth for "outdated".
  const [published, setPublished] = useState<string | null>(null);
  const [showRollout, setShowRollout] = useState(false);
  const [ring, setRing] = useState<'pilot' | 'all'>('pilot');
  const [pilotIds, setPilotIds] = useState<number[]>([]);
  const [rollingOut, setRollingOut] = useState(false);

  const [showKeys, setShowKeys] = useState(false);
  const [keys, setKeys] = useState<any[]>([]);
  const [newKey, setNewKey] = useState({ label: '', days: 7 });
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [keyError, setKeyError] = useState('');

  function load() {
    setLoading(true);
    const params: Record<string, string> = {};
    if (q) params.q = q;
    if (platform) params.platform = platform;
    if (compliance) params.compliance = compliance;
    if (status && status !== 'silent') params.status = status; // 'silent' is a client-side view
    api.getDevices(params).then((d) => setDevices(d.devices)).finally(() => setLoading(false));
  }

  useEffect(load, [platform, status, compliance]);
  useEffect(() => { api.getPublishedAgent().then((m) => setPublished(m?.version ?? null)); }, []);

  const isSilent = (d: any) => !['pending', 'retired', 'wiped'].includes(d.status) && d.last_checkin && (daysSince(d.last_checkin) ?? 0) >= 2;
  const silentDevices = devices.filter(isSilent);
  const shown = status === 'silent' ? silentDevices : devices;
  const outdated = devices.filter((d) => d.platform === 'windows' && d.enrolled && !['retired', 'wiped', 'pending'].includes(d.status) && published && d.agent_version !== published);

  async function saveOwner(e: React.FormEvent) {
    e.preventDefault();
    if (!editOwner) return;
    setOwnerError('');
    try {
      await api.updateDeviceOwner(editOwner.id, editOwner.owner);
      setEditOwner(null);
      load();
    } catch (err: any) {
      setOwnerError(err.message);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const res = await api.createDevice(newDevice);
    setCreatedInfo(res.device);
    setNewDevice({ name: '', platform: 'windows', owner: '' });
    load();
  }

  async function handleRetire(e: React.MouseEvent, id: number, name: string) {
    e.stopPropagation();
    if (!confirm(`Retire "${name}"?\n\nManagement stops, its agent removes itself on its next check-in, and pending commands are cancelled. The record and its history are kept.`)) return;
    try {
      await api.retireDevice(id);
      setNotice(`${name} was retired.`);
      load();
    } catch (err: any) {
      setNotice(err.message);
    }
  }

  async function handleRollout() {
    if (!published) return;
    const ids = ring === 'pilot' ? pilotIds : undefined;
    if (ring === 'pilot' && pilotIds.length === 0) return;
    setRollingOut(true);
    try {
      const res = await api.rolloutUpdate(published, ids);
      setNotice(`Update ${published} queued on ${res.queued} device(s)${ring === 'pilot' ? ' (pilot ring)' : ''}. Each laptop verifies the signed build before installing it, and puts the old one back if the new one does not start.`);
      setShowRollout(false);
      setPilotIds([]);
      load();
    } catch (err: any) {
      setNotice(`Rollout failed: ${err.message}`);
    } finally {
      setRollingOut(false);
    }
  }

  async function pauseRollout() {
    if (!confirm('Cancel every update that devices have not picked up yet?')) return;
    const res = await api.cancelRollout();
    setNotice(`Rollout paused: ${res.cancelled} queued update(s) cancelled.`);
  }

  function openKeys() {
    setShowKeys(true);
    setCreatedKey(null);
    setKeyError('');
    api.getEnrollmentKeys().then((d) => setKeys(d.keys)).catch((e) => setKeyError(e.message));
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    setKeyError('');
    try {
      const res = await api.createEnrollmentKey(newKey.label, Number(newKey.days));
      setCreatedKey(res.key);
      setNewKey({ label: '', days: 7 });
      api.getEnrollmentKeys().then((d) => setKeys(d.keys));
    } catch (err: any) {
      setKeyError(err.message);
    }
  }

  async function revokeKey(id: number) {
    if (!confirm('Revoke this key? Laptops already enrolled with it are not affected.')) return;
    await api.revokeEnrollmentKey(id);
    api.getEnrollmentKeys().then((d) => setKeys(d.keys));
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>Devices</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
            {devices.length} device(s){published ? ` · published agent ${published}` : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {isSuperAdmin && outdated.length > 0 && (
            <button className="btn btn-secondary" onClick={() => { setRing('pilot'); setPilotIds([]); setShowRollout(true); }}>
              Roll out update ({outdated.length} outdated)
            </button>
          )}
          {can('devices.add') && <button className="btn btn-secondary" onClick={openKeys}>Enrollment keys</button>}
          {can('devices.add') && <button className="btn btn-primary" onClick={() => setShowAdd(true)}>+ Add device</button>}
        </div>
      </div>

      {silentDevices.length > 0 && status !== 'silent' && (
        <div className="card" style={{ padding: '10px 16px', marginBottom: 16, fontSize: 13, borderLeft: '4px solid var(--danger)' }}>
          {silentDevices.length} device(s) have not contacted the server for 2+ days. Their agent is not running, so the dashboard cannot
          reach them.{' '}
          <a href="#" onClick={(e) => { e.preventDefault(); setStatus('silent'); }}>Show them</a>
        </div>
      )}

      {notice && (
        <div className="card" style={{ padding: '10px 16px', marginBottom: 16, fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 12 }}>
          <span>{notice}</span>
          <span style={{ display: 'flex', gap: 8 }}>
            {isSuperAdmin && notice.startsWith('Update ') && <button className="btn btn-sm btn-secondary" onClick={pauseRollout}>Pause rollout</button>}
            <button className="btn btn-sm btn-secondary" onClick={() => setNotice(null)}>Dismiss</button>
          </span>
        </div>
      )}

      <div className="card" style={{ padding: 16, marginBottom: 16, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <input
          placeholder="Search name, serial, owner, asset tag, user…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && load()}
          style={{ flex: 1, minWidth: 200 }}
        />
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="">All platforms</option>
          <option value="windows">Windows</option>
          <option value="macos">macOS</option>
          <option value="android">Android</option>
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
          <option value="pending">Pending</option>
          <option value="silent">Silent 2+ days (needs action)</option>
          <option value="retired">Retired</option>
          <option value="wiped">Wiped</option>
        </select>
        <select value={compliance} onChange={(e) => setCompliance(e.target.value)}>
          <option value="">All compliance</option>
          <option value="compliant">Compliant</option>
          <option value="non_compliant">Non-compliant</option>
          <option value="unknown">Unknown</option>
        </select>
        <button className="btn btn-secondary" onClick={load}>Search</button>
      </div>

      <div className="card" style={{ overflow: 'hidden' }}>
        {loading ? (
          <p style={{ padding: 20, color: 'var(--text-muted)' }}>Loading…</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Platform</th>
                <th>Status</th>
                <th>Compliance</th>
                <th>Owner</th>
                <th>Last check-in</th>
                <th>Agent</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => {
                const upToDate = !published || d.agent_version === published;
                const silentDays = isSilent(d) ? daysSince(d.last_checkin) : null;
                const lowDisk = d.disk_total_gb > 0 && d.disk_free_gb / d.disk_total_gb < 0.1;
                return (
                  <tr key={d.id} onClick={() => navigate(`/devices/${d.id}`)}>
                    <td style={{ fontWeight: 600 }}>
                      {d.name}
                      {d.lost_mode && <span className="badge badge-danger" style={{ marginLeft: 8 }}>Lost mode</span>}
                      {d.asset_tag && <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>{d.asset_tag}</div>}
                    </td>
                    <td><PlatformBadge platform={d.platform} /></td>
                    <td><StatusBadge status={d.status} /></td>
                    <td title={Array.isArray(d.compliance_reasons) ? d.compliance_reasons.join('\n') : ''}>
                      <ComplianceBadge compliance={d.compliance} />
                      {lowDisk && <div style={{ color: 'var(--warning)', fontSize: 12 }}>Low disk</div>}
                    </td>
                    <td>{d.owner || '—'}</td>
                    <td>
                      {formatIST(d.last_checkin, 'Never')}
                      {silentDays !== null && (
                        <div style={{ color: 'var(--danger)', fontSize: 12, fontWeight: 600 }}>
                          Silent for {silentDays} days{upToDate ? '' : ' - agent never updated; run the new EXE once as administrator'}
                        </div>
                      )}
                    </td>
                    <td style={{ color: upToDate ? 'var(--text-muted)' : 'var(--warning)', fontSize: 12 }}>
                      {d.agent_version || '—'}{!upToDate && d.agent_version ? ' (outdated)' : ''}
                      {d.agent_elevated === 0 ? ' · not admin' : ''}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {can('devices.edit') && (
                          <button className="btn btn-sm btn-secondary" onClick={(e) => { e.stopPropagation(); setOwnerError(''); setEditOwner({ id: d.id, name: d.name, owner: d.owner || '' }); }}>Edit</button>
                        )}
                        {can('devices.delete') && d.status !== 'retired' && (
                          <button className="btn btn-sm btn-secondary" onClick={(e) => handleRetire(e, d.id, d.name)}>Retire</button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>No devices found.</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {editOwner && (
        <div style={overlay} onClick={() => setEditOwner(null)}>
          <div className="card" style={{ padding: 26, width: 400 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Edit owner name</h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>Device: {editOwner.name}. Changes are kept in the owner history.</p>
            <form onSubmit={saveOwner} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label>Owner / user name</label>
                <input autoFocus maxLength={100} style={{ width: '100%', marginTop: 6 }} value={editOwner.owner} onChange={(e) => setEditOwner({ ...editOwner, owner: e.target.value })} />
              </div>
              {ownerError && <p style={{ color: 'var(--danger)', fontSize: 13 }}>{ownerError}</p>}
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setEditOwner(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}>Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showRollout && published && (
        <div style={overlay} onClick={() => setShowRollout(false)}>
          <div className="card" style={{ padding: 26, width: 520, maxHeight: '85vh', overflow: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Roll out agent {published}</h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>
              Laptops download the build from the fixed Ellora location, check its signature, install it, and restore the
              previous build automatically if the new one does not report in within 5 minutes. Start with a few pilot
              devices, check they come back healthy, then roll out to everyone.
            </p>
            <div style={{ display: 'flex', gap: 16, marginBottom: 12, fontSize: 14 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="radio" checked={ring === 'pilot'} onChange={() => setRing('pilot')} /> Pilot devices
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="radio" checked={ring === 'all'} onChange={() => setRing('all')} /> All {outdated.length} outdated devices
              </label>
            </div>
            {ring === 'pilot' && (
              <div style={{ border: '1px solid var(--border)', borderRadius: 6, maxHeight: 260, overflow: 'auto', marginBottom: 14 }}>
                {outdated.map((d) => (
                  <label key={d.id} style={{ display: 'flex', gap: 10, padding: '8px 12px', fontSize: 13, alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
                    <input
                      type="checkbox"
                      checked={pilotIds.includes(d.id)}
                      onChange={(e) => setPilotIds(e.target.checked ? [...pilotIds, d.id] : pilotIds.filter((x) => x !== d.id))}
                    />
                    <span style={{ fontWeight: 600 }}>{d.name}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{d.owner || ''}</span>
                    <span style={{ marginLeft: 'auto' }}><StatusBadge status={d.status} /></span>
                  </label>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setShowRollout(false)}>Cancel</button>
              <button
                className="btn btn-primary"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={rollingOut || (ring === 'pilot' && pilotIds.length === 0)}
                onClick={handleRollout}
              >
                {rollingOut ? 'Queuing…' : ring === 'pilot' ? `Update ${pilotIds.length} pilot device(s)` : `Update all ${outdated.length}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {showKeys && (
        <div style={overlay} onClick={() => setShowKeys(false)}>
          <div className="card" style={{ padding: 26, width: 560, maxHeight: '85vh', overflow: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Company enrollment keys</h3>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14 }}>
              One key enrolls many laptops, for silent installs:
              <code style={{ display: 'block', marginTop: 6 }}>ElloraMdmAgent.exe --enroll EK-XXXXX-…</code>
              Each laptop appears with its own name. Keys expire, and can be revoked at any time.
            </p>
            {createdKey && (
              <div className="card" style={{ padding: 12, background: 'var(--bg)', marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>Copy it now: it is not shown again.</div>
                <div style={{ fontFamily: 'monospace', fontSize: 15, wordBreak: 'break-all' }}>{createdKey}</div>
              </div>
            )}
            <form onSubmit={createKey} style={{ display: 'flex', gap: 10, marginBottom: 14, alignItems: 'flex-end' }}>
              <div style={{ flex: 1 }}>
                <label>Label</label>
                <input required maxLength={80} placeholder="e.g. Pune office rollout" style={{ width: '100%', marginTop: 6 }} value={newKey.label} onChange={(e) => setNewKey({ ...newKey, label: e.target.value })} />
              </div>
              <div style={{ width: 110 }}>
                <label>Valid (days)</label>
                <input type="number" min={1} max={30} style={{ width: '100%', marginTop: 6 }} value={newKey.days} onChange={(e) => setNewKey({ ...newKey, days: Number(e.target.value) })} />
              </div>
              <button type="submit" className="btn btn-primary">Create key</button>
            </form>
            {keyError && <p style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 10 }}>{keyError}</p>}
            <table>
              <thead><tr><th>Label</th><th>Ends with</th><th>Expires</th><th>Uses</th><th></th></tr></thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>{k.label}</td>
                    <td style={{ fontFamily: 'monospace' }}>…{k.key_hint}</td>
                    <td>{k.revoked ? <span className="badge badge-neutral">Revoked</span> : formatIST(k.expires_at)}</td>
                    <td>{k.uses}</td>
                    <td>{!k.revoked && <button className="btn btn-sm btn-secondary" onClick={() => revokeKey(k.id)}>Revoke</button>}</td>
                  </tr>
                ))}
                {keys.length === 0 && <tr><td colSpan={5} style={{ color: 'var(--text-muted)', textAlign: 'center' }}>No keys yet.</td></tr>}
              </tbody>
            </table>
            <button className="btn btn-secondary" style={{ width: '100%', justifyContent: 'center', marginTop: 14 }} onClick={() => setShowKeys(false)}>Close</button>
          </div>
        </div>
      )}

      {showAdd && (
        <div style={overlay} onClick={() => { setShowAdd(false); setCreatedInfo(null); }}>
          <div className="card" style={{ padding: 26, width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>Add device</h3>
            {createdInfo ? (
              <div>
                <p style={{ fontSize: 14, marginBottom: 10 }}>
                  Device created. Enter this one-time code in the agent setup on the laptop:
                </p>
                <div className="card" style={{ padding: 12, background: 'var(--bg)', fontFamily: 'monospace', fontSize: 18, letterSpacing: 2, textAlign: 'center', marginBottom: 8 }}>
                  {createdInfo.enrollment_code}
                </div>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 16 }}>
                  It works once and expires {formatIST(createdInfo.enrollment_expires_at)}.
                </p>
                <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => { setShowAdd(false); setCreatedInfo(null); }}>
                  Done
                </button>
              </div>
            ) : (
              <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <label>Device name</label>
                  <input required maxLength={100} style={{ width: '100%', marginTop: 6 }} value={newDevice.name} onChange={(e) => setNewDevice({ ...newDevice, name: e.target.value })} />
                </div>
                <div>
                  <label>Platform</label>
                  <select style={{ width: '100%', marginTop: 6 }} value={newDevice.platform} onChange={(e) => setNewDevice({ ...newDevice, platform: e.target.value })}>
                    <option value="windows">Windows</option>
                    <option value="macos">macOS</option>
                    <option value="android">Android</option>
                  </select>
                </div>
                <div>
                  <label>Owner / Department</label>
                  <input maxLength={100} style={{ width: '100%', marginTop: 6 }} value={newDevice.owner} onChange={(e) => setNewDevice({ ...newDevice, owner: e.target.value })} />
                </div>
                <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
                  <button type="button" className="btn btn-secondary" style={{ flex: 1, justifyContent: 'center' }} onClick={() => setShowAdd(false)}>Cancel</button>
                  <button type="submit" className="btn btn-primary" style={{ flex: 1, justifyContent: 'center' }}>Create</button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
