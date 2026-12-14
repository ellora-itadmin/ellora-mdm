# Architecture

```
 Windows laptops                     Cloudflare (free tier)                    Admins
 +--------------------+  HTTPS 15s   +--------------------------+  HTTPS     +-------------------+
 | ElloraMdmAgent     | -----------> | ellora-mdm-api (Worker)  | <--------- | ellora-mdm-web    |
 | SYSTEM task, boot, |  check-in,   |  Hono routes + D1 (SQL)  |  JWT       | React dashboard   |
 | all users          | <----------- |  cron: sweep (1 min),    |            | + signed agent    |
 +--------------------+  commands    |  hourly cleanup          |            |   update package  |
                                     +--------------------------+            +-------------------+
```

| Part | Folder | Tech |
|---|---|---|
| API | `worker/` | Cloudflare Worker, Hono 5, D1 (SQLite), bcryptjs, JWT (HS256), WebCrypto |
| Dashboard | `web/` | React 18, Vite 8, TypeScript, react-router 7 |
| Windows agent | `desktop-agent/` | C# .NET 8 WinForms, self-contained single file |
| Agent tests | `desktop-agent.Tests/` | xunit |
| Early prototypes | `server/`, `agent/` | Node/Express version, no longer used |

## API layout (`worker/src`)
- `index.js` wires middleware (request id, security headers, CORS allow-list), routes and the cron handlers.
- `middleware/auth.js` verifies the JWT, re-reads the user on every request, and rejects tokens whose `tv`
  (token version) no longer matches, so sign-out, disabling a user and password changes end sessions at once.
  Tokens last 1 hour and are refreshed by the dashboard; a session can never exceed 12 hours.
- `middleware/agentAuth.js` authenticates laptops. Device tokens are stored only as SHA-256 hashes. A token is
  rotated every 30 days (the new one becomes active only when the laptop first uses it). Tokens of retired or deleted
  devices are kept as tombstones so the laptop is told `device_retired` and removes itself; any other rejection is
  retried for 3 days first.
- `permissions.js` is the single catalog of modules and sub-modules plus the `need('key')` route guard.
- `routes/agent.js` is the device-facing API (enroll, check-in, command results, software, usage, events, alerts).
  Commands are claimed atomically (`UPDATE ... RETURNING`), so a command is never delivered twice.
- `compliance.js` evaluates the security settings a laptop reports (BitLocker, firewall, Defender, screen lock,
  blank-password accounts) against the policies assigned to it, and stores the reasons.
- `security.js`: hashing, random tokens/codes, version comparison, RSA-OAEP encryption for a device, rate limits.
- `audit.js` appends to `audit_log`; `notify.js` posts optional Teams alerts.
- `sweep.js` (every minute) marks devices offline, raises 24-hour-offline alerts, expires commands and enrollment codes.
  The hourly job deletes old data and finishes hashing any legacy tokens.

## Data and free-tier limits
D1 allows 100k rows written and 5M rows read per day. Check-ins write only when something changed (or about every 2
minutes), software lists are diffed, usage and event uploads are throttled, all multi-row writes are batched, and old
rows are deleted hourly. About 50 to 60 devices fit comfortably; beyond that consider the paid plan.

## Access model
Roles: `super_admin` (sees Users, Audit Log, agent rollout; there can be several, the last active one cannot be
disabled or deleted) and `user`. A user holds a list of permission keys; `<module>.view` opens the module and any action
key implies it. Wipe and password reset also ask for the dashboard user's own password, and wipe asks for the device name.

## Commands
| Command | Expires | Notes |
|---|---|---|
| lock | 24 h | |
| restart | 24 h | 5-minute on-screen warning |
| get_log | 24 h | |
| reset_password | 1 h | encrypted with the laptop's own RSA key; deleted from the server when applied or expired |
| wipe | 24 h | Windows MDM `doWipe`; needs agent 2026.12.14.1+ |
| lost_mode_on / off | 7 days | lock screen message; needs agent 2026.12.14.1+ |
| update_agent | 7 days | super admin only, pilot ring or all |

Pending commands can be cancelled from the device page.

## Agent update path
The update location is fixed in the agent (`Updater.UpdateBaseUrl`); the server cannot point it elsewhere.
`scripts/package-agent.ps1` writes chunks plus `manifest.json` (version, size, SHA-256) and signs the manifest with the
offline ECDSA P-256 key. The agent verifies the signature with the public key built into it, refuses older or different
versions, checks size and SHA-256, swaps itself in its own protected folder, and restores the previous build if the new
one does not report healthy within 5 minutes.

## Agent file security
`C:\ProgramData\ElloraMDM` and its `bin` folder are owned by Administrators with inherited permissions removed; only
SYSTEM and Administrators can write. The usage folder lets each user create only their own files. Scheduled tasks are
registered from XML with `schtasks`, never by building PowerShell commands.
