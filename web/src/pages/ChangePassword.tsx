import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';

export default function ChangePassword() {
  const { user, passwordChanged, logout } = useAuth();
  const navigate = useNavigate();
  const forced = !!user?.must_change_password;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (next !== confirm) { setError('The new passwords do not match'); return; }
    setBusy(true);
    try {
      await api.changePassword(current, next);
      passwordChanged();
      setDone(true);
      setTimeout(() => navigate('/'), 800);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
      <div className="card" style={{ padding: 32, width: 400 }}>
        <div style={{ marginBottom: 20, display: 'flex', justifyContent: 'center' }}><Logo size={40} /></div>
        <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 4 }}>{forced ? 'Set a new password' : 'Change password'}</h1>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 18 }}>
          {forced ? 'Your administrator gave you a temporary password. Choose your own to continue.' : 'Use at least 8 characters.'}
        </p>
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label>{forced ? 'Temporary password' : 'Current password'}</label>
            <input required type="password" autoComplete="current-password" style={{ width: '100%', marginTop: 6 }} value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div>
            <label>New password</label>
            <input required minLength={8} type="password" autoComplete="new-password" style={{ width: '100%', marginTop: 6 }} value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <div>
            <label>Confirm new password</label>
            <input required minLength={8} type="password" autoComplete="new-password" style={{ width: '100%', marginTop: 6 }} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          {error && <p style={{ color: 'var(--danger)', fontSize: 13 }}>{error}</p>}
          {done && <p style={{ color: 'var(--success)', fontSize: 13 }}>Password changed.</p>}
          <button type="submit" className="btn btn-primary" style={{ justifyContent: 'center' }} disabled={busy || done}>Save password</button>
          {forced ? (
            <button type="button" className="btn btn-secondary" style={{ justifyContent: 'center' }} onClick={() => { logout(); navigate('/login'); }}>Sign out</button>
          ) : (
            <button type="button" className="btn btn-secondary" style={{ justifyContent: 'center' }} onClick={() => navigate('/')}>Cancel</button>
          )}
        </form>
      </div>
    </div>
  );
}
