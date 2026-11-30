# Security

## Reporting a problem
Tell the IT administrator (it.admin@elloraepc.com) directly. Do not post details in public places.

## How the system protects data
- **Dashboard sign-in:** each person has their own account. Passwords are stored as bcrypt hashes, a temporary
  password must be changed at first sign-in, and five wrong passwords lock the account for 15 minutes.
- **Access control:** permissions are checked on the server for every request (not only hidden in the UI) and are
  re-read from the database each time, so disabling a user or removing access takes effect immediately.
  Only the super admin can create users, change access or read the audit log.
- **Audit log:** user changes, device actions and sign-ins are recorded with who and when. Passwords are never recorded.
- **Wipe and password reset:** a factory reset needs the super admin password typed on the laptop; a Windows
  password reset needs the dashboard user's own password again.
- **Transport and headers:** HTTPS only; API responses are not cached; browsers may only call the API from the
  dashboard origin (CORS allow-list).
- **Agent:** the device token is kept in a folder readable only by SYSTEM and administrators. App usage records
  application names and time only: no window titles, no URLs, no keystrokes. Agent updates are verified by SHA-256
  before they replace the running agent, with automatic rollback if the new version does not report healthy.

## Secrets
`JWT_SECRET` is a Cloudflare Worker secret (`wrangler secret put JWT_SECRET`). Never commit `.env`, `.dev.vars`
or tokens. Rotate `JWT_SECRET` to sign everyone out.

## Known limits
- The agent is not code-signed, so Windows SmartScreen shows a warning on first run.
- Location is approximate (IP based).
- Wipe cannot be silently blocked at operating-system level; the password check happens in the agent.