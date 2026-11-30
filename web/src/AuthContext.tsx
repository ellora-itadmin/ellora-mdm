import React, { createContext, useContext, useState, useCallback, useEffect } from 'react';
import { api, setToken, getToken } from './api/client';

export type ModuleKey = 'dashboard' | 'devices' | 'policies' | 'alerts';
export type AccessLevel = 'none' | 'view' | 'manage';

export const MODULES: { key: ModuleKey; label: string; hint: string }[] = [
  { key: 'dashboard', label: 'Dashboard', hint: 'Fleet overview and totals' },
  { key: 'devices', label: 'Devices', hint: 'Inventory, logs, usage. Manage = lock, restart, wipe, reset password, delete, rollout' },
  { key: 'policies', label: 'Policies', hint: 'Manage = create, edit and delete policies' },
  { key: 'alerts', label: 'Alerts', hint: 'Manage = resolve alerts' }
];

interface User {
  id: number;
  email: string;
  name: string;
  role: 'super_admin' | 'user';
  permissions: Record<ModuleKey, AccessLevel>;
  must_change_password: boolean;
}

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  logout: () => void;
  can: (module: ModuleKey, level?: 'view' | 'manage') => boolean;
  isSuperAdmin: boolean;
  passwordChanged: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const RANK: Record<AccessLevel, number> = { none: 0, view: 1, manage: 2 };

function readStored(): User | null {
  try {
    const stored = localStorage.getItem('ellora_mdm_user');
    const u = stored ? JSON.parse(stored) : null;
    // Sessions saved before multi-user support have no role: force a fresh sign-in.
    return u && u.role ? u : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(readStored);
  const [loading, setLoading] = useState(false);

  const setUser = useCallback((u: User | null) => {
    setUserState(u);
    if (u) localStorage.setItem('ellora_mdm_user', JSON.stringify(u));
    else localStorage.removeItem('ellora_mdm_user');
  }, []);

  // Pick up access changes made by the super admin (and drop disabled users) on every page load.
  useEffect(() => {
    if (!getToken()) return;
    api.me().then((d) => setUser(d.user)).catch(() => { /* 401 is handled by the API client */ });
  }, [setUser]);

  const login = useCallback(async (email: string, password: string) => {
    setLoading(true);
    try {
      const data = await api.login(email, password);
      setToken(data.token);
      setUser(data.user);
      return data.user as User;
    } finally {
      setLoading(false);
    }
  }, [setUser]);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
  }, [setUser]);

  const can = useCallback((module: ModuleKey, level: 'view' | 'manage' = 'view') => {
    if (!user) return false;
    if (user.role === 'super_admin') return true;
    return RANK[user.permissions?.[module] || 'none'] >= RANK[level];
  }, [user]);

  const passwordChanged = useCallback(() => {
    if (user) setUser({ ...user, must_change_password: false });
  }, [user, setUser]);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, can, isSuperAdmin: user?.role === 'super_admin', passwordChanged }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export function isAuthenticated() {
  return !!getToken();
}
