# Changelog

## Unreleased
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