import { Component, ErrorInfo, ReactNode } from 'react';

// Catches a crash in any page so the user sees a recoverable message instead of a blank screen.
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI error:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg)' }}>
        <div className="card" style={{ padding: 32, maxWidth: 420, textAlign: 'center' }}>
          <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Something went wrong</h1>
          <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 18 }}>
            The page hit an unexpected error. Reload to continue; if it keeps happening, tell the administrator.
          </p>
          <button className="btn btn-primary" onClick={() => window.location.assign('/')}>Reload</button>
        </div>
      </div>
    );
  }
}
