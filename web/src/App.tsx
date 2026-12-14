import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './AuthContext';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Devices from './pages/Devices';
import DeviceDetail from './pages/DeviceDetail';
import Policies from './pages/Policies';
import Alerts from './pages/Alerts';
import Users from './pages/Users';
import AuditLog from './pages/AuditLog';
import ChangePassword from './pages/ChangePassword';
import Privacy from './pages/Privacy';

const MODULE_PATHS: { key: string; path: string }[] = [
  { key: 'dashboard.view', path: '/' },
  { key: 'devices.view', path: '/devices' },
  { key: 'policies.view', path: '/policies' },
  { key: 'alerts.view', path: '/alerts' }
];

function PrivateRoute({ children }: { children: JSX.Element }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.must_change_password) return <Navigate to="/change-password" replace />;
  return children;
}

// Shows a page only to users with access to its module; otherwise sends them to their first allowed page.
function ModuleRoute({ module, children }: { module: string; children: JSX.Element }) {
  const { can } = useAuth();
  if (can(module)) return children;
  const first = MODULE_PATHS.find((m) => can(m.key));
  if (first) return <Navigate to={first.path} replace />;
  return (
    <div className="card" style={{ padding: 28 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>No access yet</h2>
      <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
        Your account has not been given access to any module. Please ask the administrator to grant access.
      </p>
    </div>
  );
}

function SuperAdminRoute({ children }: { children: JSX.Element }) {
  const { isSuperAdmin } = useAuth();
  return isSuperAdmin ? children : <Navigate to="/" replace />;
}

function AuthOnly({ children }: { children: JSX.Element }) {
  const { user } = useAuth();
  return user ? children : <Navigate to="/login" replace />;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/change-password" element={<AuthOnly><ChangePassword /></AuthOnly>} />
      <Route
        path="/"
        element={
          <PrivateRoute>
            <Layout />
          </PrivateRoute>
        }
      >
        <Route index element={<ModuleRoute module="dashboard.view"><Dashboard /></ModuleRoute>} />
        <Route path="devices" element={<ModuleRoute module="devices.view"><Devices /></ModuleRoute>} />
        <Route path="devices/:id" element={<ModuleRoute module="devices.view"><DeviceDetail /></ModuleRoute>} />
        <Route path="policies" element={<ModuleRoute module="policies.view"><Policies /></ModuleRoute>} />
        <Route path="alerts" element={<ModuleRoute module="alerts.view"><Alerts /></ModuleRoute>} />
        <Route path="users" element={<SuperAdminRoute><Users /></SuperAdminRoute>} />
        <Route path="audit" element={<SuperAdminRoute><AuditLog /></SuperAdminRoute>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AuthProvider>
  );
}
