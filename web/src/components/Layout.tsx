import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [openAlerts, setOpenAlerts] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const pageTitle =
    location.pathname === '/' ? 'Dashboard'
    : location.pathname.startsWith('/devices/') ? 'Device details'
    : allNavItems.find((i) => i.to !== '/' && location.pathname.startsWith(i.to))?.label || 'Dashboard';

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setMenuOpen(false); }
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, []);

  // Open-alert count for the bell; refreshes on navigation. Silent if the user lacks access.
  useEffect(() => {
    if (!can('alerts.view')) return;
    api.getAlerts(false).then((d) => setOpenAlerts((d.alerts || []).length)).catch(() => setOpenAlerts(0));
  }, [location.pathname]);

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div className="top-band" />
      <header
        className="app-header"
        style={{ height: 76, display: 'flex', alignItems: 'center', padding: '0 32px', gap: 24, position: 'sticky', top: 0, zIndex: 30 }}
      >
        <div className="hdr-title">
          <span className="eyebrow">Device management</span>
          <span className="name">{pageTitle}</span>
        </div>
        <div style={{ flex: 1, display: 'flex', justifyContent: 'center', minWidth: 0 }}>
          <GlobalSearch />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          {can('alerts.view') && (
            <button className="icon-btn" aria-label={`Alerts${openAlerts ? `, ${openAlerts} open` : ''}`} title="Open alerts" onClick={() => navigate('/alerts')}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" />
              </svg>
              {openAlerts > 0 && <span className="count">{openAlerts > 99 ? '99+' : openAlerts}</span>}
            </button>
          )}
          <span className="hdr-sep" />
          <div ref={menuRef} style={{ position: 'relative' }}>
            <button className="user-chip" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              <span className="avatar" aria-hidden>{initials}</span>
              <span style={{ textAlign: 'left', lineHeight: 1.2 }}>
                <span style={{ display: 'block', fontSize: 13, fontWeight: 500 }}>{user?.name}</span>
                <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-muted)' }}>{isSuperAdmin ? 'Super admin' : 'Team member'}</span>
              </span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--blue)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            {menuOpen && (
              <div className="menu" role="menu">
                <div className="menu-head">
                  <div style={{ fontWeight: 500, fontSize: 14 }}>{user?.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', wordBreak: 'break-all' }}>{user?.email}</div>
                </div>
                <button className="menu-item" role="menuitem" onClick={() => { setMenuOpen(false); navigate('/change-password'); }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>
                  Change password
                </button>
                <button className="menu-item danger" role="menuitem" onClick={() => { logout(); navigate('/login'); }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" /></svg>
                  Sign out
                </button>
              </div>
            )}
          </div>
          <span className="hdr-sep" />
          {/* Brand logo: top-right, at least 120 px wide, links home (s.11, s.17) */}
          <Link to="/" aria-label="Ellora EPC - home" style={{ display: 'block' }}>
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
            <span>M/s Ellora EPC Private Limited &middot; Confidential &middot; <Link to="/privacy">Privacy notice</Link></span>
            <span>One Ellora, We Commit, We Deliver</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
