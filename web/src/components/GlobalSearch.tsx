import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../AuthContext';

type Hit = { key: string; label: string; hint: string; to: string };

const PAGES: { label: string; to: string; module?: string; superOnly?: boolean }[] = [
  { label: 'Dashboard', to: '/', module: 'dashboard.view' },
  { label: 'Devices', to: '/devices', module: 'devices.view' },
  { label: 'Policies', to: '/policies', module: 'policies.view' },
  { label: 'Alerts', to: '/alerts', module: 'alerts.view' },
  { label: 'Users', to: '/users', superOnly: true },
  { label: 'Audit Log', to: '/audit', superOnly: true }
];

// Airbnb-style pill search. Press "/" or Ctrl/Cmd+K anywhere to focus it.
export default function GlobalSearch() {
  const { can, isSuperAdmin } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<any[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const loaded = useRef(false);

  function ensureLoaded() {
    if (loaded.current || !can('devices.view')) return;
    loaded.current = true;
    api.getDevices().then((d) => setDevices(d.devices || [])).catch(() => { loaded.current = false; });
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const typing = /input|textarea|select/i.test((e.target as HTMLElement)?.tagName || '');
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    }
    function onClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, []);

  const hits: Hit[] = useMemo(() => {
    const term = q.trim().toLowerCase();
    const pages = PAGES.filter((p) => (p.superOnly ? isSuperAdmin : p.module ? can(p.module) : true))
      .filter((p) => !term || p.label.toLowerCase().includes(term))
      .map((p) => ({ key: 'p' + p.to, label: p.label, hint: 'Go to page', to: p.to }));
    const devs = term
      ? devices
          .filter((d) => [d.name, d.owner, d.serial_number, d.os_version].some((v) => String(v || '').toLowerCase().includes(term)))
          .slice(0, 6)
          .map((d) => ({ key: 'd' + d.id, label: d.name, hint: d.owner ? `Device · ${d.owner}` : 'Device', to: `/devices/${d.id}` }))
      : [];
    return [...devs, ...pages].slice(0, 9);
  }, [q, devices, can, isSuperAdmin]);

  useEffect(() => setActive(0), [q]);

  function go(h?: Hit) {
    if (!h) return;
    navigate(h.to);
    setOpen(false);
    setQ('');
    inputRef.current?.blur();
  }

  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <div className="search-pill">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ color: 'var(--text-muted)', flex: 'none' }}>
          <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
        </svg>
        <input
          ref={inputRef}
          value={q}
          placeholder="Search devices, owners, pages"
          aria-label="Search"
          onFocus={() => { ensureLoaded(); setOpen(true); }}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === 'Enter') go(hits[active]);
            else if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); }
          }}
        />
        <kbd>/</kbd>
        <span className="search-go" aria-hidden>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        </span>
      </div>
      {open && hits.length > 0 && (
        <div className="search-results" role="listbox">
          {hits.map((h, i) => (
            <div
              key={h.key}
              role="option"
              aria-selected={i === active}
              className={`search-item${i === active ? ' active' : ''}`}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); go(h); }}
            >
              <span style={{ fontWeight: 500 }}>{h.label}</span>
              <small>{h.hint}</small>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
