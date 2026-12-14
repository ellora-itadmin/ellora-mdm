const API_BASE = `${import.meta.env.VITE_API_URL || ''}/api`;
const TOKEN_KEY = 'ellora_mdm_token';

let authToken: string | null = localStorage.getItem(TOKEN_KEY);

export function setToken(token: string | null) {
  authToken = token;
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getToken() {
  return authToken;
}

// Sign-in tokens last one hour and are renewed in the background while the dashboard is in use,
// up to 12 hours after signing in (security audit #14).
function tokenExpiry(token: string | null): number {
  if (!token) return 0;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return (payload.exp || 0) * 1000;
  } catch {
    return 0;
  }
}

let refreshing: Promise<void> | null = null;

async function refreshIfNeeded() {
  if (!authToken || refreshing) return refreshing ?? undefined;
  const msLeft = tokenExpiry(authToken) - Date.now();
  if (msLeft > 10 * 60 * 1000 || msLeft <= 0) return;
  refreshing = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${authToken}` } });
      if (res.ok) {
        const data = await res.json();
        if (data.token) setToken(data.token);
      }
    } catch {
      /* the next request will report the problem */
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

function goTo(path: string) {
  if (window.location.pathname !== path) window.location.href = path;
}

async function request(path: string, options: RequestInit = {}) {
  if (path !== '/auth/login' && path !== '/auth/refresh') await refreshIfNeeded();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined)
  };
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  // A 401 on the login call itself just means wrong credentials: show the server's message instead
  // of treating it as an expired session.
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    localStorage.removeItem('ellora_mdm_user');
    goTo('/login');
    throw new Error('Your session has ended. Please sign in again.');
  }
  if (res.status === 403 && data.code === 'password_change_required') {
    goTo('/change-password');
    throw new Error(data.error);
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed: ${res.status}`);
  }
  return data;
}

// Ends a session on the server with the token it was given (the local copy is already cleared).
export function revokeSession(token: string) {
  fetch(`${API_BASE}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => { /* offline */ });
}

const post = (path: string, body?: unknown) =>
  request(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  login: (email: string, password: string) => post('/auth/login', { email, password }),
  logout: () => post('/auth/logout'),
  me: () => request('/auth/me'),
  changePassword: async (current_password: string, new_password: string) => {
    const data = await post('/auth/change-password', { current_password, new_password });
    if (data.token) setToken(data.token);
    return data;
  },

  getUsers: () => request('/users'),
  getAudit: (params: Record<string, string> = {}) => request(`/audit?${new URLSearchParams(params).toString()}`),
  getPermissionCatalog: () => request('/users/catalog'),
  createUser: (payload: any) => post('/users', payload),
  updateUser: (id: number, payload: any) => request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteUser: (id: number) => request(`/users/${id}`, { method: 'DELETE' }),

  getOverview: () => request('/devices/stats/overview'),
  getDevices: (params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/devices${qs ? `?${qs}` : ''}`);
  },
  getDevice: (id: string | number) => request(`/devices/${id}`),
  getEvents: (id: string | number, level: 'critical' | 'error' | 'all') => request(`/devices/${id}/events?level=${level}`),
  getUsage: (id: string | number, from: string, to: string, user?: string) =>
    request(`/devices/${id}/usage?from=${from}&to=${to}${user ? `&user=${encodeURIComponent(user)}` : ''}`),
  createDevice: (payload: any) => post('/devices', payload),
  updateDevice: (id: string | number, payload: Record<string, string | null>) =>
    request(`/devices/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  updateDeviceOwner: (id: string | number, owner: string) =>
    request(`/devices/${id}`, { method: 'PUT', body: JSON.stringify({ owner }) }),
  reissueEnrollmentCode: (id: string | number) => post(`/devices/${id}/enrollment-code`),
  retireDevice: (id: string | number) => post(`/devices/${id}/retire`),
  deleteDevice: (id: string | number) => request(`/devices/${id}`, { method: 'DELETE' }),

  getEnrollmentKeys: () => request('/devices/enrollment-keys'),
  createEnrollmentKey: (label: string, days: number) => post('/devices/enrollment-keys', { label, days }),
  revokeEnrollmentKey: (id: number) => post(`/devices/enrollment-keys/${id}/revoke`),

  // The update location is fixed on the server and inside the agent; only the version and the
  // devices (pilot ring or everyone) are chosen here.
  rolloutUpdate: (targetVersion: string, deviceIds?: number[]) =>
    post('/devices/rollout-update', { target_version: targetVersion, device_ids: deviceIds }),
  cancelRollout: () => post('/devices/rollout-update/cancel'),
  getRolloutStatus: () => request('/devices/rollout-update/status'),
  getPublishedAgent: async (): Promise<{ version: string; total_size: number } | null> => {
    try {
      const res = await fetch('/agent-update/manifest.json', { cache: 'no-store' });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  },

  sendCommand: (deviceId: string | number, type: string, payload?: any, extra: { admin_password?: string; confirm_name?: string } = {}) =>
    post(`/devices/${deviceId}/commands`, { type, payload, ...extra }),
  getCommands: (deviceId: string | number) => request(`/devices/${deviceId}/commands`),
  cancelCommand: (deviceId: string | number, commandId: number) => post(`/devices/${deviceId}/commands/${commandId}/cancel`),
  assignPolicy: (deviceId: string | number, policyId: string | number) => post(`/devices/${deviceId}/policies/${policyId}`),
  unassignPolicy: (deviceId: string | number, policyId: string | number) =>
    request(`/devices/${deviceId}/policies/${policyId}`, { method: 'DELETE' }),

  getPolicies: () => request('/policies'),
  getPolicy: (id: string | number) => request(`/policies/${id}`),
  createPolicy: (payload: any) => post('/policies', payload),
  updatePolicy: (id: string | number, payload: any) =>
    request(`/policies/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deletePolicy: (id: string | number) => request(`/policies/${id}`, { method: 'DELETE' }),

  getAlerts: (resolved?: boolean) =>
    request(`/alerts${resolved !== undefined ? `?resolved=${resolved}` : ''}`),
  resolveAlert: (id: string | number) => post(`/alerts/${id}/resolve`)
};
