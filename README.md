# Ellora MDM

Device management for **Ellora EPC Pvt. Ltd.**: a web dashboard, an API on Cloudflare (free tier) and a Windows agent
that reports inventory and security posture, checks compliance, and carries out remote actions (lock, restart,
lost mode, wipe, reset password, signed updates, fetch log).

```
worker/         API: Cloudflare Worker + Hono + D1 (SQL migrations in worker/migrations)
web/            Dashboard: React + Vite + TypeScript
desktop-agent/  Windows agent: C# .NET 8, single self-contained EXE
desktop-agent.Tests/  Agent unit tests (xunit)
scripts/        package-agent.ps1 builds the agent and the signed update package; sign-manifest.mjs signs it
docs/           ARCHITECTURE.md, RUNBOOK.md
server/, agent/ Early Node/Express prototypes (not used in production)
```

Live: dashboard `https://ellora-mdm-web.it-admin-cf1.workers.dev`, API `https://ellora-mdm-api.it-admin-cf1.workers.dev`.

## Quick start (local)
Requirements: Node 22+, Git. (The agent also needs the .NET 8 SDK on Windows.)

```
npm run install:all
npm run check            # tests + type-check + dashboard build
```

Run the API locally:
```
cd worker
"JWT_SECRET=local-dev-secret" | Set-Content .dev.vars -Encoding ascii
npx wrangler d1 migrations apply ellora-mdm-db --local
npm run seed:local        # demo devices and policies, local only
npm run create-admin -- --email you@example.com --name "Local Admin" --local
npx wrangler dev --local --port 4000
```
Then run the dashboard in another terminal: `cd web; npm run dev` (http://localhost:5173). Its dev server proxies `/api` to port 4000. `create-admin` prints a one-time random password and forces a new one at first sign-in. There are no default accounts.

## Users and access
The super admin creates dashboard users (Users page) and ticks which modules and sub-modules each person may use
(for example Devices: view, lock, restart; Policies: view only). Access can be changed or removed at any time, and
every change is written to the Audit Log. See `USER_MANUAL.md`.

## Quality gates
- `npm test` runs worker and dashboard unit tests; `npm run build` type-checks and builds the dashboard.
- GitHub Actions (`.github/workflows/ci.yml`) runs the same plus `npm audit`, a worker bundle check, the Windows agent
  build and tests, and a secret scan on every push and pull request. CodeQL scans JavaScript/TypeScript and C# weekly.
  Actions are pinned to commit SHAs.
- Dependabot opens weekly npm and NuGet updates and monthly GitHub Actions updates.

## More
`docs/ARCHITECTURE.md` (how it fits together), `docs/RUNBOOK.md` (deploy, agent release, rollback, logs), `SECURITY.md`, `CHANGELOG.md`, `USER_MANUAL.md`.