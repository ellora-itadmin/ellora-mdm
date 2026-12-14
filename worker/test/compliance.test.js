import { describe, it, expect } from 'vitest';
import { evaluateCompliance, sanitizePosture } from '../src/compliance.js';
import { versionAtLeast } from '../src/security.js';

const strict = { require_password: 1, require_encryption: 1, auto_lock_minutes: 10 };
const good = {
  bitlocker: { system_drive: 'C:', protected: true },
  firewall: { domain: true, private: true, public: true },
  defender: { antivirus_enabled: true, realtime_enabled: true, signature_age_days: 1 },
  screen_lock: { inactivity_timeout_secs: 300 },
  blank_password_accounts: []
};

describe('compliance engine (#13)', () => {
  it('is unknown without a policy or without posture', () => {
    expect(evaluateCompliance(good, []).compliance).toBe('unknown');
    expect(evaluateCompliance(null, [strict]).compliance).toBe('unknown');
  });

  it('passes a laptop that meets the policy', () => {
    expect(evaluateCompliance(good, [strict])).toEqual({ compliance: 'compliant', reasons: [] });
  });

  it('explains every failure', () => {
    const bad = {
      ...good,
      bitlocker: { system_drive: 'C:', protected: false },
      firewall: { domain: true, private: false, public: true },
      defender: { antivirus_enabled: true, realtime_enabled: false, signature_age_days: 1 },
      screen_lock: { inactivity_timeout_secs: 3600 },
      blank_password_accounts: ['Guest']
    };
    const r = evaluateCompliance(bad, [strict]);
    expect(r.compliance).toBe('non_compliant');
    expect(r.reasons).toHaveLength(5);
    expect(r.reasons.join(' ')).toMatch(/BitLocker/);
  });

  it('uses the strictest lock time when several policies apply', () => {
    const r = evaluateCompliance(good, [{ auto_lock_minutes: 10 }, { auto_lock_minutes: 2 }]);
    expect(r.compliance).toBe('non_compliant');
  });

  it('drops unknown fields from reported posture', () => {
    const p = sanitizePosture({ ...good, evil: 'x'.repeat(10000), os_build: 'y'.repeat(1000) });
    expect(p.evil).toBeUndefined();
    expect(p.os_build.length).toBeLessThanOrEqual(40);
  });
});

describe('version comparison', () => {
  it('compares numerically', () => {
    expect(versionAtLeast('2026.12.14.1', '2026.12.14.1')).toBe(true);
    expect(versionAtLeast('2026.12.14.10', '2026.12.14.9')).toBe(true);
    expect(versionAtLeast('2026.10.26.6', '2026.12.14.1')).toBe(false);
    expect(versionAtLeast(null, '2026.12.14.1')).toBe(false);
  });
});
