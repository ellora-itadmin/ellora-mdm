# Architecture

```
 Windows laptops                         Cloudflare (free tier)                       Admins
 ┌──────────────────┐   HTTPS 15s     ┌──────────────────────────┐   HTTPS    ┌───────────────────┐
 │ ElloraMdmAgent   │ ─────────────▶  │ ellora-mdm-api (Worker)  │ ◀───────── │ ellora-mdm-web    │
 │ SYSTEM task,     │  check-in,      │  Hono routes + D1 (SQL)  │  JWT       │ React dashboard   │
 │ boot, all users  │ ◀─────────────  │  cron: offline sweep,    │            │ (static assets)   │
 └──────────────────┘  commands       │  retention (hourly)      │            └───────────────────┘
                                      └──────────────────────────┘
```

| Part | Folder | Tech |
|---|---|---|
| API | `worker/` | Cloudflare Worker, Hono, D1 (SQLite), bcryptjs, JWT (HS256) |
| Dashboard | `web/` | React 18, Vite, TypeScript, react-router |
| Windows agent | `desktop-agent/` | C# .NET 8 WinForms, self-contained single file |
| Early prototypes | `server/`, `agent/` | Node/Express version, no longer used |

## API layout (`worker/src`)
- `index.js` wires middleware (request id, security headers, CORS allow-list) and routes.
- `middleware/auth.js` verifies the JWT and loads the user from the database on every request.
- `permissions.js` is the single catalog of modules and sub-modules (`devices.lock`, `policies.edit`, ...) plus the
  `need('key')` route guard. The dashboard fetches the catalog from `/api/users/catalog`.
- `routes/agent.js` is the device-facing API (enroll, check-in, software, usage, events). It uses device tokens, not user logins.
- `audit.js` appends to `audit_log`; failures never break the action being recorded.
- `sweep.js` marks devices offline when they miss check-ins for 5 minutes.

## Data and free-tier limits
D1 allows 100k rows written and 5M rows read per day. Check-ins therefore write only when something changed
(or about every 2 minutes), software lists are diffed, app usage is throttled, and old rows are deleted hourly.
About 50 to 60 devices fit comfortably; beyond that consider a paid plan or self-hosting.

## Access model
Roles: `super_admin` (one, cannot be edited or deleted, sees Users and Audit Log) and `user`.
A user holds a list of permission keys; the first key of each module (`<module>.view`) opens the module, and any
action key implies it.

## Agent update path
Agent hosts its own update: dashboard queues an `update_agent` command, the agent downloads the chunked package from
`/agent-update/`, verifies SHA-256, swaps itself with a helper batch that rolls back if the new build does not write
`healthy.txt`.