import { describe, it, expect } from 'vitest';
import { allowedOrigins } from '../src/middleware/hardening';

describe('CORS allow-list', () => {
  it('always includes the dashboard and local development origins', () => {
    const list = allowedOrigins({});
    expect(list).toContain('https://ellora-mdm-web.it-admin-cf1.workers.dev');
    expect(list).toContain('http://localhost:5173');
  });

  it('adds origins from ALLOWED_ORIGINS and ignores blanks', () => {
    const list = allowedOrigins({ ALLOWED_ORIGINS: ' https://mdm.elloraepc.com , ,https://other.example ' });
    expect(list).toContain('https://mdm.elloraepc.com');
    expect(list).toContain('https://other.example');
    expect(list).not.toContain('');
  });

  it('does not allow arbitrary origins', () => {
    expect(allowedOrigins({})).not.toContain('https://evil.example');
  });
});