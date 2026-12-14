# Security

## Reporting a problem
Tell the IT administrator (it.admin@elloraepc.com) directly. Do not post details in public places, including GitHub issues.

## How the system protects data
- **Dashboard sign-in:** each person has their own account. Passwords are bcrypt hashes (minimum 10 characters) and a
  temporary password must be changed at first sign-in. Wrong passwords are throttled per network (5 per 15 minutes,
  20 per network for all accounts) rather than locking the account, so nobody can lock an administrator out.
  Sessions last 1 hour, renew while in use, and end at most 12 hours after sign-in. Sign-out, disabling a user and
  password changes end that user's sessions immediately.
- **Access control:** permissions are checked on the server for every request and re-read from the database each time.
  Only super admins can manage users, read the audit log, and roll out agent updates.
- **Destructive actions:** wipe needs the device name typed and the user's own password; password reset needs the
  user's password; restart warns users for 5 minutes. Every command is recorded in the audit log and can be cancelled
  until the laptop picks it up. Commands expire if the laptop stays offline.
- **Device credentials:** device tokens are random 256-bit values stored only as SHA-256 hashes, rotated every 30 days
  and revoked on retire or delete. Enrollment codes are single-use and expire after 72 hours; company enrollment keys
  expire and can be revoked. The API never returns tokens or keys to the dashboard.
- **Password resets:** the new Windows password is encrypted with an RSA key that never leaves the target laptop
  (Windows machine key store) and is deleted from the server once applied, or after 1 hour.
- **Agent updates:** downloaded only from the fixed Ellora address, accepted only with a valid ECDSA signature from the
  offline signing key, never downgraded, checked by size and SHA-256, and rolled back automatically if the new build
  does not report healthy.
- **Agent on the laptop:** its folders are writable only by SYSTEM and Administrators; it does not prompt for any
  password on the laptop. App usage records application names and minutes only: no window titles, URLs, keystrokes or screenshots.
- **Transport and headers:** HTTPS only; strict Content-Security-Policy, HSTS and frame blocking on the dashboard; the
  API is callable from the browser only by the dashboard origin. Request ids are validated before they are logged.
- **Privacy:** what is collected, why and for how long is published at `/privacy` on the dashboard (DPDP Act 2023).
  Location is the city of the laptop's network, from Cloudflare; no third-party lookups.

## Secrets
`JWT_SECRET` and the optional `TEAMS_WEBHOOK_URL` are Cloudflare Worker secrets (`wrangler secret put`). The update-
signing key lives only on the administrator's machine (see `docs/RUNBOOK.md`). Never commit `.env`, `.dev.vars`,
`*.pem`, `agent-config.json` or tokens; CI runs a secret scan on every push. Rotate `JWT_SECRET` to sign everyone out.

## Known limits
- The agent is not yet code-signed, so Windows SmartScreen shows a warning on first run. A code-signing certificate is
  planned.
- Policies are checked and reported, not forced onto the laptop.
- No single sign-on or two-factor sign-in yet; put the dashboard behind Cloudflare Access to add them.
