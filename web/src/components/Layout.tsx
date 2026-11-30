import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Logo from './Logo';
import GlobalSearch from './GlobalSearch';
import { useAuth } from '../AuthContext';

const allNavItems: { to: string; label: string; end?: boolean; module?: string; superOnly?: boolean }[] = [
  { to: '/', label: 'Dashboard', end: true, module: 'dashboard.view' },
  { to: '/devices', label: 'Devices', module: 'devices.view' },
  { to: '/policies', label: 'Policies', module: 'policies.view' },
  { to: '/alerts', label: 'Alerts', module: 'alerts.view' },
  { to: '/users', label: 'Users', superOnly: true },
  { to: '/audit', label: 'Audit Log', superOnly: true }
];

export default function Layout() {
  const { user, logout, can, isSuperAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const navItems = allNavItems.filter((i) => (i.superOnly ? isSuperAdmin : i.module ? can(i.module) : true));
  const initials = (user?.name || user?.email || '?').trim().slice(0, 1).toUpperCase();

  return (
    <div style={{ display: 'flex', minHeight: '100vh' }}>
      <aside
        className="sidebar"
        style={{
          width: 224,
          flex: 'none',
          background: 'var(--surface)',
          borderRight: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          padding: '22px 16px',
          position: 'sticky',
          top: 0,
          height: '100vh'
        }}
      >
        <div style={{ padding: '0 6px 28px' }}>
          <Logo size={24} />
        </div>
        <nav style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 9 }}>
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div style={{ marginTop: 'auto', padding: '0 6px', fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 14, color: 'var(--text)' }}>Ellora EPC Pvt. Ltd.</div>
          Device management
        </div>
      </aside>

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header
          style={{
            height: 64,
            position: 'sticky',
            top: 0,
            zIndex: 30,
            borderBottom: '1px solid var(--border)',
            background: 'rgba(247, 244, 238, 0.82)',
            backdropFilter: 'saturate(180%) blur(14px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 32px',
            gap: 16
          }}
        >
          <GlobalSearch />
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{user?.name}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{isSuperAdmin ? 'Super admin' : user?.email}</div>
            </div>
            <div
              aria-hidden
              style={{
                width: 32, height: 32, borderRadius: '50%', background: 'var(--accent)', color: '#fff',
                display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 600
              }}
            >
              {initials}
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => navigate('/change-password')}>Password</button>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => {
                logout();
                navigate('/login');
              }}
            >
              Sign out
            </button>
          </div>
        </header>
        <main style={{ flex: 1, padding: '40px 32px 64px', maxWidth: 1240, width: '100%', margin: '0 auto' }}>
          {/* keyed by route so each navigation replays the entrance animation */}
          <div className="page" key={location.pathname}>
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
