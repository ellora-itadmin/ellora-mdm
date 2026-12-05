import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import Logo from './Logo';
import GlobalSearch from './GlobalSearch';
import { useAuth } from '../AuthContext';

const allNavItems: { to: string; label: string; end?: boolean; module?: string; superOnly?: boolean }[] = [
  { to: '/', label: 'Dashboard', end: true, module: 'dashboard.view' },
  { to: '/devices', label: 'Devices', module: 'devices.view' },
  { to: '/policies', label: 'Policies', module: 'policies.view' },
  { to: '/alerts', label: 'Alerts', module: 'alerts.view' },
  { to: '/users', label: 'Users', superOnly: true },
  { to: '/audit', label: 'Audit log', superOnly: true }
];

export default function Layout() {
  const { user, logout, can, isSuperAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const navItems = allNavItems.filter((i) => (i.superOnly ? isSuperAdmin : i.module ? can(i.module) : true));
  const initials = (user?.name || user?.email || '?').trim().slice(0, 1).toUpperCase();

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div className="top-band" />
      <header
        className="app-header"
        style={{ height: 76, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 32px', gap: 24, position: 'sticky', top: 0, zIndex: 30 }}
      >
        <GlobalSearch />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
            <div style={{ fontSize: 13, fontWeight: 500 }}>{user?.name}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{isSuperAdmin ? 'Super admin' : user?.email}</div>
          </div>
          <div
            aria-hidden
            style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--blue)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 13, fontWeight: 700, fontFamily: 'var(--font-display-sans)' }}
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
          {/* Brand logo: top-right, at least 120 px wide, links home (s.11, s.17) */}
          <Link to="/" aria-label="Ellora EPC - home" style={{ marginLeft: 16, display: 'block' }}>
            <Logo size={44} />
          </Link>
        </div>
      </header>

      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <aside
          className="sidebar"
          style={{ width: 216, flex: 'none', borderRight: '1px solid var(--mist)', padding: '24px 16px', background: 'var(--white)' }}
        >
          <div className="eyebrow" style={{ padding: '0 14px 12px' }}>Device management</div>
          <nav style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {navItems.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
                {item.label}
              </NavLink>
            ))}
          </nav>
        </aside>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <main style={{ flex: 1, padding: '40px 32px 56px', maxWidth: 1240, width: '100%', margin: '0 auto' }}>
            {/* keyed by route so each navigation replays the short entrance fade */}
            <div className="page" key={location.pathname}>
              <Outlet />
            </div>
          </main>
          <footer className="app-footer">
            <span>M/s Ellora EPC Private Limited &middot; Confidential</span>
            <span>One Ellora, We Commit, We Deliver</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
