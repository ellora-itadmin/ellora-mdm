// Compliance engine (#13). The agent reports a security posture on check-in; each assigned
// policy becomes concrete checks against it. The result is stored on the device with the
// reasons, so the dashboard shows WHY a laptop is non-compliant.
//
// Posture shape sent by agent 2026.12.14.1+ (any field may be null when Windows would not say):
//   {
//     bitlocker: { system_drive: "C:", protected: true|false|null },
//     firewall: { domain: bool, private: bool, public: bool } | null,
//     defender: { antivirus_enabled: bool, realtime_enabled: bool, signature_age_days: number } | null,
//     screen_lock: { inactivity_timeout_secs: number|null },
//     blank_password_accounts: ["name", ...] | null,
//     os_build: "26100.1234"
//   }

export function evaluateCompliance(posture, policies) {
  if (!policies || policies.length === 0) {
    return { compliance: 'unknown', reasons: ['No policy assigned'] };
  }
  if (!posture || typeof posture !== 'object') {
    return { compliance: 'unknown', reasons: ['Waiting for the updated agent to report security settings'] };
  }

  const reasons = [];
  const requireEncryption = policies.some((p) => p.require_encryption);
  const requirePassword = policies.some((p) => p.require_password);
  const lockMinutes = policies.map((p) => Number(p.auto_lock_minutes) || 0).filter((m) => m > 0);
  const strictestLock = lockMinutes.length ? Math.min(...lockMinutes) : null;

  if (requireEncryption) {
    const b = posture.bitlocker || {};
    if (b.protected === false) reasons.push(`BitLocker is off on the system drive${b.system_drive ? ` (${b.system_drive})` : ''}`);
    else if (b.protected !== true) reasons.push('BitLocker status could not be read (the agent needs administrator rights)');
  }

  if (requirePassword) {
    const list = posture.blank_password_accounts;
    if (Array.isArray(list) && list.length) reasons.push(`Local account(s) with an empty password: ${list.slice(0, 5).join(', ')}`);
    else if (list == null) reasons.push('Blank-password check could not run (the agent needs administrator rights)');
  }

  if (strictestLock != null) {
    const secs = posture.screen_lock ? posture.screen_lock.inactivity_timeout_secs : null;
    if (secs == null || secs <= 0) reasons.push(`Automatic screen lock is not set (policy: ${strictestLock} min)`);
    else if (secs > strictestLock * 60) reasons.push(`Screen locks after ${Math.round(secs / 60)} min; policy requires ${strictestLock} min or less`);
  }

  // Baseline for every managed laptop with a policy: firewall and antivirus on.
  const fw = posture.firewall;
  if (fw) {
    const off = ['domain', 'private', 'public'].filter((k) => fw[k] === false);
    if (off.length) reasons.push(`Windows Firewall is off for: ${off.join(', ')}`);
  }
  const d = posture.defender;
  if (d) {
    if (d.realtime_enabled === false || d.antivirus_enabled === false) reasons.push('Microsoft Defender real-time protection is off');
    else if (typeof d.signature_age_days === 'number' && d.signature_age_days > 7) reasons.push(`Antivirus definitions are ${d.signature_age_days} days old`);
  }

  return { compliance: reasons.length ? 'non_compliant' : 'compliant', reasons };
}

// Keeps only the fields we understand, with bounded sizes, so a device can't store junk.
export function sanitizePosture(p) {
  if (!p || typeof p !== 'object') return null;
  const bool = (v) => (typeof v === 'boolean' ? v : null);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v, n = 100) => (typeof v === 'string' ? v.slice(0, n) : null);
  return {
    bitlocker: p.bitlocker && typeof p.bitlocker === 'object'
      ? { system_drive: str(p.bitlocker.system_drive, 10), protected: bool(p.bitlocker.protected) } : null,
    firewall: p.firewall && typeof p.firewall === 'object'
      ? { domain: bool(p.firewall.domain), private: bool(p.firewall.private), public: bool(p.firewall.public) } : null,
    defender: p.defender && typeof p.defender === 'object'
      ? {
        antivirus_enabled: bool(p.defender.antivirus_enabled),
        realtime_enabled: bool(p.defender.realtime_enabled),
        signature_age_days: num(p.defender.signature_age_days)
      } : null,
    screen_lock: { inactivity_timeout_secs: num(p.screen_lock && p.screen_lock.inactivity_timeout_secs) },
    blank_password_accounts: Array.isArray(p.blank_password_accounts)
      ? p.blank_password_accounts.filter((x) => typeof x === 'string').slice(0, 50).map((x) => x.slice(0, 100))
      : null,
    os_build: str(p.os_build, 40)
  };
}
