import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';

export default function Login() {
  const { login, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const u = await login(email.trim(), password);
      navigate(u.must_change_password ? '/change-password' : '/');
    } catch (err: any) {
      setError(err.message || 'Login failed');
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', background: 'var(--white)' }}>
      <div className="hero login-hero" style={{ flex: 0.9, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: '64px 56px' }}>
        <div className="layers" />
        <div style={{ position: 'relative', maxWidth: 480 }}>
          <div style={{ fontFamily: 'var(--font-display-sans)', fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 16 }}>
            M/s Ellora EPC Pvt. Ltd.
          </div>
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: 40, lineHeight: 1.12, fontWeight: 700 }}>
            One Ellora, We Commit, We Deliver
          </div>
          <p style={{ marginTop: 20, fontSize: 15, lineHeight: 1.6, maxWidth: 400 }}>
            Device management for every laptop and workstation in the Ellora fleet.
          </p>
        </div>
      </div>
      <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 32 }}>
      {/* Brand logo top-right, 1.5X clear space preserved (s.06, s.11) */}
      <div style={{ position: 'absolute', top: 32, right: 40 }}>
        <Logo size={44} />
      </div>
      <div style={{ width: 360, animation: 'rise 0.35s ease-out both' }}>
        <div className="eyebrow" style={{ marginBottom: 10 }}>Device management</div>
        <h1 style={{ marginBottom: 8 }}>Sign in</h1>
        <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 28 }}>
          Use the account issued to you by the administrator.
        </p>
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label>Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              style={{ width: '100%', marginTop: 6 }}
              placeholder="admin@elloraepc.com"
            />
          </div>
          <div>
            <label>Password</label>
            <div style={{ position: 'relative', marginTop: 6 }}>
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="current-password"
                style={{ width: '100%', paddingRight: 42 }}
                placeholder="••••••••"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
                style={{
                  position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                  background: 'none', border: 'none', cursor: 'pointer', padding: 4,
                  color: 'var(--text-muted)', display: 'flex'
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {showPassword ? (
                    <>
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </>
                  ) : (
                    <>
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </>
                  )}
                </svg>
              </button>
            </div>
          </div>
          {error && (
            <div style={{ color: 'var(--danger)', fontSize: 13, background: 'var(--danger-bg)', padding: '8px 12px', borderRadius: 8 }}>
              {error}
            </div>
          )}
          <button type="submit" className="btn btn-primary" disabled={loading} style={{ marginTop: 8, justifyContent: 'center' }}>
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 24 }}>
          <Link to="/privacy">Privacy notice</Link>: what Ellora MDM collects from company laptops.
        </p>
      </div>
      </div>
      <style>{`@media (max-width: 860px){ .login-hero{ display:none !important; } }`}</style>
    </div>
  );
}
