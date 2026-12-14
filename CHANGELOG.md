# Changelog

## 2026-12-14: Security audit remediation (agent 2026.12.14.1)
Findings of "Ellora MDM - Security Audit and Code Review" addressed in code, except #16 (code signing), which needs
a purchased certificate; see SECURITY.md.
- Device tokens hashed, rotated every 30 days, never returned to the dashboard; retired devices tombstoned (#1, #12).
- Agent updates: fixed download location, ECDSA-signed manifest, no downgrades, size and hash checks (#2).
- Password verification endpoint removed; wipe no longer prompts on the laptop. Wipe uses Windows MDM `doWipe`,
  needs the device name and the admin's password, and is not killed by the reset watcher (#3, #7, #8).
- Committed agent config removed; seed is demo-only with no accounts; `create-admin` script (#4, #5).
- Enrollment codes single-use and expire after 72 hours; company enrollment keys for bulk installs (#6).
- Agent folders locked to SYSTEM/Administrators; tasks registered from XML, no PowerShell string building (#9).
- Sign-in throttled per network instead of account lockout; several super admins; Unlock (#10).
- Password resets encrypted to the laptop's own key and deleted after use or 1 hour (#11).
- A rejected token uninstalls the agent only when the device was retired, or after 3 days (#12).
- Policies checked against reported BitLocker, firewall, Defender, screen lock and blank-password state (#13).
- 1-hour sessions with refresh, 12-hour cap, server-side sign-out and session revocation (#14).
- D1 write budget: batched writes, throttled uploads, rate limits, command expiry (#15).
- Dependencies upgraded (hono 5, vite 8, react-router 7, vitest 4); `npm audit` gate, CodeQL, secret scan,
  pinned actions, Dependabot for NuGet (#17).
- No third-party IP lookups; location from Cloudflare; staff privacy notice at /privacy (#18).
- New: lost mode, retire, asset record and owner history, disk and agent-health reporting, command cancel,
  pilot-ring rollouts with pause, live command status, Teams notifications (optional), CSP and HSTS on the dashboard.

## Earlier unreleased
- Engineering: automated tests (worker permissions, dashboard date helpers), GitHub Actions CI, Dependabot,
  `.editorconfig`/`.gitattributes`, reproducible agent packaging script, runbook and architecture docs.
- Hardening: request ids and structured logs, security headers, CORS allow-list, readiness endpoint
  (`/api/health/ready`), UI error boundary.
- Audit log of dashboard actions (super admin page "Audit Log", kept one year).

## 2026-11-30
- Multi-user dashboard: super admin creates users and chooses access per module and sub-module; edit access later,
  disable, reset password, delete. First sign-in forces a new password; lockout after repeated failures.
- Device owner name can be edited from the Devices list.
- "Silent for N days" flags for devices that stopped reporting.

## 2026-10-26
- Agent 2026.10.26.6: runs as a SYSTEM service from boot for every Windows user, with safe migration and rollback.

## Earlier
- Cloudflare Worker + D1 API, React dashboard, Windows agent with inventory, remote actions (lock, restart, wipe,
  reset password, update, fetch log), event logs, app usage, IST time display, free-tier write throttling.